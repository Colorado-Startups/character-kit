// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertSafePublicUrl,
  buildClaudeDirectorySubmission,
  buildDirectoryPackage,
  buildM365Bundle,
  buildMcpbBundle,
  buildOpenAiAppsManifest,
  buildOpenAiPluginBundle,
  buildServerJson,
  buildTeammatePack,
  buildZip,
  isBlockedPrcHost,
  normalizeZipPath,
  parsePackCli,
  PRC_BLOCKED_DOMAINS,
  runPackCli,
  SERVER_SCHEMA_URL,
  validateToolAnnotations,
} from './index.mjs';

function sampleTools() {
  return [
    {
      name: 'list_halls',
      description: 'List community halls.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'List Community Halls', readOnlyHint: true },
    },
  ];
}

test('buildZip produces deterministic reproducible archives and blocks path traversal', () => {
  const entries = [
    { path: 'z/second.txt', content: 'beta' },
    { path: 'a/first.json', content: JSON.stringify({ hello: 'world' }) },
  ];
  const zip1 = buildZip(entries);
  const zip2 = buildZip([...entries].reverse());
  assert.equal(Buffer.compare(zip1, zip2), 0);
  // PK\x03\x04 local header signature + PK\x05\x06 EOCD signature.
  assert.equal(zip1[0], 0x50);
  assert.equal(zip1[1], 0x4b);
  assert.equal(zip1[2], 0x03);
  assert.equal(zip1[3], 0x04);
  const text = Buffer.from(zip1).toString('latin1');
  assert.ok(text.includes('a/first.json'));
  assert.ok(text.includes('z/second.txt'));

  assert.throws(() => normalizeZipPath('../evil.txt'), TypeError);
  assert.throws(() => normalizeZipPath('/etc/passwd'), TypeError);
  assert.throws(() => normalizeZipPath('dir\\file.txt'), TypeError);
  assert.throws(() => normalizeZipPath('bad\0path'), TypeError);
  assert.throws(() => normalizeZipPath('a'.repeat(65536)), RangeError);
  assert.throws(() => buildZip([]), TypeError);
  assert.throws(() => buildZip([{ path: 'dup.txt', content: '1' }, { path: 'dup.txt', content: '2' }]), TypeError);
});

