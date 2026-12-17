// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_CLIENTS,
  CHECKED_AT,
  CLIENT_TIERS,
  filterClientsForApp,
  getClient,
  groupClientsByTier,
  isAllowedAiClient,
  REGISTRY_VERSION,
  renderClientRecipe,
  resolveClientId,
  validateRegistry,
} from './index.mjs';

test('registry/ai-clients.json validates cleanly with 20 non-PRC dated clients and zero app identifiers', () => {
  const summary = validateRegistry();
  assert.equal(summary.count, 20);
  assert.equal(REGISTRY_VERSION, '1.0.0');
  assert.match(CHECKED_AT, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(AI_CLIENTS.length, 20);
  for (const client of AI_CLIENTS) {
    assert.ok(client.docUrl.startsWith('https://'));
    assert.match(client.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(isAllowedAiClient(client.id), true);
  }
  const groups = groupClientsByTier();
  assert.deepEqual(Object.keys(groups), [...CLIENT_TIERS]);
  assert.ok(groups['oss-team'].some((c) => c.id === 'hermes'));
  assert.ok(groups['oss-team'].some((c) => c.id === 'openclaw'));
  assert.ok(groups['oss-team'].some((c) => c.id === 'openhands'));
  assert.ok(groups['oss-local'].some((c) => c.id === 'jan'));
  assert.ok(groups['oss-local'].some((c) => c.id === 'anythingllm'));
  const openbot = getClient('openbot');
  assert.equal(openbot?.recommended, false);
  assert.match(openbot?.licenseNote || '', /PolyForm Noncommercial/);
});

test('aliases resolve cleanly and China-hosted platforms are blocked', () => {
  assert.equal(resolveClientId('copilot'), 'm365-copilot');
  assert.equal(resolveClientId('grok-build'), 'grok');
  assert.equal(resolveClientId('anythingllm'), 'anythingllm');
  assert.equal(resolveClientId('hermes-agent'), 'hermes');
  assert.equal(resolveClientId('agent-canvas'), 'openhands');
  assert.equal(resolveClientId('chatgpt'), 'openai');
  assert.equal(getClient('agy')?.id, 'antigravity');

  for (const blocked of [
    'deepseek',
    'qwen',
    'kimi',
    'moonshot',
    'zhipu',
    'zhipuai.cn',
    'glm',
    'minimax',
    'minimaxi.com',
    'baichuan-ai.com',
    '01.ai',
    'aliyun.com',
    'ernie',
    'doubao',
    'trae',
    'cherrystudio',
    'cherry-studio',
    'Cherry Studio',
    'cherryhq',
    'cherry-ai.com',
    'example.cn',
    'example.cn:8080',
    'https://api.example.cn:8443/mcp',
    'foo@minimaxi.com',
    'x=01.ai',
    'example.cn\\foo',
  ]) {
    assert.equal(isAllowedAiClient(blocked), false, `expected ${blocked} to be blocked`);
  }
  assert.equal(isAllowedAiClient({}), false);
  assert.equal(isAllowedAiClient(123), false);
  assert.equal(isAllowedAiClient('v01.air'), true);
  assert.equal(isAllowedAiClient('claude'), true);
  assert.equal(isAllowedAiClient('hermes'), true);
});

test('filterClientsForApp deduplicates aliases, keeps order, and rejects unknown or blocked IDs', () => {
  const filtered = filterClientsForApp(['copilot', 'claude', 'm365-copilot', 'goose']);
  assert.deepEqual(filtered.map((c) => c.id), ['m365-copilot', 'claude', 'goose']);

  assert.throws(() => filterClientsForApp([]), TypeError);
  assert.throws(() => filterClientsForApp(['deepseek']), /China-hosted/);
  assert.throws(() => filterClientsForApp(['nonexistent-client']), /Unknown AI client ID/);
});

test('renderClientRecipe renders JSON, TOML, YAML, and deeplink recipes safely and blocks unsafe inputs', () => {
  const cfg = {
    slug: 'demo',
    name: 'Demo "App"',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    stdioPackage: '@colorado-startups/demo',
  };

  const claude = renderClientRecipe('claude', cfg);
  assert.equal(claude.remoteCli, 'claude mcp add --transport http demo https://demo.coloradostartups.org/mcp');
  assert.deepEqual(JSON.parse(claude.remoteConfig), { mcpServers: { demo: { url: cfg.mcpUrl } } });
  assert.deepEqual(JSON.parse(claude.stdioConfig), { mcpServers: { demo: { command: 'npx', args: ['-y', cfg.stdioPackage] } } });

  const zed = renderClientRecipe('zed', cfg);
  assert.deepEqual(JSON.parse(zed.remoteConfig), { context_servers: { demo: { url: cfg.mcpUrl } } });

  const opencode = renderClientRecipe('opencode', cfg);
  assert.deepEqual(JSON.parse(opencode.remoteConfig), { mcp: { demo: { type: 'remote', url: cfg.mcpUrl } } });

  const vscode = renderClientRecipe('github-copilot', cfg);
  assert.deepEqual(JSON.parse(vscode.remoteConfig), { servers: { demo: { type: 'http', url: cfg.mcpUrl } } });

  const windsurf = renderClientRecipe('windsurf', cfg);
  assert.deepEqual(JSON.parse(windsurf.remoteConfig), { mcpServers: { demo: { serverUrl: cfg.mcpUrl } } });

  const openai = renderClientRecipe('openai', cfg);
  assert.equal(openai.remoteConfig, '[mcp_servers.demo]\nurl = "https://demo.coloradostartups.org/mcp"');
  assert.equal(openai.stdioConfig, '[mcp_servers.demo]\ncommand = "npx"\nargs = ["-y", "@colorado-startups/demo"]');

  const goose = renderClientRecipe('goose', cfg);
  assert.ok(goose.deeplink?.startsWith('goose://extension?url=https%3A%2F%2Fdemo.coloradostartups.org%2Fmcp&type=streamable_http&id=demo'));
  assert.ok(goose.remoteConfig.includes('name: "Demo \\"App\\""'));

  const hermes = renderClientRecipe('hermes', cfg);
  assert.equal(hermes.remoteCli, 'hermes mcp add demo --url https://demo.coloradostartups.org/mcp --auth oauth');
  assert.ok(hermes.remoteConfig.includes('mcp_servers:\n  demo:\n    url: "https://demo.coloradostartups.org/mcp"\n    auth: oauth'));
  assert.equal(hermes.tier, 'oss-team');
  assert.equal(hermes.oss, true);

  // Security validation: http://, credentials, PRC hosts, bad slugs, shell metacharacters, or traversal stdio packages fail.
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'http://demo.example.com/mcp' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'https://user:pass@demo.example.com/mcp' }), TypeError);
  for (const host of ['chat.deepseek.com', 'api.baichuan-ai.com', 'api.minimaxi.com', 'api.01.ai', 'mcp.aliyun.com', 'open.bigmodel.cn', 'cherry-ai.com']) {
    assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: `https://${host}/mcp` }), TypeError);
  }
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'https://demo.example.com/mcp;rm' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, slug: 'bad slug!' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, stdioPackage: '../evil' }), TypeError);

  // Control characters, lone surrogates, and template double-interpolation checks.
  for (const badName of ['Bad\x00App', 'Bad\x1bApp', 'Bad\x7fApp', 'Bad\uD800App']) {
    assert.throws(() => renderClientRecipe('goose', { ...cfg, name: badName }), TypeError);
  }
  const literalTemplate = renderClientRecipe('goose', { ...cfg, name: 'My {url} App' });
  assert.ok(literalTemplate.remoteConfig.includes('name: "My {url} App"'));
  assert.ok(literalTemplate.steps.some((s) => s.includes('My {url} App')));
  assert.ok(literalTemplate.steps.every((s) => !s.includes(cfg.mcpUrl)));
  assert.ok(literalTemplate.deeplink?.includes('name=My%20%7Burl%7D%20App'));

  // Transport gating: HTTP-only clients never emit stdio configs or commands.
  const m365 = renderClientRecipe('m365-copilot', cfg);
  assert.equal(m365.stdioCli, null);
  assert.equal(m365.stdioConfig, null);

  // Custom client entries must satisfy full entry and deeplink safety rules.
  const baseCustom = AI_CLIENTS.find((c) => c.id === 'goose');
  const httpsDeeplink = renderClientRecipe({
    ...baseCustom,
    deeplinkTemplate: 'https://insiders.vscode.dev/redirect/mcp/install?name={encodedName}&config={encodedUrl}',
  }, cfg);
  assert.ok(httpsDeeplink.deeplink?.startsWith('https://insiders.vscode.dev/redirect/mcp/install?name=Demo%20%22App%22&config='));
  const upperHttpsDeeplink = renderClientRecipe({
    ...baseCustom,
    deeplinkTemplate: 'HTTPS://insiders.vscode.dev/redirect/mcp/install?id={slug}',
  }, cfg);
  assert.equal(upperHttpsDeeplink.deeplink, 'HTTPS://insiders.vscode.dev/redirect/mcp/install?id=demo');

  for (const badDeeplink of [
    'javascript:alert(1)',
    'http://insecure.example.com/{encodedUrl}',
    'https://chat.deepseek.com/redirect?url={encodedUrl}',
    'goose://extension?url={url}&id={slug}',
    'goose://extension?name={name}&id={slug}',
    'goose://extension?id={slug} with space',
  ]) {
    assert.throws(
      () => renderClientRecipe({ ...baseCustom, deeplinkTemplate: badDeeplink }, cfg),
      TypeError,
    );
  }
  assert.throws(
    () => validateRegistry({
      schemaVersion: '1.0.0',
      checkedAt: '2026-12-14',
      clients: [{ ...baseCustom, name: {} }],
    }),
    TypeError,
  );
  assert.throws(
    () => validateRegistry({
      schemaVersion: '1.0.0',
      checkedAt: '2026-12-14',
      clients: [{ ...baseCustom, configPath: '' }],
    }),
    TypeError,
  );
  assert.throws(
    () => validateRegistry({
      schemaVersion: '1.0.0',
      checkedAt: '2026-12-14',
      clients: [{ ...baseCustom, stepsTemplate: [''] }],
    }),
    TypeError,
  );
});
