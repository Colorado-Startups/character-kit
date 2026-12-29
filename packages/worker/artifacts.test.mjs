// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ARTIFACTS_ERROR_CODES,
  ARTIFACTS_FREE_TIER_LIMITS,
  createArtifactsClient,
  getArtifactsErrorCode,
  stripArtifactsTokenExpiry,
  validateArtifactsTokenTtl,
} from './artifacts.mjs';

function makeMockD1(initialUsed = 0) {
  let used = initialUsed;
  return {
    getUsed() {
      return used;
    },
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...values) {
          args = values;
          return stmt;
        },
        async first() {
          if (/SELECT/i.test(sql)) {
            return { used };
          }
          return null;
        },
        async run() {
          if (/INSERT INTO spend_counters/i.test(sql)) {
            const amount = Number(args[2] ?? 0);
            const limit = Number(args[3] ?? 0);
            if (used + amount <= limit) {
              used += amount;
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          return { results: [] };
        },
      };
      return stmt;
    },
  };
}

function makeCodedError(code, message = 'boom') {
  const err = new Error(message);
  err.code = code;
  return err;
}

test('createArtifactsClient fails closed when binding is missing', async () => {
  const client = createArtifactsClient(null);
  assert.equal((await client.getRepoInfo('demo')).reason, 'binding_unavailable');
  assert.equal((await client.ensureRepo('demo')).status, 503);
  assert.equal((await client.listRepos()).status, 503);
  assert.equal((await client.mintScopedToken('demo')).status, 503);
  assert.equal((await client.revokeToken('demo', 'tok-1')).status, 503);
  assert.equal((await client.readFile('demo', { ref: 'main', path: 'README.md' })).status, 503);
});

test('ensureRepo drops initial token and recovers from ALREADY_EXISTS race', async () => {
  let disposedCount = 0;
  let exists = false;
  const binding = {
    async list() {
      return { repos: [], cursor: null };
    },
    async get(name) {
      if (!exists) throw makeCodedError(ARTIFACTS_ERROR_CODES.NOT_FOUND, 'not found');
      return {
        async info() {
          return { name, remote: `https://acct.artifacts.cloudflare.net/git/ns/${name}.git`, defaultBranch: 'main' };
        },
        async createToken() {
          return { id: 't1', plaintext: 'unused', scope: 'read', expiresAt: '2026-12-29T06:00:00Z' };
        },
        async revokeToken() {
          return true;
        },
        async readFile() {
          return null;
        },
        [Symbol.dispose]() {
          disposedCount += 1;
        },
      };
    },
    async create(name) {
      if (exists) throw makeCodedError(ARTIFACTS_ERROR_CODES.ALREADY_EXISTS, 'exists');
      exists = true;
      return {
        name,
        remote: `https://acct.artifacts.cloudflare.net/git/ns/${name}.git`,
        defaultBranch: 'main',
        token: 'initial-secret-token?expires=1760000000',
      };
    },
  };

  const client = createArtifactsClient(binding);
  const created = await client.ensureRepo('vault-1', { description: 'Test vault' });
  assert.equal(created.ok, true);
  assert.equal(created.created, true);
  assert.equal('token' in created.repo, false);
  assert.equal(JSON.stringify(created).includes('initial-secret-token'), false);

  const raceBinding = {
    ...binding,
    async get(name) {
      if (raceCalls === 0) {
        raceCalls += 1;
        throw makeCodedError(ARTIFACTS_ERROR_CODES.NOT_FOUND, 'not yet visible');
      }
      return binding.get(name);
    },
    async create() {
      throw makeCodedError(ARTIFACTS_ERROR_CODES.ALREADY_EXISTS, 'race won by peer');
    },
  };
  let raceCalls = 0;
  const raced = await createArtifactsClient(raceBinding).ensureRepo('vault-1');
  assert.equal(raced.ok, true);
  assert.equal(raced.created, false);
  assert.equal(raced.repo.name, 'vault-1');
  assert.ok(disposedCount >= 1);
});

