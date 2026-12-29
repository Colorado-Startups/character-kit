// SPDX-License-Identifier: Apache-2.0
// Zero-dependency Cloudflare Artifacts binding helper layered on @colorado-startups/cloudflare-free-tier-guard/artifacts.
// Zero node:* imports: compatible with Cloudflare Workers (workerd) and Node >=26.
// Zero module-scope caching of tokens, repo handles, or remote URLs.

import {
  ARTIFACTS_FREE_TIER_LIMITS,
  ARTIFACTS_SPEND_COUNTERS_MIGRATION_SQL,
  ARTIFACTS_SPEND_METERS,
  breakdownArtifactsBilledOps,
  calculateArtifactsBilledOps,
  createArtifactsBudgetExceededResponse,
  evaluateArtifactsBudget,
  getArtifactsD1OpsUsed,
  reserveArtifactsD1Ops,
  validateArtifactsIdentifier,
} from '@colorado-startups/cloudflare-free-tier-guard/artifacts';

export {
  ARTIFACTS_FREE_TIER_LIMITS,
  ARTIFACTS_SPEND_COUNTERS_MIGRATION_SQL,
  ARTIFACTS_SPEND_METERS,
  breakdownArtifactsBilledOps,
  calculateArtifactsBilledOps,
  createArtifactsBudgetExceededResponse,
  evaluateArtifactsBudget,
  getArtifactsD1OpsUsed,
  reserveArtifactsD1Ops,
  validateArtifactsIdentifier,
};

export const DEFAULT_ARTIFACTS_TOKEN_TTL_SECONDS = 900;
export const MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS = 3_600;

// Official numeric error codes from developers.cloudflare.com/artifacts/api/errors/.
export const ARTIFACTS_ERROR_CODES = Object.freeze({
  AUTH_INSUFFICIENT_SCOPE: 10003,
  GATE_DENIED: 10004,
  INVALID_INPUT: 10100,
  INVALID_REPO_NAME: 10101,
  INVALID_TTL: 10103,
  NOT_FOUND: 10200,
  ALREADY_EXISTS: 10201,
  IMPORT_IN_PROGRESS: 10302,
  FORK_IN_PROGRESS: 10303,
  CREATE_IN_PROGRESS: 10304,
  NAMESPACE_DELETION_IN_PROGRESS: 10305,
  NAMESPACE_ACTIVATION_IN_PROGRESS: 10306,
  OPS_LIMIT_EXCEEDED: 10307,
  STORAGE_LIMIT_EXCEEDED: 10308,
  REPO_COUNT_LIMIT_EXCEEDED: 10309,
  UPSTREAM_UNAVAILABLE: 10401,
  MEMORY_LIMIT: 10402,
  RATE_LIMITED: 10403,
});

const IN_PROGRESS_SET = new Set([
  ARTIFACTS_ERROR_CODES.IMPORT_IN_PROGRESS,
  ARTIFACTS_ERROR_CODES.FORK_IN_PROGRESS,
  ARTIFACTS_ERROR_CODES.CREATE_IN_PROGRESS,
  ARTIFACTS_ERROR_CODES.NAMESPACE_DELETION_IN_PROGRESS,
  ARTIFACTS_ERROR_CODES.NAMESPACE_ACTIVATION_IN_PROGRESS,
]);

const QUOTA_SET = new Set([
  ARTIFACTS_ERROR_CODES.OPS_LIMIT_EXCEEDED,
  ARTIFACTS_ERROR_CODES.STORAGE_LIMIT_EXCEEDED,
  ARTIFACTS_ERROR_CODES.REPO_COUNT_LIMIT_EXCEEDED,
  ARTIFACTS_ERROR_CODES.RATE_LIMITED,
  ARTIFACTS_ERROR_CODES.MEMORY_LIMIT,
]);

