#!/usr/bin/env node
/**
 * Updates pinned references to Colorado-Startups/character-kit across a downstream repository:
 *   - Cargo.toml git dependencies (`character-kit-core`, `tauri-plugin-character-kit`)
 *   - .github/workflows/*.yml reusable workflow SHA or tag pins (`# vX.Y.Z`)
 *   - package.json dependency ranges for `@colorado-startups/character-kit`
 * Optionally refreshes matching `Cargo.lock` and `package-lock.json` files using sanitized env.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TAG_RE =
  /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const KIT_CRATES = new Set(['character-kit-core', 'tauri-plugin-character-kit']);
const KIT_REPO_RE = /\bgit\s*=\s*["']https:\/\/github\.com\/colorado-startups\/character-kit(?:\.git)?["']/i;
const KIT_WORKFLOW_PATH_RE =
  /^colorado-startups\/character-kit\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/i;
const BLOCK_SCALAR_MAP_RE =
  /^([ \t]*)(?:-[ \t]+)?(?:[^:#"'\s][^:#]*|"[^"]+"|'[^']+')[ \t]*:[ \t]*([|>])(?:[+-][1-9]?|[1-9][+-]?)?[ \t]*(?:#.*)?$/;
const BLOCK_SCALAR_SEQ_RE =
  /^([ \t]*)-[ \t]+([|>])(?:[+-][1-9]?|[1-9][+-]?)?[ \t]*(?:#.*)?$/;
const USES_SINGLE_LINE_RE =
  /^([ \t]*(?:-[ \t]+)?(?:uses|"uses"|'uses')[ \t]*:[ \t]*)((["']?)([^"'\s#]+)\3)([ \t]*(?:#[^\r\n]*)?)$/;
const USES_HEADER_ONLY_RE =
  /^([ \t]*)(?:-[ \t]+)?(?:uses|"uses"|'uses')[ \t]*:[ \t]*(?:#[^\r\n]*)?$/;
const USES_NEXT_LINE_VAL_RE =
  /^([ \t]*)((["']?)([^"'\s#]+)\3)([ \t]*(?:#[^\r\n]*)?)$/;
const INLINE_FLOW_MAP_RE =
  /^[ \t]*(?:-[ \t]+|(?:[^:#"'\s][^:#]*|"[^"]+"|'[^']+')[ \t]*:[ \t]*)\{/;
const INLINE_USES_RE =
  /(^|[{,][ \t]*)((?:uses|"uses"|'uses')[ \t]*:[ \t]*)((["']?)([^"'\s#,}]+)\4)(?=[ \t]*[,}])/g;
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'gen']);
const NPM_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const NPM_PACKAGE = '@colorado-startups/character-kit';
const SENSITIVE_ENV_KEYS = [
  'KIT_BUMP_TOKEN',
  'KIT_BUMP_REPOS',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'NODE_AUTH_TOKEN',
  'NPM_TOKEN',
];

/** Validates a semantic version release tag such as `v1.0.0` or `v0.1.0-alpha.1`. */
export function validateTag(tag) {
  const clean = String(tag ?? '').trim();
  if (!TAG_RE.test(clean)) {
    throw new Error(`Invalid release tag "${tag}": expected vMAJOR.MINOR.PATCH[-prerelease]`);
  }
  return clean;
}

/** Validates a full 40-character lowercase hexadecimal Git commit SHA. */
export function validateSha(sha) {
  const clean = String(sha ?? '').trim();
  if (!SHA_RE.test(clean)) {
    throw new Error(`Invalid commit SHA "${sha}": expected 40 lowercase hex characters`);
  }
  return clean;
}

/** Returns a copy of `env` stripped of git/token credentials for lockfile resolution subprocesses. */
export function sanitizeSubprocessEnv(env = process.env) {
  const clean = { ...env };
  for (const key of SENSITIVE_ENV_KEYS) {
    delete clean[key];
  }
  return clean;
}

