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

    // 4. Vibe empty array assignment replaced cleanly; conflicting non-empty array rejected.
    const vibeEmptyPath = path.join(dir, 'vibe-empty.toml');
    fs.writeFileSync(vibeEmptyPath, 'model = "devstral"\nmcp_servers = [] # empty\n');
    writeLocalClientConfig({
      filePath: vibeEmptyPath,
      format: 'toml',
      remoteConfigKind: 'vibeTomlArray',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8792/mcp',
    });
    const vibeEmptyText = fs.readFileSync(vibeEmptyPath, 'utf8');
    assert.ok(vibeEmptyText.includes('model = "devstral"'));
    assert.equal(/mcp_servers\s*=\s*\[\]/.test(vibeEmptyText), false);
    assert.ok(vibeEmptyText.includes('[[mcp_servers]]'));

    const vibeConflictPath = path.join(dir, 'vibe-conflict.toml');
    fs.writeFileSync(vibeConflictPath, 'mcp_servers = ["legacy"]\n');
    assert.throws(() => writeLocalClientConfig({
      filePath: vibeConflictPath,
      format: 'toml',
      remoteConfigKind: 'vibeTomlArray',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8792/mcp',
    }), TypeError);

    // 5. Goose stdio with empty args emits explicit YAML list `args: []`.
    const gooseEmptyArgs = renderLocalClientConfig({
      clientId: 'goose',
      slug: 'demo',
      name: 'Demo',
      command: 'demo-mcp',
    });
    assert.ok(gooseEmptyArgs.includes('args: []'));

    // 6. Gemini and Cline registered JSON remoteConfigKinds work for loopback and stdio.
    const geminiLoopback = JSON.parse(renderLocalClientConfig({
      format: 'json',
      remoteConfigKind: 'geminiHttpUrl',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8793/mcp',
    }));
    assert.deepEqual(geminiLoopback.mcpServers.demo, { httpUrl: 'http://127.0.0.1:8793/mcp' });
    const clineLoopback = JSON.parse(renderLocalClientConfig({
      format: 'json',
      remoteConfigKind: 'clineStreamableHttp',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8794/mcp',
    }));
    assert.deepEqual(clineLoopback.mcpServers.demo, {
      type: 'streamableHttp',
      url: 'http://127.0.0.1:8794/mcp',
    });
    const geminiStdio = JSON.parse(renderLocalClientConfig({
      format: 'json',
      remoteConfigKind: 'geminiHttpUrl',
      slug: 'demo',
      command: 'demo-mcp',
      args: ['--stdio'],
    }));
    assert.deepEqual(geminiStdio.mcpServers.demo, { command: 'demo-mcp', args: ['--stdio'] });

    // 6b. Jan uses mcpServersHttp (type: http for loopback, command/args for stdio).
    const janLoopback = JSON.parse(renderLocalClientConfig({
      clientId: 'jan',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8799/mcp',
    }));
    assert.deepEqual(janLoopback.mcpServers.demo, { type: 'http', url: 'http://127.0.0.1:8799/mcp' });
    const janStdio = JSON.parse(renderLocalClientConfig({
      clientId: 'jan',
      slug: 'demo',
      command: 'demo-mcp',
      args: ['--stdio'],
    }));
    assert.deepEqual(janStdio.mcpServers.demo, { command: 'demo-mcp', args: ['--stdio'] });

    // 7. Codex inline table under [mcp_servers] and root dotted assignment are replaced without duplicate keys.
    const codexInlinePath = path.join(dir, 'codex-inline.toml');
    fs.writeFileSync(codexInlinePath, '[mcp_servers]\nkeep = { url = "https://keep.example.com/mcp" }\ndemo = { url = "http://127.0.0.1:8000/mcp" }\n');
    writeLocalClientConfig({
      filePath: codexInlinePath,
      clientId: 'openai',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8795/mcp',
    });
    const codexInlineText = fs.readFileSync(codexInlinePath, 'utf8');
    assert.ok(codexInlineText.includes('keep = { url = "https://keep.example.com/mcp" }'));
    assert.equal(codexInlineText.includes('127.0.0.1:8000'), false);
    assert.ok(codexInlineText.includes('[mcp_servers.demo]'));

    const codexDottedPath = path.join(dir, 'codex-dotted.toml');
    fs.writeFileSync(codexDottedPath, 'mcp_servers.demo.url = "http://127.0.0.1:8001/mcp"\nmodel = "gpt-5"\n');
    writeLocalClientConfig({
      filePath: codexDottedPath,
      clientId: 'openai',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8796/mcp',
    });
    const codexDottedText = fs.readFileSync(codexDottedPath, 'utf8');
    assert.equal(codexDottedText.includes('127.0.0.1:8001'), false);
    assert.ok(codexDottedText.includes('model = "gpt-5"'));
    assert.ok(codexDottedText.includes('[mcp_servers.demo]'));

    // 8. Quoted single/double YAML keys replaced cleanly without duplicating siblings.
    const quotedYamlPath = path.join(dir, 'hermes-quoted.yaml');
    fs.writeFileSync(
      quotedYamlPath,
      'mcp_servers:\n  "demo":\n    url: "http://127.0.0.1:8002/mcp"\n  \'keep_single\':\n    url: "https://keep.example.com/mcp"\n',
    );
    writeLocalClientConfig({
      filePath: quotedYamlPath,
      clientId: 'hermes',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8797/mcp',
    });
    const quotedYamlText = fs.readFileSync(quotedYamlPath, 'utf8');
    assert.equal(quotedYamlText.includes('127.0.0.1:8002'), false);
    assert.equal(quotedYamlText.includes('"demo":'), false);
    assert.ok(quotedYamlText.includes("'keep_single':"));
    assert.ok(quotedYamlText.includes('url: "http://127.0.0.1:8797/mcp"'));

    // 9. YAML document-end marker (...) keeps both new and existing sections inside the document.
    const docEndPath = path.join(dir, 'hermes-docend.yaml');
    fs.writeFileSync(docEndPath, 'model: default\n...\n');
    writeLocalClientConfig({
      filePath: docEndPath,
      clientId: 'hermes',
      slug: 'demo',
      localUrl: 'http://127.0.0.1:8798/mcp',
    });
    const docEndText = fs.readFileSync(docEndPath, 'utf8');
    assert.ok(docEndText.indexOf('mcp_servers:') < docEndText.indexOf('\n...'));
    assert.ok(docEndText.indexOf('url: "http://127.0.0.1:8798/mcp"') < docEndText.indexOf('\n...'));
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
