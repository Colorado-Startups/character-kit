// SPDX-License-Identifier: Apache-2.0
// Atomic mode 0600 Tier 0 local MCP config writer (strict 127.0.0.1 loopback or stdio)
// compatible with @colorado-startups/character-kit/connect.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { removeClientConfig } from '@colorado-startups/ai-application-connectors/connect';
import { getClient } from '@colorado-startups/ai-application-connectors/registry';
import { assertStrictLoopbackUrl } from '../worker/local-mcp.mjs';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DARWIN_SYSTEM_SYMLINKS = new Set(['/var', '/tmp', '/etc']);
const UNSAFE_COMMAND_CHARS = new Set([';', '|', '&', '$', '`', '>', '<', '(', ')', '\r', '\n', '\0']);

const JSON_KINDS = Object.freeze({
  mcpServers: { path: ['mcpServers'], rootKey: 'mcpServers' },
  mcpServersHttp: { path: ['mcpServers'], rootKey: 'mcpServers' },
  anythingllmMcp: { path: ['mcpServers'], rootKey: 'mcpServers' },
  clineStreamableHttp: { path: ['mcpServers'], rootKey: 'mcpServers' },
  geminiHttpUrl: { path: ['mcpServers'], rootKey: 'mcpServers' },
  openclawMcp: { path: ['mcp', 'servers'], rootKey: 'mcp' },
  windsurfServerUrl: { path: ['mcpServers'], rootKey: 'mcpServers' },
  zedContextServers: { path: ['context_servers'], rootKey: 'context_servers' },
  opencodeMcp: { path: ['mcp'], rootKey: 'mcp' },
  vscodeServers: { path: ['servers'], rootKey: 'servers' },
});

const SUPPORTED_FORMATS = new Set(['json', 'toml', 'yaml']);
const KINDS_BY_FORMAT = Object.freeze({
  json: new Set(Object.keys(JSON_KINDS)),
  toml: new Set(['tomlMcpServers', 'vibeTomlArray']),
  yaml: new Set(['gooseYaml', 'hermesYaml']),
});
const SUPPORTED_KINDS = new Set([
  ...KINDS_BY_FORMAT.json,
  ...KINDS_BY_FORMAT.toml,
  ...KINDS_BY_FORMAT.yaml,
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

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
    if (process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(candidate)) {
      return true;
    }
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
  const parsed = path.parse(resolved);
  const rel = path.relative(parsed.root, resolved);
  const parts = rel ? rel.split(path.sep) : [];
  let cursor = parsed.root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (!checkSymlinkIfExists(cursor)) {
      break;
    }
  }
  return resolved;
}

function writeAtomic0600(targetPath, content) {
  assertSafeFilePath(targetPath);
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertSafeFilePath(targetPath);
  const tmpName = `.ck-local-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    fs.writeFileSync(fd, content, { encoding: 'utf8' });
    fs.fchmodSync(fd, 0o600);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

function enforceMode0600(resolvedPath) {
  const noFollowFlag = fs.constants.O_NOFOLLOW || 0;
  const fd = fs.openSync(resolvedPath, fs.constants.O_RDONLY | noFollowFlag);
  try {
    const st = fs.fstatSync(fd);
    if ((st.mode & 0o777) !== 0o600) {
      fs.fchmodSync(fd, 0o600);
    }
  } finally {
    fs.closeSync(fd);
  }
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

function readExisting(resolvedPath) {
  const noFollowFlag = fs.constants.O_NOFOLLOW || 0;
  let fd;
  try {
    fd = fs.openSync(resolvedPath, fs.constants.O_RDONLY | noFollowFlag);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing non-regular file at config path: ${resolvedPath}`);
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function escapeTomlString(value) {
  return String(value)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t');
}

function escapeYamlDoubleQuoted(value) {
  return escapeTomlString(value);
}