test('getRepoInfo matches numeric codes only, handles IN_PROGRESS, and always disposes handles', async () => {
  let disposed = 0;
  const binding = {
    async list() {
      return { repos: [] };
    },
    async create() {
      throw new Error('unused');
    },
    async get(name) {
      if (name === 'prose-only') {
        // Message says "not found" but no numeric code: must NOT be mapped to 404.
        throw new Error('not found in prose only');
      }
      if (name === 'importing') {
        throw makeCodedError(ARTIFACTS_ERROR_CODES.IMPORT_IN_PROGRESS, 'busy');
      }
      return {
        async info() {
          throw makeCodedError(ARTIFACTS_ERROR_CODES.OPS_LIMIT_EXCEEDED, 'ops cap');
        },
        async createToken() {
          throw new Error('unused');
        },
        async revokeToken() {
          return false;
        },
        async readFile() {
          return null;
        },
        [Symbol.dispose]() {
          disposed += 1;
        },
      };
    },
  };

  assert.equal(getArtifactsErrorCode(new Error('not found')), null);
  assert.equal(getArtifactsErrorCode(makeCodedError('NOT_FOUND')), 10200);

  const client = createArtifactsClient(binding);
  const proseErr = await client.getRepoInfo('prose-only');
  assert.equal(proseErr.status, 502);
  assert.equal(proseErr.reason, 'upstream_error');

  const importing = await client.getRepoInfo('importing');
  assert.equal(importing.status, 409);
  assert.equal(importing.reason, 'in_progress');
  assert.equal(importing.retryable, true);

  const opsErr = await client.getRepoInfo('quota-repo');
  assert.equal(opsErr.status, 429);
  assert.equal(opsErr.reason, 'quota_exceeded');
  assert.equal(disposed, 1);
});

test('mintScopedToken validates short TTL, never caches, and strips expiry suffix', async () => {
  let counter = 0;
  let disposed = 0;
  const binding = {
    async list() {
      return { repos: [] };
    },
    async create() {
      throw new Error('unused');
    },
    async get() {
      return {
        async info() {
          return {};
        },
        async createToken(scope, ttl) {
          counter += 1;
          return {
            id: `tok-${counter}`,
            plaintext: `art_tok_${counter}?expires=${1760000000 + ttl}`,
            scope,
            expiresAt: '2026-12-29T06:00:00Z',
          };
        },
        async revokeToken() {
          return true;
        },
        async readFile() {
          return null;
        },
        [Symbol.dispose]() {
          disposed += 1;
        },
      };
    },
  };

  assert.equal(stripArtifactsTokenExpiry('abc?expires=123'), 'abc');
  assert.equal(stripArtifactsTokenExpiry('no-expiry'), 'no-expiry');
  assert.throws(() => validateArtifactsTokenTtl(59), RangeError);
  assert.throws(() => validateArtifactsTokenTtl(3601), RangeError);

  const client = createArtifactsClient(binding);
  assert.equal((await client.mintScopedToken('repo-a', { ttlSeconds: 30 })).reason, 'invalid_ttl');
  assert.equal((await client.mintScopedToken('repo-a', { ttlSeconds: 7200 })).reason, 'invalid_ttl');

  const t1 = await client.mintScopedToken('repo-a');
  const t2 = await client.mintScopedToken('repo-a', { scope: 'write', ttlSeconds: 3600 });
  assert.equal(t1.ok, true);
  assert.equal(t1.token.scope, 'read');
  assert.equal(t1.token.ttlSeconds, 900);
  assert.equal(t2.ok, true);
  assert.equal(t2.token.scope, 'write');
  assert.notEqual(t1.token.plaintext, t2.token.plaintext);
  assert.equal(disposed, 2);
});