function unquoteTomlKey(raw) {
  const t = raw.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
  if (t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\');
  }
  return t;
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

function parseTomlKeyToken(src, pos) {
  if (pos >= src.length) return null;
  if (src[pos] === '"' || src[pos] === "'") {
    const q = src[pos];
    let i = pos + 1;
    let escaped = false;
    let out = '';
    while (i < src.length) {
      const ch = src[i];
      if (q === '"' && ch === '\\' && !escaped) {
        escaped = true;
        i += 1;
        continue;
      }
      if (ch === q && !escaped) {
        return { key: out, next: i + 1 };
      }
      if (escaped) {
        out += ch;
        escaped = false;
      } else {
        out += ch;
      }
      i += 1;
    }
    return null;
  }
  let i = pos;
  while (i < src.length && /[A-Za-z0-9_.-]/.test(src[i]) && src[i] !== '.') {
    i += 1;
  }
  return i > pos ? { key: src.slice(pos, i), next: i } : null;
}

function isDepsSectionHeader(sectionNoSpace) {
  if (!sectionNoSpace.startsWith('[') || !sectionNoSpace.endsWith(']')) {
    return { kind: 'other', crateKey: '' };
  }
  let inner = sectionNoSpace.slice(1, -1);
  if (inner.startsWith('target.')) {
    const parsedTarget = parseTomlKeyToken(inner, 7);
    if (!parsedTarget || inner[parsedTarget.next] !== '.') {
      return { kind: 'other', crateKey: '' };
    }
    inner = inner.slice(parsedTarget.next + 1);
  } else if (inner.startsWith('workspace.')) {
    inner = inner.slice(10);
  }
  for (const depPrefix of ['dependencies', 'dev-dependencies', 'build-dependencies']) {
    if (inner === depPrefix) {
      return { kind: 'table', crateKey: '' };
    }
    if (inner.startsWith(`${depPrefix}.`)) {
      const parsedCrate = parseTomlKeyToken(inner, depPrefix.length + 1);
      if (parsedCrate && parsedCrate.next === inner.length) {
        return { kind: 'subtable', crateKey: parsedCrate.key };
      }
    }
  }
  return { kind: 'other', crateKey: '' };
}

function braceDelta(line) {
  let quote = '';
  let escaped = false;
  let delta = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote === '"' && ch === '\\' && !escaped) {
      escaped = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && !escaped) {
      quote = quote === ch ? '' : quote || ch;
    } else if (!quote) {
      if (ch === '{') delta += 1;
      else if (ch === '}') delta -= 1;
      else if (ch === '#') break;
    }
    escaped = false;
  }
  return delta;
}

function targetsKitCrate(blockText, crateKey) {
  if (!KIT_REPO_RE.test(blockText)) return false;
  if (KIT_CRATES.has(crateKey)) return true;
  const pkgMatch = /\bpackage\s*=\s*["']([^"']+)["']/.exec(blockText);
  return pkgMatch ? KIT_CRATES.has(pkgMatch[1]) : false;
}

