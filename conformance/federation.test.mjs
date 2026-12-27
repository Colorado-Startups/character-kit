// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AGENT_CARD_PATH,
  createAgentCardHandler,
  createFederationSigningKeyring,
  createFederationVerifier,
  createMlDsa65KeyEntryFromSeed,
  createServerCardHandler,
  issueVerifiedMemberAssertionV2,
} from '../packages/worker/index.mjs';
import { assertNonDuplicatingWorkerBoundaries, runFederationConformance } from './federation.mjs';

const BASE = 'https://companion.example.workers.dev';
const ISSUER = 'https://auth.example.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;

function sampleEmbed() {
  return {
    sections: [
      {
        id: 'quest-board',
        title: 'Quest Board',
        slot: 'hero-quests',
        url: `${BASE}/embed/quests`,
        mode: 'iframe',
        auth: 'verified-session',
        sandbox: ['allow-scripts', 'allow-forms'],
        aspectRatio: '16/9',
        minHeightPx: 320,
      },
    ],
    allowedParents: ['https://webseidon.example.workers.dev'],
  };
}

function sampleQuestHooks() {
  return {
    verificationModes: ['signed_evidence', 'server_action'],
    evidenceIssuer: 'cs:companion',
    catalogUrl: `${BASE}/api/quests/catalog`,
    jwksUrl: JWKS_URL,
    questIds: ['complete_intro', 'connect_ai'],
  };
}

function sampleFederation() {
  return {
    issuer: ISSUER,
    jwksUrl: JWKS_URL,
    audience: BASE,
    signingAlgorithms: ['ML-DSA-65'],
  };
}

test('assertNonDuplicatingWorkerBoundaries passes on repository packages/worker/', () => {
  const result = assertNonDuplicatingWorkerBoundaries();
  assert.equal(result.passed, true);
  assert.ok(result.checks.includes('boundary:deleted-duplicate-edge-files'));
  assert.ok(result.checks.includes('boundary:cfg-facades-pure-web-standards'));
  assert.ok(result.checks.includes('boundary:federation-delegates-to-pq6'));
  assert.ok(result.checks.includes('boundary:no-domain-api-modules'));
});

test('runFederationConformance passes end-to-end with A2A card, SEP-2127 card, embed, questHooks, and ML-DSA-65', async () => {
  const agentCardHandler = createAgentCardHandler({
    slug: 'demo-companion',
    name: 'Demo Companion',
    role: 'Federation Companion',
    description: 'Verifies PQ-6 assertions and exposes embeddable sections.',
    mcpUrl: `${BASE}/mcp`,
    a2aUrl: `${BASE}/a2a`,
    serverCardUrl: `${BASE}/mcp/server-card`,
    mcpApps: true,
    embed: sampleEmbed(),
    questHooks: sampleQuestHooks(),
    federation: sampleFederation(),
  });

  const serverCardHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'SEP-2127 companion server card.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      agentCardUrl: `${BASE}${AGENT_CARD_PATH}`,
      embed: sampleEmbed(),
      questHooks: sampleQuestHooks(),
      federation: sampleFederation(),
    },
  });

  const key = await createMlDsa65KeyEntryFromSeed('caller-kid', new Uint8Array(32).fill(0x44));
  const nowSeconds = 1_800_000_000;
  const verifier = createFederationVerifier({
    issuer: ISSUER,
    audience: BASE,
    keyring: createFederationSigningKeyring({ active: key }),
    nowSeconds,
  });
  const validToken = await issueVerifiedMemberAssertionV2(
    { sub: 'm-1', iss: ISSUER, aud: BASE, emailVerified: true },
    { kid: key.kid, privateKey: key.privateKey },
    { nowSeconds, ttlSeconds: 300 },
  );
  const wrongAudienceToken = await issueVerifiedMemberAssertionV2(
    { sub: 'm-1', iss: ISSUER, aud: 'https://wrong.example.workers.dev', emailVerified: true },
    { kid: key.kid, privateKey: key.privateKey },
    { nowSeconds, ttlSeconds: 300 },
  );
  const tamperedToken = `${validToken.slice(0, -1)}${validToken.endsWith('A') ? 'B' : 'A'}`;

  const report = await runFederationConformance({
    baseUrl: BASE,
    agentCardHandler,
    serverCardHandler,
    requireEmbed: true,
    requireQuestHooks: true,
    requireFederation: true,
    verifier,
    validToken,
    tamperedToken,
    wrongAudienceToken,
  });

  assert.equal(report.passed, true);
  assert.ok(report.checks.includes('security:https-only-and-prc-blocked'));
  assert.ok(report.checks.includes('a2a:agent-card'));
  assert.ok(report.checks.includes('sep2127:server-card'));
  assert.ok(report.checks.includes('federation:cross-card-parity'));
  assert.ok(report.checks.includes('pq6:ml-dsa-65-verification'));
  assert.ok(report.checks.includes('pq6:caller-verifier'));
});

