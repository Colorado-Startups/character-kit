// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import {
  AGENT_CARD_MEDIA_TYPE,
  AGENT_CARD_PATH,
  applySecurityHeaders,
  buildAlarmIdempotencyKey,
  buildAgentCard,
  buildCharacterCardHtml,
  buildMcpAppToolMeta,
  buildMcpAppToolResult,
  buildMcpAppUiResource,
  buildServerCard,
  checkOriginAndCsrf,
  computeAlarmRetryBackoffMs,
  createAgentCardHandler,
  createDoAlarmScheduler,
  createMcpWorkerHandler,
  createRateLimiter,
  createServerCardHandler,
  createWorkersAiClient,
  DEFAULT_CSP,
  DEFAULT_DO_ALARM_SCHEDULER_OPTIONS,
  DEFAULT_PROTOCOL_VERSION,
  DEFAULT_WORKERS_AI_MAX_INPUT_CHARS,
  DEFAULT_WORKERS_AI_MAX_TOKENS,
  DEFAULT_WORKERS_AI_TIMEOUT_MS,
  DO_ALARM_SCHEDULER_MIGRATION_SQL,
  DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  ensureDoAlarmSchedulerSchema,
  escapeHtml,
  etagMatches,
  formatSessionCookie,
  getDurableObjectSqlUsage,
  HARD_MAX_WORKERS_AI_TOKENS,
  isWorkersAiQuotaError,
  LATEST_PROTOCOL_VERSION,
  LEGACY_PROTOCOL_VERSION,
  makeServerCardEtag,
  MAX_WORKERS_AI_IMAGE_DIM,
  MCP_APP_MIME_TYPE,
  MIN_WORKERS_AI_IMAGE_DIM,
  parseCookies,
  readBoundedBody,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_SCHEMA,
  signHmacSha256,
  SUPPORTED_PROTOCOL_VERSIONS,
  timingSafeEqual,
  validateAlarmJobId,
  verifyHmacSha256,
} from './index.mjs';
import { createSqliteDoStorageHarness } from '../../conformance/alarm-scheduler.mjs';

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
  // Missing or non-JSON content-type -> 415 unsupported_media_type.
  const wrongContentType = await handler(
    new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.10' }, body: '{}' }),
  );
  assert.equal(wrongContentType.status, 415);
  assert.equal((await wrongContentType.json()).error, 'unsupported_media_type');

  const badLen = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': 'abc', 'cf-connecting-ip': '203.0.113.11' },
      body: '{}',
    }),
  );
  assert.equal(badLen.status, 400);

  // Invalid UTF-8 bytes -> 400 invalid_utf8.
  const badUtf8 = await handler(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: new Uint8Array([0xff, 0xfe]),
    }),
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
  for (const blockedHost of ['zhipuai.com', 'cdn.bcebos.com', 'api.qcloud.com', 'console.huaweicloud.com', 'gitee.com', 'my-qwen.example.com']) {
    assert.throws(() => buildServerCard({
      name: 'io.github.Colorado-Startups/demo',
      title: 'Demo',
      description: 'Demo server',
      version: '1.0.0',
      remoteUrl: `https://${blockedHost}/mcp`,
    }), TypeError);
  }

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

test('dual-spec protocol version constants preserve backwards-compatible ordering and immutability', () => {
  assert.equal(Object.isFrozen(SUPPORTED_PROTOCOL_VERSIONS), true);
  assert.throws(() => SUPPORTED_PROTOCOL_VERSIONS.push('1999-01-01'), TypeError);
  assert.equal(LATEST_PROTOCOL_VERSION, '2026-07-28');
  assert.equal(DEFAULT_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS[0]);
  assert.equal(LEGACY_PROTOCOL_VERSION, '2025-06-18');
  assert.equal(DUAL_SPEC_PROTOCOL_VERSIONS[0], '2026-07-28');
  assert.deepEqual(DUAL_SPEC_PROTOCOL_VERSIONS.slice(1), SUPPORTED_PROTOCOL_VERSIONS);
});

