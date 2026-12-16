// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildMinimalGlb,
  createGameMcpTools,
  createGameSession,
} from '../packages/game/index.mjs';
import {
  createMcpWorkerHandler,
  createServerCardHandler,
  jsonResponse,
} from '../packages/worker/index.mjs';
import { runGameConformance } from './index.mjs';

const BASE = 'https://game-conformance.example.com';

function createTestGameHandler({
  session,
  includeServerCard = true,
  allowUnauthorizedLive = false,
  breakHealth = false,
  mutateOnDryRun = false,
  breakCombinedXp = false,
  bearerSecret = null,
} = {}) {
  const activeSession = session || createGameSession({
    quests: [
      { id: 'q1', title: 'Connect AI', xp: 120 },
      { id: 'q2', title: 'Explore Stage', xp: 0 },
    ],
    bosses: [{ id: 'b1', title: 'CSP Guard', shield: 'Clean Hull', xp: 130 }],
  });

  const tools = createGameMcpTools({
    getState: () => {
      const snap = activeSession.snapshot();
      if (breakCombinedXp) {
        return { ...snap, xp: snap.xp + 999 };
      }
      return snap;
    },
    previewAction: (args) => {
      if (mutateOnDryRun && args.targetId && args.evidence) {
        activeSession.completeQuest(String(args.targetId), String(args.evidence));
      }
      return { ok: true, dryRun: true, action: args.action, targetId: args.targetId ?? null };
    },
    performAction: (args) => {
      if (!allowUnauthorizedLive) {
        return { ok: false, error: 'Unauthorized: live game mutations require an authenticated session' };
      }
      if (args.action === 'complete_quest' && args.targetId && args.evidence) {
        return { ok: true, result: activeSession.completeQuest(String(args.targetId), String(args.evidence)) };
      }
      return { ok: false, error: 'Unsupported action' };
    },
  });

  const mcpHandler = createMcpWorkerHandler({
    server: { name: 'game-conformance-demo', version: '1.0.0' },
    tools,
    rateLimit: false,
    ...(bearerSecret ? { auth: { mode: 'bearer', bearerSecret } } : {}),
  });

  const serverCardHandler = includeServerCard
    ? createServerCardHandler({
        default: {
          name: 'io.github.Colorado-Startups/game-conformance-demo',
          title: 'Game Conformance Demo',
          description: 'Example game worker for conformance testing.',
          version: '1.0.0',
          remoteUrl: `${BASE}/mcp`,
        },
      })
    : null;

  return async (request, runtimeCtx = {}) => {
    const url = new URL(request.url);
    if (url.pathname === '/api/health' || url.pathname === '/health') {
      if (breakHealth) {
        return jsonResponse({ ok: false }, 503);
      }
      return jsonResponse({ ok: true });
    }
    if (serverCardHandler) {
      const cardRes = await serverCardHandler(request, runtimeCtx);
      if (cardRes) return cardRes;
    }
    return mcpHandler(request, runtimeCtx);
  };
}

test('runGameConformance passes full game worker, server card, strict CSP HTML, GLB, and bearer-auth checks', async () => {
  const session = createGameSession({
    quests: [
      { id: 'q1', title: 'Connect AI', xp: 120 },
      { id: 'q2', title: 'Zero XP Tutorial', xp: 0 },
    ],
    bosses: [{ id: 'b1', title: 'CSP Guard', shield: 'Clean Hull', xp: 130 }],
  });
  session.completeQuest('q1', 'verified pairing');
  session.recordBossAudit('b1', { passed: true, evidence: 'csp check passed' });

  const html = '<!doctype html><html><body><main id="stage"></main><script type="module" src="/app.js"></script></body></html>';
  const glbBytes = buildMinimalGlb({ name: 'ConformanceBeacon' });

  const report = await runGameConformance({
    handler: createTestGameHandler({ session, includeServerCard: true }),
    baseUrl: BASE,
    mcpPath: '/mcp',
    serverCardPath: '/mcp/server-card',
    expectServerCard: true,
    html,
    glbBytes,
  });

  assert.equal(report.passed, true);
  assert.deepEqual(report.checks, [
    'game:health',
    'game:server-card',
    'game:mcp-tools-list',
    'game:state-xp-level',
    'game:quests-tool',
    'game:guide-tool',
    'game:act-dry-run',
    'game:act-unauthorized-rejected',
    'game:strict-csp-html',
    'game:glb-buffer',
  ]);

  const bearerToken = 'fictional-game-bearer-token';
  const bearerReport = await runGameConformance({
    handler: createTestGameHandler({ bearerSecret: bearerToken, includeServerCard: false }),
    baseUrl: BASE,
    authMode: 'bearer',
    bearerToken,
  });
  assert.equal(bearerReport.passed, true);
});

