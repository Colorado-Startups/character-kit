// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { removeClientConfig, writeClientConfig } from './index.mjs';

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