test('packages/worker/ai.mjs keeps zero cold-start bloat by importing only cloudflare-free-tier-guard/workers-ai', () => {
  const aiSource = readFileSync(new URL('./ai.mjs', import.meta.url), 'utf8');
  const importSpecifiers = [...aiSource.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(importSpecifiers, ['@colorado-startups/cloudflare-free-tier-guard/workers-ai']);
  assert.equal(aiSource.includes('oss-stack.json'), false);
  assert.equal(aiSource.includes('ai-clients.json'), false);
  assert.equal(aiSource.includes('registry/index.mjs'), false);
  assert.equal(aiSource.includes('structuredClone'), false);
});

test('duplicated worker edge files stay removed while agent-card and server-card remain thin facades', () => {
  for (const rel of ['./gates.mjs', './headers.mjs', './mcp.mjs']) {
    assert.equal(existsSync(new URL(rel, import.meta.url)), false, `expected ${rel} to be deleted`);
  }
  for (const rel of ['./agent-card.mjs', './server-card.mjs']) {
    const source = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(source, /@colorado-startups\/cloudflare-free-tier-guard\/edge/);
    assert.match(source, /\.\/federation\.mjs/);
    assert.equal(/from\s+['"]node:/.test(source), false, `expected ${rel} to avoid node:* imports`);
    assert.equal(source.includes('structuredClone'), false, `expected ${rel} to avoid structuredClone`);
  }
});

test('createWorkersAiClient runs text, json, embed, image, transcribe, and listModels with defaults and guardrails', async () => {
  assert.equal(DEFAULT_WORKERS_AI_MAX_INPUT_CHARS, 16_000);
  assert.equal(DEFAULT_WORKERS_AI_MAX_TOKENS, 1024);
  assert.equal(HARD_MAX_WORKERS_AI_TOKENS, 4096);
  assert.equal(DEFAULT_WORKERS_AI_TIMEOUT_MS, 15_000);

  const calls = [];
  const envAi = {
    async run(model, input, opts) {
      calls.push({ model, input, hasSignal: Boolean(opts?.signal) });
      if (model === '@cf/openai/gpt-oss-20b') {
        if (input.response_format?.type === 'json_object') {
          if (input.messages.at(-1).content.includes('fenced')) {
            return { response: '```json\n{"quest":"Ready","score":10}\n```' };
          }
          if (input.messages.at(-1).content.includes('malformed')) {
            return { response: '{not-valid-json' };
          }
          if (input.messages.at(-1).content.includes('polluted')) {
            return { response: '{"__proto__":{"polluted":true},"safe":1}' };
          }
          return { output_text: '{"ok":true,"items":["a","b"]}' };
        }
        return {
          output: [
            { type: 'reasoning', content: [{ type: 'reasoning_text', text: 'internal thought must not leak' }] },
            { type: 'message', content: [{ type: 'output_text', text: 'Hello from gpt-oss-20b' }] },
          ],
        };
      }
      if (model === '@cf/meta/llama-4-scout-17b-16e-instruct') {
        return { response: 'Multimodal reply' };
      }
      if (model === '@cf/google/embeddinggemma-2') {
        assert.equal('text' in input, false, 'embeddinggemma-2 uses input, not text');
        if (input.input === 'bad-vector') {
          return { data: [{ index: 0, embedding: ['bad'] }] };
        }
        if (Array.isArray(input.input)) {
          return {
            shape: [2, 2],
            data: [
              { index: 0, embedding: [0.1, 0.2] },
              { index: 1, embedding: [0.3, 0.4] },
            ],
          };
        }
        return { shape: [1, 3], data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }] };
      }
      if (model === '@cf/black-forest-labs/flux-2-klein-4b') {
        assert.ok(input?.multipart?.body, 'flux-2-klein-4b requires multipart.body');
        assert.match(input?.multipart?.contentType || '', /^multipart\/form-data; boundary=/);
        const parsedForm = await new Response(input.multipart.body, {
          headers: { 'content-type': input.multipart.contentType },
        }).formData();
        calls.at(-1).parsedForm = {
          prompt: parsedForm.get('prompt'),
          width: parsedForm.get('width'),
          height: parsedForm.get('height'),
          steps: parsedForm.get('steps'),
        };
        return { image: 'YmFzZTY0LWltYWdl' };
      }
      if (model === '@cf/openai/whisper-large-v3-turbo') {
        assert.equal(typeof input.audio, 'string', 'whisper-large-v3-turbo requires base64 string audio');
        if (input.audio === 'AQIDBA==') {
          return {
            text: 'Stage cue ready',
            segments: [
              { words: [{ word: 'Stage', start: 0, end: 0.4 }] },
              { words: [{ word: 'cue', start: 0.4, end: 0.8 }] },
            ],
            vtt: 'WEBVTT\n',
          };
        }
        return { text: 'Plain transcript' };
      }
      throw new Error(`Unexpected model: ${model}`);
    },
  };

  const client = createWorkersAiClient(envAi);
  assert.equal(client.listModels().length, 9);
  assert.ok(client.listModels('text').every((m) => m.task === 'text'));
  assert.throws(() => client.listModels('invalid'), TypeError);

  const textRes = await client.runText({ prompt: 'Greet the player.', system: 'Be concise.', maxTokens: 256 });
  assert.deepEqual(textRes, {
    ok: true,
    fallback: false,
    rateLimited: false,
    model: '@cf/openai/gpt-oss-20b',
    text: 'Hello from gpt-oss-20b',
  });
  assert.equal(calls[0].hasSignal, true);
  assert.deepEqual(calls[0].input, {
    messages: [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'Greet the player.' },
    ],
    max_tokens: 256,
  });

  const multimodalRes = await client.runText({
    model: '@cf/meta/llama-4-scout-17b-16e-instruct',
    prompt: 'Describe the scene.',
  });
  assert.equal(multimodalRes.ok, true);
  assert.equal(multimodalRes.text, 'Multimodal reply');

  const jsonPlain = await client.runJson({ prompt: 'Return JSON', schemaName: 'QuestState' });
  assert.deepEqual(jsonPlain, {
    ok: true,
    fallback: false,
    rateLimited: false,
    model: '@cf/openai/gpt-oss-20b',
    data: { ok: true, items: ['a', 'b'] },
    text: '{"ok":true,"items":["a","b"]}',
  });
  const jsonCall = calls.at(-1);
  assert.equal(jsonCall.input.messages[0].role, 'system');
  assert.match(jsonCall.input.messages[0].content, /QuestState/);

  const jsonFenced = await client.runJson({ prompt: 'Return fenced JSON' });
  assert.equal(jsonFenced.ok, true);
  assert.deepEqual(jsonFenced.data, { quest: 'Ready', score: 10 });

  const jsonMalformed = await client.runJson({ prompt: 'Return malformed JSON' });
  assert.equal(jsonMalformed.ok, false);
  assert.equal(jsonMalformed.fallback, true);
  assert.equal(jsonMalformed.rateLimited, false);
  assert.equal(jsonMalformed.reason, 'invalid_json');

  const jsonPolluted = await client.runJson({ prompt: 'Return polluted JSON' });
  assert.equal(jsonPolluted.ok, false);
  assert.equal(jsonPolluted.fallback, true);
  assert.equal(jsonPolluted.reason, 'invalid_json');
  assert.equal(({}).polluted, undefined);

  const embedRes = await client.embed({ text: 'character kit' });
  assert.deepEqual(embedRes, {
    ok: true,
    fallback: false,
    rateLimited: false,
    model: '@cf/google/embeddinggemma-2',
    embeddings: [[0.1, 0.2, 0.3]],
    shape: [1, 3],
  });
  const embedBatch = await client.embed({ text: ['alpha', 'beta'] });
  assert.deepEqual(embedBatch, {
    ok: true,
    fallback: false,
    rateLimited: false,
    model: '@cf/google/embeddinggemma-2',
    embeddings: [[0.1, 0.2], [0.3, 0.4]],
    shape: [2, 2],
  });
  const badEmbed = await client.embed({ text: 'bad-vector' });
  assert.equal(badEmbed.ok, false);
  assert.equal(badEmbed.fallback, true);
  assert.equal(badEmbed.reason, 'upstream_error');

  const imageRes = await client.generateImage({ prompt: 'Pixel lantern', steps: 4, width: 512, height: 512 });
  assert.deepEqual(imageRes, {
    ok: true,
    fallback: false,
    rateLimited: false,
    model: '@cf/black-forest-labs/flux-2-klein-4b',
    image: 'YmFzZTY0LWltYWdl',
    format: 'base64',
  });
  assert.deepEqual(calls.at(-1).parsedForm, {
    prompt: 'Pixel lantern',
    width: '512',
    height: '512',
    steps: null,
  });

  // Test all four transcribe input types (Uint8Array, ArrayBuffer, number[], base64) and segments[].words flattening.
  const expectedWords = [
    { word: 'Stage', start: 0, end: 0.4 },
    { word: 'cue', start: 0.4, end: 0.8 },
  ];
  for (const audioInput of [
    new Uint8Array([1, 2, 3, 4]),
    new Uint8Array([1, 2, 3, 4]).buffer,
    [1, 2, 3, 4],
    'AQIDBA==',
    'data:audio/wav;base64,AQIDBA==',
    `data:audio/wav;name=${'x'.repeat(160)};base64,AQIDBA==`,
  ]) {
    const speechRes = await client.transcribe({ audio: audioInput });
    assert.deepEqual(speechRes, {
      ok: true,
      fallback: false,
      rateLimited: false,
      model: '@cf/openai/whisper-large-v3-turbo',
      text: 'Stage cue ready',
      words: expectedWords,
      vtt: 'WEBVTT\n',
    });
    assert.equal(calls.at(-1).input.audio, 'AQIDBA==');
  }
  const plainSpeech = await client.transcribe({ audio: 'AQID' });
  assert.equal(plainSpeech.words, null);
});

