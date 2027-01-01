// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { createMcpWorkerHandler } from '../worker/index.mjs';
import {
  assertStrictCspHtml,
  buildMinimalGlb,
  createApprovalSeal,
  createBossAuditEngine,
  createGameAudioBus,
  createGameMcpTools,
  createGameSession,
  createProceduralSfx,
  createQuestEngine,
  createStageController,
  createStageViewerAdapter,
  createTriageDeck,
  DEFAULT_GLB_LIMITS,
  DEFAULT_STAGE_CSP,
  inspectGlbSummary,
  RECOMMENDED_GLB_MAX_BYTES,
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

function buildCustomGlb(mutateDoc) {
  const base = buildMinimalGlb({ name: 'TestBeacon' });
  const baseView = new DataView(base.buffer, base.byteOffset, base.byteLength);
  const jsonLen = baseView.getUint32(12, true);
  const jsonText = new TextDecoder().decode(base.subarray(20, 20 + jsonLen));
  const doc = JSON.parse(jsonText);
  mutateDoc(doc);
  const binHeaderAt = 20 + jsonLen;
  const binLen = baseView.getUint32(binHeaderAt, true);
  const binBytes = base.subarray(binHeaderAt + 8, binHeaderAt + 8 + binLen);

  const rawJson = new TextEncoder().encode(JSON.stringify(doc));
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const newJsonLen = rawJson.byteLength + jsonPad;
  const totalLen = 12 + 8 + newJsonLen + 8 + binLen;
  const out = new Uint8Array(totalLen);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, 0x46546c67, true);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);
  outView.setUint32(12, newJsonLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  out.set(rawJson, 20);
  for (let i = 0; i < jsonPad; i += 1) {
    out[20 + rawJson.byteLength + i] = 0x20;
  }
  const newBinAt = 20 + newJsonLen;
  outView.setUint32(newBinAt, binLen, true);
  outView.setUint32(newBinAt + 4, 0x004e4942, true);
  out.set(binBytes, newBinAt + 8);
  return out;
}

