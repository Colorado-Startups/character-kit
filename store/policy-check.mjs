#!/usr/bin/env node
/**
 * Shared App Store and Microsoft Store policy validator for Tauri 2 desktop shells.
 * Validates tauri.conf.json, Apple Entitlements.plist & Info.plist, Windows AppxManifest.xml,
 * binary/manifest alignment, icon headers, and main vs. approve-* capability isolation.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_APPROVE_PERMS = new Set([
  'core:event:allow-listen',
  'core:event:allow-unlisten',
  'character-kit:approve',
  'character-kit:allow-approve-ready',
  'character-kit:allow-approve-answer',
  'allow-approve-ready',
  'allow-approve-answer',
]);
const APPROVAL_ONLY_PERMS = new Set([
  'character-kit:approve',
  'character-kit:allow-approve-ready',
  'character-kit:allow-approve-answer',
  'allow-approve-ready',
  'allow-approve-answer',
]);
const LOOPBACK_OAUTH_PERMS = new Set([
  'character-kit:default',
  'character-kit:allow-cf-connect',
  'allow-cf-connect',
  'character-kit:allow-hf-connect',
  'allow-hf-connect',
  'character-kit:allow-pq-auth-start-login',
  'allow-pq-auth-start-login',
  'character-kit:allow-oauth-loopback-start',
  'allow-oauth-loopback-start',
  'character-kit:allow-oauth-loopback-wait',
  'allow-oauth-loopback-wait',
]);
const STORE_REQUIRED_PLACEHOLDERS = [
  '{{IDENTITY_NAME}}',
  '{{VERSION}}',
  '{{PUBLISHER}}',
  '{{PUBLISHER_DISPLAY_NAME}}',
];

function checkPngHeader(buf, label, errors) {
  if (buf.length < 33) {
    errors.push(`${label}: PNG shorter than 33-byte IHDR minimum`);
    return;
  }
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) {
    errors.push(`${label}: invalid PNG signature`);
    return;
  }
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    errors.push(`${label}: missing IHDR header chunk`);
    return;
  }
  const colorType = buf[25];
  if (colorType !== 6) {
    errors.push(`${label}: PNG colorType must be 6 (RGBA), got ${colorType}`);
  }
}

function checkIcoHeader(buf, label, errors) {
  if (buf.length < 22 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) {
    errors.push(`${label}: invalid ICO header`);
    return;
  }
  const count = buf.readUInt16LE(4);
  if (count === 0 || buf.length < 6 + count * 16) {
    errors.push(`${label}: truncated ICO directory`);
    return;
  }
  for (let i = 0; i < count; i += 1) {
    const off = 6 + i * 16;
    const size = buf.readUInt32LE(off + 8);
    const imgOff = buf.readUInt32LE(off + 12);
    if (size === 0 || imgOff + size > buf.length) {
      errors.push(`${label}: ICO entry ${i} out of bounds`);
    }
  }
}

function validateStoreVersion(version, errors) {
  const parts = String(version ?? '').split('.');
  if (
    parts.length !== 3 ||
    parts.some((p) => !/^\d+$/.test(p) || Number(p) > 65535) ||
    Number(parts[0]) < 1
  ) {
    errors.push(`tauri.conf.json version "${version}" fails MSIX requirement (x.y.z with x >= 1, parts <= 65535)`);
  }
}

function validateCsp(csp, errors) {
  const raw = String(csp ?? '');
  if (!/default-src\s+'self'/.test(raw)) {
    errors.push('tauri.conf.json app.security.csp must restrict default-src to self');
  }
  if (!/base-uri\s+'none'/.test(raw)) {
    errors.push("tauri.conf.json app.security.csp must include base-uri 'none'");
  }
  if (!/form-action\s+'none'/.test(raw)) {
    errors.push("tauri.conf.json app.security.csp must include form-action 'none'");
  }
  if (/'unsafe-inline'|'unsafe-eval'/.test(raw) || /(?:^|[\s;])\*(?:[\s;]|$)/.test(raw)) {
    errors.push("tauri.conf.json app.security.csp must not allow 'unsafe-inline', 'unsafe-eval', or * wildcards");
  }
}

function matchCharClass(pattern, idx, ch) {
  let i = idx + 1;
  let negate = false;
  if (i < pattern.length && pattern[i] === '!') {
    negate = true;
    i += 1;
  }
  let matched = false;
  while (i < pattern.length) {
    if (pattern[i] === ']' && i > idx + (negate ? 2 : 1)) {
      return { matched: negate ? !matched : matched, nextIdx: i + 1 };
    }
    if (i + 2 < pattern.length && pattern[i + 1] === '-' && pattern[i + 2] !== ']') {
      if (ch >= pattern[i] && ch <= pattern[i + 2]) matched = true;
      i += 3;
    } else {
      if (ch === pattern[i]) matched = true;
      i += 1;
    }
  }
  return { matched: ch === '[', nextIdx: idx + 1 };
}

const APPROVE_PREFIX = 'approve-';

function charClassHasMatch(pattern, idx) {
  let nextIdx = idx + 1;
  for (let code = 32; code <= 126; code += 1) {
    const cls = matchCharClass(pattern, idx, String.fromCharCode(code));
    nextIdx = cls.nextIdx;
    if (cls.matched) return { any: true, nextIdx };
  }
  return { any: false, nextIdx };
}

function windowGlobMatchesApprove(pattern) {
  const p = String(pattern ?? '');
  if (!p) return false;
  const m = p.length;
  const memo = new Map();
  const dp = (pi, stage) => {
    const key = `${pi}:${stage}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (pi === m) {
      res = stage === APPROVE_PREFIX.length;
    } else if (stage < APPROVE_PREFIX.length) {
      const ch = APPROVE_PREFIX[stage];
      if (p[pi] === '*') {
        res = dp(pi + 1, stage) || dp(pi, stage + 1);
      } else if (p[pi] === '?') {
        res = dp(pi + 1, stage + 1);
      } else if (p[pi] === '[') {
        const cls = matchCharClass(p, pi, ch);
        res = cls.matched && dp(cls.nextIdx, stage + 1);
      } else {
        res = p[pi] === ch && dp(pi + 1, stage + 1);
      }
    } else if (p[pi] === '[') {
      const cls = charClassHasMatch(p, pi);
      res = cls.any && dp(cls.nextIdx, stage);
    } else {
      res = dp(pi + 1, stage);
    }
    memo.set(key, res);
    return res;
  };
  return dp(0, 0);
}

function validateCapabilities(srcTauriDir, errors) {
  const capDir = join(srcTauriDir, 'capabilities');
  let usesLoopbackOAuth = false;
  if (!existsSync(capDir)) {
    errors.push('Missing src-tauri/capabilities directory');
    return { usesLoopbackOAuth };
  }
  const files = readdirSync(capDir).filter((name) => name.endsWith('.json'));
  if (files.length === 0) {
    errors.push('src-tauri/capabilities contains no .json capability files');
    return { usesLoopbackOAuth };
  }
  for (const name of files) {
    const parsed = JSON.parse(readFileSync(join(capDir, name), 'utf8'));
    const entries = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.capabilities)
        ? parsed.capabilities
        : [parsed];
    for (const cap of entries) {
      if (!cap || typeof cap !== 'object') {
        errors.push(`capabilities/${name}: capability entry must be an object`);
        continue;
      }
      const windows = Array.isArray(cap.windows) ? cap.windows : [];
      const perms = Array.isArray(cap.permissions)
        ? cap.permissions.map((p) => (typeof p === 'string' ? p : p?.identifier))
        : [];
      const isApproveCap = cap.identifier === 'approve' || windows.some((w) => String(w).startsWith('approve'));
      if (isApproveCap) {
        if (windows.length === 0 || windows.some((w) => !String(w).startsWith('approve-'))) {
          errors.push(`capabilities/${name}: approval capability must target only approve-* windows`);
        }
        for (const perm of perms) {
          if (!SAFE_APPROVE_PERMS.has(perm)) {
            errors.push(`capabilities/${name}: forbidden permission "${perm}" in approval window`);
          }
        }
      } else {
        if (windows.some((w) => windowGlobMatchesApprove(w))) {
          errors.push(`capabilities/${name}: non-approval capability must not match approve-* windows (including "*")`);
        }
        const appliesToMac = !Array.isArray(cap.platforms)
          || cap.platforms.length === 0
          || cap.platforms.some((plat) => String(plat).toLowerCase() === 'macos');
        for (const perm of perms) {
          if (appliesToMac && LOOPBACK_OAUTH_PERMS.has(perm)) {
            usesLoopbackOAuth = true;
          }
          if (APPROVAL_ONLY_PERMS.has(perm)) {
            errors.push(`capabilities/${name}: main/other windows must never receive approval-only permission "${perm}"`);
            break;
          }
        }
      }
    }
  }
  return { usesLoopbackOAuth };
}

/**
 * Validates one Tauri 2 app folder (`src-tauri/`) against Store packaging and isolation rules.
 * @param {string} appDir
 * @param {{ requireStoreTargets?: boolean, requireEntitlements?: boolean, requireMsix?: boolean, requireNetworkServer?: boolean, requireIos?: boolean, iosOnly?: boolean, requireIosEntitlements?: boolean, requireIosStoreKit2?: boolean, windowsArch?: 'x64' | 'arm64' }} [opts]
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateStoreApp(appDir, opts = {}) {
  const iosOnly = opts.iosOnly ?? false;
  const requireStoreTargets = iosOnly ? false : (opts.requireStoreTargets ?? true);
  const requireEntitlements = iosOnly ? false : (opts.requireEntitlements ?? true);
  const requireMsix = iosOnly ? false : (opts.requireMsix ?? true);
  const requireIos = iosOnly ? true : (opts.requireIos ?? false);
  const requireIosEntitlements = opts.requireIosEntitlements ?? (iosOnly ? false : requireEntitlements);
  const requireIosStoreKit2 = opts.requireIosStoreKit2 ?? true;
  const windowsArch = opts.windowsArch ?? 'x64';
  if (windowsArch !== 'x64' && windowsArch !== 'arm64') {
    return { ok: false, errors: [`Invalid windowsArch "${windowsArch}": expected "x64" or "arm64"`] };
  }
  const errors = [];
  const srcTauri = join(resolve(appDir), 'src-tauri');

  const confPath = join(srcTauri, 'tauri.conf.json');
  if (!existsSync(confPath)) {
    return { ok: false, errors: [`Missing ${confPath}`] };
  }
  const conf = JSON.parse(readFileSync(confPath, 'utf8'));
  if (requireStoreTargets) {
    validateStoreVersion(conf.version, errors);
  }
  validateCsp(conf?.app?.security?.csp, errors);

  const icons = Array.isArray(conf?.bundle?.icon) ? conf.bundle.icon : [];
  if (icons.length === 0) {
    errors.push('tauri.conf.json bundle.icon list cannot be empty');
  }
  for (const relIcon of icons) {
    const iconPath = join(srcTauri, relIcon);
    if (!existsSync(iconPath) || statSync(iconPath).size === 0) {
      errors.push(`Missing or empty icon referenced by tauri.conf.json: ${relIcon}`);
      continue;
    }
    const buf = readFileSync(iconPath);
    if (relIcon.endsWith('.png')) {
      checkPngHeader(buf, relIcon, errors);
    } else if (relIcon.endsWith('.icns') && buf.subarray(0, 4).toString('ascii') !== 'icns') {
      errors.push(`${relIcon}: invalid icns magic bytes`);
    } else if (relIcon.endsWith('.ico')) {
      checkIcoHeader(buf, relIcon, errors);
    }
  }

  const capInfo = validateCapabilities(srcTauri, errors);
  const requireNetworkServer = opts.requireNetworkServer ?? capInfo.usesLoopbackOAuth;

  if (requireEntitlements) {
    const relEnt = conf?.bundle?.macOS?.entitlements;
    const entPath = relEnt ? resolve(srcTauri, relEnt) : join(srcTauri, 'Entitlements.plist');
    if (!existsSync(entPath)) {
      errors.push('Missing Apple Entitlements.plist');
    } else {
      const plist = readFileSync(entPath, 'utf8');
      const requiredKeys = [
        'com.apple.security.app-sandbox',
        'com.apple.security.network.client',
      ];
      if (requireNetworkServer) {
        requiredKeys.push('com.apple.security.network.server');
      }
      for (const key of requiredKeys) {
        const re = new RegExp(`<key>${key.replaceAll('.', '\\.')}</key>\\s*<true/>`);
        if (!re.test(plist)) {
          errors.push(`Entitlements.plist missing <true/> for ${key}`);
        }
      }
      if (
        !/<key>com\.apple\.security\.files\.(?:downloads|user-selected)\.read-write<\/key>\s*<true\/>/.test(plist)
      ) {
        errors.push('Entitlements.plist must allow user-selected or downloads read-write');
      }
    }

    const infoPath = join(srcTauri, 'Info.plist');
    if (!existsSync(infoPath)) {
      errors.push('Missing Apple Info.plist');
    } else {
      const info = readFileSync(infoPath, 'utf8');
      if (!/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/.test(info)) {
        errors.push('Info.plist must declare ITSAppUsesNonExemptEncryption = <false/>');
      }
    }
  }

  if (requireMsix) {
    for (const logo of ['Square44x44Logo.png', 'Square150x150Logo.png', 'StoreLogo.png']) {
      const logoPath = join(srcTauri, 'icons', logo);
      if (!existsSync(logoPath) || statSync(logoPath).size === 0) {
        errors.push(`Missing or empty MSIX asset icons/${logo}`);
      } else {
        checkPngHeader(readFileSync(logoPath), `icons/${logo}`, errors);
      }
    }

    const manifestPath = join(srcTauri, 'windows', 'AppxManifest.xml');
    const cargoPath = join(srcTauri, 'Cargo.toml');
    if (!existsSync(manifestPath)) {
      errors.push('Missing windows/AppxManifest.xml');
    } else {
      const rawXml = readFileSync(manifestPath, 'utf8');
      const { cleanXml: xml, elements: xmlElements } = parseXmlStructure(rawXml, errors);
      for (const ph of STORE_REQUIRED_PLACEHOLDERS) {
        if (!xml.includes(ph)) {
          errors.push(`AppxManifest.xml missing placeholder ${ph}`);
        }
      }
      if (!/<rescap:Capability\s+Name="runFullTrust"\s*\/>/.test(xml)) {
        errors.push('AppxManifest.xml missing runFullTrust capability');
      }
      if (!/MinVersion="10\.0\.19041\.0"/.test(xml)) {
        errors.push('AppxManifest.xml TargetDeviceFamily MinVersion must be 10.0.19041.0');
      }
      if (!/uap10:RuntimeBehavior="packagedClassicApp"/.test(xml) || !/uap10:TrustLevel="mediumIL"/.test(xml)) {
        errors.push('AppxManifest.xml Application must set packagedClassicApp and mediumIL');
      }
      const substituted = rawXml
        .replaceAll('{{IDENTITY_NAME}}', 'Placeholder.App')
        .replaceAll('{{VERSION}}', '1.0.0.0')
        .replaceAll('{{PUBLISHER}}', 'CN=Placeholder')
        .replaceAll('{{PUBLISHER_DISPLAY_NAME}}', 'Placeholder');
      if (/\{\{[A-Za-z0-9_]+\}\}/.test(substituted)) {
        errors.push('AppxManifest.xml retains unsubstituted {{...}} placeholder');
      }
      if (existsSync(cargoPath)) {
        const validExes = cargoExecutableNames(readFileSync(cargoPath, 'utf8'), srcTauri);
        const FOUNDATION_NS = 'http://schemas.microsoft.com/appx/manifest/foundation/windows10';
        const appElements = xmlElements.filter(
          (el) =>
            el.localName === 'Application' &&
            ((el.prefix === '' && (!el.ns[''] || el.ns[''] === FOUNDATION_NS)) ||
              (el.prefix !== '' && el.ns[el.prefix] === FOUNDATION_NS))
        );
        if (validExes.length === 0) {
          errors.push('Cargo.toml declares no default-enabled Store executable');
        } else if (appElements.length === 0) {
          errors.push('AppxManifest.xml missing foundation Application element');
        } else {
          for (const appEl of appElements) {
            const exeVal = String(appEl.attrs.Executable ?? '').trim();
            if (!exeVal) {
              errors.push('AppxManifest.xml Application missing non-empty Executable attribute');
            } else if (!validExes.includes(exeVal)) {
              errors.push(
                `AppxManifest.xml Executable "${exeVal}" must match built Cargo target (${validExes.join(', ')})`
              );
            }
          }
        }
      }
    }
  }

  if (requireIos) {
    validateIosApp(srcTauri, conf, { requireIosEntitlements, requireIosStoreKit2 }, errors);
  }

  return { ok: errors.length === 0, errors };
}

function stripRustComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
}

function findIosEntitlementsPath(srcTauri, conf) {
  const genApple = join(srcTauri, 'gen', 'apple');
  if (existsSync(genApple)) {
    for (const entry of readdirSync(genApple, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('_iOS')) {
        const candidate = join(genApple, entry.name, `${entry.name}.entitlements`);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  const relIosEnt = conf?.bundle?.iOS?.entitlements;
  if (relIosEnt) return resolve(srcTauri, relIosEnt);
  return join(srcTauri, 'Entitlements.ios.plist');
}

function tomlDelimiterDelta(str, openCh, closeCh) {
  let delta = 0;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote === '"' && ch === '\\' && !escaped) {
      escaped = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && !escaped) {
      quote = quote === ch ? '' : quote || ch;
    } else if (!quote) {
      if (ch === openCh) delta += 1;
      else if (ch === closeCh) delta -= 1;
    }
    escaped = false;
  }
  return delta;
}

function stripXmlComments(rawXml, fileLabel, errors) {
  const parts = [];
  let i = 0;
  while (i < rawXml.length) {
    const start = rawXml.indexOf('<!--', i);
    if (start === -1) {
      parts.push(rawXml.slice(i));
      break;
    }
    parts.push(rawXml.slice(i, start));
    const end = rawXml.indexOf('-->', start + 4);
    if (end === -1) {
      errors.push(`${fileLabel} has unterminated XML comment`);
      break;
    }
    i = end + 3;
  }
  return parts.join('');
}

function validateIosCargo(cargo, requireIosStoreKit2, errors) {
  let section = '';
  let hasLibStaticlib = false;
  let hasIosStoreKit2 = false;
  let pendingKey = '';
  let pendingVal = '';
  let pendingOpen = '';
  let pendingClose = '';
  let pendingDepth = 0;

  const inspectEntry = (key, rawVal) => {
    const trimmed = rawVal.trim();
    if (section === '[lib]' && key === 'crate-type') {
      if (trimmed.startsWith('[') && parseTomlStringArray(trimmed).includes('staticlib')) {
        hasLibStaticlib = true;
      }
    }
    const isIosTargetDeps = section === `[target.'cfg(target_os="ios")'.dependencies]`;
    const isIosPluginTable = section === `[target.'cfg(target_os="ios")'.dependencies.tauri-plugin-character-kit]`;
    if (isIosTargetDeps && key === 'tauri-plugin-character-kit') {
      const featMatch = /features\s*=\s*(\[[^\]]*\])/.exec(trimmed);
      if (featMatch && parseTomlStringArray(featMatch[1]).includes('storekit2')) {
        hasIosStoreKit2 = true;
      }
    } else if (isIosPluginTable && key === 'features') {
      if (trimmed.startsWith('[') && parseTomlStringArray(trimmed).includes('storekit2')) {
        hasIosStoreKit2 = true;
      }
    }
  };

  for (const rawLine of cargo.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine);
    if (!line) continue;
    if (pendingKey) {
      pendingVal += ` ${line}`;
      pendingDepth += tomlDelimiterDelta(line, pendingOpen, pendingClose);
      if (pendingDepth <= 0) {
        inspectEntry(pendingKey, pendingVal);
        pendingKey = '';
        pendingVal = '';
        pendingOpen = '';
        pendingClose = '';
        pendingDepth = 0;
      }
      continue;
    }
    const secMatch = /^(\[\[?\s*[^\]]+\s*\]\]?)$/.exec(line);
    if (secMatch) {
      section = secMatch[1].replace(/\s+/g, '');
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const val = kv[2].trim();
    if (val.startsWith('[')) {
      const depth = tomlDelimiterDelta(val, '[', ']');
      if (depth > 0) {
        pendingKey = kv[1];
        pendingVal = val;
        pendingOpen = '[';
        pendingClose = ']';
        pendingDepth = depth;
      } else {
        inspectEntry(kv[1], val);
      }
    } else if (val.startsWith('{')) {
      const depth = tomlDelimiterDelta(val, '{', '}');
      if (depth > 0) {
        pendingKey = kv[1];
        pendingVal = val;
        pendingOpen = '{';
        pendingClose = '}';
        pendingDepth = depth;
      } else {
        inspectEntry(kv[1], val);
      }
    } else {
      inspectEntry(kv[1], val);
    }
  }
  if (!hasLibStaticlib) {
    errors.push('Cargo.toml [lib] must include "staticlib" in crate-type for iOS builds');
  }
  if (requireIosStoreKit2 && !hasIosStoreKit2) {
    errors.push('Cargo.toml [target.\'cfg(target_os = "ios")\'.dependencies] must enable storekit2 on tauri-plugin-character-kit');
  }
}

function validateIosApp(srcTauri, conf, { requireIosEntitlements, requireIosStoreKit2 }, errors) {
  const minIosRaw = String(conf?.bundle?.iOS?.minimumSystemVersion ?? '').trim();
  const verMatch = /^(\d+)(?:\.\d+)*$/.exec(minIosRaw);
  const major = verMatch ? Number(verMatch[1]) : NaN;
  if (!verMatch || Number.isNaN(major) || major < 16) {
    errors.push(`tauri.conf.json bundle.iOS.minimumSystemVersion must be >= 16.0 (got "${minIosRaw || 'missing'}")`);
  }

  const cargoPath = join(srcTauri, 'Cargo.toml');
  if (!existsSync(cargoPath)) {
    errors.push('Missing src-tauri/Cargo.toml for iOS target validation');
  } else {
    validateIosCargo(readFileSync(cargoPath, 'utf8'), requireIosStoreKit2, errors);
  }

  const libRsPath = join(srcTauri, 'src', 'lib.rs');
  if (!existsSync(libRsPath)) {
    errors.push('Missing src-tauri/src/lib.rs for iOS mobile entry point validation');
  } else {
    const libRs = stripRustComments(readFileSync(libRsPath, 'utf8'));
    if (!/tauri::mobile_entry_point/.test(libRs)) {
      errors.push('src-tauri/src/lib.rs must declare #[cfg_attr(mobile, tauri::mobile_entry_point)] for iOS builds');
    }
  }

  if (requireIosEntitlements) {
    const iosEntPath = findIosEntitlementsPath(srcTauri, conf);
    if (!existsSync(iosEntPath)) {
      errors.push('Missing iOS Entitlements.ios.plist');
    } else {
      const plist = stripXmlComments(readFileSync(iosEntPath, 'utf8'), 'Entitlements.ios.plist', errors);
      for (const desktopOnly of ['com.apple.security.app-sandbox', 'com.apple.security.network.server']) {
        if (plist.includes(desktopOnly)) {
          errors.push(`Entitlements.ios.plist must not include desktop-only key ${desktopOnly}`);
        }
      }
      const assocMatch = /<key>com\.apple\.developer\.associated-domains<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist);
      if (!assocMatch) {
        errors.push('Entitlements.ios.plist missing com.apple.developer.associated-domains');
      } else {
        const assocBody = assocMatch[1];
        const domainPattern = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+';
        if (!new RegExp(`<string>applinks:${domainPattern}<\\/string>`).test(assocBody)) {
          errors.push('Entitlements.ios.plist associated-domains missing valid applinks:<host> entry');
        }
        if (!new RegExp(`<string>webcredentials:${domainPattern}<\\/string>`).test(assocBody)) {
          errors.push('Entitlements.ios.plist associated-domains missing valid webcredentials:<host> entry');
        }
      }
    }

    const iosInfoPath = join(srcTauri, 'Info.ios.plist');
    const fallbackInfoPath = join(srcTauri, 'Info.plist');
    const infoPath = existsSync(iosInfoPath) ? iosInfoPath : fallbackInfoPath;
    if (!existsSync(infoPath)) {
      errors.push('Missing iOS Info.ios.plist (or Info.plist)');
    } else {
      const info = stripXmlComments(readFileSync(infoPath, 'utf8'), 'Info.plist', errors);
      if (!/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/.test(info)) {
        errors.push('iOS Info.plist must declare ITSAppUsesNonExemptEncryption = <false/>');
      }
    }
  }
}

function stripTomlComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"' && ch === '\\' && !escaped) {
      escaped = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && !escaped) {
      quote = quote === ch ? '' : quote || ch;
    } else if (ch === '#' && !quote) {
      return line.slice(0, i).trim();
    }
    escaped = false;
  }
  return line.trim();
}

function parseTomlStringArray(raw) {
  const out = [];
  const re = /"([^"]+)"|'([^']+)'/g;
  for (let m = re.exec(raw); m !== null; m = re.exec(raw)) {
    out.push(m[1] ?? m[2]);
  }
  return out;
}

function normalizeCargoPath(p) {
  return p
    .replaceAll('\\', '/')
    .split('/')
    .filter((seg) => seg !== '' && seg !== '.')
    .join('/');
}

function parseXmlStructure(rawXml, errors) {
  const cleanParts = [];
  const elements = [];
  const nsStack = [Object.create(null)];
  let i = 0;
  const n = rawXml.length;
  while (i < n) {
    const lt = rawXml.indexOf('<', i);
    if (lt === -1) {
      cleanParts.push(rawXml.slice(i));
      break;
    }
    if (lt > i) cleanParts.push(rawXml.slice(i, lt));
    if (rawXml.startsWith('<!--', lt)) {
      const end = rawXml.indexOf('-->', lt + 4);
      if (end === -1) {
        errors.push('AppxManifest.xml has unterminated XML comment');
        break;
      }
      cleanParts.push('\0');
      i = end + 3;
      continue;
    }
    if (rawXml.startsWith('<![CDATA[', lt)) {
      const end = rawXml.indexOf(']]>', lt + 9);
      if (end === -1) {
        errors.push('AppxManifest.xml has unterminated CDATA section');
        break;
      }
      const cdataText = rawXml.slice(lt + 9, end);
      if (/\{\{[A-Za-z0-9_]+\}\}/.test(cdataText)) {
        errors.push('AppxManifest.xml must not place {{...}} placeholders inside CDATA sections');
      }
      cleanParts.push('\0');
      i = end + 3;
      continue;
    }
    if (rawXml.startsWith('<?', lt)) {
      const end = rawXml.indexOf('?>', lt + 2);
      if (end === -1) {
        errors.push('AppxManifest.xml has unterminated processing instruction');
        break;
      }
      cleanParts.push('\0');
      i = end + 2;
      continue;
    }
    let j = lt + 1;
    let quote = '';
    while (j < n) {
      const ch = rawXml[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= n) {
      errors.push('AppxManifest.xml has unterminated XML tag');
      break;
    }
    cleanParts.push(rawXml.slice(lt, j + 1));
    const rawTag = rawXml.slice(lt + 1, j).trim();
    i = j + 1;
    if (!rawTag || rawTag.startsWith('!')) continue;
    if (rawTag.startsWith('/')) {
      if (nsStack.length > 1) nsStack.pop();
      continue;
    }
    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const nameMatch = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(body);
    if (!nameMatch) continue;
    const fullName = nameMatch[1];
    const colonIdx = fullName.indexOf(':');
    const prefix = colonIdx === -1 ? '' : fullName.slice(0, colonIdx);
    const localName = colonIdx === -1 ? fullName : fullName.slice(colonIdx + 1);
    const ns = Object.assign(Object.create(null), nsStack[nsStack.length - 1]);
    const attrs = Object.create(null);
    const attrSrc = body.slice(fullName.length);
    const attrRe = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (let m = attrRe.exec(attrSrc); m !== null; m = attrRe.exec(attrSrc)) {
      const aName = m[1];
      const aVal = m[2] ?? m[3] ?? '';
      if (aName === 'xmlns') {
        ns[''] = aVal;
      } else if (aName.startsWith('xmlns:')) {
        ns[aName.slice(6)] = aVal;
      } else {
        attrs[aName] = aVal;
      }
    }
    elements.push({ prefix, localName, attrs, ns });
    if (!selfClosing) nsStack.push(ns);
  }
  return { cleanXml: cleanParts.join(''), elements };
}

function unquoteTomlKeyPart(raw) {
  const t = raw.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
  if (t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\');
  }
  return t;
}

function tokenizeCfgExpr(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '(' || ch === ')' || ch === ',' || ch === '=') {
      tokens.push({ type: 'sym', val: ch });
      i += 1;
    } else if (ch === '"' || ch === "'") {
      const q = ch;
      i += 1;
      let val = '';
      while (i < src.length && src[i] !== q) {
        if (q === '"' && src[i] === '\\' && i + 1 < src.length) {
          i += 1;
        }
        val += src[i];
        i += 1;
      }
      if (i >= src.length) return null;
      i += 1;
      tokens.push({ type: 'str', val });
    } else if (/[A-Za-z0-9_-]/.test(ch)) {
      let id = '';
      while (i < src.length && /[A-Za-z0-9_-]/.test(src[i])) {
        id += src[i];
        i += 1;
      }
      tokens.push({ type: 'ident', val: id });
    } else {
      return null;
    }
  }
  return tokens;
}

/**
 * Evaluates a single Rust `cfg(key = "val")` predicate for a Windows Store target.
 * @param {string} key
 * @param {string} val
 * @param {'x64' | 'arm64'} [windowsArch='x64']
 * @returns {boolean}
 */
