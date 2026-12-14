export const PRODUCT_LOCK_SCHEMA = 'colorado-startups.product-lock/v1';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const SHA64_RE = /^[0-9a-f]{64}$/;
const SAFE_MIGRATION_KEY_RE = /^(?![.]{1,2}$)[A-Za-z0-9_.-]+$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const ALLOWED_KEYS = new Set(['schema', 'repo', 'ref', 'commit', 'updated_at', 'worker_sha256', 'migrations']);

function isValidIsoUtc(raw) {
  if (typeof raw !== 'string' || !ISO_UTC_RE.test(raw)) {
    return false;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === raw.slice(0, 19);
}

function isSafeRepoSlug(raw) {
  if (typeof raw !== 'string' || !REPO_RE.test(raw)) {
    return false;
  }
  const [owner, name] = raw.split('/');
  return owner !== '.' && owner !== '..' && name !== '.' && name !== '..';
}

/**
 * Validate a parsed `product.lock` object against `colorado-startups.product-lock/v1`.
 *
 * @param {unknown} value
 * @param {{ expectedRepo?: string }} [options]
 * @returns {{ ok: boolean, errors: string[], lock: Record<string, string> | null }}
 */
export function validateProductLock(value, options = {}) {
  const errors = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, errors: ['product.lock must be a JSON object'], lock: null };
  }

  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.has(key)) {
      errors.push(`unexpected property "${key}"`);
    }
  }

  if (value.schema !== PRODUCT_LOCK_SCHEMA) {
    errors.push(`schema must equal "${PRODUCT_LOCK_SCHEMA}"`);
  }

  const expectedRepo = options?.expectedRepo;
  if (!isSafeRepoSlug(value.repo)) {
    errors.push('repo must match owner/name without . or .. segments');
  } else if (expectedRepo !== undefined && value.repo !== expectedRepo) {
    errors.push(`repo "${value.repo}" does not match expected "${expectedRepo}"`);
  }

  if (typeof value.ref !== 'string' || value.ref.trim().length === 0) {
    errors.push('ref must be a non-empty string');
  }

  if (typeof value.commit !== 'string' || !SHA40_RE.test(value.commit)) {
    errors.push('commit must be a 40-character lowercase hex SHA');
  }

  if (!isValidIsoUtc(value.updated_at)) {
    errors.push('updated_at must be a valid UTC ISO-8601 timestamp ending in Z');
  }

  let cleanMigrations;
  if (value.worker_sha256 !== undefined) {
    if (typeof value.worker_sha256 !== 'string' || !SHA64_RE.test(value.worker_sha256)) {
      errors.push('worker_sha256 must be a 64-character lowercase hex SHA-256');
    }
  }
  if (value.migrations !== undefined) {
    if (!value.migrations || typeof value.migrations !== 'object' || Array.isArray(value.migrations)) {
      errors.push('migrations must be an object mapping migration filenames to SHA-256 digests');
    } else {
      cleanMigrations = {};
      for (const [name, digest] of Object.entries(value.migrations)) {
        if (!SAFE_MIGRATION_KEY_RE.test(name)) {
          errors.push(`migration key "${name}" must match [A-Za-z0-9_.-]+ without . or ..`);
        } else if (typeof digest !== 'string' || !SHA64_RE.test(digest)) {
          errors.push(`migration "${name}" must map to a 64-character lowercase hex SHA-256`);
        } else {
          cleanMigrations[name] = digest;
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, lock: null };
  }

  return {
    ok: true,
    errors: [],
    lock: {
      schema: value.schema,
      repo: value.repo,
      ref: value.ref,
      commit: value.commit,
      ...(value.worker_sha256 !== undefined ? { worker_sha256: value.worker_sha256 } : {}),
      ...(cleanMigrations !== undefined ? { migrations: cleanMigrations } : {}),
      updated_at: value.updated_at,
    },
  };
}

/**
 * Build and validate a canonical `product.lock` payload and serialize it.
 *
 * @param {{ repo: string, ref?: string, commit: string, updatedAt?: string, workerSha256?: string, migrations?: Record<string, string> }} input
 * @returns {string}
 */
export function formatProductLock({
  repo,
  ref = 'main',
  commit,
  updatedAt = new Date().toISOString(),
  workerSha256,
  migrations,
}) {
  const candidate = {
    schema: PRODUCT_LOCK_SCHEMA,
    repo,
    ref,
    commit,
    ...(workerSha256 !== undefined ? { worker_sha256: workerSha256 } : {}),
    ...(migrations !== undefined ? { migrations } : {}),
    updated_at: updatedAt,
  };
  const check = validateProductLock(candidate);
  if (!check.ok) {
    throw new Error(`Invalid product.lock fields: ${check.errors.join('; ')}`);
  }
  return `${JSON.stringify(check.lock, null, 2)}\n`;
}

/**
 * Convert a legacy lock shape (`upstream`, `updatedAt`, `sha`) into a v1 candidate object.
 *
 * @param {Record<string, unknown>} raw
 * @returns {Record<string, unknown>}
 */
export function normalizeLegacyLock(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const updated = raw.updated_at ?? raw.updatedAt ?? raw.updated;
  return {
    schema: PRODUCT_LOCK_SCHEMA,
    repo: raw.repo ?? raw.upstream ?? raw.engine,
    ref: raw.ref ?? 'main',
    commit: raw.commit ?? raw.sha,
    ...(raw.worker_sha256 !== undefined ? { worker_sha256: raw.worker_sha256 } : {}),
    ...(raw.migrations !== undefined ? { migrations: raw.migrations } : {}),
    updated_at: typeof updated === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(updated) ? `${updated}T00:00:00Z` : updated,
  };
}
