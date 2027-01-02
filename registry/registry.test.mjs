// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
  AI_CLIENT_IDS,
  AI_CLIENTS,
  CHECKED_AT,
  CLIENT_TIERS,
  CONFIG_PLATFORMS,
  DEFAULT_OSS_MODEL_IDS,
  EXCLUDED_OSS_MODEL_TOKENS,
  FEATURED_CLOSED_CLIENT_IDS,
  FEATURED_CLOSED_CLIENTS,
  FEATURED_OPEN_CLIENT_IDS,
  FEATURED_OPEN_CLIENTS,
  filterClientsForApp,
  getClient,
  getFeaturedClients,
  getOAuthProvider,
  getOssTool,
  getWorkersAiModel,
  groupClientsByTier,
  groupOAuthProvidersByTier,
  isAllowedAiClient,
  isBlockedPrcHost,
  isOAuthProviderId,
  listOssToolsByDomain,
  OAUTH_PROVIDER_IDS,
  OAUTH_PROVIDERS,
  OPTIONAL_PAID_ADAPTERS,
  OSS_CREATIVE_STACK,
  OSS_STACK_DOMAINS,
  PRC_BLOCKED_DOMAINS,
  REGISTRY_VERSION,
  renderClientRecipe,
  resolveClientId,
  validateOAuthProvidersRegistry,
  validateOssModelList,
  validateOssStackRegistry,
  validateRegistry,
  validateWorkersAiModelId,
  validateWorkersAiRegistry,
  WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY,
} from './index.mjs';
import {
  WORKERS_AI_MODELS as STANDALONE_WORKERS_AI_MODELS,
  WORKERS_AI_REGISTRY as STANDALONE_WORKERS_AI_REGISTRY,
  getWorkersAiModel as standaloneGetWorkersAiModel,
  validateWorkersAiModelId as standaloneValidateWorkersAiModelId,
  validateWorkersAiRegistry as standaloneValidateWorkersAiRegistry,
} from './workers-ai.mjs';

