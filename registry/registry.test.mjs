// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AI_CLIENTS,
  CHECKED_AT,
  filterClientsForApp,
  getClient,
  isAllowedAiClient,
  REGISTRY_VERSION,
  renderClientRecipe,
  resolveClientId,
  validateRegistry,
} from './index.mjs';

test('registry/ai-clients.json validates cleanly with 14 non-PRC dated clients and zero app identifiers', () => {
  const summary = validateRegistry();
  assert.equal(summary.count, 14);
  assert.equal(REGISTRY_VERSION, '1.0.0');
  assert.match(CHECKED_AT, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(AI_CLIENTS.length, 14);
  for (const client of AI_CLIENTS) {
    assert.ok(client.docUrl.startsWith('https://'));
    assert.match(client.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(isAllowedAiClient(client.id), true);
  }
});

test('aliases resolve cleanly and China-hosted platforms are blocked', () => {
  assert.equal(resolveClientId('copilot'), 'm365-copilot');
  assert.equal(resolveClientId('grok-build'), 'grok');
  assert.equal(resolveClientId('anythingllm'), 'lmstudio');
  assert.equal(resolveClientId('chatgpt'), 'openai');
  assert.equal(getClient('agy')?.id, 'antigravity');

  for (const blocked of ['deepseek', 'qwen', 'kimi', 'moonshot', 'zhipu', 'glm', 'minimax', 'ernie', 'doubao', 'trae', 'example.cn']) {
    assert.equal(isAllowedAiClient(blocked), false, `expected ${blocked} to be blocked`);
  }
  assert.equal(isAllowedAiClient('claude'), true);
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

  // Security validation: http://, credentials, PRC hosts, bad slugs, shell metacharacters, or traversal stdio packages fail.
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'http://demo.example.com/mcp' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'https://user:pass@demo.example.com/mcp' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'https://chat.deepseek.com/mcp' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'https://demo.example.com/mcp;rm' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, slug: 'bad slug!' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, stdioPackage: '../evil' }), TypeError);
});
