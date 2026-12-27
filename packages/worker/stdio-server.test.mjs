// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as cfgEdge from '@colorado-startups/cloudflare-free-tier-guard/edge';
import * as stdioMod from './stdio-server.mjs';
import {
  createMcpWorkerHandler,
  createStdioLineFramer,
  createStdioMcpServer,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  encodeStdioMessage,
  LATEST_PROTOCOL_VERSION,
  startStdioMcpServer,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './stdio-server.mjs';
import * as workerIndex from './index.mjs';

const STDIO_PATH = fileURLToPath(new URL('./stdio-server.mjs', import.meta.url));

function createMockStreams() {
  const stdin = new EventEmitter();
  const written = [];
  const stdout = {
    write(chunk) {
      written.push(String(chunk));
      return true;
    },
  };
  return {
    stdin,
    stdout,
    written,
    lines() {
      return written.join('').split('\n').filter(Boolean);
    },
  };
}

function makeSampleServerConfig(overrides = {}) {
  return {
    server: { name: 'sample-stdio-server', version: '1.0.0' },
    instructions: 'Sample read-only stdio MCP server.',
    tools: [
      {
        name: 'echo_text',
        description: 'Echo a message.',
        inputSchema: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 1 },
          },
          required: ['text'],
          additionalProperties: false,
        },
        annotations: { title: 'Echo Text', readOnlyHint: true },
        handler: async (args) => ({ echoed: args.text }),
      },
      {
        name: 'fail_tool',
        description: 'Always throws a standard error.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'Fail Tool', readOnlyHint: true },
        handler: async () => {
          throw new Error('boom');
        },
      },
      {
        name: 'rpc_error_tool',
        description: 'Throws with custom rpcCode.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'RPC Error Tool', readOnlyHint: true },
        handler: async () => {
          const err = new Error('custom rpc failure');
          err.rpcCode = -32001;
          throw err;
        },
      },
    ],
    resources: [
      {
        uri: 'memory://sample/readme',
        name: 'Sample Readme',
        mimeType: 'text/plain',
        text: 'hello resource',
      },
    ],
    prompts: [
      {
        name: 'greet',
        description: 'Greeting prompt',
        messages: [{ role: 'user', content: { type: 'text', text: 'Hi!' } }],
      },
    ],
    ...overrides,
  };
}