test('createWorkersAiClient enforces allowlist, PRC exclusions, task matching, bounds, and prototype-key rejection', async () => {
  const client = createWorkersAiClient(null);

  for (const blockedModel of [
    '@cf/qwen/qwen3-30b',
    '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    '@cf/baai/bge-m3',
    '@cf/meta/nonexistent-model',
  ]) {
    await assert.rejects(() => client.runText({ model: blockedModel, prompt: 'Hello' }), TypeError);
  }

  // Task mismatch checks.
  await assert.rejects(() => client.runText({ model: '@cf/google/embeddinggemma-2', prompt: 'Hi' }), TypeError);
  await assert.rejects(() => client.runJson({ model: '@cf/black-forest-labs/flux-2-klein-4b', prompt: 'Hi' }), TypeError);
  await assert.rejects(() => client.embed({ model: '@cf/openai/gpt-oss-20b', text: 'Hi' }), TypeError);
  await assert.rejects(() => client.generateImage({ model: '@cf/openai/whisper-large-v3-turbo', prompt: 'Hi' }), TypeError);
  await assert.rejects(() => client.transcribe({ model: '@cf/openai/gpt-oss-20b', audio: [1, 2] }), TypeError);

  // Input, image dimension, audio base64, and token bounds.
  assert.throws(() => createWorkersAiClient(null, { maxTokens: HARD_MAX_WORKERS_AI_TOKENS + 1 }), RangeError);
  await assert.rejects(() => client.runText({ prompt: 'Hi', maxTokens: HARD_MAX_WORKERS_AI_TOKENS + 1 }), RangeError);
  await assert.rejects(
    () => client.runText({ prompt: 'a'.repeat(DEFAULT_WORKERS_AI_MAX_INPUT_CHARS + 1) }),
    RangeError,
  );
  await assert.rejects(() => client.generateImage({ prompt: 'Lantern', width: MIN_WORKERS_AI_IMAGE_DIM - 1 }), RangeError);
  await assert.rejects(() => client.generateImage({ prompt: 'Lantern', height: MAX_WORKERS_AI_IMAGE_DIM + 1 }), RangeError);

  const smallAudioClient = createWorkersAiClient(
    { async run(_model, input) { return { text: input.audio }; } },
    { maxAudioBytes: 4 },
  );
  assert.equal((await smallAudioClient.transcribe({ audio: 'AQIDBA==' })).ok, true);
  assert.equal((await smallAudioClient.transcribe({ audio: 'data:audio/ogg;base64,AQIDBA==' })).ok, true);
  assert.equal((await smallAudioClient.transcribe({ audio: new Uint8Array([1, 2, 3, 4]) })).ok, true);
  await assert.rejects(() => smallAudioClient.transcribe({ audio: 'AQIDBAU=' }), RangeError);
  await assert.rejects(() => smallAudioClient.transcribe({ audio: 'A'.repeat(100_000) }), RangeError);
  await assert.rejects(() => smallAudioClient.transcribe({ audio: new Uint8Array([1, 2, 3, 4, 5]) }), RangeError);
  await assert.rejects(() => client.transcribe({ audio: 'data:text/plain,hello' }), TypeError);
  await assert.rejects(() => client.transcribe({ audio: 'data:text/plain,notes;base64,AQID' }), TypeError);
  await assert.rejects(() => client.transcribe({ audio: 'not-base64!' }), TypeError);
  await assert.rejects(() => smallAudioClient.transcribe({ audio: 'ab$d' }), TypeError);
  await assert.rejects(() => smallAudioClient.transcribe({ audio: '====' }), TypeError);
  await assert.rejects(() => smallAudioClient.transcribe({ audio: 'abc' }), TypeError);

  // Large binary transcription encodes 1 MiB well under the 10 ms Workers CPU limit.
  const oneMiB = new Uint8Array(1024 * 1024);
  oneMiB.fill(0x5a);
  const largeAudioClient = createWorkersAiClient({
    async run(_model, input) {
      return { text: `len:${input.audio.length}` };
    },
  });
  const startCpu = process.cpuUsage();
  const largeRes = await largeAudioClient.transcribe({ audio: oneMiB });
  const deltaCpu = process.cpuUsage(startCpu);
  const cpuMs = (deltaCpu.user + deltaCpu.system) / 1000;
  assert.equal(largeRes.ok, true);
  assert.equal(largeRes.text, `len:${Math.ceil(oneMiB.byteLength / 3) * 4}`);
  assert.ok(cpuMs < 10, `expected 1 MiB audio encoding CPU < 10 ms, got ${cpuMs.toFixed(3)} ms`);

  // runJson schemaName counts against maxInputChars both with and without system.
  const tightJsonClient = createWorkersAiClient(
    { async run() { return { response: '{"ok":true}' }; } },
    { maxInputChars: 64 },
  );
  assert.equal((await tightJsonClient.runJson({ prompt: 'a'.repeat(64) })).ok, true);
  await assert.rejects(
    () => tightJsonClient.runJson({ prompt: 'a'.repeat(64), schemaName: 'QuestState' }),
    RangeError,
  );
  const mediumJsonClient = createWorkersAiClient(
    { async run() { return { response: '{"ok":true}' }; } },
    { maxInputChars: 120 },
  );
  await assert.rejects(
    () => mediumJsonClient.runJson({ prompt: 'a'.repeat(40), system: 'b'.repeat(40), schemaName: 'QuestState' }),
    RangeError,
  );
  assert.equal(
    (await mediumJsonClient.runJson({ prompt: 'a'.repeat(30), system: 'b'.repeat(30), schemaName: 'QuestState' })).ok,
    true,
  );

  // Prototype-pollution key rejection on options and method payloads.
  assert.throws(() => createWorkersAiClient(null, JSON.parse('{"__proto__":{"polluted":true}}')), TypeError);
  assert.throws(() => createWorkersAiClient(null, { ['constructor']: {} }), TypeError);
  assert.throws(() => createWorkersAiClient(null, { __proto__: { polluted: true } }), TypeError);
  await assert.rejects(
    () => client.runText(JSON.parse('{"prompt":"Hi","__proto__":{"polluted":true}}')),
    TypeError,
  );
  await assert.rejects(
    () => client.embed({ text: 'Hi', ['prototype']: {} }),
    TypeError,
  );
});

