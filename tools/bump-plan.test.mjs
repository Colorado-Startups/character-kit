import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  applyBumpPlan,
  rewriteCargoToml,
  rewritePackageJson,
  rewriteWorkflowPins,
  validateSha,
  validateTag,
} from './bump-plan.mjs';

const SHA_OLD = '1111111111111111111111111111111111111111';
const SHA_NEW = 'b5495a9642f9514c1ad7bd5f4b0150e6876f3efa';

test('validateTag and validateSha reject malformed or injection inputs', () => {
  assert.equal(validateTag('v1.0.0'), 'v1.0.0');
  assert.equal(validateTag('v0.1.0-alpha.1'), 'v0.1.0-alpha.1');
  assert.throws(() => validateTag('1.0.0'));
  assert.throws(() => validateTag('v01.0.0'));
  assert.throws(() => validateTag('v1.0.0; rm -rf /'));

  assert.equal(validateSha(SHA_NEW), SHA_NEW);
  assert.throws(() => validateSha('abc123'));
  assert.throws(() => validateSha(SHA_NEW.toUpperCase()));
});

test('rewriteCargoToml updates character-kit crates across inline and section tables without touching unrelated deps', () => {
  const input = [
    '[package]',
    'name = "sample-app"',
    '',
    '[dependencies]',
    'character-kit-core = { git = "https://github.com/Colorado-Startups/character-kit.git", tag = "v0.1.0-alpha.1" } # keep comment',
    'other-git = { git = "https://github.com/example/other.git", tag = "v0.9.0" }',
    'kit_renamed = {',
    '  package = "tauri-plugin-character-kit",',
    '  git = "https://github.com/Colorado-Startups/character-kit",',
    '  tag = "v0.1.0-alpha.1",',
    '}',
    '',
    '[target.\'cfg(desktop)\'.dependencies.tauri-plugin-character-kit]',
    'git = "https://github.com/Colorado-Startups/character-kit.git"',
    'tag = "v0.1.0-alpha.1"',
    '',
  ].join('\n');

  const out = rewriteCargoToml(input, 'v1.0.0');
  assert.match(out, /character-kit-core = \{ git = "https:\/\/github\.com\/Colorado-Startups\/character-kit\.git", tag = "v1\.0\.0" \} # keep comment/);
  assert.match(out, /other-git = \{ git = "https:\/\/github\.com\/example\/other\.git", tag = "v0\.9\.0" \}/);
  assert.match(out, /package = "tauri-plugin-character-kit",\n  git = "https:\/\/github\.com\/Colorado-Startups\/character-kit",\n  tag = "v1\.0\.0",/);
  assert.match(out, /\[target\.'cfg\(desktop\)'\.dependencies\.tauri-plugin-character-kit\]\ngit = "https:\/\/github\.com\/Colorado-Startups\/character-kit\.git"\ntag = "v1\.0\.0"/);
});

test('rewriteWorkflowPins updates only character-kit workflow full-SHA pins', () => {
  const yml = [
    'jobs:',
    '  ci:',
    '    uses: SoulCraft-Org/bastion/.github/workflows/ci-standard.yml@0719662ec0229ad14c8d1aca4a5f2dfd4c954abf # v7.2.0',
    '  store:',
    `    uses: Colorado-Startups/character-kit/.github/workflows/store-build.yml@${SHA_OLD} # v0.1.0-alpha.1`,
    '  linux:',
    `    uses: Colorado-Startups/character-kit/.github/workflows/linux-build.yml@${SHA_OLD}`,
    '',
  ].join('\n');

  const out = rewriteWorkflowPins(yml, SHA_NEW, 'v1.0.0');
  assert.match(out, /bastion\/\.github\/workflows\/ci-standard\.yml@0719662ec0229ad14c8d1aca4a5f2dfd4c954abf # v7\.2\.0/);
  assert.match(out, new RegExp(`store-build\\.yml@${SHA_NEW} # v1\\.0\\.0`));
  assert.match(out, new RegExp(`linux-build\\.yml@${SHA_NEW} # v1\\.0\\.0`));
});

test('rewritePackageJson updates @colorado-startups/character-kit only when present', () => {
  const withoutKit = '{\n  "name": "plain-app",\n  "dependencies": {\n    "zod": "^4.0.0"\n  }\n}\n';
  assert.equal(rewritePackageJson(withoutKit, 'v1.2.0'), withoutKit);

  const withKit = JSON.stringify(
    {
      name: 'sample-app',
      dependencies: { '@colorado-startups/character-kit': '^0.1.0-alpha.1', zod: '^4.0.0' },
      devDependencies: { vitest: '^4.0.0' },
    },
    null,
    2
  );
  const updated = rewritePackageJson(`${withKit}\n`, 'v1.2.0');
  const parsed = JSON.parse(updated);
  assert.equal(parsed.dependencies['@colorado-startups/character-kit'], '^1.2.0');
  assert.equal(parsed.dependencies.zod, '^4.0.0');
  assert.equal(updated.endsWith('\n'), true);
});

test('applyBumpPlan respects write flag across nested repo files and skips ignored directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ck-bump-'));
  try {
    mkdirSync(join(dir, 'app', 'src-tauri'), { recursive: true });
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });

    const cargoPath = join(dir, 'app', 'src-tauri', 'Cargo.toml');
    const wfPath = join(dir, '.github', 'workflows', 'release.yml');
    const ignoredPath = join(dir, 'node_modules', 'pkg', 'package.json');
    const pkgPath = join(dir, 'package.json');

    writeFileSync(
      cargoPath,
      '[dependencies]\ncharacter-kit-core = { git = "https://github.com/Colorado-Startups/character-kit.git", tag = "v0.1.0-alpha.1" }\n'
    );
    writeFileSync(
      wfPath,
      `jobs:\n  s:\n    uses: Colorado-Startups/character-kit/.github/workflows/store-build.yml@${SHA_OLD} # v0.1.0-alpha.1\n`
    );
    writeFileSync(
      pkgPath,
      '{\n  "name": "consumer",\n  "dependencies": {\n    "@colorado-startups/character-kit": "^0.1.0"\n  }\n}\n'
    );
    writeFileSync(
      ignoredPath,
      '{\n  "dependencies": { "@colorado-startups/character-kit": "^0.1.0" }\n}\n'
    );

    const dry = applyBumpPlan(dir, { tag: 'v1.0.0', sha: SHA_NEW, write: false });
    assert.deepEqual(dry.changed, [
      '.github/workflows/release.yml',
      'app/src-tauri/Cargo.toml',
      'package.json',
    ]);
    assert.match(readFileSync(cargoPath, 'utf8'), /v0\.1\.0-alpha\.1/);

    const applied = applyBumpPlan(dir, { tag: 'v1.0.0', sha: SHA_NEW, write: true });
    assert.deepEqual(applied.changed, dry.changed);
    assert.match(readFileSync(cargoPath, 'utf8'), /tag = "v1\.0\.0"/);
    assert.match(readFileSync(wfPath, 'utf8'), new RegExp(`${SHA_NEW} # v1\\.0\\.0`));
    assert.match(readFileSync(pkgPath, 'utf8'), /"\^1\.0\.0"/);
    assert.match(readFileSync(ignoredPath, 'utf8'), /"\^0\.1\.0"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