function hasControlChar(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function validateCommand(command) {
  if (typeof command !== 'string' || !command.trim()) {
    throw new TypeError('command must be a non-empty string');
  }
  const clean = command.trim();
  if (hasControlChar(clean)) {
    throw new TypeError('command must not contain control characters');
  }
  for (let i = 0; i < clean.length; i += 1) {
    if (UNSAFE_COMMAND_CHARS.has(clean[i])) {
      throw new TypeError(`command contains disallowed shell metacharacter: ${clean[i]}`);
    }
  }
  return clean;
}

function validateArgs(args) {
  if (args === undefined) {
    return [];
  }
  if (!Array.isArray(args)) {
    throw new TypeError('args must be an array of strings');
  }
  return args.map((item, idx) => {
    if (typeof item !== 'string') {
      throw new TypeError(`args[${idx}] must be a string`);
    }
    if (hasControlChar(item)) {
      throw new TypeError(`args[${idx}] must not contain control characters`);
    }
    return item;
  });
}

function validateEnv(env) {
  if (env === undefined) {
    return null;
  }
  if (!isPlainObject(env)) {
    throw new TypeError('env must be a plain object');
  }
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (FORBIDDEN_KEYS.has(k)) {
      throw new TypeError(`env contains forbidden key: ${k}`);
    }
    if (!k.trim() || hasControlChar(k)) {
      throw new TypeError(`Invalid env key: ${k}`);
    }
    if (typeof v !== 'string' || hasControlChar(v)) {
      throw new TypeError(`env.${k} must be a string without control characters`);
    }
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalizeLocalSpec(opts) {
  if (!isPlainObject(opts)) {
    throw new TypeError('Expected an options object');
  }
  const slug = String(opts.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new TypeError(`Invalid slug: ${opts.slug}`);
  }
  const name = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : slug;
  if (hasControlChar(name)) {
    throw new TypeError('name must not contain control characters');
  }

  let format = opts.format;
  let remoteConfigKind = opts.remoteConfigKind;
  if (typeof opts.clientId === 'string' && opts.clientId.trim()) {
    const entry = getClient(opts.clientId.trim());
    if (!entry) {
      throw new TypeError(`Unknown AI client: ${opts.clientId}`);
    }
    if (entry.configFormat === 'portal') {
      throw new TypeError(`Client ${entry.id} uses portal UI and cannot be written as a local config file`);
    }
    if (format !== undefined && format !== entry.configFormat) {
      throw new TypeError(`format "${format}" does not match client "${entry.id}" format "${entry.configFormat}"`);
    }
    format = entry.configFormat;
    remoteConfigKind = remoteConfigKind || entry.remoteConfigKind;
  } else {
    remoteConfigKind = remoteConfigKind
      || (format === 'toml' ? 'tomlMcpServers' : format === 'yaml' ? 'gooseYaml' : 'mcpServers');
  }

  if (format === 'portal') {
    throw new TypeError('Cannot write portal-only configuration to local filesystem');
  }
  if (!SUPPORTED_FORMATS.has(format)) {
    throw new TypeError(`Unsupported config format: ${format}`);
  }
  if (!SUPPORTED_KINDS.has(remoteConfigKind)) {
    throw new TypeError(`Unsupported remoteConfigKind: ${remoteConfigKind}`);
  }
  if (!KINDS_BY_FORMAT[format].has(remoteConfigKind)) {
    throw new TypeError(`remoteConfigKind "${remoteConfigKind}" is incompatible with format "${format}"`);
  }

  const hasLocalUrl = opts.localUrl !== undefined && opts.localUrl !== null && String(opts.localUrl).trim() !== '';
  const hasCommand = opts.command !== undefined && opts.command !== null && String(opts.command).trim() !== '';
  if (hasLocalUrl === hasCommand) {
    throw new TypeError('Provide exactly one of localUrl (strict 127.0.0.1 loopback) or command (stdio)');
  }

  if (hasLocalUrl) {
    const localUrl = assertStrictLoopbackUrl(opts.localUrl);
    return { slug, name, format, remoteConfigKind, transport: 'loopback', localUrl, command: null, args: [], env: null };
  }

  const command = validateCommand(opts.command);
  const args = validateArgs(opts.args);
  const env = validateEnv(opts.env);
  return { slug, name, format, remoteConfigKind, transport: 'stdio', localUrl: null, command, args, env };
}

function buildJsonEntry(spec) {
  const { remoteConfigKind, transport, localUrl, command, args, env } = spec;
  if (transport === 'loopback') {
    switch (remoteConfigKind) {
      case 'mcpServers':
      case 'zedContextServers':
        return { url: localUrl };
      case 'mcpServersHttp':
        return { type: 'http', url: localUrl };
      case 'anythingllmMcp':
        return { type: 'streamable', url: localUrl };
      case 'clineStreamableHttp':
        return { type: 'streamableHttp', url: localUrl };
      case 'geminiHttpUrl':
        return { httpUrl: localUrl };
      case 'openclawMcp':
        return { url: localUrl, transport: 'streamable-http' };
      case 'windsurfServerUrl':
        return { serverUrl: localUrl };
      case 'opencodeMcp':
        return { type: 'remote', url: localUrl };
      case 'vscodeServers':
        return { type: 'http', url: localUrl };
      default:
        throw new TypeError(`Unsupported JSON remoteConfigKind: ${remoteConfigKind}`);
    }
  }

  switch (remoteConfigKind) {
    case 'mcpServers':
    case 'mcpServersHttp':
    case 'anythingllmMcp':
    case 'clineStreamableHttp':
    case 'geminiHttpUrl':
    case 'windsurfServerUrl':
    case 'zedContextServers':
      return env ? { command, args, env } : { command, args };
    case 'openclawMcp':
      return env ? { command, args, env } : { command, args };
    case 'opencodeMcp':
      return { type: 'local', command: [command, ...args], environment: env || {} };
    case 'vscodeServers':
      return env ? { type: 'stdio', command, args, env } : { type: 'stdio', command, args };
    default:
      throw new TypeError(`Unsupported JSON remoteConfigKind: ${remoteConfigKind}`);
  }
}

function renderTomlEntry(spec) {
  const { remoteConfigKind, slug, transport, localUrl, command, args, env } = spec;
  const lines = remoteConfigKind === 'vibeTomlArray'
    ? ['[[mcp_servers]]', `name = "${escapeTomlString(slug)}"`]
    : [`[mcp_servers.${slug}]`];

  if (transport === 'loopback') {
    if (remoteConfigKind === 'vibeTomlArray') {
      lines.push('transport = "streamable-http"');
    }
    lines.push(`url = "${escapeTomlString(localUrl)}"`);
  } else {
    if (remoteConfigKind === 'vibeTomlArray') {
      lines.push('transport = "stdio"');
    }
    lines.push(`command = "${escapeTomlString(command)}"`);
    lines.push(`args = [${args.map((a) => `"${escapeTomlString(a)}"`).join(', ')}]`);
    if (env) {
      const envHeader = remoteConfigKind === 'vibeTomlArray'
        ? '[mcp_servers.env]'
        : `[mcp_servers.${slug}.env]`;
      lines.push(envHeader);
      for (const [k, v] of Object.entries(env)) {
        lines.push(`"${escapeTomlString(k)}" = "${escapeTomlString(v)}"`);
      }
    }
  }
  return lines.join('\n');
}

function renderYamlEntryLines(spec, childIndent = '  ') {
  const { remoteConfigKind, slug, name, transport, localUrl, command, args, env } = spec;
  const field = `${childIndent}  `;
  const item = `${field}  `;
  const lines = [
    `${childIndent}# character-kit:begin ${slug}`,
    `${childIndent}${slug}:`,
  ];

  if (remoteConfigKind === 'hermesYaml') {
    if (transport === 'loopback') {
      lines.push(`${field}url: "${escapeYamlDoubleQuoted(localUrl)}"`);
    } else {
      lines.push(`${field}command: "${escapeYamlDoubleQuoted(command)}"`);
      if (args.length > 0) {
        lines.push(`${field}args:`);
        for (const a of args) {
          lines.push(`${item}- "${escapeYamlDoubleQuoted(a)}"`);
        }
      }
      if (env) {
        lines.push(`${field}env:`);
        for (const [k, v] of Object.entries(env)) {
          lines.push(`${item}"${escapeYamlDoubleQuoted(k)}": "${escapeYamlDoubleQuoted(v)}"`);
        }
      }
    }
  } else if (remoteConfigKind === 'gooseYaml') {
    lines.push(`${field}name: "${escapeYamlDoubleQuoted(name)}"`);
    if (transport === 'loopback') {
      lines.push(`${field}type: streamable_http`);
      lines.push(`${field}uri: "${escapeYamlDoubleQuoted(localUrl)}"`);
    } else {
      lines.push(`${field}type: stdio`);
      lines.push(`${field}cmd: "${escapeYamlDoubleQuoted(command)}"`);
      lines.push(args.length > 0 ? `${field}args:` : `${field}args: []`);
      for (const a of args) {
        lines.push(`${item}- "${escapeYamlDoubleQuoted(a)}"`);
      }
      if (env) {
        lines.push(`${field}envs:`);
        for (const [k, v] of Object.entries(env)) {
          lines.push(`${item}"${escapeYamlDoubleQuoted(k)}": "${escapeYamlDoubleQuoted(v)}"`);
        }
      }
    }
    lines.push(`${field}enabled: true`);
  } else {
    throw new TypeError(`Unsupported YAML remoteConfigKind: ${remoteConfigKind}`);
  }

  lines.push(`${childIndent}# character-kit:end ${slug}`);
  return lines;
}

/**
 * Renders a Tier 0 local MCP config snippet (strict 127.0.0.1 loopback or stdio, never oauth).
 */
export function renderLocalClientConfig(opts) {
  const spec = normalizeLocalSpec(opts);
  if (spec.format === 'json') {
    const def = JSON_KINDS[spec.remoteConfigKind];
    const entry = buildJsonEntry(spec);
    const root = {};
    let cursor = root;
    for (const seg of def.path) {
      cursor[seg] = {};
      cursor = cursor[seg];
    }
    cursor[spec.slug] = entry;
    return JSON.stringify(root, null, 2);
  }
  if (spec.format === 'toml') {
    return renderTomlEntry(spec);
  }
  const rootKey = spec.remoteConfigKind === 'hermesYaml' ? 'mcp_servers' : 'extensions';
  return [
    `${rootKey}:`,
    ...renderYamlEntryLines(spec, '  '),
  ].join('\n');
}

function stripJsonc(raw) {
  let noComments = '';
  let inString = false;
  let escaped = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLine) {
      if (ch === '\n' || ch === '\r') {
        inLine = false;
        noComments += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      noComments += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
    } else if (ch === '/' && next === '/') {
      inLine = true;
      i += 1;
    } else if (ch === '/' && next === '*') {
      inBlock = true;
      i += 1;
    } else {
      noComments += ch;
    }
  }
  let out = '';
  inString = false;
  escaped = false;
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) j += 1;
      if (noComments[j] === '}' || noComments[j] === ']') continue;
    }
    out += ch;
  }
  return out;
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

