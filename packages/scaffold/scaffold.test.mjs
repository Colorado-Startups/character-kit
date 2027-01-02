// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runGameConformance } from '../../conformance/index.mjs';
import { validateProductLock } from '../../pin/index.mjs';
import { DEFAULT_OSS_MODEL_IDS } from '../../registry/index.mjs';
import { WORKERS_AI_REGISTRY } from '../../registry/workers-ai.mjs';
import { validateStoreApp } from '../../store/policy-check.mjs';
import { assertStrictCspHtml, buildMinimalGlb } from '../game/index.mjs';
import { buildServerJson } from '../pack/index.mjs';
import {
  generateStoreAppFiles,
  generateStoreProFiles,
  scaffoldCharacterApp,
  STARTER_ARCHETYPES,
  validateBlueprint,
} from './index.mjs';

test('validateBlueprint enforces clean slugs, disclosure, non-PRC tokens, and OSS defaults', () => {
  const bad = validateBlueprint({
    id: 'deepseek-app',
    name: 'Bad \u2014 App',
    tagline: 'Broken',
    disclosure: 'No mention here',
    distribution: { linuxFree: false },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes('excluded PRC')));
  assert.ok(bad.errors.some((e) => e.includes('em dashes')));
  assert.ok(bad.errors.some((e) => e.includes('AI-powered')));
  assert.ok(bad.errors.some((e) => e.includes('linuxFree')));

  const badTools = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint\nInject',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    domainTools: ['game_state', 'bad-tool-name'],
    bundleIdPrefix: 'BadPrefix',
    assetPipelines: { ossFirst: false },
  });
  assert.equal(badTools.ok, false);
  assert.ok(badTools.errors.some((e) => e.includes('control, newline')));
  assert.ok(badTools.errors.some((e) => e.includes('collides')));
  assert.ok(badTools.errors.some((e) => e.includes('domainTool')));
  assert.ok(badTools.errors.some((e) => e.includes('bundleIdPrefix')));
  assert.ok(badTools.errors.some((e) => e.includes('ossFirst')));

  const good = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    pronunciation: 'FORJ-mint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI. Verify outputs before shipping.',
    archetype: 'workflow',
  });
  assert.equal(good.ok, true, good.errors.join('; '));
  assert.equal(good.blueprint.kitVersion, '1.10.2');
  assert.equal(good.blueprint.kitCommitSha, null);
  assert.equal(good.blueprint.assetPipelines.ossFirst, true);
  assert.deepEqual([...good.blueprint.assetPipelines.models], [...DEFAULT_OSS_MODEL_IDS]);
  assert.equal(good.blueprint.assetPipelines.optionalPaidAdapters.meshy3d, false);
  assert.equal(good.blueprint.assetPipelines.optionalPaidAdapters.briaFibo2, false);
  assert.equal(good.blueprint.workersAi.enabled, false);
  assert.equal(good.blueprint.workersAi.binding, 'AI');
  assert.equal(good.blueprint.workersAi.textModel, WORKERS_AI_REGISTRY.defaultModelIds.text);
  assert.equal(good.blueprint.workersAi.embeddingModel, WORKERS_AI_REGISTRY.defaultModelIds.embedding);
  assert.equal(good.blueprint.workersAi.imageModel, WORKERS_AI_REGISTRY.defaultModelIds.image);
  assert.equal(good.blueprint.workersAi.asrModel, WORKERS_AI_REGISTRY.defaultModelIds.speech);
  assert.equal(good.blueprint.distribution.storePriceUsd, 99);

  const validSha = 'a'.repeat(40);
  const withSha = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    kitCommitSha: validSha,
  });
  assert.equal(withSha.ok, true, withSha.errors.join('; '));
  assert.equal(withSha.blueprint.kitCommitSha, validSha);

  const emptySha = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    kitCommitSha: '   ',
  });
  assert.equal(emptySha.ok, true, emptySha.errors.join('; '));
  assert.equal(emptySha.blueprint.kitCommitSha, null);

  for (const badSha of ['not-a-sha', 'A'.repeat(40), 123]) {
    const res = validateBlueprint({
      id: 'forgemint',
      name: 'Forgemint',
      tagline: 'Builds verified startup playbooks.',
      disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
      kitCommitSha: badSha,
    });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('kitCommitSha')));
  }

  const badModel = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    assetPipelines: { models: ['comfyui-trellis-mit'] },
  });
  assert.equal(badModel.ok, false);
  assert.ok(badModel.errors.some((e) => e.includes('Excluded PRC or non-commercial model ID')));

  const badBracketModel = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    assetPipelines: { models: ['FLUX.1 [dev]'] },
  });
  assert.equal(badBracketModel.ok, false);
  assert.ok(badBracketModel.errors.some((e) => e.includes('FLUX.1 [dev]')));

  const unknownModel = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    assetPipelines: { models: ['unknown-oss-tool'] },
  });
  assert.equal(unknownModel.ok, false);
  assert.ok(unknownModel.errors.some((e) => e.includes('Unknown OSS creative stack tool ID')));

  const emptyModels = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    assetPipelines: { models: [] },
  });
  assert.equal(emptyModels.ok, true, emptyModels.errors.join('; '));
  assert.deepEqual([...emptyModels.blueprint.assetPipelines.models], [...DEFAULT_OSS_MODEL_IDS]);

  const reservedIds = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source Hero Agent powered by AI.',
    quests: [{ id: 'prototype', title: 'Build a prototype', xp: 50 }],
    bossAudits: [{ id: 'constructor', title: 'Bad Boss', shield: 'Shield 1', xp: 50 }],
  });
  assert.equal(reservedIds.ok, false);
  assert.ok(reservedIds.errors.some((e) => e.includes('quests[0].id') && e.includes('reserved')));
  assert.ok(reservedIds.errors.some((e) => e.includes('bossAudits[0].id') && e.includes('reserved')));
});

