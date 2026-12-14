// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { runSkeletonConformance } from './index.mjs';

test('runSkeletonConformance passes canonical 5-step spec and checks', async () => {
  const res = await runSkeletonConformance({
    appId: 'guildalf-pro',
    steps: ['connect-ai', 'github', 'cloudflare', 'pairing', 'play'],
    clients: ['claude', 'chatgpt', 'copilot', 'gemini', 'antigravity'],
    sampleDevicePrompt: {
      userCode: 'ABCD-1234',
      verificationUri: 'https://github.com/login/device',
      expiresIn: 900,
      interval: 5,
    },
    checkState: (state) => ({ ...state, mode: 'verified' }),
  });

  assert.equal(res.passed, true);
  assert.deepEqual(res.checks, [
    'app-id',
    'wizard-step-order',
    'step-gating',
    'verified-evidence-gates',
    'full-progression',
    'approval-digest',
    'origin-isolation-and-scrub',
    'clients-non-prc',
    'device-prompt-no-secret',
    'adapter-state',
  ]);
});

test('runSkeletonConformance rejects PRC clients, wrong step order, and exposed device_code', async () => {
  await assert.rejects(
    runSkeletonConformance({ steps: ['github', 'connect-ai', 'cloudflare', 'pairing', 'play'] }),
    /Wizard steps must match/,
  );

  await assert.rejects(
    runSkeletonConformance({ clients: ['claude', 'deepseek'] }),
    /PRC excluded client/,
  );

  await assert.rejects(
    runSkeletonConformance({
      sampleDevicePrompt: { userCode: 'ABCD-1234', device_code: 'secret_dev_code' },
    }),
    /forbidden native-only field/,
  );
});