test('validateGlbBuffer rejects multiple buffers, external buffer.uri, and invalid/external images', () => {
  const multiBufGlb = buildCustomGlb((doc) => {
    doc.buffers.push({ byteLength: 4 });
  });
  const multiBufRes = validateGlbBuffer(multiBufGlb);
  assert.equal(multiBufRes.ok, false);
  assert.match(multiBufRes.errors.join(' '), /at most 1 buffer/);

  const extBufGlb = buildCustomGlb((doc) => {
    doc.buffers[0].uri = 'https://evil.example/mesh.bin';
  });
  const extBufRes = validateGlbBuffer(extBufGlb);
  assert.equal(extBufRes.ok, false);
  assert.match(extBufRes.errors.join(' '), /buffer 0.*uri/);

  const extImgGlb = buildCustomGlb((doc) => {
    doc.images = [{ uri: 'https://evil.example/tex.png' }];
  });
  const extImgRes = validateGlbBuffer(extImgGlb);
  assert.equal(extImgRes.ok, false);
  assert.match(extImgRes.errors.join(' '), /image 0.*uri/);

  const oobImgGlb = buildCustomGlb((doc) => {
    doc.images = [{ bufferView: 99, mimeType: 'image/png' }];
  });
  const oobImgRes = validateGlbBuffer(oobImgGlb);
  assert.equal(oobImgRes.ok, false);
  assert.match(oobImgRes.errors.join(' '), /image 0.*out-of-bounds bufferView/);

  const validImgGlb = buildCustomGlb((doc) => {
    doc.images = [{ bufferView: 0, mimeType: 'image/png' }];
  });
  const validImgRes = validateGlbBuffer(validImgGlb);
  assert.equal(validImgRes.ok, true, validImgRes.errors.join('; '));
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

test('DEFAULT_STAGE_CSP and assertStrictCspHtml enforce strict store CSP and parser edge cases', () => {
  assert.equal(
    DEFAULT_STAGE_CSP,
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  assert.equal(DEFAULT_STAGE_CSP.includes("'unsafe-inline'"), false);
  assert.equal(DEFAULT_STAGE_CSP.includes("'unsafe-eval'"), false);
  assert.equal(DEFAULT_STAGE_CSP.includes('*'), false);
  assert.match(DEFAULT_STAGE_CSP, /default-src 'self'/);
  assert.match(DEFAULT_STAGE_CSP, /style-src 'self'/);
  assert.match(DEFAULT_STAGE_CSP, /img-src 'self' data: blob:/);
  assert.match(DEFAULT_STAGE_CSP, /media-src 'self'/);
  assert.match(DEFAULT_STAGE_CSP, /base-uri 'none'/);
  assert.match(DEFAULT_STAGE_CSP, /form-action 'none'/);

  // Quote-aware > scanning and stray-quote/leading-'=' hardening
  assert.equal(assertStrictCspHtml('<div title="a>b" onclick="alert(1)"></div>').ok, false);
  assert.equal(assertStrictCspHtml('<script src="/a.js" data-label=">" onload="alert(1)"></script>').ok, false);
  assert.equal(assertStrictCspHtml('<div title="a>b onclick=alert(1)">ok</div>').ok, true);
  assert.equal(assertStrictCspHtml('</div "x><script>alert(1)</script>">').ok, false);
  assert.equal(assertStrictCspHtml('<textarea>ok</textarea "x><script>alert(1)</script>">').ok, false);
  assert.equal(assertStrictCspHtml('<div ="a><script>alert(1)</script>">').ok, false);

  // <svg> vs <foreignObject> context tracking and HTML5 breakout tags
  assert.equal(
    assertStrictCspHtml('<svg><foreignObject><textarea><script>alert(1)</script></textarea></foreignObject></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><foreignObject><svg><title/></svg><textarea><script>alert(1)</script></textarea></foreignObject></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><foreignObject/><textarea><script>alert(1)</script></textarea></svg>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<svg><foreignObject><button onclick="go()">Go</button></foreignObject></svg>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<svg><div><![CDATA[><script>alert(1)</script>]]></div></svg>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<svg><font color="red"><![CDATA[><script>alert(1)</script>]]></font></svg>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<svg><foreignObject><svg><div><![CDATA[><script>alert(1)</script>]]></div></svg></foreignObject></svg>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<svg><font><![CDATA[ <script>alert(1)</script> ]]></font></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><desc><span>Game board</span></desc><script href="/board.js"></script></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><title><span>Title</span></title><script href="/board.js"></script></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><desc><svg><div><![CDATA[><script>alert(1)</script>]]></div></svg></desc></svg>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<svg><desc><![CDATA[Score > 10: show a <button onclick="hint()">Hint</button>.]]></desc></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><desc><span><![CDATA[><script>alert(1)</script>]]></span></desc></svg>').ok,
    false,
  );

  // Trailing '/' ignored on HTML textarea/title/style/script
  assert.equal(assertStrictCspHtml('<textarea/><script>alert(1)</script></textarea>').ok, true);
  assert.equal(assertStrictCspHtml('<title/><script>alert(1)</script></title>').ok, true);
  assert.equal(assertStrictCspHtml('<style/><script>alert(1)</script></style>').ok, true);
  assert.equal(assertStrictCspHtml('<script src="/app.js"/>').ok, false);

  // Closing tag boundary checks
  assert.equal(assertStrictCspHtml('<textarea>hi</textareax><script>alert(1)</script></textarea>').ok, true);
  assert.equal(assertStrictCspHtml('<script src="/app.js"></scriptx>').ok, false);

  // SVG <![CDATA[...]]> scanning
  assert.equal(
    assertStrictCspHtml('<svg><![CDATA[ <script>alert(1)</script> <img onclick="go()"> ]]></svg>').ok,
    true,
  );
  assert.equal(
    assertStrictCspHtml('<svg><![CDATA[ safe ]]></svg><script>alert(1)</script>').ok,
    false,
  );
  assert.equal(
    assertStrictCspHtml('<div><![CDATA[><script>alert(1)</script>]]></div>').ok,
    false,
  );

  // External <script src> and unsafe URI schemes
  for (const src of [
    'https://evil.example/a.js',
    'https:evil.example/a.js',
    'http://evil.example/a.js',
    '//evil.example/a.js',
    '\\\\evil.example/a.js',
    '/\\evil.example/a.js',
    'data:text/javascript,alert(1)',
    'blob:https://evil.example/uuid',
    'filesystem:https://evil.example/temporary/a.js',
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
  ]) {
    assert.equal(
      assertStrictCspHtml(`<script src="${src}"></script>`).ok,
      false,
      `expected rejection for script src=${src}`,
    );
  }
  assert.equal(assertStrictCspHtml('<svg><script href="https://evil.example/a.js"/></svg>').ok, false);

  // javascript: and vbscript: URIs (including entity/whitespace obfuscation and meta refresh)
  assert.equal(assertStrictCspHtml('<a href="javascript:alert(1)">x</a>').ok, false);
  assert.equal(assertStrictCspHtml('<a href="vbscript:msgbox(1)">x</a>').ok, false);
  assert.equal(assertStrictCspHtml('<a href="  &#106;ava&#x09;script:alert(1)">x</a>').ok, false);
  assert.equal(assertStrictCspHtml('<form action="javascript:alert(1)"></form>').ok, false);
  assert.equal(assertStrictCspHtml('<svg><a xlink:href="javascript:alert(1)">x</a></svg>').ok, false);
  assert.equal(assertStrictCspHtml('<meta http-equiv="refresh" content="0;url=javascript:alert(1)">').ok, false);
  assert.equal(assertStrictCspHtml('<meta http-equiv="refresh" content="0, url=javascript:alert(1)">').ok, false);
  assert.equal(assertStrictCspHtml('<img src="data:image/png;base64,AAAA" alt="ok">').ok, true);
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
  assert.equal(dryJson.result.isError, true);
  assert.equal(dryJson.result.structuredContent.dryRun, true);
  assert.equal(dryJson.result.structuredContent.ok, false);
  assert.equal(dryJson.result.structuredContent.previewUnavailable, true);
  assert.equal(quests.isCompleted('q1'), false, 'dryRun must not mutate quest state');

  const actTool = listJson.result.tools.find((t) => t.name === 'game_act');
  assert.deepEqual(actTool.inputSchema.properties.passed, { type: 'boolean' });

  const failActRes = await handler(new Request('https://example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'game_act',
        arguments: { action: 'record_audit', targetId: 'b1', evidence: 'failed check', passed: false },
      },
    }),
  }));
  assert.equal(failActRes.status, 200);
  const failActJson = await failActRes.json();
  assert.equal(failActJson.result.isError, true);
  assert.equal(failActJson.result.structuredContent.ok, false);
  assert.equal(failActJson.result.structuredContent.error, 'unsupported action');
  assert.equal(failActJson.result.content[0].type, 'text');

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

  // Pre-formatted MCP content object is preserved without double-wrapping
  const customContentTools = createGameMcpTools({
    getState: () => ({ mode: 'sample', xp: 0, level: 1 }),
    performAction: () => ({
      content: [{ type: 'text', text: 'already formatted' }],
      isError: false,
      ok: false,
    }),
  });
  const customHandler = createMcpWorkerHandler({
    server: { name: 'game-kit-custom', version: '1.0.0' },
    tools: customContentTools,
  });
  const customRes = await customHandler(new Request('https://example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'game_act', arguments: { action: 'custom' } },
    }),
  }));
  const customJson = await customRes.json();
  assert.equal(customJson.result.content[0].text, 'already formatted');
  assert.equal(customJson.result.isError, false);
});