test('readFile guards traversal and 32 MiB cap, and D1 daily ops cap fails closed at 429', async () => {
  const bigBlob = { size: ARTIFACTS_FREE_TIER_LIMITS.maxFileBytes + 1, type: 'application/octet-stream' };
  const smallBlob = new Blob(['hello artifacts'], { type: 'text/plain;charset=utf-8' });
  const binding = {
    async list() {
      return { repos: [] };
    },
    async create() {
      throw new Error('unused');
    },
    async get() {
      return {
        async info() {
          return { name: 'docs' };
        },
        async createToken() {
          throw new Error('unused');
        },
        async revokeToken() {
          return true;
        },
        async readFile({ path }) {
          if (path === 'big.bin') return bigBlob;
          if (path === 'missing.md') return null;
          return smallBlob;
        },
      };
    },
  };

  const client = createArtifactsClient(binding);
  assert.equal((await client.readFile('docs', { ref: 'main', path: '../secret' })).reason, 'invalid_path');
  assert.equal((await client.readFile('docs', { ref: 'main', path: '/abs.md' })).reason, 'invalid_path');

  const okFile = await client.readFile('docs', { ref: 'main', path: 'README.md' });
  assert.equal(okFile.ok, true);
  assert.equal(okFile.found, true);
  assert.equal(okFile.size, smallBlob.size);

  const missingFile = await client.readFile('docs', { ref: 'main', path: 'missing.md' });
  assert.equal(missingFile.ok, true);
  assert.equal(missingFile.found, false);

  const tooBig = await client.readFile('docs', { ref: 'main', path: 'big.bin' });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.status, 429);
  assert.equal(tooBig.reason, 'file_size_exceeded');

  const d1 = makeMockD1(900);
  const capped = createArtifactsClient(binding, {
    db: d1,
    dailyOpsCap: 900,
    now: new Date('2026-12-29T05:00:00Z'),
  });
  const opsBlocked = await capped.getRepoInfo('docs');
  assert.equal(opsBlocked.ok, false);
  assert.equal(opsBlocked.status, 429);
  assert.equal(opsBlocked.reason, 'ops_cap_exceeded');
});

test('revokeToken scrubs secrets, ensureRepo allows existing at maxRepos, mintScopedToken fails closed on missing plaintext', async () => {
  const secretToken = 'art_v2_secret_value?expires=1760009999';
  const binding = {
    async list() {
      return { repos: [] };
    },
    async create() {
      throw new Error('must not create when existing');
    },
    async get(name) {
      if (name === 'missing-at-cap') {
        throw makeCodedError(ARTIFACTS_ERROR_CODES.NOT_FOUND, 'absent');
      }
      return {
        async info() {
          return { name, defaultBranch: 'main' };
        },
        async createToken() {
          return { id: 'empty-tok', plaintext: '', scope: 'read', expiresAt: null };
        },
        async revokeToken() {
          throw new Error(`revocation failed for ${secretToken} and art_v2_secret_value`);
        },
        async readFile() {
          return null;
        },
      };
    },
  };

  const client = createArtifactsClient(binding, { maxRepos: 1 });

  // Existing repo succeeds even when repoCount === maxRepos.
  const existing = await client.ensureRepo('already-here', {
    budget: { repoCount: 1, requestedRepos: 1 },
  });
  assert.equal(existing.ok, true);
  assert.equal(existing.created, false);

  // Missing repo at maxRepos still blocks with 429.
  const blocked = await client.ensureRepo('missing-at-cap', {
    budget: { repoCount: 1, requestedRepos: 1 },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.reason, 'budget_exceeded');

  // Empty/missing plaintext from createToken fails closed with 502.
  const emptyTok = await client.mintScopedToken('already-here');
  assert.equal(emptyTok.ok, false);
  assert.equal(emptyTok.status, 502);
  assert.equal(emptyTok.reason, 'upstream_error');

  // revokeToken error scrubs both full token and expiry-stripped prefix.
  const revErr = await client.revokeToken('already-here', secretToken);
  assert.equal(revErr.ok, false);
  assert.equal(revErr.error.includes('art_v2_secret_value'), false);
  assert.equal(revErr.error.includes('?expires='), false);
});
