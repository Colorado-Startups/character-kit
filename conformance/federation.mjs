// SPDX-License-Identifier: Apache-2.0
// Conformance suite verifying A2A /.well-known/agent-card.json, SEP-2127 /mcp/server-card,
// HTTPS-only & PRC-blocked URLs, non-duplicating Worker boundaries, and PQ-6 ML-DSA-65 verification.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGENT_CARD_MEDIA_TYPE,
  AGENT_CARD_PATH,
  assertSafeFederationUrl,
  buildAgentCard,
  buildFederationJwks,
  buildServerCard,
  createFederationSigningKeyring,
  createFederationVerifier,
  createMcpWorkerHandler,
  createMlDsa65KeyEntryFromSeed,
  issueVerifiedMemberAssertionV1Legacy,
  issueVerifiedMemberAssertionV2,
  NON_DUPLICATING_DOMAIN_API_BOUNDARIES,
  normalizeCardFederation,
  normalizeEmbedContract,
  normalizeQuestHooks,
  SERVER_CARD_MEDIA_TYPE,
  VERIFIED_SESSION_HEADER,
} from '../packages/worker/index.mjs';

const DEFAULT_WORKER_DIR = fileURLToPath(new URL('../packages/worker', import.meta.url));
const DELETED_DUPLICATE_EDGE_FILES = Object.freeze(['gates.mjs', 'headers.mjs', 'mcp.mjs']);
const CFG_FACADE_FILES = Object.freeze(['agent-card.mjs', 'server-card.mjs', 'ai.mjs', 'mcp-apps.mjs', 'alarm-scheduler.mjs']);
const BLOCKED_PRC_TEST_URLS = Object.freeze([
  'https://deepseek.com/mcp',
  'https://moonshot.ai/mcp',
  'https://api.qcloud.com/mcp',
  'https://my-qwen.example.com/mcp',
  'https://example.cn/mcp',
]);

function stripTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function normalizePath(rawPath, fallback) {
  const clean = String(rawPath || fallback).trim() || fallback;
  return clean.startsWith('/') ? clean : `/${clean}`;
}

function flipLastBase64Char(token) {
  const parts = token.split('.');
  assert.ok(parts.length >= 3, 'token must have at least 3 segments');
  const sigIdx = parts.length - 1;
  const sig = parts[sigIdx];
  assert.ok(sig.length > 0, 'token signature segment must be non-empty');
  const last = sig.at(-1);
  const replacement = last === 'A' ? 'B' : 'A';
  parts[sigIdx] = `${sig.slice(0, -1)}${replacement}`;
  return parts.join('.');
}

function assertPublicOnlyJwks(jwks) {
  assert.ok(Array.isArray(jwks.keys) && jwks.keys.length > 0, 'JWKS must contain at least one key');
  for (const key of jwks.keys) {
    assert.equal(key.kty, 'AKP', 'PQ federation JWKS key must use kty AKP');
    assert.equal(key.alg, 'ML-DSA-65', 'PQ federation JWKS key must use alg ML-DSA-65');
    assert.equal('priv' in key, false, 'JWKS must never leak private field priv');
    assert.equal('d' in key, false, 'JWKS must never leak private field d');
  }
}

/**
 * Verifies that `packages/worker/` stays a non-duplicating facade over
 * `@colorado-startups/cloudflare-free-tier-guard` and
 * `@colorado-startups/post-quantum-encrypted-logins` with zero domain API modules.
 */
