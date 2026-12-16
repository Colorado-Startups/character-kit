// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { createMcpWorkerHandler } from '../worker/index.mjs';
import {
  assertStrictCspHtml,
  buildMinimalGlb,
  createBossAuditEngine,
  createGameMcpTools,
  createQuestEngine,
  createStageController,
  validateGlbBuffer,
} from './index.mjs';

test('boss audit engine enforces verified evidence and awards XP once per shield', () => {
  const bosses = createBossAuditEngine([
    { id: 'siren', title: 'Siren of Secrets', shield: 'Shield 1: Clean Hull', category: 'secrets-csp', xp: 180 },
    { id: 'hydra', title: 'Hydra of Bloat', shield: 'Shield 2: Lean Rig', category: 'bundle-budget', xp: 260 },
  ]);

  assert.throws(() => bosses.recordAudit('siren', { passed: true, evidence: '   ' }), /non-empty evidence/);
  assert.throws(() => bosses.recordAudit('unknown', { passed: true, evidence: 'ok' }), /Unknown boss/);

  const failRes = bosses.recordAudit('siren', { passed: false, evidence: 'found inline script' });
  assert.equal(failRes.status, 'failed');
  assert.equal(failRes.xp, 0);
  assert.equal(bosses.isDefeated('siren'), false);

  const passRes = bosses.recordAudit('siren', { passed: true, evidence: 'csp-check passed' });
  assert.equal(passRes.status, 'defeated');
  assert.equal(passRes.newlyDefeated, true);
  assert.equal(passRes.xp, 180);
  assert.equal(passRes.level, 2);

  const repeatRes = bosses.recordAudit('siren', { passed: true, evidence: 'csp-check passed again' });
  assert.equal(repeatRes.newlyDefeated, false);
  assert.equal(repeatRes.xp, 180);
  assert.equal(bosses.allDefeated(), false);

  bosses.recordAudit('hydra', { passed: true, evidence: 'startup JS 9.4 KB' });
  assert.equal(bosses.allDefeated(), true);
  assert.equal(bosses.snapshot().xp, 440);
});

test('validateGlbBuffer accepts valid minimal GLB and rejects corrupt or over-budget buffers', () => {
  const glb = buildMinimalGlb({ name: 'ForgeBeacon' });
  const valid = validateGlbBuffer(glb);
  assert.equal(valid.ok, true, `expected valid GLB, got errors: ${valid.errors.join('; ')}`);
  assert.equal(valid.triangles, 8);
  assert.equal(valid.meshCount, 1);
  assert.equal(valid.materialCount, 1);

  const tooManyTris = validateGlbBuffer(glb, { maxTriangles: 4 });
  assert.equal(tooManyTris.ok, false);
  assert.match(tooManyTris.errors.join(' '), /exceeds 4 triangle budget/);

  const tooBigBytes = validateGlbBuffer(glb, { maxBytes: 100 });
  assert.equal(tooBigBytes.ok, false);
  assert.match(tooBigBytes.errors.join(' '), /exceeds 100 byte budget/);

  const badMagic = glb.slice();
  badMagic[0] = 0x00;
  const badMagicReport = validateGlbBuffer(badMagic);
  assert.equal(badMagicReport.ok, false);
  assert.match(badMagicReport.errors.join(' '), /missing glTF magic/);

  // Swapped chunk order (BIN before JSON) must fail
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLen = view.getUint32(12, true);
  const jsonChunk = glb.slice(12, 20 + jsonLen);
  const binChunk = glb.slice(20 + jsonLen);
  const swapped = new Uint8Array(glb.byteLength);
  swapped.set(glb.slice(0, 12), 0);
  swapped.set(binChunk, 12);
  swapped.set(jsonChunk, 12 + binChunk.byteLength);
  assert.equal(validateGlbBuffer(swapped).ok, false);
});