test('URL and PRC host validation reject insecure schemes, embedded credentials, and blocked domains', () => {
  assert.equal(Object.isFrozen(PRC_BLOCKED_DOMAINS), true);
  assert.equal(PRC_BLOCKED_DOMAINS.length, 23);
  assert.equal(isBlockedPrcHost('api.deepseek.com'), true);
  assert.equal(isBlockedPrcHost('SUB.EXAMPLE.CN.'), true);
  assert.equal(isBlockedPrcHost('mcp.qwen-proxy.example.com'), true);
  assert.equal(isBlockedPrcHost('coloradostartups.org'), false);

  for (const host of ['open.zhipuai.com', 'cdn.bcebos.com', 'api.qcloud.com', 'console.huaweicloud.com', 'gitee.com', 'deepseek-bridge.example.org']) {
    assert.equal(isBlockedPrcHost(host), true, `expected ${host} to be blocked`);
    assert.throws(() => assertSafePublicUrl(`https://${host}/mcp`, 'mcp'), /PRC-hosted/);
  }

  assert.throws(() => assertSafePublicUrl('http://example.com', 'website'), /https:\/\//);
  assert.throws(() => assertSafePublicUrl('https://user:pass@example.com', 'website'), /credentials/);
  assert.throws(() => assertSafePublicUrl('https://chat.deepseek.com/mcp', 'mcp'), /PRC-hosted/);
  assert.throws(() => assertSafePublicUrl('https://api.moonshot.ai/v1', 'mcp'), /PRC-hosted/);
  assert.equal(assertSafePublicUrl('https://guild.coloradostartups.org/mcp', 'mcp').hostname, 'guild.coloradostartups.org');
});

test('validateToolAnnotations rejects missing annotations.title', () => {
  assert.throws(
    () => validateToolAnnotations([{ name: 'bad', description: 'missing title', inputSchema: { type: 'object' }, annotations: {} }]),
    /annotations\.title/,
  );
  const validated = validateToolAnnotations(sampleTools());
  assert.equal(validated[0].annotations.title, 'List Community Halls');
});

test('buildServerJson, buildMcpbBundle, buildOpenAiPluginBundle, and buildM365Bundle produce compliant manifests and deterministic ZIPs', () => {
  const server = buildServerJson({
    name: 'io.github.Colorado-Startups/demo',
    title: 'Demo App',
    description: 'Fictional demo MCP server.',
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org/',
    repository: { url: 'https://github.com/Colorado-Startups/demo' },
    remotes: [{ url: 'https://{mcp_host}/mcp', variables: { mcp_host: { isRequired: true } } }],
    tools: sampleTools(),
  });
  assert.equal(server.$schema, SERVER_SCHEMA_URL);
  assert.equal(server.websiteUrl, 'https://demo.coloradostartups.org');
  assert.equal(server.remotes[0].type, 'streamable-http');
  assert.equal(server.remotes[0].url, 'https://{mcp_host}/mcp');

  const portServer = buildServerJson({
    name: 'io.github.Colorado-Startups/demo-port',
    title: 'Demo Port App',
    description: 'Supports port placeholders.',
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org',
    repository: { url: 'https://github.com/Colorado-Startups/demo' },
    remotes: [{ url: 'https://mcp.example.com:{port}/mcp' }],
  });
  assert.equal(portServer.remotes[0].url, 'https://mcp.example.com:{port}/mcp');

  // Templated remotes still enforce https:// prefix, embedded-credential, PRC-domain, and placeholder validation.
  assert.throws(
    () => buildServerJson({
      name: 'bad-slash',
      title: 'Bad',
      description: 'Missing //',
      version: '1.0.0',
      websiteUrl: 'https://example.org',
      repository: { url: 'https://github.com/example/bad' },
      remotes: [{ url: 'https:{host}/mcp' }],
    }),
    /must start with https:\/\//,
  );
  assert.throws(
    () => buildServerJson({
      name: 'bad-cred',
      title: 'Bad',
      description: 'Bad',
      version: '1.0.0',
      websiteUrl: 'https://example.org',
      repository: { url: 'https://github.com/example/bad' },
      remotes: [{ url: 'https://user:pass@api.deepseek.com/{tenant}/mcp' }],
    }),
    /credentials/,
  );
  assert.throws(
    () => buildServerJson({
      name: 'bad-prc',
      title: 'Bad',
      description: 'Bad',
      version: '1.0.0',
      websiteUrl: 'https://example.org',
      repository: { url: 'https://github.com/example/bad' },
      remotes: [{ url: 'https://mcp.example.cn/{tenant}/mcp' }],
    }),
    /PRC-hosted/,
  );

  // MCPB 0.3 requires local stdio server runtime config and rejects missing server.
  assert.throws(
    () => buildMcpbBundle({
      id: 'bad-mcpb',
      displayName: 'Bad',
      version: '1.0.0',
      description: 'Missing server',
    }),
    /MCPB 0\.3 requires/,
  );
  const mcpb = buildMcpbBundle({
    id: 'demo-app',
    displayName: 'Demo App',
    version: '1.0.0',
    description: 'Fictional MCPB bundle.',
    server: {
      type: 'node',
      entry_point: 'dist/index.js',
      mcp_config: {
        command: 'node',
        args: ['dist/index.js'],
        platform_overrides: {
          win32: { args: ['dist/index-win.js'], env: { MODE: 'win' } },
        },
      },
    },
    tools: sampleTools(),
  });
  assert.equal(mcpb.manifest.manifest_version, '0.3');
  assert.equal(mcpb.manifest.server.type, 'node');
  assert.deepEqual(mcpb.manifest.server.mcp_config.platform_overrides.win32.args, ['dist/index-win.js']);
  assert.equal(mcpb.manifest.tools[0].title, 'List Community Halls');
  assert.ok(mcpb.zip.length > 0);

  const openai = buildOpenAiPluginBundle({
    id: 'demo-app',
    displayName: 'Demo App',
    shortDescription: 'Fictional OpenAI plugin',
    version: '1.0.0',
    websiteURL: 'https://demo.coloradostartups.org',
    supportURL: 'https://coloradostartups.org/contact/',
    privacyPolicyURL: 'https://coloradostartups.org/privacy/',
    termsOfServiceURL: 'https://coloradostartups.org/terms/',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    skillMarkdown: '# Demo Skill\n',
    tools: sampleTools(),
  });
  assert.equal(openai.pluginJson.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(openai.mcpJson.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json');
  assert.equal(openai.pluginJson.extensions['com.openai'].interface.termsOfServiceURL, 'https://coloradostartups.org/terms/');
  assert.equal(openai.mcpJson.mcpServers['demo-app'].type, 'streamable-http');
  assert.deepEqual(openai.mcpJson.mcpServers['demo-app'].extensions['com.openai'].auth, { type: 'none' });
  assert.ok(openai.entries.some((e) => e.path === 'skills/demo-app/SKILL.md'));

  // OpenAI OAuth bundle requires explicit URLs + client mode + DCR registrationUrl and refuses unknown auth types/secrets.
  const openaiOauth = buildOpenAiPluginBundle({
    id: 'demo-oauth',
    displayName: 'Demo OAuth',
    shortDescription: 'OAuth OpenAI plugin',
    version: '1.0.0',
    websiteURL: 'https://demo.coloradostartups.org',
    supportURL: 'https://coloradostartups.org/contact/',
    privacyPolicyURL: 'https://coloradostartups.org/privacy/',
    termsOfServiceURL: 'https://coloradostartups.org/terms/',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    authType: 'oauth',
    oauth: {
      client: { mode: 'dcr' },
      authorizationUrl: 'https://demo.coloradostartups.org/authorize',
      tokenUrl: 'https://demo.coloradostartups.org/token',
      registrationUrl: 'https://demo.coloradostartups.org/register',
      baseScopes: ['demo:read'],
    },
  });
  assert.equal(openaiOauth.mcpJson.mcpServers['demo-oauth'].extensions['com.openai'].auth.authorizationUrl, 'https://demo.coloradostartups.org/authorize');
  assert.equal(openaiOauth.mcpJson.mcpServers['demo-oauth'].extensions['com.openai'].auth.registrationUrl, 'https://demo.coloradostartups.org/register');
  assert.throws(
    () => buildOpenAiPluginBundle({
      id: 'missing-reg',
      displayName: 'Missing Reg',
      shortDescription: 'DCR missing registrationUrl',
      version: '1.0.0',
      websiteURL: 'https://demo.coloradostartups.org',
      supportURL: 'https://coloradostartups.org/contact/',
      privacyPolicyURL: 'https://coloradostartups.org/privacy/',
      termsOfServiceURL: 'https://coloradostartups.org/terms/',
      mcpUrl: 'https://demo.coloradostartups.org/mcp',
      authType: 'oauth',
      oauth: {
        client: { mode: 'dcr' },
        authorizationUrl: 'https://demo.coloradostartups.org/authorize',
        tokenUrl: 'https://demo.coloradostartups.org/token',
      },
    }),
    /oauth\.registrationUrl/,
  );
  assert.throws(
    () => buildOpenAiPluginBundle({
      id: 'bad-auth-type',
      displayName: 'Bad Auth Type',
      shortDescription: 'Unknown authType rejected',
      version: '1.0.0',
      websiteURL: 'https://demo.coloradostartups.org',
      supportURL: 'https://coloradostartups.org/contact/',
      privacyPolicyURL: 'https://coloradostartups.org/privacy/',
      termsOfServiceURL: 'https://coloradostartups.org/terms/',
      mcpUrl: 'https://demo.coloradostartups.org/mcp',
      authType: 'bearer',
    }),
    /Unsupported OpenAI plugin authType/,
  );
  assert.throws(
    () => buildOpenAiPluginBundle({
      id: 'bad-oauth',
      displayName: 'Bad OAuth',
      shortDescription: 'Missing oauth metadata',
      version: '1.0.0',
      websiteURL: 'https://demo.coloradostartups.org',
      supportURL: 'https://coloradostartups.org/contact/',
      privacyPolicyURL: 'https://coloradostartups.org/privacy/',
      termsOfServiceURL: 'https://coloradostartups.org/terms/',
      mcpUrl: 'https://demo.coloradostartups.org/mcp',
      authType: 'oauth',
    }),
    /requires an oauth configuration/,
  );

  const m365 = buildM365Bundle({
    id: 'demo-app',
    appId: '11111111-2222-4333-8444-555555555555',
    name: 'Demo App',
    shortDescription: 'Fictional M365 agent',
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    termsOfUseUrl: 'https://coloradostartups.org/terms/',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    auth: { type: 'oauth', referenceId: 'vault-ref-1' },
    tools: sampleTools(),
  });
  assert.equal(m365.manifestJson.manifestVersion, '1.24');
  assert.equal(m365.declarativeAgentJson.version, 'v1.4');
  const m365Legacy = buildM365Bundle({
    id: 'demo-app',
    appId: '11111111-2222-4333-8444-555555555555',
    name: 'Demo App',
    shortDescription: 'Legacy schema compatibility check',
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    termsOfUseUrl: 'https://coloradostartups.org/terms/',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    manifestVersion: '1.19',
    declarativeAgentVersion: 'v1.3',
    tools: sampleTools(),
  });
  assert.equal(m365Legacy.manifestJson.manifestVersion, '1.19');
  assert.equal(m365Legacy.declarativeAgentJson.version, 'v1.3');
  assert.equal(m365.aiPluginJson.$schema, 'https://developer.microsoft.com/json-schemas/copilot/plugin/v2.4/schema.json');
  assert.equal(m365.aiPluginJson.schema_version, 'v2.4');
  assert.equal(m365.aiPluginJson.runtimes[0].auth.type, 'OAuthPluginVault');
  assert.equal(m365.aiPluginJson.runtimes[0].auth.reference_id, 'vault-ref-1');
  assert.equal(m365.aiPluginJson.runtimes[0].auth.client_secret, undefined);

  assert.throws(
    () => buildM365Bundle({
      id: 'demo-app',
      appId: '11111111-2222-4333-8444-555555555555',
      name: 'Demo App',
      shortDescription: 'Missing referenceId',
      version: '1.0.0',
      websiteUrl: 'https://demo.coloradostartups.org',
      privacyUrl: 'https://coloradostartups.org/privacy/',
      termsOfUseUrl: 'https://coloradostartups.org/terms/',
      mcpUrl: 'https://demo.coloradostartups.org/mcp',
      auth: { type: 'oauth' },
      tools: sampleTools(),
    }),
    /auth\.referenceId/,
  );
  assert.throws(
    () => buildM365Bundle({
      id: 'demo-app',
      appId: '11111111-2222-4333-8444-555555555555',
      name: 'Demo App',
      shortDescription: 'Unknown auth type',
      version: '1.0.0',
      websiteUrl: 'https://demo.coloradostartups.org',
      privacyUrl: 'https://coloradostartups.org/privacy/',
      termsOfUseUrl: 'https://coloradostartups.org/terms/',
      mcpUrl: 'https://demo.coloradostartups.org/mcp',
      auth: { type: 'bearer' },
      tools: sampleTools(),
    }),
    /Unsupported M365 plugin auth\.type/,
  );

  // M365 short/long strings truncate on Unicode code-point boundaries without splitting surrogate pairs.
  const m365Unicode = buildM365Bundle({
    id: 'unicode-app',
    appId: '11111111-2222-4333-8444-555555555555',
    name: `${'a'.repeat(29)}🚀extra`,
    shortDescription: `${'b'.repeat(79)}✨extra`,
    longDescription: `${'c'.repeat(3999)}🌟extra`,
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    termsOfUseUrl: 'https://coloradostartups.org/terms/',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    tools: sampleTools(),
  });
  assert.equal(m365Unicode.manifestJson.developer.name, `${'a'.repeat(29)}🚀ex`);
  assert.equal(Array.from(m365Unicode.manifestJson.developer.name).length, 32);
  assert.equal(m365Unicode.manifestJson.name.short, `${'a'.repeat(29)}🚀`);
  assert.equal(Array.from(m365Unicode.manifestJson.name.short).length, 30);
  assert.equal(m365Unicode.manifestJson.description.short, `${'b'.repeat(79)}✨`);
  assert.equal(Array.from(m365Unicode.manifestJson.description.short).length, 80);
  assert.equal(m365Unicode.manifestJson.description.full, `${'c'.repeat(3999)}🌟`);
  assert.equal(Array.from(m365Unicode.manifestJson.description.full).length, 4000);
  for (const text of [
    m365Unicode.manifestJson.developer.name,
    m365Unicode.manifestJson.name.short,
    m365Unicode.manifestJson.description.short,
    m365Unicode.manifestJson.description.full,
  ]) {
    assert.equal(Buffer.from(text, 'utf8').toString('utf8'), text);
  }
  const m365LegacyUnicode = buildM365Bundle({
    id: 'legacy-unicode-app',
    appId: '11111111-2222-4333-8444-555555555555',
    name: 'Colorado Small Business Help Center',
    shortDescription: 'Legacy developer.name cap check',
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    termsOfUseUrl: 'https://coloradostartups.org/terms/',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    manifestVersion: '1.19',
    declarativeAgentVersion: 'v1.3',
    tools: sampleTools(),
  });
  assert.equal(m365LegacyUnicode.manifestJson.manifestVersion, '1.19');
  assert.ok(Array.from(m365LegacyUnicode.manifestJson.developer.name).length <= 32);

  for (const badText of ['Bad\uD800App', 'Bad\uDC00App']) {
    assert.throws(
      () => buildM365Bundle({
        id: 'lone-surrogate',
        appId: '11111111-2222-4333-8444-555555555555',
        name: badText,
        shortDescription: 'Valid summary',
        version: '1.0.0',
        websiteUrl: 'https://demo.coloradostartups.org',
        privacyUrl: 'https://coloradostartups.org/privacy/',
        termsOfUseUrl: 'https://coloradostartups.org/terms/',
        mcpUrl: 'https://demo.coloradostartups.org/mcp',
        tools: sampleTools(),
      }),
      /unpaired UTF-16 surrogate/,
    );
  }
});

test('runPackCli writes requested outputs, blocks symlinks and path escapes, and verifies ZIP readability', () => {
  const outer = mkdtempSync(join(tmpdir(), 'character-kit-pack-outer-'));
  const dir = join(outer, 'work');
  try {
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(outer, 'secret.txt'), 'TOP-SECRET-OUTSIDE');
    writeFileSync(join(dir, 'assets', 'icon-48.png'), 'png48');
    const cfg = {
      slug: 'demo',
      id: 'demo',
      appId: '11111111-2222-4333-8444-555555555555',
      name: 'io.github.Colorado-Startups/demo',
      title: 'Demo App',
      shortDescription: 'Demo app short summary',
      description: 'Demo app long summary.',
      version: '1.0.0',
      websiteUrl: 'https://demo.coloradostartups.org',
      supportURL: 'https://coloradostartups.org/contact/',
      privacyPolicyURL: 'https://coloradostartups.org/privacy/',
      privacyUrl: 'https://coloradostartups.org/privacy/',
      termsUrl: 'https://coloradostartups.org/terms/',
      repository: { url: 'https://github.com/Colorado-Startups/demo' },
      remotes: [{ url: 'https://demo.coloradostartups.org/mcp' }],
      mcpUrl: 'https://demo.coloradostartups.org/mcp',
      server: { type: 'node', entry_point: 'dist/index.js', mcp_config: { command: 'node', args: ['dist/index.js'] } },
      tools: sampleTools(),
      openai: {
        id: 'demo',
        title: 'Demo App',
        shortDescription: 'Demo app short summary',
        version: '1.0.0',
        websiteUrl: 'https://demo.coloradostartups.org',
        supportURL: 'https://coloradostartups.org/contact/',
        privacyPolicyURL: 'https://coloradostartups.org/privacy/',
        mcpUrl: 'https://demo.coloradostartups.org/mcp',
        assets: [{ path: 'assets/icon-48.png', source: 'assets/icon-48.png' }],
      },
    };
    const cfgPath = join(dir, 'pack.json');
    const outDir = join(dir, 'dist');
    writeFileSync(cfgPath, JSON.stringify(cfg));

    const res = runPackCli([
      '--config', cfgPath,
      '--out', outDir,
      '--server-json',
      '--mcpb',
      '--openai-zip',
      '--m365',
      '--terms-url', 'https://coloradostartups.org/terms-override/',
      '--quiet',
    ], dir);
    assert.equal(res.written.length, 4);
    for (const file of res.written) {
      assert.ok(existsSync(file), `missing ${file}`);
    }
    const srv = JSON.parse(readFileSync(join(outDir, 'server.json'), 'utf8'));
    assert.equal(srv.title, 'Demo App');

    // Verify generated ZIP extracts cleanly with system unzip when available.
    try {
      const listOut = execFileSync('unzip', ['-l', join(outDir, 'demo-openai-plugin.zip')], { encoding: 'utf8' });
      assert.ok(listOut.includes('plugin.json'));
      assert.ok(listOut.includes('assets/icon-48.png'));
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    assert.throws(() => parsePackCli(['--unknown']), /Unknown flag/);
    assert.throws(() => parsePackCli(['--config', cfgPath, '--openai-zip', '--terms-url', 'http://bad.example']), /https:\/\//);

    // Asset escape via .. must fail.
    writeFileSync(cfgPath, JSON.stringify({ ...cfg, openai: { ...cfg.openai, assets: [{ path: 'assets/evil.png', source: '../secret.txt' }] } }));
    assert.throws(() => runPackCli(['--config', cfgPath, '--openai-zip', '--terms-url', 'https://example.com/t'], dir), /escapes config directory/);

    // Symlink inside assets/ pointing outside configDir must fail too.
    symlinkSync(join(outer, 'secret.txt'), join(dir, 'assets', 'leak.txt'));
    writeFileSync(cfgPath, JSON.stringify({ ...cfg, openai: { ...cfg.openai, assets: [{ path: 'assets/leak.txt', source: 'assets/leak.txt' }] } }));
    assert.throws(() => runPackCli(['--config', cfgPath, '--openai-zip', '--terms-url', 'https://example.com/t'], dir), /escapes config directory/);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test('buildTeammatePack emits deterministic SKILL.md, A2A v1.0 agent-card.json, and prevents frontmatter/handoff injection', () => {
  const pack = buildTeammatePack({
    slug: 'webseidon',
    name: 'Webseidon',
    role: 'Web & Edge Teammate',
    description: 'Builds and audits Cloudflare sites with Boss Audits.',
    mcpUrl: 'https://webseidon.example.workers.dev/mcp',
    handoffTargets: ['linken', 'legallas'],
  });
  assert.equal(pack.agentJson.slug, 'webseidon');
  assert.equal(pack.agentJson.schemaVersion, 'a2a/1.0');
  assert.equal(pack.agentJson.supportedInterfaces[0].protocolVersion, '1.0');
  assert.deepEqual(pack.agentJson.defaultInputModes, ['text/plain', 'application/json']);
  assert.deepEqual(pack.agentJson.handoffTargets, ['linken', 'legallas']);
  assert.ok(pack.recipes.some((r) => r.id === 'hermes'));
  assert.ok(pack.recipes.some((r) => r.id === 'openclaw'));
  assert.ok(pack.entries.some((e) => e.path === 'agent-card.json'));
  assert.ok(pack.entries.some((e) => e.path === 'SKILL.md' && String(e.content).includes('name: webseidon')));
  assert.ok(pack.zip.length > 100);
  assert.throws(() => buildTeammatePack({
    slug: 'webseidon',
    name: 'Webseidon',
    role: 'Web',
    description: 'Line 1\n---\nevil: true',
    mcpUrl: 'https://webseidon.example.workers.dev/mcp',
  }), TypeError);
  assert.throws(() => buildTeammatePack({
    slug: 'webseidon',
    name: 'Webseidon\uD800',
    role: 'Web',
    description: 'Desc',
    mcpUrl: 'https://webseidon.example.workers.dev/mcp',
  }), TypeError);
  assert.throws(() => buildTeammatePack({
    slug: 'webseidon',
    name: 'Webseidon',
    role: 'Web',
    description: 'Desc',
    mcpUrl: 'https://webseidon.example.workers.dev/mcp',
    handoffTargets: ['bad target!'],
  }), TypeError);
  assert.throws(() => buildTeammatePack({
    slug: 'webseidon',
    name: 'Webseidon',
    role: 'Web',
    description: 'Desc',
    mcpUrl: 'https://deepseek.com/mcp',
  }), TypeError);
});

test('pack facade re-exports directory packagers from AAC and deletes local duplicates', () => {
  for (const dup of ['./zip.mjs', './manifests.mjs', './cli.mjs']) {
    assert.equal(existsSync(new URL(dup, import.meta.url)), false, `expected ${dup} to be deleted`);
  }
  const claude = buildClaudeDirectorySubmission({
    name: 'Demo App',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    tools: sampleTools(),
  });
  assert.equal(claude.toolTitlesVerified, true);

  const openaiApps = buildOpenAiAppsManifest({
    title: 'Demo App',
    id: 'io.github.Colorado-Startups/demo',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    termsUrl: 'https://coloradostartups.org/terms/',
    tools: sampleTools(),
  });
  assert.equal(openaiApps.transport, 'streamable-http');

  const dirPkg = buildDirectoryPackage({
    slug: 'demo',
    id: 'demo',
    name: 'io.github.Colorado-Startups/demo',
    title: 'Demo App',
    description: 'Directory package check.',
    version: '1.0.0',
    websiteUrl: 'https://demo.coloradostartups.org',
    repository: { url: 'https://github.com/Colorado-Startups/demo' },
    remotes: [{ url: 'https://demo.coloradostartups.org/mcp' }],
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    privacyUrl: 'https://coloradostartups.org/privacy/',
    termsUrl: 'https://coloradostartups.org/terms/',
    clientIds: ['hermes', 'boodlebox'],
    tools: sampleTools(),
  });
  assert.ok(dirPkg.clientConfigs.hermes);
  assert.ok(dirPkg.clientConfigs.boodlebox);
});
