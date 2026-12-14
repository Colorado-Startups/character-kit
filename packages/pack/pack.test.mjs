// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertSafePublicUrl,
  buildM365Bundle,
  buildMcpbBundle,
  buildOpenAiPluginBundle,
  buildServerJson,
  buildZip,
  isBlockedPrcHost,
  normalizeZipPath,
  parsePackCli,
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
  assert.throws(() => buildZip([{ path: 'dup.txt', content: '1' }, { path: 'dup.txt', content: '2' }]), TypeError);
});

test('URL and PRC host validation reject insecure schemes, embedded credentials, and blocked domains', () => {
  assert.equal(isBlockedPrcHost('api.deepseek.com'), true);
  assert.equal(isBlockedPrcHost('SUB.EXAMPLE.CN.'), true);
  assert.equal(isBlockedPrcHost('coloradostartups.org'), false);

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
    remotes: [{ url: 'https://demo.coloradostartups.org/mcp' }],
    tools: sampleTools(),
  });
  assert.equal(server.$schema, SERVER_SCHEMA_URL);
  assert.equal(server.websiteUrl, 'https://demo.coloradostartups.org');
  assert.equal(server.remotes[0].type, 'streamable-http');

  const mcpb = buildMcpbBundle({
    id: 'demo-app',
    displayName: 'Demo App',
    version: '1.0.0',
    description: 'Fictional MCPB bundle.',
    mcpUrl: 'https://demo.coloradostartups.org/mcp',
    tools: sampleTools(),
  });
  assert.equal(mcpb.manifest.manifest_version, '0.3');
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
  assert.equal(openai.pluginJson.extensions['com.openai'].interface.termsOfServiceURL, 'https://coloradostartups.org/terms/');
  assert.deepEqual(openai.mcpJson.mcpServers['demo-app'].extensions['com.openai'].auth, { type: 'none' });
  assert.ok(openai.entries.some((e) => e.path === 'skills/demo-app/SKILL.md'));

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
  assert.equal(m365.manifestJson.manifestVersion, '1.19');
  assert.equal(m365.declarativeAgentJson.version, 'v1.3');
  assert.equal(m365.aiPluginJson.runtimes[0].auth.type, 'OAuthPluginVault');
  assert.equal(m365.aiPluginJson.runtimes[0].auth.client_secret, undefined);
});

test('runPackCli writes requested outputs, enforces asset confinement, and verifies ZIP readability', () => {
  const dir = mkdtempSync(join(tmpdir(), 'character-kit-pack-'));
  try {
    mkdirSync(join(dir, 'assets'), { recursive: true });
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

    // Asset escape attempt outside config directory must fail.
    writeFileSync(cfgPath, JSON.stringify({ ...cfg, openai: { ...cfg.openai, assets: [{ path: 'assets/evil.png', source: '../secret.txt' }] } }));
    assert.throws(() => runPackCli(['--config', cfgPath, '--openai-zip', '--terms-url', 'https://example.com/t'], dir), /escapes config directory/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