test('createWorkersAiClient handles missing binding, zero-retry daily quota errors, upstream failures, and timeout cleanup', async () => {
  // Missing env.AI binding degrades cleanly across every method.
  const sampleClient = createWorkersAiClient(undefined);
  assert.deepEqual(await sampleClient.runText({ prompt: 'Hello' }), {
    ok: false,
    fallback: true,
    rateLimited: false,
    reason: 'binding_unavailable',
    model: '@cf/openai/gpt-oss-20b',
  });
  assert.equal((await sampleClient.runJson({ prompt: 'Hello' })).reason, 'binding_unavailable');
  assert.equal((await sampleClient.embed({ text: 'Hello' })).reason, 'binding_unavailable');
  assert.equal((await sampleClient.generateImage({ prompt: 'Hello' })).reason, 'binding_unavailable');
  assert.equal((await sampleClient.transcribe({ audio: [1, 2, 3] })).reason, 'binding_unavailable');

  // Quota errors across status/code/cause/message return rateLimited: true with ZERO retries (calls === 1).
  const quotaPayloads = [
    Object.assign(new Error('Too Many Requests'), { status: 429 }),
    Object.assign(new Error('Workers AI failure'), { code: 3036 }),
    Object.assign(new Error('Upstream quota'), { cause: { code: 4006 } }),
    new Error('Exceeded 10,000 neurons daily free allocation'),
    new Error('Rate limit hit: quota exceeded'),
  ];
  for (const quotaErr of quotaPayloads) {
    assert.equal(isWorkersAiQuotaError(quotaErr), true);
    let calls = 0;
    const quotaClient = createWorkersAiClient({
      async run() {
        calls += 1;
        throw quotaErr;
      },
    });
    const res = await quotaClient.runText({ prompt: 'Check quota' });
    assert.equal(calls, 1, 'must perform zero retries on quota exhaustion');
    assert.deepEqual(res, {
      ok: false,
      fallback: true,
      rateLimited: true,
      reason: 'daily_neuron_limit',
      retryAtUtc: '00:00Z',
      model: '@cf/openai/gpt-oss-20b',
    });
  }

  // Non-quota upstream failure degrades cleanly with sanitized error and zero retries.
  let errCalls = 0;
  const errClient = createWorkersAiClient({
    async run() {
      errCalls += 1;
      throw new Error('Upstream\nnetwork\tfailure');
    },
  });
  const upstreamFail = await errClient.runText({ prompt: 'Test failure' });
  assert.equal(errCalls, 1);
  assert.deepEqual(upstreamFail, {
    ok: false,
    fallback: true,
    rateLimited: false,
    reason: 'upstream_error',
    model: '@cf/openai/gpt-oss-20b',
    error: 'Upstream network failure',
  });

  // Timeout enforcement aborts and cleans up timer without leaving dangling handles.
  let abortedOnTimeout = false;
  const hangingClient = createWorkersAiClient(
    {
      run(_model, _input, { signal }) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              abortedOnTimeout = true;
              reject(signal.reason || new Error('aborted'));
            },
            { once: true },
          );
        });
      },
    },
    { timeoutMs: 25 },
  );
  const timeoutRes = await hangingClient.runText({ prompt: 'Hang test' });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.fallback, true);
  assert.equal(timeoutRes.rateLimited, false);
  assert.equal(timeoutRes.reason, 'timeout');
  assert.equal(abortedOnTimeout, true);

  // Fast call with long timeoutMs clears its timeout handle in finally.
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Set();
  globalThis.setTimeout = (...args) => {
    const handle = originalSetTimeout(...args);
    activeTimers.add(handle);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    activeTimers.delete(handle);
    return originalClearTimeout(handle);
  };
  try {
    const fastClient = createWorkersAiClient(
      { async run() { return { response: 'fast' }; } },
      { timeoutMs: 60_000 },
    );
    const fastRes = await fastClient.runText({ prompt: 'Fast call' });
    assert.equal(fastRes.ok, true);
    assert.equal(activeTimers.size, 0);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test('A2A agent card handler serves /.well-known/agent-card.json with ETag, CORS, v1.0 fields, authSchemes, and PRC checks', async () => {
  assert.equal(AGENT_CARD_PATH, '/.well-known/agent-card.json');
  const handler = createAgentCardHandler({
    slug: 'legallas',
    name: 'Legallas',
    role: 'Legal Teammate',
    description: 'Reviews contracts and compliance checklists with human approval gates.',
    mcpUrl: `${BASE}/mcp`,
    a2aUrl: `${BASE}/a2a`,
    avatarUrl: 'https://coloradostartups.org/art/avatars/legallas.png',
    mcpApps: true,
    skills: [
      { id: 'review_nda', name: 'Review NDA', description: 'Flag non-standard clauses.', tags: ['legal'] },
    ],
    handoffTargets: ['assistwen', 'linken'],
  });

  const res = await handler(new Request(`${BASE}/.well-known/agent-card.json`));
  assert.equal(res?.status, 200);
  assert.equal(res?.headers.get('content-type'), AGENT_CARD_MEDIA_TYPE);
  assert.equal(res?.headers.get('access-control-allow-origin'), '*');
  const etag = res?.headers.get('etag');
  assert.ok(etag);
  const body = await res?.json();
  assert.equal(body.schemaVersion, 'a2a/1.0');
  assert.equal(body.slug, 'legallas');
  assert.equal(body.supportedInterfaces[0].url, `${BASE}/a2a`);
  assert.equal(body.supportedInterfaces[0].protocolBinding, 'HTTP+JSON');
  assert.equal(body.supportedInterfaces[0].protocolVersion, '1.0');
  assert.deepEqual(body.defaultInputModes, ['text/plain', 'application/json']);
  assert.deepEqual(body.defaultOutputModes, ['text/plain', 'application/json']);
  assert.equal(body.securitySchemes.oauth2.type, 'oauth2');
  assert.equal(body.capabilities.humanApprovalGate, true);
  assert.equal(body.capabilities.mcpApps, true);
  assert.deepEqual(body.handoffTargets, ['assistwen', 'linken']);

  const cached = await handler(new Request(`${BASE}/.well-known/agent-card.json`, {
    headers: { 'if-none-match': etag },
  }));
  assert.equal(cached?.status, 304);

  const unrelated = await handler(new Request(`${BASE}/other`));
  assert.equal(unrelated, null);

  for (const badUrl of [
    'https://deepseek.com/mcp',
    'https://moonshot.ai/mcp',
    'https://zhipuai.com/mcp',
    'https://not a url',
  ]) {
    assert.throws(() => buildAgentCard({
      slug: 'bad',
      name: 'Bad',
      role: 'Role',
      description: 'Desc',
      mcpUrl: badUrl,
    }), TypeError);
  }
  assert.throws(() => buildAgentCard({
    slug: 'bad',
    name: 'Bad\u2028Line',
    role: 'Role',
    description: 'Desc',
    mcpUrl: `${BASE}/mcp`,
  }), TypeError);
  assert.throws(() => buildAgentCard({
    slug: 'bad',
    name: 'Bad\uD800Surrogate',
    role: 'Role',
    description: 'Desc',
    mcpUrl: `${BASE}/mcp`,
  }), TypeError);
  assert.throws(() => buildAgentCard({
    slug: 'bad',
    name: 'Bad',
    role: 'Role',
    description: 'Desc',
    mcpUrl: `${BASE}/mcp`,
    authSchemes: ['oauth2', 'bad\nscheme'],
  }), TypeError);
});

test('MCP Apps SEP-1865 cards expose _meta.ui.resourceUri in tools/list, serve ui:// resources, and escape HTML safely', async () => {
  const uiRes = buildMcpAppUiResource({
    slug: 'linken',
    name: 'Linken',
    role: 'Social Teammate',
    status: 'needs_approval',
    summary: 'Draft ready for review',
    xp: 450,
  });
  const mcpHandler = createMcpWorkerHandler({
    server: { name: 'linken-mcp', version: '1.0.0' },
    tools: [
      {
        name: 'show_card',
        description: 'Show teammate card UI.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'Show Card', readOnlyHint: true },
        _meta: buildMcpAppToolMeta('linken'),
        handler: async () => buildMcpAppToolResult({ ok: true }, { slug: 'linken', name: 'Linken', xp: 450 }),
      },
    ],
    resources: [uiRes],
  });

  const initRes = await mcpHandler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }));
  const initJson = await initRes.json();
  assert.ok(initJson.result.capabilities.resources);

  const listToolsRes = await mcpHandler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  const listToolsJson = await listToolsRes.json();
  assert.equal(listToolsJson.result.tools[0]._meta.ui.resourceUri, 'ui://character-kit/linken/card.html');

  const listResourcesRes = await mcpHandler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 3, method: 'resources/list' }));
  const listResourcesJson = await listResourcesRes.json();
  assert.equal(listResourcesJson.result.resources[0].uri, 'ui://character-kit/linken/card.html');
  assert.equal(listResourcesJson.result.resources[0].mimeType, MCP_APP_MIME_TYPE);

  const readRes = await mcpHandler(rpcReq(`${BASE}/mcp`, { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'ui://character-kit/linken/card.html' } }));
  const readJson = await readRes.json();
  assert.equal(readJson.result.contents[0].mimeType, MCP_APP_MIME_TYPE);
  assert.ok(readJson.result.contents[0].text.includes('450 XP'));

  const result = buildMcpAppToolResult(
    { ok: true, count: 2 },
    {
      slug: 'linken',
      name: '<script>alert(1)</script>',
      role: 'Social Teammate',
      status: 'needs_approval',
      summary: 'Draft ready for review',
      xp: 450,
      pendingAction: 'Publish post',
      handoffTo: 'webseidon',
      avatarDataUri: 'data:image/png;base64,iVBORw0KGgo=" onclick="alert(1)',
    },
  );
  assert.equal(result.content.length, 2);
  assert.equal(result.content[1].type, 'resource');
  assert.equal(result.content[1].resource.mimeType, MCP_APP_MIME_TYPE);
  const html = result.content[1].resource.text;
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('onclick='), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('>&lt;</div>'));

  const emojiHtml = buildCharacterCardHtml({ name: '🦊Fox' });
  assert.ok(emojiHtml.includes('>🦊</div>'));
  const validImgHtml = buildCharacterCardHtml({ name: '🦊Fox', avatarDataUri: 'data:image/png;base64,AAAA' });
  assert.ok(validImgHtml.includes('src="data:image/png;base64,AAAA"'));

  // Blank or stripped slugs fall back consistently across tool metadata, UI resource, and tool result.
  const blankMeta = buildMcpAppToolMeta('   ');
  const blankRes = buildMcpAppUiResource({ slug: '   ', name: 'Test' });
  const blankToolResult = buildMcpAppToolResult({ ok: true }, { slug: '   ', name: 'Test' });
  assert.equal(blankMeta.ui.resourceUri, 'ui://character-kit/character/card.html');
  assert.equal(blankRes.uri, blankMeta.ui.resourceUri);
  assert.equal(blankToolResult.content[1].resource.uri, blankMeta.ui.resourceUri);
  assert.throws(() => buildMcpAppUiResource(null), TypeError);
  assert.throws(() => buildMcpAppToolResult({ ok: true }, 'bad-state'), TypeError);
});

