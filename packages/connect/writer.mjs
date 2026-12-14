// SPDX-License-Identifier: Apache-2.0
// Atomic mode 0600 local MCP config-file writer for Linux desktop builds and CLI helpers.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderClientRecipe } from '../../registry/index.mjs';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const JSON_KINDS = Object.freeze({
  mcpServers: { rootKey: 'mcpServers', mode: 'url' },
  windsurfServerUrl: { rootKey: 'mcpServers', mode: 'serverUrl' },
  zedContextServers: { rootKey: 'context_servers', mode: 'url' },
  opencodeMcp: { rootKey: 'mcp', mode: 'opencode' },
  vscodeServers: { rootKey: 'servers', mode: 'vscode' },
});

function checkSymlinkIfExists(candidate) {
  let st;
  try {
    st = fs.lstatSync(candidate);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symbolic link in config path: ${candidate}`);
  }
  return true;
}

function assertSafeFilePath(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new TypeError('filePath must be a non-empty string');
  }
  if (filePath.includes('\0')) {
    throw new TypeError('filePath contains null byte');
  }
  const resolved = path.resolve(filePath);
  const home = path.resolve(os.homedir());
  const relFromHome = path.relative(home, resolved);
  if (relFromHome && !relFromHome.startsWith('..') && !path.isAbsolute(relFromHome)) {
    let cursor = home;
    for (const part of relFromHome.split(path.sep)) {
      cursor = path.join(cursor, part);
      if (!checkSymlinkIfExists(cursor)) break;
    }
  } else {
    checkSymlinkIfExists(path.dirname(resolved));
    checkSymlinkIfExists(resolved);
  }
  return resolved;
}

function writeAtomic0600(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertSafeFilePath(targetPath);
  const tmpName = `.character-kit-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    fs.writeFileSync(fd, content, { encoding: 'utf8' });
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
  fs.chmodSync(targetPath, 0o600);
}

function createBackupIfExists(targetPath, existingRaw) {
  if (existingRaw === null) return null;
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  let backupPath = `${targetPath}.bak.${stamp}`;
  if (fs.existsSync(backupPath)) {
    backupPath = `${targetPath}.bak.${stamp}-${crypto.randomBytes(3).toString('hex')}`;
  }
  writeAtomic0600(backupPath, existingRaw);
  return backupPath;
}

function escapeTomlString(value) {
  return String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t');
}

function sanitizeJsonObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!FORBIDDEN_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

function jsonEntryForKind(kind, url) {
  switch (kind) {
    case 'mcpServers':
    case 'zedContextServers':
      return { url };
    case 'windsurfServerUrl':
      return { serverUrl: url };
    case 'opencodeMcp':
      return { type: 'remote', url };
    case 'vscodeServers':
      return { type: 'http', url };
    default:
      throw new TypeError(`Unsupported JSON remoteConfigKind: ${kind}`);
  }
}

function upsertJsonConfig(existingRaw, kind, slug, url) {
  const spec = JSON_KINDS[kind];
  if (!spec) {
    throw new TypeError(`Unsupported JSON remoteConfigKind: ${kind}`);
  }
  let doc = {};
  if (existingRaw !== null && existingRaw.trim()) {
    const parsed = JSON.parse(existingRaw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Existing JSON config root must be an object (${spec.rootKey})`);
    }
    doc = sanitizeJsonObject(parsed);
  }
  const existingMap = doc[spec.rootKey];
  let section = {};
  if (existingMap !== undefined) {
    if (!existingMap || typeof existingMap !== 'object' || Array.isArray(existingMap)) {
      throw new Error(`Existing JSON key "${spec.rootKey}" must be an object`);
    }
    section = sanitizeJsonObject(existingMap);
  }
  section[slug] = jsonEntryForKind(kind, url);
  doc[spec.rootKey] = section;
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function removeJsonConfig(existingRaw, kind, slug) {
  const spec = JSON_KINDS[kind];
  if (!spec) {
    throw new TypeError(`Unsupported JSON remoteConfigKind: ${kind}`);
  }
  if (existingRaw === null || !existingRaw.trim()) {
    return { changed: false, content: existingRaw };
  }
  const parsed = JSON.parse(existingRaw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Existing JSON config root must be an object (${spec.rootKey})`);
  }
  const doc = sanitizeJsonObject(parsed);
  const section = doc[spec.rootKey];
  if (!section || typeof section !== 'object' || Array.isArray(section) || !Object.hasOwn(section, slug)) {
    return { changed: false, content: existingRaw };
  }
  const nextSection = sanitizeJsonObject(section);
  delete nextSection[slug];
  doc[spec.rootKey] = nextSection;
  return { changed: true, content: `${JSON.stringify(doc, null, 2)}\n` };
}

function parseTomlHeaderName(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[') || trimmed.startsWith('[[')) return null;
  const closeIdx = trimmed.indexOf(']');
  if (closeIdx === -1) return null;
  const after = trimmed.slice(closeIdx + 1).trim();
  if (after && !after.startsWith('#')) return null;
  return trimmed.slice(1, closeIdx).trim();
}

function removeTomlSectionLines(lines, sectionName) {
  const subPrefix = `${sectionName}.`;
  const out = [];
  let skipping = false;
  let removed = false;
  for (const line of lines) {
    const header = parseTomlHeaderName(line);
    if (header !== null) {
      if (header === sectionName || header.startsWith(subPrefix)) {
        skipping = true;
        removed = true;
        continue;
      }
      skipping = false;
    } else if (line.trim().startsWith('[[')) {
      skipping = false;
    }
    if (!skipping) {
      out.push(line);
    }
  }
  while (out.length > 0 && out[out.length - 1] === '' && out[out.length - 2] === '') {
    out.pop();
  }
  return { lines: out, removed };
}

function upsertTomlConfig(existingRaw, slug, url) {
  const sectionName = `mcp_servers.${slug}`;
  const baseLines = existingRaw ? existingRaw.replaceAll('\r\n', '\n').split('\n') : [];
  const { lines: stripped } = removeTomlSectionLines(baseLines, sectionName);
  const nonEmptyTail = stripped.length > 0 && stripped[stripped.length - 1] !== '';
  const block = [
    `[${sectionName}]`,
    `url = "${escapeTomlString(url)}"`,
  ];
  const next = [...stripped];
  if (nonEmptyTail) next.push('');
  next.push(...block);
  return `${next.join('\n').replace(/\n+$/, '')}\n`;
}

function removeTomlConfig(existingRaw, slug) {
  if (existingRaw === null) {
    return { changed: false, content: null };
  }
  const baseLines = existingRaw.replaceAll('\r\n', '\n').split('\n');
  const { lines, removed } = removeTomlSectionLines(baseLines, `mcp_servers.${slug}`);
  if (!removed) {
    return { changed: false, content: existingRaw };
  }
  const text = lines.join('\n').trimEnd();
  return { changed: true, content: text ? `${text}\n` : '' };
}

function removeYamlExtensionEntry(raw, slug) {
  const lines = raw.replaceAll('\r\n', '\n').split('\n');
  const startMarker = `  # character-kit:begin ${slug}`;
  const endMarker = `  # character-kit:end ${slug}`;
  const targetKey = `  ${slug}:`;
  const out = [];
  let inExtensions = false;
  let skipping = false;
  let skippingMarkers = false;
  let removed = false;

  for (const line of lines) {
    if (line === startMarker) {
      skippingMarkers = true;
      removed = true;
      continue;
    }
    if (skippingMarkers) {
      if (line === endMarker) {
        skippingMarkers = false;
      }
      continue;
    }

    if (/^[a-zA-Z0-9_-]+:/.test(line)) {
      inExtensions = line.trim() === 'extensions:';
      skipping = false;
      out.push(line);
      continue;
    }

    if (inExtensions && line.startsWith('  ') && !line.startsWith('   ') && line.trim() && !line.trim().startsWith('#')) {
      if (line.trimEnd() === targetKey) {
        skipping = true;
        removed = true;
        continue;
      }
      skipping = false;
    }

    if (!skipping) {
      out.push(line);
    }
  }
  return { lines: out, removed };
}

function upsertYamlConfig(existingRaw, slug, name, url) {
  const entryLines = [
    `  # character-kit:begin ${slug}`,
    `  ${slug}:`,
    `    name: "${escapeTomlString(name)}"`,
    '    type: streamable_http',
    `    uri: "${escapeTomlString(url)}"`,
    '    enabled: true',
    `  # character-kit:end ${slug}`,
  ];
  if (existingRaw === null || !existingRaw.trim()) {
    return ['extensions:', ...entryLines, ''].join('\n');
  }
  const { lines: cleanLines } = removeYamlExtensionEntry(existingRaw, slug);
  const extIdx = cleanLines.findIndex((line) => line.trim() === 'extensions:');
  if (extIdx === -1) {
    const out = [...cleanLines];
    if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    out.push('extensions:', ...entryLines);
    return `${out.join('\n').trimEnd()}\n`;
  }
  const next = [...cleanLines.slice(0, extIdx + 1), ...entryLines, ...cleanLines.slice(extIdx + 1)];
  return `${next.join('\n').trimEnd()}\n`;
}

function removeYamlConfig(existingRaw, slug) {
  if (existingRaw === null) {
    return { changed: false, content: null };
  }
  const { lines, removed } = removeYamlExtensionEntry(existingRaw, slug);
  if (!removed) {
    return { changed: false, content: existingRaw };
  }
  const text = lines.join('\n').trimEnd();
  return { changed: true, content: text ? `${text}\n` : '' };
}

function readExisting(resolvedPath) {
  try {
    return fs.readFileSync(resolvedPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export function writeClientConfig(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('writeClientConfig expects an options object');
  }
  const resolvedPath = assertSafeFilePath(opts.filePath);
  const clientId = typeof opts.clientId === 'string' && opts.clientId.trim() ? opts.clientId.trim() : null;
  let format = opts.format;
  let remoteConfigKind = opts.remoteConfigKind;
  let safeSlug = String(opts.slug || '').trim().toLowerCase();
  let safeName = String(opts.name || '').trim();
  let safeUrl = String(opts.mcpUrl || '').trim();

  if (clientId) {
    const recipe = renderClientRecipe(clientId, {
      slug: safeSlug,
      name: safeName,
      mcpUrl: safeUrl,
      stdioPackage: opts.stdioPackage ?? null,
    });
    if (recipe.configFormat === 'portal') {
      throw new TypeError(`Client ${clientId} uses portal UI and cannot be written as a local config file`);
    }
    format = recipe.configFormat;
    // Also discover canonical remoteConfigKind from a minimal lookup via explicit override or format.
    if (!remoteConfigKind) {
      if (clientId === 'zed') remoteConfigKind = 'zedContextServers';
      else if (clientId === 'opencode') remoteConfigKind = 'opencodeMcp';
      else if (clientId === 'github-copilot' || clientId === 'vscode') remoteConfigKind = 'vscodeServers';
      else if (clientId === 'windsurf') remoteConfigKind = 'windsurfServerUrl';
      else if (clientId === 'goose') remoteConfigKind = 'gooseYaml';
      else if (format === 'toml') remoteConfigKind = 'tomlMcpServers';
      else remoteConfigKind = 'mcpServers';
    }
  } else {
    // Reuse registry validation cleanly for caller-provided format/kind/URL.
    const recipe = renderClientRecipe(
      {
        id: 'custom-connect',
        aliases: [],
        name: 'Custom Connect Client',
        configPath: resolvedPath,
        configFormat: format,
        transports: ['streamable-http'],
        storeSafe: true,
        docUrl: 'https://modelcontextprotocol.io',
        checkedAt: '2026-12-14',
        remoteCliTemplate: null,
        stdioCliTemplate: null,
        deeplinkTemplate: null,
        remoteConfigKind: remoteConfigKind || (format === 'toml' ? 'tomlMcpServers' : format === 'yaml' ? 'gooseYaml' : 'mcpServers'),
        stepsTemplate: ['Connect'],
      },
      { slug: safeSlug, name: safeName, mcpUrl: safeUrl },
    );
    remoteConfigKind = remoteConfigKind || (format === 'toml' ? 'tomlMcpServers' : format === 'yaml' ? 'gooseYaml' : 'mcpServers');
    void recipe;
  }

  if (format === 'portal') {
    throw new TypeError('Cannot write portal-only configuration to local filesystem');
  }
  if (!SLUG_RE.test(safeSlug)) {
    throw new TypeError(`Invalid slug: ${safeSlug}`);
  }

  const existingRaw = readExisting(resolvedPath);
  let nextContent;
  if (format === 'json') {
    nextContent = upsertJsonConfig(existingRaw, remoteConfigKind, safeSlug, safeUrl);
  } else if (format === 'toml') {
    nextContent = upsertTomlConfig(existingRaw, safeSlug, safeUrl);
  } else if (format === 'yaml') {
    nextContent = upsertYamlConfig(existingRaw, safeSlug, safeName, safeUrl);
  } else {
    throw new TypeError(`Unsupported config format: ${format}`);
  }

  const changed = existingRaw !== nextContent;
  let backupPath = null;
  if (changed) {
    if (opts.backup !== false) {
      backupPath = createBackupIfExists(resolvedPath, existingRaw);
    }
    writeAtomic0600(resolvedPath, nextContent);
  }

  return {
    changed,
    filePath: resolvedPath,
    backupPath,
    format,
    remoteConfigKind,
    mode: 0o600,
  };
}

export function removeClientConfig(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new TypeError('removeClientConfig expects an options object');
  }
  const resolvedPath = assertSafeFilePath(opts.filePath);
  const slug = String(opts.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid slug: ${slug}`);
  }
  const format = opts.format || 'json';
  const remoteConfigKind = opts.remoteConfigKind
    || (format === 'toml' ? 'tomlMcpServers' : format === 'yaml' ? 'gooseYaml' : 'mcpServers');

  const existingRaw = readExisting(resolvedPath);
  if (existingRaw === null) {
    return { changed: false, filePath: resolvedPath, backupPath: null };
  }

  let res;
  if (format === 'json') {
    res = removeJsonConfig(existingRaw, remoteConfigKind, slug);
  } else if (format === 'toml') {
    res = removeTomlConfig(existingRaw, slug);
  } else if (format === 'yaml') {
    res = removeYamlConfig(existingRaw, slug);
  } else {
    throw new TypeError(`Unsupported config format: ${format}`);
  }

  let backupPath = null;
  if (res.changed) {
    if (opts.backup !== false) {
      backupPath = createBackupIfExists(resolvedPath, existingRaw);
    }
    writeAtomic0600(resolvedPath, res.content);
  }

  return {
    changed: res.changed,
    filePath: resolvedPath,
    backupPath,
  };
}
