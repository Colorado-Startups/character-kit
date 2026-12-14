import assert from 'node:assert/strict';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { validateStoreApp } from './policy-check.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const SAMPLE_APP = join(REPO_ROOT, 'sample-app');
const TEMPLATES_DIR = join(__dirname, 'templates');

function buildFixtureStoreApp(dir) {
  cpSync(SAMPLE_APP, dir, { recursive: true, filter: (s) => !/[/\\]target(?:[/\\]|$)/.test(s) });
  const srcTauri = join(dir, 'src-tauri');
  const confPath = join(srcTauri, 'tauri.conf.json');
  const conf = JSON.parse(readFileSync(confPath, 'utf8'));
  conf.version = '1.0.0';
  conf.app.security.csp += "; object-src 'none'";
  conf.bundle.active = true;
  conf.bundle.macOS = { entitlements: './Entitlements.plist' };
  writeFileSync(confPath, JSON.stringify(conf, null, 2));

  copyFileSync(join(TEMPLATES_DIR, 'Entitlements.plist'), join(srcTauri, 'Entitlements.plist'));
  copyFileSync(join(TEMPLATES_DIR, 'Info.plist'), join(srcTauri, 'Info.plist'));
  for (const logo of ['Square44x44Logo.png', 'Square150x150Logo.png', 'StoreLogo.png']) {
    copyFileSync(join(srcTauri, 'icons', '32x32.png'), join(srcTauri, 'icons', logo));
  }
  mkdirSync(join(srcTauri, 'windows'), { recursive: true });
  const rawXml = readFileSync(join(TEMPLATES_DIR, 'AppxManifest.xml'), 'utf8')
    .replaceAll('{{DISPLAY_NAME}}', 'Sample Character')
    .replaceAll('{{DESCRIPTION}}', 'Sample Character Store App')
    .replaceAll('{{APP_ID}}', 'SampleCharacter')
    .replaceAll('{{EXECUTABLE}}', 'sample-character.exe');
  writeFileSync(join(srcTauri, 'windows', 'AppxManifest.xml'), rawXml);
}

test('kit store/templates instantiate cleanly and pass validateStoreApp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-store-ok-'));
  try {
    buildFixtureStoreApp(dir);
    const res = validateStoreApp(dir);
    assert.equal(res.ok, true, res.errors.join('; '));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateStoreApp accepts sample-app in non-store mode and blocks version, manifest, entitlement, and approve ACL violations', () => {
  const baseRes = validateStoreApp(SAMPLE_APP, {
    requireStoreTargets: false,
    requireEntitlements: false,
    requireMsix: false,
  });
  assert.equal(baseRes.ok, true, baseRes.errors.join('; '));

  const dir = mkdtempSync(join(tmpdir(), 'ck-store-bad-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');

    // Break MSIX major version (< 1), Executable mismatch, sandbox entitlement, and approval isolation.
    const confPath = join(srcTauri, 'tauri.conf.json');
    const conf = JSON.parse(readFileSync(confPath, 'utf8'));
    conf.version = '0.2.0';
    writeFileSync(confPath, JSON.stringify(conf, null, 2));

    const xmlPath = join(srcTauri, 'windows', 'AppxManifest.xml');
    writeFileSync(xmlPath, readFileSync(xmlPath, 'utf8').replace('sample-character.exe', 'wrong.exe'));

    const entPath = join(srcTauri, 'Entitlements.plist');
    writeFileSync(entPath, readFileSync(entPath, 'utf8').replace('com.apple.security.app-sandbox', 'com.apple.security.other'));

    const approveCapPath = join(srcTauri, 'capabilities', 'approve.json');
    const approveCap = JSON.parse(readFileSync(approveCapPath, 'utf8'));
    approveCap.permissions.push('allow-secret-get');
    writeFileSync(approveCapPath, JSON.stringify(approveCap, null, 2));

    const bad = validateStoreApp(dir);
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('MSIX requirement')));
    assert.ok(bad.errors.some((e) => e.includes('must match built Cargo target')));
    assert.ok(bad.errors.some((e) => e.includes('app-sandbox')));
    assert.ok(bad.errors.some((e) => e.includes('forbidden permission "allow-secret-get"')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateStoreApp rejects unexpanded template placeholders and missing MSIX logos, and handles Cargo comments and required-features', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-store-bin-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');

    // Trailing comment on [package] header still catches Executable mismatches.
    const cargoPath = join(srcTauri, 'Cargo.toml');
    const origCargo = readFileSync(cargoPath, 'utf8');
    writeFileSync(cargoPath, origCargo.replace('[package]', '[package] # Store shell'));
    const xmlPath = join(srcTauri, 'windows', 'AppxManifest.xml');
    const origXml = readFileSync(xmlPath, 'utf8');
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'wrong.exe'));
    const commentMismatch = validateStoreApp(dir);
    assert.equal(commentMismatch.ok, false);
    assert.ok(commentMismatch.errors.some((e) => e.includes('must match built Cargo target')));

    // Non-default feature-gated [[bin]] target cannot satisfy Store Executable; default feature enables it.
    writeFileSync(
      cargoPath,
      `${origCargo}\n[[bin]]\nname = "diagnostics"\nrequired-features = ["diagnostics"]\n`
    );
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'diagnostics.exe'));
    const unbuiltRes = validateStoreApp(dir);
    assert.equal(unbuiltRes.ok, false);
    assert.ok(unbuiltRes.errors.some((e) => e.includes('must match built Cargo target')));

    writeFileSync(
      cargoPath,
      `${origCargo}\n[features]\ndefault = ["diagnostics"]\ndiagnostics = []\n\n[[bin]]\nname = "diagnostics"\nrequired-features = ["diagnostics"]\n`
    );
    assert.equal(validateStoreApp(dir).ok, true);

    // Unsubstituted build-time placeholder and missing StoreLogo fail cleanly.
    writeFileSync(xmlPath, origXml.replace('Sample Character', '{{DISPLAY_NAME}}'));
    rmSync(join(srcTauri, 'icons', 'StoreLogo.png'));
    const failRes = validateStoreApp(dir);
    assert.equal(failRes.ok, false);
    assert.ok(failRes.errors.some((e) => e.includes('unsubstituted')));
    assert.ok(failRes.errors.some((e) => e.includes('icons/StoreLogo.png')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
