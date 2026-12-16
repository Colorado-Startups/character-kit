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
  sanitizeSubprocessEnv,
  validateSha,
  validateTag,
} from './bump-plan.mjs';

const SHA_OLD = '1111111111111111111111111111111111111111';
const SHA_NEW = 'b5495a9642f9514c1ad7bd5f4b0150e6876f3efa';

test('validateTag and validateSha reject malformed, traversal, or injection inputs', () => {
  assert.equal(validateTag('v1.0.0'), 'v1.0.0');
  assert.equal(validateTag('v0.1.0-alpha.1'), 'v0.1.0-alpha.1');
  assert.throws(() => validateTag('1.0.0'));
  assert.throws(() => validateTag('v01.0.0'));
  assert.throws(() => validateTag('v1.0.0-a..HEAD'));
  assert.throws(() => validateTag('v1.0.0-alpha.'));
  assert.throws(() => validateTag('v1.0.0; rm -rf /'));

  assert.equal(validateSha(SHA_NEW), SHA_NEW);
  assert.throws(() => validateSha('abc123'));
  assert.throws(() => validateSha(SHA_NEW.toUpperCase()));
});

test('rewriteCargoToml handles bare/quoted keys, case-insensitive URLs, inline and section tables', () => {
  const input = [
    '[package]',
    'name = "sample-app"',
    '',
    '[dependencies]',
    'character-kit-core = { git = "https://github.com/Colorado-Startups/character-kit.git", tag = "v0.1.0-alpha.1" } # keep comment',
    '"character-kit-core" = { git = "https://github.com/colorado-startups/character-kit", tag = "v0.1.0-alpha.1" }',
    'other-git = { git = "https://github.com/example/other.git", tag = "v0.9.0" }',
    'kit_renamed = {',
    '  package = "tauri-plugin-character-kit",',
    '  git = "https://github.com/Colorado-Startups/character-kit",',
    '  tag = "v0.1.0-alpha.1",',
    '}',
    '',
    '[target.\'cfg(desktop)\'.dependencies."tauri-plugin-character-kit"]',
    'git = "https://github.com/colorado-startups/character-kit.git"',
    'tag = "v0.1.0-alpha.1"',
    '',
    '[target."cfg(target_os = \\"linux\\")".dependencies]',
    'character-kit-core = { git = "https://github.com/Colorado-Startups/character-kit.git", tag = "v0.1.0-alpha.1" }',
    '',
  ].join('\n');

  const out = rewriteCargoToml(input, 'v1.0.0');
  assert.match(
    out,
    /character-kit-core = \{ git = "https:\/\/github\.com\/Colorado-Startups\/character-kit\.git", tag = "v1\.0\.0" \} # keep comment/
  );
  assert.match(
    out,
    /"character-kit-core" = \{ git = "https:\/\/github\.com\/colorado-startups\/character-kit", tag = "v1\.0\.0" \}/
  );
  assert.match(out, /other-git = \{ git = "https:\/\/github\.com\/example\/other\.git", tag = "v0\.9\.0" \}/);
  assert.match(
    out,
    /package = "tauri-plugin-character-kit",\n  git = "https:\/\/github\.com\/Colorado-Startups\/character-kit",\n  tag = "v1\.0\.0",/
  );
  assert.match(
    out,
    /\[target\.'cfg\(desktop\)'\.dependencies\."tauri-plugin-character-kit"\]\ngit = "https:\/\/github\.com\/colorado-startups\/character-kit\.git"\ntag = "v1\.0\.0"/
  );
  assert.match(
    out,
    /\[target\."cfg\(target_os = \\"linux\\"\)"\.dependencies\]\ncharacter-kit-core = \{ git = "https:\/\/github\.com\/Colorado-Startups\/character-kit\.git", tag = "v1\.0\.0" \}/
  );
});