test('stage controller and strict CSP HTML checker enforce controls and no inline scripts', () => {
  const stage = createStageController({ cameraAngleDeg: -45 });
  assert.equal(stage.snapshot().cameraAngleDeg, 315);
  assert.equal(stage.snapshot().mode, 'sample');
  assert.equal(stage.toggleMotion(), true);
  assert.equal(stage.toggleMuted(), true);
  assert.equal(stage.setMode('live'), 'live');
  assert.equal(stage.setCameraAngle(450), 90);

  const cleanHtml = '<!doctype html><html><body><p>İstanbul</p><textarea>Example: <script src="/x.js"></textarea><script type="module" src="/app.js"></script></body></html>';
  assert.equal(assertStrictCspHtml(cleanHtml).ok, true);

  const inlineScriptHtml = '<!doctype html><html><body><script>alert(1)</script></body></html>';
  assert.equal(assertStrictCspHtml(inlineScriptHtml).ok, false);

  const spacedEndScriptHtml = '<!doctype html><html><body><script>alert(1)</script ></body></html>';
  assert.equal(assertStrictCspHtml(spacedEndScriptHtml).ok, false);

  const unclosedScriptHtml = '<!doctype html><html><body><script src="/a.js"></body></html>';
  assert.equal(assertStrictCspHtml(unclosedScriptHtml).ok, false);

  const slashHandlerHtml = '<!doctype html><html><body><img/onclick=alert(1)></body></html>';
  assert.equal(assertStrictCspHtml(slashHandlerHtml).ok, false);

  const scriptOnloadHtml = '<!doctype html><html><body><script src="/a.js" onload="alert(1)"></script></body></html>';
  assert.equal(assertStrictCspHtml(scriptOnloadHtml).ok, false);

  const svgControlHtml = '<!doctype html><html><body><svg><title/></svg><button onclick="go()">Go</button><svg><title>ok</title></svg></body></html>';
  assert.equal(assertStrictCspHtml(svgControlHtml).ok, false);

  const inlineHandlerHtml = '<!doctype html><html><body><button onclick="go()">Go</button></body></html>';
  assert.equal(assertStrictCspHtml(inlineHandlerHtml).ok, false);
});

test('createGameMcpTools integrates directly with createMcpWorkerHandler', async () => {
  const quests = createQuestEngine([{ id: 'q1', xp: 120 }]);
  const bosses = createBossAuditEngine([
    { id: 'b1', title: 'Policy Guard', shield: 'Shield 1', xp: 80 },
  ]);
  const stage = createStageController();

  const tools = createGameMcpTools({
    getState: () => ({
      mode: stage.snapshot().mode,
      xp: quests.snapshot().xp + bosses.snapshot().xp,
      level: quests.snapshot().level,
      questDefinitions: [{ id: 'q1', title: 'Connect AI', xp: 120 }],
      quests: quests.snapshot(),
      bosses: bosses.snapshot(),
      stage: stage.snapshot(),
    }),
    performAction: (args) => {
      if (args.action === 'complete_quest' && args.targetId && args.evidence) {
        return { ok: true, result: quests.completeQuest(String(args.targetId), String(args.evidence)) };
      }
      return { ok: false, error: 'unsupported action' };
    },
  });

  const handler = createMcpWorkerHandler({
    server: { name: 'game-kit-test', version: '1.0.0' },
    tools,
  });

  const listRes = await handler(new Request('https://example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }));
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.deepEqual(listJson.result.tools.map((t) => t.name), ['game_state', 'game_quests', 'game_guide', 'game_act']);

  const dryRes = await handler(new Request('https://example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'game_act',
        arguments: { action: 'complete_quest', targetId: 'q1', evidence: 'dry test', dryRun: true },
      },
    }),
  }));
  assert.equal(dryRes.status, 200);
  const dryJson = await dryRes.json();
  assert.equal(dryJson.result.structuredContent.dryRun, true);
  assert.equal(dryJson.result.structuredContent.ok, false);
  assert.equal(dryJson.result.structuredContent.previewUnavailable, true);
  assert.equal(quests.isCompleted('q1'), false, 'dryRun must not mutate quest state');

  const previewTools = createGameMcpTools({
    getState: () => ({ mode: 'sample', xp: 0, level: 1 }),
    previewAction: (args) => ({ ok: true, dryRun: true, previewed: args.action }),
  });
  const previewHandler = createMcpWorkerHandler({
    server: { name: 'game-kit-preview', version: '1.0.0' },
    tools: previewTools,
  });
  const previewRes = await previewHandler(new Request('https://example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'game_act', arguments: { action: 'complete_quest', dryRun: true } },
    }),
  }));
  const previewJson = await previewRes.json();
  assert.equal(previewJson.result.structuredContent.previewed, 'complete_quest');

  const actRes = await handler(new Request('https://example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'game_act',
        arguments: { action: 'complete_quest', targetId: 'q1', evidence: 'verified ping' },
      },
    }),
  }));
  assert.equal(actRes.status, 200);
  const actJson = await actRes.json();
  assert.equal(actJson.result.structuredContent.ok, true);
  assert.equal(actJson.result.structuredContent.result.xp, 120);
});