test('scaffoldCharacterApp emits deterministic files across all 5 starter archetypes', () => {
  for (const archetype of Object.keys(STARTER_ARCHETYPES)) {
    const res = scaffoldCharacterApp({
      id: `sample-${archetype}`,
      name: `Sample ${archetype}`,
      tagline: `Sample ${archetype} Hero Agent app.`,
      disclosure: `Sample ${archetype} is an open-source Hero Agent powered by AI.`,
      archetype,
    });
    assert.equal(res.ok, true);
    assert.ok(res.engineFiles['package.json']);
    assert.ok(res.engineFiles[`blueprints/sample-${archetype}.yaml`]);
    assert.ok(res.engineFiles['worker/src/index.mjs']);
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes('createMcpWorkerHandler'));
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes('createServerCardHandler'));
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes('createGameSession'));
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes('record_boss_audit'));
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes("ctx?.auth?.via === 'none'"));
    assert.equal(res.engineFiles['worker/src/index.mjs'].includes('protocolVersions'), false);
    assert.ok(res.engineFiles['tests/conformance.test.mjs'].includes('runGameConformance'));
    assert.ok(res.engineFiles['tests/conformance.test.mjs'].includes('runMcpConformance'));
    assert.ok(res.engineFiles['tests/conformance.test.mjs'].includes('runSkeletonConformance'));
    const wranglerCfg = JSON.parse(res.engineFiles['worker/wrangler.jsonc']);
    assert.deepEqual(wranglerCfg.assets.run_worker_first, [
      '/mcp',
      '/mcp/server-card',
      '/api/*',
      '/health',
    ]);
    assert.ok(res.engineFiles['game/public/index.html']);
    assert.ok(res.engineFiles['game/public/index.html'].includes('data-camera-preset="hero"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('data-camera-preset="orbit"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('data-camera-preset="inspect"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="cameraZoom"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="cameraPitch"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="ossStack"'));
    assert.equal(res.engineFiles['game/public/approve.html'], res.storeAppFiles['app/src/approve.html']);
    assert.equal(res.engineFiles['game/public/approve.js'], res.storeAppFiles['app/src/approve.js']);
    assert.equal(res.engineFiles['game/public/app.mjs'].includes('@colorado-startups/'), false);
    assert.ok(Buffer.byteLength(res.engineFiles['game/public/app.mjs'], 'utf8') < 15_360);
    assert.ok(res.engineFiles['game/public/app.mjs'].includes('bootCharacterApp'));
    assert.ok(res.engineFiles['game/public/app.mjs'].includes('AudioContext'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="loadStageBtn"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="themeToggle"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="audioCueSelect"'));
    assert.ok(res.engineFiles['game/public/index.html'].includes('id="waxSeal"'));
    assert.ok(res.engineFiles['scripts/blender-export-glb.py'].includes('SPDX-License-Identifier: Apache-2.0'));
    assert.ok(res.engineFiles['scripts/blender-export-glb.py'].includes('export_draco_mesh_compression_enable=False'));
    assert.equal(Object.hasOwn(wranglerCfg, 'ai'), false);
    assert.equal(res.engineFiles['worker/src/index.mjs'].includes('createWorkersAiClient'), false);
    assert.ok(res.engineFiles['.github/workflows/linux-build.yml'].includes('@v1.10.2'));
    assert.ok(res.storeAppFiles['.github/workflows/store-build.yml'].includes('@v1.10.2'));
    const linuxConf = JSON.parse(res.engineFiles['desktop-linux/src-tauri/tauri.conf.json']);
    assert.equal(linuxConf.app.windows.length, 1);
    assert.ok(linuxConf.app.security.csp.includes("connect-src 'self' ipc: http://ipc.localhost"));
    assert.ok(linuxConf.app.security.csp.includes("img-src 'self' data: blob:"));
    assert.ok(linuxConf.app.security.csp.includes("media-src 'self'"));
    assert.ok(linuxConf.app.security.csp.includes("object-src 'none'; base-uri 'none'; form-action 'none'"));
    const storeConf = JSON.parse(res.storeAppFiles['app/src-tauri/tauri.conf.json']);
    assert.equal(storeConf.bundle.category, 'Productivity');
    assert.ok(storeConf.app.security.csp.includes("img-src 'self' data: blob:"));
    assert.ok(storeConf.app.security.csp.includes("media-src 'self'"));
    assert.ok(storeConf.app.security.csp.includes("object-src 'none'; base-uri 'none'; form-action 'none'"));
    assert.equal(res.storeAppFiles['app/src-tauri/Info.plist'].includes('LSApplicationCategoryType'), false);
    assert.deepEqual(linuxConf.bundle.icon, ['icons/icon.png']);
    assert.equal(
      res.engineFiles['desktop-linux/src-tauri/capabilities/main.json'],
      res.storeAppFiles['app/src-tauri/capabilities/main.json'],
    );
    assert.equal(
      res.engineFiles['desktop-linux/src-tauri/capabilities/approve.json'],
      res.storeAppFiles['app/src-tauri/capabilities/approve.json'],
    );
    assert.ok(res.engineFiles['desktop-linux/src-tauri/Cargo.toml']);
    assert.equal(res.storeAppFiles, res.storeProFiles);
    assert.ok(res.storeAppFiles['product.lock']);
    assert.ok(res.storeAppFiles['app/src-tauri/tauri.conf.json']);
    assert.match(res.storeAppFiles['app/src/approve.html'], /http-equiv="Content-Security-Policy"/);
    assert.ok(res.storeAppFiles['app/src/approve.html'].includes("default-src 'self' ipc:"));
    assert.ok(res.storeAppFiles['app/src/approve.js'].includes('plugin:character-kit|approve_ready'));
    assert.ok(res.storeAppFiles['app/src/approve.js'].includes('plugin:character-kit|approve_answer'));
    assert.ok(res.storeAppFiles['scripts/prepare-bundle.mjs'].includes('--source'));
    assert.ok(res.storeAppFiles['.github/workflows/store-build.yml'].includes('bundle-script: ""'));
    assert.ok(res.storeAppFiles['app/test/store.test.mjs'].includes('validateStoreApp'));

    const storePkg = JSON.parse(res.storeAppFiles['package.json']);
    assert.equal(storePkg.name, `sample-${archetype}-app`);
    assert.ok(res.engineFiles[`blueprints/sample-${archetype}.yaml`].includes('store_app: true'));
    assert.ok(res.storeAppFiles['app/src-tauri/Cargo.toml'].includes(`name = "sample-${archetype}-app"`));
    assert.ok(res.storeAppFiles['app/src-tauri/Cargo.toml'].includes(`name = "sample_${archetype}_app_lib"`));
    assert.ok(res.storeAppFiles['app/src-tauri/src/main.rs'].includes(`sample_${archetype}_app_lib::run()`));

    const mainCap = JSON.parse(res.storeAppFiles['app/src-tauri/capabilities/main.json']);
    assert.deepEqual(mainCap.permissions, ['core:default', 'character-kit:default']);
    const approveCap = JSON.parse(res.storeAppFiles['app/src-tauri/capabilities/approve.json']);
    assert.deepEqual(approveCap.permissions, [
      'core:event:allow-listen',
      'core:event:allow-unlisten',
      'character-kit:approve',
    ]);

    // Generated HTML passes strict CSP (zero inline scripts or handlers)
    const csp = assertStrictCspHtml(res.engineFiles['game/public/index.html']);
    assert.equal(csp.ok, true, csp.errors.join('; '));
    const linuxApproveCsp = assertStrictCspHtml(res.engineFiles['game/public/approve.html']);
    assert.equal(linuxApproveCsp.ok, true, linuxApproveCsp.errors.join('; '));
    const approveCsp = assertStrictCspHtml(res.storeAppFiles['app/src/approve.html']);
    assert.equal(approveCsp.ok, true, approveCsp.errors.join('; '));

    // Generated product.lock passes pin validator with deterministic updated_at
    const parsedLock = JSON.parse(res.storeAppFiles['product.lock']);
    assert.equal(parsedLock.updated_at, '2026-12-15T00:00:00Z');
    const lockCheck = validateProductLock(parsedLock, { expectedRepo: `example-org/sample-${archetype}` });
    assert.equal(lockCheck.ok, true, lockCheck.errors.join('; '));

    // Generated pack config passes buildServerJson and AppxManifest keeps only the 4 Store placeholders
    const packCfg = JSON.parse(res.engineFiles['pack/pack.config.json']);
    const serverJson = buildServerJson(packCfg.serverJson);
    assert.equal(serverJson.title, `Sample ${archetype}`);

    const appx = res.storeAppFiles['app/src-tauri/windows/AppxManifest.xml'];
    assert.ok(appx.includes(`Executable="sample-${archetype}-app.exe"`));
    const substitutedAppx = appx
      .replaceAll('{{IDENTITY_NAME}}', 'Placeholder.App')
      .replaceAll('{{VERSION}}', '1.0.0.0')
      .replaceAll('{{PUBLISHER}}', 'CN=Placeholder')
      .replaceAll('{{PUBLISHER_DISPLAY_NAME}}', 'Placeholder');
    assert.equal(/\{\{[A-Za-z0-9_]+\}\}/.test(substitutedAppx), false);
    assert.ok(res.storeAppFiles['app/src-tauri/src/main.rs']);
    assert.ok(res.storeAppFiles['app/src-tauri/src/lib.rs'].includes('PluginConfig::new'));
    assert.ok(res.engineFiles['desktop-linux/src-tauri/src/main.rs']);
    assert.ok(res.engineFiles['desktop-linux/src-tauri/src/lib.rs'].includes('PluginConfig::new'));

    // Zero em dashes, spaced en dashes, or forbidden words anywhere in generated files
    const forbiddenWordRe = new RegExp(`\\b${['rit', 'uals?'].join('')}\\b`, 'i');
    for (const [path, content] of Object.entries({ ...res.engineFiles, ...res.storeAppFiles })) {
      assert.equal(content.includes('\u2014'), false, `${path} contains forbidden em dash`);
      assert.equal(content.includes(' \u2013 '), false, `${path} contains forbidden spaced en dash`);
      assert.equal(forbiddenWordRe.test(content), false, `${path} contains forbidden terminology`);
    }
  }
});