test('stdio-server.mjs stays pure Web Standards, re-exports cloudflare-free-tier-guard, and has no hardcoded IDs', () => {
  const src = readFileSync(STDIO_PATH, 'utf8');
  assert.doesNotMatch(src, /from\s+['"]node:/, 'stdio-server.mjs must not import node:* modules');
  assert.doesNotMatch(src, /\u2014| \u2013 /, 'stdio-server.mjs must not contain em or spaced en dashes');
  assert.doesNotMatch(
    src,
    /(?<!@)Colorado-Startups\/[a-z0-9-]+/i,
    'stdio-server.mjs must not hardcode repo slugs',
  );

  assert.equal(stdioMod.createMcpWorkerHandler, cfgEdge.createMcpWorkerHandler);
  assert.equal(stdioMod.DEFAULT_MAX_BODY_BYTES, cfgEdge.DEFAULT_MAX_BODY_BYTES);
  assert.equal(stdioMod.DEFAULT_PROTOCOL_VERSION, cfgEdge.DEFAULT_PROTOCOL_VERSION);
  assert.equal(stdioMod.DUAL_SPEC_PROTOCOL_VERSIONS, cfgEdge.DUAL_SPEC_PROTOCOL_VERSIONS);
  assert.equal(stdioMod.LATEST_PROTOCOL_VERSION, cfgEdge.LATEST_PROTOCOL_VERSION);
  assert.equal(stdioMod.LEGACY_PROTOCOL_VERSION, cfgEdge.LEGACY_PROTOCOL_VERSION);
  assert.equal(stdioMod.SUPPORTED_PROTOCOL_VERSIONS, cfgEdge.SUPPORTED_PROTOCOL_VERSIONS);
  assert.equal(workerIndex.createStdioMcpServer, createStdioMcpServer);
  assert.equal(workerIndex.createStdioLineFramer, createStdioLineFramer);
  assert.equal(workerIndex.startStdioMcpServer, startStdioMcpServer);
});

test('createStdioMcpServer handles full MCP lifecycle and dual-spec protocol negotiation', async () => {
  const server = createStdioMcpServer(
    makeSampleServerConfig({ protocolVersions: DUAL_SPEC_PROTOCOL_VERSIONS }),
  );

  // Initialize with latest dual-spec version.
  const initRaw = await server.handleLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: LATEST_PROTOCOL_VERSION },
    }),
  );
  const initRes = JSON.parse(initRaw);
  assert.equal(initRes.jsonrpc, '2.0');
  assert.equal(initRes.id, 1);
  assert.equal(initRes.result.protocolVersion, LATEST_PROTOCOL_VERSION);
  assert.equal(initRes.result.serverInfo.name, 'sample-stdio-server');
  assert.equal(initRes.result.instructions, 'Sample read-only stdio MCP server.');
  assert.ok(initRes.result.capabilities.tools);
  assert.ok(initRes.result.capabilities.resources);
  assert.ok(initRes.result.capabilities.prompts);

  // Unknown protocol version falls back to DEFAULT_PROTOCOL_VERSION.
  const fallbackRaw = await server.handleLine(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01' },
    }),
  );
  assert.equal(JSON.parse(fallbackRaw).result.protocolVersion, DEFAULT_PROTOCOL_VERSION);

  // Notification produces no output.
  assert.equal(
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    null,
  );
  assert.equal(await server.handleLine('   '), null);

  // Ping.
  assert.deepEqual(
    JSON.parse(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }))),
    { jsonrpc: '2.0', id: 3, result: {} },
  );

  // Tools list + valid call + schema error + thrown error + custom rpcCode.
  const toolsList = JSON.parse(
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' })),
  );
  assert.equal(toolsList.result.tools.length, 3);

  const echoRes = JSON.parse(
    await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'echo_text', arguments: { text: 'hello' } },
      }),
    ),
  );
  assert.deepEqual(JSON.parse(echoRes.result.content[0].text), { echoed: 'hello' });

  const invalidRes = JSON.parse(
    await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'echo_text', arguments: {} },
      }),
    ),
  );
  assert.equal(invalidRes.error.code, -32602);

  const failRes = JSON.parse(
    await server.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'fail_tool' } }),
    ),
  );
  assert.equal(failRes.result.isError, true);
  assert.equal(failRes.result.content[0].text, 'boom');

  const rpcErrRes = JSON.parse(
    await server.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'rpc_error_tool' } }),
    ),
  );
  assert.equal(rpcErrRes.error.code, -32001);

  // Resources list/read.
  const resList = JSON.parse(
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'resources/list' })),
  );
  assert.equal(resList.result.resources[0].uri, 'memory://sample/readme');
  const resRead = JSON.parse(
    await server.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'resources/read',
        params: { uri: 'memory://sample/readme' },
      }),
    ),
  );
  assert.equal(resRead.result.contents[0].text, 'hello resource');

  // Prompts list/get.
  const promptList = JSON.parse(
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'prompts/list' })),
  );
  assert.equal(promptList.result.prompts[0].name, 'greet');
  const promptGet = JSON.parse(
    await server.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'prompts/get', params: { name: 'greet' } }),
    ),
  );
  assert.equal(promptGet.result.messages[0].content.text, 'Hi!');

  // Without protocolVersions, server uses SUPPORTED_PROTOCOL_VERSIONS default negotiation.
  const strictServer = createStdioMcpServer(makeSampleServerConfig());
  const strictInit = JSON.parse(
    await strictServer.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 13,
        method: 'initialize',
        params: { protocolVersion: LATEST_PROTOCOL_VERSION },
      }),
    ),
  );
  assert.equal(strictInit.result.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);
});

