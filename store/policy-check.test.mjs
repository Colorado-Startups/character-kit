import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { evalWindowsCfgKv, isWindowsTargetClause, validateStoreApp } from './policy-check.mjs';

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

test('validateStoreApp handles explicit [[bin]] path override, inferred src/bin targets, default-run, and transitive features', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-store-cargo-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');
    const cargoPath = join(srcTauri, 'Cargo.toml');
    const origCargo = readFileSync(cargoPath, 'utf8');
    const xmlPath = join(srcTauri, 'windows', 'AppxManifest.xml');
    const origXml = readFileSync(xmlPath, 'utf8');

    // 1. Explicit [[bin]] claiming src/main.rs replaces inferred package binary.
    writeFileSync(
      cargoPath,
      `${origCargo}\n[[bin]]\nname = "desktop"\npath = "src/main.rs"\n`
    );
    const oldExeRes = validateStoreApp(dir);
    assert.equal(oldExeRes.ok, false);
    assert.ok(oldExeRes.errors.some((e) => e.includes('must match built Cargo target')));

    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'desktop.exe'));
    assert.equal(validateStoreApp(dir).ok, true);

    // 2. Inferred src/bin/<name>.rs and src/bin/<name>/main.rs without src/main.rs.
    writeFileSync(cargoPath, origCargo);
    rmSync(join(srcTauri, 'src', 'main.rs'));
    mkdirSync(join(srcTauri, 'src', 'bin', 'helper'), { recursive: true });
    writeFileSync(join(srcTauri, 'src', 'bin', 'desktop.rs'), 'fn main() {}\n');
    writeFileSync(join(srcTauri, 'src', 'bin', 'helper', 'main.rs'), 'fn main() {}\n');
    assert.equal(validateStoreApp(dir).ok, true);

    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'helper.exe'));
    assert.equal(validateStoreApp(dir).ok, true);

    // 3. default-run does not exclude other built binaries from tauri build --no-bundle.
    writeFileSync(
      cargoPath,
      `${origCargo.replace('[package]', '[package]\ndefault-run = "dev-tool"')}\n[[bin]]\nname = "dev-tool"\n[[bin]]\nname = "desktop"\n`
    );
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'desktop.exe'));
    assert.equal(validateStoreApp(dir).ok, true);

    // 4. Transitive [features] closure from default enables indirect required-features.
    writeFileSync(
      cargoPath,
      `${origCargo}\n[features]\ndefault = ["desktop"]\ndesktop = ["gui"]\ngui = []\n\n[[bin]]\nname = "desktop"\nrequired-features = ["gui"]\n`
    );
    assert.equal(validateStoreApp(dir).ok, true);

    // 5. Equivalent src/bin/./helper.rs path retires inferred helper.exe cleanly.
    rmSync(join(srcTauri, 'src', 'bin', 'helper'), { recursive: true, force: true });
    writeFileSync(
      cargoPath,
      `${origCargo}\n[[bin]]\nname = "custom"\npath = "src/bin/./helper.rs"\n`
    );
    writeFileSync(join(srcTauri, 'src', 'bin', 'helper.rs'), 'fn main() {}\n');
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'helper.exe'));
    assert.equal(validateStoreApp(dir).ok, false);
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'custom.exe'));
    assert.equal(validateStoreApp(dir).ok, true);

    // 6. Dot-prefixed entries under src/bin are ignored like Cargo.
    writeFileSync(cargoPath, origCargo);
    writeFileSync(join(srcTauri, 'src', 'bin', '.hidden.rs'), 'fn main() {}\n');
    mkdirSync(join(srcTauri, 'src', 'bin', '.secret'), { recursive: true });
    writeFileSync(join(srcTauri, 'src', 'bin', '.secret', 'main.rs'), 'fn main() {}\n');
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', '.hidden.exe'));
    assert.equal(validateStoreApp(dir).ok, false);
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', '.secret.exe'));
    assert.equal(validateStoreApp(dir).ok, false);

    // 7. External dep/feature strings do not satisfy Store Executable offline,
    // while implicit features from Windows-active optional dependencies do (unless dep: suppresses them).
    writeFileSync(
      cargoPath,
      `${origCargo}\n[features]\ndefault = ["tools"]\ntools = ["codec/fast"]\n\n[[bin]]\nname = "helper"\npath = "src/bin/helper.rs"\nrequired-features = ["codec/fast"]\n`
    );
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'helper.exe'));
    assert.equal(validateStoreApp(dir).ok, false);

    writeFileSync(
      cargoPath,
      `${origCargo}\n[dependencies]\ngif = { version = "0.13", optional = true }\n\n[features]\ndefault = ["gif"]\n\n[[bin]]\nname = "viewer"\npath = "src/bin/helper.rs"\nrequired-features = ["gif"]\n`
    );
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'viewer.exe'));
    assert.equal(validateStoreApp(dir).ok, true);

    writeFileSync(
      cargoPath,
      `${origCargo}\n[dependencies]\ngif = { version = "0.13", optional = true }\n\n[features]\ndefault = ["gif"]\ncustom = ["dep:gif"]\n\n[[bin]]\nname = "viewer"\npath = "src/bin/helper.rs"\nrequired-features = ["gif"]\n`
    );
    assert.equal(validateStoreApp(dir).ok, false);

    // 8. Valid XML spacing and single quotes around Application Executable attribute are accepted.
    writeFileSync(cargoPath, origCargo);
    writeFileSync(
      xmlPath,
      origXml.replace('Executable="sample-character.exe"', "Executable = 'helper.exe'")
    );
    assert.equal(validateStoreApp(dir).ok, true);

    // 9. Target-gated optional deps expose implicit features across Cargo targets unless dep: suppresses them.
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'viewer.exe'));
    for (const targetSection of [
      "[target.'cfg(any(windows, unix))'.dependencies]",
      "[target.'cfg(not(unix))'.dependencies]",
      "[target.'cfg(not(windows))'.dependencies]",
      `[target.'cfg(all(windows, target_feature = "sse2", panic = "unwind"))'.dependencies]`,
    ]) {
      writeFileSync(
        cargoPath,
        `${origCargo}\n${targetSection}\ngif = { version = "0.13", optional = true }\n\n[features]\ndefault = ["gif"]\n\n[[bin]]\nname = "viewer"\npath = "src/bin/helper.rs"\nrequired-features = ["gif"]\n`
      );
      assert.equal(validateStoreApp(dir).ok, true);
    }

    writeFileSync(
      cargoPath,
      `${origCargo}\n[target.'cfg(not(windows))'.dependencies.gif]\nversion = "0.13"\noptional = true\n\n[features]\ndefault = ["gif"]\ncustom = ["dep:gif"]\n\n[[bin]]\nname = "viewer"\npath = "src/bin/helper.rs"\nrequired-features = ["gif"]\n`
    );
    assert.equal(validateStoreApp(dir).ok, false);

    // 10. XML comments, CDATA literals, processing instructions, and namespace prefixes work cleanly.
    writeFileSync(cargoPath, origCargo);
    writeFileSync(
      xmlPath,
      origXml
        .replace('<Applications>', '<!-- <Application Executable="old.exe" /> --><Applications>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    assert.equal(validateStoreApp(dir).ok, true);

    // Well-formed CDATA containing literal <!--, unmatched quote, and > does not truncate or spoof Application.
    writeFileSync(
      xmlPath,
      origXml
        .replace(
          '<Applications>',
          '<CustomNote><![CDATA[<!-- \'unclosed > <Application Executable="fake.exe" />]]></CustomNote><Applications>'
        )
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    assert.equal(validateStoreApp(dir).ok, true);

    writeFileSync(
      xmlPath,
      origXml
        .replace('<Applications>', '<!-- unterminated comment <Applications>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    const unterminatedRes = validateStoreApp(dir);
    assert.equal(unterminatedRes.ok, false);
    assert.ok(unterminatedRes.errors.some((e) => e.includes('unterminated XML comment')));

    writeFileSync(
      xmlPath,
      origXml
        .replace('<Applications>', '<CustomNote><![CDATA[unterminated cdata</CustomNote><Applications>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    const badCdataRes = validateStoreApp(dir);
    assert.equal(badCdataRes.ok, false);
    assert.ok(badCdataRes.errors.some((e) => e.includes('unterminated CDATA section')));

    writeFileSync(
      xmlPath,
      origXml
        .replace('<Applications>', '<?custom unterminated pi <Applications>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    const badPiRes = validateStoreApp(dir);
    assert.equal(badPiRes.ok, false);
    assert.ok(badPiRes.errors.some((e) => e.includes('unterminated processing instruction')));

    writeFileSync(
      xmlPath,
      `${origXml.replace('Executable="sample-character.exe"', 'Executable="helper.exe"')}<BrokenTag attr="1"`
    );
    const badTagRes = validateStoreApp(dir);
    assert.equal(badTagRes.ok, false);
    assert.ok(badTagRes.errors.some((e) => e.includes('unterminated XML tag')));

    // Processing instruction with <!--, >, or fake Application tag is safely ignored; quoted > in attrs works;
    // placeholders inside CDATA or PIs are rejected so XML escaping in store-build.yml cannot double-escape.
    writeFileSync(
      xmlPath,
      origXml
        .replace(
          '<Applications>',
          '<?custom <!-- > <Application Executable="fake.exe" /> ?><CustomAttr Label="A > B" /><Applications>'
        )
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    assert.equal(validateStoreApp(dir).ok, true);

    writeFileSync(
      xmlPath,
      origXml
        .replace('{{PUBLISHER_DISPLAY_NAME}}', '<![CDATA[{{PUBLISHER_DISPLAY_NAME}}]]>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    const cdataPhRes = validateStoreApp(dir);
    assert.equal(cdataPhRes.ok, false);
    assert.ok(cdataPhRes.errors.some((e) => e.includes('inside CDATA sections')));

    writeFileSync(
      xmlPath,
      origXml
        .replace('{{PUBLISHER_DISPLAY_NAME}}', '<?custom {{PUBLISHER_DISPLAY_NAME}} ?>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    const piPhRes = validateStoreApp(dir);
    assert.equal(piPhRes.ok, false);
    assert.ok(piPhRes.errors.some((e) => e.includes('missing placeholder {{PUBLISHER_DISPLAY_NAME}}')));

    for (const splitPh of [
      '{{PUBLISHER_DISPLAY_NAME<![CDATA[ & Co.]]>}}',
      '{{PUBLISHER_DISPLAY_NAME<!-- x -->}}',
      '{{PUBLISHER_DISPLAY_NAME<?pi x?>}}',
    ]) {
      writeFileSync(
        xmlPath,
        origXml
          .replace('{{PUBLISHER_DISPLAY_NAME}}', splitPh)
          .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
      );
      const splitRes = validateStoreApp(dir);
      assert.equal(splitRes.ok, false, `Expected split placeholder "${splitPh}" to be rejected`);
      assert.ok(splitRes.errors.some((e) => e.includes('missing placeholder {{PUBLISHER_DISPLAY_NAME}}')));
    }

    writeFileSync(
      xmlPath,
      origXml
        .replace('<rescap:Capability Name="runFullTrust" />', '<?custom <rescap:Capability Name="runFullTrust" /> ?>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    const piCapRes = validateStoreApp(dir);
    assert.equal(piCapRes.ok, false);
    assert.ok(piCapRes.errors.some((e) => e.includes('runFullTrust')));

    writeFileSync(
      xmlPath,
      origXml
        .replace('<Applications>', '<!-- {{EXECUTABLE}} --><Applications>')
        .replace('Executable="sample-character.exe"', 'Executable="helper.exe"')
    );
    assert.equal(validateStoreApp(dir).ok, false);

    writeFileSync(
      xmlPath,
      origXml.replace('Executable="sample-character.exe"', 'Executable="{{executable}}"')
    );
    assert.equal(validateStoreApp(dir).ok, false);

    const prefixedXml = origXml
      .replace(
        '<Package',
        '<Package xmlns:foundation="http://schemas.microsoft.com/appx/manifest/foundation/windows10"'
      )
      .replace('<Application ', '<foundation:Application ')
      .replace('</Application>', '</foundation:Application>')
      .replace('Executable="sample-character.exe"', 'Executable="helper.exe"');
    writeFileSync(xmlPath, prefixedXml);
    assert.equal(validateStoreApp(dir).ok, true);

    writeFileSync(xmlPath, prefixedXml.replace('Executable="helper.exe"', 'Executable="wrong.exe"'));
    assert.equal(validateStoreApp(dir).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateStoreApp enforces wildcard window isolation, prefixed approve permissions, CSP, and non-empty Executable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-store-iso-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');
    const defaultCapPath = join(srcTauri, 'capabilities', 'default.json');
    const approveCapPath = join(srcTauri, 'capabilities', 'approve.json');
    const confPath = join(srcTauri, 'tauri.conf.json');
    const xmlPath = join(srcTauri, 'windows', 'AppxManifest.xml');

    // Prefixed approve permissions allowed in approve.json, forbidden in default.json.
    const origApprove = JSON.parse(readFileSync(approveCapPath, 'utf8'));
    writeFileSync(
      approveCapPath,
      JSON.stringify({
        ...origApprove,
        permissions: ['core:event:allow-listen', 'character-kit:allow-approve-ready', 'character-kit:allow-approve-answer'],
      })
    );
    assert.equal(validateStoreApp(dir).ok, true);

    const origDefault = JSON.parse(readFileSync(defaultCapPath, 'utf8'));
    // Glob patterns beyond literal "*" that match approve-* (including numbered dialogs and literal ^ in Rust glob 0.3) are blocked.
    for (const badGlob of ['*-1', '*-2', '*approve-??', '?pprove-*', '[a]pprove-*', '[^a]pprove-*', '**']) {
      writeFileSync(
        defaultCapPath,
        JSON.stringify({ ...origDefault, windows: [badGlob] })
      );
      const globRes = validateStoreApp(dir);
      assert.equal(globRes.ok, false, `Expected glob "${badGlob}" to be blocked`);
      assert.ok(globRes.errors.some((e) => e.includes('must not match approve-* windows')));
    }
    writeFileSync(
      defaultCapPath,
      JSON.stringify({ ...origDefault, windows: ['main', 'worker-*'] })
    );
    assert.equal(validateStoreApp(dir).ok, true);

    writeFileSync(
      defaultCapPath,
      JSON.stringify({
        ...origDefault,
        windows: ['*'],
        permissions: [...origDefault.permissions, 'character-kit:allow-approve-ready'],
      })
    );
    writeFileSync(approveCapPath, JSON.stringify({ ...origApprove, windows: ['settings'] }));
    const conf = JSON.parse(readFileSync(confPath, 'utf8'));
    conf.app.security.csp += "; style-src 'unsafe-inline'";
    writeFileSync(confPath, JSON.stringify(conf, null, 2));
    writeFileSync(xmlPath, readFileSync(xmlPath, 'utf8').replace('sample-character.exe', ''));

    const bad = validateStoreApp(dir);
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('including "*"')));
    assert.ok(bad.errors.some((e) => e.includes('character-kit:allow-approve-ready')));
    assert.ok(bad.errors.some((e) => e.includes('target only approve-* windows')));
    assert.ok(bad.errors.some((e) => e.includes('unsafe-inline')));
    assert.ok(bad.errors.some((e) => e.includes('non-empty Executable')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('evalWindowsCfgKv, isWindowsTargetClause, and validateStoreApp support x64 and arm64 (aarch64) targets', () => {
  assert.equal(evalWindowsCfgKv('target_arch', 'x86_64'), true);
  assert.equal(evalWindowsCfgKv('target_arch', 'aarch64'), false);
  assert.equal(evalWindowsCfgKv('target_arch', 'aarch64', 'arm64'), true);
  assert.equal(evalWindowsCfgKv('target_arch', 'x86_64', 'arm64'), false);
  assert.equal(evalWindowsCfgKv('target_feature', 'sse2', 'x64'), true);
  assert.equal(evalWindowsCfgKv('target_feature', 'neon', 'x64'), false);
  assert.equal(evalWindowsCfgKv('target_feature', 'neon', 'arm64'), true);
  assert.equal(evalWindowsCfgKv('target_feature', 'sse2', 'arm64'), false);
  assert.equal(evalWindowsCfgKv('target_os', 'windows', 'arm64'), true);
  assert.equal(evalWindowsCfgKv('target_env', 'msvc', 'arm64'), true);
  assert.equal(evalWindowsCfgKv('target_pointer_width', '64', 'arm64'), true);
  assert.equal(evalWindowsCfgKv('target_has_atomic', '128', 'arm64'), true);
  assert.throws(() => evalWindowsCfgKv('target_arch', 'aarch64', 'x86'), RangeError);

  assert.equal(isWindowsTargetClause('cfg(all(windows, target_arch = "aarch64", target_feature = "neon"))', 'arm64'), true);
  assert.equal(isWindowsTargetClause('cfg(all(windows, target_arch = "aarch64", target_feature = "neon"))', 'x64'), false);
  assert.equal(isWindowsTargetClause('cfg(all(windows, target_arch = "x86_64", target_feature = "sse2"))', 'x64'), true);
  assert.equal(isWindowsTargetClause('cfg(all(windows, target_arch = "x86_64", target_feature = "sse2"))', 'arm64'), false);
  assert.equal(isWindowsTargetClause('cfg(not(windows))', 'arm64'), false);
  assert.equal(isWindowsTargetClause('aarch64-pc-windows-msvc', 'arm64'), true);
  assert.equal(isWindowsTargetClause('aarch64-pc-windows-msvc', 'x64'), false);
  assert.equal(isWindowsTargetClause('x86_64-pc-windows-msvc', 'x64'), true);
  assert.equal(isWindowsTargetClause('x86_64-pc-windows-msvc', 'arm64'), false);

  const dir = mkdtempSync(join(tmpdir(), 'ck-store-arm64-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');
    const cargoPath = join(srcTauri, 'Cargo.toml');
    const origCargo = readFileSync(cargoPath, 'utf8');
    const xmlPath = join(srcTauri, 'windows', 'AppxManifest.xml');
    const origXml = readFileSync(xmlPath, 'utf8');

    rmSync(join(srcTauri, 'src', 'main.rs'));
    mkdirSync(join(srcTauri, 'src', 'bin'), { recursive: true });
    writeFileSync(join(srcTauri, 'src', 'bin', 'helper.rs'), 'fn main() {}\n');
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'viewer.exe'));

    // Target-gated optional dependencies across cfg/triple sections still expose implicit features on both x64 and arm64
    // unless suppressed via dep:<name> in [features].
    for (const targetSection of [
      `[target.'cfg(all(windows, target_arch = "aarch64", target_feature = "neon"))'.dependencies]`,
      `[target.'cfg(all(windows, target_arch = "x86_64", target_feature = "sse2"))'.dependencies]`,
      '[target.aarch64-pc-windows-msvc.dependencies]',
    ]) {
      writeFileSync(
        cargoPath,
        `${origCargo}\n${targetSection}\ngif = { version = "0.13", optional = true }\n\n[features]\ndefault = ["gif"]\n\n[[bin]]\nname = "viewer"\npath = "src/bin/helper.rs"\nrequired-features = ["gif"]\n`
      );
      assert.equal(validateStoreApp(dir).ok, true);
      assert.equal(validateStoreApp(dir, { windowsArch: 'x64' }).ok, true);
      assert.equal(validateStoreApp(dir, { windowsArch: 'arm64' }).ok, true);

      writeFileSync(
        cargoPath,
        `${origCargo}\n${targetSection}\ngif = { version = "0.13", optional = true }\n\n[features]\ndefault = ["gif"]\ncustom = ["dep:gif"]\n\n[[bin]]\nname = "viewer"\npath = "src/bin/helper.rs"\nrequired-features = ["gif"]\n`
      );
      assert.equal(validateStoreApp(dir, { windowsArch: 'x64' }).ok, false);
      assert.equal(validateStoreApp(dir, { windowsArch: 'arm64' }).ok, false);
    }

    const badArch = validateStoreApp(dir, { windowsArch: 'x86' });
    assert.equal(badArch.ok, false);
    assert.ok(badArch.errors.some((e) => e.includes('Invalid windowsArch')));

    writeFileSync(cargoPath, origCargo);
    writeFileSync(xmlPath, origXml.replace('sample-character.exe', 'helper.exe'));
    const cliOut = execFileSync(process.execPath, [join(__dirname, 'policy-check.mjs'), '--app-dir', dir, '--windows-arch', 'arm64'], {
      encoding: 'utf8',
    });
    assert.match(cliOut, /store policy check passed/);
    assert.throws(
      () => execFileSync(process.execPath, [join(__dirname, 'policy-check.mjs'), '--app-dir', dir, '--windows-arch', 'x86'], { stdio: 'pipe' }),
      /Invalid windowsArch/
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateStoreApp treats com.apple.security.network.server as opt-in unless loopback OAuth or flag is used', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-store-net-server-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');
    const entPath = join(srcTauri, 'Entitlements.plist');
    const defaultCapPath = join(srcTauri, 'capabilities', 'default.json');
    const entWithServer = readFileSync(entPath, 'utf8');
    const entWithoutServer = entWithServer.replace(
      /\s*<key>com\.apple\.security\.network\.server<\/key>\s*<true\/>/,
      ''
    );

    const baseCap = {
      identifier: 'default',
      windows: ['main'],
      permissions: ['core:default', 'character-kit:allow-iap-catalog', 'character-kit:allow-character-desk-chat'],
    };

    // 1. Non-loopback app omitting network.server passes API and CLI.
    writeFileSync(defaultCapPath, JSON.stringify(baseCap, null, 2));
    writeFileSync(entPath, entWithoutServer);
    const optOutRes = validateStoreApp(dir);
    assert.equal(optOutRes.ok, true, optOutRes.errors.join('; '));
    const cliOk = execFileSync(process.execPath, [join(__dirname, 'policy-check.mjs'), '--app-dir', dir], {
      encoding: 'utf8',
    });
    assert.match(cliOk, /store policy check passed/);

    // 2. Explicit opt-in flag enforces network.server via API and CLI.
    const forcedApi = validateStoreApp(dir, { requireNetworkServer: true });
    assert.equal(forcedApi.ok, false);
    assert.ok(forcedApi.errors.some((e) => e.includes('com.apple.security.network.server')));
    assert.throws(
      () => execFileSync(process.execPath, [join(__dirname, 'policy-check.mjs'), '--app-dir', dir, '--require-network-server'], { stdio: 'pipe' }),
      /com\.apple\.security\.network\.server/
    );

    // 3. Loopback OAuth permissions auto-require network.server.
    for (const perm of [
      'character-kit:allow-oauth-loopback-start',
      'character-kit:allow-cf-connect',
      'character-kit:allow-hf-connect',
      'allow-hf-connect',
      'character-kit:allow-pq-auth-start-login',
      'allow-pq-auth-start-login',
      'character-kit:default',
    ]) {
      writeFileSync(
        defaultCapPath,
        JSON.stringify({ ...baseCap, permissions: ['core:default', perm] }, null, 2)
      );
      writeFileSync(entPath, entWithoutServer);
      const missingRes = validateStoreApp(dir);
      assert.equal(missingRes.ok, false, `Expected ${perm} to require network.server`);
      assert.ok(missingRes.errors.some((e) => e.includes('com.apple.security.network.server')));

      writeFileSync(entPath, entWithServer);
      const presentRes = validateStoreApp(dir);
      assert.equal(presentRes.ok, true, presentRes.errors.join('; '));
    }

    // 4. Grouped capability JSON formats (array and { capabilities: [...] }) still trigger network.server check.
    for (const grouped of [
      [{ ...baseCap, permissions: ['core:default', 'character-kit:default'] }],
      { capabilities: [{ ...baseCap, permissions: ['core:default', 'character-kit:allow-oauth-loopback-start'] }] },
    ]) {
      writeFileSync(defaultCapPath, JSON.stringify(grouped, null, 2));
      writeFileSync(entPath, entWithoutServer);
      const groupedMissing = validateStoreApp(dir);
      assert.equal(groupedMissing.ok, false);
      assert.ok(groupedMissing.errors.some((e) => e.includes('com.apple.security.network.server')));

      writeFileSync(entPath, entWithServer);
      assert.equal(validateStoreApp(dir).ok, true);
    }

    // 4b. Windows-only loopback capability does not force Mac network.server entitlement.
    writeFileSync(
      defaultCapPath,
      JSON.stringify([
        baseCap,
        {
          identifier: 'windows-oauth',
          windows: ['main'],
          platforms: ['windows'],
          permissions: [
            'character-kit:allow-oauth-loopback-start',
            'character-kit:allow-hf-connect',
            'character-kit:allow-pq-auth-start-login',
          ],
        },
      ], null, 2)
    );
    writeFileSync(entPath, entWithoutServer);
    const winOnlyRes = validateStoreApp(dir);
    assert.equal(winOnlyRes.ok, true, winOnlyRes.errors.join('; '));

    // 5. Conflicting CLI flags (--no-store-targets + --require-network-server) fail fast with exit 2.
    assert.throws(
      () => execFileSync(
        process.execPath,
        [join(__dirname, 'policy-check.mjs'), '--app-dir', dir, '--no-store-targets', '--require-network-server'],
        { stdio: 'pipe' }
      ),
      (err) => err.status === 2 && String(err.stderr).includes('Conflicting flags')
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateStoreApp enforces iOS deployment target, staticlib, storekit2, mobile entry point, and iOS entitlements', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-store-ios-'));
  try {
    buildFixtureStoreApp(dir);
    const srcTauri = join(dir, 'src-tauri');
    copyFileSync(join(TEMPLATES_DIR, 'Entitlements.ios.plist'), join(srcTauri, 'Entitlements.ios.plist'));
    copyFileSync(join(TEMPLATES_DIR, 'Info.ios.plist'), join(srcTauri, 'Info.ios.plist'));

    const okRes = validateStoreApp(dir, { requireIos: true });
    assert.equal(okRes.ok, true, okRes.errors.join('; '));

    const cliOk = execFileSync(
      process.execPath,
      [join(__dirname, 'policy-check.mjs'), '--app-dir', dir, '--require-ios', '--no-msix'],
      { encoding: 'utf8' }
    );
    assert.match(cliOk, /store policy check passed/);

    // Sample app passes unsigned iOS check without entitlements or store target version.
    const sampleIos = validateStoreApp(SAMPLE_APP, {
      requireIos: true,
      requireEntitlements: false,
      requireStoreTargets: false,
      requireMsix: false,
    });
    assert.equal(sampleIos.ok, true, sampleIos.errors.join('; '));

    // Break minimumSystemVersion, remove staticlib & storekit2, drop mobile_entry_point,
    // and pollute Entitlements.ios.plist with desktop-only sandbox key.
    const confPath = join(srcTauri, 'tauri.conf.json');
    const conf = JSON.parse(readFileSync(confPath, 'utf8'));
    conf.bundle.iOS.minimumSystemVersion = '14.0';
    writeFileSync(confPath, JSON.stringify(conf, null, 2));

    const cargoPath = join(srcTauri, 'Cargo.toml');
    writeFileSync(
      cargoPath,
      readFileSync(cargoPath, 'utf8')
        .replace('"staticlib", ', '')
        .replace('[target.\'cfg(target_os = "ios")\'.dependencies]', '[target.\'cfg(target_os = "android")\'.dependencies]')
    );

    const libRsPath = join(srcTauri, 'src', 'lib.rs');
    writeFileSync(libRsPath, readFileSync(libRsPath, 'utf8').replace('tauri::mobile_entry_point', 'desktop_only'));

    const iosEntPath = join(srcTauri, 'Entitlements.ios.plist');
    writeFileSync(
      iosEntPath,
      readFileSync(iosEntPath, 'utf8')
        .replace('applinks:auth.example.org', 'applinks:')
        .replace('</dict>', '  <key>com.apple.security.app-sandbox</key>\n  <true/>\n</dict>')
    );

    const bad = validateStoreApp(dir, { requireIos: true });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('minimumSystemVersion')));
    assert.ok(bad.errors.some((e) => e.includes('staticlib')));
    assert.ok(bad.errors.some((e) => e.includes('storekit2')));
    assert.ok(bad.errors.some((e) => e.includes('mobile_entry_point')));
    assert.ok(bad.errors.some((e) => e.includes('desktop-only key')));
    assert.ok(bad.errors.some((e) => e.includes('applinks:<host>')));

    // iOS-only mode passes for 0.1.0 app without macOS plists or MSIX assets.
    const iosOnlyDir = mkdtempSync(join(tmpdir(), 'ck-store-ios-only-'));
    try {
      cpSync(SAMPLE_APP, iosOnlyDir, { recursive: true, filter: (s) => !/[/\\]target(?:[/\\]|$)/.test(s) });
      const iosOnlyTauri = join(iosOnlyDir, 'src-tauri');
      copyFileSync(join(TEMPLATES_DIR, 'Entitlements.ios.plist'), join(iosOnlyTauri, 'Entitlements.ios.plist'));
      copyFileSync(join(TEMPLATES_DIR, 'Info.ios.plist'), join(iosOnlyTauri, 'Info.ios.plist'));
      const cliIosOnly = execFileSync(
        process.execPath,
        [join(__dirname, 'policy-check.mjs'), '--app-dir', iosOnlyDir, '--ios-only', '--require-ios-entitlements'],
        { encoding: 'utf8' }
      );
      assert.match(cliIosOnly, /store policy check passed/);

      // Rejects non-numeric minimumSystemVersion, commented-out mobile_entry_point/storekit2, and misplaced applinks.
      const iosOnlyConf = join(iosOnlyTauri, 'tauri.conf.json');
      const parsedConf = JSON.parse(readFileSync(iosOnlyConf, 'utf8'));
      parsedConf.bundle.iOS.minimumSystemVersion = '16.foo';
      writeFileSync(iosOnlyConf, JSON.stringify(parsedConf, null, 2));
      writeFileSync(
        join(iosOnlyTauri, 'Cargo.toml'),
        readFileSync(join(iosOnlyTauri, 'Cargo.toml'), 'utf8').replaceAll(
          'tauri-plugin-character-kit = { path = "../../crates/tauri-plugin-character-kit", features = ["storekit2"] }',
          '# tauri-plugin-character-kit = { path = "../../crates/tauri-plugin-character-kit", features = ["storekit2"] }'
        )
      );
      writeFileSync(
        join(iosOnlyTauri, 'src', 'lib.rs'),
        readFileSync(join(iosOnlyTauri, 'src', 'lib.rs'), 'utf8').replace(
          '#[cfg_attr(mobile, tauri::mobile_entry_point)]',
          '// #[cfg_attr(mobile, tauri::mobile_entry_point)]'
        )
      );
      writeFileSync(
        join(iosOnlyTauri, 'Entitlements.ios.plist'),
        `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.developer.associated-domains</key><array></array>
  <key>other</key><array><string>applinks:auth.example.org</string><string>webcredentials:auth.example.org</string></array>
</dict></plist>`
      );
      const strictBad = validateStoreApp(iosOnlyDir, { iosOnly: true, requireIosEntitlements: true });
      assert.equal(strictBad.ok, false);
      assert.ok(strictBad.errors.some((e) => e.includes('minimumSystemVersion')));
      assert.ok(strictBad.errors.some((e) => e.includes('storekit2')));
      assert.ok(strictBad.errors.some((e) => e.includes('mobile_entry_point')));
      assert.ok(strictBad.errors.some((e) => e.includes('applinks:<host>')));

      // Multiline Cargo arrays for crate-type and features pass validation.
      const multiDir = mkdtempSync(join(tmpdir(), 'ck-store-ios-multi-'));
      try {
        cpSync(SAMPLE_APP, multiDir, { recursive: true, filter: (s) => !/[/\\]target(?:[/\\]|$)/.test(s) });
        const multiTauri = join(multiDir, 'src-tauri');
        copyFileSync(join(TEMPLATES_DIR, 'Entitlements.ios.plist'), join(multiTauri, 'Entitlements.ios.plist'));
        copyFileSync(join(TEMPLATES_DIR, 'Info.ios.plist'), join(multiTauri, 'Info.ios.plist'));
        const multiCargo = readFileSync(join(multiTauri, 'Cargo.toml'), 'utf8')
          .replace(
            'crate-type = ["staticlib", "cdylib", "rlib"]',
            'crate-type = [\n  "staticlib",\n  "cdylib",\n  "rlib",\n]'
          )
          .replace(
            '[target.\'cfg(target_os = "ios")\'.dependencies]\ntauri-plugin-character-kit = { path = "../../crates/tauri-plugin-character-kit", features = ["storekit2"] }',
            '[target.\'cfg(target_os = "ios")\'.dependencies.tauri-plugin-character-kit]\npath = "../../crates/tauri-plugin-character-kit"\nfeatures = [\n  "storekit2",\n]'
          );
        writeFileSync(join(multiTauri, 'Cargo.toml'), multiCargo);
        const multiRes = validateStoreApp(multiDir, { iosOnly: true, requireIosEntitlements: true });
        assert.equal(multiRes.ok, true, multiRes.errors.join('; '));

        // Nested multiline inline table closes at outer brace, not inner table brace.
        const nestedCargo = readFileSync(multiTauri + '/Cargo.toml', 'utf8').replace(
          '[target.\'cfg(target_os = "ios")\'.dependencies.tauri-plugin-character-kit]\npath = "../../crates/tauri-plugin-character-kit"\nfeatures = [\n  "storekit2",\n]',
          '[target.\'cfg(target_os = "ios")\'.dependencies]\ntauri-plugin-character-kit = {\n  path = "../../crates/tauri-plugin-character-kit",\n  meta = { a = 1 },\n  features = ["storekit2"],\n}'
        );
        writeFileSync(join(multiTauri, 'Cargo.toml'), nestedCargo);
        const nestedRes = validateStoreApp(multiDir, { iosOnly: true, requireIosEntitlements: true });
        assert.equal(nestedRes.ok, true, nestedRes.errors.join('; '));

        // Scalar crate-type, commented-out associated-domains, and hyphen-only domains fail.
        writeFileSync(
          join(multiTauri, 'Cargo.toml'),
          readFileSync(join(multiTauri, 'Cargo.toml'), 'utf8').replace(
            'crate-type = [\n  "staticlib",\n  "cdylib",\n  "rlib",\n]',
            'crate-type = "staticlib"'
          )
        );
        writeFileSync(
          join(multiTauri, 'Entitlements.ios.plist'),
          `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <!-- <key>com.apple.developer.associated-domains</key><array><string>applinks:auth.example.org</string><string>webcredentials:auth.example.org</string></array> -->
</dict></plist>`
        );
        const commentedRes = validateStoreApp(multiDir, { iosOnly: true, requireIosEntitlements: true });
        assert.equal(commentedRes.ok, false);
        assert.ok(commentedRes.errors.some((e) => e.includes('staticlib')));
        assert.ok(commentedRes.errors.some((e) => e.includes('missing com.apple.developer.associated-domains')));

        writeFileSync(
          join(multiTauri, 'Entitlements.ios.plist'),
          `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>com.apple.developer.associated-domains</key><array>
    <string>applinks:-.-</string>
    <string>webcredentials:-.-</string>
  </array>
</dict></plist>`
        );
        const hyphenRes = validateStoreApp(multiDir, { iosOnly: true, requireIosEntitlements: true });
        assert.equal(hyphenRes.ok, false);
        assert.ok(hyphenRes.errors.some((e) => e.includes('applinks:<host>')));
        assert.ok(hyphenRes.errors.some((e) => e.includes('webcredentials:<host>')));
      } finally {
        rmSync(multiDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(iosOnlyDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