test('re-exported AI clients registry validates cleanly with 33 non-PRC dated clients and 15 OAuth/OIDC providers', () => {
  const summary = validateRegistry();
  assert.equal(summary.count, 33);
  assert.equal(summary.oauthProviderCount, 15);
  assert.equal(summary.featuredOpenCount, 7);
  assert.equal(summary.featuredClosedCount, 7);
  assert.equal(summary.checkedAt, '2026-12-31');
  assert.equal(REGISTRY_VERSION, '1.3.0');
  assert.equal(CHECKED_AT, '2026-12-31');
  assert.deepEqual([...CONFIG_PLATFORMS], ['darwin', 'linux', 'win32']);
  assert.equal(AI_CLIENTS.length, 33);
  assert.equal(AI_CLIENT_IDS.length, 33);
  assert.equal(AI_CLIENTS[0]?.id, 'hermes');
  assert.equal(FEATURED_OPEN_CLIENT_IDS.length, 7);
  assert.equal(FEATURED_CLOSED_CLIENT_IDS.length, 7);
  assert.equal(FEATURED_OPEN_CLIENTS[0]?.id, 'hermes');
  assert.equal(FEATURED_CLOSED_CLIENTS[0]?.id, 'devin');
  const featured = getFeaturedClients();
  assert.equal(featured.open.length, 7);
  assert.equal(featured.closed.length, 7);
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
  assert.ok(getClient('boodlebox'));
  assert.ok(getClient('codex'));
  assert.ok(getClient('warp'));
  assert.equal(getClient('continue')?.remoteConfigKind, 'continueYaml');
  assert.equal(getClient('librechat')?.remoteConfigKind, 'mcpServersHttp');
  assert.equal(getClient('codex')?.recommended, false);
  assert.equal(getClient('cherry-studio'), null);
  assert.ok(getClient('mistral-vibe'));
  assert.ok(getClient('kilo'));
  assert.ok(getClient('cline'));
  assert.ok(getClient('kiro'));
  assert.equal(getClient('openbot'), null);

  // AAC-9 per-OS configPaths metadata on file-based vs portal-only clients.
  for (const id of ['claude', 'hermes']) {
    const entry = getClient(id);
    assert.ok(entry?.configPaths, `expected configPaths on ${id}`);
    assert.equal(typeof entry.configPaths.darwin, 'string');
    assert.equal(typeof entry.configPaths.linux, 'string');
    assert.equal(typeof entry.configPaths.win32, 'string');
  }
  assert.equal(getClient('boodlebox')?.configPaths, null);
  assert.equal(getClient('m365-copilot')?.configPaths, null);

  // PR #47 docUrl fixes on AI clients.
  assert.equal(getClient('kilo')?.docUrl, 'https://kilo.ai/docs/automate/mcp/using-in-kilo-code');
  assert.equal(getClient('boodlebox')?.docUrl, 'https://help.boodlebox.ai/article/connect-mcp-server');

  // v0.3.2 fixes (#49, #50): kilo.jsonc default path and jan mcpServersHttp kind.
  assert.equal(getClient('kilo')?.configPath, '~/.config/kilo/kilo.jsonc');
  assert.deepEqual(getClient('kilo')?.configPaths, {
    darwin: '~/.config/kilo/kilo.jsonc',
    linux: '$XDG_CONFIG_HOME/kilo/kilo.jsonc',
    win32: '%USERPROFILE%\\.config\\kilo\\kilo.jsonc',
  });
  assert.equal(getClient('jan')?.remoteConfigKind, 'mcpServersHttp');

  const lmstudio = getClient('lmstudio');
  assert.equal(lmstudio?.checkedAt, '2026-12-26');
  const lmSteps = lmstudio?.stepsTemplate.join(' ') || '';
  assert.ok(lmSteps.includes('Streamable HTTP'));
  assert.ok(lmSteps.includes('OAuth loopback'));
  assert.ok(lmSteps.includes('mcp.json'));

  const ollama = getClient('ollama');
  assert.equal(ollama?.checkedAt, '2026-12-26');
  const ollamaSteps = ollama?.stepsTemplate.join(' ') || '';
  assert.ok(ollamaSteps.includes('localhost:11434'));
  assert.ok(ollamaSteps.includes('OpenCode'));
  assert.ok(ollamaSteps.includes('Goose'));
  assert.ok(ollamaSteps.includes('LM Studio'));
  assert.ok(ollamaSteps.includes('ollmcp'));

  // Re-exported OAuth/OIDC provider APIs from @colorado-startups/ai-application-connectors/registry.
  assert.equal(OAUTH_PROVIDERS.length, 15);
  assert.equal(OAUTH_PROVIDER_IDS.length, 15);
  assert.equal(validateOAuthProvidersRegistry().count, 15);
  assert.equal(isOAuthProviderId('github'), true);
  assert.equal(getOAuthProvider('apple')?.clientAuth, 'apple_client_secret_jwt');
  assert.equal(getOAuthProvider('civitai')?.docUrl, 'https://developer.civitai.com/site/oauth/');
  assert.equal(getOAuthProvider('orcid')?.docUrl, 'https://info.orcid.org/documentation/api-tutorials/');
  assert.equal(getOAuthProvider('microsoft')?.issuer, null);
  for (const [id, issuer, jwksUrl] of [
    ['huggingface', 'https://huggingface.co', 'https://huggingface.co/oauth/jwks'],
    ['google', 'https://accounts.google.com', 'https://www.googleapis.com/oauth2/v3/certs'],
    ['gitlab', 'https://gitlab.com', 'https://gitlab.com/oauth/discovery/keys'],
    ['linkedin', 'https://www.linkedin.com/oauth', 'https://www.linkedin.com/oauth/openid/jwks'],
    ['slack', 'https://slack.com', 'https://slack.com/openid/connect/keys'],
    ['orcid', 'https://orcid.org', 'https://orcid.org/oauth/jwks'],
  ]) {
    const provider = getOAuthProvider(id);
    assert.equal(provider?.issuer, issuer, `${id} issuer`);
    assert.equal(provider?.jwksUrl, jwksUrl, `${id} jwksUrl`);
  }
  const oauthGroups = groupOAuthProvidersByTier();
  assert.equal(oauthGroups.featured.length, 3);
  assert.equal(oauthGroups['ai-app'].length, 5);
  assert.equal(oauthGroups.community.length, 7);
});

