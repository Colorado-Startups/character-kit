// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AGENT_CARD_MEDIA_TYPE,
  AGENT_CARD_PATH,
  assertSafeFederationUrl,
  buildAgentCard,
  buildFederationJwks,
  buildServerCard,
  createAgentCardHandler,
  createFederationSigningKeyring,
  createFederationVerifier,
  createMcpWorkerHandler,
  createMlDsa65KeyEntryFromSeed,
  createServerCardHandler,
  EMBED_CONTRACT_VERSION,
  FEDERATION_CONTRACT_VERSION,
  issueVerifiedMemberAssertionV1Legacy,
  issueVerifiedMemberAssertionV2,
  normalizeCardFederation,
  normalizeEmbedContract,
  normalizeQuestHooks,
  QUEST_HOOK_CONTRACT_VERSION,
  SERVER_CARD_MEDIA_TYPE,
  signFederationIdToken,
  VERIFIED_SESSION_HEADER,
} from './index.mjs';

const BASE = 'https://companion.example.workers.dev';
const ISSUER = 'https://auth.example.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
const NOW = 1_800_000_000;

test('assertSafeFederationUrl enforces HTTPS-only, originOnly, forbidQueryAndHash, and PRC blocklist', () => {
  assert.equal(assertSafeFederationUrl(`${BASE}/api/x`), `${BASE}/api/x`);
  assert.equal(
    assertSafeFederationUrl('https://parent.example.com/', 'embed.parent', { originOnly: true }),
    'https://parent.example.com',
  );
  assert.throws(() => assertSafeFederationUrl('http://127.0.0.1:8787/jwks'), TypeError);
  assert.throws(() => assertSafeFederationUrl('http://example.com/jwks'), TypeError);
  assert.throws(() => assertSafeFederationUrl('https://user:pass@example.com/jwks'), TypeError);
  assert.throws(
    () => assertSafeFederationUrl('https://auth.example.com?tenant=1', 'issuer', { forbidQueryAndHash: true }),
    TypeError,
  );
  assert.throws(
    () => assertSafeFederationUrl('https://auth.example.com#frag', 'issuer', { forbidQueryAndHash: true }),
    TypeError,
  );
  assert.throws(
    () => assertSafeFederationUrl('https://parent.example.com/subpath', 'embed.parent', { originOnly: true }),
    TypeError,
  );
  for (const blocked of [
    'https://deepseek.com/a',
    'https://api.qcloud.com/a',
    'https://zhipuai.com/a',
    'https://my-qwen.example.com/a',
    'https://site.cn/a',
  ]) {
    assert.throws(() => assertSafeFederationUrl(blocked), TypeError);
  }
});

test('normalizeEmbedContract validates sections, immutability, sandbox escapes, origin-only parents, and prototype keys', () => {
  const normalized = normalizeEmbedContract({
    sections: [
      {
        id: 'Quest-Panel',
        title: 'Quest Panel',
        slot: 'Main-Slot',
        url: `${BASE}/embed/quests`,
        auth: 'verified-session',
        sandbox: ['allow-scripts', 'allow-forms'],
        aspectRatio: '16/9',
        minHeightPx: 240,
      },
    ],
    allowedParents: ['https://webseidon.example.workers.dev/', 'https://webseidon.example.workers.dev'],
  });
  assert.equal(Object.isFrozen(normalized), true);
  assert.equal(Object.isFrozen(normalized.sections), true);
  assert.equal(Object.isFrozen(normalized.sections[0]), true);
  assert.equal(normalized.contractVersion, EMBED_CONTRACT_VERSION);
  assert.equal(normalized.sections[0].id, 'quest-panel');
  assert.equal(normalized.sections[0].slot, 'main-slot');
  assert.equal(normalized.sections[0].mode, 'iframe');
  assert.equal(normalized.verifiedSessionHeader, VERIFIED_SESSION_HEADER);
  assert.deepEqual(normalized.allowedParents, ['https://webseidon.example.workers.dev']);

  // Combining allow-scripts and allow-same-origin must fail closed.
  assert.throws(
    () =>
      normalizeEmbedContract({
        sections: [
          {
            id: 'unsafe',
            title: 'Unsafe',
            slot: 'main',
            url: `${BASE}/embed/unsafe`,
            sandbox: ['allow-scripts', 'allow-same-origin'],
          },
        ],
      }),
    /allow-scripts and allow-same-origin/,
  );

  assert.throws(
    () =>
      normalizeEmbedContract({
        sections: [
          {
            id: 'bad-sandbox',
            title: 'Bad',
            slot: 'main',
            url: `${BASE}/embed/bad`,
            sandbox: ['allow-modals'],
          },
        ],
      }),
    TypeError,
  );

  assert.throws(
    () =>
      normalizeEmbedContract({
        sections: [
          { id: 'dup', title: 'One', slot: 's1', url: `${BASE}/embed/1` },
          { id: 'dup', title: 'Two', slot: 's2', url: `${BASE}/embed/2` },
        ],
      }),
    /duplicates section/,
  );

  assert.throws(
    () =>
      normalizeEmbedContract({
        sections: [{ id: 's1', title: 'One', slot: 's1', url: 'https://deepseek.com/embed' }],
      }),
    TypeError,
  );

  assert.throws(
    () =>
      normalizeEmbedContract({
        sections: [{ id: 's1', title: 'One', slot: 's1', url: `${BASE}/embed/1` }],
        allowedParents: ['https://parent.example.com/nested'],
      }),
    TypeError,
  );

  assert.throws(() => normalizeEmbedContract(JSON.parse('{"__proto__":{"x":1},"sections":[]}')), TypeError);
  assert.throws(() => normalizeEmbedContract({ constructor: {}, sections: [] }), TypeError);
});