function makeMockAlarmD1(initialUsed = 0) {
  const counters = new Map();
  if (initialUsed > 0) {
    counters.set('do_alarms', initialUsed);
  }
  return {
    counters,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...values) {
          args = values;
          return stmt;
        },
        async run() {
          return { meta: { changes: 0 } };
        },
        async all() {
          if (/INSERT INTO spend_counters/i.test(sql) && /json_each/i.test(sql)) {
            const items = JSON.parse(String(args[0] ?? '[]'));
            for (const item of items) {
              const cur = counters.get(item.m) ?? 0;
              if (cur + item.a > item.l) {
                return { results: [] };
              }
            }
            const results = [];
            for (const item of items) {
              const next = (counters.get(item.m) ?? 0) + item.a;
              counters.set(item.m, next);
              results.push({ meter: item.m, period: item.p, used: next });
            }
            return { results };
          }
          return { results: [] };
        },
        async first() {
          return null;
        },
      };
      return stmt;
    },
    async batch(statements) {
      const out = [];
      for (const stmt of statements) {
        out.push(await stmt.all());
      }
      return out;
    },
  };
}

test('createDoAlarmScheduler multiplexes multiple recurring intervals onto one DO alarm with reschedule-on-complete', async () => {
  let nowMs = Date.parse('2026-12-29T10:00:00.000Z');
  const storage = createSqliteDoStorageHarness();
  try {
    assert.ok(DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS.length >= 4);
    assert.ok(DO_ALARM_SCHEDULER_MIGRATION_SQL.includes('do_alarm_jobs'));
    assert.equal(DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.minIntervalMs, DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS);
    ensureDoAlarmSchedulerSchema(storage);

    const scheduler = createDoAlarmScheduler(storage, { now: () => nowMs });
    await scheduler.scheduleJob({ jobId: 'job-60s', intervalMs: 60_000, payload: { tier: 'fast' } });
    await scheduler.scheduleJob({ jobId: 'job-180s', intervalMs: 180_000, payload: { tier: 'slow' } });
    await scheduler.scheduleJob({ jobId: 'job-300s', intervalMs: 300_000, payload: { tier: 'batch' } });

    assert.equal(await storage.getAlarm(), nowMs + 60_000);
    assert.equal(scheduler.listJobs({ enabledOnly: true }).length, 3);

    const calls = [];
    nowMs += 60_000;
    storage.clearAlarmOnFire();
    const res1 = await scheduler.handleAlarm({
      'job-60s': async (ctx) => {
        calls.push({ jobId: ctx.jobId, payload: ctx.payload });
        nowMs += 10_000; // simulate 10s work duration
        return 'fast-ok';
      },
      'job-180s': async (ctx) => {
        calls.push({ jobId: ctx.jobId });
      },
      'job-300s': async (ctx) => {
        calls.push({ jobId: ctx.jobId });
      },
    });
    assert.equal(res1.ok, true);
    assert.deepEqual(calls, [{ jobId: 'job-60s', payload: { tier: 'fast' } }]);
    // Reschedule-on-complete: 10:01:10 + 60s = 10:02:10 (not 10:02:00).
    assert.equal(res1.executed[0].nextRunAtMs, nowMs + 60_000);
    assert.equal(await storage.getAlarm(), nowMs + 60_000);

    // CFG-7 SQL budget recorded the alarm firing.
    const usage = getDurableObjectSqlUsage(storage, new Date(nowMs));
    assert.equal(usage.alarms, 1);
    assert.equal(usage.requests, 1);
  } finally {
    storage.close();
  }
});