const NAMED_CODE_MAP = new Map([
  ['AUTH_INSUFFICIENT_SCOPE', ARTIFACTS_ERROR_CODES.AUTH_INSUFFICIENT_SCOPE],
  ['GATE_DENIED', ARTIFACTS_ERROR_CODES.GATE_DENIED],
  ['INVALID_INPUT', ARTIFACTS_ERROR_CODES.INVALID_INPUT],
  ['INVALID_REPO_NAME', ARTIFACTS_ERROR_CODES.INVALID_REPO_NAME],
  ['INVALID_TTL', ARTIFACTS_ERROR_CODES.INVALID_TTL],
  ['NOT_FOUND', ARTIFACTS_ERROR_CODES.NOT_FOUND],
  ['ALREADY_EXISTS', ARTIFACTS_ERROR_CODES.ALREADY_EXISTS],
  ['IMPORT_IN_PROGRESS', ARTIFACTS_ERROR_CODES.IMPORT_IN_PROGRESS],
  ['FORK_IN_PROGRESS', ARTIFACTS_ERROR_CODES.FORK_IN_PROGRESS],
  ['CREATE_IN_PROGRESS', ARTIFACTS_ERROR_CODES.CREATE_IN_PROGRESS],
  ['NAMESPACE_DELETION_IN_PROGRESS', ARTIFACTS_ERROR_CODES.NAMESPACE_DELETION_IN_PROGRESS],
  ['NAMESPACE_ACTIVATION_IN_PROGRESS', ARTIFACTS_ERROR_CODES.NAMESPACE_ACTIVATION_IN_PROGRESS],
  ['OPS_LIMIT_EXCEEDED', ARTIFACTS_ERROR_CODES.OPS_LIMIT_EXCEEDED],
  ['STORAGE_LIMIT_EXCEEDED', ARTIFACTS_ERROR_CODES.STORAGE_LIMIT_EXCEEDED],
  ['REPO_COUNT_LIMIT_EXCEEDED', ARTIFACTS_ERROR_CODES.REPO_COUNT_LIMIT_EXCEEDED],
  ['UPSTREAM_UNAVAILABLE', ARTIFACTS_ERROR_CODES.UPSTREAM_UNAVAILABLE],
  ['MEMORY_LIMIT', ARTIFACTS_ERROR_CODES.MEMORY_LIMIT],
  ['RATE_LIMITED', ARTIFACTS_ERROR_CODES.RATE_LIMITED],
]);

function normalizeCodeValue(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && NAMED_CODE_MAP.has(value)) {
    return NAMED_CODE_MAP.get(value);
  }
  return null;
}

/**
 * Extracts a structured Cloudflare Artifacts error code without matching error message prose.
 */
export function getArtifactsErrorCode(err) {
  if (!err || typeof err !== 'object') return null;
  for (const candidate of [err.code, err.errorCode, err.name, err.cause?.code, err.cause?.errorCode]) {
    const normalized = normalizeCodeValue(candidate);
    if (normalized !== null) return normalized;
  }
  return null;
}

/**
 * Strips the `?expires=<unix_seconds>` suffix for Git Basic auth password usage without assuming
 * a fixed token prefix.
 */
export function stripArtifactsTokenExpiry(token) {
  if (typeof token !== 'string') {
    throw new RangeError('token must be a string');
  }
  const idx = token.indexOf('?expires=');
  return idx === -1 ? token : token.slice(0, idx);
}

/**
 * Validates a short-lived Artifacts repo token TTL (`60 <= ttl <= maxTtlSeconds <= 3600`).
 */
export function validateArtifactsTokenTtl(
  ttlSeconds,
  maxTtlSeconds = MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS,
) {
  const minTtl = ARTIFACTS_FREE_TIER_LIMITS.tokenTtlMinSeconds;
  if (
    typeof maxTtlSeconds !== 'number'
    || !Number.isSafeInteger(maxTtlSeconds)
    || maxTtlSeconds < minTtl
    || maxTtlSeconds > MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS
  ) {
    throw new RangeError(
      `maxTtlSeconds must be an integer between ${minTtl} and ${MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS}`,
    );
  }
  if (
    typeof ttlSeconds !== 'number'
    || !Number.isSafeInteger(ttlSeconds)
    || ttlSeconds < minTtl
    || ttlSeconds > maxTtlSeconds
  ) {
    throw new RangeError(`ttlSeconds must be an integer between ${minTtl} and ${maxTtlSeconds}`);
  }
  return ttlSeconds;
}

function validateSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0) {
    return { ok: false, error: 'path must be a non-empty relative string' };
  }
  if (path.includes('\0') || path.includes('\\')) {
    return { ok: false, error: 'path must not contain NUL bytes or backslashes' };
  }
  if (path.startsWith('/')) {
    return { ok: false, error: 'path must be repository-relative (no leading slash)' };
  }
  const segments = path.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      return { ok: false, error: 'path must not contain dot traversal segments' };
    }
  }
  return { ok: true, path };
}

