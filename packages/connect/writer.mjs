// SPDX-License-Identifier: Apache-2.0
// Atomic mode 0600 local MCP config-file writer for Linux desktop builds and CLI helpers.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getClient, renderClientRecipe } from '../../registry/index.mjs';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DARWIN_SYSTEM_SYMLINKS = new Set(['/var', '/tmp', '/etc']);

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

// Linear JSONC scanner stripping // line comments, /* */ block comments, and trailing commas before } or ].
function parseJsonc(raw) {
  let noComments = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inLineComment) {
      if (ch === '\n' || ch === '\r') {
        inLineComment = false;
        noComments += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
    } else if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
    } else if (ch === '/' && next === '*') {
      inBlockComment = true;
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
      while (j < noComments.length && (noComments[j] === ' ' || noComments[j] === '\t' || noComments[j] === '\n' || noComments[j] === '\r')) {
        j += 1;
      }
      if (noComments[j] === '}' || noComments[j] === ']') {
        continue;
      }
    }
    out += ch;
  }

  return JSON.parse(out);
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

function jsonDeepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) {
    return false;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.hasOwn(b, k) && jsonDeepEqual(a[k], b[k]));
}

function skipJsoncTrivia(raw, i) {
  const len = raw.length;
  while (i < len) {
    const ch = raw[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      i += 2;
      while (i < len && raw[i] !== '\n' && raw[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i < len && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function skipJsonString(raw, start) {
  let i = start + 1;
  while (i < raw.length) {
    if (raw[i] === '\\') {
      i += 2;
    } else if (raw[i] === '"') {
      return i + 1;
    } else {
      i += 1;
    }
  }
  return i;
}

function skipJsonValue(raw, start) {
  let i = start;
  const ch = raw[i];
  if (ch === '"') return skipJsonString(raw, i);
  if (ch === '{' || ch === '[') {
    const closeCh = ch === '{' ? '}' : ']';
    let depth = 1;
    i += 1;
    while (i < raw.length && depth > 0) {
      i = skipJsoncTrivia(raw, i);
      if (i >= raw.length) break;
      const cur = raw[i];
      if (cur === '"') {
        i = skipJsonString(raw, i);
      } else if (cur === ch) {
        depth += 1;
        i += 1;
      } else if (cur === closeCh) {
        depth -= 1;
        i += 1;
      } else {
        i += 1;
      }
    }
    return i;
  }
  while (i < raw.length && !',}] \t\n\r/'.includes(raw[i])) {
    i += 1;
  }
  return i;
}

function findJsonObjectProperties(raw, openBraceIdx) {
  const props = [];
  let i = skipJsoncTrivia(raw, openBraceIdx + 1);
  while (i < raw.length && raw[i] !== '}') {
    if (raw[i] === ',') {
      i = skipJsoncTrivia(raw, i + 1);
      continue;
    }
    if (raw[i] !== '"') break;
    const keyStart = i;
    const keyEnd = skipJsonString(raw, i);
    const key = JSON.parse(raw.slice(keyStart, keyEnd));
    i = skipJsoncTrivia(raw, keyEnd);
    if (raw[i] !== ':') break;
    const valStart = skipJsoncTrivia(raw, i + 1);
    const valEnd = skipJsonValue(raw, valStart);
    const afterVal = skipJsoncTrivia(raw, valEnd);
    const commaIdx = raw[afterVal] === ',' ? afterVal : -1;
    props.push({ key, keyStart, valStart, valEnd, commaIdx });
    i = commaIdx !== -1 ? skipJsoncTrivia(raw, commaIdx + 1) : afterVal;
  }
  return { closeBraceIdx: i, props };
}

function findLineIndentStart(raw, idx) {
  let pos = idx;
  while (pos > 0 && (raw[pos - 1] === ' ' || raw[pos - 1] === '\t')) {
    pos -= 1;
  }
  return pos;
}

function insertIntoJsonObject(raw, openBraceIdx, closeBraceIdx, props, propText) {
  if (props.length === 0) {
    const closeIndentStart = findLineIndentStart(raw, closeBraceIdx);
    if (raw.slice(openBraceIdx + 1, closeBraceIdx).trim() === '') {
      return `${raw.slice(0, openBraceIdx + 1)}\n${propText}\n${raw.slice(closeIndentStart)}`;
    }
    const beforeClose = raw.slice(0, closeIndentStart);
    const sep = beforeClose.endsWith('\n') || beforeClose.endsWith('\r') ? '' : '\n';
    return `${beforeClose}${sep}${propText}\n${raw.slice(closeIndentStart)}`;
  }
  const last = props[props.length - 1];
  if (last.commaIdx !== -1) {
    return `${raw.slice(0, last.commaIdx + 1)}\n${propText}${raw.slice(last.commaIdx + 1)}`;
  }
  return `${raw.slice(0, last.valEnd)},\n${propText}${raw.slice(last.valEnd)}`;
}

function upsertJsonConfig(existingRaw, kind, slug, url) {
  const spec = JSON_KINDS[kind];
  if (!spec) {
    throw new TypeError(`Unsupported JSON remoteConfigKind: ${kind}`);
  }
  const entry = jsonEntryForKind(kind, url);
  if (existingRaw === null || !existingRaw.trim()) {
    return `${JSON.stringify({ [spec.rootKey]: { [slug]: entry } }, null, 2)}\n`;
  }
  const parsed = parseJsonc(existingRaw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Existing JSON config root must be an object (${spec.rootKey})`);
  }
  const existingMap = parsed[spec.rootKey];
  if (existingMap !== undefined && (!existingMap || typeof existingMap !== 'object' || Array.isArray(existingMap))) {
    throw new Error(`Existing JSON key "${spec.rootKey}" must be an object`);
  }
  if (existingMap && Object.hasOwn(existingMap, slug) && jsonDeepEqual(existingMap[slug], entry)) {
    return existingRaw;
  }

  const rootOpen = skipJsoncTrivia(existingRaw, 0);
  if (existingRaw[rootOpen] === '{') {
    const rootObj = findJsonObjectProperties(existingRaw, rootOpen);
    const rootProp = rootObj.props.find((p) => p.key === spec.rootKey);
    let candidate = null;
    if (!rootProp) {
      const block = `  ${JSON.stringify(spec.rootKey)}: {\n    ${JSON.stringify(slug)}: ${JSON.stringify(entry, null, 2).replaceAll('\n', '\n    ')}\n  }`;
      candidate = insertIntoJsonObject(existingRaw, rootOpen, rootObj.closeBraceIdx, rootObj.props, block);
    } else if (existingRaw[rootProp.valStart] === '{') {
      const secObj = findJsonObjectProperties(existingRaw, rootProp.valStart);
      const slugProp = secObj.props.find((p) => p.key === slug);
      const formattedVal = JSON.stringify(entry, null, 2).replaceAll('\n', '\n    ');
      if (slugProp) {
        candidate = `${existingRaw.slice(0, slugProp.valStart)}${formattedVal}${existingRaw.slice(slugProp.valEnd)}`;
      } else {
        const line = `    ${JSON.stringify(slug)}: ${formattedVal}`;
        candidate = insertIntoJsonObject(existingRaw, rootProp.valStart, secObj.closeBraceIdx, secObj.props, line);
      }
    }
    if (candidate !== null) {
      const validated = parseJsonc(candidate);
      if (!validated || typeof validated !== 'object' || Array.isArray(validated)) {
        throw new Error('Failed to validate updated JSONC document');
      }
      return candidate;
    }
  }

  const doc = sanitizeJsonObject(parsed);
  const section = existingMap ? sanitizeJsonObject(existingMap) : {};
  section[slug] = entry;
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
  const parsed = parseJsonc(existingRaw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Existing JSON config root must be an object (${spec.rootKey})`);
  }
  const section = parsed[spec.rootKey];
  if (!section || typeof section !== 'object' || Array.isArray(section) || !Object.hasOwn(section, slug)) {
    return { changed: false, content: existingRaw };
  }

  const rootOpen = skipJsoncTrivia(existingRaw, 0);
  if (existingRaw[rootOpen] === '{') {
    const rootObj = findJsonObjectProperties(existingRaw, rootOpen);
    const rootProp = rootObj.props.find((p) => p.key === spec.rootKey);
    if (rootProp && existingRaw[rootProp.valStart] === '{') {
      const secObj = findJsonObjectProperties(existingRaw, rootProp.valStart);
      const idx = secObj.props.findIndex((p) => p.key === slug);
      if (idx !== -1) {
        const target = secObj.props[idx];
        const start = findLineIndentStart(existingRaw, target.keyStart);
        let end = target.commaIdx !== -1 ? target.commaIdx + 1 : target.valEnd;
        let checkAfter = end;
        while (checkAfter < existingRaw.length && (existingRaw[checkAfter] === ' ' || existingRaw[checkAfter] === '\t')) {
          checkAfter += 1;
        }
        if (existingRaw[checkAfter] === '\r' && existingRaw[checkAfter + 1] === '\n') {
          end = checkAfter + 2;
        } else if (existingRaw[checkAfter] === '\n') {
          end = checkAfter + 1;
        }
        let candidate = `${existingRaw.slice(0, start)}${existingRaw.slice(end)}`;
        if (target.commaIdx === -1 && idx > 0 && secObj.props[idx - 1].commaIdx !== -1) {
          const prevComma = secObj.props[idx - 1].commaIdx;
          candidate = `${candidate.slice(0, prevComma)}${candidate.slice(prevComma + 1)}`;
        }
        const validated = parseJsonc(candidate);
        if (!validated || typeof validated !== 'object' || Array.isArray(validated)) {
          throw new Error('Failed to validate JSONC document after removal');
        }
        return {
          changed: true,
          content: candidate,
        };
      }
    }
  }

  const doc = sanitizeJsonObject(parsed);
  const nextSection = sanitizeJsonObject(section);
  delete nextSection[slug];
  doc[spec.rootKey] = nextSection;
  return { changed: true, content: `${JSON.stringify(doc, null, 2)}\n` };
}

function parseTomlHeaderSegments(headerText) {
  const segments = [];
  let i = 0;
  const len = headerText.length;
  while (i < len) {
    while (i < len && (headerText[i] === ' ' || headerText[i] === '\t')) i += 1;
    if (i >= len) break;
    const ch = headerText[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let val = '';
      while (i < len && headerText[i] !== quote) {
        if (quote === '"' && headerText[i] === '\\' && i + 1 < len) {
          i += 1;
          val += headerText[i];
        } else {
          val += headerText[i];
        }
        i += 1;
      }
      if (headerText[i] !== quote) return null;
      i += 1;
      segments.push(val);
    } else {
      let val = '';
      while (i < len && headerText[i] !== '.' && headerText[i] !== ' ' && headerText[i] !== '\t') {
        val += headerText[i];
        i += 1;
      }
      if (!val) return null;
      segments.push(val);
    }
    while (i < len && (headerText[i] === ' ' || headerText[i] === '\t')) i += 1;
    if (i < len) {
      if (headerText[i] !== '.') return null;
      i += 1;
    }
  }
  return segments.length > 0 ? segments : null;
}

function parseTomlHeader(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[')) return null;
  const isArrayTable = trimmed.startsWith('[[');
  const start = isArrayTable ? 2 : 1;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let closeIdx = -1;

  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === ']') {
      if (isArrayTable) {
        if (trimmed[i + 1] !== ']') return null;
        closeIdx = i;
        break;
      }
      closeIdx = i;
      break;
    }
  }
  if (closeIdx === -1) return null;
  const afterStart = isArrayTable ? closeIdx + 2 : closeIdx + 1;
  const after = trimmed.slice(afterStart).trim();
  if (after && !after.startsWith('#')) return null;
  const segments = parseTomlHeaderSegments(trimmed.slice(start, closeIdx));
  if (!segments) return null;
  return { isArrayTable, segments };
}

function removeTomlSectionLines(lines, slug) {
  const out = [];
  let skipping = false;
  let removed = false;
  let bracketDepth = 0;
  let multilineQuote = null;

  for (const line of lines) {
    const canBeHeader = bracketDepth === 0 && multilineQuote === null;
    const header = canBeHeader ? parseTomlHeader(line) : null;
    if (header !== null) {
      const segs = header.segments;
      if (!header.isArrayTable && segs.length >= 2 && segs[0] === 'mcp_servers' && segs[1] === slug) {
        skipping = true;
        removed = true;
        continue;
      }
      skipping = false;
    }

    // Update multiline string / array depth cleanly so array items starting with '[' are never mistaken for headers.
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (multilineQuote) {
        if (multilineQuote === '"""' && escaped) {
          escaped = false;
          continue;
        }
        if (multilineQuote === '"""' && ch === '\\') {
          escaped = true;
          continue;
        }
        if (line.slice(i, i + 3) === multilineQuote) {
          multilineQuote = null;
          i += 2;
        }
        continue;
      }
      if (inDouble) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inDouble = false;
        continue;
      }
      if (inSingle) {
        if (ch === "'") inSingle = false;
        continue;
      }
      if (ch === '#') break;
      if (line.slice(i, i + 3) === '"""') {
        multilineQuote = '"""';
        i += 2;
      } else if (line.slice(i, i + 3) === "'''") {
        multilineQuote = "'''";
        i += 2;
      } else if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === '[') {
        bracketDepth += 1;
      } else if (ch === ']' && bracketDepth > 0) {
        bracketDepth -= 1;
      }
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
  const { lines: stripped } = removeTomlSectionLines(baseLines, slug);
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
  const { lines, removed } = removeTomlSectionLines(baseLines, slug);
  if (!removed) {
    return { changed: false, content: existingRaw };
  }
  const text = lines.join('\n').trimEnd();
  return { changed: true, content: text ? `${text}\n` : '' };
}

function splitYamlTopLevelHeader(line) {
  if (!line || line[0] === ' ' || line[0] === '\t' || line[0] === '#') return null;
  const colonIdx = line.indexOf(':');
  if (colonIdx <= 0) return null;
  const key = line.slice(0, colonIdx).trim();
  const restRaw = line.slice(colonIdx + 1);
  // Find inline comment outside single/double quotes.
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let commentIdx = -1;
  for (let i = 0; i < restRaw.length; i += 1) {
    const ch = restRaw[i];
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
    } else if (ch === '#' && (i === 0 || restRaw[i - 1] === ' ' || restRaw[i - 1] === '\t')) {
      commentIdx = i;
      break;
    }
  }
  const valuePart = (commentIdx === -1 ? restRaw : restRaw.slice(0, commentIdx)).trim();
  const commentPart = commentIdx === -1 ? '' : restRaw.slice(commentIdx).trimEnd();
  return { key, valuePart, commentPart };
}

function removeYamlSectionEntry(raw, slug, rootKey = 'extensions') {
  const lines = raw.replaceAll('\r\n', '\n').split('\n');
  const startMarker = `  # character-kit:begin ${slug}`;
  const endMarker = `  # character-kit:end ${slug}`;
  const targetKey = `  ${slug}:`;
  const out = [];
  let buffered = [];
  let inSection = false;
  let skipping = false;
  let skippingMarkers = false;
  let removed = false;

  const endSkipAndFlush = () => {
    skipping = false;
    if (buffered.length > 0) {
      out.push(...buffered);
      buffered = [];
    }
  };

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

    const topHeader = splitYamlTopLevelHeader(line);
    if (topHeader !== null) {
      inSection = topHeader.key === rootKey;
      if (skipping) endSkipAndFlush();
      out.push(line);
      continue;
    }

    if (inSection) {
      const trimmed = line.trim();
      if (trimmed === '' || (trimmed.startsWith('#') && !line.startsWith('   '))) {
        if (skipping) {
          buffered.push(line);
        } else {
          out.push(line);
        }
        continue;
      }
      if (line.startsWith('  ') && !line.startsWith('   ')) {
        if (line.trimEnd() === targetKey || line.trimEnd().startsWith(`${targetKey} `)) {
          if (skipping) buffered = [];
          skipping = true;
          removed = true;
          continue;
        }
        if (skipping) endSkipAndFlush();
      }
    }

    if (skipping) {
      // Child field inside the removed extension discards any preceding blank/comment buffer within it.
      buffered = [];
      continue;
    }

    out.push(line);
  }
  if (skipping && buffered.length > 0) {
    out.push(...buffered);
  }
  return { lines: out, removed };
}

