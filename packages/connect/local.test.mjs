// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  removeLocalClientConfig,
  renderLocalClientConfig,
  writeLocalClientConfig,
} from './index.mjs';

test('writeLocalClientConfig enforces 0600, backups, and format preservation across JSON/TOML/YAML', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-local-'));
  try {
    // 1. Hermes YAML loopback (no auth: oauth) + preserves sibling entries.
    const hermesPath = path.join(dir, 'config.yaml');
    fs.writeFileSync(hermesPath, 'mcp_servers:\n  keep_me:\n    url: "https://keep.example.com/mcp"\n    auth: oauth\n');
    fs.chmodSync(hermesPath, 0o644);
    const hw = writeLocalClientConfig({
      filePath: hermesPath,
      clientId: 'hermes',
      slug: 'guildalf',
      name: 'Guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
    });
    assert.equal(hw.changed, true);
    assert.equal(hw.transport, 'loopback');
    assert.equal(fs.statSync(hermesPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(hw.backupPath).mode & 0o777, 0o600);
    const hermesText = fs.readFileSync(hermesPath, 'utf8');
    assert.ok(hermesText.includes('keep_me:'));
    assert.ok(hermesText.includes('url: "http://127.0.0.1:8787/mcp"'));
    assert.equal(hermesText.match(/guildalf:[\s\S]*?# character-kit:end guildalf/)?.[0].includes('auth: oauth'), false);

    // No-op rewrite still enforces 0600.
    fs.chmodSync(hermesPath, 0o644);
    const noop = writeLocalClientConfig({
      filePath: hermesPath,
      clientId: 'hermes',
      slug: 'guildalf',
      name: 'Guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
    });
    assert.equal(noop.changed, false);
    assert.equal(fs.statSync(hermesPath).mode & 0o777, 0o600);

    // Switch Hermes entry to stdio cleanly.
    const hs = writeLocalClientConfig({
      filePath: hermesPath,
      clientId: 'hermes',
      slug: 'guildalf',
      name: 'Guildalf',
      command: 'demo-mcp',
      args: ['--serve-local', '--stdio'],
    });
    assert.equal(hs.transport, 'stdio');
    const hermesStdio = fs.readFileSync(hermesPath, 'utf8');
    assert.ok(hermesStdio.includes('command: "demo-mcp"'));
    assert.ok(hermesStdio.includes('- "--serve-local"'));
    assert.equal(hermesStdio.includes('127.0.0.1:8787'), false);
    assert.equal(removeLocalClientConfig({ filePath: hermesPath, clientId: 'hermes', slug: 'guildalf' }).changed, true);

    // 2. Claude JSON, VS Code JSONC, OpenCode JSON, OpenClaw JSON.
    const claudePath = path.join(dir, 'claude.json');
    fs.writeFileSync(claudePath, JSON.stringify({ mcpServers: { keep: { url: 'https://keep.example.com/mcp' } } }, null, 2));
    writeLocalClientConfig({
      filePath: claudePath,
      clientId: 'claude',
      slug: 'guildalf',
      command: 'demo-mcp',
      args: ['--stdio'],
      env: { MODE: 'local' },
    });
    const claudeJson = JSON.parse(fs.readFileSync(claudePath, 'utf8'));
    assert.deepEqual(claudeJson.mcpServers.guildalf, {
      command: 'demo-mcp',
      args: ['--stdio'],
      env: { MODE: 'local' },
    });
    assert.equal(claudeJson.mcpServers.keep.url, 'https://keep.example.com/mcp');
    assert.equal(fs.statSync(claudePath).mode & 0o777, 0o600);

    const vscodePath = path.join(dir, 'vscode.json');
    fs.writeFileSync(vscodePath, '// comment\n{\n  "servers": { "keep": { "type": "http", "url": "https://keep.example.com/mcp", }, }\n}\n');
    writeLocalClientConfig({
      filePath: vscodePath,
      clientId: 'copilot-vscode',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8788/mcp',
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(vscodePath, 'utf8')).servers.guildalf, {
      type: 'http',
      url: 'http://127.0.0.1:8788/mcp',
    });

    const opencodeSnippet = JSON.parse(renderLocalClientConfig({
      clientId: 'opencode',
      slug: 'guildalf',
      command: 'demo-mcp',
      args: ['--stdio'],
    }));
    assert.deepEqual(opencodeSnippet.mcp.guildalf, {
      type: 'local',
      command: ['demo-mcp', '--stdio'],
      environment: {},
    });

    const openclawSnippet = JSON.parse(renderLocalClientConfig({
      clientId: 'openclaw',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8789/mcp',
    }));
    assert.deepEqual(openclawSnippet.mcp.servers.guildalf, {
      url: 'http://127.0.0.1:8789/mcp',
      transport: 'streamable-http',
    });

    // 3. Goose YAML, Codex TOML, and Vibe TOML array.
    const goosePath = path.join(dir, 'goose.yaml');
    writeLocalClientConfig({
      filePath: goosePath,
      clientId: 'goose',
      slug: 'guildalf',
      name: 'Guildalf',
      localUrl: 'http://127.0.0.1:8790/mcp',
    });
    assert.ok(fs.readFileSync(goosePath, 'utf8').includes('uri: "http://127.0.0.1:8790/mcp"'));

    const tomlPath = path.join(dir, 'config.toml');
    fs.writeFileSync(tomlPath, '[mcp_servers.other]\nurl = "https://other.example.com/mcp"\n');
    writeLocalClientConfig({
      filePath: tomlPath,
      clientId: 'openai',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8791/mcp',
    });
    const tomlText = fs.readFileSync(tomlPath, 'utf8');
    assert.ok(tomlText.includes('[mcp_servers.other]'));
    assert.ok(tomlText.includes('[mcp_servers.guildalf]'));
    assert.ok(tomlText.includes('url = "http://127.0.0.1:8791/mcp"'));

    const vibePath = path.join(dir, 'vibe.toml');
    writeLocalClientConfig({
      filePath: vibePath,
      format: 'toml',
      remoteConfigKind: 'vibeTomlArray',
      slug: 'guildalf',
      command: 'demo-mcp',
      args: ['--stdio'],
    });
    const vibeText = fs.readFileSync(vibePath, 'utf8');
    assert.ok(vibeText.includes('[[mcp_servers]]'));
    assert.ok(vibeText.includes('transport = "stdio"'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeLocalClientConfig refuses symlinks, non-loopback URLs, unsafe commands, and portal clients', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-local-sec-'));
  try {
    const realFile = path.join(dir, 'real.json');
    const linkFile = path.join(dir, 'link.json');
    fs.writeFileSync(realFile, '{}');
    fs.symlinkSync(realFile, linkFile);

    assert.throws(() => writeLocalClientConfig({
      filePath: linkFile,
      clientId: 'claude',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
    }), /symbolic link/);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad.json'),
      clientId: 'claude',
      slug: 'guildalf',
      localUrl: 'http://0.0.0.0:8787/mcp',
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad2.json'),
      clientId: 'claude',
      slug: 'guildalf',
      localUrl: 'http://localhost:8787/mcp',
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad3.json'),
      clientId: 'claude',
      slug: 'guildalf',
      command: 'demo; rm -rf /',
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad4.json'),
      clientId: 'claude',
      slug: 'guildalf',
      command: 'demo',
      args: ['ok'],
      env: JSON.parse('{"__proto__":"evil"}'),
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad5.json'),
      clientId: 'm365-copilot',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad6.json'),
      clientId: 'claude',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
      command: 'demo',
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad7.yaml'),
      clientId: 'hermes',
      format: 'json',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
    }), TypeError);

    assert.throws(() => writeLocalClientConfig({
      filePath: path.join(dir, 'bad8.json'),
      format: 'json',
      remoteConfigKind: 'hermesYaml',
      slug: 'guildalf',
      localUrl: 'http://127.0.0.1:8787/mcp',
    }), TypeError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
