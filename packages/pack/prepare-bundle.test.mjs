// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatProductLock } from '../../pin/index.mjs';
import {
  BUNDLE_MANIFEST_SCHEMA,
  computeBundleDigest,
  DEFAULT_WORKER_DEST,
  DEFAULT_WORKER_ENV_VAR,
  parsePrepareBundleCli,
  prepareAppBundle,
  readValidatedProductLock,
  runPrepareBundleCli,
  sha256Hex,
  verifyStagedBundle,
} from './index.mjs';

const HELPER_PATH = fileURLToPath(new URL('./prepare-bundle.mjs', import.meta.url));
const SAMPLE_COMMIT = 'a'.repeat(40);
const SAMPLE_UPDATED_AT = '2026-12-27T00:00:00Z';

function makeTempDir(prefix = 'ck-prepare-bundle-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeFixture(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
}

function seedStandardFixture(root) {
  const workerBody = 'export default { fetch() { return new Response("ok"); } };\n';
  const mig1 = 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY);\n';
  const mig2 = 'CREATE INDEX IF NOT EXISTS idx_items_id ON items(id);\n';
  const lockText = formatProductLock({
    repo: 'example-org/sample-engine',
    ref: 'main',
    commit: SAMPLE_COMMIT,
    updatedAt: SAMPLE_UPDATED_AT,
    workerSha256: sha256Hex(workerBody),
    migrations: {
      '001_init.sql': sha256Hex(mig1),
      '002_index.sql': sha256Hex(mig2),
    },
  });
  writeFixture(root, {
    'product.lock': lockText,
    'app/vendor/worker.mjs': workerBody,
    'app/vendor/migrations/001_init.sql': mig1,
    'app/vendor/migrations/002_index.sql': mig2,
    'app/src/index.html': '<!doctype html><html><head><link rel="stylesheet" href="./styles.css"></head><body><script type="module" src="./app.js"></script></body></html>\n',
    'app/src/styles.css': 'body { color: #111; }\n',
    'app/src/app.js': 'export const ready = true;\n',
  });
  return { workerBody, mig1, mig2 };
}