test('stage controller clamps cameraZoom, cameraPitchDeg, applies presets, and inspectGlbSummary computes budget percentages', () => {
  const stage = createStageController();
  assert.equal(stage.snapshot().cameraZoom, 1);
  assert.equal(stage.snapshot().cameraPitchDeg, 12);

  assert.equal(stage.setCameraZoom(0.1), 0.5);
  assert.equal(stage.setCameraZoom(9), 3);
  assert.equal(stage.setCameraZoom(1.75), 1.75);
  assert.throws(() => stage.setCameraZoom(Number.NaN), /finite number/);

  assert.equal(stage.setCameraPitch(-90), -45);
  assert.equal(stage.setCameraPitch(120), 60);
  assert.equal(stage.setCameraPitch(25), 25);
  assert.throws(() => stage.setCameraPitch(Infinity), /finite number/);

  const orbit = stage.applyPreset('orbit');
  assert.equal(orbit.cameraAngleDeg, 45);
  assert.equal(orbit.cameraZoom, 1.2);
  assert.equal(orbit.cameraPitchDeg, 20);

  const inspect = stage.applyPreset('inspect');
  assert.equal(inspect.cameraZoom, 2);
  assert.equal(inspect.cameraPitchDeg, 6);

  const hero = stage.applyPreset('hero');
  assert.equal(hero.cameraAngleDeg, 0);
  assert.equal(hero.cameraZoom, 1);
  assert.equal(hero.cameraPitchDeg, 12);

  assert.throws(() => stage.applyPreset('unknown'), /Invalid camera preset/);

  const clampedInit = createStageController({ cameraZoom: 10, cameraPitchDeg: -100 });
  assert.equal(clampedInit.snapshot().cameraZoom, 3);
  assert.equal(clampedInit.snapshot().cameraPitchDeg, -45);

  const glb = buildMinimalGlb({ name: 'SummaryBeacon' });
  const summary = inspectGlbSummary(glb);
  assert.equal(summary.ok, true);
  assert.equal(summary.limits.maxBytes, DEFAULT_GLB_LIMITS.maxBytes);
  assert.equal(summary.limits.maxTriangles, DEFAULT_GLB_LIMITS.maxTriangles);
  assert.equal(summary.byteBudgetPct, Math.round((glb.byteLength / DEFAULT_GLB_LIMITS.maxBytes) * 10000) / 100);
  assert.equal(summary.triangleBudgetPct, Math.round((8 / DEFAULT_GLB_LIMITS.maxTriangles) * 10000) / 100);

  const tightSummary = inspectGlbSummary(glb, { maxBytes: glb.byteLength, maxTriangles: 16 });
  assert.equal(tightSummary.ok, true);
  assert.equal(tightSummary.byteBudgetPct, 100);
  assert.equal(tightSummary.triangleBudgetPct, 50);
});

test('createGameSession unifies quests, bosses, stage, combined XP/level, and safe JSON hydration', () => {
  const quests = [
    { id: 'q1', title: 'Connect AI', xp: 60 },
    { id: 'q2', title: 'Pair Worker', xp: 90 },
  ];
  const bosses = [
    { id: 'b1', title: 'CSP Guard', shield: 'Clean Hull', xp: 150 },
  ];

  const session = createGameSession({ quests, bosses, xpPerLevel: 100 });
  assert.equal(session.snapshot().xp, 0);
  assert.equal(session.snapshot().level, 1);
  assert.equal(session.snapshot().mode, 'sample');

  const qRes = session.completeQuest('q1', 'connected');
  assert.equal(qRes.xp, 60);
  assert.equal(qRes.level, 1);

  const bRes = session.recordBossAudit('b1', { passed: true, evidence: 'strict csp verified' });
  assert.equal(bRes.xp, 210);
  assert.equal(bRes.level, 3);

  assert.equal(session.toggleSampleMode(), 'live');
  assert.equal(session.snapshot().mode, 'live');
  assert.equal(session.snapshot().quests.demoMode, false);
  assert.equal(session.toggleSampleMode(true), 'sample');
  assert.equal(session.setMuted(true), true);
  assert.equal(session.snapshot().muted, true);
  assert.equal(session.snapshot().quests.muted, true);
  session.setCameraZoom(2.2);
  session.setCameraPitch(30);

  const saved = session.toJSON();
  const roundTripped = createGameSession({ quests, bosses }).fromJSON(JSON.stringify(saved));
  assert.equal(roundTripped.snapshot().xp, 210);
  assert.equal(roundTripped.snapshot().level, 3);
  assert.equal(roundTripped.snapshot().muted, true);
  assert.equal(roundTripped.snapshot().stage.cameraZoom, 2.2);
  assert.equal(roundTripped.snapshot().stage.cameraPitchDeg, 30);

  const staticHydrated = createGameSession.fromJSON(saved, { quests, bosses });
  assert.equal(staticHydrated.snapshot().xp, 210);

  // Malformed JSON / hydration inputs are rejected cleanly without mutating existing session state.
  for (const badInput of [
    null,
    42,
    [],
    '{not-json',
    { version: 99 },
    { xpPerLevel: 0 },
    { quests: 'bad' },
    { quests: { completed: { q1: { evidence: '   ' } } } },
    { bosses: { shields: { b1: { status: 'hacked', evidence: 'ok' } } } },
    { bosses: { shields: { b1: { status: 'defeated', evidence: '' } } } },
    { stage: { mode: 'admin' } },
    { stage: { cameraZoom: 'far' } },
    JSON.parse('{"__proto__":{"polluted":true}}'),
  ]) {
    assert.throws(() => roundTripped.fromJSON(badInput), TypeError);
  }
  assert.equal(roundTripped.snapshot().xp, 210, 'failed fromJSON must not corrupt existing session');

  // Reserved prototype keys are rejected upfront at session definition time.
  assert.throws(() => createGameSession({ quests: [{ id: 'constructor', xp: 10 }] }), /reserved/);
  assert.throws(() => createGameSession({ bosses: [{ id: '__proto__', title: 'B', shield: 'S' }] }), /reserved/);
});

