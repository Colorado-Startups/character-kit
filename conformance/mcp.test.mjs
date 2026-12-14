// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMcpWorkerHandler, createServerCardHandler } from '../packages/worker/index.mjs';
import { runMcpConformance } from './mcp.mjs';

const BASE = 'https://conformance.example.com';

function sampleTools() {
  return [
    {
      name: 'status_check',
      description: 'Return fictional quest status.',
      inputSchema: {
        type: 'object',
        properties: { target: { type: 'string' } },
        additionalProperties: false,
      },
      annotations: { title: 'Status Check', readOnlyHint: true },
      handler: async ({ target = 'demo' }) => ({ target, ok: true }),
    },
  ];
}

test('runMcpConformance passes end-to-end across none, bearer, and oauth MCP handlers with SEP-2127 cards', async () => {
  const cardHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/conformance-demo',
      title: 'Conformance Demo',
      description: 'Conformance demo character server.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
    },
  });

  const noneHandler = createMcpWorkerHandler({
    server: { name: 'conformance-demo', version: '1.0.0' },
    tools: sampleTools(),
    rateLimit: false,
  });
  const noneReport = await runMcpConformance(noneHandler, {
    baseUrl: BASE,
    authMode: 'none',
    expectedTools: ['status_check'],
    sampleToolCall: { name: 'status_check', arguments: { target: 'quest-1' } },
    serverCardHandler: cardHandler,
  });
  assert.equal(noneReport.passed, true);
  assert.ok(noneReport.timing.meanCpuMs < 5);
  assert.ok(noneReport.checks.includes('sep2127:server-card'));

  const bearerSecret = 'fictional-bearer-conformance-secret';
  const bearerHandler = createMcpWorkerHandler({
    server: { name: 'conformance-bearer', version: '1.0.0' },
    tools: sampleTools(),
    rateLimit: false,
    auth: { mode: 'bearer', bearerSecret },
  });
  const bearerReport = await runMcpConformance(bearerHandler, {
    baseUrl: BASE,
    authMode: 'bearer',
    bearerToken: bearerSecret,
    expectedTools: ['status_check'],
    sampleToolCall: { name: 'status_check', arguments: {} },
  });
  assert.equal(bearerReport.passed, true);

  const oauthSecret = 'fictional-oauth-conformance-secret';
  const oauthHandler = createMcpWorkerHandler({
    server: { name: 'conformance-oauth', version: '1.0.0' },
    tools: sampleTools(),
    rateLimit: false,
    auth: {
      mode: 'oauth',
      verifyToken: async (token) => (token === oauthSecret ? { sub: 'fictional-user' } : null),
      authorizationServer: {
        issuer: BASE,
        authorization_endpoint: `${BASE}/oauth/authorize`,
        token_endpoint: `${BASE}/oauth/token`,
      },
    },
  });
  const oauthReport = await runMcpConformance(oauthHandler, {
    baseUrl: BASE,
    authMode: 'oauth',
    bearerToken: oauthSecret,
    expectedTools: ['status_check'],
    sampleToolCall: { name: 'status_check', arguments: {} },
  });
  assert.equal(oauthReport.passed, true);

  // External-only OAuth issuer passes without requiring local /.well-known/oauth-authorization-server.
  const externalOauth = createMcpWorkerHandler({
    server: { name: 'conformance-external-oauth', version: '1.0.0' },
    tools: sampleTools(),
    rateLimit: false,
    auth: {
      mode: 'oauth',
      verifyToken: async (token) => (token === oauthSecret ? { sub: 'fictional-user' } : null),
      authorizationServers: ['https://oauth.cloudflare.com'],
    },
  });
  const externalReport = await runMcpConformance(externalOauth, {
    baseUrl: BASE,
    authMode: 'oauth',
    bearerToken: oauthSecret,
    expectedTools: ['status_check'],
    sampleToolCall: { name: 'status_check', arguments: {} },
  });
  assert.equal(externalReport.passed, true);
  assert.ok(externalReport.checks.includes('oauth:prm-external-as'));

  // Failing sample tool (isError: true) must fail conformance.
  const failingToolHandler = createMcpWorkerHandler({
    server: { name: 'conformance-fail-tool', version: '1.0.0' },
    tools: [
      {
        name: 'always_fails',
        description: 'Throws a sample error.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'Always Fails', readOnlyHint: true },
        handler: async () => {
          throw new Error('boom');
        },
      },
    ],
    rateLimit: false,
  });
  await assert.rejects(
    () => runMcpConformance(failingToolHandler, {
      baseUrl: BASE,
      sampleToolCall: { name: 'always_fails', arguments: {} },
    }),
    /sample tools\/call must succeed/,
  );

  // Strict MCP server requiring Accept header and initialize capabilities + clientInfo passes.
  const strictSdkShim = async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/.well-known/oauth-protected-resource') {
      return new Response(null, { status: 404 });
    }
    if (request.method === 'GET') {
      return new Response(null, { status: 405 });
    }
    const accept = request.headers.get('accept') || '';
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      return new Response(JSON.stringify({ error: 'Not Acceptable' }), { status: 406 });
    }
    const bodyText = await request.text();
    if (bodyText.length > 1024 * 1024) {
      return new Response(null, { status: 413 });
    }
    let rpc;
    try {
      rpc = JSON.parse(bodyText);
    } catch {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }), {
        status: 400,
        headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
      });
    }
    if (rpc.jsonrpc !== '2.0') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? null, error: { code: -32600, message: 'Invalid Request' } }), {
        status: 400,
        headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
      });
    }
    let result;
    if (rpc.method === 'initialize') {
      if (!rpc.params?.capabilities || !rpc.params?.clientInfo?.name || !rpc.params?.clientInfo?.version) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32602, message: 'Invalid params' } }), {
          status: 400,
          headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
        });
      }
      result = { protocolVersion: rpc.params.protocolVersion, capabilities: {}, serverInfo: { name: 'strict', version: '1.0.0' } };
    } else if (rpc.method === 'tools/list') {
      result = { tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' }, annotations: { title: 'Ping' } }] };
    } else if (rpc.method === 'tools/call') {
      if (rpc.params?.name !== 'ping') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32602, message: 'Unknown tool' } }), {
          status: 400,
          headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
        });
      }
      result = { content: [{ type: 'text', text: 'pong' }] };
    } else {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } }), {
        status: 400,
        headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
      });
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' },
    });
  };
  const strictReport = await runMcpConformance(strictSdkShim, {
    baseUrl: BASE,
    sampleToolCall: { name: 'ping', arguments: {} },
  });
  assert.equal(strictReport.passed, true);

  // Trailing-slash mcpPath (/mcp/) preserves exact path matching and SEP-2127 lookup.
  const trailingSlashHandler = createMcpWorkerHandler({
    server: { name: 'trailing-slash', version: '1.0.0' },
    mcpPath: '/mcp/',
    tools: sampleTools(),
    rateLimit: false,
  });
  const trailingReport = await runMcpConformance(trailingSlashHandler, {
    baseUrl: BASE,
    mcpPath: '/mcp/',
    expectedTools: ['status_check'],
    sampleToolCall: { name: 'status_check', arguments: {} },
    serverCardHandler: cardHandler,
  });
  assert.equal(trailingReport.passed, true);

  // RFC 8414 forbids query/fragment characters in OAuth authorization_servers entries.
  const badIssuerOauth = async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/.well-known/oauth-protected-resource') {
      return Response.json({
        resource: `${BASE}/mcp`,
        authorization_servers: ['https://oauth.example.com/tenant?bad=1'],
      });
    }
    return new Response(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: { 'www-authenticate': 'Bearer' },
    });
  };
  await assert.rejects(
    () => runMcpConformance(badIssuerOauth, { baseUrl: BASE, authMode: 'oauth' }),
    /RFC 8414 prohibits query\/fragment/,
  );
});