function yamlEntryLinesForKind(kind, slug, name, url) {
  if (kind === 'hermesYaml') {
    return [
      `  # character-kit:begin ${slug}`,
      `  ${slug}:`,
      `    url: "${escapeTomlString(url)}"`,
      '    auth: oauth',
      `  # character-kit:end ${slug}`,
    ];
  }
  return [
    `  # character-kit:begin ${slug}`,
    `  ${slug}:`,
    `    name: "${escapeTomlString(name)}"`,
    '    type: streamable_http',
    `    uri: "${escapeTomlString(url)}"`,
    '    enabled: true',
    `  # character-kit:end ${slug}`,
  ];
}

function upsertYamlConfig(existingRaw, kind, slug, name, url) {
  const rootKey = kind === 'hermesYaml' ? 'mcp_servers' : 'extensions';
  const entryLines = yamlEntryLinesForKind(kind, slug, name, url);
  if (existingRaw === null || !existingRaw.trim()) {
    return [`${rootKey}:`, ...entryLines, ''].join('\n');
  }
  const { lines: cleanLines } = removeYamlSectionEntry(existingRaw, slug, rootKey);
  const extIdx = cleanLines.findIndex((line) => splitYamlTopLevelHeader(line)?.key === rootKey);
  if (extIdx === -1) {
    const out = [...cleanLines];
    if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    out.push(`${rootKey}:`, ...entryLines);
    return `${out.join('\n').trimEnd()}\n`;
  }

  const extHeader = splitYamlTopLevelHeader(cleanLines[extIdx]);
  if (extHeader.valuePart && extHeader.valuePart !== '{}' && extHeader.valuePart !== 'null' && extHeader.valuePart !== '~') {
    throw new Error(`Unsupported inline YAML value for ${rootKey}: ${extHeader.valuePart}`);
  }
  const normalizedHeader = extHeader.commentPart ? `${rootKey}: ${extHeader.commentPart}` : `${rootKey}:`;
  const next = [
    ...cleanLines.slice(0, extIdx),
    normalizedHeader,
    ...entryLines,
    ...cleanLines.slice(extIdx + 1),
  ];
  return `${next.join('\n').trimEnd()}\n`;
}

