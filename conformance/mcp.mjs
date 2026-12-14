// SPDX-License-Identifier: Apache-2.0
// Deterministic MCP protocol conformance and Workers CPU budget suite for @colorado-startups/character-kit.

import assert from 'node:assert/strict';

export const DEFAULT_CONFORMANCE_LIMITS = Object.freeze({
  iterations: 50,
  maxMeanCpuMs: 5,
  maxP95CpuMs: 10,
  maxMeanWallMs: 10,
  maxBodyBytes: 1024 * 1024,
});

function buildRpcRequest(url, body, headers = {}) {
  return new Request(url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function assertRpcSuccess(handler, url, body, headers) {
  const res = await handler(buildRpcRequest(url, body, headers));
  assert.equal(res.status, 200, `expected 200 for ${body.method}, got ${res.status}`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const payload = await res.json();
  assert.equal(payload.jsonrpc, '2.0');
  assert.equal(payload.id, body.id);
  assert.ok(payload.result && !payload.error, `unexpected JSON-RPC error on ${body.method}: ${JSON.stringify(payload.error)}`);
  return payload.result;
}

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

export async function runMcpConformance(handler, options = {}) {
  if (typeof handler !== 'function') {
    throw new TypeError('runMcpConformance expects a Web Standards fetch handler function');
  }
  const baseUrl = stripTrailingSlashes(String(options.baseUrl || 'https://example.workers.dev').trim() || 'https://example.workers.dev');
  const baseOrigin = new URL(baseUrl).origin;
  const rawMcpPath = String(options.mcpPath || '/mcp').trim() || '/mcp';
  const mcpPath = rawMcpPath.startsWith('/') ? rawMcpPath : `/${rawMcpPath}`;
  const endpoint = `${baseUrl}${mcpPath}`;
  const authMode = options.authMode || 'none';
  if (authMode !== 'none' && authMode !== 'bearer' && authMode !== 'oauth') {
    throw new TypeError(`Invalid authMode: ${authMode}`);
  }
  const authHeaders = options.bearerToken ? { authorization: `Bearer ${options.bearerToken}` } : {};
  const limits = { ...DEFAULT_CONFORMANCE_LIMITS, ...(options.limits || {}) };
  if (!Number.isInteger(limits.iterations) || limits.iterations < 1) {
    throw new TypeError(`limits.iterations must be a positive integer: ${limits.iterations}`);
  }
  const checks = [];

  // 1. Auth gate enforcement & OAuth metadata discovery
  if (authMode === 'bearer' || authMode === 'oauth') {
    const unauth = await handler(buildRpcRequest(endpoint, { jsonrpc: '2.0', id: 'auth-1', method: 'tools/list' }));
    assert.equal(unauth.status, 401, `authMode=${authMode} must reject unauthenticated POST with 401`);
    assert.ok(unauth.headers.get('www-authenticate'), '401 response must include WWW-Authenticate');
    checks.push(`auth:${authMode}:reject-401`);
  }

  const prm = await handler(new Request(`${baseUrl}/.well-known/oauth-protected-resource`));
  if (authMode === 'oauth') {
    assert.equal(prm.status, 200, 'oauth mode must serve /.well-known/oauth-protected-resource');
    const prmJson = await prm.json();
    assert.equal(prmJson.resource, endpoint);
    assert.ok(Array.isArray(prmJson.authorization_servers) && prmJson.authorization_servers.length > 0);
    let hasSameOriginAs = false;
    for (const issuer of prmJson.authorization_servers) {
      assert.ok(typeof issuer === 'string' && !issuer.includes('?') && !issuer.includes('#'), `RFC 8414 prohibits query/fragment in OAuth issuer URL: ${issuer}`);
      const parsedIssuer = new URL(issuer);
      assert.equal(parsedIssuer.protocol, 'https:', `authorization_servers entry must use https://: ${issuer}`);
      assert.equal(parsedIssuer.search, '', `OAuth issuer must not include search query: ${issuer}`);
      assert.equal(parsedIssuer.hash, '', `OAuth issuer must not include hash fragment: ${issuer}`);
      if (parsedIssuer.origin === baseOrigin) {
        hasSameOriginAs = true;
      }
    }
    if (hasSameOriginAs) {
      const asRes = await handler(new Request(`${baseUrl}/.well-known/oauth-authorization-server`));
      assert.equal(asRes.status, 200, 'oauth mode with local issuer must serve /.well-known/oauth-authorization-server');
      const asJson = await asRes.json();
      assert.ok(asJson.issuer && asJson.authorization_endpoint && asJson.token_endpoint);
      checks.push('oauth:prm-and-local-as-metadata');
    } else {
      checks.push('oauth:prm-external-as');
    }
  } else {
    assert.equal(prm.status, 404, `authMode=${authMode} must not expose OAuth PRM metadata`);
    checks.push(`auth:${authMode}:no-prm-leak`);
  }

  // 2. Initialize negotiation across supported protocol versions
  for (const version of ['2025-11-25', '2025-03-26']) {
    const init = await assertRpcSuccess(
      handler,
      endpoint,
      {
        jsonrpc: '2.0',
        id: `init-${version}`,
        method: 'initialize',
        params: {
          protocolVersion: version,
          capabilities: {},
          clientInfo: { name: 'character-kit-conformance', version: '1.0.0' },
        },
      },
      authHeaders,
    );
    assert.equal(init.protocolVersion, version);
    assert.ok(init.serverInfo?.name && init.serverInfo?.version, 'initialize must return serverInfo.name and version');
    assert.ok(init.capabilities && typeof init.capabilities === 'object');
  }
  checks.push('mcp:initialize');

  // 3. Tools/list completeness + mandatory annotations.title (OpenAI Apps / MCP check)
  const listed = await assertRpcSuccess(
    handler,
    endpoint,
    { jsonrpc: '2.0', id: 'list-1', method: 'tools/list' },
    authHeaders,
  );
  assert.ok(Array.isArray(listed.tools) && listed.tools.length > 0, 'tools/list must return at least one tool');
  const names = new Set();
  for (const tool of listed.tools) {
    assert.ok(typeof tool.name === 'string' && tool.name.length > 0, 'tool missing name');
    assert.ok(typeof tool.description === 'string' && tool.description.length > 0, `tool ${tool.name} missing description`);
    assert.ok(tool.inputSchema && typeof tool.inputSchema === 'object', `tool ${tool.name} missing inputSchema`);
    assert.ok(
      typeof tool.annotations?.title === 'string' && tool.annotations.title.trim().length > 0,
      `tool ${tool.name} missing required non-empty annotations.title`,
    );
    names.add(tool.name);
  }
  if (Array.isArray(options.expectedTools)) {
    for (const expected of options.expectedTools) {
      assert.ok(names.has(expected), `expected tool missing from tools/list: ${expected}`);
    }
  }
  checks.push('mcp:tools-list-annotations-title');

  // 4. Optional sample tools/call execution check
  if (options.sampleToolCall) {
    const callResult = await assertRpcSuccess(
      handler,
      endpoint,
      {
        jsonrpc: '2.0',
        id: 'call-sample',
        method: 'tools/call',
        params: {
          name: options.sampleToolCall.name,
          arguments: options.sampleToolCall.arguments || {},
        },
      },
      authHeaders,
    );
    assert.ok(Array.isArray(callResult.content), 'tools/call result must contain content array');
    assert.notEqual(callResult.isError, true, 'sample tools/call must succeed');
    checks.push(`mcp:tools-call:${options.sampleToolCall.name}`);
  }

  // 5. Negative JSON-RPC (-32700, -32600, -32601, -32602), SSE GET 405, and bounded body 413 checks
  const parseErr = await handler(buildRpcRequest(endpoint, '{broken', authHeaders));
  assert.equal(parseErr.status, 400);
  assert.equal((await parseErr.json()).error?.code, -32700);

  const invalidReq = await handler(buildRpcRequest(
    endpoint,
    { jsonrpc: '1.0', id: 'bad-ver', method: 'tools/list' },
    authHeaders,
  ));
  assert.equal(invalidReq.status, 400);
  assert.equal((await invalidReq.json()).error?.code, -32600);

  const badMethod = await handler(buildRpcRequest(
    endpoint,
    { jsonrpc: '2.0', id: 'bad-method', method: 'nonexistent/method' },
    authHeaders,
  ));
  assert.equal((await badMethod.json()).error?.code, -32601);

  const unknownTool = await handler(buildRpcRequest(
    endpoint,
    { jsonrpc: '2.0', id: 'bad-tool', method: 'tools/call', params: { name: '__missing_tool__', arguments: {} } },
    authHeaders,
  ));
  assert.equal((await unknownTool.json()).error?.code, -32602);

  const sseRes = await handler(new Request(endpoint, {
    method: 'GET',
    headers: { accept: 'text/event-stream', ...authHeaders },
  }));
  assert.equal(sseRes.status, 405, 'GET with Accept: text/event-stream must return 405 when SSE is unsupported');

  const bigPayload = 'x'.repeat(limits.maxBodyBytes + 32);
  const tooLarge = await handler(buildRpcRequest(endpoint, bigPayload, authHeaders));
  assert.equal(tooLarge.status, 413, 'oversized payload must fail closed with 413');
  checks.push('mcp:errors-sse405-body413');

  // 6. Optional SEP-2127 Server Card handler check
  if (typeof options.serverCardHandler === 'function') {
    const baseCardPath = mcpPath.length > 1 ? stripTrailingSlashes(mcpPath) : '';
    const cardPath = options.serverCardPath || `${baseCardPath}/server-card`;
    const cardRes = await options.serverCardHandler(new Request(`${baseUrl}${cardPath}`));
    assert.equal(cardRes?.status, 200);
    assert.equal(cardRes?.headers.get('access-control-allow-origin'), '*');
    const etag = cardRes?.headers.get('etag');
    assert.ok(etag, 'SEP-2127 server card must emit ETag');
    const cond = await options.serverCardHandler(new Request(`${baseUrl}${cardPath}`, { headers: { 'if-none-match': etag } }));
    assert.equal(cond?.status, 304);
    checks.push('sep2127:server-card');
  }

  // 7. Deterministic Workers CPU & wall budget check
  const benchBody = options.sampleToolCall
    ? { jsonrpc: '2.0', id: 'bench', method: 'tools/call', params: { name: options.sampleToolCall.name, arguments: options.sampleToolCall.arguments || {} } }
    : { jsonrpc: '2.0', id: 'bench', method: 'tools/list' };

  for (let w = 0; w < 10; w += 1) {
    const warmRes = await handler(buildRpcRequest(endpoint, { ...benchBody, id: `warm-${w}` }, authHeaders));
    assert.equal(warmRes.status, 200);
    await warmRes.arrayBuffer();
  }
  const benchRequests = Array.from({ length: limits.iterations }, (_, i) => buildRpcRequest(
    endpoint,
    { ...benchBody, id: `bench-${i}` },
    authHeaders,
  ));
  const cpuTimes = [];
  const wallTimes = [];
  for (let i = 0; i < limits.iterations; i += 1) {
    const req = benchRequests[i];
    const startWall = performance.now();
    const startCpu = process.cpuUsage();
    const res = await handler(req);
    await res.arrayBuffer();
    const deltaCpu = process.cpuUsage(startCpu);
    wallTimes.push(performance.now() - startWall);
    cpuTimes.push((deltaCpu.user + deltaCpu.system) / 1000);
    assert.equal(res.status, 200);
  }
  cpuTimes.sort((a, b) => a - b);
  wallTimes.sort((a, b) => a - b);
  const p95Idx = Math.min(cpuTimes.length - 1, Math.floor(cpuTimes.length * 0.94));
  const meanCpuMs = cpuTimes.reduce((s, t) => s + t, 0) / cpuTimes.length;
  const p95CpuMs = cpuTimes[p95Idx];
  const meanWallMs = wallTimes.reduce((s, t) => s + t, 0) / wallTimes.length;
  const p95WallMs = wallTimes[p95Idx];

  assert.ok(meanCpuMs < limits.maxMeanCpuMs, `mean CPU ${meanCpuMs.toFixed(3)} ms exceeded ${limits.maxMeanCpuMs} ms`);
  assert.ok(p95CpuMs < limits.maxP95CpuMs, `p95 CPU ${p95CpuMs.toFixed(3)} ms exceeded ${limits.maxP95CpuMs} ms`);
  assert.ok(meanWallMs < limits.maxMeanWallMs, `mean wall ${meanWallMs.toFixed(3)} ms exceeded ${limits.maxMeanWallMs} ms`);
  checks.push('perf:workers-cpu-budget');

  return {
    passed: true,
    checks,
    timing: {
      iterations: limits.iterations,
      meanCpuMs,
      p95CpuMs,
      meanWallMs,
      p95WallMs,
    },
  };
}
