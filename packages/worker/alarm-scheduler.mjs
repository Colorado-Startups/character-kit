// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards SQLite Durable Object alarm scheduler (Zero-Cron Standard)
// layered on @colorado-startups/cloudflare-free-tier-guard/durable-objects (CFG-7).
// Pure Web Standards module: compatible with workerd, Node >=26, and WebKit.

import {
  DO_SPEND_COUNTERS_MIGRATION_SQL,
  DURABLE_OBJECT_DEFAULT_MEMORY_MB,
  DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  DURABLE_OBJECT_SPEND_METERS,
  DURABLE_OBJECT_SQL_LEDGER_PAGE_HEADROOM_BYTES,
  DURABLE_OBJECT_SQL_LEDGER_READS,
  DURABLE_OBJECT_SQL_LEDGER_READS_PER_UPSERT,
  DURABLE_OBJECT_SQL_LEDGER_WRITES_PER_METER,
  canScheduleAlarm,
  createDurableObjectBudgetExceededResponse,
  ensureDurableObjectSpendCountersTable,
  estimateDurableObjectGbSeconds,
  estimateDurableObjectMilliGbSeconds,
  evaluateDurableObjectDailyGuard,
  evaluateDurableObjectStorageGuard,
  getDurableObjectSqlUsage,
  reserveDurableObjectD1Budget,
  reserveDurableObjectSqlBudget,
} from '@colorado-startups/cloudflare-free-tier-guard/durable-objects';

export {
  DO_SPEND_COUNTERS_MIGRATION_SQL,
  DURABLE_OBJECT_DEFAULT_MEMORY_MB,
  DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  DURABLE_OBJECT_SPEND_METERS,
  DURABLE_OBJECT_SQL_LEDGER_PAGE_HEADROOM_BYTES,
  DURABLE_OBJECT_SQL_LEDGER_READS,
  DURABLE_OBJECT_SQL_LEDGER_READS_PER_UPSERT,
  DURABLE_OBJECT_SQL_LEDGER_WRITES_PER_METER,
  canScheduleAlarm,
  createDurableObjectBudgetExceededResponse,
  ensureDurableObjectSpendCountersTable,
  estimateDurableObjectGbSeconds,
  estimateDurableObjectMilliGbSeconds,
  evaluateDurableObjectDailyGuard,
  evaluateDurableObjectStorageGuard,
  getDurableObjectSqlUsage,
  reserveDurableObjectD1Budget,
  reserveDurableObjectSqlBudget,
};

