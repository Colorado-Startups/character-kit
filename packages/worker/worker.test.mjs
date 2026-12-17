// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_CARD_MEDIA_TYPE,
  applySecurityHeaders,
  buildAgentCard,
  buildCharacterCardHtml,
  buildMcpAppToolResult,
  buildServerCard,
  checkOriginAndCsrf,
  createAgentCardHandler,
  createMcpWorkerHandler,
  createRateLimiter,
  createServerCardHandler,
  DEFAULT_CSP,
  DEFAULT_PROTOCOL_VERSION,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  escapeHtml,
  etagMatches,
  formatSessionCookie,
  LATEST_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
  makeServerCardEtag,
  MCP_APP_MIME_TYPE,
  parseCookies,
  readBoundedBody,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_SCHEMA,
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

  // Invalid maxBodyBytes rejected at construction.
  assert.throws(() => createMcpWorkerHandler({ server: { name: 'x', version: '1.0' }, tools: [], maxBodyBytes: 0 }), RangeError);
  assert.throws(() => createMcpWorkerHandler({ server: { name: 'x', version: '1.0' }, tools: [], auth: { mode: 'bearer', bearerSecret: 'short' } }), TypeError);

  // Allowlisted CORS vs disallowed CORS, plus '*' and 'null' blocked even with permissive predicate.
  const okCors = await handler(new Request(`${BASE}/mcp`, { method: 'OPTIONS', headers: { origin: 'https://allowed.example' } }));
  assert.equal(okCors.status, 204);
  assert.equal(okCors.headers.get('access-control-allow-origin'), 'https://allowed.example');
  const badCors = await handler(new Request(`${BASE}/mcp`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
  assert.equal(badCors.status, 403);
  const wildcardHandler = createMcpWorkerHandler({ server: { name: 'w', version: '1.0.0' }, tools: [], corsOrigins: () => true });
  assert.equal((await wildcardHandler(new Request(`${BASE}/mcp`, { method: 'OPTIONS', headers: { origin: 'null' } }))).status, 403);

  // Declared content-length overflow -> 413 and invalid content-length -> 400 with no-store.
  const tooBigHeader = await handler(
    rpcReq(`${BASE}/mcp`, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'a'.repeat(100) } }), { 'cf-connecting-ip': '203.0.113.10' }),
  );
  assert.equal(tooBigHeader.status, 413);
  assert.equal(tooBigHeader.headers.get('cache-control'), 'no-store');
  const badLen = await handler(
    new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'content-length': 'abc', 'cf-connecting-ip': '203.0.113.11' }, body: '{}' }),
  );
  assert.equal(badLen.status, 400);

  // Invalid UTF-8 bytes -> 400 invalid_utf8.
  const badUtf8 = await handler(
    new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.12' }, body: new Uint8Array([0xff, 0xfe]) }),
  );
  assert.equal(badUtf8.status, 400);
  assert.equal((await badUtf8.json()).error, 'invalid_utf8');

  // Streaming chunked body without content-length cancels early once total exceeds cap.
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
  assert.ok(reads <= 3, `expected early stream cancellation within 3 reads, got ${reads}`);

  // Unverified x-forwarded-for is ignored by default (shares 'direct' bucket unless trustForwardedHeaders: true).
  const spoofa = { 'x-forwarded-for': '198.51.100.1' };
  const spoofb = { 'x-forwarded-for': '198.51.100.2' };
  assert.equal((await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, spoofa))).status, 200);
  assert.equal((await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 2, method: 'ping' }, spoofb))).status, 200);
  assert.equal((await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 3, method: 'ping' }, spoofb))).status, 429);

  // Edge-set cf-connecting-ip isolates quotas and returns Retry-After.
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

  // HTML CSP + escaping + cookie hardening + timingSafeEqual checks.
  const html = applySecurityHeaders(new Response('<h1>Hi</h1>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
  assert.equal(html.headers.get('content-security-policy'), DEFAULT_CSP);
  assert.equal(escapeHtml('<script>"\'&'), '&lt;script&gt;&quot;&#39;&amp;');
  assert.equal(await timingSafeEqual('abc', 'abc'), true);
  assert.equal(await timingSafeEqual('abc', 'abcd'), false);
  assert.equal(parseCookies(new Request(`${BASE}/`, { headers: { cookie: 'a=1; b=two%3D2' } })).get('a'), '1');
  assert.match(formatSessionCookie('sid', 'val', 60), /^sid=val; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=60$/);
  assert.throws(() => formatSessionCookie('sid', 'a;b', 60), TypeError);
  assert.throws(() => formatSessionCookie('sid', 'val', Number.NaN), TypeError);
  const badOrigin = await checkOriginAndCsrf(new Request(`${BASE}/mcp`, { method: 'POST', headers: { origin: 'https://evil.example' } }), BASE);
  assert.equal(badOrigin.ok, false);
});

