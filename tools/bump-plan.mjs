#!/usr/bin/env node
/**
 * Updates pinned references to Colorado-Startups/character-kit across a downstream repository:
 *   - Cargo.toml git dependencies (`character-kit-core`, `tauri-plugin-character-kit`)
 *   - .github/workflows/*.yml reusable workflow SHA pins (`# vX.Y.Z`)
 *   - package.json dependency ranges for `@colorado-startups/character-kit`
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const KIT_CRATES = new Set(['character-kit-core', 'tauri-plugin-character-kit']);
const KIT_REPO_RE = /\bgit\s*=\s*["']https:\/\/github\.com\/Colorado-Startups\/character-kit(?:\.git)?["']/;
const WORKFLOW_PIN_RE =
  /(Colorado-Startups\/character-kit\/\.github\/workflows\/[A-Za-z0-9_.-]+\.yml)@[0-9a-f]{40}(?:[ \t]*#[^\r\n]*)?/g;
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'gen']);
const NPM_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const NPM_PACKAGE = '@colorado-startups/character-kit';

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

function isDepsSectionHeader(sectionNoSpace) {
  if (/^\[(?:workspace\.)?(?:build-|dev-)?dependencies\]$/.test(sectionNoSpace)) {
    return { kind: 'table', crateKey: '' };
  }
  if (/^\[target\.[^\]]+\.(?:build-|dev-)?dependencies\]$/.test(sectionNoSpace)) {
    return { kind: 'table', crateKey: '' };
  }
  const sub =
    /^\[(?:workspace\.)?(?:build-|dev-)?dependencies\.([A-Za-z0-9_-]+)\]$/.exec(sectionNoSpace) ??
    /^\[target\.[^\]]+\.(?:build-|dev-)?dependencies\.([A-Za-z0-9_-]+)\]$/.exec(sectionNoSpace);
  if (sub) {
    return { kind: 'subtable', crateKey: sub[1] };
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
      const assign = /^([A-Za-z0-9_-]+)\s*=\s*\{/.exec(code);
      if (assign) {
        const crateKey = assign[1];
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

/** Updates full-SHA workflow `uses:` pins pointing at Colorado-Startups/character-kit reusable workflows. */
export function rewriteWorkflowPins(content, sha, tag) {
  const validSha = validateSha(sha);
  const validTag = validateTag(tag);
  return content.replace(WORKFLOW_PIN_RE, (_, wfPath) => `${wfPath}@${validSha} # ${validTag}`);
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

/** Applies character-kit Cargo, workflow SHA, and npm bumps across `repoDir`. */
export function applyBumpPlan(repoDir, { tag, sha, write = false }) {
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

  changed.sort();
  return { tag: validTag, sha: validSha, changed };
}

function main() {
  const args = process.argv.slice(2);
  let dir = '';
  let tag = '';
  let sha = '';
  let write = false;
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
    } else {
      console.error(`Unknown or incomplete argument: ${args[i]}`);
      process.exit(2);
    }
  }
  if (!dir || !tag || !sha) {
    console.error('Usage: node tools/bump-plan.mjs --dir <path> --tag <vX.Y.Z> --sha <40-hex> [--write]');
    process.exit(2);
  }
  try {
    const result = applyBumpPlan(dir, { tag, sha, write });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