export const DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS do_alarm_jobs (
    job_id TEXT PRIMARY KEY,
    interval_ms INTEGER NOT NULL,
    next_run_at_ms INTEGER NOT NULL,
    occurrence_scheduled_at_ms INTEGER,
    payload_json TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    one_shot INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'scheduled',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_retries INTEGER NOT NULL DEFAULT 5,
    base_backoff_ms INTEGER NOT NULL DEFAULT 60000,
    max_backoff_ms INTEGER NOT NULL DEFAULT 3600000,
    estimated_duration_ms INTEGER,
    estimated_sql_rows_read INTEGER,
    estimated_sql_rows_written INTEGER,
    custom_idempotency_key TEXT,
    last_run_at_ms INTEGER,
    last_completed_at_ms INTEGER,
    last_idempotency_key TEXT,
    last_error TEXT,
    active_run_key TEXT,
    active_idempotency_key TEXT,
    lease_expires_at_ms INTEGER,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_do_alarm_jobs_enabled_next ON do_alarm_jobs (enabled, next_run_at_ms, job_id)',
  `CREATE TABLE IF NOT EXISTS do_alarm_idempotency (
    idempotency_key TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    scheduled_for_ms INTEGER NOT NULL,
    status TEXT NOT NULL,
    completed_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_do_alarm_idempotency_expires ON do_alarm_idempotency (expires_at_ms)',
]);

export const DO_ALARM_SCHEDULER_MIGRATION_SQL = DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS.join(';\n') + ';';

export const DEFAULT_DO_ALARM_SCHEDULER_OPTIONS = Object.freeze({
  minIntervalMs: DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  maxWallTimeMs: 900_000,
  maxRetries: 5,
  baseBackoffMs: DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  maxBackoffMs: 3_600_000,
  leaseMs: 300_000,
  idempotencyTtlMs: 86_400_000,
  maxJobsPerAlarm: 20,
  maxPayloadBytes: 16_384,
  maxJobs: 100,
  perObjectStorageBytesCap: 45_000_000,
  estimatedDurationMsPerAlarm: 1_000,
  estimatedSqlRowsReadPerAlarm: 50,
  estimatedSqlRowsWrittenPerAlarm: 20,
  activeObjects: 1,
  onMaxRetries: 'dead_letter',
});

const JOB_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const MAX_IDEMPOTENCY_KEY_LENGTH = 256;
const MAX_ERROR_LENGTH = 512;
const BUDGET_MODES = new Set(['sql', 'd1', 'none']);
const MAX_RETRY_MODES = new Set(['dead_letter', 'reschedule']);
const UTF8_ENCODER = new TextEncoder();

function assertPlainObject(value, label) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function assertNonNegativeSafeInteger(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function assertPositiveSafeInteger(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
  return value;
}

function assertStorageShape(storage) {
  if (!storage || typeof storage !== 'object') {
    throw new TypeError('storage must be a Durable Object storage object');
  }
  if (!storage.sql || typeof storage.sql.exec !== 'function') {
    throw new TypeError('storage.sql.exec is required');
  }
  if (typeof storage.transactionSync !== 'function') {
    throw new TypeError('storage.transactionSync is required');
  }
  if (typeof storage.getAlarm !== 'function') {
    throw new TypeError('storage.getAlarm is required');
  }
  if (typeof storage.setAlarm !== 'function') {
    throw new TypeError('storage.setAlarm is required');
  }
  if (typeof storage.deleteAlarm !== 'function') {
    throw new TypeError('storage.deleteAlarm is required');
  }
}

function stripControlChars(input) {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    } else if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += ' ';
    }
  }
  return out;
}

function hasControlChars(input) {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function scrubErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const cleaned = stripControlChars(raw).trim() || 'Unknown error';
  return cleaned.length > MAX_ERROR_LENGTH ? cleaned.slice(0, MAX_ERROR_LENGTH) : cleaned;
}

/**
 * Validates a Durable Object alarm job identifier.
 */
export function validateAlarmJobId(jobId) {
  if (typeof jobId !== 'string' || jobId.length === 0) {
    return { valid: false, reason: 'job_id_required' };
  }
  if (!JOB_ID_RE.test(jobId)) {
    return { valid: false, reason: 'job_id_invalid_format' };
  }
  return { valid: true, jobId };
}

/**
 * Builds a deterministic idempotency key for a job run or validates a caller-supplied key.
 */
export function buildAlarmIdempotencyKey(jobId, scheduledForMs, customKey) {
  const idCheck = validateAlarmJobId(jobId);
  if (!idCheck.valid) {
    throw new RangeError(`Invalid alarm jobId (${idCheck.reason})`);
  }
  assertNonNegativeSafeInteger(scheduledForMs, 'scheduledForMs');
  if (customKey !== undefined && customKey !== null) {
    if (typeof customKey !== 'string') {
      throw new RangeError('idempotencyKey must be a string');
    }
    const trimmed = customKey.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new RangeError(`idempotencyKey length must be between 1 and ${MAX_IDEMPOTENCY_KEY_LENGTH}`);
    }
    if (hasControlChars(trimmed)) {
      throw new RangeError('idempotencyKey must not contain control characters');
    }
    return trimmed;
  }
  return `${idCheck.jobId}:${scheduledForMs}`;
}

/**
 * Computes exponential retry backoff in milliseconds, clamped between minBackoffMs and maxBackoffMs.
 */
export function computeAlarmRetryBackoffMs(attempt, options = {}) {
  assertPositiveSafeInteger(attempt, 'attempt');
  assertPlainObject(options, 'options');
  const baseBackoffMs = assertPositiveSafeInteger(
    options.baseBackoffMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.baseBackoffMs,
    'baseBackoffMs',
  );
  const maxBackoffMs = assertPositiveSafeInteger(
    options.maxBackoffMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxBackoffMs,
    'maxBackoffMs',
  );
  const minBackoffMs = assertPositiveSafeInteger(
    options.minBackoffMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.minIntervalMs,
    'minBackoffMs',
  );
  if (maxBackoffMs < minBackoffMs) {
    throw new RangeError('maxBackoffMs must be greater than or equal to minBackoffMs');
  }

  let delay = baseBackoffMs;
  for (let step = 1; step < attempt; step += 1) {
    if (delay >= maxBackoffMs || delay > Math.floor(maxBackoffMs / 2)) {
      delay = maxBackoffMs;
      break;
    }
    delay *= 2;
  }
  return Math.min(maxBackoffMs, Math.max(minBackoffMs, delay));
}

/**
 * Idempotently creates the alarm scheduler SQLite tables and indexes inside transactionSync.
 */
export function ensureDoAlarmSchedulerSchema(storage) {
  if (!storage || typeof storage !== 'object' || !storage.sql || typeof storage.sql.exec !== 'function') {
    throw new TypeError('storage.sql.exec is required');
  }
  if (typeof storage.transactionSync !== 'function') {
    throw new TypeError('storage.transactionSync is required');
  }
  storage.transactionSync(() => {
    for (const statement of DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS) {
      storage.sql.exec(statement);
    }
  });
}

function serializePayload(payload, maxPayloadBytes) {
  const value = payload === undefined ? {} : payload;
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new RangeError('payload must be JSON-serializable');
  }
  if (json === undefined) {
    throw new RangeError('payload must be JSON-serializable');
  }
  const bytes = UTF8_ENCODER.encode(json).byteLength;
  if (bytes > maxPayloadBytes) {
    throw new RangeError(`payload exceeds maxPayloadBytes (${bytes} > ${maxPayloadBytes})`);
  }
  return json;
}

function parsePayloadJson(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function mapJobRow(row) {
  if (!row) return null;
  return {
    jobId: row.job_id,
    intervalMs: row.interval_ms,
    nextRunAtMs: row.next_run_at_ms,
    occurrenceScheduledAtMs: row.occurrence_scheduled_at_ms ?? row.next_run_at_ms,
    payload: parsePayloadJson(row.payload_json),
    enabled: row.enabled === 1,
    oneShot: row.one_shot === 1,
    status: row.status,
    attempts: row.attempts,
    maxRetries: row.max_retries,
    baseBackoffMs: row.base_backoff_ms,
    maxBackoffMs: row.max_backoff_ms,
    estimatedDurationMs: row.estimated_duration_ms ?? null,
    estimatedSqlRowsRead: row.estimated_sql_rows_read ?? null,
    estimatedSqlRowsWritten: row.estimated_sql_rows_written ?? null,
    customIdempotencyKey: row.custom_idempotency_key ?? null,
    lastRunAtMs: row.last_run_at_ms ?? null,
    lastCompletedAtMs: row.last_completed_at_ms ?? null,
    lastIdempotencyKey: row.last_idempotency_key ?? null,
    lastError: row.last_error ?? null,
    activeRunKey: row.active_run_key ?? null,
    activeIdempotencyKey: row.active_idempotency_key ?? null,
    leaseExpiresAtMs: row.lease_expires_at_ms ?? null,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function queryRows(sql, query, ...bindings) {
  return sql.exec(query, ...bindings).toArray();
}

function normalizeJobRowKeyed(sql, jobId) {
  const rows = queryRows(sql, 'SELECT * FROM do_alarm_jobs WHERE job_id = ?1', jobId);
  return mapJobRow(rows[0] ?? null);
}

function readNextAlarmCandidate(sql) {
  const rows = queryRows(
    sql,
    "SELECT MIN(next_run_at_ms) AS next_run_at_ms FROM do_alarm_jobs WHERE enabled = 1 AND status != 'dead_letter'",
  );
  const val = rows[0]?.next_run_at_ms;
  return typeof val === 'number' && Number.isSafeInteger(val) ? val : null;
}

function hasTable(sql, tableName) {
  const rows = queryRows(
    sql,
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
    tableName,
  );
  return rows.length > 0;
}

function readDatabaseSizeBytes(sql) {
  const size = sql.databaseSize;
  return typeof size === 'number' && Number.isFinite(size) && size >= 0 ? Math.ceil(size) : 0;
}

function hasActiveIdempotency(sql, key, nowMs) {
  const rows = queryRows(
    sql,
    "SELECT 1 FROM do_alarm_idempotency WHERE idempotency_key = ?1 AND status = 'completed' AND expires_at_ms > ?2",
    key,
    nowMs,
  );
  return rows.length > 0;
}

function safeMultiply(a, b, label) {
  const product = a * b;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError(`${label} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return product;
}