test('prepareAppBundle produces byte-identical manifests and staged output across temp dirs and input ordering', () => {
  const dirA = makeTempDir('ck-pb-a-');
  const dirB = makeTempDir('ck-pb-b-');
  try {
    seedStandardFixture(dirA);
    seedStandardFixture(dirB);

    const assetsA = [
      { from: 'app/src/styles.css', to: 'app/dist/styles.css' },
      { from: 'app/src/index.html', to: 'app/dist/index.html' },
      { from: 'app/src/app.js', to: 'app/dist/app.js' },
    ];
    const assetsB = [...assetsA].reverse();

    const resA = prepareAppBundle({
      rootDir: dirA,
      expectedRepo: 'example-org/sample-engine',
      staticAssets: assetsA,
      verify: {
        distDir: 'app/dist',
        requiredFiles: ['index.html', 'styles.css', 'app.js'],
        checkProseDashes: true,
        checkStrictCsp: true,
        forbidStructuredClone: true,
      },
      manifestOut: 'app/dist/manifest.json',
    });
    const resB = prepareAppBundle({
      rootDir: dirB,
      expectedRepo: 'example-org/sample-engine',
      staticAssets: assetsB,
      verify: {
        distDir: 'app/dist',
        requiredFiles: ['index.html', 'styles.css', 'app.js'],
        checkProseDashes: true,
        checkStrictCsp: true,
        forbidStructuredClone: true,
      },
      manifestOut: 'app/dist/manifest.json',
    });

    assert.equal(resA.manifest.schema, BUNDLE_MANIFEST_SCHEMA);
    assert.equal(resA.manifest.bundleSha256, resB.manifest.bundleSha256);
    assert.equal(
      readFileSync(join(dirA, DEFAULT_WORKER_DEST), 'utf8'),
      readFileSync(join(dirB, DEFAULT_WORKER_DEST), 'utf8'),
    );
    assert.equal(
      readFileSync(join(dirA, 'app/dist/manifest.json'), 'utf8'),
      readFileSync(join(dirB, 'app/dist/manifest.json'), 'utf8'),
    );
    assert.deepEqual(
      resA.stagedFiles.map((f) => f.path),
      [
        'app/dist/app.js',
        'app/dist/index.html',
        'app/dist/styles.css',
        DEFAULT_WORKER_DEST,
      ],
    );
    assert.equal(
      computeBundleDigest(resA.stagedFiles),
      computeBundleDigest([...resA.stagedFiles].reverse()),
    );
  } finally {
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('prepareAppBundle fails closed on lock mismatches, missing migrations, and oversized workers', () => {
  const root = makeTempDir();
  try {
    seedStandardFixture(root);

    assert.throws(
      () => readValidatedProductLock(join(root, 'missing.lock')),
      /Missing product\.lock/,
    );
    assert.throws(
      () => prepareAppBundle({ rootDir: root, expectedRepo: 'other-org/wrong-engine' }),
      /does not match expected/,
    );

    // Missing worker_sha256 in product.lock.
    writeFileSync(
      join(root, 'product.lock'),
      formatProductLock({
        repo: 'example-org/sample-engine',
        ref: 'main',
        commit: SAMPLE_COMMIT,
        updatedAt: SAMPLE_UPDATED_AT,
      }),
    );
    assert.throws(
      () => prepareAppBundle({ rootDir: root }),
      /missing a valid 64-hex worker_sha256/,
    );

    // Restore valid lock, then mutate worker source.
    seedStandardFixture(root);
    writeFileSync(join(root, 'app/vendor/worker.mjs'), 'export default { fetch() { return new Response("tampered"); } };\n');
    assert.throws(
      () => prepareAppBundle({ rootDir: root }),
      /Worker SHA-256 mismatch/,
    );

    // Restore valid worker, then mutate migration.
    seedStandardFixture(root);
    writeFileSync(join(root, 'app/vendor/migrations/001_init.sql'), 'DROP TABLE items;\n');
    assert.throws(
      () => prepareAppBundle({ rootDir: root }),
      /Migration SHA-256 mismatch for 001_init\.sql/,
    );

    // Delete migration.
    rmSync(join(root, 'app/vendor/migrations/002_index.sql'));
    seedStandardFixture(root);
    rmSync(join(root, 'app/vendor/migrations/002_index.sql'));
    assert.throws(
      () => prepareAppBundle({ rootDir: root }),
      /Missing migration file/,
    );

    // Restore fixture and enforce maxWorkerBytes ceiling.
    seedStandardFixture(root);
    assert.throws(
      () => prepareAppBundle({ rootDir: root, maxWorkerBytes: 10 }),
      /exceeds maxWorkerBytes/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAppBundle updateLock refreshes digests deterministically preserving updated_at', () => {
  const root = makeTempDir();
  try {
    seedStandardFixture(root);
    const updatedWorker = 'export default { fetch() { return new Response("v2"); } };\n';
    const updatedMig = 'CREATE TABLE items_v2 (id INTEGER PRIMARY KEY);\n';
    writeFileSync(join(root, 'app/vendor/worker.mjs'), updatedWorker);
    writeFileSync(join(root, 'app/vendor/migrations/003_v2.sql'), updatedMig);

    const updated = prepareAppBundle({
      rootDir: root,
      updateLock: true,
    });
    assert.equal(updated.lockUpdated, true);
    assert.equal(updated.lock.updated_at, SAMPLE_UPDATED_AT);
    assert.equal(updated.lock.worker_sha256, sha256Hex(updatedWorker));
    assert.equal(updated.lock.migrations['003_v2.sql'], sha256Hex(updatedMig));

    // Subsequent strict run passes without updateLock.
    const verified = prepareAppBundle({ rootDir: root });
    assert.equal(verified.lockUpdated, false);
    assert.equal(verified.manifest.bundleSha256, updated.manifest.bundleSha256);

    // Missing migrationsDir fails closed without erasing existing lock.migrations pins.
    const lockBefore = readFileSync(join(root, 'product.lock'), 'utf8');
    rmSync(join(root, 'app/vendor/migrations'), { recursive: true, force: true });
    assert.throws(
      () => prepareAppBundle({ rootDir: root, updateLock: true }),
      /Missing migrations directory/,
    );
    assert.equal(readFileSync(join(root, 'product.lock'), 'utf8'), lockBefore);

    // An empty migration map allows --update-lock even when Git omits the empty default directory.
    writeFileSync(
      join(root, 'product.lock'),
      formatProductLock({
        repo: 'example-org/sample-engine',
        ref: 'main',
        commit: SAMPLE_COMMIT,
        updatedAt: SAMPLE_UPDATED_AT,
        workerSha256: sha256Hex(updatedWorker),
        migrations: {},
      }),
    );
    const emptyMigRefresh = prepareAppBundle({ rootDir: root, updateLock: true });
    assert.deepEqual(emptyMigRefresh.lock.migrations, {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAppBundle stages kitAppStage modules and strips TypeScript entries', async () => {
  const root = makeTempDir();
  try {
    writeFixture(root, {
      'app/src-ts/approve.ts': [
        "import { verifyApprovalEnvelope } from '@colorado-startups/character-kit/app';",
        'export function runCheck(input: string): boolean {',
        '  return typeof verifyApprovalEnvelope === "function" && input.length > 0;',
        '}',
        '',
      ].join('\n'),
    });

    const result = prepareAppBundle({
      rootDir: root,
      skipLock: true,
      stageWorker: false,
      kitAppStage: {
        outDir: 'app/dist/character-kit-app',
        modules: ['ipc', 'approve'],
        sanitizeDashes: true,
      },
      tsEntries: [
        {
          from: 'app/src-ts/approve.ts',
          to: 'app/dist/approve.js',
          kitAppImportPath: './character-kit-app/index.js',
          sanitizeDashes: true,
        },
      ],
    });

    const barrel = readFileSync(join(root, 'app/dist/character-kit-app/index.js'), 'utf8');
    assert.ok(barrel.includes("export * from './approve.js';"));
    assert.ok(barrel.includes("export * from './ipc.js';"));

    const approveJs = readFileSync(join(root, 'app/dist/approve.js'), 'utf8');
    assert.ok(approveJs.includes("from './character-kit-app/index.js'"));
    assert.equal(approveJs.includes(': string'), false);
    assert.equal(approveJs.includes(': boolean'), false);
    assert.equal(result.stagedFiles.length, 4);

    // emitIndex: true rejects conflict when index.mjs is explicitly selected.
    assert.throws(
      () => prepareAppBundle({
        rootDir: root,
        skipLock: true,
        stageWorker: false,
        kitAppStage: {
          outDir: 'app/dist/conflict-app',
          modules: ['index'],
          emitIndex: true,
        },
      }),
      /cannot set emitIndex: true when index\.mjs is included/,
    );

    // Default kitAppStage (no modules list) stages self-contained registry dependencies that load cleanly.
    prepareAppBundle({
      rootDir: root,
      skipLock: true,
      stageWorker: false,
      kitAppStage: {
        outDir: 'app/dist/full-kit-app',
      },
    });
    const fullEntry = await import(pathToFileURL(join(root, 'app/dist/full-kit-app/index.js')).href);
    const cards = fullEntry.buildClientCards({
      clientIds: ['hermes', 'claude'],
      distribution: 'store',
      appConfig: { slug: 'sample', name: 'Sample', mcpUrl: 'https://example.com/mcp' },
    });
    assert.ok(Array.isArray(cards) && cards.length > 0);
    const roster = fullEntry.createRosterState([{ slug: 'sample', name: 'Sample', role: 'Helper', status: 'idle' }]);
    assert.equal(roster.snapshot().characters.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('verifyStagedBundle enforces required files, dash rules, strict CSP, and WebKit guards', () => {
  const root = makeTempDir();
  try {
    writeFixture(root, {
      'dist/index.html': '<!doctype html><html><head><link rel="stylesheet" href="./app.css"></head><body><script-preview>ok</script-preview><img src="./logo.png" alt="ok"><script src="./app.js"></script></body></html>',
      'dist/nested/page.html': '<!doctype html><html><body><script src="/app.js"></script></body></html>',
      'dist/app.css': 'body { background: #fff; }',
      'dist/app.js': 'export const ok = 1;',
      'dist/logo.png': 'PNG',
    });

    const clean = verifyStagedBundle(join(root, 'dist'), {
      requiredFiles: ['index.html', 'nested/page.html', 'app.css', 'app.js', 'logo.png'],
      checkProseDashes: true,
      checkStrictCsp: true,
      forbidStructuredClone: true,
    });
    assert.equal(clean.ok, true);
    assert.equal(clean.checkedFiles, 4);

    writeFixture(root, {
      'bad/index.html': '<html><head><link href="https://cdn.example.com/x.css"></head><body style="color:red" onclick="x()"><script data-src="./fake.js">prefix alert(1)</script ></body></html>',
      'bad/app.css': '@import "other.css";',
      'bad/app.js': 'el.innerHTML = structuredClone(data); // bad \u2014 dash and \u2013 spaced',
    });

    const badPattern = /alert\(/gy;
    badPattern.lastIndex = 99;
    const bad = verifyStagedBundle(join(root, 'bad'), {
      requiredFiles: ['missing.js'],
      checkProseDashes: true,
      checkStrictCsp: true,
      forbidStructuredClone: true,
      forbiddenPatterns: [{ name: 'secret-marker', pattern: badPattern }],
      throwOnError: false,
    });
    assert.equal(badPattern.lastIndex, 99);
    assert.equal(bad.ok, false);
    const joined = bad.failures.join('\n');
    assert.match(joined, /Missing or empty bundle file: missing\.js/);
    assert.match(joined, /contains em dash/);
    assert.match(joined, /contains spaced en dash/);
    assert.match(joined, /matched forbidden pattern secret-marker/);
    assert.match(joined, /structuredClone/);
    assert.match(joined, /external stylesheet import/);
    assert.match(joined, /disallowed DOM\/script sink/);
    assert.match(joined, /inline style attribute/);
    assert.match(joined, /inline event handler attribute/);
    assert.match(joined, /inline <script> tag/);
    assert.match(joined, /external or disallowed link href/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAppBundle rejects path traversal and symlink output escapes', () => {
  const root = makeTempDir('ck-pb-root-');
  const outside = makeTempDir('ck-pb-out-');
  try {
    seedStandardFixture(root);

    assert.throws(
      () => prepareAppBundle({ rootDir: root, workerDest: '../escape.mjs' }),
      /escapes base directory/,
    );
    assert.throws(
      () => prepareAppBundle({ rootDir: root, manifestOut: '../manifest.json' }),
      /escapes base directory/,
    );

    const linkDir = join(root, 'app', 'link-out');
    mkdirSync(join(root, 'app'), { recursive: true });
    symlinkSync(outside, linkDir);
    assert.throws(
      () => prepareAppBundle({ rootDir: root, workerDest: 'app/link-out/worker.mjs' }),
      /traverses a symlink/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('CLI parses flags, merges JSON config with overrides, supports --help and env source override', () => {
  const parsed = parsePrepareBundleCli([
    '--root', '/tmp/a',
    '--config', 'bundle.json',
    '--expected-repo', 'org/repo',
    '--max-worker-bytes', '4096',
    '--update-lock',
    '--quiet',
  ]);
  assert.equal(parsed.rootDir, '/tmp/a');
  assert.equal(parsed.expectedRepo, 'org/repo');
  assert.equal(parsed.maxWorkerBytes, 4096);
  assert.equal(parsed.updateLock, true);
  assert.equal(parsed.quiet, true);

  assert.throws(() => parsePrepareBundleCli(['--unknown']), /Unknown flag/);
  assert.throws(() => parsePrepareBundleCli(['--source']), /Missing value/);
  assert.throws(() => parsePrepareBundleCli(['--max-worker-bytes', '0']), /positive integer/);

  const root = makeTempDir('ck-pb-cli-');
  const extDir = makeTempDir('ck-pb-ext-');
  try {
    seedStandardFixture(root);
    const extWorker = join(extDir, 'worker-built.mjs');
    const extBody = 'export default { fetch() { return new Response("ext"); } };\n';
    writeFileSync(extWorker, extBody);
    writeFileSync(
      join(root, 'bundle.config.json'),
      JSON.stringify({
        expectedRepo: 'example-org/sample-engine',
        workerDest: 'app/dist/worker.mjs',
        manifestOut: 'app/dist/bundle-manifest.json',
        staticAssets: [{ from: 'app/src/index.html', to: 'app/dist/index.html' }],
      }),
    );

    const out = [];
    const helpRes = runPrepareBundleCli(['--help'], { stdout: { write: (s) => out.push(s) } });
    assert.deepEqual(helpRes, { help: true });
    assert.match(out.join(''), /Usage: prepare-bundle\.mjs/);

    const logs = [];
    const cliRes = runPrepareBundleCli(
      ['--root', root, '--config', join(root, 'bundle.config.json'), '--update-lock'],
      {
        cwd: root,
        env: { [DEFAULT_WORKER_ENV_VAR]: extWorker },
        stdout: { write: (s) => logs.push(s) },
      },
    );
    assert.equal(cliRes.lockUpdated, true);
    assert.equal(cliRes.worker.sha256, sha256Hex(extBody));
    assert.match(logs.join(''), /lock=updated/);

    const procOut = execFileSync(process.execPath, [HELPER_PATH, '--root', root, '--source', extWorker], {
      encoding: 'utf8',
    });
    assert.match(procOut, /prepare-bundle: staged worker_sha256=/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(extDir, { recursive: true, force: true });
  }
});

test('prepare-bundle.mjs contains zero hardcoded repo names, client IDs, or em/en dashes', () => {
  const src = readFileSync(HELPER_PATH, 'utf8');
  assert.doesNotMatch(src, /\u2014| \u2013 /);
  assert.doesNotMatch(
    src,
    /(?<!@)Colorado-Startups\/[a-z0-9-]+/i,
    'prepare-bundle.mjs must not hardcode product repository slugs',
  );
  assert.doesNotMatch(src, /\b(ASSISTWEN_SRC|LINKEN_SRC|RESOURZEUS_SRC|colympus-src)\b/i);
});