export function evalWindowsCfgKv(key, val, windowsArch = 'x64') {
  if (windowsArch !== 'x64' && windowsArch !== 'arm64') {
    throw new RangeError(`Unsupported windowsArch "${windowsArch}": expected "x64" or "arm64"`);
  }
  if (key === 'target_os') return val === 'windows';
  if (key === 'target_family') return val === 'windows';
  if (key === 'target_env') return val === 'msvc';
  if (key === 'target_abi') return val === '';
  if (key === 'target_arch') return val === (windowsArch === 'arm64' ? 'aarch64' : 'x86_64');
  if (key === 'target_pointer_width') return val === '64';
  if (key === 'target_endian') return val === 'little';
  if (key === 'target_vendor') return val === 'pc';
  if (key === 'panic') return val === 'unwind';
  if (key === 'target_has_atomic') return ['8', '16', '32', '64', '128', 'ptr'].includes(val);
  if (key === 'target_feature') {
    return windowsArch === 'arm64'
      ? val === 'neon'
      : ['cmpxchg16b', 'fxsr', 'sse', 'sse2', 'sse3'].includes(val);
  }
  return false;
}

export function isWindowsTargetClause(rawClause, windowsArch = 'x64') {
  const clause = unquoteTomlKeyPart(rawClause);
  if (!clause.startsWith('cfg(') || !clause.endsWith(')')) {
    if (!/windows/i.test(clause) || /(?:unix|linux|macos|darwin|apple|wasm)/i.test(clause)) {
      return false;
    }
    const expectedTriple = windowsArch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    if (clause.includes('-windows-') && clause !== expectedTriple) {
      return false;
    }
    return true;
  }
  const tokens = tokenizeCfgExpr(clause.slice(4, -1));
  if (!tokens || tokens.length === 0) return false;
  let pos = 0;
  const parseExpr = () => {
    const tok = tokens[pos];
    if (!tok || tok.type !== 'ident') return null;
    pos += 1;
    const next = tokens[pos];
    if (next && next.type === 'sym' && next.val === '(') {
      pos += 1;
      const args = [];
      while (pos < tokens.length && !(tokens[pos].type === 'sym' && tokens[pos].val === ')')) {
        const arg = parseExpr();
        if (arg === null) return null;
        args.push(arg);
        if (tokens[pos]?.type === 'sym' && tokens[pos].val === ',') {
          pos += 1;
        } else {
          break;
        }
      }
      if (!(tokens[pos]?.type === 'sym' && tokens[pos].val === ')')) return null;
      pos += 1;
      if (tok.val === 'not') return args.length === 1 ? !args[0] : null;
      if (tok.val === 'all') return args.every(Boolean);
      if (tok.val === 'any') return args.some(Boolean);
      return false;
    }
    if (next && next.type === 'sym' && next.val === '=') {
      pos += 1;
      const rhs = tokens[pos];
      if (!rhs || rhs.type !== 'str') return null;
      pos += 1;
      return evalWindowsCfgKv(tok.val, rhs.val, windowsArch);
    }
    return tok.val === 'windows';
  };
  const res = parseExpr();
  return res === true && pos === tokens.length;
}

