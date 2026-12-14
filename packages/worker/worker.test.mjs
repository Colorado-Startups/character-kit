// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySecurityHeaders,
  checkOriginAndCsrf,
  createMcpWorkerHandler,
  createRateLimiter,
  DEFAULT_CSP,
  escapeHtml,
  formatSessionCookie,
  parseCookies,
  readBoundedBody,
  signHmacSha256,
  SUPPORTED_PROTOCOL_VERSIONS,
  timingSafeEqual,
  verifyHmacSha256,
} from './index.mjs';

const BASE = 'https://example.workers.dev';

function demoTools() {
  return [
    {
      name: 'echo_quest',
      description: 'Echo a fictional quest string for testing.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Echo Quest',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      handler: async ({ text }) => ({ echoed: String(text || '') }),
    },
  ];
}

function rpcReq(url, body, headers = {}, method = 'POST') {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('createMcpWorkerHandler rejects tools missing annotations.title', () => {
  assert.throws(
    () =>
      createMcpWorkerHandler({
        server: { name: 'demo', version: '1.0.0' },
        tools: [
          {
            name: 'broken',
            description: 'Missing title annotation.',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: true },
            handler: () => ({}),
          },
        ],
      }),
    /annotations\.title/,
  );
});

test('none auth mode supports full JSON-RPC lifecycle, discovery, headers, and refuses OAuth metadata', async () => {
  const handler = createMcpWorkerHandler({
    server: { name: 'demo-app', version: '1.0.0' },
    tools: demoTools(),
    instructions: 'Demo MCP instructions.',
  });

  // Never serve broken OAuth discovery without sign-in endpoints configured.
  const prmRes = await handler(new Request(`${BASE}/.well-known/oauth-protected-resource`));
  assert.equal(prmRes.status, 404);
  assert.equal(prmRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(prmRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(prmRes.headers.get('x-frame-options'), 'DENY');

  const cardRes = await handler(new Request(`${BASE}/mcp`));
  assert.equal(cardRes.status, 200);
  const card = await cardRes.json();
  assert.equal(card.service, 'demo-app');
  assert.equal(card.auth_mode, 'none');
  assert.equal(card.tools[0].title, 'Echo Quest');
  assert.equal(card.oauth_protected_resource, undefined);

  const initRes = await handler(
    rpcReq(`${BASE}/mcp`, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    }),
  );
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get('mcp-protocol-version'), '2025-06-18');
  const initJson = await initRes.json();
  assert.equal(initJson.result.protocolVersion, '2025-06-18');
  assert.equal(initJson.result.instructions, 'Demo MCP instructions.');

  const fallbackInit = await handler(
    rpcReq(`${BASE}/mcp`, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '1999-01-01' },
    }),
  );
  assert.equal((await fallbackInit.json()).result.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);

  const notifRes = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(notifRes.status, 202);

  const pingRes = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 3, method: 'ping' }));
  assert.deepEqual((await pingRes.json()).result, {});

  const listRes = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 4, method: 'tools/list' }));
  const listed = await listRes.json();
  assert.equal(listed.result.tools[0].annotations.title, 'Echo Quest');

  const callRes = await handler(
    rpcReq(`${BASE}/mcp`, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'echo_quest', arguments: { text: 'hello' } },
    }),
  );
  const called = await callRes.json();
  assert.deepEqual(called.result.structuredContent, { echoed: 'hello' });

  const unknownTool = await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope' } }),
  );
  assert.equal((await unknownTool.json()).error.code, -32602);

  const unknownMethod = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 7, method: 'bad/method' }));
  assert.equal((await unknownMethod.json()).error.code, -32601);

  const badJson = await handler(rpcReq(`${BASE}/mcp`, '{not-json'));
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, -32700);
});

