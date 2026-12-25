// SPDX-License-Identifier: Apache-2.0
// Validates the reusable linux-build.yml Flatpak builder, AppStream validation, smoke install, and SHA pinning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const WORKFLOW_URL = new URL('../.github/workflows/linux-build.yml', import.meta.url);

test('linux-build.yml exposes Flatpak inputs and builds/verifies .flatpak bundles on x64 and arm64', () => {
  const raw = readFileSync(WORKFLOW_URL, 'utf8');

  for (const inputName of [
    'flatpak-manifest:',
    'flatpak-metainfo:',
    'flatpak-app-id:',
    'extra-release-artifact-pattern:',
  ]) {
    assert.ok(raw.includes(inputName), `missing workflow_call input ${inputName}`);
  }

  assert.match(raw, /build-x64:[\s\S]*?runs-on: ubuntu-24\.04\b/, 'build-x64 must pin ubuntu-24.04');
  const gstMatches = raw.match(/libgstreamer1\.0-0 gstreamer1\.0-plugins-base gstreamer1\.0-plugins-good/g) ?? [];
  assert.equal(gstMatches.length, 2, 'expected GStreamer runtime/plugin deps in both x64 and arm64 jobs');
  assert.ok(raw.includes('if [ ! -d "$extra_dest" ] || [ -z "$(find "$extra_dest" -type f -print -quit)" ]'), 'must handle missing extra download dir cleanly');
  assert.match(raw, /extra-release-assets\n\s+merge-multiple: false/, 'must keep extra artifacts separated to detect cross-artifact collisions');
  assert.ok(raw.includes('basename -- "$f"'), 'must guard basename against leading-dash filenames');
  assert.ok(raw.includes('[ -e "$dest/$base" ] || [ -L "$dest/$base" ]'), 'must guard against symlink collisions');
  assert.ok(raw.includes("No extra release artifacts matched pattern"), 'must guard against empty extra release artifacts');
  assert.ok(raw.includes('Extra release asset collides with existing asset'), 'must reject extra asset filename collisions');

  for (const required of [
    'Install Flatpak build tools',
    'flatpak flatpak-builder appstream ostree',
    'Build and verify x64 Flatpak bundle',
    'Build and verify arm64 Flatpak bundle',
    'appstreamcli validate --no-net --explain "$FLATPAK_METAINFO"',
    'flatpak-builder --user --force-clean --disable-rofiles-fuse --install-deps-from=flathub',
    '--repo="$fp_repo" "$fp_build" "$FLATPAK_MANIFEST"',
    'ostree refs --repo="$fp_repo"',
    'flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo',
    'flatpak install --user -y --noninteractive "$out/$bundle_name"',
    'flatpak info "$app_id//$app_branch"',
    'flatpak uninstall --user -y "$app_id//$app_branch"',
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

test('linux-build.yml preserves relative manifest paths, resolves branches, parses app ids, and avoids em dashes', () => {
  const raw = readFileSync(WORKFLOW_URL, 'utf8');
  assert.match(raw, /fp_stage="\$manifest_dir\/stage"/, 'must stage .deb in-place beside the manifest');
  assert.match(raw, /if \[ -e "\$fp_stage" \] \|\| \[ -L "\$fp_stage" \]/, 'must refuse overwriting an existing stage directory');
  assert.match(raw, /trap 'rm -rf "\$fp_stage"' EXIT/, 'must clean staged dir after Flatpak build');
  assert.match(raw, /app_branch="\$\{app_branch:-master\}"/, 'must default branch to master when absent');
  assert.match(raw, /jq -r '\.id \/\/ \."app-id" \/\/ empty'/, 'must parse top-level JSON id/app-id with jq');
  assert.match(raw, /s\/\[\[:space:\]\]\+#\.\*\$\/\//, 'must strip inline YAML comments from app id');
  assert.match(raw, /\[ -f "\$f" \] && \[ -x "\$f" \]/, 'must check regular executable files in /app/bin');
  assert.equal(raw.includes('\u2014'), false, 'workflow must not contain em dashes');
});