test('runFederationConformance rejects cross-card federation and embed mismatches', async () => {
  const agentCardHandler = createAgentCardHandler({
    slug: 'demo-companion',
    name: 'Demo Companion',
    role: 'Federation Companion',
    description: 'Verifies cross-card parity.',
    mcpUrl: `${BASE}/mcp`,
    embed: sampleEmbed(),
    federation: sampleFederation(),
  });

  const mismatchedServerCardHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'Mismatched issuer.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      embed: sampleEmbed(),
      federation: {
        ...sampleFederation(),
        issuer: 'https://other-auth.example.com',
      },
    },
  });

  await assert.rejects(
    () =>
      runFederationConformance({
        baseUrl: BASE,
        agentCardHandler,
        serverCardHandler: mismatchedServerCardHandler,
        skipMlDsa65: true,
      }),
    /cross-card federation\.issuer mismatch/,
  );

  const mismatchedEmbedHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'Mismatched embed section URL.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      embed: {
        sections: [
          {
            id: 'quest-board',
            title: 'Quest Board',
            slot: 'hero-quests',
            url: `${BASE}/embed/different`,
          },
        ],
      },
      federation: sampleFederation(),
    },
  });

  await assert.rejects(
    () =>
      runFederationConformance({
        baseUrl: BASE,
        agentCardHandler,
        serverCardHandler: mismatchedEmbedHandler,
        skipMlDsa65: true,
      }),
    /cross-card embed sections mismatch/,
  );

  const mismatchedHeaderHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'Mismatched verified session header.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      embed: sampleEmbed(),
      federation: {
        ...sampleFederation(),
        verifiedSessionHeader: 'X-Session-B',
      },
    },
  });

  await assert.rejects(
    () =>
      runFederationConformance({
        baseUrl: BASE,
        agentCardHandler,
        serverCardHandler: mismatchedHeaderHandler,
        skipMlDsa65: true,
      }),
    /cross-card federation\.verifiedSessionHeader mismatch/,
  );

  const mismatchedEmbedHeaderHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'Mismatched embed verified session header.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      embed: {
        ...sampleEmbed(),
        verifiedSessionHeader: 'X-Embed-Other',
      },
      federation: sampleFederation(),
    },
  });

  await assert.rejects(
    () =>
      runFederationConformance({
        baseUrl: BASE,
        agentCardHandler,
        serverCardHandler: mismatchedEmbedHeaderHandler,
        skipMlDsa65: true,
      }),
    /cross-card embed\.verifiedSessionHeader mismatch/,
  );

  const badLinkAgentHandler = createAgentCardHandler({
    slug: 'demo-companion',
    name: 'Demo Companion',
    role: 'Federation Companion',
    description: 'Points to stale server-card route.',
    mcpUrl: `${BASE}/mcp`,
    serverCardUrl: `${BASE}/mcp/old/server-card`,
    embed: sampleEmbed(),
    federation: sampleFederation(),
  });

  const matchingServerCardHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'Matching server card.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      embed: sampleEmbed(),
      federation: sampleFederation(),
    },
  });

  await assert.rejects(
    () =>
      runFederationConformance({
        baseUrl: BASE,
        agentCardHandler: badLinkAgentHandler,
        serverCardHandler: matchingServerCardHandler,
        skipMlDsa65: true,
      }),
    /cross-card agentCard\.serverCardUrl mismatch/,
  );

  const badLinkServerHandler = createServerCardHandler({
    default: {
      name: 'io.github.Colorado-Startups/demo-companion',
      title: 'Demo Companion',
      description: 'Points to stale agent-card route.',
      version: '1.0.0',
      remoteUrl: `${BASE}/mcp`,
      agentCardUrl: `${BASE}/.well-known/old-agent-card.json`,
      embed: sampleEmbed(),
      federation: sampleFederation(),
    },
  });

  await assert.rejects(
    () =>
      runFederationConformance({
        baseUrl: BASE,
        agentCardHandler,
        serverCardHandler: badLinkServerHandler,
        skipMlDsa65: true,
      }),
    /cross-card serverCard\.agentCardUrl mismatch/,
  );
});