function assertBindingShape(envArtifacts) {
  return Boolean(
    envArtifacts
    && typeof envArtifacts === 'object'
    && typeof envArtifacts.get === 'function'
    && typeof envArtifacts.create === 'function'
    && typeof envArtifacts.list === 'function',
  );
}

function boundedCapOption(value, defaultValue, maxValue, label) {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maxValue) {
    throw new RangeError(`${label} must be an integer between 0 and ${maxValue}`);
  }
  return value;
}

function scrubText(raw, secrets = []) {
  let out = raw;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.split(secret).join('...');
    }
  }
  return out;
}

function mapBindingError(err, secrets = []) {
  const code = getArtifactsErrorCode(err);
  const message = scrubText(err instanceof Error ? err.message : String(err), secrets);
  if (code === ARTIFACTS_ERROR_CODES.NOT_FOUND) {
    return { ok: false, status: 404, reason: 'not_found', code, error: message };
  }
  if (code === ARTIFACTS_ERROR_CODES.ALREADY_EXISTS) {
    return { ok: false, status: 409, reason: 'already_exists', code, error: message };
  }
  if (code !== null && IN_PROGRESS_SET.has(code)) {
    return { ok: false, status: 409, reason: 'in_progress', retryable: true, code, error: message };
  }
  if (code !== null && QUOTA_SET.has(code)) {
    return { ok: false, status: 429, reason: 'quota_exceeded', code, error: message };
  }
  if (code === ARTIFACTS_ERROR_CODES.AUTH_INSUFFICIENT_SCOPE || code === ARTIFACTS_ERROR_CODES.GATE_DENIED) {
    return { ok: false, status: 403, reason: 'forbidden', code, error: message };
  }
  if (
    code === ARTIFACTS_ERROR_CODES.INVALID_INPUT
    || code === ARTIFACTS_ERROR_CODES.INVALID_REPO_NAME
    || code === ARTIFACTS_ERROR_CODES.INVALID_TTL
  ) {
    return { ok: false, status: 400, reason: 'invalid_input', code, error: message };
  }
  return { ok: false, status: 502, reason: 'upstream_error', code, error: message };
}

function disposeRepo(repo) {
  if (repo && typeof repo[Symbol.dispose] === 'function') {
    repo[Symbol.dispose]();
  }
}

/**
 * Creates a fail-closed helper around a Cloudflare Workers `env.ARTIFACTS` binding.
 * Reserves D1 daily billed ops when `options.db` is supplied, disposes every `ArtifactsRepo`
 * handle in `finally`, never returns or caches `create()` initial tokens, and enforces
 * short-lived token TTL ceilings (`<= 3600s`).
 */