test('createProceduralSfx synthesizes WebAudio oscillator envelopes and is mute/headless safe', async () => {
  // Headless no-op when AudioContext is unavailable.
  const headless = createProceduralSfx({ audioContextFactory: () => null });
  assert.equal(headless.questComplete(), false);
  assert.equal(headless.bossCleared(), false);
  assert.equal(headless.shieldBlocked(), false);
  assert.equal(headless.levelUp(), false);
  assert.equal(headless.click(), false);
  await headless.close();

  // Mock W3C AudioContext tracking oscillators, gains, mute, and close.
  const oscillators = [];
  let closedCount = 0;
  let resumeCount = 0;
  const mockCtx = {
    currentTime: 1.5,
    state: 'suspended',
    destination: { id: 'dest' },
    resume: async () => {
      resumeCount += 1;
      mockCtx.state = 'running';
    },
    close: async () => {
      closedCount += 1;
    },
    createOscillator: () => {
      const osc = {
        type: 'sine',
        startedAt: null,
        stoppedAt: null,
        connectedTo: null,
        frequency: {
          setValueAtTime: () => {},
          exponentialRampToValueAtTime: () => {},
        },
        connect: (target) => {
          osc.connectedTo = target;
        },
        start: (t) => {
          osc.startedAt = t;
        },
        stop: (t) => {
          osc.stoppedAt = t;
        },
      };
      oscillators.push(osc);
      return osc;
    },
    createGain: () => ({
      gain: {
        setValueAtTime: () => {},
        exponentialRampToValueAtTime: () => {},
      },
      connect: () => {},
    }),
  };

  let createdCount = 0;
  const sfx = createProceduralSfx({
    muted: true,
    audioContextFactory: () => {
      createdCount += 1;
      return mockCtx;
    },
  });
  assert.equal(sfx.isMuted(), true);
  assert.equal(sfx.click(), false);
  assert.equal(createdCount, 0, 'muted SFX must not instantiate AudioContext');

  assert.equal(sfx.setMuted(false), false);
  assert.equal(sfx.click(), true);
  assert.equal(sfx.questComplete(), true);
  assert.equal(sfx.bossCleared(), true);
  assert.equal(sfx.shieldBlocked(), true);
  assert.equal(sfx.levelUp(), true);
  assert.equal(createdCount, 1);
  assert.ok(resumeCount >= 1);
  assert.equal(oscillators.length, 1 + 2 + 3 + 1 + 4);
  for (const osc of oscillators) {
    assert.ok(osc.connectedTo !== null);
    assert.ok(osc.startedAt >= 1.5);
    assert.ok(osc.stoppedAt > osc.startedAt);
  }

  await sfx.close();
  assert.equal(closedCount, 1);
  assert.equal(sfx.click(), false, 'closed SFX must no-op cleanly');
});

