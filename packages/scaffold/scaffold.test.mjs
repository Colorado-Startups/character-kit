// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { validateProductLock } from '../../pin/index.mjs';
import { buildServerJson } from '../pack/index.mjs';
import { assertStrictCspHtml } from '../game/stage.mjs';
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
  assert.ok(bad.errors.some((e) => e.includes('AI agent')));
  assert.ok(bad.errors.some((e) => e.includes('linuxFree')));

  const badTools = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint\nInject',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source AI agent helper.',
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
    disclosure: 'Forgemint is an open-source AI agent helper. Verify outputs before shipping.',
    archetype: 'workflow',
  });
  assert.equal(good.ok, true, good.errors.join('; '));
  assert.equal(good.blueprint.assetPipelines.ossFirst, true);
  assert.deepEqual(good.blueprint.assetPipelines.models, [
    'blender-3d',
    'blender-rigify',
    'comfyui-flux-schnell',
    'shap-e-mit',
    'threejs-webgl',
    'kokoro-webaudio',
  ]);
  assert.equal(good.blueprint.assetPipelines.optionalPaidAdapters.meshy3d, false);
  assert.equal(good.blueprint.distribution.storePriceUsd, 99);

  const badModel = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source AI agent helper.',
    assetPipelines: { models: ['comfyui-trellis-mit'] },
  });
  assert.equal(badModel.ok, false);
  assert.ok(badModel.errors.some((e) => e.includes('excluded non-commercial or PRC-origin')));

  const badBracketModel = validateBlueprint({
    id: 'forgemint',
    name: 'Forgemint',
    tagline: 'Builds verified startup playbooks.',
    disclosure: 'Forgemint is an open-source AI agent helper.',
    assetPipelines: { models: ['FLUX.1 [dev]'] },
  });
  assert.equal(badBracketModel.ok, false);
  assert.ok(badBracketModel.errors.some((e) => e.includes('flux-1-dev')));
});

test('scaffoldCharacterApp emits deterministic files across all 5 starter archetypes', () => {
  for (const archetype of Object.keys(STARTER_ARCHETYPES)) {
    const res = scaffoldCharacterApp({
      id: `sample-${archetype}`,
      name: `Sample ${archetype}`,
      tagline: `Sample ${archetype} character app.`,
      disclosure: `Sample ${archetype} is an open-source AI agent app.`,
      archetype,
    });
    assert.equal(res.ok, true);
    assert.ok(res.engineFiles['package.json']);
    assert.ok(res.engineFiles[`blueprints/sample-${archetype}.yaml`]);
    assert.ok(res.engineFiles['worker/src/index.mjs']);
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes('createMcpWorkerHandler'));
    assert.ok(res.engineFiles['worker/src/index.mjs'].includes("ctx?.auth?.via === 'none'"));
    assert.equal(res.engineFiles['worker/src/index.mjs'].includes('protocolVersions'), false);
    assert.ok(res.engineFiles['game/public/index.html']);
    assert.equal(res.engineFiles['game/public/app.mjs'].includes('@colorado-startups/'), false);
    assert.ok(res.engineFiles['game/public/app.mjs'].includes('bootCharacterApp'));
    const linuxConf = JSON.parse(res.engineFiles['desktop-linux/src-tauri/tauri.conf.json']);
    assert.equal(linuxConf.app.windows.length, 1);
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

    // Zero em dashes anywhere in generated files
    for (const [path, content] of Object.entries({ ...res.engineFiles, ...res.storeAppFiles })) {
      assert.equal(content.includes('\u2014'), false, `${path} contains forbidden em dash`);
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
      disclosure: 'Engine Only is an open-source AI agent app.',
      distribution: distFlag,
    });
    assert.equal(res.blueprint.distribution.storeApp, false);
    assert.equal(res.blueprint.distribution.storePro, false);
    assert.deepEqual(res.storeAppFiles, {});
    assert.deepEqual(res.storeProFiles, {});
    assert.ok(res.engineFiles['blueprints/engine-only-app.yaml'].includes('store_app: false'));
  }
});
