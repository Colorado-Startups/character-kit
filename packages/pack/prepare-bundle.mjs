#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Configurable shared -app bundle staging, product.lock verification, and deterministic manifest CLI.

import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatProductLock, validateProductLock } from '../../pin/index.mjs';

export const BUNDLE_MANIFEST_SCHEMA = 'colorado-startups.bundle-manifest/v1';
export const DEFAULT_WORKER_ENV_VAR = 'CHARACTER_KIT_WORKER_BUNDLE';
export const DEFAULT_LOCK_FILE = 'product.lock';
export const DEFAULT_WORKER_SOURCE = 'app/vendor/worker.mjs';
export const DEFAULT_WORKER_DEST = 'app/src-tauri/resources/worker.mjs';
export const DEFAULT_MIGRATIONS_DIR = 'app/vendor/migrations';

const DEFAULT_KIT_APP_DIR = fileURLToPath(new URL('../app', import.meta.url));
const DEFAULT_KIT_REGISTRY_DIR = fileURLToPath(new URL('../../registry', import.meta.url));
const requireFromHere = createRequire(import.meta.url);
const SHA64_RE = /^[0-9a-f]{64}$/;
const PROSE_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs']);
const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs']);

const FLAGS_WITH_VALUE = new Map([
  ['--root', 'rootDir'],
  ['--config', 'configPath'],
  ['--lock', 'lockPath'],
  ['--expected-repo', 'expectedRepo'],
  ['--source', 'workerSource'],
  ['--dest', 'workerDest'],
  ['--migrations-dir', 'migrationsDir'],
  ['--max-worker-bytes', 'maxWorkerBytes'],
  ['--manifest-out', 'manifestOut'],
  ['--source-env-var', 'sourceEnvVar'],
]);

const BOOLEAN_FLAGS = new Map([
  ['--update-lock', 'updateLock'],
  ['--skip-lock', 'skipLock'],
  ['--no-worker', 'noWorker'],
  ['--quiet', 'quiet'],
]);

function compareLex(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosixPath(value) {
  return value.split(sep).join('/');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Compute lowercase 64-hex SHA-256 digest of string or byte data.
 */
export function sha256Hex(data) {
  if (typeof data !== 'string' && !(data instanceof Uint8Array)) {
    throw new TypeError('sha256Hex expects a string or Uint8Array');
  }
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Compute a deterministic SHA-256 digest over a list of staged file records.
 */
export function computeBundleDigest(files) {
  if (!Array.isArray(files)) {
    throw new TypeError('computeBundleDigest expects an array of file records');
  }
  const normalized = files
    .map((entry, idx) => {
      if (!isPlainObject(entry) || typeof entry.path !== 'string' || !entry.path.trim()) {
        throw new TypeError(`computeBundleDigest files[${idx}].path must be a non-empty string`);
      }
      if (typeof entry.bytes !== 'number' || !Number.isInteger(entry.bytes) || entry.bytes < 0) {
        throw new TypeError(`computeBundleDigest files[${idx}].bytes must be a non-negative integer`);
      }
      if (typeof entry.sha256 !== 'string' || !SHA64_RE.test(entry.sha256)) {
        throw new TypeError(`computeBundleDigest files[${idx}].sha256 must be a 64-character lowercase hex digest`);
      }
      return {
        path: entry.path.replace(/\\/g, '/'),
        bytes: entry.bytes,
        sha256: entry.sha256,
      };
    })
    .sort((a, b) => compareLex(a.path, b.path));
  return sha256Hex(JSON.stringify(normalized));
}

function assertNoNul(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new TypeError(`${label} must be a non-empty path string without NUL bytes`);
  }
}

function resolveBaseDir(dir) {
  const abs = resolve(dir);
  return existsSync(abs) ? realpathSync(abs) : abs;
}

function assertNoSymlinkSegments(baseDir, targetPath, label) {
  const rel = relative(baseDir, targetPath);
  if (!rel || rel === '.') {
    return;
  }
  const segments = rel.split(sep).filter(Boolean);
  let cursor = baseDir;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    if (!existsSync(cursor)) {
      try {
        const dangling = lstatSync(cursor);
        if (dangling.isSymbolicLink()) {
          throw new Error(`${label} traverses a symlink: ${cursor}`);
        }
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          break;
        }
        throw err;
      }
      break;
    }
    if (lstatSync(cursor).isSymbolicLink()) {
      throw new Error(`${label} traverses a symlink: ${cursor}`);
    }
  }
}