test('createStageViewerAdapter enforces click-to-load, GLB limits, reduced-motion, and WebGL/2D fallback', async () => {
  assert.equal(RECOMMENDED_GLB_MAX_BYTES, 3.5 * 1024 * 1024);

  // Rejects external / unsafe glbUrl values upfront.
  for (const badUrl of [
    'https://cdn.example.com/model.glb',
    'http://cdn.example.com/model.glb',
    '//cdn.example.com/model.glb',
    'javascript:alert(1)',
    'data:application/octet-stream,abc',
    '../secret.glb',
  ]) {
    assert.throws(() => createStageViewerAdapter({ glbUrl: badUrl }), TypeError);
  }

  const stage = createStageController({ cameraAngleDeg: 30 });
  const states = [];
  const rendererEvents = [];
  let fetchCalls = 0;
  let rendererCalls = 0;
  let disposedRenderer = 0;

  const adapter = createStageViewerAdapter({
    stage,
    onStateChange: (snap) => states.push(snap.state),
    fetchGlb: () => {
      fetchCalls += 1;
      return buildMinimalGlb({ name: 'StageBeacon' });
    },
    loadRenderer: ({ summary, theme, animation }) => {
      rendererCalls += 1;
      rendererEvents.push(`init:${theme}:${animation}:${summary.triangles}`);
      return {
        triggerAnimation: (anim) => rendererEvents.push(`anim:${anim}`),
        setTheme: (nextTheme) => rendererEvents.push(`theme:${nextTheme}`),
        dispose: () => {
          disposedRenderer += 1;
        },
      };
    },
  });

  // Never fetches or initializes 3D until load() is invoked.
  assert.equal(adapter.snapshot().state, 'idle');
  assert.equal(adapter.snapshot().renderMode, 'none');
  assert.equal(fetchCalls, 0);
  assert.equal(rendererCalls, 0);

  const readySnap = await adapter.load();
  assert.equal(readySnap.state, 'ready');
  assert.equal(readySnap.renderMode, '3d');
  assert.equal(readySnap.glbReport?.ok, true);
  assert.equal(stage.snapshot().glbReport?.ok, true);
  assert.deepEqual(states, ['loading', 'ready']);

  adapter.triggerAnimation('greeting');
  adapter.triggerAnimation('dance');
  adapter.triggerAnimation('battle');
  adapter.triggerAnimation('questComplete');
  adapter.triggerAnimation('shieldHit');
  adapter.triggerAnimation('victory');
  adapter.setTheme('light');
  assert.equal(adapter.snapshot().animation, 'victory');
  assert.equal(adapter.snapshot().theme, 'light');
  assert.throws(() => adapter.triggerAnimation('backflip'), TypeError);
  assert.throws(() => adapter.setTheme('sepia'), TypeError);
  assert.ok(rendererEvents.includes('anim:greeting'));
  assert.ok(rendererEvents.includes('anim:dance'));
  assert.ok(rendererEvents.includes('anim:battle'));
  assert.ok(rendererEvents.includes('anim:questComplete'));
  assert.ok(rendererEvents.includes('anim:shieldHit'));
  assert.ok(rendererEvents.includes('anim:victory'));
  assert.ok(rendererEvents.includes('theme:light'));

  await adapter.dispose();
  assert.equal(disposedRenderer, 1);
  assert.equal(adapter.snapshot().disposed, true);

  // Forced reload disposes old renderer before replacing or falling back, and cleans up failed init handles.
  const forceEvents = [];
  let forceCount = 0;
  const forceAdapter = createStageViewerAdapter({
    fetchGlb: () => buildMinimalGlb({ name: 'ForceStage' }),
    loadRenderer: () => {
      forceCount += 1;
      const id = forceCount;
      forceEvents.push(`create:${id}`);
      if (id === 2) {
        return {
          setTheme: () => {
            throw new Error('theme init boom');
          },
          dispose: () => forceEvents.push(`dispose:${id}`),
        };
      }
      return {
        dispose: () => forceEvents.push(`dispose:${id}`),
      };
    },
  });
  await forceAdapter.load();
  assert.equal(forceAdapter.snapshot().state, 'ready');
  const reloadFallbackSnap = await forceAdapter.load({ force: true });
  assert.equal(reloadFallbackSnap.state, 'fallback');
  assert.deepEqual(forceEvents, ['create:1', 'dispose:1', 'create:2', 'dispose:2']);
  await forceAdapter.dispose();

  // Reduced motion enters fallback (Canvas 2D mode) without fetching GLB or initializing 3D.
  let rmFetched = 0;
  let rmRendered = 0;
  let fallbackDraws = 0;
  const rmAdapter = createStageViewerAdapter({
    prefersReducedMotion: true,
    fetchGlb: () => {
      rmFetched += 1;
      return buildMinimalGlb();
    },
    loadRenderer: () => {
      rmRendered += 1;
      return { ok: true };
    },
    onFallbackRender: () => {
      fallbackDraws += 1;
    },
  });
  const rmSnap = await rmAdapter.load();
  assert.equal(rmSnap.state, 'fallback');
  assert.equal(rmSnap.renderMode, 'canvas2d');
  assert.equal(rmSnap.fallbackReason, 'prefers-reduced-motion');
  assert.equal(rmFetched, 0);
  assert.equal(rmRendered, 0);
  assert.equal(fallbackDraws, 1);
  await rmAdapter.dispose();

  // Invalid GLB or WebGL initialization failure transitions cleanly to fallback.
  const badGlbAdapter = createStageViewerAdapter({
    fetchGlb: () => new Uint8Array([1, 2, 3, 4]),
    loadRenderer: () => ({ ok: true }),
  });
  const badGlbSnap = await badGlbAdapter.load();
  assert.equal(badGlbSnap.state, 'fallback');
  assert.equal(badGlbSnap.renderMode, 'canvas2d');
  assert.match(badGlbSnap.fallbackReason, /GLB validation failed/);
  await badGlbAdapter.dispose();

  const failedRendererAdapter = createStageViewerAdapter({
    fetchGlb: () => buildMinimalGlb(),
    loadRenderer: () => {
      throw new Error('WebGPU adapter missing');
    },
  });
  const failedSnap = await failedRendererAdapter.load();
  assert.equal(failedSnap.state, 'fallback');
  assert.match(failedSnap.fallbackReason, /WebGPU adapter missing/);
  await failedRendererAdapter.dispose();

  // Exceeding 3.5 MiB recommended target adds a warning while remaining within 8 MiB hard limit.
  const baseGlb = buildMinimalGlb({ name: 'LargeBeacon' });
  const baseView = new DataView(baseGlb.buffer, baseGlb.byteOffset, baseGlb.byteLength);
  const jsonLen = baseView.getUint32(12, true);
  const jsonDoc = JSON.parse(new TextDecoder().decode(baseGlb.subarray(20, 20 + jsonLen)));
  const bigBinLen = RECOMMENDED_GLB_MAX_BYTES + 128;
  jsonDoc.buffers[0].byteLength = bigBinLen;
  const rawJson = new TextEncoder().encode(JSON.stringify(jsonDoc));
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const newJsonLen = rawJson.byteLength + jsonPad;
  const totalBigLen = 12 + 8 + newJsonLen + 8 + bigBinLen;
  const bigGlb = new Uint8Array(totalBigLen);
  const bigView = new DataView(bigGlb.buffer);
  bigView.setUint32(0, 0x46546c67, true);
  bigView.setUint32(4, 2, true);
  bigView.setUint32(8, totalBigLen, true);
  bigView.setUint32(12, newJsonLen, true);
  bigView.setUint32(16, 0x4e4f534a, true);
  bigGlb.set(rawJson, 20);
  for (let i = 0; i < jsonPad; i += 1) bigGlb[20 + rawJson.byteLength + i] = 0x20;
  const binHeaderAt = 20 + newJsonLen;
  bigView.setUint32(binHeaderAt, bigBinLen, true);
  bigView.setUint32(binHeaderAt + 4, 0x004e4942, true);
  const origBinStart = 20 + jsonLen + 8;
  bigGlb.set(baseGlb.subarray(origBinStart), binHeaderAt + 8);

  const warnedAdapter = createStageViewerAdapter({
    fetchGlb: () => bigGlb,
    loadRenderer: () => ({ ok: true }),
  });
  const warnedSnap = await warnedAdapter.load();
  assert.equal(warnedSnap.state, 'ready');
  assert.equal(warnedSnap.warnings.length, 1);
  assert.match(warnedSnap.warnings[0], /3\.5 MiB recommended target/);
  await warnedAdapter.dispose();
});