test('schema validation, resources/read, prompts/get, 2025-03-26 batches, SSE 405, issuer PRM, and error-boundary headers', async () => {
  let handlerCalls = 0;
  const hmacSecret = 'fictional-hmac-signing-secret-key';
  const expectedCsrf = 'fictional-csrf-token-value-12345';

  // Trailing slash / uppercase host bypass attempt without AS endpoints must fail closed.
  const slashBypass = createMcpWorkerHandler({
    server: { name: 'slash-oauth', version: '1.0.0' },
    tools: [],
    auth: {
      mode: 'oauth',
      authorizationServers: ['https://EXAMPLE.WORKERS.DEV/'],
      verifyToken: async () => false,
    },
  });
  assert.equal((await slashBypass(new Request(`${BASE}/.well-known/oauth-protected-resource`))).status, 404);

  const handler = createMcpWorkerHandler({
    server: { name: 'full-app', version: '1.0.0' },
    tools: [
      {
        name: 'typed_tool',
        description: 'Requires string text.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', minLength: 1 } },
          required: ['text'],
          additionalProperties: false,
        },
        annotations: { title: 'Typed Tool' },
        handler: async ({ text }) => {
          handlerCalls += 1;
          return { text };
        },
      },
    ],
    resources: [{ uri: 'notes://welcome', name: 'welcome', mimeType: 'text/plain', text: 'Welcome to the kit' }],
    prompts: [{ name: 'kickoff', description: 'Start a session', messages: [{ role: 'user', content: { type: 'text', text: 'Go' } }] }],
    csrf: { csrfHeader: 'x-app-csrf', expectedCsrf },
    auth: {
      mode: 'oauth',
      authorizationServer: {
        issuer: 'https://login.example',
        authorization_endpoint: 'https://login.example/authorize',
        token_endpoint: 'https://login.example/token',
      },
      verifyToken: async (t) => (t === 'ok-tok' ? { sub: 'alice' } : null),
      verifySession: async (_req, cookies) => {
        const sid = cookies.get('app_session');
        if (!sid) return null;
        const [u, sig] = sid.split('.');
        return (await verifyHmacSha256(hmacSecret, u, sig)) ? { sub: u } : null;
      },
    },
  });

  // External issuer propagates into PRM authorization_servers.
  const prm = await (await handler(new Request(`${BASE}/.well-known/oauth-protected-resource`))).json();
  assert.deepEqual(prm.authorization_servers, ['https://login.example']);

  // GET /mcp requesting SSE when streaming unsupported returns 405.
  const sseGet = await handler(
    new Request(`${BASE}/mcp`, {
      headers: { accept: 'text/event-stream', authorization: 'Bearer ok-tok' },
    }),
  );
  assert.equal(sseGet.status, 405);

  // Valid schema vs invalid argument type/missing required/extra field never calls handler.
  const badType = await (await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'typed_tool', arguments: { text: 17 } } }, { authorization: 'Bearer ok-tok' }),
  )).json();
  assert.equal(badType.error.code, -32602);
  const missingReq = await (await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'typed_tool', arguments: {} } }, { authorization: 'Bearer ok-tok' }),
  )).json();
  assert.equal(missingReq.error.code, -32602);
  assert.equal(handlerCalls, 0);

  // Initialize advertises resources + prompts and resources/read + prompts/get resolve.
  const initJson = await (await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { authorization: 'Bearer ok-tok' }),
  )).json();
  assert.equal(initJson.result.protocolVersion, '2025-03-26');
  assert.ok(initJson.result.capabilities.resources);
  assert.ok(initJson.result.capabilities.prompts);

  const readRes = await (await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'notes://welcome' } }, { authorization: 'Bearer ok-tok' }),
  )).json();
  assert.equal(readRes.result.contents[0].text, 'Welcome to the kit');

  const promptRes = await (await handler(
    rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 5, method: 'prompts/get', params: { name: 'kickoff' } }, { authorization: 'Bearer ok-tok' }),
  )).json();
  assert.equal(promptRes.result.messages[0].content.text, 'Go');

  // 2025-03-26 JSON-RPC batch executes non-notification entries and skips notifications; empty batch fails with 400.
  const emptyBatch = await handler(rpcReq(`${BASE}/mcp`, [], { authorization: 'Bearer ok-tok' }));
  assert.equal(emptyBatch.status, 400);
  const batchRes = await handler(
    rpcReq(
      `${BASE}/mcp`,
      [
        { jsonrpc: '2.0', id: 10, method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: 'notes://missing' } },
      ],
      { authorization: 'Bearer ok-tok' },
    ),
  );
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.length, 2);
  assert.equal(batchJson[0].id, 10);
  assert.equal(batchJson[1].error.code, -32602);

  // POST CSRF mismatch fails with 403; authorized DELETE /mcp returns 204.
  const sig = await signHmacSha256(hmacSecret, 'alice');
  const badCsrf = await handler(
    rpcReq(
      `${BASE}/mcp`,
      { jsonrpc: '2.0', id: 12, method: 'ping' },
      { cookie: `app_session=alice.${sig}`, origin: BASE, 'sec-fetch-site': 'same-origin', 'x-app-csrf': 'wrong' },
    ),
  );
  assert.equal(badCsrf.status, 403);
  const okDelete = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'DELETE',
      headers: { cookie: `app_session=alice.${sig}`, origin: BASE, 'sec-fetch-site': 'same-origin', 'x-app-csrf': expectedCsrf },
    }),
  );
  assert.equal(okDelete.status, 204);

  // Uncaught throw inside verifier preserves security headers on 500 response.
  const brokenAuth = createMcpWorkerHandler({
    server: { name: 'err-app', version: '1.0.0' },
    tools: [],
    auth: {
      mode: 'bearer',
      verifyBearer: () => {
        throw new Error('boom');
      },
    },
  });
  const errRes = await brokenAuth(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer x' }));
  assert.equal(errRes.status, 500);
  assert.equal(errRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(errRes.headers.get('cache-control'), 'no-store');

  // Accept: application/json, text/event-stream still triggers 405 for GET SSE requests.
  const mixedAccept = await handler(
    new Request(`${BASE}/mcp`, {
      headers: { accept: 'application/json, text/event-stream', authorization: 'Bearer ok-tok' },
    }),
  );
  assert.equal(mixedAccept.status, 405);

  // Path-based OAuth issuer serves RFC 8414 metadata under /.well-known/oauth-authorization-server<path>,
  // while Unicode code-point minLength/maxLength and object/array enum matching plus per-item batch error isolation hold.
  const tenantHandler = createMcpWorkerHandler({
    server: { name: 'tenant-app', version: '1.0.0' },
    tools: [
      {
        name: 'emoji_enum',
        description: 'Checks Unicode length and structured enum.',
        inputSchema: {
          type: 'object',
          properties: {
            glyph: { type: 'string', minLength: 1, maxLength: 1 },
            opts: { enum: [{ mode: 'brief', tags: ['a', 'b'] }] },
          },
          required: ['glyph', 'opts'],
          additionalProperties: false,
        },
        annotations: { title: 'Emoji Enum' },
        handler: async ({ glyph }) => ({ glyph }),
      },
    ],
    resources: [{ uri: 'notes://boom', name: 'boom' }],
    readResource: async (uri) => {
      if (uri === 'notes://boom') throw new Error('resolver failed');
      return null;
    },
    prompts: [{ name: 'fail-prompt' }],
    getPrompt: async () => {
      throw new Error('prompt resolver failed');
    },
    auth: {
      mode: 'oauth',
      authorizationServer: {
        issuer: `${BASE}/tenant`,
        authorization_endpoint: `${BASE}/tenant/authorize`,
        token_endpoint: `${BASE}/tenant/token`,
      },
      verifyToken: async (t) => (t === 'ok-tok' ? { sub: 'alice' } : null),
    },
  });

  const tenantAsMeta = await tenantHandler(new Request(`${BASE}/.well-known/oauth-authorization-server/tenant`));
  assert.equal(tenantAsMeta.status, 200);
  assert.equal((await tenantAsMeta.json()).issuer, `${BASE}/tenant`);

  // Single supplementary emoji passes maxLength: 1; structured enum with swapped key order passes.
  const okEmoji = await (await tenantHandler(
    rpcReq(
      `${BASE}/mcp`,
      {
        jsonrpc: '2.0',
        id: 20,
        method: 'tools/call',
        params: { name: 'emoji_enum', arguments: { glyph: '🚀', opts: { tags: ['a', 'b'], mode: 'brief' } } },
      },
      { authorization: 'Bearer ok-tok' },
    ),
  )).json();
  assert.deepEqual(okEmoji.result.structuredContent, { glyph: '🚀' });

  // Throwing readResource / getPrompt inside a batch isolates failures without losing earlier/later items.
  const batchErrRes = await tenantHandler(
    rpcReq(
      `${BASE}/mcp`,
      [
        { jsonrpc: '2.0', id: 21, method: 'ping' },
        { jsonrpc: '2.0', id: 22, method: 'resources/read', params: { uri: 'notes://boom' } },
        { jsonrpc: '2.0', id: 23, method: 'prompts/get', params: { name: 'fail-prompt' } },
        { jsonrpc: '2.0', id: 24, method: 'ping' },
      ],
      { authorization: 'Bearer ok-tok' },
    ),
  );
  assert.equal(batchErrRes.status, 200);
  const batchErrJson = await batchErrRes.json();
  assert.equal(batchErrJson.length, 4);
  assert.deepEqual(batchErrJson[0].result, {});
  assert.equal(batchErrJson[1].error.code, -32603);
  assert.equal(batchErrJson[2].error.code, -32603);
  assert.deepEqual(batchErrJson[3].result, {});
});