test('createStdioMcpServer handles falsy IDs, errors, batches, handler mode, and handleMessage mode', async () => {
  assert.throws(() => createStdioMcpServer({}), /exactly one/);
  assert.throws(
    () => createStdioMcpServer({ server: { name: 'a', version: '1' }, handleMessage: () => null }),
    /exactly one/,
  );

  const server = createStdioMcpServer(makeSampleServerConfig());

  // Falsy IDs (0 and "") are valid request IDs, not notifications.
  assert.equal(
    JSON.parse(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping' }))).id,
    0,
  );
  assert.equal(
    JSON.parse(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: '', method: 'ping' }))).id,
    '',
  );

  // Unknown notification produces null.
  assert.equal(
    await server.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/unknown' })),
    null,
  );

  // Parse error, invalid request, method not found.
  assert.equal(JSON.parse(await server.handleLine('{bad json')).error.code, -32700);
  assert.equal(JSON.parse(await server.handleLine('{"foo":1}')).error.code, -32600);
  assert.equal(
    JSON.parse(await server.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'no/such' }))).error.code,
    -32601,
  );

  // Batch array & all-notification batch.
  const batchRaw = await server.handleLine(
    JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ]),
  );
  const batchRes = JSON.parse(batchRaw);
  assert.equal(batchRes.length, 2);
  assert.deepEqual(batchRes.map((r) => r.id), [1, 2]);
  assert.equal(
    await server.handleLine(JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }])),
    null,
  );

  // Pre-built handler mode, including wrapping non-JSON-RPC HTTP error responses.
  const rawHandler = createMcpWorkerHandler(makeSampleServerConfig());
  const handlerServer = createStdioMcpServer({ handler: rawHandler });
  assert.equal(
    JSON.parse(await handlerServer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'ping' }))).id,
    42,
  );

  const nonRpcServer = createStdioMcpServer({
    handler: async () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 }),
  });
  const wrappedErr = JSON.parse(
    await nonRpcServer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })),
  );
  assert.equal(wrappedErr.jsonrpc, '2.0');
  assert.equal(wrappedErr.id, 1);
  assert.equal(wrappedErr.error.code, -32600);
  assert.equal(wrappedErr.error.message, 'rate_limited');
  assert.equal(
    await nonRpcServer.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    null,
  );

  // maxBodyBytes is respected independently of maxLineBytes in server mode.
  const boundedBodyServer = createStdioMcpServer(
    makeSampleServerConfig({ maxLineBytes: 512, maxBodyBytes: 64 }),
  );
  const bigBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'echo_text', arguments: { text: 'a'.repeat(80) } },
  });
  const bodyTooLarge = JSON.parse(await boundedBodyServer.handleLine(bigBody));
  assert.equal(bodyTooLarge.id, 11);
  assert.equal(bodyTooLarge.error.code, -32600);

  // Custom handleMessage mode suppresses replies for valid JSON-RPC notifications even if callback returns a value.
  let seenNotification = false;
  const customServer = createStdioMcpServer({
    handleMessage: async (msg, ctx) => {
      if (msg.method === 'notifications/initialized') {
        seenNotification = true;
        return { jsonrpc: '2.0', result: { shouldBeDropped: true } };
      }
      if (msg.method === 'fail') throw new Error('custom boom');
      return { jsonrpc: '2.0', id: msg.id, result: { tag: ctx.tag } };
    },
    runtimeCtx: { tag: 'ok' },
  });
  assert.equal(
    JSON.parse(await customServer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'x' }))).result.tag,
    'ok',
  );
  assert.equal(
    await customServer.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    null,
  );
  assert.equal(seenNotification, true);
  assert.equal(
    await customServer.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'fail' })),
    null,
  );
  assert.equal(
    JSON.parse(await customServer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'fail' }))).error.code,
    -32603,
  );
  assert.equal(
    JSON.parse(await customServer.handleLine('not json')).error.code,
    -32700,
  );
});

