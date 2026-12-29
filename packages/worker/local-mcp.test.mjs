// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { removeLocalClientConfig, writeLocalClientConfig } from '../connect/local.mjs';
import {
  assertStrictLoopbackHost,
  assertStrictLoopbackUrl,
  LOCAL_MCP_HOST,
  openLocalSqlite,
  startLocalMcpServer,
} from './local-mcp.mjs';

const SAMPLE_MIGRATIONS = [
  'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)',
];

function makeSampleEngineConfig(sql) {
  return {
    server: { name: 'sample-tier0-hero', version: '1.0.0' },
    instructions: 'Sample local-first Hero Agent running with zero cloud credentials.',
    tools: [
      {
        name: 'note_save',
        description: 'Save a note to local SQLite.',
        inputSchema: {
          type: 'object',
          properties: { body: { type: 'string', minLength: 1 } },
          required: ['body'],
          additionalProperties: false,
        },
        annotations: { title: 'Save Note', readOnlyHint: false },
        handler: async ({ body }) => {
          sql.run('INSERT INTO notes (body) VALUES (?)', body);
          const rows = sql.all('SELECT COUNT(*) AS cnt FROM notes');
          return { saved: true, count: Number(rows[0].cnt) };
        },
      },
      {
        name: 'note_list',
        description: 'List saved notes from local SQLite.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'List Notes', readOnlyHint: true },
        handler: async () => {
          const rows = sql.all('SELECT id, body FROM notes ORDER BY id ASC');
          return { notes: rows.map((r) => ({ id: Number(r.id), body: String(r.body) })) };
        },
      },
    ],
  };
}