test('createDoAlarmScheduler enforces exponential retry backoff, dead_letter, recovery reset, and reschedule mode', async () => {
  assert.equal(computeAlarmRetryBackoffMs(1, { baseBackoffMs: 60_000, maxBackoffMs: 300_000 }), 60_000);
  assert.equal(computeAlarmRetryBackoffMs(2, { baseBackoffMs: 60_000, maxBackoffMs: 300_000 }), 120_000);
  assert.equal(computeAlarmRetryBackoffMs(3, { baseBackoffMs: 60_000, maxBackoffMs: 300_000 }), 240_000);
  assert.equal(computeAlarmRetryBackoffMs(4, { baseBackoffMs: 60_000, maxBackoffMs: 300_000 }), 300_000);
  assert.equal(computeAlarmRetryBackoffMs(99, { baseBackoffMs: 60_000, maxBackoffMs: 300_000 }), 300_000);

  let nowMs = Date.parse('2026-12-29T12:00:00.000Z');
  const storage = createSqliteDoStorageHarness();
  try {
    const errors = [];
    const scheduler = createDoAlarmScheduler(storage, {
      now: () => nowMs,
      maxRetries: 2,
      baseBackoffMs: 60_000,
      maxBackoffMs: 240_000,
      onJobError: (_err, failure) => errors.push(failure),
    });

    await scheduler.scheduleJob({ jobId: 'webhook-retry', intervalMs: 60_000, initialDelayMs: 0 });
    const f1 = await scheduler.handleAlarm({
      'webhook-retry': async () => {
        throw new Error('503\nupstream\tdown');
      },
    });
    assert.equal(f1.ok, false);
    assert.equal(f1.status, 500);
    assert.equal(f1.failed[0].backoffMs, 60_000);
    assert.equal(f1.failed[0].deadLettered, false);
    assert.equal(f1.failed[0].error, '503 upstream down');
    assert.equal(errors.length, 1);

    nowMs += 60_000;
    const f2 = await scheduler.handleAlarm({
      'webhook-retry': async () => {
        throw new Error('still-503');
      },
    });
    assert.equal(f2.failed[0].backoffMs, 120_000);

    // Exhaust retries on attempt 3 (> maxRetries = 2) -> dead_letter & alarm deleted.
    nowMs += 120_000;
    const f3 = await scheduler.handleAlarm({
      'webhook-retry': async () => {
        throw new Error('permanent');
      },
    });
    assert.equal(f3.failed[0].deadLettered, true);
    assert.equal(scheduler.getJob('webhook-retry').status, 'dead_letter');
    assert.equal(await storage.getAlarm(), null);

    // Resuming resets retries and re-arms the alarm.
    const resumed = await scheduler.resumeJob('webhook-retry', { runImmediately: true });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.job.attempts, 0);
    assert.equal(resumed.job.status, 'scheduled');
    assert.equal(await storage.getAlarm(), nowMs);

    const ok = await scheduler.handleAlarm({ 'webhook-retry': async () => 'recovered' });
    assert.equal(ok.ok, true);
    assert.equal(scheduler.getJob('webhook-retry').attempts, 0);
  } finally {
    storage.close();
  }
});

test('createDoAlarmScheduler deduplicates duplicate firings, respects in-flight leases, and allows isRetry reclaim', async () => {
  let nowMs = Date.parse('2026-12-29T15:00:00.000Z');
  const storage = createSqliteDoStorageHarness();
  try {
    const scheduler = createDoAlarmScheduler(storage, { now: () => nowMs });
    let executions = 0;

    await scheduler.scheduleJob({
      jobId: 'daily-summary',
      intervalMs: 60_000,
      startAtMs: nowMs,
      idempotencyKey: 'summary-2026-12-29',
    });

    const first = await scheduler.handleAlarm({
      'daily-summary': async (ctx) => {
        executions += 1;
        assert.equal(ctx.idempotencyKey, 'summary-2026-12-29');
        return 'sent';
      },
    });
    assert.equal(first.executed.length, 1);
    assert.equal(scheduler.hasCompletedIdempotencyKey('summary-2026-12-29'), true);

    // Duplicate immediate fire skips cleanly.
    const dup = await scheduler.handleAlarm({
      'daily-summary': async () => {
        executions += 1;
      },
    });
    assert.equal(dup.executed.length, 0);
    assert.equal(executions, 1);

    // Re-scheduling one-shot with same idempotencyKey deduplicates.
    const dedup = await scheduler.scheduleJob({
      jobId: 'daily-summary-oneshot',
      intervalMs: 60_000,
      oneShot: true,
      idempotencyKey: 'summary-2026-12-29',
    });
    assert.equal(dedup.ok, true);
    assert.equal(dedup.deduplicated, true);
    assert.equal(scheduler.getJob('daily-summary-oneshot'), null);

    // In-flight lease blocks non-retry duplicate, while platform isRetry reclaims it.
    await scheduler.scheduleJob({
      jobId: 'crash-job',
      intervalMs: 60_000,
      startAtMs: nowMs,
      idempotencyKey: 'crash-key-1',
    });
    storage.sql.exec(
      "UPDATE do_alarm_jobs SET status = 'running', active_run_key = 'stale-lease-token', active_idempotency_key = 'crash-key-1', lease_expires_at_ms = ?1 WHERE job_id = 'crash-job'",
      nowMs + 180_000,
    );
    const skipInflight = await scheduler.handleAlarm({
      'crash-job': async () => {
        executions += 1;
      },
    });
    assert.equal(skipInflight.skipped[0].reason, 'in_flight_duplicate');
    assert.equal(executions, 1);

    const reclaim = await scheduler.handleAlarm(
      {
        'crash-job': async () => {
          executions += 1;
          return 'ok';
        },
      },
      { isRetry: true, retryCount: 1 },
    );
    assert.equal(reclaim.executed.length, 1);
    assert.equal(executions, 2);

    // One-shot job completes and removes itself from active alarm scheduling.
    await scheduler.scheduleJob({ jobId: 'one-shot-final', intervalMs: 60_000, oneShot: true, startAtMs: nowMs });
    await scheduler.handleAlarm({ 'one-shot-final': async () => 'done' });
    assert.equal(scheduler.getJob('one-shot-final').status, 'completed');
    assert.equal(scheduler.getJob('one-shot-final').enabled, false);
  } finally {
    storage.close();
  }
});