function upsertJsonLocal(existingRaw, spec) {
  const def = JSON_KINDS[spec.remoteConfigKind];
  const entry = buildJsonEntry(spec);
  let doc = {};
  if (existingRaw !== null && existingRaw.trim() !== '') {
    const parsed = JSON.parse(stripJsonc(existingRaw));
    if (!isPlainObject(parsed)) {
      throw new TypeError('Existing JSON config root must be an object');
    }
    doc = sanitizeJsonObject(parsed);
  }
  let cursor = doc;
  for (const seg of def.path) {
    if (cursor[seg] === undefined) {
      cursor[seg] = {};
    } else if (!isPlainObject(cursor[seg])) {
      throw new TypeError(`Existing JSON key "${seg}" must be an object`);
    } else {
      cursor[seg] = sanitizeJsonObject(cursor[seg]);
    }
    cursor = cursor[seg];
  }
  cursor[spec.slug] = entry;
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function parseTomlHeaderName(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[') || trimmed.startsWith('[[')) return null;
  const closeIdx = trimmed.indexOf(']');
  if (closeIdx === -1) return null;
  const inner = trimmed.slice(1, closeIdx).trim();
  const segments = inner.split('.').map((s) => s.trim().replace(/^["']|["']$/g, ''));
  return segments;
}

function stripTomlInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unquoteTomlSegment(seg) {
  const clean = seg.trim();
  if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
    return clean.slice(1, -1);
  }
  return clean;
}

function parseTomlAssignment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return null;
    } else if (ch === '=') {
      const lhs = line.slice(0, i).trim();
      const rhs = stripTomlInlineComment(line.slice(i + 1));
      if (!lhs) return null;
      return {
        segments: lhs.split('.').map(unquoteTomlSegment),
        rhs,
      };
    }
  }
  return null;
}

function hasBalancedDelimiters(rhs) {
  let braces = 0;
  let brackets = 0;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < rhs.length; i += 1) {
    const ch = rhs[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '{') {
      braces += 1;
    } else if (ch === '}') {
      braces -= 1;
    } else if (ch === '[') {
      brackets += 1;
    } else if (ch === ']') {
      brackets -= 1;
    }
  }
  return braces === 0 && brackets === 0 && !inSingle && !inDouble;
}

function stripTomlTable(raw, slug) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inRoot = true;
  let inMcpServersTable = false;
  let skipping = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const segs = parseTomlHeaderName(line);
    if (segs) {
      inRoot = false;
      inMcpServersTable = segs.length === 1 && segs[0] === 'mcp_servers';
      skipping = segs[0] === 'mcp_servers' && segs[1] === slug;
      if (skipping) continue;
      out.push(line);
      continue;
    }
    if (trimmed.startsWith('[[')) {
      inRoot = false;
      inMcpServersTable = false;
      skipping = false;
      out.push(line);
      continue;
    }
    if (skipping) {
      continue;
    }
    if (inMcpServersTable) {
      const assign = parseTomlAssignment(line);
      if (assign && assign.segments[0] === slug) {
        if (!hasBalancedDelimiters(assign.rhs)) {
          throw new TypeError(`Unsupported multiline TOML value for mcp_servers.${slug}`);
        }
        continue;
      }
    } else if (inRoot) {
      const assign = parseTomlAssignment(line);
      if (assign && assign.segments[0] === 'mcp_servers' && assign.segments[1] === slug) {
        if (!hasBalancedDelimiters(assign.rhs)) {
          throw new TypeError(`Unsupported multiline TOML value for mcp_servers.${slug}`);
        }
        continue;
      }
    }
    out.push(line);
  }
  return out.join('\n').trimEnd();
}

