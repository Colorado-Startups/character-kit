#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { validateProductLock } from './index.mjs';

const { values } = parseArgs({
  options: {
    file: { type: 'string', default: 'product.lock' },
    repo: { type: 'string' },
  },
  strict: true,
});

const filePath = resolve(values.file);
if (values.repo !== undefined && values.repo.trim().length === 0) {
  console.error('pin check failed: --repo must not be empty');
  process.exit(1);
}

let raw;
try {
  raw = readFileSync(filePath, 'utf8');
} catch (err) {
  console.error(`pin check failed (${filePath}): unable to read file: ${err.message}`);
  process.exit(1);
}

let parsed;
try {
  parsed = JSON.parse(raw);
} catch (err) {
  console.error(`pin check failed (${filePath}): invalid JSON: ${err.message}`);
  process.exit(1);
}

const result = validateProductLock(parsed, { expectedRepo: values.repo });
if (!result.ok) {
  console.error(`pin check failed (${filePath}):`);
  for (const err of result.errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`pin check passed: ${result.lock.repo}@${result.lock.commit.slice(0, 7)} (${result.lock.ref})`);