test('rewriteWorkflowPins updates single/double quoted, unquoted, and case-insensitive owner/repo SHA and @vX.Y.Z refs safely', () => {
  const yml = [
    'jobs:',
    '  ci:',
    '    uses: SoulCraft-Org/bastion/.github/workflows/ci-standard.yml@0719662ec0229ad14c8d1aca4a5f2dfd4c954abf # v7.2.0',
    '  other_tag:',
    '    uses: other-org/other-repo/.github/workflows/ci.yml@v1.2.3',
    '  store:',
    `    uses: Colorado-Startups/character-kit/.github/workflows/store-build.yml@${SHA_OLD} # v0.1.0-alpha.1`,
    '  linux:',
    `    uses: 'colorado-startups/character-kit/.github/workflows/linux-build.yml@${SHA_OLD}'`,
    '  quoted:',
    `    uses: "Colorado-Startups/character-kit/.github/workflows/store-build.yml@${SHA_OLD}" # old tag`,
    '  tag_unquoted:',
    '    uses: Colorado-Startups/character-kit/.github/workflows/mac-build.yml@v0.1.0',
    '  tag_pre:',
    '    uses: colorado-startups/character-kit/.github/workflows/pre-build.yml@v0.2.0-alpha.1 # existing',
    '  tag_quoted:',
    '    uses: "Colorado-Startups/character-kit/.github/workflows/win-build.yml@v1.2.3-rc.1"',
    '  quoted_key:',
    '    "uses" : Colorado-Startups/character-kit/.github/workflows/quoted-key.yml@v1.2.3',
    '  multiline_val:',
    '    uses:',
    '      Colorado-Startups/character-kit/.github/workflows/multiline.yml@v1.2.3',
    '  inline_job: { uses: "Colorado-Startups/character-kit/.github/workflows/inline.yml@v1.2.3", secrets: inherit }',
    '  branch_unquoted:',
    '    uses: Colorado-Startups/character-kit/.github/workflows/branch.yml@v1.2.3/hotfix',
    '  branch_quoted:',
    '    uses: "Colorado-Startups/character-kit/.github/workflows/branch-q.yml@v1.2.3+build.4"',
    '  invalid_tag:',
    '    uses: Colorado-Startups/character-kit/.github/workflows/bad-tag.yml@v1.2.3-rc..1',
    '  leading_zero_tag:',
    '    uses: Colorado-Startups/character-kit/.github/workflows/bad-zero.yml@v01.0.0',
    '  shell_step:',
    '    steps:',
    '      - run: echo "Colorado-Startups/character-kit/.github/workflows/store-build.yml@v1.2.3" > workflow-ref.txt',
    '      - run: |',
    '          example = {"uses": "Colorado-Startups/character-kit/.github/workflows/linux-build.yml@v1.2.3"}',
    '          uses: Colorado-Startups/character-kit/.github/workflows/linux-build.yml@v1.2.3',
    '          uses:',
    '            Colorado-Startups/character-kit/.github/workflows/linux-build.yml@v1.2.3',
    '      - uses: Colorado-Startups/character-kit/.github/workflows/step-pin.yml@v1.2.3',
    '',
  ].join('\n');

  const out = rewriteWorkflowPins(yml, SHA_NEW, 'v1.0.0');
  assert.match(out, /bastion\/\.github\/workflows\/ci-standard\.yml@0719662ec0229ad14c8d1aca4a5f2dfd4c954abf # v7\.2\.0/);
  assert.match(out, /other-org\/other-repo\/\.github\/workflows\/ci\.yml@v1\.2\.3/);
  assert.match(out, new RegExp(`uses: Colorado-Startups/character-kit/\\.github/workflows/store-build\\.yml@${SHA_NEW} # v1\\.0\\.0`));
  assert.match(out, new RegExp(`uses: 'colorado-startups/character-kit/\\.github/workflows/linux-build\\.yml@${SHA_NEW}' # v1\\.0\\.0`));
  assert.match(out, new RegExp(`uses: "Colorado-Startups/character-kit/\\.github/workflows/store-build\\.yml@${SHA_NEW}" # v1\\.0\\.0`));
  assert.match(out, new RegExp(`uses: Colorado-Startups/character-kit/\\.github/workflows/mac-build\\.yml@${SHA_NEW} # v1\\.0\\.0`));
  assert.match(out, new RegExp(`uses: colorado-startups/character-kit/\\.github/workflows/pre-build\\.yml@${SHA_NEW} # v1\\.0\\.0`));
  assert.match(out, new RegExp(`uses: "Colorado-Startups/character-kit/\\.github/workflows/win-build\\.yml@${SHA_NEW}" # v1\\.0\\.0`));
  assert.match(out, new RegExp(`"uses" : Colorado-Startups/character-kit/\\.github/workflows/quoted-key\\.yml@${SHA_NEW} # v1\\.0\\.0`));
  assert.match(out, new RegExp(`uses:\\n      Colorado-Startups/character-kit/\\.github/workflows/multiline\\.yml@${SHA_NEW} # v1\\.0\\.0`));
  assert.match(
    out,
    new RegExp(`inline_job: \\{ uses: "Colorado-Startups/character-kit/\\.github/workflows/inline\\.yml@${SHA_NEW}", secrets: inherit \\}`)
  );
  assert.match(out, /uses: Colorado-Startups\/character-kit\/\.github\/workflows\/branch\.yml@v1\.2\.3\/hotfix/);
  assert.match(out, /uses: "Colorado-Startups\/character-kit\/\.github\/workflows\/branch-q\.yml@v1\.2\.3\+build\.4"/);
  assert.match(out, /uses: Colorado-Startups\/character-kit\/\.github\/workflows\/bad-tag\.yml@v1\.2\.3-rc\.\.1/);
  assert.match(out, /uses: Colorado-Startups\/character-kit\/\.github\/workflows\/bad-zero\.yml@v01\.0\.0/);
  assert.match(out, /- run: echo "Colorado-Startups\/character-kit\/\.github\/workflows\/store-build\.yml@v1\.2\.3" > workflow-ref\.txt/);
  assert.match(out, /example = \{"uses": "Colorado-Startups\/character-kit\/\.github\/workflows\/linux-build\.yml@v1\.2\.3"\}/);
  assert.match(out, /\n {10}uses: Colorado-Startups\/character-kit\/\.github\/workflows\/linux-build\.yml@v1\.2\.3\n/);
  assert.match(out, /\n {10}uses:\n {12}Colorado-Startups\/character-kit\/\.github\/workflows\/linux-build\.yml@v1\.2\.3\n/);
  assert.match(out, new RegExp(`- uses: Colorado-Startups/character-kit/\\.github/workflows/step-pin\\.yml@${SHA_NEW} # v1\\.0\\.0`));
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

test('applyBumpPlan respects write and refreshLocks flags with credential-stripped subprocess env', () => {
  const cleanEnv = sanitizeSubprocessEnv({
    PATH: '/usr/bin',
    KIT_BUMP_TOKEN: 'secret-token',
    GH_TOKEN: 'secret-gh',
    GITHUB_TOKEN: 'secret-actions',
  });
  assert.equal(cleanEnv.PATH, '/usr/bin');
  assert.equal(cleanEnv.KIT_BUMP_TOKEN, undefined);
  assert.equal(cleanEnv.GH_TOKEN, undefined);
  assert.equal(cleanEnv.GITHUB_TOKEN, undefined);

  const dir = mkdtempSync(join(tmpdir(), 'ck-bump-'));
  try {
    mkdirSync(join(dir, 'app', 'src-tauri'), { recursive: true });
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });

    const cargoPath = join(dir, 'app', 'src-tauri', 'Cargo.toml');
    const cargoLockPath = join(dir, 'app', 'src-tauri', 'Cargo.lock');
    const wfPath = join(dir, '.github', 'workflows', 'release.yml');
    const ignoredPath = join(dir, 'node_modules', 'pkg', 'package.json');
    const pkgPath = join(dir, 'package.json');
    const pkgLockPath = join(dir, 'package-lock.json');

    writeFileSync(
      cargoPath,
      '[dependencies]\ncharacter-kit-core = { git = "https://github.com/Colorado-Startups/character-kit.git", tag = "v0.1.0-alpha.1" }\n'
    );
    writeFileSync(
      cargoLockPath,
      '[[package]]\nname = "character-kit-core"\nversion = "0.1.0"\nsource = "git+https://github.com/Colorado-Startups/character-kit.git?tag=v0.1.0-alpha.1#111"\n'
    );
    writeFileSync(
      wfPath,
      `jobs:\n  s:\n    uses: Colorado-Startups/character-kit/.github/workflows/store-build.yml@${SHA_OLD} # v0.1.0-alpha.1\n`
    );
    writeFileSync(
      pkgPath,
      '{\n  "name": "consumer",\n  "dependencies": {\n    "@colorado-startups/character-kit": "^0.1.0"\n  }\n}\n'
    );
    writeFileSync(pkgLockPath, '{"lockfileVersion":3,"version":"0.1.0"}\n');
    writeFileSync(ignoredPath, '{\n  "dependencies": { "@colorado-startups/character-kit": "^0.1.0" }\n}\n');

    const dry = applyBumpPlan(dir, { tag: 'v1.0.0', sha: SHA_NEW, write: false });
    assert.deepEqual(dry.changed, [
      '.github/workflows/release.yml',
      'app/src-tauri/Cargo.toml',
      'package.json',
    ]);
    assert.match(readFileSync(cargoPath, 'utf8'), /v0\.1\.0-alpha\.1/);

    const calls = [];
    const fakeRunner = (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts.env });
      if (cmd === 'cargo') {
        writeFileSync(
          cargoLockPath,
          `[[package]]\nname = "character-kit-core"\nversion = "1.0.0"\nsource = "git+https://github.com/Colorado-Startups/character-kit.git?tag=v1.0.0#${SHA_NEW}"\n`
        );
      } else if (cmd === 'npm') {
        writeFileSync(pkgLockPath, '{"lockfileVersion":3,"version":"1.0.0"}\n');
      }
    };

    const applied = applyBumpPlan(dir, {
      tag: 'v1.0.0',
      sha: SHA_NEW,
      write: true,
      refreshLocks: true,
      runCommand: fakeRunner,
    });
    assert.deepEqual(applied.changed, [
      '.github/workflows/release.yml',
      'app/src-tauri/Cargo.lock',
      'app/src-tauri/Cargo.toml',
      'package-lock.json',
      'package.json',
    ]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args, [
      'update',
      '--manifest-path',
      join(dir, 'app', 'src-tauri', 'Cargo.toml'),
      '-p',
      'character-kit-core',
    ]);
    assert.equal(calls[1].cmd, 'npm');
    assert.ok(calls[1].args.includes('--ignore-scripts'));
    assert.ok(calls[1].args.includes('--package-lock-only'));
    assert.match(readFileSync(ignoredPath, 'utf8'), /"\^0\.1\.0"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