/** Rewrites `tag = "..."` for character-kit Cargo git dependencies while leaving all other entries untouched. */
export function rewriteCargoToml(content, tag) {
  const validTag = validateTag(tag);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);

  let sectionInfo = { kind: 'other', crateKey: '' };
  let idx = 0;
  while (idx < lines.length) {
    const code = stripTomlComment(lines[idx]);
    if (/^\[/.test(code) && !/^\[\[/.test(code)) {
      sectionInfo = isDepsSectionHeader(code.replace(/\s+/g, ''));
      if (sectionInfo.kind === 'subtable') {
        const start = idx + 1;
        let end = start;
        while (end < lines.length && !/^\[/.test(stripTomlComment(lines[end]))) {
          end += 1;
        }
        const subBlock = lines.slice(start, end).map(stripTomlComment).join('\n');
        if (targetsKitCrate(subBlock, sectionInfo.crateKey)) {
          for (let j = start; j < end; j += 1) {
            const raw = lines[j];
            if (/^\s*tag\s*=/.test(stripTomlComment(raw))) {
              lines[j] = raw.replace(/^(\s*tag\s*=\s*)(["'])[^"']*\2/, `$1$2${validTag}$2`);
            }
          }
        }
        idx = end;
        continue;
      }
      idx += 1;
      continue;
    }

    if (sectionInfo.kind === 'table') {
      const assign = /^([A-Za-z0-9_-]+|"[^"]+"|'[^']+')\s*=\s*\{/.exec(code);
      if (assign) {
        const crateKey = unquoteTomlKey(assign[1]);
        const start = idx;
        let depth = braceDelta(lines[idx]);
        let end = idx + 1;
        while (depth > 0 && end < lines.length) {
          depth += braceDelta(lines[end]);
          end += 1;
        }
        const block = lines.slice(start, end).map(stripTomlComment).join('\n');
        if (targetsKitCrate(block, crateKey)) {
          for (let j = start; j < end; j += 1) {
            if (/\btag\s*=\s*["']/.test(stripTomlComment(lines[j]))) {
              lines[j] = lines[j].replace(/(\btag\s*=\s*)(["'])[^"']*\2/, `$1$2${validTag}$2`);
            }
          }
        }
        idx = end;
        continue;
      }
    }
    idx += 1;
  }

  return lines.join(eol);
}

function countLeadingSpaces(line) {
  let i = 0;
  while (i < line.length && line[i] === ' ') {
    i += 1;
  }
  return i;
}

function parseKitWorkflowTarget(rawTarget) {
  const atIdx = rawTarget.indexOf('@');
  if (atIdx <= 0 || rawTarget.indexOf('@', atIdx + 1) !== -1) {
    return null;
  }
  const wfPath = rawTarget.slice(0, atIdx);
  const ref = rawTarget.slice(atIdx + 1);
  if (!KIT_WORKFLOW_PATH_RE.test(wfPath)) {
    return null;
  }
  if (!SHA_RE.test(ref) && !TAG_RE.test(ref)) {
    return null;
  }
  return { wfPath, ref };
}

function parseBlockScalarHeader(line) {
  const mapMatch = BLOCK_SCALAR_MAP_RE.exec(line);
  if (mapMatch) {
    const headerIndent = countLeadingSpaces(line);
    const indicatorPart = line.slice(line.indexOf(':') + 1);
    const explicitDigit = /([1-9])/.exec(indicatorPart.split('#')[0]);
    const explicitIndent = explicitDigit ? headerIndent + Number(explicitDigit[1]) : null;
    return { headerIndent, explicitIndent };
  }
  const seqMatch = BLOCK_SCALAR_SEQ_RE.exec(line);
  if (seqMatch) {
    const headerIndent = countLeadingSpaces(line);
    const indicatorPart = line.slice(line.indexOf('-') + 1);
    const explicitDigit = /([1-9])/.exec(indicatorPart.split('#')[0]);
    const explicitIndent = explicitDigit ? headerIndent + Number(explicitDigit[1]) : null;
    return { headerIndent, explicitIndent };
  }
  return null;
}

function rewriteInlineFlowUses(line, validSha) {
  if (!INLINE_FLOW_MAP_RE.test(line)) {
    return line;
  }
  const openIdx = line.indexOf('{');
  let quote = '';
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx === -1) {
    return line;
  }
  const before = line.slice(0, openIdx);
  const flow = line.slice(openIdx, closeIdx + 1);
  const after = line.slice(closeIdx + 1);
  const updatedFlow = flow.replace(INLINE_USES_RE, (full, sep, usesKey, _whole, q, rawTarget) => {
    const parsed = parseKitWorkflowTarget(rawTarget);
    if (!parsed) {
      return full;
    }
    return `${sep}${usesKey}${q}${parsed.wfPath}@${validSha}${q}`;
  });
  return `${before}${updatedFlow}${after}`;
}

/** Updates full-SHA or semver-tag workflow `uses:` pins pointing at Colorado-Startups/character-kit reusable workflows. */
export function rewriteWorkflowPins(content, sha, tag) {
  const validSha = validateSha(sha);
  const validTag = validateTag(tag);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);

  let blockScalar = null;
  let pendingUsesIndent = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (blockScalar) {
      if (!trimmed) {
        continue;
      }
      const indent = countLeadingSpaces(line);
      if (blockScalar.contentIndent === null) {
        if (indent > blockScalar.headerIndent && (blockScalar.explicitIndent === null || indent >= blockScalar.explicitIndent)) {
          blockScalar.contentIndent = blockScalar.explicitIndent ?? indent;
          continue;
        }
        blockScalar = null;
      } else if (indent >= blockScalar.contentIndent) {
        continue;
      } else {
        blockScalar = null;
      }
    }

    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (pendingUsesIndent !== null) {
      const indent = countLeadingSpaces(line);
      const nextMatch = indent > pendingUsesIndent ? USES_NEXT_LINE_VAL_RE.exec(line) : null;
      pendingUsesIndent = null;
      if (nextMatch) {
        const [, valIndent, _whole, quote, rawTarget] = nextMatch;
        const parsed = parseKitWorkflowTarget(rawTarget);
        if (parsed) {
          lines[idx] = `${valIndent}${quote}${parsed.wfPath}@${validSha}${quote} # ${validTag}`;
          continue;
        }
      }
    }

    const header = parseBlockScalarHeader(line);
    if (header) {
      blockScalar = {
        headerIndent: header.headerIndent,
        explicitIndent: header.explicitIndent,
        contentIndent: null,
      };
      continue;
    }

    const singleMatch = USES_SINGLE_LINE_RE.exec(line);
    if (singleMatch) {
      const [, prefix, _whole, quote, rawTarget] = singleMatch;
      const parsed = parseKitWorkflowTarget(rawTarget);
      if (parsed) {
        lines[idx] = `${prefix}${quote}${parsed.wfPath}@${validSha}${quote} # ${validTag}`;
      }
      continue;
    }

    const headerOnlyMatch = USES_HEADER_ONLY_RE.exec(line);
    if (headerOnlyMatch) {
      pendingUsesIndent = countLeadingSpaces(line);
      continue;
    }

    if (line.includes('{')) {
      lines[idx] = rewriteInlineFlowUses(line, validSha);
    }
  }

  return lines.join(eol);
}

/** Updates `@colorado-startups/character-kit` ranges in package.json while preserving untouched files byte-for-byte. */
export function rewritePackageJson(content, tag) {
  const validTag = validateTag(tag);
  const nextRange = `^${validTag.slice(1)}`;
  const pkg = JSON.parse(content);
  let modified = false;
  for (const field of NPM_SECTIONS) {
    const deps = pkg?.[field];
    if (deps && typeof deps === 'object' && typeof deps[NPM_PACKAGE] === 'string') {
      if (deps[NPM_PACKAGE] !== nextRange) {
        deps[NPM_PACKAGE] = nextRange;
        modified = true;
      }
    }
  }
  if (!modified) return content;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const serialized = JSON.stringify(pkg, null, 2).replaceAll('\n', eol);
  return content.endsWith('\n') ? `${serialized}${eol}` : serialized;
}

function walkRepoFiles(rootDir, currentDir = rootDir, out = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkRepoFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      const rel = relative(rootDir, full).replaceAll('\\', '/');
      if (
        entry.name === 'Cargo.toml' ||
        entry.name === 'package.json' ||
        /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(rel)
      ) {
        out.push({ rel, full, name: entry.name });
      }
    }
  }
  return out;
}

function findAncestorLockDir(startDir, rootDir, lockName) {
  let cur = resolve(startDir);
  const root = resolve(rootDir);
  while (true) {
    const candidate = join(cur, lockName);
    if (existsSync(candidate) && !lstatSync(candidate).isSymbolicLink()) {
      return cur;
    }
    if (cur === root) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function defaultRunCommand(cmd, args, opts) {
  try {
    execFileSync(cmd, args, { ...opts, stdio: opts.quietErrors ? 'ignore' : 'pipe' });
  } catch (err) {
    if (opts.quietErrors) {
      throw new Error(`${cmd} lockfile refresh exited with status ${err?.status ?? 1}`);
    }
    throw err;
  }
}

function detectKitCratesInLock(lockText, manifestText = '') {
  const pkgs = new Set();
  let curName = '';
  let curSource = '';
  const flush = () => {
    if (curName && /github\.com\/colorado-startups\/character-kit/i.test(curSource)) {
      pkgs.add(curName);
    }
    curName = '';
    curSource = '';
  };
  for (const line of lockText.split(/\r?\n/)) {
    const t = line.trim();
    if (t === '[[package]]') {
      flush();
      continue;
    }
    const nm = /^name\s*=\s*["']([^"']+)["']$/.exec(t);
    if (nm) curName = nm[1];
    const src = /^source\s*=\s*["']([^"']+)["']$/.exec(t);
    if (src) curSource = src[1];
  }
  flush();
  if (pkgs.size === 0 && manifestText) {
    for (const crate of KIT_CRATES) {
      if (manifestText.includes(crate)) pkgs.add(crate);
    }
  }
  return [...pkgs];
}

function refreshAffectedLockfiles(absDir, changedFiles, runCommand, quietErrors) {
  const cleanEnv = sanitizeSubprocessEnv();
  const extraChanged = [];
  const cargoDirs = new Set();
  const npmDirs = new Set();

  for (const rel of changedFiles) {
    const full = join(absDir, rel);
    if (rel === 'Cargo.toml' || rel.endsWith('/Cargo.toml')) {
      const lockDir = findAncestorLockDir(dirname(full), absDir, 'Cargo.lock');
      if (lockDir) cargoDirs.add(lockDir);
    } else if (rel === 'package.json' || rel.endsWith('/package.json')) {
      const lockDir = findAncestorLockDir(dirname(full), absDir, 'package-lock.json');
      if (lockDir) npmDirs.add(lockDir);
    }
  }

  for (const lockDir of cargoDirs) {
    const lockPath = join(lockDir, 'Cargo.lock');
    const manifestPath = join(lockDir, 'Cargo.toml');
    const prev = readFileSync(lockPath, 'utf8');
    const manifestText = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : '';
    const pkgs = detectKitCratesInLock(prev, manifestText);
    if (pkgs.length === 0) continue;
    const args = ['update', '--manifest-path', manifestPath];
    for (const pkg of pkgs) {
      args.push('-p', pkg);
    }
    runCommand('cargo', args, { cwd: lockDir, env: cleanEnv, quietErrors });
    const next = readFileSync(lockPath, 'utf8');
    if (next !== prev) {
      extraChanged.push(relative(absDir, lockPath).replaceAll('\\', '/'));
    }
  }

  for (const lockDir of npmDirs) {
    const lockPath = join(lockDir, 'package-lock.json');
    const prev = readFileSync(lockPath, 'utf8');
    runCommand('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: lockDir,
      env: cleanEnv,
      quietErrors,
    });
    const next = readFileSync(lockPath, 'utf8');
    if (next !== prev) {
      extraChanged.push(relative(absDir, lockPath).replaceAll('\\', '/'));
    }
  }

  return extraChanged;
}

/** Applies character-kit Cargo, workflow SHA, npm bumps, and optional lockfile refreshes across `repoDir`. */
export function applyBumpPlan(
  repoDir,
  { tag, sha, write = false, refreshLocks = false, quietErrors = false, runCommand = defaultRunCommand }
) {
  const validTag = validateTag(tag);
  const validSha = validateSha(sha);
  const absDir = resolve(repoDir);
  const changed = [];

  for (const file of walkRepoFiles(absDir)) {
    const prev = readFileSync(file.full, 'utf8');
    let next = prev;
    if (file.name === 'Cargo.toml') {
      next = rewriteCargoToml(prev, validTag);
    } else if (file.name === 'package.json') {
      next = rewritePackageJson(prev, validTag);
    } else {
      next = rewriteWorkflowPins(prev, validSha, validTag);
    }
    if (next !== prev) {
      changed.push(file.rel);
      if (write) {
        writeFileSync(file.full, next, 'utf8');
      }
    }
  }

  if (write && refreshLocks && changed.length > 0) {
    for (const lockRel of refreshAffectedLockfiles(absDir, changed, runCommand, quietErrors)) {
      if (!changed.includes(lockRel)) changed.push(lockRel);
    }
  }

  changed.sort();
  return { tag: validTag, sha: validSha, changed };
}

function main() {
  const args = process.argv.slice(2);
  let dir = '';
  let tag = '';
  let sha = '';
  let write = false;
  let refreshLocks = false;
  let quiet = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--dir' && args[i + 1]) {
      dir = args[i + 1];
      i += 1;
    } else if (args[i] === '--tag' && args[i + 1]) {
      tag = args[i + 1];
      i += 1;
    } else if (args[i] === '--sha' && args[i + 1]) {
      sha = args[i + 1];
      i += 1;
    } else if (args[i] === '--write') {
      write = true;
    } else if (args[i] === '--refresh-locks') {
      refreshLocks = true;
    } else if (args[i] === '--quiet') {
      quiet = true;
    } else {
      console.error(`Unknown or incomplete argument: ${args[i]}`);
      process.exit(2);
    }
  }
  if (!dir || !tag || !sha) {
    console.error(
      'Usage: node tools/bump-plan.mjs --dir <path> --tag <vX.Y.Z> --sha <40-hex> [--write] [--refresh-locks] [--quiet]'
    );
    process.exit(2);
  }
  try {
    const result = applyBumpPlan(dir, { tag, sha, write, refreshLocks, quietErrors: quiet });
    if (quiet) {
      console.log(JSON.stringify({ tag: result.tag, changedCount: result.changed.length }));
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