function stripVibeTomlArray(raw, slug) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let block = null;
  let inRoot = true;

  const flushBlock = () => {
    if (!block) return;
    const isTarget = block.some((l) => {
      const m = l.trim().match(/^name\s*=\s*["']([^"']+)["']/);
      return m && m[1].toLowerCase() === slug;
    });
    if (!isTarget) {
      out.push(...block);
    }
    block = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '[[mcp_servers]]') {
      inRoot = false;
      flushBlock();
      block = [line];
      continue;
    }
    if (block) {
      if (trimmed.startsWith('[') && trimmed !== '[mcp_servers.env]') {
        flushBlock();
        out.push(line);
      } else {
        block.push(line);
      }
      continue;
    }
    if (trimmed.startsWith('[')) {
      inRoot = false;
      out.push(line);
      continue;
    }
    if (inRoot) {
      const assign = parseTomlAssignment(line);
      if (assign && assign.segments.length === 1 && assign.segments[0] === 'mcp_servers') {
        if (/^\[\s*\]$/.test(assign.rhs)) {
          continue;
        }
        throw new TypeError('Conflicting inline mcp_servers assignment in Vibe TOML config');
      }
    }
    out.push(line);
  }
  flushBlock();
  return out.join('\n').trimEnd();
}

function upsertTomlLocal(existingRaw, spec) {
  const entry = renderTomlEntry(spec);
  if (existingRaw === null || existingRaw.trim() === '') {
    return `${entry}\n`;
  }
  const cleaned = spec.remoteConfigKind === 'vibeTomlArray'
    ? stripVibeTomlArray(existingRaw, spec.slug)
    : stripTomlTable(existingRaw, spec.slug);
  return cleaned ? `${cleaned}\n\n${entry}\n` : `${entry}\n`;
}