function classifyOptionalDepSection(section) {
  if (section === '[dependencies]') return { isDeps: true, depName: '' };
  const depSub = /^\[dependencies\.([A-Za-z0-9_-]+)\]$/.exec(section);
  if (depSub) return { isDeps: true, depName: depSub[1] };
  const targetDeps = /^\[target\.(.+)\.dependencies\]$/.exec(section);
  if (targetDeps) return { isDeps: true, depName: '' };
  const targetSub = /^\[target\.(.+)\.dependencies\.([A-Za-z0-9_-]+)\]$/.exec(section);
  if (targetSub) return { isDeps: true, depName: targetSub[2] };
  return { isDeps: false, depName: '' };
}

function cargoExecutableNames(cargoToml, srcTauriDir = '') {
  let section = '';
  let pkgName = '';
  let autobins = true;
  const featureMap = new Map();
  const optionalDeps = new Set();
  const suppressedImplicit = new Set();
  const bins = [];
  let currentBin = null;
  let pendingKey = '';
  let pendingVal = '';
  let pendingClose = '';

  const applyKv = (key, rawVal) => {
    const strMatch = /^(?:"([^"]+)"|'([^']+)')$/.exec(rawVal.trim());
    const strVal = strMatch ? (strMatch[1] ?? strMatch[2]) : null;
    if (section === '[package]') {
      if (key === 'name' && strVal) pkgName = strVal;
      if (key === 'autobins' && rawVal.trim() === 'false') autobins = false;
    } else if (section === '[features]') {
      const deps = parseTomlStringArray(rawVal);
      featureMap.set(key, deps);
      for (const d of deps) {
        if (d.startsWith('dep:')) suppressedImplicit.add(d.slice(4));
      }
    } else if (section === '[[bin]]' && currentBin) {
      if (key === 'name' && strVal) currentBin.name = strVal;
      if (key === 'path' && strVal) currentBin.path = normalizeCargoPath(strVal);
      if (key === 'required-features') {
        currentBin.requiredFeatures = parseTomlStringArray(rawVal);
      }
    } else {
      const { isDeps, depName } = classifyOptionalDepSection(section);
      if (isDeps && !depName && /\boptional\s*=\s*true\b/.test(rawVal)) {
        optionalDeps.add(key);
      } else if (isDeps && depName && key === 'optional' && rawVal.trim() === 'true') {
        optionalDeps.add(depName);
      }
    }
  };

  for (const rawLine of cargoToml.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine);
    if (!line) continue;
    if (pendingKey) {
      pendingVal += ` ${line}`;
      if (line.includes(pendingClose)) {
        applyKv(pendingKey, pendingVal);
        pendingKey = '';
        pendingVal = '';
        pendingClose = '';
      }
      continue;
    }
    const secMatch = /^(\[\[?\s*[^\]]+\s*\]\]?)$/.exec(line);
    if (secMatch) {
      section = secMatch[1].replace(/\s+/g, '');
      if (section === '[[bin]]') {
        currentBin = { name: '', path: '', requiredFeatures: [] };
        bins.push(currentBin);
      } else {
        currentBin = null;
      }
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const val = kv[2].trim();
    if (val.startsWith('[') && !val.includes(']')) {
      pendingKey = kv[1];
      pendingVal = val;
      pendingClose = ']';
    } else if (val.startsWith('{') && !val.includes('}')) {
      pendingKey = kv[1];
      pendingVal = val;
      pendingClose = '}';
    } else {
      applyKv(kv[1], val);
    }
  }

  const implicitOptionalFeatures = new Set(
    [...optionalDeps].filter((d) => !suppressedImplicit.has(d))
  );
  const enabledFeatures = new Set();
  const queue = featureMap.has('default') ? ['default'] : [];
  while (queue.length > 0) {
    const feat = queue.shift();
    if (!feat || enabledFeatures.has(feat)) continue;
    enabledFeatures.add(feat);
    const deps = featureMap.get(feat);
    if (deps) {
      for (const dep of deps) {
        if ((featureMap.has(dep) || implicitOptionalFeatures.has(dep)) && !enabledFeatures.has(dep)) {
          queue.push(dep);
        }
      }
    }
  }

  const built = new Set();
  for (const bin of bins) {
    if (!bin.name) continue;
    if (bin.requiredFeatures.every((f) => enabledFeatures.has(f))) {
      built.add(`${bin.name}.exe`);
    }
  }

  const explicitNames = new Set(bins.map((b) => b.name).filter(Boolean));
  const explicitPaths = new Set(bins.map((b) => b.path).filter(Boolean));
  if (autobins && srcTauriDir) {
    if (
      pkgName &&
      existsSync(join(srcTauriDir, 'src', 'main.rs')) &&
      !explicitNames.has(pkgName) &&
      !explicitPaths.has('src/main.rs')
    ) {
      built.add(`${pkgName}.exe`);
    }
    const binDir = join(srcTauriDir, 'src', 'bin');
    if (existsSync(binDir)) {
      for (const entry of readdirSync(binDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isFile() && entry.name.endsWith('.rs')) {
          const binName = entry.name.slice(0, -3);
          const relPath = `src/bin/${entry.name}`;
          if (!explicitNames.has(binName) && !explicitPaths.has(relPath)) {
            built.add(`${binName}.exe`);
          }
        } else if (entry.isDirectory() && existsSync(join(binDir, entry.name, 'main.rs'))) {
          const binName = entry.name;
          const relPath = `src/bin/${entry.name}/main.rs`;
          if (!explicitNames.has(binName) && !explicitPaths.has(relPath)) {
            built.add(`${binName}.exe`);
          }
        }
      }
    }
  }

  return [...built];
}

