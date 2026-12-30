// SPDX-License-Identifier: Apache-2.0
// Validates the reusable ios-build.yml workflow, SHA pinning, deployment target, and sample-app wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const IOS_WORKFLOW_URL = new URL('../.github/workflows/ios-build.yml', import.meta.url);
const SAMPLE_WORKFLOW_URL = new URL('../.github/workflows/sample-app.yml', import.meta.url);

test('ios-build.yml exposes reusable inputs, sets iOS 16 deployment target, and pins actions by SHA', () => {
  const raw = readFileSync(IOS_WORKFLOW_URL, 'utf8');

  for (const required of [
    'workflow_call:',
    'app-dir:',
    'targets:',
    'require-ios-entitlements:',
    'bundle-script:',
    'cargo-features:',
    'aarch64-apple-ios-sim',
    'aarch64-apple-ios',
    'x86_64-apple-ios',
    'IPHONEOS_DEPLOYMENT_TARGET: "16.0"',
    'MACOSX_DEPLOYMENT_TARGET: "13.0"',
    'cargo check --locked --lib --manifest-path "$APP/src-tauri/Cargo.toml" --target "$target" ${feature_args[@]+"${feature_args[@]}"}',
    'store/policy-check.mjs',
    'node_modules/@colorado-startups/character-kit/store/policy-check.mjs',
    '--ios-only',
    '--require-ios-entitlements',
  ]) {
    assert.ok(raw.includes(required), `missing required ios-build.yml fragment: ${required}`);
  }

  // Must stay strictly unsigned with zero App Store submission logic.
  for (const forbidden of [
    'APPLE_CERTIFICATE',
    'APPLE_PROVISIONING_PROFILE',
    'altool',
    'notarytool',
    'codesign',
    'productbuild',
    'xcodebuild archive',
    'xcodebuild -exportArchive',
  ]) {
    assert.equal(raw.includes(forbidden), false, `ios-build.yml must not include ${forbidden}`);
  }

  assert.equal(raw.includes('\u2014'), false, 'ios-build.yml must not contain em dashes');
  assert.equal(raw.includes(' \u2013 '), false, 'ios-build.yml must not contain spaced en dashes');

  const usesLines = [...raw.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  assert.ok(usesLines.length >= 3, 'expected pinned action uses lines');
  for (const ref of usesLines) {
    assert.match(ref, /@[0-9a-f]{40}$/, `action must be pinned by 40-char SHA: ${ref}`);
  }
});

test('sample-app.yml triggers and calls the reusable ios-build.yml workflow', () => {
  const raw = readFileSync(SAMPLE_WORKFLOW_URL, 'utf8');
  const pathRefs = raw.match(/- "\.github\/workflows\/ios-build\.yml"/g) ?? [];
  assert.equal(pathRefs.length, 2, 'expected ios-build.yml in both pull_request and push paths');
  assert.match(raw, /ios:\s*\n\s+uses:\s+\.\/\.github\/workflows\/ios-build\.yml/);
  assert.match(raw, /app-dir:\s*sample-app/);
  assert.match(raw, /targets:\s*aarch64-apple-ios-sim,aarch64-apple-ios/);
});