test('scaffoldCharacterApp keeps generateStoreProFiles alias and honors storeApp/storePro=false suppression', () => {
  assert.equal(generateStoreProFiles, generateStoreAppFiles);
  for (const distFlag of [{ storeApp: false }, { storePro: false }]) {
    const res = scaffoldCharacterApp({
      id: 'engine-only-app',
      name: 'Engine Only',
      tagline: 'Public Linux engine without a Store wrapper.',
      disclosure: 'Engine Only is an open-source Hero Agent powered by AI.',
      distribution: distFlag,
    });
    assert.equal(res.blueprint.distribution.storeApp, false);
    assert.equal(res.blueprint.distribution.storePro, false);
    assert.deepEqual(res.storeAppFiles, {});
    assert.deepEqual(res.storeProFiles, {});
    assert.ok(res.engineFiles['blueprints/engine-only-app.yaml'].includes('store_app: false'));
  }
});

function loadScaffoldedWorker(res) {
  const workerEntryUrl = new URL('../worker/index.mjs', import.meta.url).href;
  const gameEntryUrl = new URL('../game/index.mjs', import.meta.url).href;
  const workerSource = res.engineFiles['worker/src/index.mjs']
    .replaceAll("'@colorado-startups/character-kit/worker'", JSON.stringify(workerEntryUrl))
    .replaceAll("'@colorado-startups/character-kit/game'", JSON.stringify(gameEntryUrl));
  return import(`data:text/javascript;charset=utf-8,${encodeURIComponent(workerSource)}`);
}

test('scaffoldCharacterApp truncates server.json and normalizes lone surrogates without crashing Worker', async () => {
  const res = scaffoldCharacterApp({
    id: 'unicode-app',
    name: `${'a'.repeat(99)}\u{1F680}overflow`,
    tagline: `${'\u{1F680}'.repeat(105)}`,
    disclosure: 'Unicode App is an open-source Hero Agent powered by AI.',
  });
  const packCfg = JSON.parse(res.engineFiles['pack/pack.config.json']);
  assert.equal(packCfg.serverJson.title, `${'a'.repeat(99)}\u{1F680}`);
  assert.equal(Array.from(packCfg.serverJson.title).length, 100);
  assert.equal(packCfg.serverJson.title.isWellFormed(), true);
  assert.equal(packCfg.serverJson.description, '\u{1F680}'.repeat(100));
  assert.equal(Array.from(packCfg.serverJson.description).length, 100);
  assert.equal(packCfg.serverJson.description.isWellFormed(), true);
  const serverJson = buildServerJson(packCfg.serverJson);
  assert.equal(serverJson.title, packCfg.serverJson.title);
  assert.equal(serverJson.description, packCfg.serverJson.description);

  const loneRes = scaffoldCharacterApp({
    id: 'lone-surrogate-app',
    name: 'Lone \uD800 Name',
    tagline: 'Lone \uDC00 Tagline',
    disclosure: 'Lone Surrogate App is an open-source Hero Agent powered by AI.',
  });
  const lonePack = JSON.parse(loneRes.engineFiles['pack/pack.config.json']);
  assert.equal(lonePack.serverJson.title.isWellFormed(), true);
  assert.equal(lonePack.serverJson.description.isWellFormed(), true);
  assert.equal(lonePack.serverJson.title, 'Lone \uFFFD Name');
  assert.equal(lonePack.serverJson.description, 'Lone \uFFFD Tagline');

  const loneMod = await loadScaffoldedWorker(loneRes);
  const cardRes = await loneMod.default.fetch(
    new Request('https://lone-surrogate-app.example.workers.dev/mcp/server-card'),
    {},
    {},
  );
  assert.equal(cardRes.status, 200);
  const card = await cardRes.json();
  assert.equal(card.title, 'Lone \uFFFD Name');
  assert.equal(card.description, 'Lone \uFFFD Tagline');
});

test('scaffolded Worker serves health, server-card, combined boss/quest level, and record_boss_audit', async () => {
  const res = scaffoldCharacterApp({
    id: 'runtime-demo',
    name: 'Runtime Demo',
    tagline: 'Verifies scaffolded worker runtime.',
    disclosure: 'Runtime Demo is an open-source Hero Agent powered by AI.',
    archetype: 'workflow',
  });

  const mod = await loadScaffoldedWorker(res);

  const state = mod.createAppState();
  assert.equal(state.snapshot().xp, 0);
  assert.equal(state.snapshot().level, 1);
  state.bosses.recordAudit('siren-secrets', { passed: true, evidence: 'csp-verified' });
  assert.equal(state.snapshot().xp, 180);
  assert.equal(state.snapshot().level, 2);

  const publicHandler = mod.createWorkerHandler();
  for (const path of ['/api/health', '/health']) {
    const healthRes = await publicHandler(new Request(`https://example.com${path}`));
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), {
      ok: true,
      character: 'runtime-demo',
      version: '0.1.0',
    });
  }

  const httpsOriginCardRes = await mod.default.fetch(
    new Request('https://my-app.my-sub.workers.dev/mcp/server-card'),
    {},
    {},
  );
  assert.equal(httpsOriginCardRes.status, 200);
  const httpsOriginCard = await httpsOriginCardRes.json();
  assert.equal(httpsOriginCard.remotes[0].url, 'https://my-app.my-sub.workers.dev/mcp');

  const envOverrideCardRes = await mod.default.fetch(
    new Request('http://127.0.0.1:8787/mcp/server-card'),
    { MCP_REMOTE_URL: 'https://env-edge.example.com/mcp/' },
    {},
  );
  assert.equal(envOverrideCardRes.status, 200);
  const envOverrideCard = await envOverrideCardRes.json();
  assert.equal(envOverrideCard.remotes[0].url, 'https://env-edge.example.com/mcp');

  const localFallbackCardRes = await mod.default.fetch(
    new Request('http://127.0.0.1:8787/mcp/server-card'),
    {},
    {},
  );
  assert.equal(localFallbackCardRes.status, 200);
  const localFallbackCard = await localFallbackCardRes.json();
  assert.equal(localFallbackCard.remotes[0].url, 'https://runtime-demo-mcp.workers.dev/mcp');

  const authHandler = mod.createWorkerHandler({
    auth: { mode: 'bearer', bearerSecret: 'bearer-test-fixture-value' },
    remoteUrl: 'https://custom-edge.example.com/mcp',
  });
  const customCardRes = await authHandler(new Request('https://example.com/mcp/server-card'));
  assert.equal(customCardRes.status, 200);
  const customCard = await customCardRes.json();
  assert.equal(customCard.remotes[0].url, 'https://custom-edge.example.com/mcp');

  const auditRes = await authHandler(
    new Request('https://example.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer bearer-test-fixture-value',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'game_act',
          arguments: {
            action: 'record_boss_audit',
            targetId: 'siren-secrets',
            evidence: 'verified-csp-headers',
          },
        },
      }),
    }),
  );
  assert.equal(auditRes.status, 200);
  const auditJson = await auditRes.json();
  assert.equal(auditJson.result.structuredContent.ok, true);
  assert.equal(auditJson.result.structuredContent.result.status, 'defeated');

  const stateRes = await authHandler(
    new Request('https://example.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer bearer-test-fixture-value',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'game_state',
          arguments: {},
        },
      }),
    }),
  );
  assert.equal(stateRes.status, 200);
  const stateJson = await stateRes.json();
  assert.equal(stateJson.result.structuredContent.xp, 180);
  assert.equal(stateJson.result.structuredContent.level, 2);
});