export function assertNonDuplicatingWorkerBoundaries(options = {}) {
  const workerDir = resolve(options.workerDir || DEFAULT_WORKER_DIR);
  const checks = [];

  for (const deletedFile of DELETED_DUPLICATE_EDGE_FILES) {
    assert.equal(
      existsSync(join(workerDir, deletedFile)),
      false,
      `duplicated edge module must stay deleted: packages/worker/${deletedFile}`,
    );
  }
  checks.push('boundary:deleted-duplicate-edge-files');

  for (const facadeFile of CFG_FACADE_FILES) {
    const filePath = join(workerDir, facadeFile);
    assert.equal(existsSync(filePath), true, `expected facade module to exist: packages/worker/${facadeFile}`);
    const source = readFileSync(filePath, 'utf8');
    assert.match(
      source,
      /@colorado-startups\/cloudflare-free-tier-guard\//,
      `packages/worker/${facadeFile} must import from @colorado-startups/cloudflare-free-tier-guard`,
    );
    assert.equal(/from\s+['"]node:/.test(source), false, `packages/worker/${facadeFile} must not import node:*`);
    assert.equal(source.includes('structuredClone'), false, `packages/worker/${facadeFile} must not use structuredClone`);
  }
  checks.push('boundary:cfg-facades-pure-web-standards');

  const federationPath = join(workerDir, 'federation.mjs');
  assert.equal(existsSync(federationPath), true, 'expected packages/worker/federation.mjs to exist');
  const federationSource = readFileSync(federationPath, 'utf8');
  assert.match(
    federationSource,
    /@colorado-startups\/post-quantum-encrypted-logins\/federation/,
    'packages/worker/federation.mjs must import from @colorado-startups/post-quantum-encrypted-logins/federation',
  );
  assert.match(
    federationSource,
    /@colorado-startups\/cloudflare-free-tier-guard\/edge/,
    'packages/worker/federation.mjs must import from @colorado-startups/cloudflare-free-tier-guard/edge',
  );
  assert.equal(/from\s+['"]node:/.test(federationSource), false, 'packages/worker/federation.mjs must not import node:*');
  assert.equal(federationSource.includes('structuredClone'), false, 'packages/worker/federation.mjs must not use structuredClone');
  assert.equal(
    /crypto\.subtle\.(sign|verify)/.test(federationSource),
    false,
    'packages/worker/federation.mjs must delegate signing/verification to PQ-6, not re-implement crypto.subtle.sign/verify',
  );
  checks.push('boundary:federation-delegates-to-pq6');

  const entries = readdirSync(workerDir);
  for (const domain of NON_DUPLICATING_DOMAIN_API_BOUNDARIES) {
    const singular = domain.endsWith('ies') ? `${domain.slice(0, -3)}y` : domain.slice(0, -1);
    for (const file of entries) {
      const lower = file.toLowerCase();
      assert.equal(
        lower.startsWith(`${domain}.`) || lower.startsWith(`${singular}.`),
        false,
        `domain API module must not live inside packages/worker/: ${file}`,
      );
    }
  }
  checks.push('boundary:no-domain-api-modules');

  return { passed: true, checks };
}

async function fetchAndVerifyCard(handler, url, expectedMediaType, label) {
  const res = await handler(new Request(url));
  assert.ok(res, `${label} handler returned null for ${url}`);
  assert.equal(res.status, 200, `${label} must return HTTP 200`);
  assert.equal(res.headers.get('content-type'), expectedMediaType, `${label} content-type mismatch`);
  assert.equal(res.headers.get('access-control-allow-origin'), '*', `${label} must emit CORS *`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${label} must emit nosniff`);
  const etag = res.headers.get('etag');
  assert.ok(etag, `${label} must emit ETag`);
  const doc = await res.json();

  const cond = await handler(new Request(url, { headers: { 'if-none-match': etag } }));
  assert.equal(cond?.status, 304, `${label} must return 304 on matching If-None-Match`);

  const preflight = await handler(new Request(url, { method: 'OPTIONS' }));
  assert.equal(preflight?.status, 204, `${label} must return 204 on OPTIONS`);

  const methodDenied = await handler(new Request(url, { method: 'POST' }));
  assert.equal(methodDenied?.status, 405, `${label} must return 405 on POST`);

  return doc;
}

async function runEphemeralMlDsa65Checks() {
  const issuer = 'https://auth.example.com';
  const audience = 'https://character.example.workers.dev';
  const jwksUrl = `${issuer}/.well-known/jwks.json`;
  const baseNow = 1_800_000_000;

  const key1 = await createMlDsa65KeyEntryFromSeed('kid-1', new Uint8Array(32).fill(0x11));
  const key2 = await createMlDsa65KeyEntryFromSeed('kid-2', new Uint8Array(32).fill(0x22));
  const hmacKey = { kid: 'legacy-1', secret: new Uint8Array(32).fill(0x33) };

  let activeJwks = await buildFederationJwks({ mlDsa65Keys: [key1] });
  assertPublicOnlyJwks(activeJwks);

  let jwksFetches = 0;
  let nowMs = baseNow * 1000;
  const verifier = createFederationVerifier({
    issuer,
    audience,
    jwksUrl,
    minRefreshIntervalMs: 1_000,
    nowMs: () => nowMs,
    nowSeconds: () => Math.floor(nowMs / 1000),
    hmacV1Keys: [hmacKey],
    fetchImpl: async (url) => {
      assert.equal(String(url), jwksUrl);
      jwksFetches += 1;
      return new Response(JSON.stringify(activeJwks), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const validToken = await issueVerifiedMemberAssertionV2(
    {
      sub: 'member-1',
      iss: issuer,
      aud: audience,
      emailVerified: true,
      scopes: ['openid', 'quest:write'],
    },
    { kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: baseNow, ttlSeconds: 300 },
  );

  const validRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: validToken },
    }),
  );
  assert.equal(validRes.ok, true, 'valid ML-DSA-65 v2 assertion must pass');
  assert.equal(validRes.algorithm, 'ML-DSA-65');
  assert.equal(validRes.version, 'v2');
  assert.equal(validRes.kid, 'kid-1');

  const tamperedRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: flipLastBase64Char(validToken) },
    }),
  );
  assert.equal(tamperedRes.ok, false);
  assert.equal(tamperedRes.code, 'INVALID_SIGNATURE');
  assert.equal(tamperedRes.response.status, 401);

  const wrongAudToken = await issueVerifiedMemberAssertionV2(
    { sub: 'member-1', iss: issuer, aud: 'https://other.example.workers.dev', emailVerified: true },
    { kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: baseNow, ttlSeconds: 300 },
  );
  const wrongAudRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: wrongAudToken },
    }),
  );
  assert.equal(wrongAudRes.ok, false);
  assert.equal(wrongAudRes.code, 'AUDIENCE_MISMATCH');
  assert.equal(wrongAudRes.response.status, 403);

  const wrongIssToken = await issueVerifiedMemberAssertionV2(
    { sub: 'member-1', iss: 'https://evil.example.com', aud: audience, emailVerified: true },
    { kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: baseNow, ttlSeconds: 300 },
  );
  const wrongIssRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: wrongIssToken },
    }),
  );
  assert.equal(wrongIssRes.ok, false);
  assert.equal(wrongIssRes.code, 'ISSUER_MISMATCH');
  assert.equal(wrongIssRes.response.status, 401);

  const expiredToken = await issueVerifiedMemberAssertionV2(
    { sub: 'member-1', iss: issuer, aud: audience, emailVerified: true },
    { kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: baseNow - 600, ttlSeconds: 60 },
  );
  const expiredRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: expiredToken },
    }),
  );
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.code, 'TOKEN_EXPIRED');
  assert.equal(expiredRes.response.status, 401);

  const unverifiedToken = await issueVerifiedMemberAssertionV2(
    { sub: 'member-1', iss: issuer, aud: audience, emailVerified: false },
    { kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: baseNow, ttlSeconds: 300, requireEmailVerified: false },
  );
  const unverifiedRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: unverifiedToken },
    }),
  );
  assert.equal(unverifiedRes.ok, false);
  assert.equal(unverifiedRes.code, 'EMAIL_NOT_VERIFIED');
  assert.equal(unverifiedRes.response.status, 403);

  const legacyToken = await issueVerifiedMemberAssertionV1Legacy(
    { sub: 'member-1', iss: issuer, aud: audience, emailVerified: true },
    hmacKey,
    { nowSeconds: baseNow, ttlSeconds: 300 },
  );
  const legacyRes = await verifier.requireMember(
    new Request(`${audience}/api/action`, {
      headers: { [VERIFIED_SESSION_HEADER]: legacyToken },
    }),
  );
  assert.equal(legacyRes.ok, false);
  assert.equal(legacyRes.code, 'V1_DISABLED');
  assert.equal(legacyRes.response.status, 401);

  // Rotate JWKS to include kid-2 and advance clock past minRefreshIntervalMs.
  const fetchesBeforeRotation = jwksFetches;
  activeJwks = await buildFederationJwks({ mlDsa65Keys: [key1, key2] });
  assertPublicOnlyJwks(activeJwks);
  nowMs += 2_000;
  const rotatedToken = await issueVerifiedMemberAssertionV2(
    { sub: 'member-2', iss: issuer, aud: audience, emailVerified: true },
    { kid: key2.kid, privateKey: key2.privateKey },
    { nowSeconds: Math.floor(nowMs / 1000), ttlSeconds: 300 },
  );
  const rotatedRes = await verifier.verifyAssertion(rotatedToken);
  assert.equal(rotatedRes.ok, true, 'remote JWKS auto-refresh must accept rotated kid-2');
  assert.equal(rotatedRes.kid, 'kid-2');
  assert.ok(jwksFetches > fetchesBeforeRotation, 'UNKNOWN_KID must trigger remote JWKS refresh');

  // Verify toAuthGateVerifyToken() integrates with createMcpWorkerHandler.
  const mcpHandler = createMcpWorkerHandler({
    server: { name: 'fed-conformance', version: '1.0.0' },
    tools: [
      {
        name: 'whoami',
        description: 'Return verified federation subject.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'Who Am I', readOnlyHint: true },
        handler: async (_args, ctx) => ({ sub: ctx.auth.principal.sub }),
      },
    ],
    rateLimit: false,
    auth: {
      mode: 'oauth',
      authorizationServers: [issuer],
      verifyToken: verifier.toAuthGateVerifyToken(),
    },
  });

  const unauthMcp = await mcpHandler(
    new Request(`${audience}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
    }),
  );
  assert.equal(unauthMcp.status, 401);

  const authMcp = await mcpHandler(
    new Request(`${audience}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${rotatedToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
    }),
  );
  assert.equal(authMcp.status, 200);
  const mcpBody = await authMcp.json();
  assert.deepEqual(mcpBody.result.structuredContent, { sub: 'member-2' });

  // Also sanity-check static keyring factory compatibility.
  const staticKeyring = createFederationSigningKeyring({ active: key1 });
  const staticVerifier = createFederationVerifier({ issuer, audience, keyring: staticKeyring });
  assert.equal((await staticVerifier.verifyAssertion(validToken, { nowSeconds: baseNow })).ok, true);
}

/**
 * Runs federation conformance checks covering A2A agent-card.json, SEP-2127 server-card,
 * cross-card parity, HTTPS-only & PRC-blocked enforcement, non-duplicating boundaries,
 * and PQ-6 ML-DSA-65 token verification.
 */
export async function runFederationConformance(options = {}) {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new TypeError('runFederationConformance expects an options object');
  }

  const baseUrl = stripTrailingSlashes(String(options.baseUrl || 'https://example.workers.dev').trim() || 'https://example.workers.dev');
  const agentCardPath = normalizePath(options.agentCardPath, AGENT_CARD_PATH);
  const serverCardPath = normalizePath(options.serverCardPath, '/mcp/server-card');
  const agentCardHandler = options.agentCardHandler ?? options.handler;
  const serverCardHandler = options.serverCardHandler ?? options.handler;
  const checks = [];

  // 1. Non-duplicating boundary checks.
  const boundaryResult = assertNonDuplicatingWorkerBoundaries({ workerDir: options.workerDir });
  checks.push(...boundaryResult.checks);

  // 2. HTTPS-only and PRC-blocked negative checks.
  for (const badUrl of ['http://insecure.example.com/mcp', 'https://user:pass@example.com/mcp', ...BLOCKED_PRC_TEST_URLS]) {
    assert.throws(() => assertSafeFederationUrl(badUrl, 'test.url'), TypeError);
    assert.throws(
      () =>
        buildAgentCard({
          slug: 'demo',
          name: 'Demo',
          role: 'Role',
          description: 'Desc',
          mcpUrl: badUrl,
        }),
      TypeError,
    );
    assert.throws(
      () =>
        buildServerCard({
          name: 'io.github.Colorado-Startups/demo',
          title: 'Demo',
          description: 'Desc',
          version: '1.0.0',
          remoteUrl: badUrl,
        }),
      TypeError,
    );
  }
  checks.push('security:https-only-and-prc-blocked');

  // 3. A2A Agent Card validation.
  let agentCard;
  if (typeof agentCardHandler === 'function') {
    agentCard = await fetchAndVerifyCard(
      agentCardHandler,
      `${baseUrl}${agentCardPath}`,
      AGENT_CARD_MEDIA_TYPE,
      'agent-card',
    );
    assert.equal(agentCard.schemaVersion, 'a2a/1.0', 'agent-card must declare schemaVersion a2a/1.0');
    assertSafeFederationUrl(agentCard.url, 'agentCard.url');
    assertSafeFederationUrl(agentCard.mcpUrl, 'agentCard.mcpUrl');
    if (agentCard.iconUrl !== undefined) assertSafeFederationUrl(agentCard.iconUrl, 'agentCard.iconUrl');
    if (agentCard.avatarUrl !== undefined) assertSafeFederationUrl(agentCard.avatarUrl, 'agentCard.avatarUrl');
    if (agentCard.serverCardUrl !== undefined) assertSafeFederationUrl(agentCard.serverCardUrl, 'agentCard.serverCardUrl');
    assert.ok(Array.isArray(agentCard.supportedInterfaces) && agentCard.supportedInterfaces.length > 0);
    for (let i = 0; i < agentCard.supportedInterfaces.length; i += 1) {
      assertSafeFederationUrl(agentCard.supportedInterfaces[i].url, `agentCard.supportedInterfaces[${i}].url`);
    }
    if (options.requireEmbed) assert.ok(agentCard.embed, 'agent-card missing required embed contract');
    if (options.requireQuestHooks) assert.ok(agentCard.questHooks, 'agent-card missing required questHooks metadata');
    if (options.requireFederation) assert.ok(agentCard.federation, 'agent-card missing required federation metadata');
    if (agentCard.embed !== undefined) normalizeEmbedContract(agentCard.embed, 'agentCard.embed');
    if (agentCard.questHooks !== undefined) normalizeQuestHooks(agentCard.questHooks, 'agentCard.questHooks');
    if (agentCard.federation !== undefined) normalizeCardFederation(agentCard.federation, 'agentCard.federation');
    checks.push('a2a:agent-card');
  }

  // 4. SEP-2127 Server Card validation.
  let serverCard;
  if (typeof serverCardHandler === 'function') {
    serverCard = await fetchAndVerifyCard(
      serverCardHandler,
      `${baseUrl}${serverCardPath}`,
      SERVER_CARD_MEDIA_TYPE,
      'server-card',
    );
    assert.ok(Array.isArray(serverCard.remotes) && serverCard.remotes.length > 0, 'server-card missing remotes');
    for (let i = 0; i < serverCard.remotes.length; i += 1) {
      assertSafeFederationUrl(serverCard.remotes[i].url, `serverCard.remotes[${i}].url`);
    }
    if (serverCard.agentCardUrl !== undefined) assertSafeFederationUrl(serverCard.agentCardUrl, 'serverCard.agentCardUrl');
    if (options.requireEmbed) assert.ok(serverCard.embed, 'server-card missing required embed contract');
    if (options.requireQuestHooks) assert.ok(serverCard.questHooks, 'server-card missing required questHooks metadata');
    if (options.requireFederation) assert.ok(serverCard.federation, 'server-card missing required federation metadata');
    if (serverCard.embed !== undefined) normalizeEmbedContract(serverCard.embed, 'serverCard.embed');
    if (serverCard.questHooks !== undefined) normalizeQuestHooks(serverCard.questHooks, 'serverCard.questHooks');
    if (serverCard.federation !== undefined) normalizeCardFederation(serverCard.federation, 'serverCard.federation');
    checks.push('sep2127:server-card');
  }

  // 5. Cross-card parity verification.
  if (agentCard && serverCard) {
    const expectedAgentCardUrl = `${baseUrl}${agentCardPath}`;
    const expectedServerCardUrl = `${baseUrl}${serverCardPath}`;
    if (!options.skipRemoteParity) {
      const remoteUrls = serverCard.remotes.map((r) => r.url);
      assert.ok(
        remoteUrls.includes(agentCard.mcpUrl),
        `server-card remotes (${remoteUrls.join(', ')}) must include agent-card mcpUrl (${agentCard.mcpUrl})`,
      );
    }
    if (agentCard.serverCardUrl !== undefined) {
      assert.equal(
        stripTrailingSlashes(agentCard.serverCardUrl),
        stripTrailingSlashes(expectedServerCardUrl),
        'cross-card agentCard.serverCardUrl mismatch',
      );
    }
    if (serverCard.agentCardUrl !== undefined) {
      assert.equal(
        stripTrailingSlashes(serverCard.agentCardUrl),
        stripTrailingSlashes(expectedAgentCardUrl),
        'cross-card serverCard.agentCardUrl mismatch',
      );
    }
    if (agentCard.federation && serverCard.federation) {
      assert.equal(agentCard.federation.issuer, serverCard.federation.issuer, 'cross-card federation.issuer mismatch');
      assert.equal(agentCard.federation.jwksUrl, serverCard.federation.jwksUrl, 'cross-card federation.jwksUrl mismatch');
      assert.equal(agentCard.federation.audience, serverCard.federation.audience, 'cross-card federation.audience mismatch');
      assert.equal(
        agentCard.federation.verifiedSessionHeader.toLowerCase(),
        serverCard.federation.verifiedSessionHeader.toLowerCase(),
        'cross-card federation.verifiedSessionHeader mismatch',
      );
    }
    if (agentCard.embed && serverCard.embed) {
      const agentSections = agentCard.embed.sections.map((s) => `${s.id}:${s.url}`);
      const serverSections = serverCard.embed.sections.map((s) => `${s.id}:${s.url}`);
      assert.deepEqual(agentSections, serverSections, 'cross-card embed sections mismatch');
      if (agentCard.embed.verifiedSessionHeader !== undefined || serverCard.embed.verifiedSessionHeader !== undefined) {
        assert.equal(
          String(agentCard.embed.verifiedSessionHeader || '').toLowerCase(),
          String(serverCard.embed.verifiedSessionHeader || '').toLowerCase(),
          'cross-card embed.verifiedSessionHeader mismatch',
        );
      }
    }
    if (agentCard.questHooks && serverCard.questHooks) {
      assert.equal(
        agentCard.questHooks.evidenceIssuer,
        serverCard.questHooks.evidenceIssuer,
        'cross-card questHooks.evidenceIssuer mismatch',
      );
      assert.deepEqual(
        agentCard.questHooks.verificationModes,
        serverCard.questHooks.verificationModes,
        'cross-card questHooks.verificationModes mismatch',
      );
    }
    checks.push('federation:cross-card-parity');
  }

  // 6. ML-DSA-65 token verification checks.
  if (!options.skipMlDsa65) {
    await runEphemeralMlDsa65Checks();
    checks.push('pq6:ml-dsa-65-verification');
  }

  if (options.verifier) {
    if (options.validToken) {
      const okRes = await options.verifier.verifyAssertion(options.validToken);
      assert.equal(okRes.ok, true, 'caller validToken must verify');
      assert.equal(okRes.algorithm, 'ML-DSA-65', 'caller validToken must use ML-DSA-65');
    }
    if (options.tamperedToken) {
      const badRes = await options.verifier.verifyAssertion(options.tamperedToken);
      assert.equal(badRes.ok, false, 'caller tamperedToken must fail verification');
    }
    if (options.wrongAudienceToken) {
      const audRes = await options.verifier.verifyAssertion(options.wrongAudienceToken);
      assert.equal(audRes.ok, false, 'caller wrongAudienceToken must fail verification');
      assert.equal(audRes.code, 'AUDIENCE_MISMATCH', 'caller wrongAudienceToken must fail with AUDIENCE_MISMATCH');
    }
    if (options.validToken || options.tamperedToken || options.wrongAudienceToken) {
      checks.push('pq6:caller-verifier');
    }
  }

  return {
    passed: true,
    checks,
    ...(agentCard ? { agentCard } : {}),
    ...(serverCard ? { serverCard } : {}),
  };
}