test('normalizeQuestHooks and normalizeCardFederation validate ML-DSA-65 defaults and constraints', () => {
  const hooks = normalizeQuestHooks({
    evidenceIssuer: 'cs:linken',
    catalogUrl: `${BASE}/quests.json`,
    jwksUrl: JWKS_URL,
    questIds: ['first_post', 'connect_ai'],
  });
  assert.equal(Object.isFrozen(hooks), true);
  assert.equal(hooks.contractVersion, QUEST_HOOK_CONTRACT_VERSION);
  assert.deepEqual(hooks.verificationModes, ['signed_evidence']);
  assert.equal(hooks.signedEvidenceAlg, 'ML-DSA-65');

  assert.throws(() => normalizeQuestHooks({}), /at least one/);
  assert.throws(
    () => normalizeQuestHooks({ evidenceIssuer: 'cs:linken', signedEvidenceAlg: 'HS256' }),
    /ML-DSA-65/,
  );
  assert.throws(
    () => normalizeQuestHooks({ evidenceIssuer: 'BAD ISSUER' }),
    TypeError,
  );
  assert.throws(
    () => normalizeQuestHooks({ evidenceIssuer: 'cs:linken', questIds: ['q1', 'q1'] }),
    /duplicates quest/,
  );

  const fed = normalizeCardFederation({
    issuer: `${ISSUER}/`,
    jwksUrl: JWKS_URL,
    audience: BASE,
  });
  assert.equal(Object.isFrozen(fed), true);
  assert.equal(fed.contractVersion, FEDERATION_CONTRACT_VERSION);
  assert.equal(fed.issuer, `${ISSUER}/`);
  assert.equal(fed.verifiedSessionHeader, VERIFIED_SESSION_HEADER);
  assert.deepEqual(fed.signingAlgorithms, ['ML-DSA-65']);

  const fedNoSlash = normalizeCardFederation({
    issuer: ISSUER,
    jwksUrl: JWKS_URL,
    audience: BASE,
  });
  assert.equal(fedNoSlash.issuer, ISSUER);

  assert.throws(
    () =>
      normalizeCardFederation({
        issuer: ISSUER,
        jwksUrl: JWKS_URL,
        audience: BASE,
        signingAlgorithms: ['ES256'],
      }),
    /must include "ML-DSA-65"/,
  );
  assert.throws(
    () =>
      normalizeCardFederation({
        issuer: `${ISSUER}?bad=1`,
        jwksUrl: JWKS_URL,
        audience: BASE,
      }),
    TypeError,
  );
});

