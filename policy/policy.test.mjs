// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  decideLicence,
  isModelWeightFile,
  loadLicenceClasses,
  MODEL_WEIGHT_EXTENSIONS,
} from './index.mjs';

const POLICY_DIR = dirname(fileURLToPath(import.meta.url));

test('decideLicence matches all 33 policy/licence_policy.py cases', () => {
  const classes = loadLicenceClasses();
  const testClasses = structuredClone(classes);
  testClasses['use-restricted'].approved_defaults = {
    'approved-x': { version: 'v1', by: 'self-test only', date: '2026-10-18' },
  };
  testClasses['revenue-capped'].pragmatic_oss_floor_usd = 1_000_000;
  testClasses['revenue-capped'].approved_defaults = {
    'approved-cap': { version: '1.0', revenue_cap_usd: 5_000_000, by: 'self-test only', date: '2026-12-25' },
    'approved-label': {
      version: '2.x',
      revenue_cap_usd: 10_000_000,
      ai_label_required: true,
      by: 'self-test only',
      date: '2026-12-25',
    },
    'approved-attr': {
      version: '1.0',
      revenue_cap_usd: 1_000_000,
      attribution_required: true,
      by: 'self-test only',
      date: '2026-12-25',
    },
  };

  const cases = [
    [{ class: 'unrestricted' }, 'default'],
    [{ class: 'unrestricted', commercial_model_use: true, commercial_outputs: true }, 'default'],
    [{ class: 'unrestricted', commercial_model_use: false, commercial_outputs: true }, 'refuse'],
    [{ class: 'revenue-capped', revenue_cap_usd: 10_000_000, commercial_outputs: false }, 'refuse'],
    [{ class: 'use-restricted' }, 'opt-in'],
    [{ class: 'use-restricted', id: 'approved-x', version: 'v1' }, 'default'],
    [{ class: 'use-restricted', id: 'approved-x', version: 'v2' }, 'opt-in'],
    [{ class: 'use-restricted', id: 'approved-x' }, 'opt-in'],
    [{ class: 'unrestricted', revenue_cap_usd: 1_000_000 }, 'refuse'],
    [{ class: 'unrestricted', territory_excluded: ['EU'] }, 'refuse'],
    [{ class: 'use-restricted', id: 'approved-x', version: 'v1', territory_excluded: ['EU'] }, 'refuse'],
    [{ class: 'revenue-capped', revenue_cap_usd: 10_000_000 }, 'opt-in'],
    [{ class: 'revenue-capped', id: 'approved-cap', version: '1.0', revenue_cap_usd: 5_000_000 }, 'default'],
    [{ class: 'revenue-capped', id: 'approved-cap', version: '2.0', revenue_cap_usd: 5_000_000 }, 'opt-in'],
    [{ class: 'revenue-capped', id: 'approved-cap', version: '1.0', revenue_cap_usd: 1_000_000 }, 'opt-in'],
    [{ class: 'revenue-capped', id: 'approved-label', version: '2.x', revenue_cap_usd: 10_000_000, ai_label_required: true }, 'default'],
    [{ class: 'revenue-capped', id: 'approved-label', version: '2.x', revenue_cap_usd: 10_000_000 }, 'opt-in'],
    [{ class: 'revenue-capped', id: 'approved-attr', version: '1.0', revenue_cap_usd: 1_000_000, attribution_required: true }, 'default'],
    [{ class: 'revenue-capped', id: 'approved-attr', version: '1.0', revenue_cap_usd: 1_000_000 }, 'opt-in'],
    [{ class: 'revenue-capped', id: 'unapproved-cap', version: '1.0', revenue_cap_usd: 1_000_000 }, 'opt-in'],
    [{ class: 'revenue-capped', revenue_cap_usd: true }, 'refuse'],
    [{ class: 'revenue-capped', revenue_cap_usd: -1 }, 'refuse'],
    [{ class: 'revenue-capped', revenue_cap_usd: Number.POSITIVE_INFINITY }, 'refuse'],
    [{ class: 'revenue-capped', revenue_cap_usd: Number.NaN }, 'refuse'],
    [{ class: 'revenue-capped', id: 'approved-cap', version: '1.0', revenue_cap_usd: 5_000_000, commercial_model_use: false }, 'refuse'],
    [{ class: 'revenue-capped', id: 'approved-cap', version: '1.0', revenue_cap_usd: 5_000_000, territory_excluded: ['US'] }, 'refuse'],
    [{ class: 'revenue-capped' }, 'refuse'],
    [{ class: 'territory-limited', territory_excluded: ['EU', 'UK', 'KR'] }, 'refuse'],
    [{ class: 'territory-limited' }, 'refuse'],
    [{ class: 'noncommercial' }, 'refuse'],
    [{ class: 'unstated' }, 'refuse'],
    [{ class: 'made-up' }, 'refuse'],
    [{}, 'refuse'],
  ];

  assert.equal(cases.length, 33);
  for (const [entry, want] of cases) {
    assert.equal(decideLicence(entry, testClasses), want, `entry=${JSON.stringify(entry)}`);
  }
});