test('workflow templates pin kitCommitSha with version comment when provided', () => {
  const kitCommitSha = 'b'.repeat(40);
  const res = scaffoldCharacterApp({
    id: 'sha-pinned-app',
    name: 'SHA Pinned App',
    tagline: 'Pins reusable workflows to a commit SHA.',
    disclosure: 'SHA Pinned App is an open-source Hero Agent powered by AI.',
    kitVersion: '1.2.0',
    kitCommitSha,
  });
  assert.ok(
    res.engineFiles['.github/workflows/linux-build.yml'].includes(`@${kitCommitSha} # v1.2.0`),
  );
  assert.ok(
    res.storeAppFiles['.github/workflows/store-build.yml'].includes(`@${kitCommitSha} # v1.2.0`),
  );
  assert.ok(
    res.engineFiles['.github/workflows/ci.yml'].includes(
      'uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
    ),
  );
  assert.equal(
    res.engineFiles['.github/workflows/ci.yml'].includes(
      '949feb2413d6458794dcd2491c4babbbce0c15c1',
    ),
    false,
  );
});

test('offline temp-dir E2E: scaffolded engine passes conformance, CSP, stage boot, and Linux Store policy', async () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const tmpRoot = mkdtempSync(join(tmpdir(), 'character-kit-e2e-'));
  try {
    const engineDir = join(tmpRoot, 'engine');
    const res = scaffoldCharacterApp({
      id: 'e2e-beacon',
      name: 'E2E Beacon',
      tagline: 'Offline E2E verification Hero Agent app.',
      disclosure: 'E2E Beacon is an open-source Hero Agent powered by AI.',
      archetype: 'directory',
    });

    for (const [relPath, content] of Object.entries(res.engineFiles)) {
      const dest = join(engineDir, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }

    const scopeDir = join(engineDir, 'node_modules', '@colorado-startups');
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(repoRoot, join(scopeDir, 'character-kit'), 'junction');

    const iconDest = join(engineDir, 'desktop-linux', 'src-tauri', 'icons', 'icon.png');
    mkdirSync(dirname(iconDest), { recursive: true });
    copyFileSync(join(repoRoot, 'sample-app', 'src-tauri', 'icons', '32x32.png'), iconDest);

    const workerUrl = pathToFileURL(join(engineDir, 'worker', 'src', 'index.mjs')).href;
    const mod = await import(workerUrl);

    const stageHtml = readFileSync(join(engineDir, 'game', 'public', 'index.html'), 'utf8');
    const glbBytes = buildMinimalGlb({ name: res.blueprint.name });
    const conformance = await runGameConformance({
      handler: mod.default.fetch,
      mcpPath: '/mcp',
      serverCardPath: '/mcp/server-card',
      expectServerCard: true,
      authMode: 'none',
      html: stageHtml,
      glbBytes,
    });
    assert.equal(conformance.passed, true);
    assert.ok(conformance.checks.includes('game:server-card'));
    assert.ok(conformance.checks.includes('game:strict-csp-html'));
    assert.ok(conformance.checks.includes('game:glb-buffer'));

    const approveHtml = readFileSync(join(engineDir, 'game', 'public', 'approve.html'), 'utf8');
    const approveCsp = assertStrictCspHtml(approveHtml);
    assert.equal(approveCsp.ok, true, approveCsp.errors.join('; '));

    const stageMod = await import(pathToFileURL(join(engineDir, 'game', 'public', 'app.mjs')).href);
    const booted = stageMod.bootCharacterApp(null);
    assert.equal(booted.cameraPreset, 'hero');
    assert.deepEqual(booted.ossModels, [...DEFAULT_OSS_MODEL_IDS]);
    assert.equal(booted.playCue('click'), false);

    // Exercise stage presets, zoom/pitch sliders, OSS summary, and mute-respecting WebAudio cues.
    const makeEl = (tag = 'div') => {
      const listeners = new Map();
      const attrs = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        textContent: '',
        value: '',
        className: '',
        dataset: {},
        children: [],
        appendChild(child) {
          el.children.push(child);
          return child;
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        addEventListener(type, fn) {
          listeners.set(type, fn);
        },
        trigger(type) {
          listeners.get(type)?.({ type, target: el });
        },
      };
      return el;
    };

    const els = {
      wizard: makeEl('section'),
      bosses: makeEl('section'),
      ossStack: makeEl('section'),
      sampleToggle: makeEl('button'),
      motionToggle: makeEl('button'),
      muteToggle: makeEl('button'),
      audioCueBtn: makeEl('button'),
      cameraZoom: makeEl('input'),
      cameraZoomValue: makeEl('output'),
      cameraPitch: makeEl('input'),
      cameraPitchValue: makeEl('output'),
      cameraStatus: makeEl('p'),
      presetHero: Object.assign(makeEl('button'), { dataset: { cameraPreset: 'hero' } }),
      presetOrbit: Object.assign(makeEl('button'), { dataset: { cameraPreset: 'orbit' } }),
      presetInspect: Object.assign(makeEl('button'), { dataset: { cameraPreset: 'inspect' } }),
    };
    const presetList = [els.presetHero, els.presetOrbit, els.presetInspect];
    const mockDoc = {
      getElementById(id) {
        return els[id] ?? null;
      },
      querySelectorAll(sel) {
        return sel === '[data-camera-preset]' ? presetList : [];
      },
      createElement(tag) {
        return makeEl(tag);
      },
    };

    let audioCreations = 0;
    let oscCount = 0;
    const prevAudioCtx = globalThis.AudioContext;
    globalThis.AudioContext = class MockAudioContext {
      constructor() {
        audioCreations += 1;
        this.currentTime = 0;
        this.state = 'running';
        this.destination = {};
      }
      createOscillator() {
        oscCount += 1;
        return {
          type: 'sine',
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
    };
    try {
      const uiState = stageMod.bootCharacterApp(mockDoc);
      assert.equal(els.ossStack.children[2].children.length, DEFAULT_OSS_MODEL_IDS.length);

      els.presetOrbit.trigger('click');
      assert.equal(uiState.cameraPreset, 'orbit');
      assert.equal(uiState.cameraAngleDeg, 45);
      assert.equal(uiState.cameraZoom, 1.2);
      assert.equal(uiState.cameraPitchDeg, 20);
      assert.equal(els.presetOrbit.getAttribute('aria-pressed'), 'true');
      assert.equal(els.presetHero.getAttribute('aria-pressed'), 'false');
      assert.equal(audioCreations, 1);
      assert.equal(oscCount, 1);

      els.presetInspect.trigger('click');
      assert.equal(uiState.cameraPreset, 'inspect');
      assert.equal(uiState.cameraZoom, 2);
      assert.equal(uiState.cameraPitchDeg, 6);

      els.cameraZoom.value = '9';
      els.cameraZoom.trigger('input');
      assert.equal(uiState.cameraZoom, 3);

      els.cameraPitch.value = '-90';
      els.cameraPitch.trigger('input');
      assert.equal(uiState.cameraPitchDeg, -45);

      const oscBeforeMute = oscCount;
      els.muteToggle.trigger('click');
      assert.equal(uiState.muted, true);
      assert.equal(els.muteToggle.textContent, 'Unmute audio');
      els.audioCueBtn.trigger('click');
      els.presetHero.trigger('click');
      assert.equal(oscCount, oscBeforeMute);

      els.muteToggle.trigger('click');
      assert.equal(uiState.muted, false);
      els.audioCueBtn.trigger('click');
      assert.ok(oscCount > oscBeforeMute);
    } finally {
      globalThis.AudioContext = prevAudioCtx;
    }

    const desktopCheck = validateStoreApp(join(engineDir, 'desktop-linux'), {
      requireStoreTargets: false,
      requireEntitlements: false,
      requireMsix: false,
    });
    assert.equal(desktopCheck.ok, true, desktopCheck.errors.join('; '));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('validateBlueprint validates briaFibo2 and workersAi fields, bindings, and PRC/catalog guards', () => {
  const optedIn = validateBlueprint({
    id: 'ai-fibo-app',
    name: 'AI Fibo App',
    tagline: 'Tests briaFibo2 and Workers AI opt-in.',
    disclosure: 'AI Fibo App is an open-source Hero Agent powered by AI.',
    assetPipelines: {
      optionalPaidAdapters: { briaFibo2: true },
    },
    workersAi: {
      enabled: true,
      binding: 'CUSTOM_AI_2',
      textModel: '@cf/meta/llama-4-scout-17b-16e-instruct',
      embeddingModel: '@cf/google/embeddinggemma-2',
      imageModel: '@cf/black-forest-labs/flux-2-klein-4b',
      asrModel: '@cf/openai/whisper-large-v3-turbo',
    },
  });
  assert.equal(optedIn.ok, true, optedIn.errors.join('; '));
  assert.equal(optedIn.blueprint.assetPipelines.optionalPaidAdapters.briaFibo2, true);
  assert.equal(optedIn.blueprint.workersAi.enabled, true);
  assert.equal(optedIn.blueprint.workersAi.binding, 'CUSTOM_AI_2');
  assert.equal(optedIn.blueprint.workersAi.textModel, '@cf/meta/llama-4-scout-17b-16e-instruct');

  const yamlWithAi = scaffoldCharacterApp({
    id: 'ai-fibo-app',
    name: 'AI Fibo App',
    tagline: 'Tests briaFibo2 and Workers AI opt-in.',
    disclosure: 'AI Fibo App is an open-source Hero Agent powered by AI.',
    assetPipelines: { optionalPaidAdapters: { briaFibo2: true } },
    workersAi: { enabled: true, binding: 'CUSTOM_AI_2' },
  }).engineFiles['blueprints/ai-fibo-app.yaml'];
  assert.ok(yamlWithAi.includes('bria_fibo2: true'));
  assert.ok(yamlWithAi.includes('workers_ai:'));
  assert.ok(yamlWithAi.includes('binding: "CUSTOM_AI_2"'));

  const defaultYaml = scaffoldCharacterApp({
    id: 'default-yaml-app',
    name: 'Default YAML App',
    tagline: 'Default blueprint omits workers_ai block.',
    disclosure: 'Default YAML App is an open-source Hero Agent powered by AI.',
  }).engineFiles['blueprints/default-yaml-app.yaml'];
  assert.ok(defaultYaml.includes('bria_fibo2: false'));
  assert.equal(defaultYaml.includes('workers_ai:'), false);

  for (const badWorkersAi of [
    null,
    [],
    'AI',
    JSON.parse('{"__proto__":{"enabled":true}}'),
    { enabled: 'yes' },
    { binding: 'bad_lower' },
    { binding: '1INVALID' },
    { binding: '' },
    { binding: `AI\u202E` },
    { textModel: '@cf/qwen/qwen2.5-coder-32b-instruct' },
    { textModel: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b' },
    { embeddingModel: '@cf/baai/bge-base-en-v1.5' },
    { textModel: '@cf/unknown/model' },
    { embeddingModel: '@cf/openai/gpt-oss-20b' },
    { imageModel: '@cf/openai/gpt-oss-20b' },
    { asrModel: '@cf/openai/gpt-oss-20b' },
    { textModel: '@cf/openai/gpt-oss-20b\u0007' },
  ]) {
    const badRes = validateBlueprint({
      id: 'bad-ai-app',
      name: 'Bad AI App',
      tagline: 'Rejects invalid Workers AI config.',
      disclosure: 'Bad AI App is an open-source Hero Agent powered by AI.',
      workersAi: badWorkersAi,
    });
    assert.equal(badRes.ok, false, `expected failure for ${JSON.stringify(badWorkersAi)}`);
  }

  const aiToolWithoutOptIn = validateBlueprint({
    id: 'ai-tool-disabled',
    name: 'AI Tool Disabled',
    tagline: 'Allows ai_assist domain tool when Workers AI is off.',
    disclosure: 'AI Tool Disabled is an open-source Hero Agent powered by AI.',
    domainTools: ['ai_assist'],
  });
  assert.equal(aiToolWithoutOptIn.ok, true, aiToolWithoutOptIn.errors.join('; '));

  const aiToolCollision = validateBlueprint({
    id: 'ai-tool-collision',
    name: 'AI Tool Collision',
    tagline: 'Rejects ai_assist domain tool when Workers AI is enabled.',
    disclosure: 'AI Tool Collision is an open-source Hero Agent powered by AI.',
    domainTools: ['ai_assist'],
    workersAi: { enabled: true },
  });
  assert.equal(aiToolCollision.ok, false);
  assert.ok(aiToolCollision.errors.some((e) => e.includes('ai_assist') && e.includes('collides')));
});

test('workersAi opt-in emits strict JSON binding and auth-guards env.AI calls', async () => {
  const res = scaffoldCharacterApp({
    id: 'guarded-ai-app',
    name: 'Guarded AI App',
    tagline: 'Auth-guards Cloudflare Workers AI binding.',
    disclosure: 'Guarded AI App is an open-source Hero Agent powered by AI.',
    workersAi: {
      enabled: true,
      binding: 'EDGE_AI',
    },
  });

  const wranglerCfg = JSON.parse(res.engineFiles['worker/wrangler.jsonc']);
  assert.deepEqual(wranglerCfg.ai, { binding: 'EDGE_AI' });
  assert.ok(res.engineFiles['worker/src/index.mjs'].includes('createWorkersAiClient'));

  const mod = await loadScaffoldedWorker(res);
  let aiRunCalls = 0;
  const fakeEnv = {
    EDGE_AI: {
      async run(modelId, payload) {
        aiRunCalls += 1;
        return { response: `ok:${modelId}:${payload.messages?.at(-1)?.content}` };
      },
    },
  };

  // Sample mode (auth: none) must NEVER invoke env.EDGE_AI.run on /api/ai or ai_assist.
  const sampleHttpRes = await mod.default.fetch(
    new Request('https://example.com/api/ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello' }),
    }),
    fakeEnv,
    {},
  );
  assert.equal(sampleHttpRes.status, 403);
  const sampleHttpJson = await sampleHttpRes.json();
  assert.equal(sampleHttpJson.reason, 'auth_required');
  assert.equal(aiRunCalls, 0);

  const sampleMcpRes = await mod.default.fetch(
    new Request('https://example.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'ai-sample-1',
        method: 'tools/call',
        params: { name: 'ai_assist', arguments: { prompt: 'Hello' } },
      }),
    }),
    fakeEnv,
    {},
  );
  assert.equal(sampleMcpRes.status, 200);
  const sampleMcpJson = await sampleMcpRes.json();
  assert.equal(sampleMcpJson.result.isError, true);
  assert.equal(sampleMcpJson.result.structuredContent.ok, false);
  assert.equal(sampleMcpJson.result.structuredContent.reason, 'auth_required');
  assert.equal(aiRunCalls, 0);

  // Configured bearer auth invokes env.EDGE_AI.run cleanly when authenticated.
  const authHandler = mod.createWorkerHandler({
    auth: { mode: 'bearer', bearerSecret: 'bearer-test-fixture-value' },
  });
  const unauthRes = await authHandler(
    new Request('https://example.com/api/ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello' }),
    }),
    { env: fakeEnv, ctx: {} },
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(aiRunCalls, 0);

  const authHttpRes = await authHandler(
    new Request('https://example.com/api/ai', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer bearer-test-fixture-value',
      },
      body: JSON.stringify({ prompt: 'Verify stage' }),
    }),
    { env: fakeEnv, ctx: {} },
  );
  assert.equal(authHttpRes.status, 200);
  const authHttpJson = await authHttpRes.json();
  assert.equal(authHttpJson.ok, true);
  assert.equal(authHttpJson.model, WORKERS_AI_REGISTRY.defaultModelIds.text);
  assert.equal(aiRunCalls, 1);

  const authMcpRes = await authHandler(
    new Request('https://example.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer bearer-test-fixture-value',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'ai-auth-1',
        method: 'tools/call',
        params: { name: 'ai_assist', arguments: { prompt: 'Check quest' } },
      }),
    }),
    { env: fakeEnv, ctx: {} },
  );
  assert.equal(authMcpRes.status, 200);
  const authMcpJson = await authMcpRes.json();
  assert.equal(authMcpJson.result.isError, undefined);
  assert.equal(authMcpJson.result.structuredContent.ok, true);
  assert.equal(aiRunCalls, 2);

  // Quota 429 from env.EDGE_AI.run surfaces isError: true in MCP ai_assist result.
  const quotaMcpRes = await authHandler(
    new Request('https://example.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer bearer-test-fixture-value',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'ai-auth-quota',
        method: 'tools/call',
        params: { name: 'ai_assist', arguments: { prompt: 'Check quota' } },
      }),
    }),
    {
      env: {
        EDGE_AI: {
          async run() {
            const err = new Error('Daily free allocation of 10,000 neurons exceeded');
            err.status = 429;
            throw err;
          },
        },
      },
      ctx: {},
    },
  );
  assert.equal(quotaMcpRes.status, 200);
  const quotaMcpJson = await quotaMcpRes.json();
  assert.equal(quotaMcpJson.result.isError, true);
  assert.equal(quotaMcpJson.result.structuredContent.ok, false);
  assert.equal(quotaMcpJson.result.structuredContent.rateLimited, true);
});

