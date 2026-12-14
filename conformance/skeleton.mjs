// SPDX-License-Identifier: Apache-2.0
// Five-step setup skeleton conformance runner for @colorado-startups/character-kit consumers.

import assert from 'node:assert/strict';

import {
  WIZARD_STEPS,
  canAccessWizardStep,
  computeSha256Hex,
  createRecallQueue,
  createWizardState,
  evaluateWizardProgress,
  isStepComplete,
  reconcileHydratedQueue,
  sanitizePlainData,
  verifyApprovalEnvelope,
} from '../packages/app/index.mjs';
import { isSensitiveFieldKey } from '../packages/app/persist.mjs';
import { isAllowedAiClient } from '../registry/index.mjs';

function findSensitiveKey(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findSensitiveKey(item, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveFieldKey(k)) return k;
    const hit = findSensitiveKey(v, seen);
    if (hit) return hit;
  }
  return null;
}

/**
 * Verifies that an app setup wizard / state adapter conforms to the 5-step Character Kit skeleton:
 * step ordering, verified-evidence gates, SHA-256 approval integrity, demo/live origin isolation,
 * secret/device-code IPC scrubbing, and PRC client exclusion.
 */
export async function runSkeletonConformance(spec = {}) {
  const checks = [];

  if (spec.appId !== undefined) {
    assert.match(String(spec.appId), /^[a-z][a-z0-9-]{1,39}$/, 'appId must be a lowercase slug');
    checks.push('app-id');
  }

  if (spec.steps !== undefined) {
    assert.deepEqual([...spec.steps], [...WIZARD_STEPS], 'Wizard steps must match canonical 5-step order');
    checks.push('wizard-step-order');
  }

  // 1. Canonical progression and prerequisite gating.
  const empty = createWizardState();
  assert.equal(canAccessWizardStep(empty, 'connect-ai'), true, 'Step 1 must always be accessible');
  for (const later of WIZARD_STEPS.slice(1)) {
    assert.equal(canAccessWizardStep(empty, later), false, `Step "${later}" must be locked before prior evidence`);
  }
  const evalEmpty = evaluateWizardProgress(empty);
  assert.equal(evalEmpty.completedCount, 0);
  assert.equal(evalEmpty.currentStep, 'connect-ai');
  checks.push('step-gating');

  // 2. Optimistic completion without verified evidence must fail.
  const unverified = createWizardState({
    selectedClients: ['claude'],
    github: { repoFullName: 'invalid-slug-no-slash', seededAt: '' },
    cloudflare: { accountId: 'acct', workerUrl: 'http://insecure.workers.dev', healthCheckedAt: '2026-12-14T00:00:00Z' },
    pairing: { verifiedClients: ['claude'], verifiedAt: '' },
    play: { completedQuestIds: ['Q1'], lastResultAt: '' },
  });
  assert.equal(isStepComplete(unverified, 'connect-ai'), true);
  assert.equal(isStepComplete(unverified, 'github'), false, 'github must require owner/repo and seededAt');
  assert.equal(isStepComplete(unverified, 'cloudflare'), false, 'cloudflare must reject non-HTTPS URLs');
  assert.equal(isStepComplete(unverified, 'pairing'), false, 'pairing must require verifiedAt timestamp');
  assert.equal(isStepComplete(unverified, 'play'), false, 'play must require lastResultAt timestamp');
  checks.push('verified-evidence-gates');

  // 3. Full verified evidence progression unlocks all 5 steps.
  const complete = createWizardState({
    selectedClients: ['claude'],
    github: { repoFullName: 'Colorado-Startups/example-vault', seededAt: '2026-12-14T00:00:00Z' },
    cloudflare: {
      accountId: '0123456789abcdef0123456789abcdef',
      workerUrl: 'https://example-mcp.co.workers.dev',
      healthCheckedAt: '2026-12-14T00:01:00Z',
    },
    pairing: { verifiedClients: ['claude'], verifiedAt: '2026-12-14T00:02:00Z' },
    play: { completedQuestIds: ['q1'], lastResultAt: '2026-12-14T00:03:00Z' },
  });
  for (const step of WIZARD_STEPS) {
    assert.equal(canAccessWizardStep(complete, step), true, `Verified state must allow "${step}"`);
    assert.equal(isStepComplete(complete, step), true, `Verified state must complete "${step}"`);
  }
  assert.equal(evaluateWizardProgress(complete).complete, true);
  checks.push('full-progression');

  // 4. SHA-256 Wax Seal verification and IPC sanitization.
  const payload = String(spec.sampleApprovalPayload || 'Deploy Character Worker: example\nAccount: 0123456789abcdef0123456789abcdef');
  const digest = await computeSha256Hex(payload);
  const verifyFn = typeof spec.verifyApproval === 'function' ? spec.verifyApproval : verifyApprovalEnvelope;
  const okCheck = await verifyFn({ payload, digest });
  assert.equal(okCheck.verified, true, 'Matching SHA-256 digest must verify');
  const badDigestCheck = await verifyFn({ payload, digest: '0'.repeat(64) });
  assert.equal(badDigestCheck.verified, false, 'Mismatched SHA-256 digest must be rejected');
  const tamperedPayloadCheck = await verifyFn({ payload: `${payload}\nInjected: true`, digest });
  assert.equal(tamperedPayloadCheck.verified, false, 'Tampered payload must fail SHA-256 check');
  checks.push('approval-digest');

  // 5. Recall queue sample/live isolation & persistence scrubbing.
  const queue = createRecallQueue({ intervalMs: 5000, countdownSeconds: 2 });
  try {
    queue.arm({ id: 'sample-1', label: 'Demo post', originMode: 'sample', originWorkerUrl: '' });
    assert.equal(queue.count(), 1);
    const canceled = queue.cancelWhere((entry) => entry.originMode === 'sample');
    assert.deepEqual(canceled, ['sample-1']);
    assert.equal(queue.count(), 0);
    const reconciled = reconcileHydratedQueue([{ id: 'sample-1' }], [], queue.activeIds());
    assert.equal(reconciled.length, 0, 'Sample recall entries must be dropped when no longer active');
  } finally {
    queue.cancelAll();
  }
  const sanitized = sanitizePlainData({
    selectedClients: ['claude'],
    token: 'ghp_should_strip',
    device_code: 'dev_should_strip',
    secretKey: 'should_strip',
    githubWebhookConfigured: true,
    nested: { apiToken: 'strip', access_token: 'strip', label: 'ok' },
  });
  const leaked = findSensitiveKey(sanitized);
  assert.equal(leaked, null, `sanitizePlainData leaked forbidden key: ${leaked}`);
  assert.equal(sanitized.githubWebhookConfigured, true);
  assert.equal(sanitized.token, undefined);
  assert.equal(sanitized.nested.apiToken, undefined);
  checks.push('origin-isolation-and-scrub');

  // 6. Optional client list & sample IPC surface checks (aligned with registry policy).
  if (Array.isArray(spec.clients)) {
    assert.ok(spec.clients.length > 0, 'clients list must be non-empty when supplied');
    for (const rawId of spec.clients) {
      assert.equal(isAllowedAiClient(String(rawId)), true, `PRC or invalid client "${rawId}" must not be offered`);
    }
    checks.push('clients-non-prc');
  }

  if (spec.sampleDevicePrompt !== undefined) {
    const forbidden = findSensitiveKey(spec.sampleDevicePrompt);
    assert.equal(forbidden, null, `Device prompt exposed forbidden native-only field "${forbidden}" over IPC`);
    checks.push('device-prompt-no-secret');
  }

  if (typeof spec.checkState === 'function') {
    const rawAdapted = await spec.checkState(complete);
    const secretHit = findSensitiveKey(rawAdapted);
    assert.equal(secretHit, null, `Adapter state exposed sensitive field "${secretHit}"`);
    const adaptedWizard = createWizardState(rawAdapted);
    for (const step of WIZARD_STEPS) {
      assert.equal(isStepComplete(adaptedWizard, step), true, `Adapted state lost completion for step "${step}"`);
      assert.equal(canAccessWizardStep(adaptedWizard, step), true, `Adapted state blocked access to step "${step}"`);
    }
    assert.equal(evaluateWizardProgress(adaptedWizard).complete, true, 'Adapted state failed full wizard completion');
    checks.push('adapter-state');
  }

  return {
    passed: true,
    checks,
  };
}