test('createGameAudioBus enforces same-origin clips, ducking, master gain, and procedural fallback', async () => {
  // Reject unsafe URLs and prototype-polluting cue IDs.
  for (const badUrl of [
    'http://evil.example/a.ogg',
    'https://evil.example/a.ogg',
    '//evil.example/a.ogg',
    'javascript:alert(1)',
    'data:audio/wav;base64,AAAA',
    '../secret.ogg',
    '/audio/%2e%2e/secret.ogg',
  ]) {
    assert.throws(() => createGameAudioBus({ clips: { ping: badUrl } }), TypeError);
  }
  assert.throws(
    () => createGameAudioBus({ clips: JSON.parse('{"__proto__":"/a.ogg"}') }),
    TypeError,
  );

  // Headless safety when AudioContext is absent.
  const headlessBus = createGameAudioBus({
    clips: { questComplete: '/audio/quest.ogg' },
    audioContextFactory: () => null,
  });
  assert.equal(await headlessBus.unlock(), false);
  assert.equal(await headlessBus.playCue('questComplete'), false);
  await headlessBus.close();

  // Mock WebAudio context tracking gain nodes, buffer decoding, voice ducking, and fallback.
  const sources = [];
  const gainNodes = [];
  const oscCalls = [];
  let ctxClosed = 0;
  let resumeCalls = 0;

  const mockCtx = {
    currentTime: 2.0,
    state: 'suspended',
    destination: { id: 'dest' },
    resume: async () => {
      resumeCalls += 1;
      mockCtx.state = 'running';
    },
    close: async () => {
      ctxClosed += 1;
    },
    decodeAudioData: async (buf) => ({ byteLength: buf.byteLength, decoded: true }),
    createBufferSource: () => {
      const src = {
        buffer: null,
        connectedTo: null,
        startedAt: null,
        onended: null,
        connect: (target) => {
          src.connectedTo = target;
        },
        start: (t) => {
          src.startedAt = t;
        },
      };
      sources.push(src);
      return src;
    },
    createOscillator: () => {
      const osc = {
        type: 'sine',
        frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
        connect: () => {},
        start: () => {},
        stop: () => {},
      };
      oscCalls.push(osc);
      return osc;
    },
    createGain: () => {
      const node = {
        lastSet: null,
        gain: {
          value: 1,
          setValueAtTime: (val) => {
            node.lastSet = val;
          },
          exponentialRampToValueAtTime: () => {},
        },
        connect: () => {},
      };
      gainNodes.push(node);
      return node;
    },
  };

  const fetchedUrls = [];
  const bus = createGameAudioBus({
    clips: {
      questComplete: '/audio/quest.ogg',
      voiceBriefing: { url: 'audio/briefing.ogg', channel: 'voice', gain: 0.9 },
      brokenClip: '/audio/missing.ogg',
    },
    duckGain: 0.2,
    audioContextFactory: () => mockCtx,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      if (url === '/audio/missing.ogg') {
        return { ok: false, status: 404 };
      }
      return {
        ok: true,
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      };
    },
  });

  assert.equal(await bus.unlock(), true);
  assert.ok(resumeCalls >= 1);
  assert.equal(bus.setMasterGain(0.6), 0.6);
  assert.equal(bus.getMasterGain(), 0.6);
  assert.throws(() => bus.setMasterGain(-0.5), TypeError);

  // Configured clip plays via AudioBufferSourceNode.
  assert.equal(await bus.playCue('questComplete'), true);
  assert.equal(bus.snapshot().lastMode, 'clip');
  assert.deepEqual(fetchedUrls, ['/audio/quest.ogg']);
  assert.equal(sources.length, 1);

  // Voice cue ducks SFX bus until source.onended fires.
  assert.equal(await bus.playCue('voiceBriefing'), true);
  assert.equal(bus.snapshot().ducked, true);
  assert.equal(gainNodes[1].lastSet, 0.2);
  sources[1].onended();
  assert.equal(bus.snapshot().ducked, false);
  assert.equal(gainNodes[1].lastSet, 1);

  // Failed fetch and unconfigured cues automatically fall back to createProceduralSfx routed through bus gain nodes.
  const sfxBusConnections = [];
  const origCreateGain = mockCtx.createGain;
  let routedCtxClosed = 0;
  const routedBus = createGameAudioBus({
    masterGain: 0.4,
    duckGain: 0.15,
    audioContextFactory: () => ({
      ...mockCtx,
      close: async () => {
        routedCtxClosed += 1;
      },
      createGain: () => {
        const g = origCreateGain();
        g.connectedTargets = [];
        g.connect = (t) => g.connectedTargets.push(t);
        sfxBusConnections.push(g);
        return g;
      },
    }),
  });
  assert.equal(await routedBus.playCue('levelUp', { gain: 0.5 }), true);
  assert.equal(routedBus.snapshot().lastMode, 'procedural');
  // Master, SFX, Voice, plus cue gain node + oscillator gain nodes: cueGain connects to sfxGainNode (index 1).
  assert.equal(sfxBusConnections[0].lastSet, 0.4);
  assert.ok(sfxBusConnections.some((n) => n.connectedTargets.includes(sfxBusConnections[1])));
  // Prototype keys on cue name / fallbackPreset safely resolve via Map without hitting Object.prototype.
  assert.equal(await routedBus.playCue('toString', { fallbackPreset: 'constructor' }), true);
  assert.equal(routedBus.snapshot().lastMode, 'procedural');
  await assert.rejects(
    () => routedBus.playCue('click', JSON.parse('{"__proto__":{"polluted":true}}')),
    /forbidden property/,
  );
  await routedBus.close();
  assert.equal(routedCtxClosed, 1);

  assert.equal(await bus.playCue('brokenClip'), true);
  assert.equal(bus.snapshot().lastMode, 'procedural');
  assert.equal(await bus.playCue('levelUp'), true);
  assert.equal(bus.snapshot().lastMode, 'procedural');
  assert.ok(oscCalls.length >= 4);

  // Muted bus suppresses playback cleanly.
  assert.equal(bus.setMuted(true), true);
  assert.equal(bus.isMuted(), true);
  assert.equal(await bus.playCue('questComplete'), false);

  await bus.close();
  assert.equal(ctxClosed, 1);
  assert.equal(await bus.playCue('questComplete'), false);
});