function splitYamlTopHeader(line) {
  if (!line || line.startsWith(' ') || line.startsWith('\t') || line.startsWith('#')) {
    return null;
  }
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const key = line.slice(0, colonIdx).trim();
  const rest = line.slice(colonIdx + 1);
  const hashIdx = rest.search(/(?:^|\s)#/);
  const valPart = (hashIdx === -1 ? rest : rest.slice(0, hashIdx)).trim();
  const commentPart = hashIdx === -1 ? '' : rest.slice(hashIdx).trim();
  return { key, valPart, commentPart };
}

function leadingSpaces(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') count += 1;
  return count;
}

function isYamlDocEnd(line) {
  return leadingSpaces(line) === 0 && line.trim() === '...';
}

function decodeYamlMappingKey(trimmedLine) {
  if (trimmedLine.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmedLine.length; i += 1) {
      const ch = trimmedLine[i];
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        const after = trimmedLine.slice(i + 1);
        if (after === ':' || after.startsWith(': ')) {
          try {
            return JSON.parse(trimmedLine.slice(0, i + 1));
          } catch {
            return trimmedLine.slice(1, i);
          }
        }
        return null;
      }
    }
    return null;
  }
  if (trimmedLine.startsWith("'")) {
    for (let i = 1; i < trimmedLine.length; i += 1) {
      if (trimmedLine[i] === "'") {
        if (trimmedLine[i + 1] === "'") {
          i += 1;
          continue;
        }
        const after = trimmedLine.slice(i + 1);
        if (after === ':' || after.startsWith(': ')) {
          return trimmedLine.slice(1, i).replaceAll("''", "'");
        }
        return null;
      }
    }
    return null;
  }
  const colonIdx = trimmedLine.indexOf(':');
  if (colonIdx <= 0) return null;
  const after = trimmedLine.slice(colonIdx);
  if (after === ':' || after.startsWith(': ')) {
    return trimmedLine.slice(0, colonIdx).trim();
  }
  return null;
}