function removeYamlConfig(existingRaw, kind, slug) {
  const rootKey = kind === 'hermesYaml' ? 'mcp_servers' : 'extensions';
  if (existingRaw === null) {
    return { changed: false, content: null };
  }
  const { lines, removed } = removeYamlSectionEntry(existingRaw, slug, rootKey);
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
  const safeSlug = String(opts.slug || '').trim().toLowerCase();
  const safeName = String(opts.name || '').trim();
  const safeUrl = String(opts.mcpUrl || '').trim();

  if (clientId) {
    const entry = getClient(clientId);
    if (!entry) {
      throw new TypeError(`Unknown AI client: ${clientId}`);
    }
    const recipe = renderClientRecipe(entry.id, {
      slug: safeSlug,
      name: safeName,
      mcpUrl: safeUrl,
      stdioPackage: opts.stdioPackage ?? null,
    });
    if (recipe.configFormat === 'portal') {
      throw new TypeError(`Client ${entry.id} uses portal UI and cannot be written as a local config file`);
    }
    format = entry.configFormat;
    remoteConfigKind = opts.remoteConfigKind || entry.remoteConfigKind;
  } else {
    remoteConfigKind = remoteConfigKind || (format === 'toml' ? 'tomlMcpServers' : format === 'yaml' ? 'gooseYaml' : 'mcpServers');
    renderClientRecipe(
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
        remoteConfigKind,
        stepsTemplate: ['Connect'],
      },
      { slug: safeSlug, name: safeName, mcpUrl: safeUrl },
    );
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
    nextContent = upsertYamlConfig(existingRaw, remoteConfigKind, safeSlug, safeName, safeUrl);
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
  } else if (existingRaw !== null) {
    enforceMode0600(resolvedPath);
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
  let format = opts.format;
  let remoteConfigKind = opts.remoteConfigKind;
  if (typeof opts.clientId === 'string' && opts.clientId.trim()) {
    const entry = getClient(opts.clientId.trim());
    if (!entry) {
      throw new TypeError(`Unknown AI client: ${opts.clientId}`);
    }
    if (entry.configFormat === 'portal') {
      throw new TypeError(`Client ${entry.id} uses portal UI and has no local config file`);
    }
    format = format || entry.configFormat;
    remoteConfigKind = remoteConfigKind || entry.remoteConfigKind;
  }
  format = format || 'json';
  remoteConfigKind = remoteConfigKind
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
    res = removeYamlConfig(existingRaw, remoteConfigKind, slug);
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