test('shipped licence_classes.json approves Decision 36 roster defaults and refuses disqualified classes', () => {
  const classes = loadLicenceClasses();
  assert.equal(
    decideLicence({ id: 'flux-kommunity-1.0', class: 'revenue-capped', version: '1.0', revenue_cap_usd: 5_000_000 }, classes),
    'default',
  );
  assert.equal(
    decideLicence({ id: 'ltx-2-community', class: 'revenue-capped', version: '2.x', revenue_cap_usd: 10_000_000, ai_label_required: true }, classes),
    'default',
  );
  assert.equal(
    decideLicence({ id: 'stability-community', class: 'revenue-capped', version: 'Stability AI Community License', revenue_cap_usd: 1_000_000, attribution_required: true }, classes),
    'default',
  );
  assert.equal(decideLicence({ id: 'mit', class: 'unrestricted' }, classes), 'default');
  assert.equal(decideLicence({ id: 'apache-2.0', class: 'unrestricted' }, classes), 'default');
  assert.equal(
    decideLicence({ id: 'krea-2-community', class: 'revenue-capped', version: '1.0', revenue_cap_usd: 1_000_000 }, classes),
    'opt-in',
  );
  assert.equal(decideLicence({ id: 'minimax-h3', class: 'territory-limited', territory_excluded: ['US'] }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'fibo-2.0-hf', class: 'noncommercial' }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'qwen-image-2.1', class: 'noncommercial' }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'voxtral', class: 'noncommercial' }, classes), 'refuse');
  // Parity with Python truthiness for empty/non-array territory_excluded & non-string id
  assert.equal(decideLicence({ class: 'unrestricted', territory_excluded: [] }, classes), 'default');
  assert.equal(decideLicence({ class: 'unrestricted', territory_excluded: {} }, classes), 'default');
  assert.equal(decideLicence({ class: 'unrestricted', territory_excluded: 'EU' }, classes), 'refuse');
  assert.equal(decideLicence({ class: 'unrestricted', territory_excluded: true }, classes), 'refuse');
  assert.equal(decideLicence({ class: 'unrestricted', territory_excluded: { EU: 1 } }, classes), 'refuse');
  assert.equal(decideLicence({ class: 'use-restricted', id: 123, version: 'v1' }, classes), 'opt-in');
  assert.equal(decideLicence({ class: 'use-restricted', id: ['dinov3-license'], version: 'v1' }, classes), 'opt-in');
});

test('MODEL_WEIGHT_EXTENSIONS blocks all 15 weight formats and python3 licence_policy.py --self-test passes', () => {
  assert.equal(MODEL_WEIGHT_EXTENSIONS.length, 15);
  assert.equal(isModelWeightFile('flux-3-klein.safetensors'), true);
  assert.equal(isModelWeightFile('MODEL.GGUF'), true);
  assert.equal(isModelWeightFile('workflow.json'), false);

  const out = execFileSync('python3', [join(POLICY_DIR, 'licence_policy.py'), '--self-test'], {
    encoding: 'utf8',
  });
  assert.match(out, /0 failure\(s\)/);
});
