// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildTierSetupGuidance,
  canAccessWizardStep,
  CORE_WIZARD_STEPS,
  createWizardState,
  DEPLOYMENT_TIERS,
  evaluateWizardProgress,
  getActiveWizardSteps,
  isStepComplete,
  isStrictLoopbackMcpUrl,
  SETUP_TIER_CATALOG,
  SETUP_TIER_IDS,
  TIER0_WIZARD_STEPS,
} from './index.mjs';

const TIERS_PATH = fileURLToPath(new URL('./tiers.mjs', import.meta.url));
const WIZARD_PATH = fileURLToPath(new URL('./wizard.mjs', import.meta.url));

test('tiers.mjs and wizard.mjs stay pure Web Standards with zero pricing or node:* imports', () => {
  for (const filePath of [TIERS_PATH, WIZARD_PATH]) {
    const src = readFileSync(filePath, 'utf8');
    assert.doesNotMatch(src, /from\s+['"]node:/);
    assert.doesNotMatch(src, /\u2014| \u2013 /);
    assert.equal(/\$[1-9]\d+\.\d{2}/.test(src), false);
  }
});

test('SETUP_TIER_CATALOG orders Tier 0 -> Tier 1 -> Tier 2 and buildTierSetupGuidance provides upgrade info', () => {
  assert.deepEqual(SETUP_TIER_IDS, ['tier0_local', 'tier1_cloudflare', 'tier2_zerogpu']);
  assert.deepEqual(DEPLOYMENT_TIERS, ['tier0_local', 'tier1_cloudflare']);
  assert.deepEqual(
    SETUP_TIER_CATALOG.map((t) => [t.id, t.accountsRequired, t.creativeOnly]),
    [
      ['tier0_local', 0, false],
      ['tier1_cloudflare', 1, false],
      ['tier2_zerogpu', 1, true],
    ],
  );

  assert.equal(isStrictLoopbackMcpUrl('http://127.0.0.1:8787/mcp'), true);
  assert.equal(isStrictLoopbackMcpUrl('http://0.0.0.0:8787/mcp'), false);
  assert.equal(isStrictLoopbackMcpUrl('http://localhost:8787/mcp'), false);
  assert.equal(isStrictLoopbackMcpUrl('https://127.0.0.1:8787/mcp'), false);
  assert.equal(isStrictLoopbackMcpUrl('http://127.0.0.1/mcp'), false);

  const sampleHall = buildTierSetupGuidance({});
  assert.deepEqual(sampleHall.tiers.map((t) => t.id), ['tier0_local', 'tier1_cloudflare']);
  assert.equal(sampleHall.activeTier, 'sample');
  assert.equal(sampleHall.recommendedNextTier, 'tier0_local');
  assert.equal(sampleHall.sameSchemaGuarantee, true);
  assert.equal(sampleHall.canUpgradeToTier1, true);

  const localCreative = buildTierSetupGuidance({
    hasLocalMcp: true,
    isCreativeAgent: true,
    localUrl: 'http://127.0.0.1:8787/mcp',
  });
  assert.deepEqual(localCreative.tiers.map((t) => t.id), ['tier0_local', 'tier1_cloudflare', 'tier2_zerogpu']);
  assert.equal(localCreative.activeTier, 'tier0_local');
  assert.equal(localCreative.recommendedNextTier, 'tier1_cloudflare');
  assert.equal(localCreative.tiers[0].endpointUrl, 'http://127.0.0.1:8787/mcp');
  assert.equal(localCreative.tiers[0].active, true);

  const remoteLive = buildTierSetupGuidance({
    hasLocalMcp: true,
    hasCloudflareWorker: true,
    remoteUrl: 'https://demo.workers.dev/mcp',
  });
  assert.equal(remoteLive.activeTier, 'tier1_cloudflare');
  assert.equal(remoteLive.canUpgradeToTier1, false);
  assert.equal(remoteLive.recommendedNextTier, null);
  assert.equal(remoteLive.tiers[1].endpointUrl, 'https://demo.workers.dev/mcp');

  // Credentialed or malformed remoteUrl strings must not pass through.
  const badRemote = buildTierSetupGuidance({
    hasCloudflareWorker: true,
    remoteUrl: 'https://user:pass@demo.workers.dev/mcp',
  });
  assert.equal(badRemote.tiers[1].endpointUrl, null);
});

test('wizard supports Tier 0 local-first flow with zero GitHub or Cloudflare credentials and preserves default flow', () => {
  const defaultState = createWizardState({ selectedClients: ['hermes'] });
  assert.equal(defaultState.deploymentTier, 'tier1_cloudflare');
  assert.deepEqual(getActiveWizardSteps(defaultState), CORE_WIZARD_STEPS);

  const tier0State = createWizardState(
    {
      selectedClients: ['hermes'],
      localMcp: {
        transport: 'loopback',
        url: 'http://127.0.0.1:8787/mcp',
        readyAt: '2026-12-29T12:00:00Z',
      },
      pairing: { verifiedClients: ['hermes'], verifiedAt: '2026-12-29T12:01:00Z' },
      play: { completedQuestIds: ['q1'], lastResultAt: '2026-12-29T12:02:00Z' },
    },
    { deploymentTier: 'tier0_local' },
  );
  assert.deepEqual(getActiveWizardSteps(tier0State), TIER0_WIZARD_STEPS);
  assert.equal(isStepComplete(tier0State, 'local-mcp'), true);
  assert.equal(isStepComplete(tier0State, 'github'), false);
  assert.equal(isStepComplete(tier0State, 'cloudflare'), false);
  const progress = evaluateWizardProgress(tier0State);
  assert.equal(progress.complete, true);
  assert.equal(progress.githubEnabled, false);
  assert.equal(canAccessWizardStep(tier0State, 'pairing'), true);

  // Bad non-127.0.0.1 loopback URL fails local-mcp step.
  const badLoopback = createWizardState(
    {
      selectedClients: ['hermes'],
      localMcp: {
        transport: 'loopback',
        url: 'http://0.0.0.0:8787/mcp',
        readyAt: '2026-12-29T12:00:00Z',
      },
    },
    { deploymentTier: 'tier0_local' },
  );
  assert.equal(isStepComplete(badLoopback, 'local-mcp'), false);
  assert.equal(canAccessWizardStep(badLoopback, 'pairing'), false);

  // Stdio mode completes local-mcp with command + readyAt.
  const stdioState = createWizardState(
    {
      selectedClients: ['hermes'],
      localMcp: {
        transport: 'stdio',
        command: 'colympus-connect',
        readyAt: '2026-12-29T12:00:00Z',
      },
    },
    { deploymentTier: 'tier0_local' },
  );
  assert.equal(isStepComplete(stdioState, 'local-mcp'), true);
});