function safeAdd(a, b, label) {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new RangeError(`${label} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return sum;
}

/**
 * Creates a SQLite Durable Object alarm scheduler multiplexing multiple recurring and one-shot
 * jobs onto a single active Durable Object alarm with CFG-7 cadence and budget guards,
 * idempotency keys, exponential backoff retries, and reschedule-on-complete semantics.
 */
export function createDoAlarmScheduler(storage, options = {}) {
  assertStorageShape(storage);
  assertPlainObject(options, 'options');

  const minIntervalMs = assertPositiveSafeInteger(
    options.minIntervalMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.minIntervalMs,
    'options.minIntervalMs',
  );
  const maxWallTimeMs = assertPositiveSafeInteger(
    options.maxWallTimeMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxWallTimeMs,
    'options.maxWallTimeMs',
  );
  const defaultMaxRetries = assertNonNegativeSafeInteger(
    options.maxRetries ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxRetries,
    'options.maxRetries',
  );
  const defaultBaseBackoffMs = assertPositiveSafeInteger(
    options.baseBackoffMs ?? Math.max(minIntervalMs, DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.baseBackoffMs),
    'options.baseBackoffMs',
  );
  const defaultMaxBackoffMs = assertPositiveSafeInteger(
    options.maxBackoffMs ?? Math.max(defaultBaseBackoffMs, DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxBackoffMs),
    'options.maxBackoffMs',
  );
  if (defaultMaxBackoffMs < minIntervalMs) {
    throw new RangeError('options.maxBackoffMs must be greater than or equal to options.minIntervalMs');
  }
  const leaseMs = assertPositiveSafeInteger(
    options.leaseMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.leaseMs,
    'options.leaseMs',
  );
  const idempotencyTtlMs = assertPositiveSafeInteger(
    options.idempotencyTtlMs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.idempotencyTtlMs,
    'options.idempotencyTtlMs',
  );
  const maxJobsPerAlarm = assertPositiveSafeInteger(
    options.maxJobsPerAlarm ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxJobsPerAlarm,
    'options.maxJobsPerAlarm',
  );
  const maxPayloadBytes = assertPositiveSafeInteger(
    options.maxPayloadBytes ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxPayloadBytes,
    'options.maxPayloadBytes',
  );
  const maxJobs = assertPositiveSafeInteger(
    options.maxJobs ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.maxJobs,
    'options.maxJobs',
  );
  const activeObjects = assertPositiveSafeInteger(
    options.activeObjects ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.activeObjects,
    'options.activeObjects',
  );
  const onMaxRetries = options.onMaxRetries ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.onMaxRetries;
  if (!MAX_RETRY_MODES.has(onMaxRetries)) {
    throw new RangeError('options.onMaxRetries must be "dead_letter" or "reschedule"');
  }
  const nowFn = options.now ?? (() => Date.now());
  if (typeof nowFn !== 'function') {
    throw new TypeError('options.now must be a function returning epoch milliseconds');
  }
  const defaultHandlers = options.handlers ?? null;
  if (defaultHandlers !== null && (typeof defaultHandlers !== 'object' || Array.isArray(defaultHandlers))) {
    throw new TypeError('options.handlers must be a plain object mapping jobId to handler');
  }
  const onJobError = options.onJobError ?? null;
  if (onJobError !== null && typeof onJobError !== 'function') {
    throw new TypeError('options.onJobError must be a function');
  }

  const budgetInput = options.budget ?? {};
  assertPlainObject(budgetInput, 'options.budget');
  const budgetMode = budgetInput.mode ?? 'sql';
  if (!BUDGET_MODES.has(budgetMode)) {
    throw new RangeError('options.budget.mode must be "sql", "d1", or "none"');
  }
  if (
    budgetMode === 'd1'
    && (!budgetInput.db || typeof budgetInput.db.prepare !== 'function' || typeof budgetInput.db.batch !== 'function')
  ) {
    throw new TypeError('options.budget.db (with prepare and batch) is required when options.budget.mode is "d1"');
  }
  const perObjectStorageBytesCap = assertNonNegativeSafeInteger(
    budgetInput.perObjectStorageBytesCap ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.perObjectStorageBytesCap,
    'options.budget.perObjectStorageBytesCap',
  );
  const otherObjectsStoredBytes = budgetInput.otherObjectsStoredBytes === undefined
    ? undefined
    : assertNonNegativeSafeInteger(
        budgetInput.otherObjectsStoredBytes,
        'options.budget.otherObjectsStoredBytes',
      );
  const ledgerPageHeadroomBytes = budgetInput.ledgerPageHeadroomBytes === undefined
    ? undefined
    : assertNonNegativeSafeInteger(
        budgetInput.ledgerPageHeadroomBytes,
        'options.budget.ledgerPageHeadroomBytes',
      );
  const estimatedDurationMsPerAlarm = assertNonNegativeSafeInteger(
    budgetInput.estimatedDurationMsPerAlarm ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.estimatedDurationMsPerAlarm,
    'options.budget.estimatedDurationMsPerAlarm',
  );
  const estimatedSqlRowsReadPerAlarm = assertNonNegativeSafeInteger(
    budgetInput.estimatedSqlRowsReadPerAlarm ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.estimatedSqlRowsReadPerAlarm,
    'options.budget.estimatedSqlRowsReadPerAlarm',
  );
  const estimatedSqlRowsWrittenPerAlarm = assertNonNegativeSafeInteger(
    budgetInput.estimatedSqlRowsWrittenPerAlarm ?? DEFAULT_DO_ALARM_SCHEDULER_OPTIONS.estimatedSqlRowsWrittenPerAlarm,
    'options.budget.estimatedSqlRowsWrittenPerAlarm',
  );
  const memoryMb = budgetInput.memoryMb;
  const budgetCaps = budgetInput.caps;

  function readNowMs() {
    const value = nowFn();
    return assertNonNegativeSafeInteger(value, 'now()');
  }

  function init() {
    ensureDoAlarmSchedulerSchema(storage);
    if (budgetMode === 'sql') {
      ensureDurableObjectSpendCountersTable(storage);
    }
  }

  async function syncAlarm(syncOpts = {}) {
    assertPlainObject(syncOpts, 'options');
    const force = syncOpts.force === true;
    const earliest = readNextAlarmCandidate(storage.sql);
    if (earliest === null) {
      await storage.deleteAlarm();
      return { nextAlarmAtMs: null, action: 'deleted' };
    }
    if (!force) {
      const current = await storage.getAlarm();
      if (current === earliest) {
        return { nextAlarmAtMs: earliest, action: 'unchanged' };
      }
    }
    await storage.setAlarm(earliest);
    return { nextAlarmAtMs: earliest, action: 'set' };
  }

  async function scheduleJob(input) {
    assertPlainObject(input, 'input');
    const idCheck = validateAlarmJobId(input.jobId);
    if (!idCheck.valid) {
      return {
        ok: false,
        status: 400,
        reason: idCheck.reason,
        error: `Invalid alarm jobId (${idCheck.reason}).`,
      };
    }

    const intervalMs = assertPositiveSafeInteger(input.intervalMs, 'input.intervalMs');
    const oneShot = input.oneShot === true;
    const maxRetries = assertNonNegativeSafeInteger(
      input.maxRetries ?? defaultMaxRetries,
      'input.maxRetries',
    );
    const baseBackoffMs = assertPositiveSafeInteger(
      input.baseBackoffMs ?? Math.max(minIntervalMs, defaultBaseBackoffMs),
      'input.baseBackoffMs',
    );
    const maxBackoffMs = assertPositiveSafeInteger(
      input.maxBackoffMs ?? Math.max(baseBackoffMs, defaultMaxBackoffMs),
      'input.maxBackoffMs',
    );
    if (maxBackoffMs < minIntervalMs) {
      throw new RangeError('input.maxBackoffMs must be greater than or equal to minIntervalMs');
    }
    const payloadJson = serializePayload(input.payload, maxPayloadBytes);
    const hasCustomKey = input.idempotencyKey !== undefined && input.idempotencyKey !== null;
    const nowMs = readNowMs();

    let nextRunAtMs;
    if (input.startAtMs !== undefined) {
      if (input.initialDelayMs !== undefined) {
        throw new RangeError('Provide either startAtMs or initialDelayMs, not both');
      }
      nextRunAtMs = assertNonNegativeSafeInteger(input.startAtMs, 'input.startAtMs');
    } else if (input.initialDelayMs !== undefined) {
      const delay = assertNonNegativeSafeInteger(input.initialDelayMs, 'input.initialDelayMs');
      nextRunAtMs = safeAdd(nowMs, delay, 'nowMs + initialDelayMs');
    } else {
      nextRunAtMs = safeAdd(nowMs, intervalMs, 'nowMs + intervalMs');
    }

    const customIdempotencyKey = hasCustomKey
      ? buildAlarmIdempotencyKey(idCheck.jobId, nextRunAtMs, input.idempotencyKey)
      : null;

    const jobActiveObjects = assertPositiveSafeInteger(
      input.activeObjects ?? activeObjects,
      'input.activeObjects',
    );
    const jobDurationMs = assertNonNegativeSafeInteger(
      input.estimatedDurationMsPerAlarm ?? estimatedDurationMsPerAlarm,
      'input.estimatedDurationMsPerAlarm',
    );
    const jobRowsRead = assertNonNegativeSafeInteger(
      input.estimatedSqlRowsReadPerAlarm ?? estimatedSqlRowsReadPerAlarm,
      'input.estimatedSqlRowsReadPerAlarm',
    );
    const jobRowsWritten = assertNonNegativeSafeInteger(
      input.estimatedSqlRowsWrittenPerAlarm ?? estimatedSqlRowsWrittenPerAlarm,
      'input.estimatedSqlRowsWrittenPerAlarm',
    );

    let cadence;
    if (oneShot) {
      const daily = evaluateDurableObjectDailyGuard({
        usedRequests: 0,
        requestedRequests: 1,
        usedGbSeconds: 0,
        requestedGbSeconds: estimateDurableObjectGbSeconds({
          durationMs: jobDurationMs,
          ...(memoryMb !== undefined ? { memoryMb } : {}),
        }),
        usedSqlRowsRead: 0,
        requestedSqlRowsRead: jobRowsRead,
        usedSqlRowsWritten: 0,
        requestedSqlRowsWritten: jobRowsWritten,
        ...(budgetCaps !== undefined ? { caps: budgetCaps } : {}),
        now: new Date(nowMs),
      });
      const breachedMetrics = [];
      if (jobDurationMs > maxWallTimeMs) breachedMetrics.push('alarm_wall_time');
      if (intervalMs < minIntervalMs) breachedMetrics.push('alarm_interval');
      for (const metric of daily.breachedMetrics) {
        breachedMetrics.push(metric);
      }
      const allowed = breachedMetrics.length === 0;
      cadence = {
        allowed,
        status: allowed ? 200 : 429,
        breachedMetric: breachedMetrics[0] ?? null,
        breachedMetrics,
        projectedAlarmsRemainingToday: 1,
        projectedAlarmsPerDay: 1,
        remaining: daily.remaining,
        retryAfterSeconds: allowed ? 0 : daily.retryAfterSeconds,
      };
    } else {
      cadence = canScheduleAlarm({
        intervalMs,
        activeObjects: jobActiveObjects,
        estimatedDurationMsPerAlarm: jobDurationMs,
        estimatedSqlRowsReadPerAlarm: jobRowsRead,
        estimatedSqlRowsWrittenPerAlarm: jobRowsWritten,
        ...(memoryMb !== undefined ? { memoryMb } : {}),
        minIntervalMs,
        maxWallTimeMs,
        ...(budgetCaps !== undefined ? { caps: budgetCaps } : {}),
        now: new Date(nowMs),
      });
    }

    if (!cadence.allowed) {
      return {
        ok: false,
        status: 429,
        reason: 'cadence_rejected',
        breachedMetric: cadence.breachedMetric,
        retryAfterSeconds: cadence.retryAfterSeconds,
        decision: cadence,
      };
    }

    init();

    const txResult = storage.transactionSync(() => {
      if (customIdempotencyKey !== null && hasActiveIdempotency(storage.sql, customIdempotencyKey, nowMs)) {
        return { kind: 'deduplicated' };
      }
      const existing = normalizeJobRowKeyed(storage.sql, idCheck.jobId);
      if (!existing) {
        const countRows = queryRows(storage.sql, 'SELECT COUNT(*) AS cnt FROM do_alarm_jobs');
        let currentCount = Number(countRows[0]?.cnt ?? 0);
        if (currentCount >= maxJobs) {
          const needed = currentCount - maxJobs + 1;
          storage.sql.exec(
            `DELETE FROM do_alarm_jobs WHERE job_id IN (
              SELECT job_id FROM do_alarm_jobs
              WHERE one_shot = 1 AND enabled = 0 AND status = 'completed'
              ORDER BY updated_at_ms ASC
              LIMIT ?1
            )`,
            needed,
          );
          const recountRows = queryRows(storage.sql, 'SELECT COUNT(*) AS cnt FROM do_alarm_jobs');
          currentCount = Number(recountRows[0]?.cnt ?? 0);
        }
        if (currentCount >= maxJobs) {
          return { kind: 'max_jobs' };
        }
      }

      storage.sql.exec(
        `INSERT INTO do_alarm_jobs (
          job_id, interval_ms, next_run_at_ms, occurrence_scheduled_at_ms, payload_json, enabled, one_shot,
          status, attempts, max_retries, base_backoff_ms, max_backoff_ms,
          estimated_duration_ms, estimated_sql_rows_read, estimated_sql_rows_written,
          custom_idempotency_key, last_run_at_ms, last_completed_at_ms,
          last_idempotency_key, last_error, active_run_key, active_idempotency_key,
          lease_expires_at_ms, created_at_ms, updated_at_ms
        ) VALUES (?1, ?2, ?3, ?3, ?4, 1, ?5, 'scheduled', 0, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?13, ?13)
        ON CONFLICT(job_id) DO UPDATE SET
          interval_ms = excluded.interval_ms,
          next_run_at_ms = excluded.next_run_at_ms,
          occurrence_scheduled_at_ms = excluded.occurrence_scheduled_at_ms,
          payload_json = excluded.payload_json,
          enabled = 1,
          one_shot = excluded.one_shot,
          status = 'scheduled',
          attempts = 0,
          max_retries = excluded.max_retries,
          base_backoff_ms = excluded.base_backoff_ms,
          max_backoff_ms = excluded.max_backoff_ms,
          estimated_duration_ms = excluded.estimated_duration_ms,
          estimated_sql_rows_read = excluded.estimated_sql_rows_read,
          estimated_sql_rows_written = excluded.estimated_sql_rows_written,
          custom_idempotency_key = excluded.custom_idempotency_key,
          last_error = NULL,
          active_run_key = NULL,
          active_idempotency_key = NULL,
          lease_expires_at_ms = NULL,
          updated_at_ms = excluded.updated_at_ms`,
        idCheck.jobId,
        intervalMs,
        nextRunAtMs,
        payloadJson,
        oneShot ? 1 : 0,
        maxRetries,
        baseBackoffMs,
        maxBackoffMs,
        jobDurationMs,
        jobRowsRead,
        jobRowsWritten,
        customIdempotencyKey,
        nowMs,
      );

      return { kind: 'scheduled', job: normalizeJobRowKeyed(storage.sql, idCheck.jobId) };
    });

    if (txResult.kind === 'max_jobs') {
      return {
        ok: false,
        status: 429,
        reason: 'max_jobs_exceeded',
        error: `Maximum scheduled jobs (${maxJobs}) reached.`,
      };
    }

    const sync = await syncAlarm();
    if (txResult.kind === 'deduplicated') {
      return {
        ok: true,
        deduplicated: true,
        job: null,
        nextAlarmAtMs: sync.nextAlarmAtMs,
        alarmAction: sync.action,
        cadence,
      };
    }

    return {
      ok: true,
      deduplicated: false,
      job: txResult.job,
      nextAlarmAtMs: sync.nextAlarmAtMs,
      alarmAction: sync.action,
      cadence,
    };
  }

  async function cancelJob(jobId) {
    const idCheck = validateAlarmJobId(jobId);
    if (!idCheck.valid) {
      return {
        ok: false,
        status: 400,
        reason: idCheck.reason,
        error: `Invalid alarm jobId (${idCheck.reason}).`,
      };
    }
    init();

    const txResult = storage.transactionSync(() => {
      const deleted = queryRows(
        storage.sql,
        'DELETE FROM do_alarm_jobs WHERE job_id = ?1 RETURNING job_id',
        idCheck.jobId,
      );
      const remaining = queryRows(
        storage.sql,
        "SELECT COUNT(*) AS cnt FROM do_alarm_jobs WHERE enabled = 1 AND status != 'dead_letter'",
      );
      return {
        cancelled: deleted.length > 0,
        remainingJobs: Number(remaining[0]?.cnt ?? 0),
      };
    });

    const sync = await syncAlarm();
    return {
      ok: true,
      cancelled: txResult.cancelled,
      remainingJobs: txResult.remainingJobs,
      nextAlarmAtMs: sync.nextAlarmAtMs,
      alarmAction: sync.action,
    };
  }

  async function pauseJob(jobId) {
    const idCheck = validateAlarmJobId(jobId);
    if (!idCheck.valid) {
      return {
        ok: false,
        status: 400,
        reason: idCheck.reason,
        error: `Invalid alarm jobId (${idCheck.reason}).`,
      };
    }
    init();
    const nowMs = readNowMs();

    const job = storage.transactionSync(() => {
      const existing = normalizeJobRowKeyed(storage.sql, idCheck.jobId);
      if (!existing) return null;
      storage.sql.exec(
        'UPDATE do_alarm_jobs SET enabled = 0, active_run_key = NULL, active_idempotency_key = NULL, lease_expires_at_ms = NULL, updated_at_ms = ?2 WHERE job_id = ?1',
        idCheck.jobId,
        nowMs,
      );
      return normalizeJobRowKeyed(storage.sql, idCheck.jobId);
    });

    if (!job) {
      return { ok: false, status: 404, reason: 'not_found', error: `Alarm job "${idCheck.jobId}" not found.` };
    }

    const sync = await syncAlarm();
    return {
      ok: true,
      job,
      nextAlarmAtMs: sync.nextAlarmAtMs,
      alarmAction: sync.action,
    };
  }

  async function resumeJob(jobId, resumeOpts = {}) {
    assertPlainObject(resumeOpts, 'options');
    const idCheck = validateAlarmJobId(jobId);
    if (!idCheck.valid) {
      return {
        ok: false,
        status: 400,
        reason: idCheck.reason,
        error: `Invalid alarm jobId (${idCheck.reason}).`,
      };
    }
    init();
    const nowMs = readNowMs();

    const job = storage.transactionSync(() => {
      const existing = normalizeJobRowKeyed(storage.sql, idCheck.jobId);
      if (!existing) return null;
      const shouldReset = existing.status === 'dead_letter' || resumeOpts.resetRetries !== false;
      const nextAttempts = shouldReset ? 0 : existing.attempts;
      const nextStatus = shouldReset ? 'scheduled' : existing.status;
      const nextError = shouldReset ? null : existing.lastError;
      let nextRunAtMs;
      if (resumeOpts.nextRunAtMs !== undefined) {
        nextRunAtMs = assertNonNegativeSafeInteger(resumeOpts.nextRunAtMs, 'options.nextRunAtMs');
      } else if (resumeOpts.runImmediately === true) {
        nextRunAtMs = nowMs;
      } else {
        nextRunAtMs = existing.nextRunAtMs <= nowMs
          ? safeAdd(nowMs, existing.intervalMs, 'nowMs + intervalMs')
          : existing.nextRunAtMs;
      }

      storage.sql.exec(
        `UPDATE do_alarm_jobs SET
          enabled = 1,
          status = ?2,
          attempts = ?3,
          last_error = ?4,
          next_run_at_ms = ?5,
          occurrence_scheduled_at_ms = ?5,
          active_run_key = NULL,
          active_idempotency_key = NULL,
          lease_expires_at_ms = NULL,
          updated_at_ms = ?6
        WHERE job_id = ?1`,
        idCheck.jobId,
        nextStatus,
        nextAttempts,
        nextError,
        nextRunAtMs,
        nowMs,
      );
      return normalizeJobRowKeyed(storage.sql, idCheck.jobId);
    });

    if (!job) {
      return { ok: false, status: 404, reason: 'not_found', error: `Alarm job "${idCheck.jobId}" not found.` };
    }

    const sync = await syncAlarm();
    return {
      ok: true,
      job,
      nextAlarmAtMs: sync.nextAlarmAtMs,
      alarmAction: sync.action,
    };
  }

  function getJob(jobId) {
    const idCheck = validateAlarmJobId(jobId);
    if (!idCheck.valid) return null;
    init();
    return normalizeJobRowKeyed(storage.sql, idCheck.jobId);
  }

  function listJobs(listOpts = {}) {
    assertPlainObject(listOpts, 'options');
    init();
    if (listOpts.enabledOnly === true) {
      return queryRows(
        storage.sql,
        "SELECT * FROM do_alarm_jobs WHERE enabled = 1 AND status != 'dead_letter' ORDER BY next_run_at_ms ASC, job_id ASC",
      ).map(mapJobRow);
    }
    if (typeof listOpts.status === 'string' && listOpts.status.length > 0) {
      return queryRows(
        storage.sql,
        'SELECT * FROM do_alarm_jobs WHERE status = ?1 ORDER BY next_run_at_ms ASC, job_id ASC',
        listOpts.status,
      ).map(mapJobRow);
    }
    return queryRows(
      storage.sql,
      'SELECT * FROM do_alarm_jobs ORDER BY next_run_at_ms ASC, job_id ASC',
    ).map(mapJobRow);
  }

  function hasCompletedIdempotencyKey(key) {
    if (typeof key !== 'string' || key.length === 0) return false;
    init();
    return hasActiveIdempotency(storage.sql, key, readNowMs());
  }

  function resolveHandler(handlersOrCallback, jobId) {
    if (typeof handlersOrCallback === 'function') {
      return handlersOrCallback;
    }
    if (handlersOrCallback && typeof handlersOrCallback === 'object') {
      if (Object.hasOwn(handlersOrCallback, jobId) && typeof handlersOrCallback[jobId] === 'function') {
        return handlersOrCallback[jobId];
      }
    }
    if (defaultHandlers && Object.hasOwn(defaultHandlers, jobId) && typeof defaultHandlers[jobId] === 'function') {
      return defaultHandlers[jobId];
    }
    if (
      handlersOrCallback
      && typeof handlersOrCallback === 'object'
      && Object.hasOwn(handlersOrCallback, '*')
      && typeof handlersOrCallback['*'] === 'function'
    ) {
      return handlersOrCallback['*'];
    }
    if (defaultHandlers && Object.hasOwn(defaultHandlers, '*') && typeof defaultHandlers['*'] === 'function') {
      return defaultHandlers['*'];
    }
    return null;
  }

  async function handleAlarm(handlersOrCallback, alarmInfo) {
    const alarmStartedAtMs = readNowMs();
    if (!hasTable(storage.sql, 'do_alarm_jobs')) {
      if (budgetMode === 'sql') {
        const headroomBytes = ledgerPageHeadroomBytes ?? DURABLE_OBJECT_SQL_LEDGER_PAGE_HEADROOM_BYTES;
        const dbSizeBytes = readDatabaseSizeBytes(storage.sql);
        const projectedObjectBytes = safeAdd(dbSizeBytes, headroomBytes, 'databaseSizeBytes + ledgerPageHeadroomBytes');
        const accountGuard = evaluateDurableObjectStorageGuard({
          accountStoredBytes: safeAdd(otherObjectsStoredBytes ?? 0, dbSizeBytes, 'otherObjectsStoredBytes + databaseSizeBytes'),
          requestedBytes: headroomBytes,
          ...(budgetCaps?.storageBytesCap !== undefined ? { storageBytesCap: budgetCaps.storageBytesCap } : {}),
          now: new Date(alarmStartedAtMs),
        });
        if (projectedObjectBytes > perObjectStorageBytesCap || !accountGuard.allowed) {
          const retryAfterSeconds = accountGuard.allowed ? 86_400 : accountGuard.retryAfterSeconds;
          const retryWaitMs = Math.max(
            safeMultiply(retryAfterSeconds, 1_000, 'retryAfterMs'),
            minIntervalMs,
          );
          const deferAtMs = safeAdd(alarmStartedAtMs, retryWaitMs, 'deferAtMs');
          await storage.setAlarm(deferAtMs);
          return {
            ok: false,
            status: 429,
            reason: 'budget_exceeded',
            breachedMetric: 'storage_bytes',
            retryAfterSeconds,
            executed: [],
            skipped: [],
            failed: [],
            nextAlarmAtMs: deferAtMs,
            alarmAction: 'deferred',
          };
        }
      }
      await storage.deleteAlarm();
      return {
        ok: true,
        status: 200,
        executed: [],
        skipped: [],
        failed: [],
        nextAlarmAtMs: null,
        alarmAction: 'deleted',
      };
    }

    const dueJobs = queryRows(
      storage.sql,
      `SELECT * FROM do_alarm_jobs
       WHERE enabled = 1 AND status != 'dead_letter' AND next_run_at_ms <= ?1
       ORDER BY next_run_at_ms ASC, job_id ASC
       LIMIT ?2`,
      alarmStartedAtMs,
      maxJobsPerAlarm,
    ).map(mapJobRow);

    if (dueJobs.length === 0) {
      const sync = await syncAlarm({ force: false });
      return {
        ok: true,
        status: 200,
        executed: [],
        skipped: [],
        failed: [],
        nextAlarmAtMs: sync.nextAlarmAtMs,
        alarmAction: sync.action,
      };
    }

    const executed = [];
    const skipped = [];
    const failed = [];
    const isRetry = Boolean(alarmInfo?.isRetry);
    const deadlineAtMs = safeAdd(alarmStartedAtMs, maxWallTimeMs, 'deadlineAtMs');
    let reservedFirstAlarm = false;

    for (let idx = 0; idx < dueJobs.length; idx += 1) {
      const snapshot = dueJobs[idx];
      const checkTimeMs = readNowMs();
      const remainingWallMs = maxWallTimeMs - (checkTimeMs - alarmStartedAtMs);
      const jobDurationMs = snapshot.estimatedDurationMs ?? estimatedDurationMsPerAlarm;
      const jobRowsRead = snapshot.estimatedSqlRowsRead ?? estimatedSqlRowsReadPerAlarm;
      const jobRowsWritten = snapshot.estimatedSqlRowsWritten ?? estimatedSqlRowsWrittenPerAlarm;

      if (remainingWallMs <= 0 || (executed.length + failed.length > 0 && jobDurationMs > remainingWallMs)) {
        break;
      }

      if (budgetMode !== 'none') {
        const budgetDate = new Date(checkTimeMs);
        let reservation;
        if (budgetMode === 'sql') {
          reservation = reserveDurableObjectSqlBudget(storage, {
            requests: reservedFirstAlarm ? 0 : 1,
            alarms: reservedFirstAlarm ? 0 : 1,
            durationMs: jobDurationMs,
            ...(memoryMb !== undefined ? { memoryMb } : {}),
            sqlRowsRead: jobRowsRead,
            sqlRowsWritten: jobRowsWritten,
            perObjectStorageBytesCap,
            ...(otherObjectsStoredBytes !== undefined ? { otherObjectsStoredBytes } : {}),
            ...(ledgerPageHeadroomBytes !== undefined ? { ledgerPageHeadroomBytes } : {}),
            ...(budgetCaps !== undefined ? { caps: budgetCaps } : {}),
            now: budgetDate,
          });
        } else {
          reservation = await reserveDurableObjectD1Budget(budgetInput.db, {
            requests: reservedFirstAlarm ? 0 : 1,
            alarms: reservedFirstAlarm ? 0 : 1,
            durationMs: jobDurationMs,
            ...(memoryMb !== undefined ? { memoryMb } : {}),
            sqlRowsRead: jobRowsRead,
            sqlRowsWritten: jobRowsWritten,
            ...(budgetCaps !== undefined ? { caps: budgetCaps } : {}),
            now: budgetDate,
          });
        }

        if (!reservation.allowed) {
          for (let rem = idx; rem < dueJobs.length; rem += 1) {
            skipped.push({ jobId: dueJobs[rem].jobId, reason: 'budget_exceeded' });
          }
          const retryWaitMs = Math.max(
            safeMultiply(reservation.retryAfterSeconds ?? 0, 1_000, 'retryAfterMs'),
            minIntervalMs,
          );
          const deferAtMs = safeAdd(alarmStartedAtMs, retryWaitMs, 'deferAtMs');
          await storage.setAlarm(deferAtMs);
          return {
            ok: false,
            status: 429,
            reason: 'budget_exceeded',
            breachedMetric: reservation.breachedMetric ?? null,
            retryAfterSeconds: reservation.retryAfterSeconds,
            decision: reservation,
            executed,
            skipped,
            failed,
            nextAlarmAtMs: deferAtMs,
            alarmAction: 'deferred',
          };
        }
        reservedFirstAlarm = true;
      }

      const claimOutcome = storage.transactionSync(() => {
        storage.sql.exec('DELETE FROM do_alarm_idempotency WHERE expires_at_ms <= ?1', checkTimeMs);
        const row = normalizeJobRowKeyed(storage.sql, snapshot.jobId);
        if (!row || !row.enabled || row.status === 'dead_letter' || row.nextRunAtMs > checkTimeMs) {
          return { claim: 'gone' };
        }
        const occurrenceScheduledAtMs = row.occurrenceScheduledAtMs ?? row.nextRunAtMs;
        const idempotencyKey = buildAlarmIdempotencyKey(
          row.jobId,
          occurrenceScheduledAtMs,
          row.customIdempotencyKey ?? undefined,
        );
        if (hasActiveIdempotency(storage.sql, idempotencyKey, checkTimeMs)) {
          if (row.oneShot) {
            storage.sql.exec(
              `UPDATE do_alarm_jobs SET
                enabled = 0, status = 'completed', custom_idempotency_key = NULL,
                active_run_key = NULL, active_idempotency_key = NULL, lease_expires_at_ms = NULL, updated_at_ms = ?2
              WHERE job_id = ?1`,
              row.jobId,
              checkTimeMs,
            );
          } else {
            const nextAdvanceMs = safeAdd(checkTimeMs, row.intervalMs, 'checkTimeMs + intervalMs');
            storage.sql.exec(
              `UPDATE do_alarm_jobs SET
                next_run_at_ms = ?2, occurrence_scheduled_at_ms = ?2, status = 'scheduled',
                custom_idempotency_key = NULL, active_run_key = NULL,
                active_idempotency_key = NULL, lease_expires_at_ms = NULL, updated_at_ms = ?3
              WHERE job_id = ?1`,
              row.jobId,
              nextAdvanceMs,
              checkTimeMs,
            );
          }
          return { claim: 'duplicate', job: row, idempotencyKey };
        }
        if (
          row.status === 'running'
          && row.activeIdempotencyKey === idempotencyKey
          && row.leaseExpiresAtMs !== null
          && row.leaseExpiresAtMs > checkTimeMs
          && !isRetry
        ) {
          return { claim: 'in_flight', job: row, idempotencyKey };
        }

        const leaseToken = crypto.randomUUID();
        storage.sql.exec(
          `UPDATE do_alarm_jobs SET
            status = 'running',
            active_run_key = ?2,
            active_idempotency_key = ?3,
            lease_expires_at_ms = ?4,
            last_run_at_ms = ?5,
            updated_at_ms = ?5
          WHERE job_id = ?1`,
          row.jobId,
          leaseToken,
          idempotencyKey,
          safeAdd(checkTimeMs, leaseMs, 'checkTimeMs + leaseMs'),
          checkTimeMs,
        );
        return { claim: 'claimed', job: row, idempotencyKey, leaseToken, occurrenceScheduledAtMs };
      });

      if (claimOutcome.claim === 'gone') {
        continue;
      }
      if (claimOutcome.claim === 'duplicate') {
        skipped.push({
          jobId: claimOutcome.job.jobId,
          idempotencyKey: claimOutcome.idempotencyKey,
          reason: 'duplicate_idempotency_key',
        });
        continue;
      }
      if (claimOutcome.claim === 'in_flight') {
        skipped.push({
          jobId: claimOutcome.job.jobId,
          idempotencyKey: claimOutcome.idempotencyKey,
          reason: 'in_flight_duplicate',
        });
        continue;
      }

      const { job, idempotencyKey, leaseToken, occurrenceScheduledAtMs } = claimOutcome;
      const handler = resolveHandler(handlersOrCallback, job.jobId);
      const startedAtMs = readNowMs();

      try {
        if (typeof handler !== 'function') {
          throw new Error(`No handler registered for alarm job "${job.jobId}"`);
        }
        const result = await handler({
          jobId: job.jobId,
          payload: job.payload,
          idempotencyKey,
          scheduledForMs: occurrenceScheduledAtMs,
          startedAtMs,
          deadlineAtMs,
          remainingWallMs: Math.max(0, deadlineAtMs - startedAtMs),
          attempt: job.attempts + 1,
          maxRetries: job.maxRetries,
          alarmInfo: alarmInfo ?? null,
        });

        const completedAtMs = readNowMs();
        const nextRunAtMs = job.oneShot
          ? null
          : safeAdd(completedAtMs, job.intervalMs, 'completedAtMs + intervalMs');
        const expiresAtMs = safeAdd(completedAtMs, idempotencyTtlMs, 'completedAtMs + idempotencyTtlMs');

        const committed = storage.transactionSync(() => {
          const updated = job.oneShot
            ? queryRows(
                storage.sql,
                `UPDATE do_alarm_jobs SET
                  enabled = 0,
                  status = 'completed',
                  attempts = 0,
                  custom_idempotency_key = NULL,
                  last_completed_at_ms = ?2,
                  last_idempotency_key = ?3,
                  last_error = NULL,
                  active_run_key = NULL,
                  active_idempotency_key = NULL,
                  lease_expires_at_ms = NULL,
                  updated_at_ms = ?2
                WHERE job_id = ?1 AND active_run_key = ?4
                RETURNING job_id`,
                job.jobId,
                completedAtMs,
                idempotencyKey,
                leaseToken,
              )
            : queryRows(
                storage.sql,
                `UPDATE do_alarm_jobs SET
                  status = 'scheduled',
                  attempts = 0,
                  next_run_at_ms = ?4,
                  occurrence_scheduled_at_ms = ?4,
                  custom_idempotency_key = NULL,
                  last_completed_at_ms = ?2,
                  last_idempotency_key = ?3,
                  last_error = NULL,
                  active_run_key = NULL,
                  active_idempotency_key = NULL,
                  lease_expires_at_ms = NULL,
                  updated_at_ms = ?2
                WHERE job_id = ?1 AND active_run_key = ?5
                RETURNING job_id`,
                job.jobId,
                completedAtMs,
                idempotencyKey,
                nextRunAtMs,
                leaseToken,
              );

          if (updated.length > 0) {
            storage.sql.exec(
              `INSERT INTO do_alarm_idempotency (
                idempotency_key, job_id, scheduled_for_ms, status, completed_at_ms, expires_at_ms
              ) VALUES (?1, ?2, ?3, 'completed', ?4, ?5)
              ON CONFLICT(idempotency_key) DO UPDATE SET
                status = 'completed',
                completed_at_ms = excluded.completed_at_ms,
                expires_at_ms = excluded.expires_at_ms`,
              idempotencyKey,
              job.jobId,
              occurrenceScheduledAtMs,
              completedAtMs,
              expiresAtMs,
            );
            return true;
          }
          return false;
        });

        if (committed) {
          executed.push({
            jobId: job.jobId,
            idempotencyKey,
            completedAtMs,
            nextRunAtMs,
            result,
          });
        } else {
          skipped.push({
            jobId: job.jobId,
            idempotencyKey,
            reason: 'in_flight_duplicate',
          });
        }
      } catch (err) {
        const failedAtMs = readNowMs();
        const nextAttempts = job.attempts + 1;
        const safeError = scrubErrorMessage(err);
        let deadLettered = false;
        let nextStatus;
        let nextEnabled;
        let nextAttemptsToStore;
        let nextRunAtMs;
        let backoffMs = null;

        let nextOccurrenceScheduledAtMs = occurrenceScheduledAtMs;

        if (nextAttempts > job.maxRetries) {
          if (onMaxRetries === 'reschedule' && !job.oneShot) {
            deadLettered = false;
            nextStatus = 'scheduled';
            nextEnabled = 1;
            nextAttemptsToStore = 0;
            nextRunAtMs = safeAdd(failedAtMs, job.intervalMs, 'failedAtMs + intervalMs');
            nextOccurrenceScheduledAtMs = nextRunAtMs;
          } else {
            deadLettered = true;
            nextStatus = 'dead_letter';
            nextEnabled = 0;
            nextAttemptsToStore = nextAttempts;
            nextRunAtMs = job.nextRunAtMs;
          }
        } else {
          deadLettered = false;
          backoffMs = computeAlarmRetryBackoffMs(nextAttempts, {
            baseBackoffMs: job.baseBackoffMs,
            maxBackoffMs: job.maxBackoffMs,
            minBackoffMs: minIntervalMs,
          });
          nextStatus = 'retrying';
          nextEnabled = 1;
          nextAttemptsToStore = nextAttempts;
          nextRunAtMs = safeAdd(failedAtMs, backoffMs, 'failedAtMs + backoffMs');
        }

        const recordedFailure = storage.transactionSync(() => {
          const updated = queryRows(
            storage.sql,
            `UPDATE do_alarm_jobs SET
              enabled = ?2,
              status = ?3,
              attempts = ?4,
              next_run_at_ms = ?5,
              occurrence_scheduled_at_ms = ?9,
              last_error = ?6,
              active_run_key = NULL,
              active_idempotency_key = NULL,
              lease_expires_at_ms = NULL,
              updated_at_ms = ?7
            WHERE job_id = ?1 AND active_run_key = ?8
            RETURNING job_id`,
            job.jobId,
            nextEnabled,
            nextStatus,
            nextAttemptsToStore,
            nextRunAtMs,
            safeError,
            failedAtMs,
            leaseToken,
            nextOccurrenceScheduledAtMs,
          );
          return updated.length > 0;
        });

        if (recordedFailure) {
          const failureRecord = {
            jobId: job.jobId,
            idempotencyKey,
            attempt: nextAttempts,
            maxRetries: job.maxRetries,
            backoffMs,
            nextRetryAtMs: deadLettered ? null : nextRunAtMs,
            deadLettered,
            error: safeError,
          };
          failed.push(failureRecord);

          if (onJobError) {
            try {
              onJobError(err, failureRecord);
            } catch {
              // Do not let error observer interrupt remaining scheduled jobs.
            }
          }
        } else {
          skipped.push({
            jobId: job.jobId,
            idempotencyKey,
            reason: 'in_flight_duplicate',
          });
        }
      }
    }

    const sync = await syncAlarm({ force: true });
    return {
      ok: failed.length === 0,
      status: failed.length === 0 ? 200 : 500,
      executed,
      skipped,
      failed,
      nextAlarmAtMs: sync.nextAlarmAtMs,
      alarmAction: sync.action,
    };
  }

  return Object.freeze({
    init,
    scheduleJob,
    cancelJob,
    pauseJob,
    resumeJob,
    getJob,
    listJobs,
    hasCompletedIdempotencyKey,
    syncAlarm,
    handleAlarm,
  });
}