function stripYamlEntry(raw, rootKey, slug) {
  const startMarker = `# character-kit:begin ${slug}`;
  const endMarker = `# character-kit:end ${slug}`;
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inSection = false;
  let sectionIndent = null;
  let skipping = false;
  let skippingMarkers = false;
  let pastDocEnd = false;
  const buffered = [];
  const markerBuffered = [];

  for (const line of lines) {
    if (pastDocEnd) {
      out.push(line);
      continue;
    }
    if (isYamlDocEnd(line)) {
      if (skipping) {
        skipping = false;
        out.push(...buffered);
        buffered.length = 0;
      }
      if (skippingMarkers) {
        skippingMarkers = false;
        out.push(...markerBuffered);
        markerBuffered.length = 0;
      }
      inSection = false;
      sectionIndent = null;
      pastDocEnd = true;
      out.push(line);
      continue;
    }
    const trimmed = line.trim();
    const indent = leadingSpaces(line);
    if (skippingMarkers) {
      if (splitYamlTopHeader(line)) {
        skippingMarkers = false;
        out.push(...markerBuffered);
        markerBuffered.length = 0;
        const hdr = splitYamlTopHeader(line);
        inSection = hdr.key === rootKey || hdr.key === `"${rootKey}"` || hdr.key === `'${rootKey}'`;
        sectionIndent = null;
        out.push(line);
        continue;
      }
      if (trimmed === endMarker) {
        skippingMarkers = false;
        markerBuffered.length = 0;
      } else {
        markerBuffered.push(line);
      }
      continue;
    }
    if (inSection && trimmed === startMarker && indent > 0) {
      if (skipping) {
        skipping = false;
        out.push(...buffered);
        buffered.length = 0;
      }
      skippingMarkers = true;
      markerBuffered.length = 0;
      markerBuffered.push(line);
      continue;
    }
    const hdr = splitYamlTopHeader(line);
    if (hdr) {
      if (skipping) {
        skipping = false;
        out.push(...buffered);
        buffered.length = 0;
      }
      inSection = hdr.key === rootKey || hdr.key === `"${rootKey}"` || hdr.key === `'${rootKey}'`;
      sectionIndent = null;
      out.push(line);
      continue;
    }
    if (inSection) {
      if (sectionIndent === null && trimmed && !trimmed.startsWith('#') && indent > 0) {
        sectionIndent = indent;
      }
      const childIndent = sectionIndent ?? 2;
      if (!trimmed || (trimmed.startsWith('#') && indent <= childIndent)) {
        if (skipping) buffered.push(line);
        else out.push(line);
        continue;
      }
      if (indent === childIndent) {
        const entryKey = decodeYamlMappingKey(trimmed);
        if (entryKey === slug) {
          buffered.length = 0;
          skipping = true;
          continue;
        }
        if (skipping) {
          skipping = false;
          out.push(...buffered);
          buffered.length = 0;
        }
      }
    }
    if (skipping) {
      buffered.length = 0;
      continue;
    }
    out.push(line);
  }
  if (skipping) out.push(...buffered);
  if (skippingMarkers) out.push(...markerBuffered);
  return out;
}