test('runGameConformance fails on broken health, missing server card, inconsistent XP, dryRun mutation, live leak, bad CSP, or bad GLB', async () => {
  await assert.rejects(
    () => runGameConformance({ handler: createTestGameHandler({ breakHealth: true }), baseUrl: BASE }),
    /must return HTTP 200/,
  );

  await assert.rejects(
    () => runGameConformance({
      handler: createTestGameHandler({ includeServerCard: false }),
      baseUrl: BASE,
      expectServerCard: true,
    }),
    /must return HTTP 200/,
  );

  await assert.rejects(
    () => runGameConformance({ handler: createTestGameHandler({ breakCombinedXp: true }), baseUrl: BASE }),
    /must equal quests\.xp \+ bosses\.xp/,
  );

  await assert.rejects(
    () => runGameConformance({ handler: createTestGameHandler({ mutateOnDryRun: true }), baseUrl: BASE }),
    /dryRun must not mutate XP|dryRun must not mutate quest completion records/,
  );

  // Even a 0-XP pending quest completed during dryRun must be caught via completion record checks.
  const zeroXpSession = createGameSession({
    quests: [{ id: 'q0', title: 'Zero XP Quest', xp: 0 }],
    bosses: [],
  });
  await assert.rejects(
    () => runGameConformance({
      handler: createTestGameHandler({ session: zeroXpSession, mutateOnDryRun: true }),
      baseUrl: BASE,
    }),
    /dryRun must not mutate quest completion records/,
  );

  await assert.rejects(
    () => runGameConformance({ handler: createTestGameHandler({ allowUnauthorizedLive: true }), baseUrl: BASE }),
    /unauthorized live game_act mutation must return isError: true/,
  );

  const baseHandler = createTestGameHandler();
  const mismatchedIdHandler = async (request, ctx) => {
    if (request.method === 'POST' && new URL(request.url).pathname === '/mcp') {
      const body = await request.clone().json();
      if (body.id === 'game-act-live-unauth') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: 'wrong-id',
          result: { content: [{ type: 'text', text: 'denied' }], isError: true },
        });
      }
    }
    return baseHandler(request, ctx);
  };
  await assert.rejects(
    () => runGameConformance({ handler: mismatchedIdHandler, baseUrl: BASE }),
    /wrong-id.*game-act-live-unauth|game-act-live-unauth/,
  );

  await assert.rejects(
    () => runGameConformance({
      handler: createTestGameHandler(),
      baseUrl: BASE,
      html: '<!doctype html><html><body><script>alert(1)</script></body></html>',
    }),
    /Strict CSP HTML check failed/,
  );

  await assert.rejects(
    () => runGameConformance({
      handler: createTestGameHandler(),
      baseUrl: BASE,
      glbBytes: new Uint8Array([1, 2, 3, 4]),
    }),
    /GLB validation failed/,
  );
});

test('runGameConformance supports opt-in stageViewer fallback and arena conformance checks', async () => {
  const report = await runGameConformance({
    handler: createTestGameHandler({ includeServerCard: false }),
    baseUrl: BASE,
    stageViewer: true,
    arena: true,
  });

  assert.equal(report.passed, true);
  assert.ok(report.checks.includes('game:stage-viewer-fallback'));
  assert.ok(report.checks.includes('game:arena'));
});
