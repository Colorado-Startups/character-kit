// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  detectInstalledClients,
  parseConnectCli,
  removeClientConfig,
  resolveClientConfigPath,
  runConnectCli,
  writeClientConfig,
} from './index.mjs';

test('writeClientConfig and removeClientConfig enforce 0600, backups, and format preservation across JSON/TOML/YAML', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-'));
  try {
    // 1. JSON (preserves existing servers, creates backup, enforces 0600, cleanly removes only slug)
    const jsonPath = path.join(dir, 'claude_desktop_config.json');
    fs.writeFileSync(jsonPath, JSON.stringify({ theme: 'dark', mcpServers: { existing: { url: 'https://keep.example.com/mcp' } } }, null, 2));
    const jsonWrite = writeClientConfig({
      filePath: jsonPath,
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    assert.equal(jsonWrite.changed, true);
    assert.ok(jsonWrite.backupPath && fs.existsSync(jsonWrite.backupPath));
    assert.equal(fs.statSync(jsonPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(jsonWrite.backupPath).mode & 0o777, 0o600);
    const parsedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(parsedJson.theme, 'dark');
    assert.equal(parsedJson.mcpServers.existing.url, 'https://keep.example.com/mcp');
    assert.equal(parsedJson.mcpServers.guildalf.url, 'https://guildalf.workers.dev/mcp');

    const jsonRm = removeClientConfig({ filePath: jsonPath, slug: 'guildalf', format: 'json', remoteConfigKind: 'mcpServers' });
    assert.equal(jsonRm.changed, true);
    const afterRmJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(Object.hasOwn(afterRmJson.mcpServers, 'guildalf'), false);
    assert.equal(afterRmJson.mcpServers.existing.url, 'https://keep.example.com/mcp');

    // 2. TOML (preserves unrelated tables & settings)
    const tomlPath = path.join(dir, 'config.toml');
    fs.writeFileSync(tomlPath, 'model = "gpt-5"\n\n[mcp_servers.other]\nurl = "https://other.example.com/mcp"\n');
    writeClientConfig({
      filePath: tomlPath,
      clientId: 'openai',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const tomlText = fs.readFileSync(tomlPath, 'utf8');
    assert.ok(tomlText.includes('[mcp_servers.other]'));
    assert.ok(tomlText.includes('[mcp_servers.guildalf]'));
    assert.equal(fs.statSync(tomlPath).mode & 0o777, 0o600);
    removeClientConfig({ filePath: tomlPath, slug: 'guildalf', format: 'toml' });
    const afterRmToml = fs.readFileSync(tomlPath, 'utf8');
    assert.ok(afterRmToml.includes('[mcp_servers.other]'));
    assert.equal(afterRmToml.includes('[mcp_servers.guildalf]'), false);

    // 3. YAML (Goose extensions upsert & clean uninstall)
    const yamlPath = path.join(dir, 'config.yaml');
    fs.writeFileSync(yamlPath, 'extensions:\n  keep_me:\n    enabled: true\n');
    writeClientConfig({
      filePath: yamlPath,
      clientId: 'goose',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const yamlText = fs.readFileSync(yamlPath, 'utf8');
    assert.ok(yamlText.includes('keep_me:'));
    assert.ok(yamlText.includes('uri: "https://guildalf.workers.dev/mcp"'));
    removeClientConfig({ filePath: yamlPath, slug: 'guildalf', format: 'yaml' });
    const afterRmYaml = fs.readFileSync(yamlPath, 'utf8');
    assert.ok(afterRmYaml.includes('keep_me:'));
    assert.equal(afterRmYaml.includes('guildalf:'), false);

    // 3b. Hermes YAML (`mcp_servers:` section upsert & clean uninstall) + 4-space YAML indentation safety
    const hermesPath = path.join(dir, 'hermes.yaml');
    fs.writeFileSync(hermesPath, 'mcp_servers:\n  keep_hermes:\n    url: "https://keep.example.com/mcp"\n    auth: oauth\n');
    writeClientConfig({
      filePath: hermesPath,
      clientId: 'hermes',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const hermesText = fs.readFileSync(hermesPath, 'utf8');
    assert.ok(hermesText.includes('keep_hermes:'));
    assert.ok(hermesText.includes('url: "https://guildalf.workers.dev/mcp"'));
    assert.ok(hermesText.includes('auth: oauth'));
    removeClientConfig({ filePath: hermesPath, slug: 'guildalf', clientId: 'hermes' });
    const afterRmHermes = fs.readFileSync(hermesPath, 'utf8');
    assert.ok(afterRmHermes.includes('keep_hermes:'));
    assert.equal(afterRmHermes.includes('guildalf:'), false);

    // 3c. 4-space YAML sections preserve sibling indentation and cleanly remove unmarked 4-space entries.
    const fourSpaceYamlPath = path.join(dir, 'four-space.yaml');
    fs.writeFileSync(
      fourSpaceYamlPath,
      'mcp_servers:\n    keep_four:\n        url: "https://keep4.example.com/mcp"\n    guildalf:\n        url: "https://old.example.com/mcp"\n        auth: oauth\n',
    );
    writeClientConfig({
      filePath: fourSpaceYamlPath,
      clientId: 'hermes',
      slug: 'linken',
      name: 'Linken',
      mcpUrl: 'https://linken.workers.dev/mcp',
    });
    const fourAfterWrite = fs.readFileSync(fourSpaceYamlPath, 'utf8');
    assert.ok(fourAfterWrite.includes('    keep_four:\n        url: "https://keep4.example.com/mcp"'));
    assert.ok(fourAfterWrite.includes('    linken:\n      url: "https://linken.workers.dev/mcp"\n      auth: oauth'));
    removeClientConfig({ filePath: fourSpaceYamlPath, slug: 'guildalf', clientId: 'hermes' });
    const fourAfterRm = fs.readFileSync(fourSpaceYamlPath, 'utf8');
    assert.equal(fourAfterRm.includes('guildalf:'), false);
    assert.ok(fourAfterRm.includes('    keep_four:'));
    assert.ok(fourAfterRm.includes('    linken:'));

    // 3d. OpenClaw nested `mcp.servers` and AnythingLLM `type: streamable` JSON writers.
    const openclawPath = path.join(dir, 'openclaw.json');
    fs.writeFileSync(openclawPath, JSON.stringify({ theme: 'light', mcp: { servers: { keep: { url: 'https://keep.example.com/mcp', transport: 'streamable-http' } } } }, null, 2));
    writeClientConfig({
      filePath: openclawPath,
      clientId: 'openclaw',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const parsedOpenclaw = JSON.parse(fs.readFileSync(openclawPath, 'utf8'));
    assert.deepEqual(parsedOpenclaw.mcp.servers.guildalf, {
      url: 'https://guildalf.workers.dev/mcp',
      transport: 'streamable-http',
      auth: 'oauth',
    });
    assert.equal(parsedOpenclaw.mcp.servers.keep.url, 'https://keep.example.com/mcp');
    const freshOpenclawPath = path.join(dir, 'openclaw-fresh.json');
    fs.writeFileSync(freshOpenclawPath, JSON.stringify({ theme: 'dark' }, null, 2));
    writeClientConfig({
      filePath: freshOpenclawPath,
      clientId: 'openclaw',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const parsedFreshOpenclaw = JSON.parse(fs.readFileSync(freshOpenclawPath, 'utf8'));
    assert.equal(parsedFreshOpenclaw.theme, 'dark');
    assert.equal(parsedFreshOpenclaw.mcp.servers.guildalf.transport, 'streamable-http');
    removeClientConfig({ filePath: openclawPath, slug: 'guildalf', clientId: 'openclaw' });
    const openclawAfterRm = JSON.parse(fs.readFileSync(openclawPath, 'utf8'));
    assert.equal(Object.hasOwn(openclawAfterRm.mcp.servers, 'guildalf'), false);
    assert.equal(openclawAfterRm.mcp.servers.keep.url, 'https://keep.example.com/mcp');

    const anythingPath = path.join(dir, 'anythingllm_mcp_servers.json');
    writeClientConfig({
      filePath: anythingPath,
      clientId: 'anythingllm',
      slug: 'linken',
      name: 'Linken',
      mcpUrl: 'https://linken.workers.dev/mcp',
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(anythingPath, 'utf8')), {
      mcpServers: { linken: { type: 'streamable', url: 'https://linken.workers.dev/mcp' } },
    });

    // 4. Client aliases & case sensitivity use canonical remoteConfigKind; VS Code JSONC comments & trailing commas parse cleanly AND comments survive edits & reconnects.
    const vscodePath = path.join(dir, 'vscode.json');
    fs.writeFileSync(
      vscodePath,
      '// Project MCP servers\n{\n  /* kept comment */\n  "servers": {\n    // Staging server note\n    "keep": { "type": "http", "url": "https://keep.example.com/mcp", },\n  },\n}\n',
    );
    const vscodeWrite = writeClientConfig({
      filePath: vscodePath,
      clientId: 'copilot-vscode',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    assert.equal(vscodeWrite.remoteConfigKind, 'vscodeServers');
    const afterVscodeWrite = fs.readFileSync(vscodePath, 'utf8');
    assert.ok(afterVscodeWrite.includes('// Project MCP servers'));
    assert.ok(afterVscodeWrite.includes('/* kept comment */'));
    assert.ok(afterVscodeWrite.includes('// Staging server note'));

    // 5. Byte-identical reconnect leaves comments intact and tightens permissions (0644 -> 0600).
    fs.chmodSync(vscodePath, 0o644);
    const noopWrite = writeClientConfig({
      filePath: vscodePath,
      clientId: 'GitHub-Copilot',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    assert.equal(noopWrite.changed, false);
    assert.equal(fs.readFileSync(vscodePath, 'utf8'), afterVscodeWrite);
    assert.equal(fs.statSync(vscodePath).mode & 0o777, 0o600);
    removeClientConfig({ filePath: vscodePath, slug: 'guildalf', clientId: 'copilot-vscode' });
    const afterVscodeRm = fs.readFileSync(vscodePath, 'utf8');
    assert.ok(afterVscodeRm.includes('// Project MCP servers'));
    assert.ok(afterVscodeRm.includes('// Staging server note'));
    assert.equal(afterVscodeRm.includes('guildalf'), false);

    // 6. Quoted TOML section headers & multiline array values do not leave duplicate tables (no URL host substring checks for CodeQL).
    const quotedTomlPath = path.join(dir, 'quoted.toml');
    fs.writeFileSync(quotedTomlPath, '[other]\nargs = [\n  "[mcp_servers.other]"\n]\n\n[ mcp_servers . "guildalf" ] # old\nurl = "https://previous.example/deprecated-mcp"\n');
    writeClientConfig({
      filePath: quotedTomlPath,
      clientId: 'OpenAI',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const updatedQuotedToml = fs.readFileSync(quotedTomlPath, 'utf8');
    assert.equal(updatedQuotedToml.includes('/deprecated-mcp'), false);
    assert.equal(updatedQuotedToml.includes('[ mcp_servers . "guildalf" ]'), false);
    assert.ok(updatedQuotedToml.includes('[mcp_servers.other]'));
    assert.equal(updatedQuotedToml.match(/\[mcp_servers\.guildalf\]/g)?.length, 1);

    // 7. YAML with `extensions: {} # comment`, nested `    extensions:`, and blank line inside unmarked extension keeps valid YAML.
    const complexYamlPath = path.join(dir, 'complex.yaml');
    fs.writeFileSync(
      complexYamlPath,
      'profile:\n  nested:\n    extensions: true\nextensions: {} # local\n  guildalf:\n    name: "Old"\n\n    enabled: false\n  # keep sibling note\n  keep_other:\n    enabled: true\n',
    );
    writeClientConfig({
      filePath: complexYamlPath,
      clientId: 'Goose',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const complexYaml = fs.readFileSync(complexYamlPath, 'utf8');
    assert.equal(complexYaml.match(/^extensions:/gm)?.length, 1);
    assert.ok(complexYaml.includes('extensions: # local'));
    assert.ok(complexYaml.includes('    extensions: true'));
    assert.equal(complexYaml.includes('enabled: false'), false);
    assert.ok(complexYaml.includes('  # keep sibling note'));
    assert.ok(complexYaml.includes('  keep_other:'));

    // 8. Column-0 YAML comment after unmarked extension + blank line survives removal/replacement.
    const colZeroYamlPath = path.join(dir, 'colzero.yaml');
    fs.writeFileSync(colZeroYamlPath, 'extensions:\n  guildalf:\n    enabled: true\n\n# Office provider note\nprovider: office\n');
    removeClientConfig({ filePath: colZeroYamlPath, slug: 'guildalf', clientId: 'goose' });
    const colZeroAfter = fs.readFileSync(colZeroYamlPath, 'utf8');
    assert.ok(colZeroAfter.includes('# Office provider note'));
    assert.ok(colZeroAfter.includes('provider: office'));
    assert.equal(colZeroAfter.includes('guildalf:'), false);

    // 9. Single-line JSONC closing brace after `//`, trailing comma + comment, and empty object inner comments all survive edits.
    const compactJsoncPath = path.join(dir, 'compact.json');
    fs.writeFileSync(compactJsoncPath, '{"servers":{\n// Project servers\n"guildalf": {"type":"http","url":"https://guildalf.workers.dev/mcp"}}}\n');
    removeClientConfig({ filePath: compactJsoncPath, slug: 'guildalf', clientId: 'copilot-vscode' });
    const compactAfterRm = fs.readFileSync(compactJsoncPath, 'utf8');
    assert.ok(compactAfterRm.includes('// Project servers'));
    writeClientConfig({
      filePath: compactJsoncPath,
      clientId: 'copilot-vscode',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    });
    const compactAfterAdd = fs.readFileSync(compactJsoncPath, 'utf8');
    assert.ok(compactAfterAdd.includes('// Project servers'));

    const trailingInlineCommentPath = path.join(dir, 'inline-comment.json');
    fs.writeFileSync(
      trailingInlineCommentPath,
      '{\n  "servers": {\n    "keep": {"type": "http", "url": "https://keep.example.com/mcp"}, // keep note\n    "guildalf": {"type": "http", "url": "https://guildalf.workers.dev/mcp"}\n  }\n}\n',
    );
    removeClientConfig({ filePath: trailingInlineCommentPath, slug: 'guildalf', clientId: 'copilot-vscode' });
    const inlineCommentAfter = fs.readFileSync(trailingInlineCommentPath, 'utf8');
    assert.ok(inlineCommentAfter.includes('// keep note'));
    const parsedInlineAfter = JSON.parse(inlineCommentAfter.replace('// keep note', ''));
    assert.equal(parsedInlineAfter.servers.keep.url, 'https://keep.example.com/mcp');
    assert.equal(Object.hasOwn(parsedInlineAfter.servers, 'guildalf'), false);

    // 10. Marker pair inside an unmarked YAML extension does not strand child fields after `# character-kit:end`.
    const splitMarkerYamlPath = path.join(dir, 'split-marker.yaml');
    fs.writeFileSync(
      splitMarkerYamlPath,
      'extensions:\n  guildalf:\n    enabled: true\n  # character-kit:begin guildalf\n  # character-kit:end guildalf\n    uri: "https://previous.example/split-mcp"\n  keep:\n    enabled: true\n',
    );
    removeClientConfig({ filePath: splitMarkerYamlPath, slug: 'guildalf', clientId: 'goose' });
    const splitAfterRm = fs.readFileSync(splitMarkerYamlPath, 'utf8');
    assert.equal(splitAfterRm.includes('/split-mcp'), false);
    assert.equal(splitAfterRm.includes('guildalf:'), false);
    assert.ok(splitAfterRm.includes('  keep:\n    enabled: true'));
    const flowYamlPath = path.join(dir, 'flow.yaml');
    fs.writeFileSync(flowYamlPath, 'extensions: { existing: { enabled: true } }\n');
    assert.throws(() => writeClientConfig({
      filePath: flowYamlPath,
      clientId: 'goose',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    }), /Unsupported inline YAML value/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeClientConfig refuses symlinks, portal clients, and unsafe URLs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-sec-'));
  try {
    const realFile = path.join(dir, 'real.json');
    const linkFile = path.join(dir, 'link.json');
    fs.writeFileSync(realFile, '{}');
    fs.symlinkSync(realFile, linkFile);

    assert.throws(() => writeClientConfig({
      filePath: linkFile,
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    }), /symbolic link/);

    const realSubdir = path.join(dir, 'real-dir');
    const linkSubdir = path.join(dir, 'link-dir');
    fs.mkdirSync(realSubdir);
    fs.symlinkSync(realSubdir, linkSubdir);
    assert.throws(() => writeClientConfig({
      filePath: path.join(linkSubdir, 'mcp.json'),
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    }), /symbolic link/);

    assert.throws(() => writeClientConfig({
      filePath: path.join(linkSubdir, 'newsub', 'deep', 'mcp.json'),
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    }), /symbolic link/);
    assert.equal(fs.existsSync(path.join(realSubdir, 'newsub')), false);

    assert.throws(() => writeClientConfig({
      filePath: path.join(dir, 'portal.json'),
      clientId: 'm365-copilot',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://guildalf.workers.dev/mcp',
    }), TypeError);

    assert.throws(() => writeClientConfig({
      filePath: path.join(dir, 'bad.json'),
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      mcpUrl: 'https://chat.deepseek.com/mcp',
    }), TypeError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('local packages/connect/writer.mjs duplicate is removed', () => {
  assert.equal(fs.existsSync(new URL('./writer.mjs', import.meta.url)), false);
});

test('AAC-9 resolveClientConfigPath and detectInstalledClients resolve OS paths and refuse symlinks', () => {
  assert.equal(
    resolveClientConfigPath('claude', { platform: 'darwin', homeDir: '/Users/demo' }),
    '/Users/demo/Library/Application Support/Claude/claude_desktop_config.json',
  );
  assert.equal(
    resolveClientConfigPath('claude-code', { platform: 'linux', homeDir: '/home/demo' }),
    '/home/demo/.claude.json',
  );
  assert.equal(
    resolveClientConfigPath('goose', {
      platform: 'win32',
      homeDir: 'C:\\Users\\demo',
      env: { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' },
    }),
    'C:\\Users\\demo\\AppData\\Roaming\\Block\\goose\\config\\config.yaml',
  );
  assert.equal(
    resolveClientConfigPath('boodlebox', { platform: 'darwin', homeDir: '/Users/demo' }),
    null,
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-detect-'));
  try {
    const homeDir = path.join(dir, 'home');
    const xdgConfigHome = path.join(dir, 'xdg-config');
    const hermesConfig = path.join(homeDir, '.hermes', 'config.yaml');
    fs.mkdirSync(path.dirname(hermesConfig), { recursive: true });
    fs.writeFileSync(hermesConfig, 'mcp_servers: {}\n');

    const claudeConfig = resolveClientConfigPath('claude', {
      platform: 'darwin',
      homeDir,
      env: { XDG_CONFIG_HOME: xdgConfigHome },
    });
    assert.ok(claudeConfig);
    fs.mkdirSync(path.dirname(claudeConfig), { recursive: true });
    const symlinkTarget = path.join(dir, 'target.json');
    fs.writeFileSync(symlinkTarget, '{}');
    fs.symlinkSync(symlinkTarget, claudeConfig);

    const detected = detectInstalledClients({
      platform: 'darwin',
      homeDir,
      env: { XDG_CONFIG_HOME: xdgConfigHome },
      clientIds: ['hermes', 'claude', 'goose', 'boodlebox'],
      includeMissing: true,
    });
    const byId = new Map(detected.map((entry) => [entry.id, entry]));

    assert.equal(byId.get('hermes')?.installed, true);
    assert.equal(byId.get('hermes')?.reason, 'config_file');
    assert.equal(byId.get('claude')?.installed, false);
    assert.equal(byId.get('claude')?.symlinkRefused, true);
    assert.equal(byId.get('claude')?.reason, 'symlink_refused');
    assert.equal(byId.get('goose')?.installed, false);
    assert.equal(byId.get('goose')?.reason, 'missing');
    assert.equal(byId.get('boodlebox')?.installed, false);
    assert.equal(byId.get('boodlebox')?.reason, 'portal_only');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AAC-10 writeClientConfig/removeClientConfig stdio and dryRun helpers and CLI smoke check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-stdio-'));
  try {
    const targetPath = path.join(dir, 'claude_desktop_config.json');
    const dryWrite = writeClientConfig({
      filePath: targetPath,
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      transport: 'stdio',
      stdioPackage: '@colorado-startups/guildalf',
      dryRun: true,
    });
    assert.equal(dryWrite.changed, true);
    assert.equal(dryWrite.transport, 'stdio');
    assert.equal(dryWrite.backupPath, null);
    assert.deepEqual(JSON.parse(dryWrite.preview).mcpServers.guildalf, {
      command: 'npx',
      args: ['-y', '@colorado-startups/guildalf'],
    });
    assert.equal(fs.existsSync(targetPath), false);

    const realWrite = writeClientConfig({
      filePath: targetPath,
      clientId: 'claude',
      slug: 'guildalf',
      name: 'Guildalf',
      transport: 'stdio',
      stdioPackage: '@colorado-startups/guildalf',
    });
    assert.equal(realWrite.changed, true);
    assert.equal(realWrite.transport, 'stdio');
    assert.equal(fs.existsSync(targetPath), true);
    assert.equal(fs.statSync(targetPath).mode & 0o777, 0o600);

    const dryRm = removeClientConfig({
      filePath: targetPath,
      clientId: 'claude',
      slug: 'guildalf',
      dryRun: true,
    });
    assert.equal(dryRm.changed, true);
    assert.equal(dryRm.backupPath, null);
    assert.equal(Object.hasOwn(JSON.parse(dryRm.preview).mcpServers, 'guildalf'), false);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(targetPath, 'utf8')).mcpServers, 'guildalf'), true);

    const realRm = removeClientConfig({
      filePath: targetPath,
      clientId: 'claude',
      slug: 'guildalf',
    });
    assert.equal(realRm.changed, true);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(targetPath, 'utf8')).mcpServers, 'guildalf'), false);

    const env = {
      HOME: path.join(dir, 'cli-home'),
      XDG_CONFIG_HOME: path.join(dir, 'cli-xdg'),
    };
    const listParsed = parseConnectCli(['list']);
    assert.equal(listParsed.command, 'list');
    const listRes = runConnectCli(['list'], { homeDir: env.HOME, env, platform: 'linux' });
    assert.equal(listRes.command, 'list');
    assert.equal(listRes.count, 33);

    const cliTarget = path.join(dir, 'cli-claude.json');
    const cliDry = runConnectCli(
      [
        'connect',
        '--client',
        'claude',
        '--slug',
        'guildalf',
        '--name',
        'Guildalf',
        '--stdio',
        '@colorado-startups/guildalf',
        '--file',
        cliTarget,
        '--dry-run',
      ],
      { homeDir: env.HOME, env, platform: 'linux' },
    );
    assert.equal(cliDry.command, 'connect');
    assert.equal(cliDry.changed, true);
    assert.equal(cliDry.transport, 'stdio');
    assert.equal(fs.existsSync(cliTarget), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AAC v0.3.2 fixes: type: http for claude-code/jan (#49) and kilo.jsonc with kilo.json fallback (#50)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-connect-032-'));
  const mcpUrl = 'https://guildalf.workers.dev/mcp';
  try {
    const homeDir = path.join(dir, 'home');
    const xdgConfig = path.join(dir, 'xdg-config');
    const xdgData = path.join(dir, 'xdg-data');
    const platform = process.platform === 'win32' ? 'win32' : (process.platform === 'darwin' ? 'darwin' : 'linux');
    const opts = { platform, homeDir, env: { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData } };

    const codeDry = runConnectCli(
      ['connect', '--client', 'claude-code', '--slug', 'guildalf', '--name', 'Guildalf', '--url', mcpUrl, '--dry-run'],
      opts,
    );
    assert.equal(codeDry.remoteConfigKind, 'mcpServersHttp');
    assert.deepEqual(JSON.parse(codeDry.preview), {
      mcpServers: { guildalf: { type: 'http', url: mcpUrl } },
    });

    const janDry = runConnectCli(
      ['connect', '--client', 'jan', '--slug', 'guildalf', '--name', 'Guildalf', '--url', mcpUrl, '--dry-run'],
      opts,
    );
    assert.equal(janDry.remoteConfigKind, 'mcpServersHttp');
    assert.deepEqual(JSON.parse(janDry.preview), {
      mcpServers: { guildalf: { type: 'http', url: mcpUrl } },
    });

    const desktopDry = runConnectCli(
      ['connect', '--client', 'claude-desktop', '--slug', 'guildalf', '--name', 'Guildalf', '--url', mcpUrl, '--dry-run'],
      opts,
    );
    assert.equal(desktopDry.remoteConfigKind, 'mcpServers');
    assert.deepEqual(JSON.parse(desktopDry.preview), {
      mcpServers: { guildalf: { url: mcpUrl } },
    });

    if (process.platform !== 'win32') {
      const kiloDir = platform === 'darwin'
        ? path.join(homeDir, '.config', 'kilo')
        : path.join(xdgConfig, 'kilo');
      const kiloJsonc = path.join(kiloDir, 'kilo.jsonc');
      const kiloJson = path.join(kiloDir, 'kilo.json');
      fs.mkdirSync(kiloDir, { recursive: true });

      // Neither present -> kilo.jsonc default.
      assert.equal(resolveClientConfigPath('kilo', opts), kiloJsonc);

      // kilo.json alone -> falls back to kilo.json.
      fs.writeFileSync(kiloJson, JSON.stringify({ mcp: {} }, null, 2));
      assert.equal(resolveClientConfigPath('kilo', opts), kiloJson);

      // Both present -> prefers kilo.jsonc.
      fs.writeFileSync(kiloJsonc, JSON.stringify({ mcp: {} }, null, 2));
      assert.equal(resolveClientConfigPath('kilo', opts), kiloJsonc);
      const kiloDry = runConnectCli(
        ['connect', '--client', 'kilo', '--slug', 'guildalf', '--name', 'Guildalf', '--url', mcpUrl, '--dry-run'],
        opts,
      );
      assert.equal(kiloDry.filePath, kiloJsonc);

      // kilo.jsonc alone -> targets kilo.jsonc.
      fs.unlinkSync(kiloJson);
      assert.equal(resolveClientConfigPath('kilo', opts), kiloJsonc);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