test('createTriageDeck and createApprovalSeal enforce streaks, deferred quest commit, prototype safety, SHA-256 binding, and 10s recall', async () => {
  assert.throws(
    () => createTriageDeck({ items: [{ id: '__proto__', title: 'bad' }] }),
    /reserved/,
  );
  assert.throws(
    () => createTriageDeck({ actions: [{ id: 'constructor', label: 'bad' }] }),
    /reserved/,
  );
  assert.throws(
    () => createTriageDeck(JSON.parse('{"__proto__":{"polluted":true}}')),
    /forbidden property/,
  );

  const session = createGameSession({
    quests: [
      { id: 'q-triage-1', title: 'First Triage', xp: 40 },
      { id: 'q-triage-2', title: 'Second Triage', xp: 60 },
    ],
  });

  const deck = createTriageDeck({
    session,
    items: [
      { id: 'item-1', title: 'Approve invoice', questId: 'q-triage-1', xp: 20 },
      { id: 'item-2', title: 'Review contract', questId: 'q-triage-2', xp: 20 },
      { id: 'item-3', title: 'Archive note', xp: 20 },
    ],
  });

  assert.equal(deck.current()?.id, 'item-1');
  const act1 = deck.act('approve');
  assert.equal(act1.ok, true);
  assert.equal(act1.clarityStreak, 1);
  assert.equal(act1.comboMultiplier, 1);
  // Quest XP is deferred until finalize() so undo() never leaves stale quest completion.
  assert.equal(session.snapshot().xp, 0);

  const act2 = deck.handleKey('a');
  assert.equal(act2.ok, true);
  assert.equal(act2.itemId, 'item-2');
  assert.equal(act2.clarityStreak, 2);
  assert.equal(act2.comboMultiplier, 1.25);
  assert.equal(session.snapshot().xp, 0);

  const undone = deck.undo();
  assert.equal(undone.ok, true);
  assert.equal(undone.restoredItemId, 'item-2');
  assert.equal(undone.clarityStreak, 1);
  assert.equal(deck.current()?.id, 'item-2');

  // Spacebar DOM key (' ') maps to skip cleanly and resets streak.
  const skipped = deck.handleKey(' ');
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.clarityStreak, 0);
  assert.equal(skipped.comboMultiplier, 1);
  assert.equal(deck.current()?.id, 'item-3');

  const act3 = deck.act('reject');
  assert.equal(act3.done, true);
  assert.equal(deck.current(), null);

  // Finalize commits only non-undone decisions (q-triage-1, NOT undone q-triage-2) and locks undo().
  const fin = deck.finalize();
  assert.equal(fin.ok, true);
  assert.equal(fin.finalized, true);
  assert.equal(session.snapshot().xp, 40);
  assert.equal(session.quests.isCompleted('q-triage-1'), true);
  assert.equal(session.quests.isCompleted('q-triage-2'), false);
  assert.equal(deck.undo().ok, false);
  assert.equal(deck.undo().finalized, true);

  // Wax Seal Approval Gate wrapping ../app/approve.mjs.
  const committedSeals = [];
  const recalledSeals = [];
  const gate = createApprovalSeal({
    deferMs: 10_000,
    onCommit: (rec) => committedSeals.push(rec.id),
    onRecall: (rec) => recalledSeals.push(rec.id),
  });

  const env1 = await gate.prepare({ id: 'op-1', payload: 'Publish release v1.4' }, 'Release Sign-Off');
  assert.equal(env1.digest.length, 64);

  // Tampered payload or mismatched digest is rejected.
  await assert.rejects(
    () => gate.confirm({ digest: env1.digest, payload: 'Publish release v1.4 --tampered' }),
    /digest verification failed/,
  );

  // Confirm arms 10s recall queue; recall(id) cancels before commit.
  const c1 = await gate.confirm({ digest: env1.digest, payload: env1.payload });
  assert.equal(c1.status, 'pending');
  assert.equal(c1.deferMs, 10_000);
  assert.equal(gate.snapshot().pendingCount, 1);

  // Duplicate active pending id is rejected before mutating pending state.
  await assert.rejects(
    () => gate.confirm({ id: 'op-1', digest: env1.digest, payload: env1.payload }),
    /already pending/,
  );
  assert.equal(gate.snapshot().pendingCount, 1);

  const rec1 = gate.recall('op-1');
  assert.equal(rec1.ok, true);
  assert.equal(rec1.status, 'recalled');
  assert.deepEqual(recalledSeals, ['op-1']);
  assert.equal(gate.snapshot().pendingCount, 0);

  // Confirm a second seal and flush() to commit immediately.
  const env2 = await gate.prepare({ id: 'op-2', payload: 'Deploy worker' }, 'Deploy Sign-Off');
  const c2 = await gate.confirm({ digest: env2.digest, payload: env2.payload });
  assert.equal(c2.status, 'pending');
  const flushed = gate.flush();
  assert.equal(flushed.ok, true);
  assert.deepEqual(flushed.committedIds, ['op-2']);
  assert.deepEqual(committedSeals, ['op-2']);
  assert.equal(gate.snapshot().committedCount, 1);

  // Immediate commit when deferMs: 0.
  const env3 = await gate.prepare({ id: 'op-3', payload: 'Immediate op' }, 'Immediate');
  const c3 = await gate.confirm({ digest: env3.digest, payload: env3.payload, deferMs: 0 });
  assert.equal(c3.status, 'committed');
  assert.equal(c3.deferMs, 0);
  assert.deepEqual(committedSeals, ['op-2', 'op-3']);

  gate.dispose();
  assert.equal(gate.snapshot().disposed, true);

  // Regression: per-call deferMs, custom intervalMs/countdownSeconds snapshot, ID reservation,
  // throwing onCommit during flush, and dispose() race across async verification.
  const customGate = createApprovalSeal({ intervalMs: 25, countdownSeconds: 2 });
  assert.equal(customGate.snapshot().deferMs, 50);
  const pA = await customGate.prepare({ id: 'seal-1', payload: 'same-payload' }, 'Explicit seal-1');
  const pB = await customGate.prepare({ payload: 'same-payload' }, 'Auto seal-2');
  assert.equal(pA.id, 'seal-1');
  assert.equal(pB.id, 'seal-2');
  const cA = await customGate.confirm({ digest: pA.digest, payload: pA.payload, id: 'seal-1', deferMs: 120 });
  const cB = await customGate.confirm({ digest: pB.digest, payload: pB.payload, deferMs: 20 });
  assert.equal(cA.id, 'seal-1');
  assert.equal(cB.id, 'seal-2');
  await new Promise((r) => setTimeout(r, 55));
  assert.equal(customGate.snapshot().committedCount, 1);
  assert.equal(customGate.snapshot().pendingCount, 1);
  assert.equal(customGate.snapshot().activeIds[0], 'seal-1');
  customGate.dispose();

  const throwingCommits = [];
  const flushGate = createApprovalSeal({
    deferMs: 10_000,
    onCommit: (rec) => {
      throwingCommits.push(rec.id);
      if (rec.id === 'b') {
        throw new Error('sync commit failure');
      }
    },
  });
  const fa = await flushGate.prepare({ id: 'a', payload: 'op-a' });
  const fb = await flushGate.prepare({ id: 'b', payload: 'op-b' });
  await flushGate.confirm({ digest: fa.digest, payload: fa.payload });
  await flushGate.confirm({ digest: fb.digest, payload: fb.payload });
  flushGate.flush();
  assert.equal(flushGate.snapshot().pendingCount, 0);
  assert.equal(flushGate.snapshot().committedCount, 2);
  assert.deepEqual(throwingCommits.sort(), ['a', 'b']);
  flushGate.dispose();

  const raceCommits = [];
  const raceGate = createApprovalSeal({
    deferMs: 10,
    onCommit: (rec) => raceCommits.push(rec.id),
  });
  const racePrep = await raceGate.prepare({ id: 'race-1', payload: 'race-op' });
  const confirmPromise = raceGate.confirm({ digest: racePrep.digest, payload: racePrep.payload });
  raceGate.dispose();
  await assert.rejects(() => confirmPromise, /disposed/);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(raceCommits, []);

  // Regression: duplicate confirm() without explicit id for a single prepared digest is rejected while pending.
  const dupGate = createApprovalSeal({ deferMs: 10_000 });
  const dupPrep = await dupGate.prepare({ id: 'publish', payload: 'release-1' });
  const firstConfirm = await dupGate.confirm({ digest: dupPrep.digest, payload: dupPrep.payload });
  assert.equal(firstConfirm.id, 'publish');
  await assert.rejects(
    () => dupGate.confirm({ digest: dupPrep.digest, payload: dupPrep.payload }),
    /already pending/,
  );
  assert.equal(dupGate.snapshot().pendingCount, 1);
  dupGate.dispose();

  // Regression: unknown questId between valid quests in finalize() still awards later valid XP and reports questErrors.
  const errSession = createGameSession({
    quests: [
      { id: 'q-ok-1', title: 'Valid 1', xp: 10 },
      { id: 'q-ok-2', title: 'Valid 2', xp: 20 },
    ],
  });
  const errDeck = createTriageDeck({
    session: errSession,
    items: [
      { id: 'd1', questId: 'q-ok-1', xp: 10 },
      { id: 'd2', questId: 'q-removed', xp: 10 },
      { id: 'd3', questId: 'q-ok-2', xp: 20 },
    ],
  });
  errDeck.act('approve');
  errDeck.act('approve');
  errDeck.act('approve');
  const errFin = errDeck.finalize();
  assert.equal(errFin.ok, false);
  assert.equal(errFin.questErrors.length, 1);
  assert.equal(errFin.questErrors[0].questId, 'q-removed');
  assert.equal(errSession.snapshot().xp, 30);
  const errFinRepeat = errDeck.finalize();
  assert.equal(errFinRepeat.ok, false);
  assert.equal(errFinRepeat.alreadyFinalized, true);
  assert.equal(errFinRepeat.questErrors.length, 1);
});