function rawHttpRequest({ port, reqPath = '/mcp', method = 'POST', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('strict loopback validators allow only 127.0.0.1 and reject LAN, wildcard, and IPv6 hosts', () => {
  assert.equal(assertStrictLoopbackHost('127.0.0.1'), LOCAL_MCP_HOST);
  for (const badHost of ['0.0.0.0', '::', '::1', 'localhost', '192.168.1.5', '10.0.0.2', ' 127.0.0.1', '']) {
    assert.throws(() => assertStrictLoopbackHost(badHost), TypeError);
  }

  assert.equal(assertStrictLoopbackUrl('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp');
  for (const badUrl of [
    '',
    'https://127.0.0.1:8787/mcp',
    'http://127.0.0.1/mcp',
    'http://localhost:8787/mcp',
    'http://0.0.0.0:8787/mcp',
    'http://[::1]:8787/mcp',
    'http://192.168.1.10:8787/mcp',
    'http://user:pass@127.0.0.1:8787/mcp',
    'http://127.0.0.1:8787/mcp;rm',
  ]) {
    assert.throws(() => assertStrictLoopbackUrl(badUrl), TypeError);
  }
});

test('loopback local MCP enforces 127.0.0.1, 0600 DB, DNS-rebinding/Origin blocks, clean shutdown, and persistence across restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-local-mcp-'));
  const dataDir = path.join(dir, 'data');
  const dbPath = path.join(dataDir, 'hero.sqlite');
  const realTarget = path.join(dir, 'real.sqlite');
  const linkTarget = path.join(dir, 'link.sqlite');
  fs.writeFileSync(realTarget, '');
  fs.symlinkSync(realTarget, linkTarget);

  try {
    // Reject symlinked DB paths and symlinked WAL sidecars.
    assert.throws(() => openLocalSqlite({ dbPath: linkTarget }), /symbolic link/);
    const walDb = path.join(dir, 'wal-guarded.sqlite');
    fs.symlinkSync(realTarget, `${walDb}-wal`);
    assert.throws(() => openLocalSqlite({ dbPath: walDb }), /symbolic link/);

    // Reject non-loopback bind host before opening server.
    await assert.rejects(
      () => startLocalMcpServer({
        transport: 'loopback',
        host: '0.0.0.0',
        dbPath,
        migrations: SAMPLE_MIGRATIONS,
        createHandler: ({ sql }) => makeSampleEngineConfig(sql),
      }),
      TypeError,
    );

    // 1. Start first instance with zero cloud credentials.
    const srv1 = await startLocalMcpServer({
      transport: 'loopback',
      port: 0,
      dbPath,
      migrations: SAMPLE_MIGRATIONS,
      createHandler: ({ sql }) => makeSampleEngineConfig(sql),
    });
    const oldPort = srv1.port;
    try {
      assert.equal(srv1.host, '127.0.0.1');
      assert.ok(srv1.port > 0);
      assert.equal(srv1.url, `http://127.0.0.1:${srv1.port}/mcp`);

      // Verify 0700 dir and 0600 DB file permissions.
      assert.equal(fs.statSync(dataDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);

      // Reject DNS-rebinding Host header and browser Origin header.
      const badHostRes = await rawHttpRequest({
        port: srv1.port,
        headers: { host: 'evil.example:80', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(badHostRes.status, 403);
      assert.equal(JSON.parse(badHostRes.text).error, 'invalid_host');

      const badOriginRes = await rawHttpRequest({
        port: srv1.port,
        headers: {
          host: `127.0.0.1:${srv1.port}`,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(badOriginRes.status, 403);
      assert.equal(JSON.parse(badOriginRes.text).error, 'origin_not_allowed');

      // Reject non-origin-form request target (400 instead of 500).
      const badTargetRes = await rawHttpRequest({
        port: srv1.port,
        reqPath: `http://127.0.0.1:${srv1.port}/mcp`,
        method: 'GET',
        headers: { host: `127.0.0.1:${srv1.port}` },
      });
      assert.equal(badTargetRes.status, 400);
      assert.equal(JSON.parse(badTargetRes.text).error, 'invalid_request_target');

      // Oversized body returns 413 early.
      const bigBody = JSON.stringify({ pad: 'a'.repeat(600 * 1024) });
      const bigRes = await rawHttpRequest({
        port: srv1.port,
        headers: {
          host: `127.0.0.1:${srv1.port}`,
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(bigBody)),
        },
        body: bigBody,
      });
      assert.equal(bigRes.status, 413);

      // Wire 0600 Hermes YAML + Claude JSON configs pointing to live loopback URL.
      const hermesCfg = path.join(dir, 'hermes.yaml');
      const claudeCfg = path.join(dir, 'claude.json');
      const hw = writeLocalClientConfig({
        filePath: hermesCfg,
        clientId: 'hermes',
        slug: 'samplehero',
        name: 'Sample Hero',
        localUrl: srv1.url,
      });
      assert.equal(hw.transport, 'loopback');
      assert.equal(fs.statSync(hermesCfg).mode & 0o777, 0o600);
      const hermesText = fs.readFileSync(hermesCfg, 'utf8');
      assert.ok(hermesText.includes(srv1.url));
      assert.equal(hermesText.includes('auth: oauth'), false);

      writeLocalClientConfig({
        filePath: claudeCfg,
        clientId: 'claude',
        slug: 'samplehero',
        name: 'Sample Hero',
        localUrl: srv1.url,
      });
      assert.equal(fs.statSync(claudeCfg).mode & 0o777, 0o600);
      assert.equal(JSON.parse(fs.readFileSync(claudeCfg, 'utf8')).mcpServers.samplehero.url, srv1.url);

      // Persist state via MCP tools/call.
      const saveRes = await fetch(srv1.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: { name: 'note_save', arguments: { body: 'persisted across restart' } },
        }),
      });
      assert.equal(saveRes.status, 200);
      const saveJson = await saveRes.json();
      assert.deepEqual(saveJson.result.structuredContent, { saved: true, count: 1 });
    } finally {
      // Clean idempotent shutdown: socket stops accepting connections.
      await Promise.all([srv1.close(), srv1.close()]);
    }
    assert.equal(srv1.isClosed(), true);
    await assert.rejects(() => rawHttpRequest({ port: oldPort, method: 'GET' }));

    // 2. Restart on same SQLite file and confirm state persisted.
    const srv2 = await startLocalMcpServer({
      transport: 'loopback',
      port: 0,
      dbPath,
      migrations: SAMPLE_MIGRATIONS,
      createHandler: ({ sql }) => makeSampleEngineConfig(sql),
    });
    try {
      const listRes = await fetch(srv2.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'note_list', arguments: {} },
        }),
      });
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      assert.deepEqual(listJson.result.structuredContent.notes, [
        { id: 1, body: 'persisted across restart' },
      ]);
    } finally {
      await srv2.close();
    }

    // Clean removal of local configs.
    const hermesCfg = path.join(dir, 'hermes.yaml');
    const claudeCfg = path.join(dir, 'claude.json');
    assert.equal(removeLocalClientConfig({ filePath: hermesCfg, clientId: 'hermes', slug: 'samplehero' }).changed, true);
    assert.equal(removeLocalClientConfig({ filePath: claudeCfg, clientId: 'claude', slug: 'samplehero' }).changed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stdio local MCP persists SQLite state and shuts down cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-local-stdio-'));
  const dbPath = path.join(dir, 'stdio.sqlite');
  try {
    const stdin1 = new EventEmitter();
    const out1 = [];
    const srv1 = await startLocalMcpServer({
      transport: 'stdio',
      dbPath,
      migrations: SAMPLE_MIGRATIONS,
      stdin: stdin1,
      stdout: { write: (c) => out1.push(String(c)) },
      createHandler: ({ sql }) => makeSampleEngineConfig(sql),
    });
    stdin1.emit(
      'data',
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'note_save', arguments: { body: 'stdio-note' } },
      })}\n`,
    );
    stdin1.emit('end');
    await srv1.done;
    await srv1.close();
    assert.equal(srv1.isClosed(), true);
    assert.deepEqual(JSON.parse(out1.join('').trim()).result.structuredContent, { saved: true, count: 1 });

    const stdin2 = new EventEmitter();
    const out2 = [];
    const srv2 = await startLocalMcpServer({
      transport: 'stdio',
      dbPath,
      migrations: SAMPLE_MIGRATIONS,
      stdin: stdin2,
      stdout: { write: (c) => out2.push(String(c)) },
      createHandler: ({ sql }) => makeSampleEngineConfig(sql),
    });
    stdin2.emit(
      'data',
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'note_list', arguments: {} },
      })}\n`,
    );
    stdin2.emit('end');
    await srv2.done;
    await srv2.close();
    assert.deepEqual(JSON.parse(out2.join('').trim()).result.structuredContent.notes, [
      { id: 1, body: 'stdio-note' },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stdio local MCP exits cleanly on SIGTERM even while parent keeps stdin open', async () => {
  const localMcpUrl = new URL('./local-mcp.mjs', import.meta.url).href;
  const script = `
    import { startLocalMcpServer } from ${JSON.stringify(localMcpUrl)};
    await startLocalMcpServer({
      transport: 'stdio',
      registerSignalHandlers: true,
      server: { name: 'sigterm-test', version: '1.0.0' },
      tools: [],
    });
    process.stdout.write('READY\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Child did not print READY')), 3000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  child.kill('SIGTERM');
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Child hung after SIGTERM with open stdin'));
    }, 3000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  child.stdin.end();
  assert.equal(exitCode, 0);
});