function resolveContainedPath(baseDir, candidate, label) {
  assertNoNul(candidate, label);
  const absBase = resolveBaseDir(baseDir);
  const target = isAbsolute(candidate) ? resolve(candidate) : resolve(absBase, candidate);
  const rel = relative(absBase, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${label} escapes base directory: ${candidate}`);
  }
  assertNoSymlinkSegments(absBase, target, label);
  return target;
}

function writeContainedFile(baseDir, targetPath, content, label) {
  const safeTarget = resolveContainedPath(baseDir, targetPath, label);
  mkdirSync(dirname(safeTarget), { recursive: true });
  assertNoSymlinkSegments(resolveBaseDir(baseDir), safeTarget, label);
  writeFileSync(safeTarget, content);
  return safeTarget;
}

function listFilesRecursive(dir) {
  const files = [];
  const entries = readdirSync(dir).sort(compareLex);
  for (const entry of entries) {
    const full = join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to traverse symlink inside bundle directory: ${full}`);
    }
    if (st.isDirectory()) {
      files.push(...listFilesRecursive(full));
    } else if (st.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function sanitizeDashesText(text) {
  return text.replace(/\u2014/g, '-').replace(/ \u2013 /g, ' - ');
}

/**
 * Read and validate a product.lock file against colorado-startups.product-lock/v1.
 */
export function readValidatedProductLock(lockPath, options = {}) {
  assertNoNul(lockPath, 'lockPath');
  const absPath = resolve(lockPath);
  if (!existsSync(absPath)) {
    throw new Error(`Missing product.lock at ${absPath}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(absPath, 'utf8'));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse product.lock at ${absPath}: ${detail}`);
  }
  const result = validateProductLock(
    parsed,
    options.expectedRepo !== undefined ? { expectedRepo: options.expectedRepo } : {},
  );
  if (!result.ok || !result.lock) {
    throw new Error(`Invalid product.lock at ${absPath}: ${result.errors.join('; ')}`);
  }
  return result.lock;
}

function assertLocalAssetExists(absDistDir, htmlFile, rawRef, kind, failures) {
  const ref = rawRef.trim();
  if (!ref) {
    failures.push(`${htmlFile}: empty ${kind} reference`);
    return;
  }
  if (/^(https?:|data:|javascript:|\/\/)/i.test(ref)) {
    failures.push(`${htmlFile}: external or disallowed ${kind} reference "${ref}"`);
    return;
  }
  const cleanRef = ref.split('#')[0].split('?')[0];
  const targetCandidate = cleanRef.startsWith('/')
    ? resolve(absDistDir, cleanRef.slice(1))
    : resolve(dirname(htmlFile), cleanRef);
  let resolvedTarget;
  try {
    resolvedTarget = resolveContainedPath(absDistDir, targetCandidate, `${kind} target`);
  } catch {
    failures.push(`${htmlFile}: ${kind} target "${ref}" escapes bundle directory`);
    return;
  }
  if (!existsSync(resolvedTarget) || !statSync(resolvedTarget).isFile()) {
    failures.push(`${htmlFile}: missing ${kind} target "${ref}"`);
  }
}

/**
 * Verify a staged frontend/bundle directory against required files, dash rules, strict CSP, and custom patterns.
 */
export function verifyStagedBundle(distDir, options = {}) {
  assertNoNul(distDir, 'distDir');
  const absDistDir = resolveBaseDir(distDir);
  const failures = [];
  if (!existsSync(absDistDir) || !statSync(absDistDir).isDirectory()) {
    failures.push(`Missing staged bundle directory: ${absDistDir}`);
    if (options.throwOnError !== false) {
      throw new Error(`Bundle verification failed:\n- ${failures.join('\n- ')}`);
    }
    return { ok: false, failures, checkedFiles: 0 };
  }

  const requiredFiles = Array.isArray(options.requiredFiles) ? options.requiredFiles : [];
  for (const name of requiredFiles) {
    try {
      const full = resolveContainedPath(absDistDir, name, `requiredFiles[${name}]`);
      if (!existsSync(full) || !statSync(full).isFile() || statSync(full).size === 0) {
        failures.push(`Missing or empty bundle file: ${name}`);
      }
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }

  const checkProseDashes = Boolean(options.checkProseDashes);
  const checkStrictCsp = Boolean(options.checkStrictCsp);
  const forbidStructuredClone = Boolean(options.forbidStructuredClone);
  const forbiddenPatterns = Array.isArray(options.forbiddenPatterns) ? options.forbiddenPatterns : [];

  let allFiles = [];
  try {
    allFiles = listFilesRecursive(absDistDir);
  } catch (err) {
    failures.push(err instanceof Error ? err.message : String(err));
  }

  let checkedFiles = 0;
  for (const filePath of allFiles) {
    const ext = extname(filePath).toLowerCase();
    if (!PROSE_EXTENSIONS.has(ext)) {
      continue;
    }
    checkedFiles += 1;
    const text = readFileSync(filePath, 'utf8');
    const relName = toPosixPath(relative(absDistDir, filePath));

    if (checkProseDashes) {
      if (/\u2014/.test(text)) {
        failures.push(`${relName}: contains em dash`);
      }
      if (/ \u2013 /.test(text)) {
        failures.push(`${relName}: contains spaced en dash`);
      }
    }

    for (const rule of forbiddenPatterns) {
      if (!rule || !(rule.pattern instanceof RegExp)) {
        throw new TypeError('verifyStagedBundle forbiddenPatterns entries require { name, pattern: RegExp }');
      }
      const prevLastIndex = rule.pattern.lastIndex;
      let matched = false;
      try {
        if (rule.pattern.sticky) {
          for (let pos = 0; pos <= text.length; pos += 1) {
            rule.pattern.lastIndex = pos;
            if (rule.pattern.test(text)) {
              matched = true;
              break;
            }
          }
        } else {
          rule.pattern.lastIndex = 0;
          matched = rule.pattern.test(text);
        }
      } finally {
        rule.pattern.lastIndex = prevLastIndex;
      }
      if (matched) {
        failures.push(`${relName}: matched forbidden pattern ${rule.name || rule.pattern.source}`);
      }
    }

    if (forbidStructuredClone && SCRIPT_EXTENSIONS.has(ext) && /\bstructuredClone\s*\(/.test(text)) {
      failures.push(`${relName}: structuredClone breaks older WebKit compatibility`);
    }

    if (checkStrictCsp) {
      if (ext === '.css') {
        if (/@import\s+/i.test(text) || /url\(\s*['"]?https?:/i.test(text)) {
          failures.push(`${relName}: external stylesheet import or URL violates strict CSP`);
        }
      }
      if (SCRIPT_EXTENSIONS.has(ext)) {
        if (/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\beval\s*\(/.test(text)) {
          failures.push(`${relName}: disallowed DOM/script sink found in script`);
        }
      }
      if (ext === '.html') {
        if (/\sstyle\s*=/i.test(text)) {
          failures.push(`${relName}: inline style attribute violates style-src 'self'`);
        }
        if (/\son[a-z]+\s*=/i.test(text)) {
          failures.push(`${relName}: inline event handler attribute violates script-src 'self'`);
        }
        const scriptTagRe = /<script(?=[\t\n\f\r />])([^>]*)>([\s\S]*?)<\/script(?=[\t\n\f\r />])[^>]*>/gi;
        let scriptMatch;
        while ((scriptMatch = scriptTagRe.exec(text)) !== null) {
          const attrs = scriptMatch[1] || '';
          const body = (scriptMatch[2] || '').trim();
          const srcMatch = /(?:^|\s)src\s*=\s*["']([^"']+)["']/i.exec(attrs);
          if (!srcMatch || body.length > 0) {
            failures.push(`${relName}: inline <script> tag violates script-src 'self'`);
          } else {
            assertLocalAssetExists(absDistDir, filePath, srcMatch[1], 'script src', failures);
          }
        }
        const linkTagRe = /<link(?=[\t\n\f\r />])([^>]*)>/gi;
        let linkMatch;
        while ((linkMatch = linkTagRe.exec(text)) !== null) {
          const attrs = linkMatch[1] || '';
          const hrefMatch = /(?:^|\s)href\s*=\s*["']([^"']+)["']/i.exec(attrs);
          if (hrefMatch) {
            assertLocalAssetExists(absDistDir, filePath, hrefMatch[1], 'link href', failures);
          }
        }
        const imgTagRe = /<img(?=[\t\n\f\r />])([^>]*)>/gi;
        let imgMatch;
        while ((imgMatch = imgTagRe.exec(text)) !== null) {
          const attrs = imgMatch[1] || '';
          const srcMatch = /(?:^|\s)src\s*=\s*["']([^"']+)["']/i.exec(attrs);
          if (srcMatch) {
            assertLocalAssetExists(absDistDir, filePath, srcMatch[1], 'img src', failures);
          }
        }
      }
    }
  }

  const ok = failures.length === 0;
  if (!ok && options.throwOnError !== false) {
    throw new Error(`Bundle verification failed:\n- ${failures.join('\n- ')}`);
  }
  return { ok, failures, checkedFiles };
}

function recordStagedFile(map, rootDir, targetPath, bytes) {
  const relPath = toPosixPath(relative(rootDir, targetPath));
  const buf = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes);
  map.set(relPath, {
    path: relPath,
    bytes: buf.byteLength,
    sha256: sha256Hex(buf),
  });
}

function computeMigrationsMap(migrationsDir, baseDir, { requireDir = false } = {}) {
  const safeDir = resolveContainedPath(baseDir, migrationsDir, 'migrationsDir');
  if (!existsSync(safeDir) || !statSync(safeDir).isDirectory()) {
    if (requireDir) {
      throw new Error(`Missing migrations directory: ${safeDir}`);
    }
    return {};
  }
  const names = readdirSync(safeDir).sort(compareLex);
  const out = {};
  for (const name of names) {
    const full = resolveContainedPath(safeDir, name, `migration ${name}`);
    const st = lstatSync(full);
    if (st.isFile()) {
      out[name] = sha256Hex(readFileSync(full));
    }
  }
  return out;
}

function stageSelfContainedRegistry(rootDir, destAppDir, stagedMap, { sanitizeDashes = false } = {}) {
  const aacRegEntry = requireFromHere.resolve('@colorado-startups/ai-application-connectors/registry');
  const aacRegDir = dirname(aacRegEntry);
  const clientCatalogJson = readFileSync(join(aacRegDir, 'ai-clients.json'), 'utf8').replace(/\r\n/g, '\n').trim();
  const providerCatalogJson = readFileSync(join(aacRegDir, 'oauth-providers.json'), 'utf8').replace(/\r\n/g, '\n').trim();
  let aacCode = readFileSync(aacRegEntry, 'utf8').replace(/\r\n/g, '\n');
  aacCode = aacCode.replace(
    /import\s+aiClientsData\s+from\s+['"]\.\/ai-clients\.json['"][^;\n]*;?/,
    () => `const aiClientsData = ${clientCatalogJson};`,
  );
  aacCode = aacCode.replace(
    /import\s+oauthProvidersData\s+from\s+['"]\.\/oauth-providers\.json['"][^;\n]*;?/,
    () => `const oauthProvidersData = ${providerCatalogJson};`,
  );
  if (sanitizeDashes) {
    aacCode = sanitizeDashesText(aacCode);
  }
  const aacOut = writeContainedFile(rootDir, join(destAppDir, 'aac-registry.js'), aacCode, 'kitAppStage[aac-registry.js]');
  recordStagedFile(stagedMap, rootDir, aacOut, aacCode);

  const cfgWorkersAiEntry = requireFromHere.resolve('@colorado-startups/cloudflare-free-tier-guard/workers-ai');
  const cfgCatalogPath = join(dirname(cfgWorkersAiEntry), 'catalog.js');
  let catalogCode = readFileSync(cfgCatalogPath, 'utf8').replace(/\r\n/g, '\n');
  if (sanitizeDashes) {
    catalogCode = sanitizeDashesText(catalogCode);
  }
  const catalogOut = writeContainedFile(
    rootDir,
    join(destAppDir, 'workers-ai-catalog.js'),
    catalogCode,
    'kitAppStage[workers-ai-catalog.js]',
  );
  recordStagedFile(stagedMap, rootDir, catalogOut, catalogCode);

  const ossStackJson = readFileSync(join(DEFAULT_KIT_REGISTRY_DIR, 'oss-stack.json'), 'utf8').replace(/\r\n/g, '\n').trim();
  let regCode = readFileSync(join(DEFAULT_KIT_REGISTRY_DIR, 'index.mjs'), 'utf8').replace(/\r\n/g, '\n');
  regCode = regCode.replace(
    /import\s+ossStackData\s+from\s+['"]\.\/oss-stack\.json['"][^;\n]*;?/,
    () => `const ossStackData = ${ossStackJson};`,
  );
  regCode = regCode.replace(
    /(['"])@colorado-startups\/ai-application-connectors\/registry\1/g,
    (_m, quote) => `${quote}./aac-registry.js${quote}`,
  );
  regCode = regCode.replace(
    /(['"])\.\/workers-ai\.mjs\1/g,
    (_m, quote) => `${quote}./workers-ai-catalog.js${quote}`,
  );
  if (sanitizeDashes) {
    regCode = sanitizeDashesText(regCode);
  }
  const regOut = writeContainedFile(rootDir, join(destAppDir, 'registry.js'), regCode, 'kitAppStage[registry.js]');
  recordStagedFile(stagedMap, rootDir, regOut, regCode);
}

/**
 * Stage an app bundle deterministically, verify or update product.lock digests, and optionally write a manifest.
 */
export function prepareAppBundle(options = {}) {
  if (!isPlainObject(options)) {
    throw new TypeError('prepareAppBundle expects a config object');
  }
  const rootDir = resolveBaseDir(options.rootDir || process.cwd());
  const env = options.env || process.env;
  const skipLock = Boolean(options.skipLock);
  const updateLock = Boolean(options.updateLock);
  const stageWorker = options.stageWorker !== false;
  const sourceEnvVar = options.sourceEnvVar || DEFAULT_WORKER_ENV_VAR;
  const lockRelOrAbs = options.lockPath || DEFAULT_LOCK_FILE;
  const lockPath = resolveContainedPath(rootDir, lockRelOrAbs, 'lockPath');

  let lock = null;
  let lockUpdated = false;
  let worker = null;
  let migrations = null;
  const stagedMap = new Map();

  if (!skipLock) {
    lock = readValidatedProductLock(lockPath, { expectedRepo: options.expectedRepo });
  }

  if (stageWorker) {
    const explicitSource = options.workerSource || (env ? env[sourceEnvVar] : '') || '';
    const workerSourcePath = explicitSource
      ? resolve(rootDir, explicitSource)
      : resolveContainedPath(rootDir, DEFAULT_WORKER_SOURCE, 'workerSource');

    if (!existsSync(workerSourcePath) || !statSync(workerSourcePath).isFile()) {
      throw new Error(`Missing worker bundle source at ${workerSourcePath}`);
    }
    const workerBytes = readFileSync(workerSourcePath);
    if (options.maxWorkerBytes !== undefined) {
      if (!Number.isInteger(options.maxWorkerBytes) || options.maxWorkerBytes <= 0) {
        throw new RangeError('maxWorkerBytes must be a positive integer');
      }
      if (workerBytes.byteLength > options.maxWorkerBytes) {
        throw new Error(
          `Worker bundle (${workerBytes.byteLength} bytes) exceeds maxWorkerBytes (${options.maxWorkerBytes})`,
        );
      }
    }

    const workerSha256 = sha256Hex(workerBytes);
    const workerDestRel = options.workerDest || DEFAULT_WORKER_DEST;
    const workerDestPath = resolveContainedPath(rootDir, workerDestRel, 'workerDest');

    if (lock) {
      const migrationsRel = options.migrationsDir || DEFAULT_MIGRATIONS_DIR;
      if (updateLock) {
        const shouldHashMigrations = Boolean(options.migrationsDir) || lock.migrations !== undefined;
        let nextMigrations;
        if (shouldHashMigrations) {
          const found = computeMigrationsMap(migrationsRel, rootDir, {
            requireDir: Boolean(options.migrationsDir) || Object.keys(lock.migrations ?? {}).length > 0,
          });
          if (Object.keys(found).length > 0 || lock.migrations !== undefined) {
            nextMigrations = found;
            migrations = found;
          }
        }
        const formatted = formatProductLock({
          repo: lock.repo,
          ref: lock.ref,
          commit: lock.commit,
          updatedAt: options.updatedAt ?? lock.updated_at,
          workerSha256,
          ...(nextMigrations !== undefined ? { migrations: nextMigrations } : {}),
        });
        writeContainedFile(rootDir, lockPath, formatted, 'lockPath');
        lock = JSON.parse(formatted);
        lockUpdated = true;
      } else {
        if (typeof lock.worker_sha256 !== 'string' || !SHA64_RE.test(lock.worker_sha256)) {
          throw new Error(
            `product.lock at ${lockPath} is missing a valid 64-hex worker_sha256. Pass --update-lock explicitly to refresh it.`,
          );
        }
        if (workerSha256 !== lock.worker_sha256) {
          throw new Error(
            `Worker SHA-256 mismatch (got ${workerSha256}, expected ${lock.worker_sha256}). Pass --update-lock explicitly to refresh product.lock.`,
          );
        }
        if (lock.migrations && isPlainObject(lock.migrations)) {
          migrations = {};
          const migDir = resolveContainedPath(rootDir, migrationsRel, 'migrationsDir');
          for (const name of Object.keys(lock.migrations).sort(compareLex)) {
            const expectedHash = lock.migrations[name];
            const migPath = resolveContainedPath(migDir, name, `migration ${name}`);
            if (!existsSync(migPath) || !lstatSync(migPath).isFile()) {
              throw new Error(`Missing migration file: ${migPath}`);
            }
            const actualHash = sha256Hex(readFileSync(migPath));
            if (actualHash !== expectedHash) {
              throw new Error(`Migration SHA-256 mismatch for ${name} (got ${actualHash}, expected ${expectedHash})`);
            }
            migrations[name] = actualHash;
          }
        }
      }
    }

    writeContainedFile(rootDir, workerDestPath, workerBytes, 'workerDest');
    recordStagedFile(stagedMap, rootDir, workerDestPath, workerBytes);
    worker = {
      source: workerSourcePath,
      dest: workerDestPath,
      bytes: workerBytes.byteLength,
      sha256: workerSha256,
    };
  }

  if (Array.isArray(options.staticAssets)) {
    for (let i = 0; i < options.staticAssets.length; i += 1) {
      const asset = options.staticAssets[i];
      if (!isPlainObject(asset) || typeof asset.from !== 'string' || typeof asset.to !== 'string') {
        throw new TypeError(`staticAssets[${i}] must be { from, to }`);
      }
      const fromPath = resolveContainedPath(rootDir, asset.from, `staticAssets[${i}].from`);
      if (!existsSync(fromPath) || !lstatSync(fromPath).isFile()) {
        throw new Error(`Missing static asset source: ${fromPath}`);
      }
      const content = readFileSync(fromPath);
      const written = writeContainedFile(rootDir, asset.to, content, `staticAssets[${i}].to`);
      recordStagedFile(stagedMap, rootDir, written, content);
    }
  }

  if (options.kitAppStage !== undefined) {
    if (!isPlainObject(options.kitAppStage) || typeof options.kitAppStage.outDir !== 'string') {
      throw new TypeError('kitAppStage must be an object with outDir');
    }
    const {
      outDir,
      modules,
      sourceDir,
      rewriteRelative = true,
      registryImportPath,
      sanitizeDashes = false,
      emitIndex,
    } = options.kitAppStage;
    const srcAppDir = sourceDir ? resolve(rootDir, sourceDir) : DEFAULT_KIT_APP_DIR;
    if (!existsSync(srcAppDir) || !statSync(srcAppDir).isDirectory()) {
      throw new Error(`Missing kit app source directory: ${srcAppDir}`);
    }
    const requested = Array.isArray(modules) && modules.length > 0
      ? modules.map((m) => (m.endsWith('.mjs') ? m : `${m}.mjs`))
      : readdirSync(srcAppDir).filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs'));
    const uniqueModules = Array.from(new Set(requested)).sort(compareLex);
    if (emitIndex === true && uniqueModules.includes('index.mjs')) {
      throw new TypeError('kitAppStage cannot set emitIndex: true when index.mjs is included in staged modules');
    }

    const destAppDir = resolveContainedPath(rootDir, outDir, 'kitAppStage.outDir');
    mkdirSync(destAppDir, { recursive: true });

    const registryTarget = typeof registryImportPath === 'string' && registryImportPath.trim()
      ? registryImportPath.trim()
      : './registry.js';
    let needsRegistryStage = false;
    const stagedBases = [];
    for (const fileName of uniqueModules) {
      const safeName = fileName.replace(/\\/g, '/');
      if (safeName.includes('/') || safeName.includes('..') || !safeName.endsWith('.mjs')) {
        throw new TypeError(`Invalid kitAppStage module name: ${fileName}`);
      }
      const srcPath = join(srcAppDir, safeName);
      if (!existsSync(srcPath) || !lstatSync(srcPath).isFile()) {
        throw new Error(`Missing kit app module: ${srcPath}`);
      }
      let code = readFileSync(srcPath, 'utf8').replace(/\r\n/g, '\n');
      if (rewriteRelative) {
        code = code.replace(/(['"])\.\/([a-z0-9_-]+)\.mjs\1/gi, '$1./$2.js$1');
        if (/['"]\.\.\/\.\.\/registry\/index\.mjs['"]/.test(code)) {
          needsRegistryStage = true;
          code = code.replace(
            /(['"])\.\.\/\.\.\/registry\/index\.mjs\1/g,
            (_m, quote) => `${quote}${registryTarget}${quote}`,
          );
        }
      }
      if (sanitizeDashes) {
        code = sanitizeDashesText(code);
      }
      const outName = safeName.replace(/\.mjs$/, '.js');
      const written = writeContainedFile(rootDir, join(destAppDir, outName), code, `kitAppStage[${outName}]`);
      recordStagedFile(stagedMap, rootDir, written, code);
      stagedBases.push(outName.replace(/\.js$/, ''));
    }

    if (needsRegistryStage && !(typeof registryImportPath === 'string' && registryImportPath.trim())) {
      stageSelfContainedRegistry(rootDir, destAppDir, stagedMap, { sanitizeDashes });
    }

    const shouldEmitIndex = emitIndex === true || (
      emitIndex !== false
      && Array.isArray(modules)
      && modules.length > 0
      && !stagedBases.includes('index')
    );
    if (shouldEmitIndex) {
      const barrel = [
        '// SPDX-License-Identifier: Apache-2.0',
        ...stagedBases.map((base) => `export * from './${base}.js';`),
        '',
      ].join('\n');
      const indexPath = writeContainedFile(rootDir, join(destAppDir, 'index.js'), barrel, 'kitAppStage[index.js]');
      recordStagedFile(stagedMap, rootDir, indexPath, barrel);
    }
  }

  if (Array.isArray(options.tsEntries)) {
    for (let i = 0; i < options.tsEntries.length; i += 1) {
      const entry = options.tsEntries[i];
      if (!isPlainObject(entry) || typeof entry.from !== 'string' || typeof entry.to !== 'string') {
        throw new TypeError(`tsEntries[${i}] must be { from, to }`);
      }
      const fromPath = resolveContainedPath(rootDir, entry.from, `tsEntries[${i}].from`);
      if (!existsSync(fromPath) || !lstatSync(fromPath).isFile()) {
        throw new Error(`Missing TypeScript entry source: ${fromPath}`);
      }
      const raw = readFileSync(fromPath, 'utf8');
      let stripped = stripTypeScriptTypes(raw, { mode: 'strip' }).replace(/\r\n/g, '\n');
      if (typeof entry.kitAppImportPath === 'string' && entry.kitAppImportPath.trim()) {
        const importTarget = entry.kitAppImportPath.trim();
        stripped = stripped.replace(
          /(['"])@colorado-startups\/character-kit\/app\1/g,
          (_match, quote) => `${quote}${importTarget}${quote}`,
        );
      }
      if (entry.sanitizeDashes) {
        stripped = sanitizeDashesText(stripped);
      }
      const content = `${stripped.trimEnd()}\n`;
      const written = writeContainedFile(rootDir, entry.to, content, `tsEntries[${i}].to`);
      recordStagedFile(stagedMap, rootDir, written, content);
    }
  }

  if (options.verify !== undefined) {
    if (!isPlainObject(options.verify) || typeof options.verify.distDir !== 'string') {
      throw new TypeError('verify must be an object with distDir');
    }
    const verifyDir = resolveContainedPath(rootDir, options.verify.distDir, 'verify.distDir');
    verifyStagedBundle(verifyDir, { ...options.verify, throwOnError: true });
  }

  const stagedFiles = Array.from(stagedMap.values()).sort((a, b) => compareLex(a.path, b.path));
  const bundleSha256 = computeBundleDigest(stagedFiles);
  const manifest = {
    schema: BUNDLE_MANIFEST_SCHEMA,
    ...(lock ? { repo: lock.repo, ref: lock.ref, commit: lock.commit } : {}),
    ...(worker ? { workerSha256: worker.sha256 } : {}),
    files: stagedFiles,
    bundleSha256,
  };

  let manifestPath = null;
  if (typeof options.manifestOut === 'string' && options.manifestOut.trim()) {
    manifestPath = writeContainedFile(
      rootDir,
      options.manifestOut,
      `${JSON.stringify(manifest, null, 2)}\n`,
      'manifestOut',
    );
  }

  return {
    rootDir,
    lock,
    lockUpdated,
    worker,
    migrations,
    stagedFiles,
    manifest,
    manifestPath,
  };
}

/**
 * Parse CLI arguments for prepare-bundle.mjs.
 */
export function parsePrepareBundleCli(argv) {
  if (!Array.isArray(argv)) {
    throw new TypeError('argv must be an array');
  }
  const opts = { help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (BOOLEAN_FLAGS.has(arg)) {
      const key = BOOLEAN_FLAGS.get(arg);
      if (key === 'noWorker') {
        opts.stageWorker = false;
      } else {
        opts[key] = true;
      }
      continue;
    }
    if (FLAGS_WITH_VALUE.has(arg)) {
      const key = FLAGS_WITH_VALUE.get(arg);
      if (i + 1 >= argv.length) {
        throw new TypeError(`Missing value for flag ${arg}`);
      }
      const value = argv[i + 1];
      i += 1;
      if (key === 'maxWorkerBytes') {
        const parsed = Number(value);
        if (!Number.isInteger(parsed) || parsed <= 0) {
          throw new TypeError(`--max-worker-bytes must be a positive integer, got "${value}"`);
        }
        opts.maxWorkerBytes = parsed;
      } else {
        opts[key] = value;
      }
      continue;
    }
    throw new TypeError(`Unknown flag: ${arg}`);
  }
  return opts;
}

const HELP_TEXT = [
  'Usage: prepare-bundle.mjs [options]',
  '',
  'Options:',
  '  --root <dir>              App root directory (default: cwd)',
  '  --config <file.json>      Optional JSON config file (CLI flags override)',
  '  --lock <path>             product.lock path relative to root',
  '  --expected-repo <o/r>     Expected owner/repo in product.lock',
  '  --source <file>           Worker bundle source path',
  '  --dest <path>             Worker bundle destination path',
  '  --migrations-dir <dir>    Migrations directory relative to root',
  '  --max-worker-bytes <n>    Fail if worker bundle exceeds n bytes',
  '  --manifest-out <path>     Write deterministic bundle manifest JSON',
  '  --source-env-var <NAME>   Env var override for worker source',
  '  --update-lock             Refresh product.lock digests from staged source',
  '  --skip-lock               Skip product.lock verification',
  '  --no-worker               Skip staging the worker bundle',
  '  --quiet                   Suppress summary output',
  '  -h, --help                Show this help text',
  '',
].join('\n');

/**
 * Execute the prepare-bundle CLI with injectable IO for testing.
 */
export function runPrepareBundleCli(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const parsed = parsePrepareBundleCli(argv);
  if (parsed.help) {
    stdout.write(HELP_TEXT);
    return { help: true };
  }

  let fileConfig = {};
  if (parsed.configPath) {
    const absConfig = resolve(cwd, parsed.configPath);
    if (!existsSync(absConfig)) {
      throw new Error(`Missing config file: ${absConfig}`);
    }
    const rawConfig = JSON.parse(readFileSync(absConfig, 'utf8'));
    if (!isPlainObject(rawConfig)) {
      throw new TypeError(`Config file ${absConfig} must contain a JSON object`);
    }
    fileConfig = rawConfig;
  }

  const { help: _h, quiet, configPath: _c, ...cliOverrides } = parsed;
  const merged = {
    ...fileConfig,
    ...cliOverrides,
    rootDir: cliOverrides.rootDir ?? fileConfig.rootDir ?? cwd,
    env,
  };

  const result = prepareAppBundle(merged);
  if (!quiet) {
    const parts = [`files=${result.stagedFiles.length}`, `bundle_sha256=${result.manifest.bundleSha256}`];
    if (result.worker) {
      parts.unshift(`worker_sha256=${result.worker.sha256}`);
    }
    if (result.lockUpdated) {
      parts.push('lock=updated');
    }
    stdout.write(`prepare-bundle: staged ${parts.join(' ')}\n`);
  }
  return result;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  try {
    runPrepareBundleCli(process.argv.slice(2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`prepare-bundle: ${msg}\n`);
    process.exit(1);
  }
}