test('createFederationVerifier supports remote JWKS rotation, static keyring/jwks, v1 opt-in, ID tokens, and MCP AuthGate', async () => {
  const key1 = await createMlDsa65KeyEntryFromSeed('k-1', new Uint8Array(32).fill(0x51));
  const key2 = await createMlDsa65KeyEntryFromSeed('k-2', new Uint8Array(32).fill(0x52));
  const hmacKey = { kid: 'h-1', secret: new Uint8Array(32).fill(0x53) };

  // Conflicting key sources and insecure URLs are rejected.
  assert.throws(
    () => createFederationVerifier({ issuer: ISSUER, audience: BASE, jwksUrl: JWKS_URL, jwks: { keys: [] } }),
    /only one of/,
  );
  assert.throws(
    () => createFederationVerifier({ issuer: 'http://auth.example.com', audience: BASE }),
    TypeError,
  );
  assert.throws(
    () => createFederationVerifier({ issuer: ISSUER, audience: BASE, jwksUrl: 'https://chat.deepseek.com/jwks.json' }),
    TypeError,
  );

  // Remote JWKS verifier with rotation.
  let jwksDoc = await buildFederationJwks({ mlDsa65Keys: [key1] });
  let nowMs = NOW * 1000;
  let fetchCount = 0;
  const remoteVerifier = createFederationVerifier({
    issuer: ISSUER,
    audience: BASE,
    jwksUrl: JWKS_URL,
    minRefreshIntervalMs: 1_000,
    nowMs: () => nowMs,
    nowSeconds: () => Math.floor(nowMs / 1000),
    fetchImpl: async () => {
      fetchCount += 1;
      return new Response(JSON.stringify(jwksDoc), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const tok1 = await issueVerifiedMemberAssertionV2(
    { sub: 'alice', iss: ISSUER, aud: BASE, emailVerified: true, scopes: ['openid', 'read'] },
    { kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const bearerRes = await remoteVerifier.verifyRequest(
    new Request(`${BASE}/api/x`, { headers: { authorization: `Bearer ${tok1}` } }),
  );
  assert.equal(bearerRes.ok, true);
  assert.equal(bearerRes.claims.sub, 'alice');
  assert.equal(fetchCount, 1);

  // Rotate to key2.
  jwksDoc = await buildFederationJwks({ mlDsa65Keys: [key1, key2] });
  nowMs += 2_000;
  const tok2 = await issueVerifiedMemberAssertionV2(
    { sub: 'bob', iss: ISSUER, aud: BASE, emailVerified: true },
    { kid: key2.kid, privateKey: key2.privateKey },
    { nowSeconds: Math.floor(nowMs / 1000), ttlSeconds: 300 },
  );
  const rotatedRes = await remoteVerifier.verifyAssertion(tok2);
  assert.equal(rotatedRes.ok, true);
  assert.equal(rotatedRes.kid, 'k-2');
  assert.equal(fetchCount, 2);

  // Missing header returns 401 with security headers and no-store.
  const missing = await remoteVerifier.requireMember(new Request(`${BASE}/api/x`));
  assert.equal(missing.ok, false);
  assert.equal(missing.response.status, 401);
  assert.equal(missing.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(missing.response.headers.get('cache-control'), 'no-store');
  assert.equal(missing.response.headers.get('www-authenticate'), 'Bearer error="invalid_token"');

  // Static JWKS verifier handles ML-DSA-65 ID tokens and rejects ES256 by default.
  const ecPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const staticJwks = await buildFederationJwks({
    mlDsa65Keys: [key1],
    es256Keys: [{ kid: 'es-1', publicKey: ecPair.publicKey }],
  });
  const staticJwksVerifier = createFederationVerifier({
    issuer: ISSUER,
    audience: BASE,
    jwks: staticJwks,
    nowSeconds: NOW,
  });
  const mlIdToken = await signFederationIdToken(
    { iss: ISSUER, sub: 'alice', aud: BASE, email_verified: true },
    { alg: 'ML-DSA-65', kid: key1.kid, privateKey: key1.privateKey },
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const idOk = await staticJwksVerifier.verifyIdToken(mlIdToken);
  assert.equal(idOk.ok, true);
  assert.equal(idOk.alg, 'ML-DSA-65');

  const esIdToken = await signFederationIdToken(
    { iss: ISSUER, sub: 'alice', aud: BASE, email_verified: true },
    { alg: 'ES256', kid: 'es-1', privateKey: ecPair.privateKey },
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const esRejected = await staticJwksVerifier.verifyIdToken(esIdToken);
  assert.equal(esRejected.ok, false);
  assert.equal(esRejected.code, 'UNSUPPORTED_ALG');

  const esAllowed = await staticJwksVerifier.verifyIdToken(esIdToken, { allowedAlgs: ['ML-DSA-65', 'ES256'] });
  assert.equal(esAllowed.ok, true);
  assert.equal(esAllowed.alg, 'ES256');

  // Dual-verify v1 opt-in vs default deny.
  const legacyToken = await issueVerifiedMemberAssertionV1Legacy(
    { sub: 'legacy-user', iss: ISSUER, aud: BASE, emailVerified: true },
    hmacKey,
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const staticKeyring = createFederationSigningKeyring({ active: key1, hmacV1Keys: [hmacKey] });
  const strictVerifier = createFederationVerifier({
    issuer: ISSUER,
    audience: BASE,
    keyring: staticKeyring,
    nowSeconds: NOW,
  });
  assert.equal((await strictVerifier.verifyAssertion(legacyToken)).code, 'V1_DISABLED');

  const dualVerifier = createFederationVerifier({
    issuer: ISSUER,
    audience: BASE,
    keyring: staticKeyring,
    allowV1: true,
    nowSeconds: NOW,
  });
  const dualOk = await dualVerifier.verifyAssertion(legacyToken);
  assert.equal(dualOk.ok, true);
  assert.equal(dualOk.migratedFromV1, true);
  assert.equal(dualOk.algorithm, 'HMAC-SHA256');

  // AuthGate integration with createMcpWorkerHandler.
  const mcp = createMcpWorkerHandler({
    server: { name: 'fed-mcp', version: '1.0.0' },
    tools: [
      {
        name: 'profile',
        description: 'Return verified principal sub.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { title: 'Profile', readOnlyHint: true },
        handler: async (_args, ctx) => ({ sub: ctx.auth.principal.sub }),
      },
    ],
    rateLimit: false,
    auth: {
      mode: 'oauth',
      authorizationServers: [ISSUER],
      verifyToken: strictVerifier.toAuthGateVerifyToken(),
    },
  });
  const denied = await mcp(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
  );
  assert.equal(denied.status, 401);
  const allowed = await mcp(
    new Request(`${BASE}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tok1}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'profile', arguments: {} } }),
    }),
  );
  assert.equal(allowed.status, 200);
  assert.deepEqual((await allowed.json()).result.structuredContent, { sub: 'alice' });
});

test('createFederationVerifier preserves trailing-slash issuers and honors all configured audiences in verifyIdToken', async () => {
  const key = await createMlDsa65KeyEntryFromSeed('k-slash', new Uint8Array(32).fill(0x61));
  const slashIssuer = 'https://issuer.example/tenant/';
  const primaryAud = 'https://primary.example.workers.dev';
  const legacyAud = 'https://legacy.example.workers.dev';
  const jwksDoc = await buildFederationJwks({ mlDsa65Keys: [key] });
  let fetchedUrl = '';

  const verifier = createFederationVerifier({
    issuer: slashIssuer,
    audience: [primaryAud, legacyAud],
    nowSeconds: NOW,
    fetchImpl: async (url) => {
      fetchedUrl = String(url);
      return new Response(JSON.stringify(jwksDoc), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal(verifier.issuer, slashIssuer);
  assert.equal(verifier.jwksUrl, 'https://issuer.example/tenant/.well-known/jwks.json');

  const assertion = await issueVerifiedMemberAssertionV2(
    { sub: 'slash-user', iss: slashIssuer, aud: legacyAud, emailVerified: true },
    { kid: key.kid, privateKey: key.privateKey },
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const assertionRes = await verifier.verifyAssertion(assertion);
  assert.equal(assertionRes.ok, true);
  assert.equal(fetchedUrl, 'https://issuer.example/tenant/.well-known/jwks.json');

  const secondaryIdToken = await signFederationIdToken(
    { iss: slashIssuer, sub: 'slash-user', aud: legacyAud, email_verified: true },
    { alg: 'ML-DSA-65', kid: key.kid, privateKey: key.privateKey },
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const secondaryIdRes = await verifier.verifyIdToken(secondaryIdToken);
  assert.equal(secondaryIdRes.ok, true);
  assert.equal(secondaryIdRes.claims.aud, legacyAud);

  const wrongIdToken = await signFederationIdToken(
    { iss: slashIssuer, sub: 'slash-user', aud: 'https://unconfigured.example.workers.dev', email_verified: true },
    { alg: 'ML-DSA-65', kid: key.kid, privateKey: key.privateKey },
    { nowSeconds: NOW, ttlSeconds: 300 },
  );
  const wrongIdRes = await verifier.verifyIdToken(wrongIdToken);
  assert.equal(wrongIdRes.ok, false);
  assert.equal(wrongIdRes.code, 'AUDIENCE_MISMATCH');
});

test('extended agent-card.mjs and server-card.mjs facades preserve backwards compatibility and serve embed/questHooks/federation', async () => {
  const plainAgent = buildAgentCard({
    slug: 'plain',
    name: 'Plain',
    role: 'Role',
    description: 'Desc',
    mcpUrl: `${BASE}/mcp`,
  });
  assert.equal('embed' in plainAgent, false);
  assert.equal('questHooks' in plainAgent, false);
  assert.equal('federation' in plainAgent, false);
  assert.equal('embeddableSections' in plainAgent.capabilities, false);

  const plainServer = buildServerCard({
    name: 'io.github.Colorado-Startups/plain',
    title: 'Plain',
    description: 'Desc',
    version: '1.0.0',
    remoteUrl: `${BASE}/mcp`,
  });
  assert.equal('capabilities' in plainServer, false);
  assert.equal('embed' in plainServer, false);

  const embed = {
    sections: [
      { id: 'overview', title: 'Overview', slot: 'main', url: `${BASE}/embed/overview`, auth: 'verified-session' },
    ],
    allowedParents: ['https://webseidon.example.workers.dev'],
  };
  const questHooks = { evidenceIssuer: 'cs:plain', questIds: ['step_one'] };
  const federation = { issuer: ISSUER, jwksUrl: JWKS_URL, audience: BASE };

  let limitedCalls = 0;
  const agentHandler = createAgentCardHandler(
    {
      slug: 'plain',
      name: 'Plain',
      role: 'Role',
      description: 'Desc',
      mcpUrl: `${BASE}/mcp`,
      serverCardUrl: `${BASE}/mcp/server-card`,
      embed,
      questHooks,
      federation,
    },
    {
      checkRateLimit: async () => {
        limitedCalls += 1;
        return limitedCalls > 4;
      },
    },
  );
  const aRes = await agentHandler(new Request(`${BASE}${AGENT_CARD_PATH}`));
  assert.equal(aRes?.status, 200);
  assert.equal(aRes?.headers.get('content-type'), AGENT_CARD_MEDIA_TYPE);
  const aEtag = aRes?.headers.get('etag');
  assert.ok(aEtag);
  const aJson = await aRes?.json();
  assert.equal(aJson.capabilities.embeddableSections, true);
  assert.equal(aJson.capabilities.questHooks, true);
  assert.equal(aJson.capabilities.pqFederation, true);
  assert.equal(aJson.serverCardUrl, `${BASE}/mcp/server-card`);
  assert.equal(aJson.embed.contractVersion, EMBED_CONTRACT_VERSION);
  assert.equal(aJson.questHooks.contractVersion, QUEST_HOOK_CONTRACT_VERSION);
  assert.equal(aJson.federation.contractVersion, FEDERATION_CONTRACT_VERSION);
  assert.equal((await agentHandler(new Request(`${BASE}${AGENT_CARD_PATH}`, { headers: { 'if-none-match': aEtag } })))?.status, 304);
  assert.equal((await agentHandler(new Request(`${BASE}${AGENT_CARD_PATH}`, { method: 'OPTIONS' })))?.status, 204);
  assert.equal((await agentHandler(new Request(`${BASE}${AGENT_CARD_PATH}`, { method: 'POST' })))?.status, 405);
  assert.equal((await agentHandler(new Request(`${BASE}${AGENT_CARD_PATH}`)))?.status, 429);

  const serverHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/plain',
      title: 'Plain',
      description: 'Desc',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      agentCardUrl: `${BASE}${AGENT_CARD_PATH}`,
      embed,
      questHooks,
      federation,
    },
  });
  const sRes = await serverHandler(new Request(`${BASE}/mcp/server-card`));
  assert.equal(sRes?.status, 200);
  assert.equal(sRes?.headers.get('content-type'), SERVER_CARD_MEDIA_TYPE);
  const sEtag = sRes?.headers.get('etag');
  assert.ok(sEtag);
  const sJson = await sRes?.json();
  assert.equal(sJson.capabilities.embeddableSections, true);
  assert.equal(sJson.capabilities.questHooks, true);
  assert.equal(sJson.capabilities.pqFederation, true);
  assert.equal(sJson.agentCardUrl, `${BASE}${AGENT_CARD_PATH}`);
  assert.equal((await serverHandler(new Request(`${BASE}/mcp/server-card`, { headers: { 'if-none-match': sEtag } })))?.status, 304);
  assert.equal((await serverHandler(new Request(`${BASE}/mcp/server-card`, { method: 'HEAD' })))?.status, 200);
  assert.equal((await serverHandler(new Request(`${BASE}/mcp/missing/server-card`)))?.status, 404);
  assert.equal((await serverHandler(new Request(`${BASE}/mcp/other`))), null);
});