function main() {
  const args = process.argv.slice(2);
  let appDir = '';
  let requireStoreTargets = true;
  let requireEntitlements = true;
  let requireMsix = true;
  let requireIos = false;
  let iosOnly = false;
  let requireIosEntitlements;
  let requireIosStoreKit2 = true;
  let requireNetworkServer;
  let windowsArch = 'x64';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--app-dir' && args[i + 1]) {
      appDir = args[i + 1];
      i += 1;
    } else if (args[i] === '--windows-arch' && args[i + 1]) {
      windowsArch = args[i + 1];
      i += 1;
    } else if (args[i] === '--require-network-server') {
      requireNetworkServer = true;
    } else if (args[i] === '--require-ios') {
      requireIos = true;
    } else if (args[i] === '--ios-only') {
      iosOnly = true;
      requireIos = true;
    } else if (args[i] === '--require-ios-entitlements') {
      requireIosEntitlements = true;
    } else if (args[i] === '--no-ios-storekit2') {
      requireIosStoreKit2 = false;
    } else if (args[i] === '--no-msix') {
      requireMsix = false;
    } else if (args[i] === '--no-entitlements') {
      requireEntitlements = false;
    } else if (args[i] === '--no-store-targets') {
      requireStoreTargets = false;
      requireEntitlements = false;
      requireMsix = false;
    } else {
      console.error(`Unknown argument: ${args[i]}`);
      process.exit(2);
    }
  }
  if (!appDir) {
    console.error('Usage: node store/policy-check.mjs --app-dir <path> [--windows-arch x64|arm64] [--require-network-server] [--require-ios] [--ios-only] [--require-ios-entitlements] [--no-ios-storekit2] [--no-msix] [--no-entitlements] [--no-store-targets]');
    process.exit(2);
  }
  if ((iosOnly || !requireEntitlements) && requireNetworkServer === true) {
    console.error('Conflicting flags: --require-network-server cannot be combined with --no-store-targets or --ios-only');
    process.exit(2);
  }
  const res = validateStoreApp(appDir, {
    requireStoreTargets,
    requireEntitlements,
    requireMsix,
    requireIos,
    iosOnly,
    requireIosEntitlements,
    requireIosStoreKit2,
    requireNetworkServer,
    windowsArch,
  });
  if (!res.ok) {
    for (const err of res.errors) console.error(`FAIL: ${err}`);
    process.exit(1);
  }
  console.log(`store policy check passed: ${appDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
