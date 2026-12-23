// SPDX-License-Identifier: Apache-2.0
// Validates the reusable linux-build.yml Flatpak builder, AppStream validation, smoke install, and SHA pinning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const WORKFLOW_URL = new URL('../.github/workflows/linux-build.yml', import.meta.url);

test('linux-build.yml exposes Flatpak inputs and builds/verifies .flatpak bundles on x64 and arm64', () => {
  const raw = readFileSync(WORKFLOW_URL, 'utf8');

  for (const inputName of ['flatpak-manifest:', 'flatpak-metainfo:', 'flatpak-app-id:']) {
    assert.ok(raw.includes(inputName), `missing workflow_call input ${inputName}`);
  }

  for (const required of [
    'Install Flatpak build tools',
    'flatpak flatpak-builder appstream',
    'Build and verify x64 Flatpak bundle',
    'Build and verify arm64 Flatpak bundle',
    'appstreamcli validate --no-net --explain "$FLATPAK_METAINFO"',
    'flatpak-builder --user --force-clean --disable-rofiles-fuse --install-deps-from=flathub',
    'flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo',
    'flatpak install --user -y --noninteractive "$out/$bundle_name"',
    'flatpak info "$app_id"',
    'flatpak uninstall --user -y "$app_id"',
    'sha256sum -- * > SHA256SUMS-x64.txt',
    'sha256sum -- * > SHA256SUMS-arm64.txt',
  ]) {
    assert.ok(raw.includes(required), `missing required Flatpak step fragment: ${required}`);
  }

  const bundleAssertions = raw.match(/name '\*\.flatpak' -print -quit/g) ?? [];
  assert.equal(bundleAssertions.length, 2, 'expected .flatpak assertion in both x64 and arm64 collect steps');

  const usesLines = [...raw.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  assert.ok(usesLines.length >= 6, 'expected action uses lines');
  for (const ref of usesLines) {
    assert.match(ref, /@[0-9a-f]{40}$/, `action must be pinned by 40-char SHA: ${ref}`);
  }
});

test('linux-build.yml handles both YAML and JSON Flatpak app ids, root manifests, and avoids em dashes', () => {
  const raw = readFileSync(WORKFLOW_URL, 'utf8');
  assert.match(raw, /if \[ "\$manifest_dir" = "\." \]/, 'must guard repo-root manifests against copying full repo');
  assert.match(raw, /jq -r '\.id \/\/ \."app-id" \/\/ empty'/, 'must parse top-level JSON id/app-id with jq');
  assert.match(raw, /s\/\[\[:space:\]\]\+#\.\*\$\/\//, 'must strip inline YAML comments from app id');
  assert.match(raw, /\[ -f "\$f" \] && \[ -x "\$f" \]/, 'must check regular executable files in /app/bin');
  assert.equal(raw.includes('\u2014'), false, 'workflow must not contain em dashes');
});