test('warm MCP Worker calls execute well under the 10 ms Workers CPU/wall budget', async () => {
  const handler = createMcpWorkerHandler({
    server: { name: 'perf-app', version: '1.0.0' },
    tools: demoTools(),
    rateLimit: false,
  });

  // Warmup call.
  await handler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'echo_quest', arguments: { text: 'warm' } } }));

  const cpuTimes = [];
  const wallTimes = [];
  for (let i = 1; i <= 50; i += 1) {
    const startWall = performance.now();
    const startCpu = process.cpuUsage();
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
    const deltaCpu = process.cpuUsage(startCpu);
    cpuTimes.push((deltaCpu.user + deltaCpu.system) / 1000);
    wallTimes.push(performance.now() - startWall);
  }
  cpuTimes.sort((a, b) => a - b);
  wallTimes.sort((a, b) => a - b);
  const meanCpu = cpuTimes.reduce((sum, t) => sum + t, 0) / cpuTimes.length;
  const p95Cpu = cpuTimes[Math.floor(cpuTimes.length * 0.94)];
  const meanWall = wallTimes.reduce((sum, t) => sum + t, 0) / wallTimes.length;
  assert.ok(meanCpu < 5, `expected mean CPU < 5 ms, got ${meanCpu.toFixed(3)} ms`);
  assert.ok(p95Cpu < 10, `expected p95 CPU < 10 ms, got ${p95Cpu.toFixed(3)} ms`);
  assert.ok(meanWall < 10, `expected mean wall < 10 ms, got ${meanWall.toFixed(3)} ms`);
});