test('createDoAlarmScheduler cancels empty schedule, blocks mid-flight resurrection, and enforces CFG-7 D1/SQL caps', async () => {
  const nowMs = Date.parse('2026-12-29T23:45:00.000Z'); // 900s until UTC midnight
  const storage = createSqliteDoStorageHarness();
  try {
    const scheduler = createDoAlarmScheduler(storage, { now: () => nowMs });
    await scheduler.scheduleJob({ jobId: 'solo', intervalMs: 60_000, startAtMs: nowMs });
    assert.equal(await storage.getAlarm(), nowMs);

    // Cancelling while handler is in-flight must not resurrect the job.
    const inflight = await scheduler.handleAlarm({
      solo: async () => {
        await scheduler.cancelJob('solo');
        return 'cancelled-mid-flight';
      },
    });
    assert.equal(inflight.executed.length, 0);
    assert.equal(inflight.skipped[0].reason, 'in_flight_duplicate');
    assert.equal(scheduler.getJob('solo'), null);
    assert.equal(inflight.alarmAction, 'deleted');
    assert.equal(await storage.getAlarm(), null);

    // Storage cap breach defers cleanly via CFG-7 perObjectStorageBytesCap.
    const tinyCapScheduler = createDoAlarmScheduler(storage, {
      now: () => nowMs,
      budget: {
        mode: 'sql',
        perObjectStorageBytesCap: 1_024,
      },
    });
    await tinyCapScheduler.scheduleJob({ jobId: 'near-cap', intervalMs: 60_000, startAtMs: nowMs });
    const deferredSql = await tinyCapScheduler.handleAlarm({ 'near-cap': async () => 'never' });
    assert.equal(deferredSql.ok, false);
    assert.equal(deferredSql.status, 429);
    assert.equal(deferredSql.breachedMetric, 'storage_bytes');
    assert.equal(await storage.getAlarm(), nowMs + 900 * 1_000);

    // D1 budget mode enforces atomic account-wide cap.
    const d1Storage = createSqliteDoStorageHarness();
    try {
      const db = makeMockAlarmD1(0);
      const d1Scheduler = createDoAlarmScheduler(d1Storage, {
        now: () => nowMs,
        budget: {
          mode: 'd1',
          db,
          caps: { alarmsPerDay: 1 },
        },
      });
      await d1Scheduler.scheduleJob({ jobId: 'd1-job', intervalMs: 60_000, startAtMs: nowMs });
      const firstD1 = await d1Scheduler.handleAlarm({ 'd1-job': async () => 'ok' });
      assert.equal(firstD1.ok, true);
      assert.equal(db.counters.get('do_alarms'), 1);

      await d1Scheduler.scheduleJob({ jobId: 'd1-job-2', intervalMs: 60_000, startAtMs: nowMs });
      const secondD1 = await d1Scheduler.handleAlarm({ 'd1-job-2': async () => 'never' });
      assert.equal(secondD1.ok, false);
      assert.equal(secondD1.status, 429);
      assert.equal(secondD1.reason, 'budget_exceeded');
    } finally {
      d1Storage.close();
    }

    // Fail-closed validation checks.
    assert.equal(validateAlarmJobId('bad id with spaces').valid, false);
    assert.equal(validateAlarmJobId('valid.job_1:a-b').valid, true);
    assert.throws(() => buildAlarmIdempotencyKey('job', 100, 'bad\nkey'), RangeError);
    assert.throws(() => createDoAlarmScheduler({}), TypeError);
    assert.throws(
      () => createDoAlarmScheduler(storage, { budget: { mode: 'd1' } }),
      TypeError,
    );

    // Prototype method names must never resolve as job handlers.
    await scheduler.scheduleJob({ jobId: 'constructor', intervalMs: 60_000, startAtMs: nowMs });
    const protoRes = await scheduler.handleAlarm({});
    assert.equal(protoRes.ok, false);
    assert.equal(protoRes.failed[0].error.includes('No handler registered'), true);

    // Per-claim lease_token fencing: stale run reclaimed via isRetry cannot clobber reclaimed result.
    await scheduler.scheduleJob({
      jobId: 'fenced',
      intervalMs: 60_000,
      startAtMs: nowMs,
      idempotencyKey: 'fenced-key-1',
    });
    let releaseStale;
    const staleGate = new Promise((resolve) => {
      releaseStale = resolve;
    });
    const stalePromise = scheduler.handleAlarm({
      fenced: async () => {
        await staleGate;
        throw new Error('stale-failure');
      },
    });
    // Wait a microtask for stalePromise to claim the job.
    await Promise.resolve();
    const reclaimedRun = await scheduler.handleAlarm(
      { fenced: async () => 'reclaimed-ok' },
      { isRetry: true, retryCount: 1 },
    );
    assert.equal(reclaimedRun.executed.length, 1);
    releaseStale();
    const staleResult = await stalePromise;
    assert.equal(staleResult.failed.length, 0);
    assert.equal(staleResult.skipped[0].reason, 'in_flight_duplicate');
    assert.equal(scheduler.getJob('fenced').lastError, null);
    assert.equal(scheduler.getJob('fenced').status, 'scheduled');

    // Cold near-cap DO handleAlarm() fails closed with zero DDL writes.
    const coldStorage = createSqliteDoStorageHarness({ databaseSize: 1_000 });
    try {
      const coldScheduler = createDoAlarmScheduler(coldStorage, {
        now: () => nowMs,
        budget: {
          mode: 'sql',
          perObjectStorageBytesCap: 2_000,
        },
      });
      const coldRes = await coldScheduler.handleAlarm({});
      assert.equal(coldRes.ok, false);
      assert.equal(coldRes.status, 429);
      assert.equal(coldRes.breachedMetric, 'storage_bytes');
      const tables = coldStorage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray();
      assert.equal(tables.length, 0);
    } finally {
      coldStorage.close();
    }
  } finally {
    storage.close();
  }
});