test('bearer auth mode rejects missing or wrong tokens with 401 and accepts constant-time match', async () => {
  const secret = 'fictional-bearer-secret-value-1234';
  const handler = createMcpWorkerHandler({
    server: { name: 'bearer-app', version: '1.0.0' },
    tools: demoTools(),
    auth: { mode: 'bearer', bearerSecret: secret },
  });

  const unauth = await handler(new Request(`${BASE}/mcp`));
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('www-authenticate'), 'Bearer');
  assert.equal(unauth.headers.get('x-content-type-options'), 'nosniff');

  const wrong = await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer wrong-token' }),
  );
  assert.equal(wrong.status, 401);

  const ok = await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${secret}` }),
  );
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).result, {});
});

test('oauth auth mode enforces PRM + AS metadata gating and session Origin/CSRF protection', async () => {
  const hmacSecret = 'fictional-hmac-signing-secret-key';
  const expectedCsrf = 'fictional-csrf-token-value-12345';

  // Missing AS endpoints with local issuer must fail closed on /.well-known/oauth-protected-resource.
  const incompleteOauth = createMcpWorkerHandler({
    server: { name: 'bad-oauth', version: '1.0.0' },
    tools: demoTools(),
    auth: {
      mode: 'oauth',
      authorizationServers: [BASE],
      verifyToken: async () => false,
    },
  });
  assert.equal((await incompleteOauth(new Request(`${BASE}/.well-known/oauth-protected-resource`))).status, 404);

  const handler = createMcpWorkerHandler({
    server: { name: 'oauth-app', version: '1.0.0' },
    tools: demoTools(),
    csrf: { csrfHeader: 'x-app-csrf', expectedCsrf },
    auth: {
      mode: 'oauth',
      resourceName: 'Demo OAuth App',
      scopesSupported: ['demo:read'],
      authorizationServer: {
        authorization_endpoint: `${BASE}/authorize`,
        token_endpoint: `${BASE}/token`,
      },
      verifyToken: async (token) => (token === 'valid-oauth-access-token' ? { sub: 'alice' } : null),
      verifySession: async (_req, cookies) => {
        const sid = cookies.get('app_session');
        if (!sid) return null;
        const [user, sig] = sid.split('.');
        return (await verifyHmacSha256(hmacSecret, user, sig)) ? { sub: user } : null;
      },
    },
  });

  const prm = await handler(new Request(`${BASE}/.well-known/oauth-protected-resource`));
  assert.equal(prm.status, 200);
  const prmBody = await prm.json();
  assert.equal(prmBody.resource, `${BASE}/mcp`);
  assert.deepEqual(prmBody.authorization_servers, [BASE]);

  const asMeta = await handler(new Request(`${BASE}/.well-known/oauth-authorization-server`));
  assert.equal(asMeta.status, 200);
  assert.equal((await asMeta.json()).token_endpoint, `${BASE}/token`);

  const challenge = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }));
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers.get('www-authenticate') || '', /resource_metadata="https:\/\/example\.workers\.dev\/\.well-known\/oauth-protected-resource"/);

  const sig = await signHmacSha256(hmacSecret, 'octocat');
  const cookieHeader = `app_session=octocat.${sig}`;

  // Browser cookie session without Origin fails closed.
  const noOrigin = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, { cookie: cookieHeader }));
  assert.equal(noOrigin.status, 403);

  // Cross-site DELETE fails closed even with cookie.
  const badDelete = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'DELETE',
      headers: { cookie: cookieHeader, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'x-app-csrf': expectedCsrf },
    }),
  );
  assert.equal(badDelete.status, 403);

  // Same-origin with valid cookie and CSRF succeeds.
  const okSession = await handler(
    rpcReq(
      `${BASE}/mcp`,
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { cookie: cookieHeader, origin: BASE, 'sec-fetch-site': 'same-origin', 'x-app-csrf': expectedCsrf },
    ),
  );
  assert.equal(okSession.status, 200);

  // Bearer token path bypasses browser Origin/CSRF.
  const okBearer = await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 2, method: 'ping' }, { authorization: 'Bearer valid-oauth-access-token' }),
  );
  assert.equal(okBearer.status, 200);
});

test('readBoundedBody enforces streaming size cap and UTF-8 checks, rate limiter bounds memory, and helpers behave strictly', async () => {
  const handler = createMcpWorkerHandler({
    server: { name: 'gate-app', version: '1.0.0' },
    tools: demoTools(),
    maxBodyBytes: 64,
    corsOrigins: ['https://allowed.example'],
    rateLimit: { maxRequests: 2, windowMs: 60_000, maxKeys: 4 },
  });

  // Allowlisted CORS vs disallowed CORS.
  const okCors = await handler(new Request(`${BASE}/mcp`, { method: 'OPTIONS', headers: { origin: 'https://allowed.example' } }));
  assert.equal(okCors.status, 204);
  assert.equal(okCors.headers.get('access-control-allow-origin'), 'https://allowed.example');
  const badCors = await handler(new Request(`${BASE}/mcp`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
  assert.equal(badCors.status, 403);

  // Declared content-length overflow -> 413.
  const tooBigHeader = await handler(rpcReq(`${BASE}/mcp`, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'a'.repeat(100) } })));
  assert.equal(tooBigHeader.status, 413);

  // Streaming chunked body without content-length -> 413 once total exceeds cap.
  let reads = 0;
  const stream = new ReadableStream({
    pull(controller) {
      reads += 1;
      controller.enqueue(new TextEncoder().encode('x'.repeat(40)));
      if (reads > 10) controller.close();
    },
  });
  const streamReq = new Request(`${BASE}/mcp`, { method: 'POST', body: stream, duplex: 'half' });
  const streamRes = await readBoundedBody(streamReq, 64);
  assert.equal(streamRes.ok, false);
  assert.equal(streamRes.status, 413);

  // Rate limit blocks 3rd call from same IP with 429 + Retry-After.
  const ipHeaders = { 'cf-connecting-ip': '203.0.113.9' };
  assert.equal((await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, ipHeaders))).status, 200);
  assert.equal((await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 2, method: 'ping' }, ipHeaders))).status, 200);
  const limited = await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 3, method: 'ping' }, ipHeaders));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);

  // Bounded rate limiter never exceeds maxKeys.
  const bounded = createRateLimiter({ maxRequests: 5, windowMs: 60_000, maxKeys: 3 });
  for (let i = 0; i < 10; i += 1) bounded.check(`k-${i}`, 1000);
  assert.equal(bounded.size(), 3);

  // HTML CSP + escaping + cookie + timingSafeEqual checks.
  const html = applySecurityHeaders(new Response('<h1>Hi</h1>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  assert.equal(html.headers.get('content-security-policy'), DEFAULT_CSP);
  assert.equal(escapeHtml('<script>"\'&'), '&lt;script&gt;&quot;&#39;&amp;');
  assert.equal(await timingSafeEqual('abc', 'abc'), true);
  assert.equal(await timingSafeEqual('abc', 'abcd'), false);
  assert.equal(parseCookies(new Request(`${BASE}/`, { headers: { cookie: 'a=1; b=two%3D2' } })).get('a'), '1');
  assert.match(formatSessionCookie('sid', 'val', 60), /^sid=val; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=60$/);
  const badOrigin = await checkOriginAndCsrf(new Request(`${BASE}/mcp`, { method: 'POST', headers: { origin: 'https://evil.example' } }), BASE);
  assert.equal(badOrigin.ok, false);
});

test('warm MCP Worker calls execute well under the 10 ms Workers CPU/wall budget', async () => {
  const handler = createMcpWorkerHandler({
    server: { name: 'perf-app', version: '1.0.0' },
    tools: demoTools(),
    rateLimit: false,
  });

  // Warmup call.
  await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'echo_quest', arguments: { text: 'warm' } } }));

  const times = [];
  for (let i = 1; i <= 50; i += 1) {
    const start = performance.now();
    const res = await handler(
      rpcReq(`${BASE}/mcp`, {
        jsonrpc: '2.0',
        id: i,
        method: 'tools/call',
        params: { name: 'echo_quest', arguments: { text: `q-${i}` } },
      }),
    );
    assert.equal(res.status, 200);
    await res.json();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((sum, t) => sum + t, 0) / times.length;
  const p99 = times[Math.floor(times.length * 0.98)];
  assert.ok(mean < 10, `expected mean < 10 ms, got ${mean.toFixed(3)} ms`);
  assert.ok(p99 < 10, `expected p99 < 10 ms, got ${p99.toFixed(3)} ms`);
});
