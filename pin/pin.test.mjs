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

test('validateProductLock rejects legacy, unexpected keys, uppercase sha, and wrong repo', () => {
  const res = validateProductLock(
    {
      schema: 'colorado-startups.product-lock/v1',
      repo: 'Colorado-Startups/other',
      ref: '',
      commit: VALID_SHA.toUpperCase(),
      updated_at: '2026-12-12',
      extra: true,
    },
    { expectedRepo: 'Colorado-Startups/guildalf' },
  );
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('unexpected property')));
  assert.ok(res.errors.some((e) => e.includes('expected')));
  assert.ok(res.errors.some((e) => e.includes('40-character lowercase hex')));
  assert.ok(res.errors.some((e) => e.includes('UTC ISO-8601')));
});

test('normalizeLegacyLock translates guild legacy fields and schema file matches', () => {
  const schemaJson = JSON.parse(readFileSync(join(HERE, 'product.lock.schema.json'), 'utf8'));
  assert.equal(schemaJson.properties.schema.const, PRODUCT_LOCK_SCHEMA);
  assert.equal(schemaJson.additionalProperties, false);

  const normalized = normalizeLegacyLock({
    upstream: 'Colorado-Startups/guildalf',
    ref: 'main',
    commit: VALID_SHA,
    updatedAt: '2026-12-12T06:22:00Z',
  });
  assert.equal(validateProductLock(normalized).ok, true);
});

test('pin CLI check.mjs passes valid file and fails invalid file', () => {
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

    writeFileSync(validPath, '{"schema":"wrong"}\n');
    assert.throws(() => execFileSync(process.execPath, [join(HERE, 'check.mjs'), '--file', validPath], { stdio: 'pipe' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