test('offline workspace-symlink E2E: stage UI (click-to-load, theme, audio bus, wax seal), Workers AI worker, and Store app policy', async () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const tmpRoot = mkdtempSync(join(tmpdir(), 'character-kit-v14-e2e-'));
  try {
    const engineDir = join(tmpRoot, 'engine');
    const storeDir = join(tmpRoot, 'store-app');
    const res = scaffoldCharacterApp({
      id: 'stage-v14-e2e',
      name: 'Stage V14 E2E',
      tagline: 'Offline V1.4 E2E stage, Workers AI, and Store validation.',
      disclosure: 'Stage V14 E2E is an open-source Hero Agent powered by AI.',
      archetype: 'workflow',
      workersAi: { enabled: true },
    });

    for (const [relPath, content] of Object.entries(res.engineFiles)) {
      const dest = join(engineDir, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }
    for (const [relPath, content] of Object.entries(res.storeAppFiles)) {
      const dest = join(storeDir, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }

    const scopeDir = join(engineDir, 'node_modules', '@colorado-startups');
    mkdirSync(scopeDir, { recursive: true });
    symlinkSync(repoRoot, join(scopeDir, 'character-kit'), 'junction');

    const workerMod = await import(pathToFileURL(join(engineDir, 'worker', 'src', 'index.mjs')).href);
    const conformance = await runGameConformance({
      handler: workerMod.default.fetch,
      mcpPath: '/mcp',
      serverCardPath: '/mcp/server-card',
      expectServerCard: true,
      authMode: 'none',
      html: res.engineFiles['game/public/index.html'],
      glbBytes: buildMinimalGlb({ name: res.blueprint.name }),
      stageViewer: true,
      arena: true,
    });
    assert.equal(conformance.passed, true);

    const appJsBytes = Buffer.byteLength(res.engineFiles['game/public/app.mjs'], 'utf8');
    assert.ok(appJsBytes < 15_360, `game/public/app.mjs (${appJsBytes} bytes) must stay under 15 KB`);

    const stageMod = await import(pathToFileURL(join(engineDir, 'game', 'public', 'app.mjs')).href);
    const makeEl = (tag = 'div') => {
      const listeners = new Map();
      const attrs = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        textContent: '',
        value: '',
        disabled: false,
        className: '',
        dataset: {},
        children: [],
        appendChild(child) { el.children.push(child); return child; },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        addEventListener(type, fn) { listeners.set(type, fn); },
        trigger(type) { listeners.get(type)?.({ type, target: el }); },
      };
      return el;
    };
    const rootEl = makeEl('html');
    const bodyEl = makeEl('body');
    const glbBytes = buildMinimalGlb({ name: res.blueprint.name });
    const ctxRequests = [];
    const fbCtxRequests = [];
    let glClearCalls = 0;
    let glDrawCalls = 0;
    let uploadedPositions = null;
    const uploadedMatrices = [];
    let fbClearRectCalls = 0;
    const mockCanvas = Object.assign(makeEl('canvas'), {
      width: 480,
      height: 240,
      hidden: true,
      getContext(kind) {
        ctxRequests.push(kind);
        if (kind === 'webgl2') {
          return {
            COLOR_BUFFER_BIT: 0x4000,
            VERTEX_SHADER: 0x8b31,
            FRAGMENT_SHADER: 0x8b30,
            ARRAY_BUFFER: 0x8892,
            ELEMENT_ARRAY_BUFFER: 0x8893,
            STATIC_DRAW: 0x88e4,
            FLOAT: 0x1406,
            TRIANGLES: 0x0004,
            UNSIGNED_SHORT: 0x1403,
            UNSIGNED_INT: 0x1405,
            clearColor() {},
            clear() { glClearCalls += 1; },
            createShader() { return {}; },
            shaderSource() {},
            compileShader() {},
            createProgram() { return {}; },
            attachShader() {},
            linkProgram() {},
            useProgram() {},
            createBuffer() { return {}; },
            bindBuffer() {},
            bufferData(target, data) {
              if (target === 0x8892 && data instanceof Float32Array) {
                uploadedPositions = data;
              }
            },
            getAttribLocation() { return 0; },
            enableVertexAttribArray() {},
            vertexAttribPointer() {},
            getUniformLocation(_p, name) { return name; },
            uniform1f() {},
            uniformMatrix4fv(_loc, _trans, mat) { uploadedMatrices.push(new Float32Array(mat)); },
            drawArrays() { glDrawCalls += 1; },
            drawElements() { glDrawCalls += 1; },
          };
        }
        return null;
      },
    });
    const mockFbCanvas = Object.assign(makeEl('canvas'), {
      width: 480,
      height: 240,
      hidden: true,
      getContext(kind) {
        fbCtxRequests.push(kind);
        if (kind === '2d') {
          return {
            clearRect() { fbClearRectCalls += 1; },
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            arc() {},
            fill() {},
          };
        }
        return null;
      },
    });
    const els = {
      wizard: makeEl('section'),
      bosses: makeEl('section'),
      ossStack: makeEl('section'),
      stageCanvas: mockCanvas,
      stageFallbackCanvas: mockFbCanvas,
      loadStageBtn: makeEl('button'),
      stageLoadStatus: makeEl('span'),
      themeToggle: makeEl('button'),
      audioCueSelect: Object.assign(makeEl('select'), { value: 'questComplete' }),
      audioCueBtn: makeEl('button'),
      audioBusStatus: makeEl('span'),
      waxSealPayload: makeEl('pre'),
      waxSealStatus: makeEl('p'),
      waxSealPreviewBtn: makeEl('button'),
      waxSealRecallBtn: Object.assign(makeEl('button'), { disabled: true }),
    };
    const mockDoc = {
      documentElement: rootEl,
      body: bodyEl,
      getElementById: (id) => els[id] ?? null,
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag),
    };

    const prevAudioCtx = globalThis.AudioContext;
    const prevFetch = globalThis.fetch;
    let fetchUrl = '';
    globalThis.fetch = async (url) => {
      fetchUrl = String(url);
      return new Response(glbBytes, { status: 200 });
    };
    let playedOscs = 0;
    globalThis.AudioContext = class MockAudioContext {
      constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
      createOscillator() {
        playedOscs += 1;
        return {
          type: 'sine',
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
          start() {},
          stop() {},
        };
      }
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
      }
    };
    try {
      const ui = stageMod.bootCharacterApp(mockDoc);
      assert.equal(ui.stageLoaded, false);
      assert.equal(ui.stageStatus, 'idle');
      assert.equal(ui.theme, 'light');
      assert.deepEqual(ctxRequests, [], 'must not lock canvas to 2D while idle');

      await ui.loadStage();
      assert.equal(fetchUrl, './stage-v14-e2e.glb');
      assert.equal(ui.stageLoaded, true);
      assert.equal(ui.stageStatus, 'active');
      assert.equal(ui.renderMode, 'webgl');
      assert.equal(ui.glbBytes, glbBytes.byteLength);
      assert.ok(glClearCalls >= 1);
      assert.ok(uploadedPositions instanceof Float32Array && uploadedPositions.length >= 9);
      assert.ok(glDrawCalls >= 1);
      assert.equal(mockCanvas.hidden, false);
      assert.equal(mockFbCanvas.hidden, true);
      assert.equal(ctxRequests.includes('2d'), false, 'must not fall back to 2d when GLB + WebGL succeed');
      assert.equal(els.loadStageBtn.getAttribute('aria-pressed'), 'true');

      const clearsBeforeUnload = glClearCalls;
      ui.unloadStage();
      assert.equal(ui.stageLoaded, false);
      assert.equal(ui.stageStatus, 'idle');
      assert.equal(mockCanvas.hidden, true, 'must hide WebGL canvas on unload');
      assert.equal(mockFbCanvas.hidden, true, 'must hide 2D fallback canvas on unload');
      assert.ok(glClearCalls > clearsBeforeUnload, 'must clear WebGL framebuffer on unload');

      // Missing GLB activates Canvas 2D fallback cleanly on separate fallback canvas.
      globalThis.fetch = async () => new Response(null, { status: 404 });
      await ui.loadStage();
      assert.equal(ui.stageLoaded, true);
      assert.equal(ui.stageStatus, 'fallback');
      assert.equal(ui.renderMode, 'canvas2d');
      assert.equal(mockCanvas.hidden, true);
      assert.equal(mockFbCanvas.hidden, false);
      assert.equal(ctxRequests.includes('2d'), false, 'must never request 2d on the WebGL canvas');
      assert.ok(fbCtxRequests.includes('2d'));

      const clears2dBeforeUnload = fbClearRectCalls;
      ui.unloadStage();
      assert.ok(fbClearRectCalls > clears2dBeforeUnload);
      assert.equal(mockFbCanvas.hidden, true);
      assert.equal(ui.renderMode, 'none');

      els.themeToggle.trigger('click');
      assert.equal(ui.theme, 'dark');
      assert.equal(rootEl.getAttribute('data-theme'), 'dark');
      assert.equal(els.themeToggle.getAttribute('aria-pressed'), 'true');

      const oscBeforeCue = playedOscs;
      els.audioCueBtn.trigger('click');
      assert.equal(ui.activeCue, 'questComplete');
      assert.ok(playedOscs > oscBeforeCue);
      assert.ok(els.audioBusStatus.textContent.includes('questComplete'));

      const sealRes = await ui.previewWaxSeal();
      assert.equal(sealRes.status, 'pending');
      assert.match(sealRes.digest, /^[0-9a-f]{64}$/);
      assert.equal(els.waxSealRecallBtn.disabled, false);

      els.waxSealRecallBtn.trigger('click');
      assert.equal(ui.waxSeal.status, 'recalled');
      assert.equal(els.waxSealRecallBtn.disabled, true);

      // When crypto.subtle is unavailable, Wax Seal refuses fake SHA-256 and marks unavailable.
      const prevCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
      Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
      try {
        const noSubtleSeal = await ui.previewWaxSeal();
        assert.equal(noSubtleSeal.status, 'unavailable');
        assert.equal(noSubtleSeal.digest, '');
        assert.equal(els.waxSealPayload.textContent.includes('SHA-256:'), false);
        assert.equal(els.waxSealRecallBtn.disabled, true);
      } finally {
        if (prevCryptoDesc) Object.defineProperty(globalThis, 'crypto', prevCryptoDesc);
      }
    } finally {
      globalThis.AudioContext = prevAudioCtx;
      globalThis.fetch = prevFetch;
    }

    const storeCheck = validateStoreApp(join(storeDir, 'app'), {
      requireStoreTargets: false,
      requireEntitlements: true,
      requireMsix: false,
    });
    const nonIconErrors = storeCheck.errors.filter(
      (err) => !err.startsWith('Missing or empty icon referenced by tauri.conf.json: icons/'),
    );
    assert.equal(nonIconErrors.length, 0, nonIconErrors.join('; '));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function buildCustomGlb(doc, binBytes) {
  const jsonBytes = Buffer.from(JSON.stringify(doc), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (binBytes.length % 4)) % 4;
  const jsonChunkLen = jsonBytes.length + jsonPad;
  const binChunkLen = binBytes.length + binPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const out = Buffer.alloc(totalLen);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLen, 8);
  out.writeUInt32LE(jsonChunkLen, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonBytes.copy(out, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonChunkLen);
  const binOff = 20 + jsonChunkLen;
  out.writeUInt32LE(binChunkLen, binOff);
  out.writeUInt32LE(0x004e4942, binOff + 4);
  binBytes.copy(out, binOff + 8);
  return new Uint8Array(out);
}

test('stage-gl.mjs handles multi-node hierarchy transforms, multi-primitives, and WebGL1 32-bit index fallback', async () => {
  const res = scaffoldCharacterApp({
    id: 'stage-gl-advanced',
    name: 'Stage GL Advanced',
    tagline: 'Verifies scene graph transforms, multi-primitive meshes, and 32-bit indices.',
    disclosure: 'Stage GL Advanced is an open-source Hero Agent powered by AI.',
  });
  const glUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(res.engineFiles['game/public/stage-gl.mjs'])}`;
  const { parseGlb, setupStageGl, drawStageGl } = await import(glUrl);

  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const idx32 = new Uint32Array([0, 1, 2]);
  const idx16 = new Uint16Array([0, 1, 2]);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx32.buffer), Buffer.from(idx16.buffer)]);

  const glb = buildCustomGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { translation: [1, 2, 3], scale: [0.5, 0.5, 0.5], mesh: 0, children: [1] },
      { translation: [4, 0, 0], mesh: 1 },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
      {
        primitives: [
          { attributes: { POSITION: 0 }, indices: 2 },
          { attributes: { POSITION: 0 } },
        ],
      },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: idx32.byteLength },
      { buffer: 0, byteOffset: pos.byteLength + idx32.byteLength, byteLength: idx16.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5125, count: 3, type: 'SCALAR' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  }, bin);

  const parsed = parseGlb(glb);
  assert.ok(parsed);
  assert.equal(parsed.has32Bit, true);
  assert.equal(parsed.prims.length, 3);
  assert.deepEqual([...parsed.prims[0].mat], [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 1, 2, 3, 1]);
  // Child node inherits parent scale (0.5) * translation (4) + parent translation (1) = 3.
  assert.deepEqual([...parsed.prims[1].mat], [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 3, 2, 3, 1]);
  assert.deepEqual([...parsed.prims[2].mat], [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 3, 2, 3, 1]);

  const drawnMatrices = [];
  const uniform3fCalls = [];
  const uniform1fCalls = [];
  let drawElementsCalls = 0;
  let drawArraysCalls = 0;
  const mockGl = {
    COLOR_BUFFER_BIT: 0x4000,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    clearColor() {},
    clear() {},
    createShader() { return {}; },
    shaderSource() {},
    compileShader() {},
    createProgram() { return {}; },
    attachShader() {},
    linkProgram() {},
    useProgram() {},
    createBuffer() { return {}; },
    bindBuffer() {},
    bufferData() {},
    getAttribLocation() { return 0; },
    enableVertexAttribArray() {},
    vertexAttribPointer() {},
    getUniformLocation(_p, name) { return name; },
    uniform1f(loc, val) { uniform1fCalls.push([loc, val]); },
    uniform3f(loc, x, y, z) { uniform3fCalls.push([loc, x, y, z]); },
    uniformMatrix4fv(_loc, _trans, mat) { drawnMatrices.push([...mat]); },
    drawArrays() { drawArraysCalls += 1; },
    drawElements() { drawElementsCalls += 1; },
  };
  const sg = setupStageGl(mockGl, parsed);
  drawStageGl(sg, { theme: 'light', cameraAngleDeg: 0, cameraPitchDeg: 12, cameraZoom: 1 });
  assert.equal(drawnMatrices.length, 3);
  assert.equal(drawElementsCalls, 2);
  assert.equal(drawArraysCalls, 1);

  // Verify off-origin GLB centering and fitScale uniform upload + hidden CSS specificity.
  assert.match(res.engineFiles['game/public/styles.css'], /#stageCanvas\[hidden\],\s*#stageFallbackCanvas\[hidden\]\s*\{[\s\S]*display:\s*none/);
  const offsetGlb = buildCustomGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ translation: [0, 20, 0], mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: pos.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
  }, Buffer.from(pos.buffer));
  const parsedOffset = parseGlb(offsetGlb);
  assert.ok(parsedOffset);
  assert.deepEqual(parsedOffset.bounds.center, [0.5, 20.5, 0]);
  assert.equal(parsedOffset.bounds.extent, 1);
  assert.equal(parsedOffset.bounds.fitScale, 1.35);
  uniform3fCalls.length = 0;
  uniform1fCalls.length = 0;
  drawStageGl(setupStageGl(mockGl, parsedOffset), { theme: 'light', cameraAngleDeg: 0, cameraPitchDeg: 12, cameraZoom: 1 });
  assert.deepEqual(uniform3fCalls.find(([loc]) => loc === 'c'), ['c', 0.5, 20.5, 0]);
  assert.deepEqual(uniform1fCalls.find(([loc]) => loc === 's'), ['s', 1.35]);

  // Indexed GLB with a distant unused vertex must frame only the visible indexed triangle.
  const posWithUnused = new Float32Array([-1, 0, 0, 1, 0, 0, 0, 1, 0, 100, 100, 100]);
  const binUnused = Buffer.concat([Buffer.from(posWithUnused.buffer), Buffer.from(idx16.buffer)]);
  const unusedVertGlb = buildCustomGlb({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binUnused.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posWithUnused.byteLength },
      { buffer: 0, byteOffset: posWithUnused.byteLength, byteLength: idx16.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  }, binUnused);
  const parsedUnused = parseGlb(unusedVertGlb);
  assert.ok(parsedUnused);
  assert.deepEqual(parsedUnused.bounds.center, [0, 0.5, 0]);
  assert.equal(parsedUnused.bounds.extent, 2);
  assert.equal(parsedUnused.bounds.fitScale, 0.675);

  // Verify WebGL1 OES_element_index_uint check via bootCharacterApp with separate fallback canvas.
  const tmpDir = mkdtempSync(join(tmpdir(), 'character-kit-gl1-'));
  try {
    for (const [p, c] of Object.entries(res.engineFiles)) {
      if (p.startsWith('game/public/')) {
        const dest = join(tmpDir, p);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, c, 'utf8');
      }
    }
    const appMod = await import(pathToFileURL(join(tmpDir, 'game', 'public', 'app.mjs')).href);
    const gl1Reqs = [];
    const fbReqs = [];
    let extRequested = '';
    const gl1Canvas = {
      width: 480,
      height: 240,
      hidden: true,
      getContext(kind) {
        gl1Reqs.push(kind);
        if (kind === 'webgl') {
          return {
            getExtension(name) {
              extRequested = name;
              return null;
            },
          };
        }
        return null;
      },
    };
    let fbStrokes = 0;
    const fbCanvas = {
      width: 480,
      height: 240,
      hidden: true,
      getContext(kind) {
        fbReqs.push(kind);
        return kind === '2d'
          ? { clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { fbStrokes += 1; }, arc() {}, fill() {} }
          : null;
      },
    };
    const ui = appMod.bootCharacterApp({
      getElementById: (id) => (id === 'stageCanvas' ? gl1Canvas : id === 'stageFallbackCanvas' ? fbCanvas : null),
      querySelectorAll: () => [],
    });
    await ui.loadStage({ glbBytes: glb });
    assert.equal(extRequested, 'OES_element_index_uint');
    assert.equal(ui.stageStatus, 'fallback');
    assert.equal(ui.renderMode, 'canvas2d');
    assert.equal(gl1Reqs.includes('2d'), false);
    assert.equal(fbReqs.includes('2d'), true);
    assert.equal(gl1Canvas.hidden, true);
    assert.equal(fbCanvas.hidden, false);
    assert.ok(fbStrokes > 0);

    // Offline / blocked stage-gl.mjs import on a fresh boot must still fall back to Canvas 2D cleanly.
    const uiOffline = appMod.bootCharacterApp({
      getElementById: (id) => (id === 'stageCanvas' ? gl1Canvas : id === 'stageFallbackCanvas' ? fbCanvas : null),
      querySelectorAll: () => [],
    });
    const strokesBeforeOffline = fbStrokes;
    await uiOffline.loadStage({
      glbBytes: glb,
      importGl: () => Promise.reject(new Error('offline 3D bundle')),
    });
    assert.equal(uiOffline.stageStatus, 'fallback');
    assert.equal(uiOffline.renderMode, 'canvas2d');
    assert.equal(uiOffline.fallbackReason, '3D module unavailable');
    assert.equal(gl1Canvas.hidden, true);
    assert.equal(fbCanvas.hidden, false);
    assert.ok(fbStrokes > strokesBeforeOffline);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('artifacts opt-in emits Wrangler binding, blueprint YAML, and guards invalid configs', () => {
  const defaultRes = scaffoldCharacterApp({
    id: 'default-no-art',
    name: 'Default No Artifacts',
    tagline: 'Omits artifacts binding unless enabled.',
    disclosure: 'Default No Artifacts is powered by AI.',
  });
  assert.deepEqual(defaultRes.blueprint.artifacts, {
    enabled: false,
    binding: 'ARTIFACTS',
    namespace: 'default',
  });
  assert.equal(defaultRes.engineFiles['blueprints/default-no-art.yaml'].includes('artifacts:'), false);
  const defaultWrangler = JSON.parse(defaultRes.engineFiles['worker/wrangler.jsonc']);
  assert.equal('artifacts' in defaultWrangler, false);
  assert.equal(defaultRes.engineFiles['worker/src/index.mjs'].includes('ARTIFACTS_CONFIG'), false);

  const optedIn = scaffoldCharacterApp({
    id: 'art-vault-app',
    name: 'Artifacts Vault App',
    tagline: 'Stores versioned data in Cloudflare Artifacts.',
    disclosure: 'Artifacts Vault App is powered by AI.',
    artifacts: {
      enabled: true,
      binding: 'MY_ARTIFACTS',
      namespace: 'hero-vault',
    },
  });
  assert.deepEqual(optedIn.blueprint.artifacts, {
    enabled: true,
    binding: 'MY_ARTIFACTS',
    namespace: 'hero-vault',
  });
  assert.ok(optedIn.engineFiles['blueprints/art-vault-app.yaml'].includes('artifacts:'));
  assert.ok(optedIn.engineFiles['blueprints/art-vault-app.yaml'].includes('namespace: "hero-vault"'));
  const wrangler = JSON.parse(optedIn.engineFiles['worker/wrangler.jsonc']);
  assert.deepEqual(wrangler.artifacts, [{ binding: 'MY_ARTIFACTS', namespace: 'hero-vault' }]);
  assert.ok(optedIn.engineFiles['worker/src/index.mjs'].includes('export const ARTIFACTS_CONFIG ='));

  for (const badArtifacts of [
    { enabled: true, namespace: 'a' },
    { enabled: true, namespace: '-bad' },
    { enabled: true, namespace: 'bad space' },
    { enabled: true, namespace: 'bad/ns' },
    { enabled: true, binding: '123BAD' },
    { enabled: true, binding: 'bad-bind' },
  ]) {
    const check = validateBlueprint({
      id: 'bad-art',
      name: 'Bad Artifacts',
      tagline: 'Rejects invalid artifacts config.',
      disclosure: 'Bad Artifacts is powered by AI.',
      artifacts: badArtifacts,
    });
    assert.equal(check.ok, false, `Expected failure for ${JSON.stringify(badArtifacts)}`);
  }

  const collision = validateBlueprint({
    id: 'collide-art',
    name: 'Collide Artifacts',
    tagline: 'Rejects binding collision with workersAi.',
    disclosure: 'Collide Artifacts is powered by AI.',
    workersAi: { enabled: true, binding: 'SHARED_BIND' },
    artifacts: { enabled: true, binding: 'SHARED_BIND', namespace: 'hero-vault' },
  });
  assert.equal(collision.ok, false);
});