function upsertYamlLocal(existingRaw, spec) {
  const rootKey = spec.remoteConfigKind === 'hermesYaml' ? 'mcp_servers' : 'extensions';
  if (existingRaw === null || existingRaw.trim() === '') {
    return `${rootKey}:\n${renderYamlEntryLines(spec, '  ').join('\n')}\n`;
  }
  const cleanLines = stripYamlEntry(existingRaw, rootKey, spec.slug);
  const docEndIdx = cleanLines.findIndex((line) => isYamlDocEnd(line));
  const docLimit = docEndIdx === -1 ? cleanLines.length : docEndIdx;
  const rootIdx = cleanLines.findIndex((line, idx) => {
    if (idx >= docLimit) return false;
    const hdr = splitYamlTopHeader(line);
    return hdr && (hdr.key === rootKey || hdr.key === `"${rootKey}"` || hdr.key === `'${rootKey}'`);
  });
  if (rootIdx === -1) {
    const newSection = [`${rootKey}:`, ...renderYamlEntryLines(spec, '  ')];
    if (docEndIdx !== -1) {
      const insertAt = docEndIdx;
      const prefix = insertAt > 0 && cleanLines[insertAt - 1].trim() !== '' ? [''] : [];
      cleanLines.splice(insertAt, 0, ...prefix, ...newSection);
    } else {
      if (cleanLines.length > 0 && cleanLines[cleanLines.length - 1] !== '') {
        cleanLines.push('');
      }
      cleanLines.push(...newSection);
    }
    return `${cleanLines.join('\n').trimEnd()}\n`;
  }
  const hdr = splitYamlTopHeader(cleanLines[rootIdx]);
  if (hdr.valPart && hdr.valPart !== '{}' && hdr.valPart !== 'null' && hdr.valPart !== '~') {
    throw new TypeError(`Unsupported inline YAML value for ${rootKey}: ${hdr.valPart}`);
  }
  let childIndent = '  ';
  for (let i = rootIdx + 1; i < docLimit; i += 1) {
    if (splitYamlTopHeader(cleanLines[i])) break;
    const t = cleanLines[i].trim();
    if (!t || t.startsWith('#')) continue;
    const sp = leadingSpaces(cleanLines[i]);
    if (sp > 0) {
      childIndent = ' '.repeat(sp);
      break;
    }
  }
  cleanLines[rootIdx] = hdr.commentPart ? `${rootKey}: ${hdr.commentPart}` : `${rootKey}:`;
  let insertIdx = rootIdx + 1;
  for (let i = rootIdx + 1; i < docLimit; i += 1) {
    if (splitYamlTopHeader(cleanLines[i])) break;
    if (cleanLines[i].trim() && (leadingSpaces(cleanLines[i]) > 0 || !cleanLines[i].startsWith('#'))) {
      insertIdx = i + 1;
    }
  }
  cleanLines.splice(insertIdx, 0, ...renderYamlEntryLines(spec, childIndent));
  return `${cleanLines.join('\n').trimEnd()}\n`;
}

/**
 * Atomically writes a Tier 0 local MCP config entry (strict 127.0.0.1 loopback or stdio) with mode 0600.
 */
export function writeLocalClientConfig(opts) {
  const spec = normalizeLocalSpec(opts);
  const resolvedPath = assertSafeFilePath(opts.filePath);
  const existingRaw = readExisting(resolvedPath);

  let nextContent;
  if (spec.format === 'json') {
    nextContent = upsertJsonLocal(existingRaw, spec);
  } else if (spec.format === 'toml') {
    nextContent = upsertTomlLocal(existingRaw, spec);
  } else {
    nextContent = upsertYamlLocal(existingRaw, spec);
  }

  const changed = existingRaw !== nextContent;
  let backupPath = null;
  if (changed) {
    if (opts.backup !== false) {
      backupPath = createBackupIfExists(resolvedPath, existingRaw);
    }
    writeAtomic0600(resolvedPath, nextContent);
  } else if (existingRaw !== null) {
    enforceMode0600(resolvedPath);
  }

  return {
    changed,
    filePath: resolvedPath,
    backupPath,
    format: spec.format,
    remoteConfigKind: spec.remoteConfigKind,
    transport: spec.transport,
    mode: 0o600,
  };
}

/**
 * Removes a local or remote MCP client config entry with mode 0600, symlink checks, and backup.
 */
export function removeLocalClientConfig(opts) {
  return removeClientConfig(opts);
}