test('createDoAlarmScheduler preserves default idempotency key across retries and respects one-shot admission & reclamation', async () => {
  let nowMs = Date.parse('2026-12-29T00:00:00.000Z'); // midnight UTC (worst-case 1,440 recurring projection)
  const storage = createSqliteDoStorageHarness();
  try {
    // One-shot near midnight with 60s interval passes requestsPerDay: 100 (single-execution projection).
    const scheduler = createDoAlarmScheduler(storage, {
      now: () => nowMs,
      maxJobs: 2,
      maxRetries: 2,
      baseBackoffMs: 60_000,
      budget: {
        mode: 'sql',
        caps: { requestsPerDay: 100 },
      },
    });
    const oneShotOk = await scheduler.scheduleJob({
      jobId: 'midnight-once',
      intervalMs: 60_000,
      oneShot: true,
      startAtMs: nowMs,
    });
    assert.equal(oneShotOk.ok, true);
    assert.equal(oneShotOk.cadence.projectedAlarmsRemainingToday, 1);

    // Retry keeps the exact same default idempotencyKey and scheduledForMs across backoff.
    const seenKeys = [];
    const seenScheduledFor = [];
    const initialScheduledFor = nowMs;
    await scheduler.handleAlarm({
      'midnight-once': async (ctx) => {
        seenKeys.push(ctx.idempotencyKey);
        seenScheduledFor.push(ctx.scheduledForMs);
        throw new Error('transient');
      },
    });
    nowMs += 60_000;
    await scheduler.handleAlarm({
      'midnight-once': async (ctx) => {
        seenKeys.push(ctx.idempotencyKey);
        seenScheduledFor.push(ctx.scheduledForMs);
        return 'ok';
      },
    });
    assert.deepEqual(seenKeys, [`midnight-once:${initialScheduledFor}`, `midnight-once:${initialScheduledFor}`]);
    assert.deepEqual(seenScheduledFor, [initialScheduledFor, initialScheduledFor]);

    // Reclaim completed one-shot rows on admission when maxJobs is full, preserving idempotency key TTL.
    await scheduler.scheduleJob({
      jobId: 'once-2',
      intervalMs: 60_000,
      oneShot: true,
      startAtMs: nowMs,
      idempotencyKey: 'keep-ttl-key',
    });
    await scheduler.handleAlarm({ 'once-2': async () => 'done' });
    const third = await scheduler.scheduleJob({
      jobId: 'once-3',
      intervalMs: 60_000,
      oneShot: true,
      startAtMs: nowMs,
    });
    assert.equal(third.ok, true);
    assert.equal(scheduler.hasCompletedIdempotencyKey('keep-ttl-key'), true);
    assert.equal(scheduler.listJobs().length, 2);
  } finally {
    storage.close();
  }
});

test('createDoAlarmScheduler persists per-job estimates, reserves incrementally, and enforces remaining wall time', async () => {
  let nowMs = Date.parse('2026-12-29T10:00:00.000Z');
  const storage = createSqliteDoStorageHarness();
  try {
    // Incremental budget reservation: each job takes 20 app writes + ~18 ledger writes = 38 writes.
    // Two jobs together would need ~58+, so cap=50 runs the first job and defers the second cleanly.
    const incScheduler = createDoAlarmScheduler(storage, {
      now: () => nowMs,
      budget: {
        mode: 'sql',
        caps: { sqlRowsWrittenPerDay: 50 },
      },
    });
    await incScheduler.scheduleJob({
      jobId: 'a-first',
      intervalMs: 86_400_000,
      startAtMs: nowMs,
      estimatedSqlRowsWrittenPerAlarm: 20,
    });
    await incScheduler.scheduleJob({
      jobId: 'b-second',
      intervalMs: 86_400_000,
      startAtMs: nowMs,
      estimatedSqlRowsWrittenPerAlarm: 20,
    });
    assert.equal(incScheduler.getJob('a-first').estimatedSqlRowsWritten, 20);
    assert.equal(incScheduler.getJob('b-second').estimatedSqlRowsWritten, 20);

    const incRes = await incScheduler.handleAlarm({
      'a-first': async () => 'ran-first',
      'b-second': async () => 'should-defer',
    });
    assert.equal(incRes.executed.length, 1);
    assert.equal(incRes.executed[0].jobId, 'a-first');
    assert.equal(incRes.status, 429);
    assert.equal(incRes.reason, 'budget_exceeded');
    assert.equal(incRes.skipped[0].jobId, 'b-second');
    assert.equal(incRes.skipped[0].reason, 'budget_exceeded');
  } finally {
    storage.close();
  }

  // Wall-time remaining check stops starting a second job whose estimatedDurationMs > remainingWallMs.
  const wallStorage = createSqliteDoStorageHarness();
  try {
    let wallNow = Date.parse('2026-12-29T11:00:00.000Z');
    const wallScheduler = createDoAlarmScheduler(wallStorage, {
      now: () => wallNow,
      maxWallTimeMs: 2_000,
      budget: { mode: 'none' },
    });
    await wallScheduler.scheduleJob({
      jobId: 'w-first',
      intervalMs: 86_400_000,
      startAtMs: wallNow,
      estimatedDurationMsPerAlarm: 1_500,
    });
    await wallScheduler.scheduleJob({
      jobId: 'w-second',
      intervalMs: 86_400_000,
      startAtMs: wallNow,
      estimatedDurationMsPerAlarm: 1_500,
    });

    const contexts = [];
    const wallRes = await wallScheduler.handleAlarm({
      'w-first': async (ctx) => {
        contexts.push(ctx);
        wallNow += 1_500;
        return 'ok';
      },
      'w-second': async (ctx) => {
        contexts.push(ctx);
        return 'should-wait-next-alarm';
      },
    });
    assert.equal(wallRes.executed.length, 1);
    assert.equal(wallRes.executed[0].jobId, 'w-first');
    assert.equal(contexts[0].deadlineAtMs, Date.parse('2026-12-29T11:00:00.000Z') + 2_000);
    assert.equal(contexts[0].remainingWallMs, 2_000);
  } finally {
    wallStorage.close();
  }
});