test('duplicate registry/ai-clients.json is removed and Rust registry_data.rs matches installed AAC JSON', () => {
  assert.equal(existsSync(new URL('./ai-clients.json', import.meta.url)), false);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(Object.hasOwn(pkg.exports, './registry/ai-clients.json'), false);
  assert.equal(pkg.exports['./registry/oss-stack.json'], './registry/oss-stack.json');
  assert.equal(pkg.exports['./registry/workers-ai.json'], './registry/workers-ai.json');

  const aacJson = JSON.parse(
    readFileSync(
      new URL('../node_modules/@colorado-startups/ai-application-connectors/registry/ai-clients.json', import.meta.url),
      'utf8',
    ),
  );
  const rustSrc = readFileSync(new URL('../crates/character-kit-core/src/registry_data.rs', import.meta.url), 'utf8');
  const match = /pub\(crate\) const AI_CLIENTS_JSON: &str = r#"([\s\S]*)"#;/.exec(rustSrc);
  assert.ok(match, 'expected raw JSON string constant in crates/character-kit-core/src/registry_data.rs');
  assert.deepEqual(JSON.parse(match[1]), aacJson);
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

test('PRC_BLOCKED_DOMAINS matches the 23 Rust domains and isBlockedPrcHost blocks domains, subdomains, .cn, and tokens', () => {
  assert.equal(Object.isFrozen(PRC_BLOCKED_DOMAINS), true);
  assert.equal(PRC_BLOCKED_DOMAINS.length, 23);
  for (const domain of [
    'zhipuai.com',
    'bcebos.com',
    'qcloud.com',
    'huaweicloud.com',
    'gitee.com',
  ]) {
    assert.ok(PRC_BLOCKED_DOMAINS.includes(domain), `expected ${domain} in PRC_BLOCKED_DOMAINS`);
    assert.equal(isBlockedPrcHost(domain), true, `expected ${domain} to be blocked`);
    assert.equal(isBlockedPrcHost(`sub.${domain}.`), true, `expected sub.${domain}. to be blocked`);
  }
  assert.equal(isBlockedPrcHost('api.example.cn'), true);
  assert.equal(isBlockedPrcHost('mcp.qwen-proxy.example.com'), true);
  assert.equal(isBlockedPrcHost('coloradostartups.org'), false);
  assert.equal(isBlockedPrcHost(''), false);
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

  const claudeCode = renderClientRecipe('claude-code', cfg);
  assert.deepEqual(JSON.parse(claudeCode.remoteConfig), { mcpServers: { demo: { type: 'http', url: cfg.mcpUrl } } });

  const jan = renderClientRecipe('jan', cfg);
  assert.deepEqual(JSON.parse(jan.remoteConfig), { mcpServers: { demo: { type: 'http', url: cfg.mcpUrl } } });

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

  const openclaw = renderClientRecipe('openclaw', cfg);
  assert.equal(openclaw.configPath, '~/.openclaw/openclaw.json');
  assert.equal(openclaw.remoteCli, 'openclaw mcp add demo --url https://demo.coloradostartups.org/mcp --transport streamable-http');
  assert.deepEqual(JSON.parse(openclaw.remoteConfig), {
    mcp: { servers: { demo: { url: cfg.mcpUrl, transport: 'streamable-http', auth: 'oauth' } } },
  });

  const anythingllm = renderClientRecipe('anythingllm', cfg);
  assert.deepEqual(JSON.parse(anythingllm.remoteConfig), {
    mcpServers: { demo: { type: 'streamable', url: cfg.mcpUrl } },
  });

  const openhands = getClient('openhands');
  assert.equal(openhands?.configFormat, 'json');
  assert.equal(openhands?.configPath, '~/.openhands/mcp.json');

  const mistralVibe = renderClientRecipe('mistral-vibe', cfg);
  assert.ok(mistralVibe.remoteConfig?.includes('[[mcp_servers]]'));

  const ollama = getClient('ollama');
  assert.equal(ollama?.licenseNote, 'MIT (local model engine; pair with ollmcp or any MCP host)');

  // Security validation: http://, credentials, PRC hosts, bad slugs, shell metacharacters, or traversal stdio packages fail.
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'http://demo.example.com/mcp' }), TypeError);
  assert.throws(() => renderClientRecipe('claude', { ...cfg, mcpUrl: 'https://user:pass@demo.example.com/mcp' }), TypeError);
  for (const host of [
    'chat.deepseek.com',
    'api.baichuan-ai.com',
    'api.minimaxi.com',
    'api.01.ai',
    'mcp.aliyun.com',
    'open.bigmodel.cn',
    'open.zhipuai.com',
    'cdn.bcebos.com',
    'api.qcloud.com',
    'console.huaweicloud.com',
    'gitee.com',
  ]) {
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

test('registry/oss-stack.json validates cleanly across all 8 non-PRC $0 creative domains', () => {
  const summary = validateOssStackRegistry();
  assert.equal(summary.domainCount, 8);
  assert.equal(summary.toolCount, 23);
  assert.equal(summary.communityCappedCount, 5);
  assert.equal(summary.paidAdapterCount, 5);
  assert.equal(summary.checkedAt, '2026-12-16');
  assert.equal(OSS_CREATIVE_STACK.schemaVersion, '1.0.0');

  const expectedByDomain = {
    'game-design': ['godot-mcp', 'bevy', 'rapier-physics'],
    'character-3d': ['blender-3d', 'blender-mcp', 'shap-e-mit', 'gltf-transform', 'meshoptimizer', 'ktx2-basis'],
    'rigging-animation': ['blender-rigify'],
    'images-pbr': ['comfyui-flux2-klein-4b', 'comfyui-flux-schnell', 'material-maker'],
    'videos-cutscenes': ['comfyui-mochi-1', 'ffmpeg-webcodecs'],
    'web-3d-interactivity': ['threejs-webgl', 'babylonjs-webgpu', 'playcanvas-engine'],
    'vector-2d-ui': ['pixijs-2d', 'rive-oss-runtime', 'thorvg-lottie'],
    'audio-voice-sfx': ['kokoro-webaudio', 'chatterbox-tts'],
  };

  assert.deepEqual(OSS_STACK_DOMAINS.map((d) => d.id), Object.keys(expectedByDomain));
  for (const [domainId, expectedIds] of Object.entries(expectedByDomain)) {
    const tools = listOssToolsByDomain(domainId);
    assert.deepEqual(tools.map((t) => t.id), expectedIds);
    for (const tool of tools) {
      assert.equal(tool.costUsd, 0);
      assert.equal(tool.commercialUse, true);
      assert.equal(tool.checkedAt, '2026-12-16');
      assert.ok(tool.docUrl.startsWith('https://'));
      assert.equal(isAllowedAiClient(tool.id), true);
    }
  }

  for (const deprecatedId of ['shap-e-mit', 'comfyui-flux-schnell', 'ltx-2']) {
    const entry = getOssTool(deprecatedId);
    assert.equal(entry?.deprecated, true, `expected ${deprecatedId} to remain resolvable with deprecated: true`);
  }
  assert.deepEqual(
    validateOssModelList(['shap-e-mit', 'comfyui-flux-schnell', 'ltx-2']).map((t) => t.id),
    ['shap-e-mit', 'comfyui-flux-schnell', 'ltx-2'],
  );
});

test('OSS stack exports are deeply frozen and package.json exports oss-stack.json', () => {
  assert.equal(Object.isFrozen(OSS_CREATIVE_STACK), true);
  assert.equal(Object.isFrozen(OSS_STACK_DOMAINS), true);
  assert.equal(Object.isFrozen(DEFAULT_OSS_MODEL_IDS), true);
  assert.equal(Object.isFrozen(OPTIONAL_PAID_ADAPTERS), true);
  assert.equal(Object.isFrozen(EXCLUDED_OSS_MODEL_TOKENS), true);
  assert.equal(Object.isFrozen(OSS_CREATIVE_STACK.communityCappedOptional), true);

  for (const domain of OSS_STACK_DOMAINS) {
    assert.equal(Object.isFrozen(domain), true);
    assert.equal(Object.isFrozen(domain.tools), true);
    for (const tool of domain.tools) {
      assert.equal(Object.isFrozen(tool), true);
    }
  }
  for (const adapter of Object.values(OPTIONAL_PAID_ADAPTERS)) {
    assert.equal(Object.isFrozen(adapter), true);
    assert.equal(Object.isFrozen(adapter.ossDefaultIds), true);
  }
  for (const entry of OSS_CREATIVE_STACK.communityCappedOptional) {
    assert.equal(Object.isFrozen(entry), true);
  }

  assert.throws(() => {
    DEFAULT_OSS_MODEL_IDS.push('extra');
  }, TypeError);
  assert.throws(() => {
    OPTIONAL_PAID_ADAPTERS.meshy3d.enabledByDefault = true;
  }, TypeError);

  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./registry/oss-stack.json'], './registry/oss-stack.json');
});

test('DEFAULT_OSS_MODEL_IDS, communityCappedOptional, and optionalPaidAdapters enforce OSS-first defaults', () => {
  assert.deepEqual([...DEFAULT_OSS_MODEL_IDS], [
    'blender-3d',
    'blender-mcp',
    'blender-rigify',
    'gltf-transform',
    'meshoptimizer',
    'ktx2-basis',
    'comfyui-flux2-klein-4b',
    'material-maker',
    'comfyui-mochi-1',
    'threejs-webgl',
    'pixijs-2d',
    'godot-mcp',
    'kokoro-webaudio',
  ]);
  const validatedDefaults = validateOssModelList(DEFAULT_OSS_MODEL_IDS);
  assert.equal(validatedDefaults.length, 13);

  assert.deepEqual(
    OSS_CREATIVE_STACK.communityCappedOptional.map((entry) => entry.id),
    ['ltx-video', 'ltx-2', 'ltx-2.5', 'fish-audio-drama-3', 'stable-audio-open'],
  );
  for (const entry of OSS_CREATIVE_STACK.communityCappedOptional) {
    assert.equal(entry.enabledByDefault, false);
    assert.equal(entry.costUsd, 0);
    assert.equal(entry.commercialUse, true);
    assert.ok(entry.revenueCapUsd > 0);
    assert.ok(entry.revenueCapLabel.startsWith('<$'));
  }
  assert.equal(getOssTool('ltx-video')?.revenueCapLabel, '<$10M');
  assert.equal(getOssTool('ltx-2')?.enabledByDefault, false);
  assert.equal(getOssTool('ltx-2.5')?.revenueCapUsd, 10000000);
  assert.equal(getOssTool('fish-audio-drama-3')?.revenueCapUsd, 500000);
  assert.equal(getOssTool('fish-audio-drama-3')?.revenueCapLabel, '<$500K');
  assert.equal(getOssTool('stable-audio-open')?.revenueCapUsd, 1000000);
  assert.equal(getOssTool('stable-audio-open')?.revenueCapLabel, '<$1M');

  assert.deepEqual(Object.keys(OPTIONAL_PAID_ADAPTERS), [
    'meshy3d',
    'riveEditor',
    'elevenLabs',
    'suno',
    'briaFibo2',
  ]);
  assert.deepEqual([...OPTIONAL_PAID_ADAPTERS.meshy3d.ossDefaultIds], ['blender-3d', 'blender-mcp', 'gltf-transform']);
  assert.deepEqual([...OPTIONAL_PAID_ADAPTERS.briaFibo2.ossDefaultIds], ['comfyui-flux2-klein-4b', 'material-maker']);
  assert.equal(OPTIONAL_PAID_ADAPTERS.briaFibo2.revenueCapUsd, 2000000);
  assert.equal(OPTIONAL_PAID_ADAPTERS.briaFibo2.freeCallsPerMonth, 2000);
  assert.equal(OPTIONAL_PAID_ADAPTERS.briaFibo2.cardRequired, true);
  assert.equal(OPTIONAL_PAID_ADAPTERS.briaFibo2.overageUsdPerCall, 0.04);
  assert.equal(OPTIONAL_PAID_ADAPTERS.briaFibo2.fineTuningIncluded, false);
  assert.equal(OPTIONAL_PAID_ADAPTERS.briaFibo2.attributionRequired, true);

  for (const adapter of Object.values(OPTIONAL_PAID_ADAPTERS)) {
    assert.equal(adapter.enabledByDefault, false);
    assert.ok(adapter.ossDefaultIds.length > 0);
    for (const ossId of adapter.ossDefaultIds) {
      const tool = getOssTool(ossId);
      assert.ok(tool, `expected OSS default ${ossId} to exist`);
      assert.equal(tool.costUsd, 0);
    }
  }
});

test('getOssTool, listOssToolsByDomain, and validateOssModelList handle edge cases and reject excluded models', () => {
  assert.equal(getOssTool(' Blender-3D ')?.id, 'blender-3d');
  assert.equal(getOssTool('unknown-tool'), null);
  assert.equal(getOssTool(123), null);
  assert.equal(getOssTool('bad\uD800id'), null);

  assert.deepEqual(listOssToolsByDomain('unknown-domain'), []);
  assert.equal(Object.isFrozen(listOssToolsByDomain('unknown-domain')), true);
  assert.deepEqual(listOssToolsByDomain(null), []);

  const deduped = validateOssModelList(['blender-3d', 'BLENDER-3D', 'godot-mcp']);
  assert.deepEqual(deduped.map((t) => t.id), ['blender-3d', 'godot-mcp']);

  assert.deepEqual(validateOssModelList(['ltx-video', 'ltx-2']).map((t) => t.id), ['ltx-video', 'ltx-2']);
  assert.throws(
    () => validateOssModelList(['ltx-video'], { allowCommunityCapped: false }),
    TypeError,
  );

  for (const badList of [[], null, 'blender-3d', [''], ['   '], [123], ['bad\x00id'], ['bad\uD800id'], ['bad\uDC00id']]) {
    assert.throws(() => validateOssModelList(badList), TypeError);
  }

  for (const excluded of [
    'trellis',
    'comfyui-trellis-mit',
    'unirig',
    'omnigen2',
    'hunyuan3d',
    'triposf',
    'kling',
    'hailuo',
    'vidu',
    'wan2.1',
    'wan-2.1',
    'deepseek',
    'qwen',
    'example.cn',
    'https://chat.deepseek.com/model',
    'flux-1-dev',
    'FLUX.1 [dev]',
    'flux-dev',
    'piper1-gpl',
    'ming-image',
    'inclusionai',
    'baai',
  ]) {
    assert.ok(EXCLUDED_OSS_MODEL_TOKENS.length > 0);
    assert.throws(
      () => validateOssModelList([excluded]),
      /Excluded PRC or non-commercial/,
      `expected ${excluded} to be rejected`,
    );
  }
  assert.equal(EXCLUDED_OSS_MODEL_TOKENS.includes('ming'), false);

  assert.throws(() => validateOssModelList(['unknown-oss-tool']), /Unknown OSS creative stack tool ID/);
});

test('validateOssStackRegistry rejects malformed entries, http:// docUrls, PRC hosts, and enabledByDefault overrides', () => {
  const clone = () => structuredClone(OSS_CREATIVE_STACK);

  const badHttp = clone();
  badHttp.domains[0].tools[0].docUrl = 'http://docs.godotengine.org';
  assert.throws(() => validateOssStackRegistry(badHttp), TypeError);

  const badPrc = clone();
  badPrc.domains[0].tools[0].docUrl = 'https://docs.example.cn';
  assert.throws(() => validateOssStackRegistry(badPrc), TypeError);

  const badCapped = clone();
  badCapped.communityCappedOptional[0].enabledByDefault = true;
  assert.throws(() => validateOssStackRegistry(badCapped), TypeError);

  const badPaid = clone();
  badPaid.optionalPaidAdapters.meshy3d.enabledByDefault = true;
  assert.throws(() => validateOssStackRegistry(badPaid), TypeError);

  const badCost = clone();
  badCost.domains[1].tools[0].costUsd = 10;
  assert.throws(() => validateOssStackRegistry(badCost), TypeError);

  const badCappedCommercial = clone();
  badCappedCommercial.communityCappedOptional[0].commercialUse = false;
  assert.throws(() => validateOssStackRegistry(badCappedCommercial), TypeError);

  const missingPaidAdapter = clone();
  delete missingPaidAdapter.optionalPaidAdapters.suno;
  assert.throws(() => validateOssStackRegistry(missingPaidAdapter), TypeError);

  const missingBria = clone();
  delete missingBria.optionalPaidAdapters.briaFibo2;
  assert.throws(() => validateOssStackRegistry(missingBria), TypeError);

  for (const mutateDate of [
    (s) => { s.checkedAt = ['2026-12-16']; },
    (s) => { s.domains[0].tools[0].checkedAt = ['2026-12-16']; },
    (s) => { s.communityCappedOptional[0].checkedAt = ['2026-12-16']; },
    (s) => { s.optionalPaidAdapters.suno.checkedAt = ['2026-12-16']; },
  ]) {
    const badDate = clone();
    mutateDate(badDate);
    assert.throws(() => validateOssStackRegistry(badDate), TypeError);
  }
});

test('registry/index.mjs loads cleanly without globalThis.structuredClone (WebKit < 15.4 compatibility)', async () => {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone');
  delete globalThis.structuredClone;
  try {
    const mod = await import('./index.mjs?no-structured-clone=1');
    assert.equal(Object.isFrozen(mod.OSS_CREATIVE_STACK), true);
    assert.equal(mod.validateOssStackRegistry().domainCount, 8);
    assert.equal(mod.validateWorkersAiRegistry().modelCount, 9);
  } finally {
    if (prevDesc) {
      Object.defineProperty(globalThis, 'structuredClone', prevDesc);
    }
  }
});

test('standalone Workers AI catalog exports, freezes, validates free-tier models, and blocks PRC prefixes', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.exports['./registry/workers-ai'], {
    types: './registry/workers-ai.d.ts',
    default: './registry/workers-ai.mjs',
  });
  assert.equal(pkg.exports['./registry/workers-ai.json'], './registry/workers-ai.json');

  const workersAiSource = readFileSync(new URL('./workers-ai.mjs', import.meta.url), 'utf8');
  assert.equal(workersAiSource.includes('oss-stack.json'), false);
  assert.equal(workersAiSource.includes('ai-clients.json'), false);
  assert.equal(workersAiSource.includes('structuredClone'), false);
  assert.ok(workersAiSource.includes('@colorado-startups/cloudflare-free-tier-guard/workers-ai'));

  const workersAiJson = JSON.parse(readFileSync(new URL('./workers-ai.json', import.meta.url), 'utf8'));
  assert.deepEqual(workersAiJson, STANDALONE_WORKERS_AI_REGISTRY);

  assert.equal(WORKERS_AI_REGISTRY, STANDALONE_WORKERS_AI_REGISTRY);
  assert.equal(WORKERS_AI_MODELS, STANDALONE_WORKERS_AI_MODELS);
  assert.equal(getWorkersAiModel, standaloneGetWorkersAiModel);
  assert.equal(validateWorkersAiModelId, standaloneValidateWorkersAiModelId);
  assert.equal(validateWorkersAiRegistry, standaloneValidateWorkersAiRegistry);

  const summary = validateWorkersAiRegistry();
  assert.equal(summary.modelCount, 9);
  assert.equal(summary.checkedAt, '2026-12-16');
  assert.equal(summary.freeNeuronsPerDay, 10000);
  assert.equal(WORKERS_AI_REGISTRY.freeTier.resetUtc, '00:00');
  assert.equal(WORKERS_AI_REGISTRY.freeTier.quotaExhaustedStatus, 429);
  assert.equal(WORKERS_AI_REGISTRY.freeTier.costUsd, 0);
  assert.equal(Object.isFrozen(WORKERS_AI_REGISTRY), true);
  assert.equal(Object.isFrozen(WORKERS_AI_MODELS), true);

  const expectedIds = [
    '@cf/openai/gpt-oss-20b',
    '@cf/meta/llama-3.2-3b-instruct',
    '@cf/meta/llama-3.2-1b-instruct',
    '@cf/google/gemma-4-26b-a4b-it',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
    '@cf/mistralai/mistral-small-3.1-24b-instruct',
    '@cf/google/embeddinggemma-2',
    '@cf/black-forest-labs/flux-2-klein-4b',
    '@cf/openai/whisper-large-v3-turbo',
  ];
  assert.deepEqual(WORKERS_AI_MODELS.map((m) => m.id), expectedIds);
  for (const id of expectedIds) {
    assert.equal(validateWorkersAiModelId(id).id, id);
    assert.equal(getWorkersAiModel(` ${id.toUpperCase()} `)?.id, id);
  }
  assert.equal(getWorkersAiModel('@cf/meta/nonexistent'), null);
  assert.equal(getWorkersAiModel(123), null);

  for (const blockedPrefix of ['@cf/qwen/qwen3-30b', '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', '@cf/baai/bge-m3']) {
    assert.throws(() => validateWorkersAiModelId(blockedPrefix), /Excluded PRC Workers AI model ID/);
    const badReg = JSON.parse(JSON.stringify(WORKERS_AI_REGISTRY));
    badReg.models.push({
      ...WORKERS_AI_MODELS[0],
      id: blockedPrefix,
    });
    assert.throws(() => validateWorkersAiRegistry(badReg), /non-PRC guardrail/);
  }
  assert.throws(() => validateWorkersAiModelId('@cf/meta/unknown-model'), /Unknown Workers AI catalog model ID/);
});
