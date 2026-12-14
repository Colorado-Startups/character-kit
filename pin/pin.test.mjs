import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRODUCT_LOCK_SCHEMA, formatProductLock, normalizeLegacyLock, validateProductLock } from './index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const VALID_SHA = '3684ee356228c6c764ab57ccbf12bd5094e65187';
const VALID_SHA256 = '8cbc31113c2491d2330c16a8d050cc0a23b28007500b7c262b365d8f9e06c2f0';

test('validateProductLock accepts valid colorado-startups.product-lock/v1 payload', () => {
  const formatted = formatProductLock({
    repo: 'Colorado-Startups/guildalf',
    ref: 'main',
    commit: VALID_SHA,
    updatedAt: '2026-12-12T06:22:00Z',
  });
  const res = validateProductLock(JSON.parse(formatted), { expectedRepo: 'Colorado-Startups/guildalf' });
  assert.equal(res.ok, true);
  assert.equal(res.lock.schema, PRODUCT_LOCK_SCHEMA);
  assert.equal(res.lock.commit, VALID_SHA);
});

test('validateProductLock rejects legacy, unexpected keys, rollover dates, dot segments, and empty expectedRepo', () => {
  const res = validateProductLock(
    {
      schema: 'colorado-startups.product-lock/v1',
      repo: 'Colorado-Startups/other',
      ref: '',
      commit: VALID_SHA.toUpperCase(),
      updated_at: '2026-02-30T00:00:00Z',
      extra: true,
    },
    { expectedRepo: '' },
  );
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('unexpected property')));
  assert.ok(res.errors.some((e) => e.includes('expected')));
  assert.ok(res.errors.some((e) => e.includes('ref must be a non-empty string')));
  assert.ok(res.errors.some((e) => e.includes('40-character lowercase hex')));
  assert.ok(res.errors.some((e) => e.includes('UTC ISO-8601')));

  for (const badRepo of ['../evil', './.', 'Colorado-Startups/..']) {
    const dotRes = validateProductLock({
      schema: PRODUCT_LOCK_SCHEMA,
      repo: badRepo,
      ref: 'main',
      commit: VALID_SHA,
      updated_at: '2026-12-12T00:00:00Z',
    });
    assert.equal(dotRes.ok, false, `expected ${badRepo} to fail`);
  }

  for (const badDate of ['2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-12-12T24:00:00Z', '2026-12-12']) {
    const dateRes = validateProductLock({
      schema: PRODUCT_LOCK_SCHEMA,
      repo: 'Colorado-Startups/guildalf',
      ref: 'main',
      commit: VALID_SHA,
      updated_at: badDate,
    });
    assert.equal(dateRes.ok, false, `expected rollover/invalid date ${badDate} to fail`);
  }

  assert.equal(validateProductLock(null, null).ok, false);
  assert.throws(() => formatProductLock({ repo: '../bad', commit: VALID_SHA }));
});

test('normalizeLegacyLock translates legacy shapes and schema file matches', () => {
  const schemaJson = JSON.parse(readFileSync(join(HERE, 'product.lock.schema.json'), 'utf8'));
  assert.equal(schemaJson.properties.schema.const, PRODUCT_LOCK_SCHEMA);
  assert.equal(schemaJson.additionalProperties, false);

  const fromGuild = normalizeLegacyLock({
    upstream: 'Colorado-Startups/guildalf',
    ref: 'main',
    commit: VALID_SHA,
    updatedAt: '2026-12-12T06:22:00Z',
  });
  assert.equal(validateProductLock(fromGuild).ok, true);

  const fromResources = normalizeLegacyLock({
    engine: 'Colorado-Startups/resourzeus',
    sha: VALID_SHA,
    updated: '2026-12-12',
  });
  assert.equal(validateProductLock(fromResources).ok, true);
  assert.deepEqual(normalizeLegacyLock(null), {});
});

test('pin CLI check.mjs enforces valid file, --repo flag, and clear error on missing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-pin-'));
  try {
    const validPath = join(dir, 'product.lock');
    writeFileSync(
      validPath,
      formatProductLock({
        repo: 'Colorado-Startups/perkules',
        commit: VALID_SHA,
        updatedAt: '2026-12-12T06:48:00Z',
      }),
    );
    const out = execFileSync(process.execPath, [join(HERE, 'check.mjs'), '--file', validPath, '--repo', 'Colorado-Startups/perkules'], {
      encoding: 'utf8',
    });
    assert.match(out, /pin check passed: Colorado-Startups\/perkules@3684ee3/);

    for (const args of [
      ['--file', validPath, '--repo', ''],
      ['--file', validPath, '--repo', 'Colorado-Startups/other'],
      ['--file', join(dir, 'missing.lock')],
    ]) {
      assert.throws(() => execFileSync(process.execPath, [join(HERE, 'check.mjs'), ...args], { stdio: 'pipe' }));
    }

    writeFileSync(validPath, '{"schema":"wrong"}\n');
    assert.throws(() => execFileSync(process.execPath, [join(HERE, 'check.mjs'), '--file', validPath], { stdio: 'pipe' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateProductLock accepts optional worker_sha256 and migrations integrity fields and rejects malformed ones', () => {
  const formatted = formatProductLock({
    repo: 'Colorado-Startups/perkules',
    commit: VALID_SHA,
    workerSha256: VALID_SHA256,
    migrations: {
      '0001_init.sql': VALID_SHA256,
    },
    updatedAt: '2026-12-12T06:44:57.846Z',
  });
  const okRes = validateProductLock(JSON.parse(formatted), { expectedRepo: 'Colorado-Startups/perkules' });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.lock.worker_sha256, VALID_SHA256);
  assert.deepEqual(okRes.lock.migrations, { '0001_init.sql': VALID_SHA256 });

  const badRes = validateProductLock({
    schema: PRODUCT_LOCK_SCHEMA,
    repo: 'Colorado-Startups/perkules',
    ref: 'main',
    commit: VALID_SHA,
    worker_sha256: 'not-sha256',
    migrations: { '../evil.sql': VALID_SHA256, '0002.sql': VALID_SHA256.toUpperCase() },
    updated_at: '2026-12-12T06:44:57Z',
  });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.some((e) => e.includes('worker_sha256')));
  assert.ok(badRes.errors.some((e) => e.includes('migration key')));
  assert.ok(badRes.errors.some((e) => e.includes('0002.sql')));

  const badMigrationsType = validateProductLock({
    schema: PRODUCT_LOCK_SCHEMA,
    repo: 'Colorado-Startups/perkules',
    ref: 'main',
    commit: VALID_SHA,
    migrations: ['0001_init.sql'],
    updated_at: '2026-12-12T06:44:57Z',
  });
  assert.equal(badMigrationsType.ok, false);
  assert.ok(badMigrationsType.errors.some((e) => e.includes('migrations must be an object')));
});
