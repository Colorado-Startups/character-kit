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
});