test('buildServerCard and createServerCardHandler serve SEP-2127 cards with ETags, CORS, 304, 405, and 429', async () => {
  assert.throws(() => buildServerCard({
    name: 'bad-format',
    title: 'Demo',
    description: 'Demo server',
    version: '1.0.0',
    remoteUrl: 'https://demo.example.com/mcp',
  }), TypeError);
  assert.throws(() => buildServerCard({
    name: 'io.github.Colorado-Startups/demo',
    title: 'Demo',
    description: 'Demo server',
    version: '1.0.0',
    remoteUrl: 'http://insecure.example.com/mcp',
  }), TypeError);
  assert.throws(() => buildServerCard({
    name: 'io.github.Colorado-Startups/demo',
    title: 'Demo',
    description: 'Demo server',
    version: '1.0.0',
    remoteUrl: 'https://chat.deepseek.com/mcp',
  }), TypeError);

  let eventusCalls = 0;
  const cardHandler = createServerCardHandler(
    {
      default: {
        name: 'io.github.Colorado-Startups/demo',
        title: 'Demo Character',
        description: 'Demo MCP character server.',
        version: '1.0.0',
        remoteUrl: `${BASE}/mcp`,
      },
      eventus: {
        name: 'io.github.Colorado-Startups/eventus',
        title: 'Eventus',
        description: 'Eventus MCP keeper.',
        version: '1.0.0',
        remoteUrl: `${BASE}/mcp/eventus`,
      },
    },
    {
      checkRateLimit: async (_req, info) => {
        if (info.target === 'eventus') {
          eventusCalls += 1;
          return eventusCalls > 1;
        }
        return false;
      },
    },
  );

  const preflight = await cardHandler(new Request(`${BASE}/mcp/server-card`, { method: 'OPTIONS' }));
  assert.equal(preflight?.status, 204);
  assert.equal(preflight?.headers.get('access-control-allow-origin'), '*');
  assert.equal(preflight?.headers.get('x-content-type-options'), 'nosniff');

  const getRes = await cardHandler(new Request(`${BASE}/mcp/server-card`));
  assert.equal(getRes?.status, 200);
  assert.equal(getRes?.headers.get('content-type'), SERVER_CARD_MEDIA_TYPE);
  const etag = getRes?.headers.get('etag');
  assert.ok(etag && etag.startsWith('"sc-'));
  const cardJson = await getRes?.json();
  assert.equal(cardJson.$schema, SERVER_CARD_SCHEMA);
  assert.equal(cardJson.remotes[0].url, `${BASE}/mcp`);
  assert.equal(makeServerCardEtag(`${JSON.stringify(cardJson, null, 2)}\n`), etag);
  assert.equal(etagMatches(`W/${etag}`, etag), true);
  assert.equal(etagMatches('*', etag), true);

  const notMod = await cardHandler(new Request(`${BASE}/mcp/server-card`, { headers: { 'if-none-match': etag } }));
  assert.equal(notMod?.status, 304);
  assert.equal(notMod?.headers.get('etag'), etag);

  const headRes = await cardHandler(new Request(`${BASE}/mcp/eventus/server-card`, { method: 'HEAD' }));
  assert.equal(headRes?.status, 200);
  assert.equal(await headRes?.text(), '');

  const rateLimited = await cardHandler(new Request(`${BASE}/mcp/eventus/server-card`));
  assert.equal(rateLimited?.status, 429);
  assert.equal(rateLimited?.headers.get('retry-after'), '60');

  const methodDenied = await cardHandler(new Request(`${BASE}/mcp/server-card`, { method: 'POST' }));
  assert.equal(methodDenied?.status, 405);
  assert.equal(methodDenied?.headers.get('allow'), 'GET, HEAD, OPTIONS');

  const missingCard = await cardHandler(new Request(`${BASE}/mcp/unknown/server-card`));
  assert.equal(missingCard?.status, 404);

  const nestedInvalid = await cardHandler(new Request(`${BASE}/mcp/a/b/server-card`));
  assert.equal(nestedInvalid?.status, 404);
  assert.equal(nestedInvalid?.headers.get('access-control-allow-origin'), '*');

  const trailingExtra = await cardHandler(new Request(`${BASE}/mcp/eventus/server-card/extra`));
  assert.equal(trailingExtra?.status, 404);
  assert.equal(trailingExtra?.headers.get('access-control-allow-origin'), '*');

  const rootTrailingExtra = await cardHandler(new Request(`${BASE}/mcp/server-card/extra`));
  assert.equal(rootTrailingExtra?.status, 404);
  assert.equal(rootTrailingExtra?.headers.get('access-control-allow-origin'), '*');

  const unrelatedRoute = await cardHandler(new Request(`${BASE}/mcp/other`));
  assert.equal(unrelatedRoute, null);
  assert.equal(etagMatches(etag, ''), false);
  assert.throws(() => makeServerCardEtag(undefined), TypeError);
  assert.throws(() => buildServerCard({
    name: 'io.github.Colorado-Startups/demo',
    title: 'Bad\x00Title',
    description: 'Demo',
    version: '1.0.0',
    remoteUrl: `${BASE}/mcp`,
  }), TypeError);
  assert.throws(() => buildServerCard({
    name: 'io.github.Colorado-Startups/demo',
    title: 'Demo',
    description: 'Demo',
    version: '1.0.0',
    remoteUrl: 'https://user:pass@demo.example.com/mcp',
  }), TypeError);

  // Multi-remote server card preserves and validates every remote entry.
  const multiHandler = createServerCardHandler({
    multi: buildServerCard({
      name: 'io.github.Colorado-Startups/multi',
      title: 'Multi Remote',
      description: 'Multiple HTTPS endpoints.',
      version: '1.0.0',
      remotes: [
        { type: 'streamable-http', url: `${BASE}/mcp/primary` },
        { type: 'streamable-http', url: 'https://mirror.example.com/mcp' },
      ],
    }),
  });
  const multiRes = await multiHandler(new Request(`${BASE}/mcp/multi/server-card`));
  assert.equal(multiRes?.status, 200);
  const multiJson = await multiRes?.json();
  assert.equal(multiJson.remotes.length, 2);
  assert.equal(multiJson.remotes[1].url, 'https://mirror.example.com/mcp');
  assert.throws(() => createServerCardHandler({
    bad: {
      name: 'io.github.Colorado-Startups/bad',
      title: 'Bad',
      description: 'Bad second remote',
      version: '1.0.0',
      remotes: [
        { type: 'streamable-http', url: `${BASE}/mcp` },
        { type: 'streamable-http', url: 'https://chat.deepseek.com/mcp' },
      ],
    },
  }), TypeError);
});