export function createArtifactsClient(envArtifacts, options = {}) {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new RangeError('options must be a plain object');
  }

  const dailyOpsCap = boundedCapOption(
    options.dailyOpsCap,
    ARTIFACTS_FREE_TIER_LIMITS.opsPerDaySafeCap,
    ARTIFACTS_FREE_TIER_LIMITS.opsPerDayLimit,
    'dailyOpsCap',
  );
  const maxRepos = boundedCapOption(
    options.maxRepos,
    ARTIFACTS_FREE_TIER_LIMITS.safeReposCap,
    ARTIFACTS_FREE_TIER_LIMITS.maxReposPerAccount,
    'maxRepos',
  );
  const maxTokenTtlSeconds = options.maxTokenTtlSeconds === undefined
    ? MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS
    : validateArtifactsTokenTtl(
        options.maxTokenTtlSeconds,
        MAX_ARTIFACTS_SHORT_TOKEN_TTL_SECONDS,
      );
  const db = options.db ?? null;
  const meter = options.meter;
  const getNow = typeof options.now === 'function'
    ? options.now
    : () => (options.now instanceof Date ? options.now : new Date());

  const clientCaps = Object.freeze({
    ...(options.caps && typeof options.caps === 'object' ? options.caps : {}),
    opsPerDay: dailyOpsCap,
    maxRepos,
  });

  function unavailable() {
    return {
      ok: false,
      status: 503,
      reason: 'binding_unavailable',
      error: 'Cloudflare Artifacts binding is unavailable.',
    };
  }

  async function reserveOps(opInput) {
    if (!db) return { ok: true };
    const reservation = await reserveArtifactsD1Ops(db, {
      ...opInput,
      dailyOpsCap,
      ...(meter !== undefined ? { meter } : {}),
      now: getNow(),
    });
    if (!reservation.allowed) {
      return {
        ok: false,
        status: 429,
        reason: 'ops_cap_exceeded',
        retryAfterSeconds: reservation.retryAfterSeconds,
        decision: reservation,
      };
    }
    return { ok: true, reservation };
  }

  function validateRepo(name) {
    const check = validateArtifactsIdentifier(name, 'repo');
    if (!check.valid) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid_repo_name',
        error: `Invalid Artifacts repository name (${check.reason}).`,
      };
    }
    return { ok: true };
  }

  async function withRepo(name, opInput, fn, secrets = []) {
    if (!assertBindingShape(envArtifacts)) return unavailable();
    const repoCheck = validateRepo(name);
    if (!repoCheck.ok) return repoCheck;
    const opsCheck = await reserveOps(opInput);
    if (!opsCheck.ok) return opsCheck;
    let repo;
    try {
      repo = await envArtifacts.get(name);
      return await fn(repo);
    } catch (err) {
      return mapBindingError(err, secrets);
    } finally {
      disposeRepo(repo);
    }
  }

  function checkBudget(input) {
    const mergedCaps = {
      ...clientCaps,
      ...(input?.caps && typeof input.caps === 'object' ? input.caps : {}),
    };
    return evaluateArtifactsBudget({
      ...input,
      caps: mergedCaps,
      now: input?.now ?? getNow(),
    });
  }

  async function getRepoInfo(name) {
    return withRepo(name, { contentReads: 1 }, async (repo) => {
      const info = await repo.info();
      return { ok: true, repo: info };
    });
  }

  async function ensureRepo(name, opts = {}) {
    if (!assertBindingShape(envArtifacts)) return unavailable();
    const repoCheck = validateRepo(name);
    if (!repoCheck.ok) return repoCheck;

    const existing = await getRepoInfo(name);
    if (existing.ok) {
      return { ok: true, created: false, repo: existing.repo };
    }
    if (existing.reason !== 'not_found') {
      return existing;
    }

    if (opts.budget && typeof opts.budget === 'object') {
      const decision = checkBudget({
        usedOps: opts.budget.usedOps ?? 0,
        requestedOps: opts.budget.requestedOps ?? 1,
        repoBytes: opts.budget.repoBytes ?? 0,
        accountBytes: opts.budget.accountBytes ?? 0,
        repoCount: opts.budget.repoCount,
        requestedRepos: opts.budget.requestedRepos ?? 1,
      });
      if (!decision.allowed) {
        return {
          ok: false,
          status: 429,
          reason: 'budget_exceeded',
          breachedMetric: decision.breachedMetric,
          retryAfterSeconds: decision.retryAfterSeconds,
          decision,
        };
      }
    }

    const opsCheck = await reserveOps({ standardOps: 1 });
    if (!opsCheck.ok) return opsCheck;

    const createOpts = {};
    if (typeof opts.description === 'string') createOpts.description = opts.description;
    if (typeof opts.readOnly === 'boolean') createOpts.readOnly = opts.readOnly;
    if (typeof opts.setDefaultBranch === 'string' && opts.setDefaultBranch.trim()) {
      createOpts.setDefaultBranch = opts.setDefaultBranch;
    }

    try {
      const created = await envArtifacts.create(name, createOpts);
      // Intentionally drop created.token so initial tokens are never returned or cached.
      return {
        ok: true,
        created: true,
        repo: {
          name: created.name,
          remote: created.remote,
          defaultBranch: created.defaultBranch,
        },
      };
    } catch (err) {
      const mapped = mapBindingError(err);
      if (mapped.reason === 'already_exists') {
        const retried = await getRepoInfo(name);
        if (retried.ok) {
          return { ok: true, created: false, repo: retried.repo };
        }
        return retried;
      }
      return mapped;
    }
  }

  async function listRepos(opts = {}) {
    if (!assertBindingShape(envArtifacts)) return unavailable();
    const listOpts = {};
    if (opts.limit !== undefined) {
      if (typeof opts.limit !== 'number' || !Number.isSafeInteger(opts.limit) || opts.limit < 1 || opts.limit > 200) {
        return { ok: false, status: 400, reason: 'invalid_input', error: 'limit must be an integer between 1 and 200.' };
      }
      listOpts.limit = opts.limit;
    }
    if (typeof opts.cursor === 'string' && opts.cursor.length > 0) {
      listOpts.cursor = opts.cursor;
    }
    const opsCheck = await reserveOps({ contentReads: 1 });
    if (!opsCheck.ok) return opsCheck;
    try {
      const page = await envArtifacts.list(listOpts);
      return {
        ok: true,
        repos: Array.isArray(page?.repos) ? page.repos : [],
        cursor: page?.cursor ?? null,
      };
    } catch (err) {
      return mapBindingError(err);
    }
  }

  async function mintScopedToken(name, opts = {}) {
    const scope = opts.scope === undefined ? 'read' : opts.scope;
    if (scope !== 'read' && scope !== 'write') {
      return { ok: false, status: 400, reason: 'invalid_input', error: 'scope must be "read" or "write".' };
    }
    const requestedTtl = opts.ttlSeconds === undefined
      ? DEFAULT_ARTIFACTS_TOKEN_TTL_SECONDS
      : opts.ttlSeconds;
    let ttlSeconds;
    try {
      ttlSeconds = validateArtifactsTokenTtl(requestedTtl, maxTokenTtlSeconds);
    } catch (err) {
      return {
        ok: false,
        status: 400,
        reason: 'invalid_ttl',
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return withRepo(name, { tokenOps: 1 }, async (repo) => {
      const created = await repo.createToken(scope, ttlSeconds);
      if (typeof created?.plaintext !== 'string' || created.plaintext.length === 0) {
        return {
          ok: false,
          status: 502,
          reason: 'upstream_error',
          code: null,
          error: 'Cloudflare Artifacts createToken response omitted plaintext.',
        };
      }
      return {
        ok: true,
        token: {
          id: created?.id ?? null,
          plaintext: created.plaintext,
          scope: created?.scope ?? scope,
          expiresAt: created?.expiresAt ?? null,
          ttlSeconds,
        },
      };
    });
  }

  async function revokeToken(name, tokenOrId) {
    if (typeof tokenOrId !== 'string' || tokenOrId.length === 0) {
      return { ok: false, status: 400, reason: 'invalid_input', error: 'tokenOrId must be a non-empty string.' };
    }
    const secrets = [tokenOrId, stripArtifactsTokenExpiry(tokenOrId)];
    return withRepo(
      name,
      { tokenOps: 1 },
      async (repo) => {
        const revoked = await repo.revokeToken(tokenOrId);
        return { ok: true, revoked: Boolean(revoked) };
      },
      secrets,
    );
  }

  async function readFile(name, args = {}) {
    const ref = args?.ref;
    const path = args?.path;
    if (typeof ref !== 'string' || ref.trim().length === 0) {
      return { ok: false, status: 400, reason: 'invalid_input', error: 'ref must be a non-empty string.' };
    }
    const pathCheck = validateSafeRelativePath(path);
    if (!pathCheck.ok) {
      return { ok: false, status: 400, reason: 'invalid_path', error: pathCheck.error };
    }
    return withRepo(name, { contentReads: 1 }, async (repo) => {
      const blob = await repo.readFile({ ref, path: pathCheck.path });
      if (blob === null || blob === undefined) {
        return { ok: true, found: false, blob: null, contentType: null, size: 0 };
      }
      const size = typeof blob.size === 'number' ? blob.size : 0;
      const decision = checkBudget({
        usedOps: 0,
        repoBytes: 0,
        accountBytes: 0,
        fileBytes: size,
      });
      if (!decision.allowed) {
        return {
          ok: false,
          status: 429,
          reason: 'file_size_exceeded',
          breachedMetric: decision.breachedMetric,
          retryAfterSeconds: decision.retryAfterSeconds,
          decision,
        };
      }
      return {
        ok: true,
        found: true,
        blob,
        contentType: typeof blob.type === 'string' ? blob.type : '',
        size,
      };
    });
  }

  return Object.freeze({
    checkBudget,
    getRepoInfo,
    ensureRepo,
    listRepos,
    mintScopedToken,
    revokeToken,
    readFile,
  });
}