test('encodeStdioMessage escapes Unicode line separators and createStdioLineFramer handles split UTF-8 and recovery', () => {
  const encoded = encodeStdioMessage({ text: 'a\u2028b\u2029c' });
  assert.equal(encoded.endsWith('\n'), true);
  assert.equal(encoded.includes('\u2028'), false);
  assert.equal(encoded.includes('\u2029'), false);
  assert.equal(JSON.parse(encoded).text, 'a\u2028b\u2029c');

  const lines = [];
  const errors = [];
  const framer = createStdioLineFramer({
    maxLineBytes: 40,
    onLine: (line) => lines.push(line),
    onError: (err) => errors.push(err),
  });

  // Split multi-byte UTF-8 emoji and CRLF across arbitrary byte boundaries.
  const enc = new TextEncoder();
  const payload = enc.encode('{"msg":"🏔️ café"}\r\n\n  \r\n');
  for (let i = 0; i < payload.byteLength; i += 2) {
    framer.push(payload.subarray(i, i + 2));
  }
  // Oversized line split across two chunks, followed by a valid trailing line with no newline.
  framer.push(enc.encode('x'.repeat(30)));
  framer.push(enc.encode(`${'y'.repeat(30)}\n{"ok":true}`));
  framer.end();

  assert.deepEqual(lines, ['{"msg":"🏔️ café"}', '{"ok":true}']);
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof RangeError);

  // Verify Buffer mutation after push cannot corrupt buffered partial line bytes.
  const bufLines = [];
  const bufFramer = createStdioLineFramer({
    maxLineBytes: 64,
    onLine: (line) => bufLines.push(line),
  });
  const shared = Buffer.from('{"k":"val"}');
  bufFramer.push(shared.subarray(0, 6));
  shared.fill(0x58); // Overwrite caller buffer with 'X'.
  bufFramer.push(Buffer.from('val"}\n'));
  assert.deepEqual(bufLines, ['{"k":"val"}']);
});

test('startStdioMcpServer preserves FIFO ordering for async tool calls and recovers after oversized lines', async () => {
  const { stdin, stdout, lines } = createMockStreams();
  const errors = [];
  const started = startStdioMcpServer({
    server: { name: 'fifo-test', version: '1.0.0' },
    maxLineBytes: 256,
    tools: [
      {
        name: 'delayed',
        description: 'Resolves after delayMs.',
        inputSchema: {
          type: 'object',
          properties: {
            label: { type: 'string' },
            delayMs: { type: 'integer', minimum: 0 },
          },
          required: ['label', 'delayMs'],
          additionalProperties: false,
        },
        annotations: { title: 'Delayed', readOnlyHint: true },
        handler: async (args) => {
          await new Promise((resolve) => setTimeout(resolve, args.delayMs));
          return { label: args.label };
        },
      },
    ],
    stdin,
    stdout,
    onError: (err) => errors.push(err),
  });

  stdin.emit(
    'data',
    Buffer.from(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'delayed', arguments: { label: 'first-slow', delayMs: 25 } },
      })}\n${'z'.repeat(300)}\n${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'delayed', arguments: { label: 'second-fast', delayMs: 0 } },
      })}`,
    ),
  );
  stdin.emit('end');
  await started.done;

  const out = lines().map((line) => JSON.parse(line));
  assert.equal(out.length, 3);
  assert.equal(out[0].id, 1);
  assert.deepEqual(JSON.parse(out[0].result.content[0].text), { label: 'first-slow' });
  assert.equal(out[1].id, null);
  assert.equal(out[1].error.code, -32600);
  assert.equal(out[2].id, 2);
  assert.deepEqual(JSON.parse(out[2].result.content[0].text), { label: 'second-fast' });
  assert.equal(errors.length, 1);

  assert.equal(DEFAULT_MAX_BODY_BYTES > 0, true);
});