test('dual-spec protocol version constants preserve backwards-compatible ordering', () => {
  assert.equal(LATEST_PROTOCOL_VERSION, '2026-07-28');
  assert.equal(DEFAULT_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS[0]);
  assert.equal(LEGACY_PROTOCOL_VERSION, '2025-06-18');
  assert.equal(DUAL_SPEC_PROTOCOL_VERSIONS[0], '2026-07-28');
  assert.deepEqual(DUAL_SPEC_PROTOCOL_VERSIONS.slice(1), SUPPORTED_PROTOCOL_VERSIONS);
});

test('A2A agent card handler serves /.well-known/agent.json with ETag, CORS, and PRC checks', async () => {
  const handler = createAgentCardHandler({
    slug: 'legallas',
    name: 'Legallas',
    role: 'Legal Teammate',
    description: 'Reviews contracts and compliance checklists with human approval gates.',
    mcpUrl: `${BASE}/mcp`,
    avatarUrl: 'https://coloradostartups.org/art/avatars/legallas.png',
    mcpApps: true,
    skills: [
      { id: 'review_nda', name: 'Review NDA', description: 'Flag non-standard clauses.', tags: ['legal'] },
    ],
    handoffTargets: ['assistwen', 'linken'],
  });

  const res = await handler(new Request(`${BASE}/.well-known/agent.json`));
  assert.equal(res?.status, 200);
  assert.equal(res?.headers.get('content-type'), AGENT_CARD_MEDIA_TYPE);
  assert.equal(res?.headers.get('access-control-allow-origin'), '*');
  const etag = res?.headers.get('etag');
  assert.ok(etag);
  const body = await res?.json();
  assert.equal(body.schemaVersion, 'a2a/1.0');
  assert.equal(body.slug, 'legallas');
  assert.equal(body.capabilities.humanApprovalGate, true);
  assert.equal(body.capabilities.mcpApps, true);
  assert.deepEqual(body.handoffTargets, ['assistwen', 'linken']);

  const cached = await handler(new Request(`${BASE}/.well-known/agent.json`, {
    headers: { 'if-none-match': etag },
  }));
  assert.equal(cached?.status, 304);

  const unrelated = await handler(new Request(`${BASE}/other`));
  assert.equal(unrelated, null);

  assert.throws(() => buildAgentCard({
    slug: 'bad',
    name: 'Bad',
    role: 'Role',
    description: 'Desc',
    mcpUrl: 'https://cherry-ai.com/mcp',
  }), TypeError);
});

test('MCP Apps card builder escapes HTML safely and embeds interactive resource block', () => {
  const result = buildMcpAppToolResult(
    { ok: true, count: 2 },
    {
      slug: 'linken',
      name: 'Linken <script>alert(1)</script>',
      role: 'Social Teammate',
      status: 'needs_approval',
      summary: 'Draft ready for review',
      xp: 450,
      pendingAction: 'Publish post',
      handoffTo: 'webseidon',
    },
  );
  assert.equal(result.content.length, 2);
  assert.equal(result.content[1].type, 'resource');
  assert.equal(result.content[1].resource.mimeType, MCP_APP_MIME_TYPE);
  const html = result.content[1].resource.text;
  assert.equal(html.includes('<script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('Needs Approval'));
  assert.ok(html.includes('450 XP'));
  assert.ok(html.includes('Next handoff: webseidon'));
});
