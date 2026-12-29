// SPDX-License-Identifier: Apache-2.0
// Conformance suite for the shared SQLite Durable Object alarm scheduler (Zero-Cron Standard).
// Self-contained under conformance/ (never imports tools/ because tools/ is excluded from npm files).

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
  createDoAlarmScheduler,
} from '../packages/worker/alarm-scheduler.mjs';

const DEFAULT_WORKER_DIR = fileURLToPath(new URL('../packages/worker', import.meta.url));

function normalizeAlarmTimeMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isSafeInteger(ms) || ms < 0) {
      throw new RangeError('Alarm Date must represent a non-negative safe integer timestamp');
    }
    return ms;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  throw new RangeError('Alarm scheduledTime must be a Date or non-negative safe integer timestamp');
}

function isQueryWithRows(query) {
  return /^\s*(SELECT|PRAGMA|WITH)\b/i.test(query) || /\bRETURNING\b/i.test(query);
}

/**
 * In-memory SQLite Durable Object storage harness backed by `node:sqlite` (`DatabaseSync`).
 * Supports nested `transactionSync` via SQLite SAVEPOINTs, `databaseSize` inspection,
 * and tracked `getAlarm` / `setAlarm` / `deleteAlarm` calls.
 */
export function createSqliteDoStorageHarness(options = {}) {
  const db = new DatabaseSync(':memory:');
  let currentAlarmMs = null;
  let dbSizeOverride = options.databaseSize;
  let savepointSeq = 0;
  let closed = false;
  const alarmHistory = [];

  function readRealDatabaseSize() {
    const pageCountRow = db.prepare('PRAGMA page_count').get();
    const pageSizeRow = db.prepare('PRAGMA page_size').get();
    const pageCount = Number(pageCountRow?.page_count ?? 0);
    const pageSize = Number(pageSizeRow?.page_size ?? 4096);
    return pageCount * pageSize;
  }

  const sql = {
    exec(query, ...bindings) {
      const stmt = db.prepare(query);
      if (isQueryWithRows(query)) {
        const rows = stmt.all(...bindings);
        return {
          toArray() {
            return rows.map((row) => ({ ...row }));
          },
        };
      }
      stmt.run(...bindings);
      return {
        toArray() {
          return [];
        },
      };
    },
    get databaseSize() {
      if (typeof dbSizeOverride === 'number' && Number.isFinite(dbSizeOverride) && dbSizeOverride >= 0) {
        return dbSizeOverride;
      }
      return readRealDatabaseSize();
    },
    set databaseSize(val) {
      dbSizeOverride = val;
    },
  };

  const storage = {
    sql,
    db,
    transactionSync(closure) {
      savepointSeq += 1;
      const sp = `do_sp_${savepointSeq}`;
      db.exec(`SAVEPOINT ${sp}`);
      try {
        const result = closure();
        db.exec(`RELEASE SAVEPOINT ${sp}`);
        return result;
      } catch (err) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        } finally {
          db.exec(`RELEASE SAVEPOINT ${sp}`);
        }
        throw err;
      }
    },
    async getAlarm() {
      return currentAlarmMs;
    },
    async setAlarm(scheduledTime) {
      const ms = normalizeAlarmTimeMs(scheduledTime);
      currentAlarmMs = ms;
      alarmHistory.push({ op: 'set', timeMs: ms });
    },
    async deleteAlarm() {
      currentAlarmMs = null;
      alarmHistory.push({ op: 'delete', timeMs: null });
    },
    clearAlarmOnFire() {
      currentAlarmMs = null;
    },
    getAlarmHistory() {
      return alarmHistory.map((entry) => ({ ...entry }));
    },
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };

  return storage;
}

function stripLineAndBlockComments(text, isToml) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && quote !== "'") {
        if (i + 1 < text.length) {
          out += text[i + 1];
          i += 2;
          continue;
        }
      } else if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (isToml && ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (!isToml && ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (!isToml && ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripTrailingCommas(jsonText) {
  return jsonText.replace(/,\s*([}\]])/g, '$1');
}

function hasNonEmptyStringItems(rawList) {
  return /"[^"]+"|'[^']+'/.test(rawList);
}

function countListItems(rawList) {
  return (rawList.match(/"[^"]*"|'[^']*'/g) ?? []).length;
}

function extractTomlArrayLists(cleaned, keyNames) {
  const results = [];
  const len = cleaned.length;
  let i = 0;
  let atBoundary = true;

  while (i < len) {
    const ch = cleaned[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (cleaned[i] === '\\' && quote !== "'" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (cleaned[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      atBoundary = false;
      continue;
    }

    if (atBoundary) {
      let j = i;
      while (j < len && (cleaned[j] === ' ' || cleaned[j] === '\t' || cleaned[j] === '\r')) {
        j += 1;
      }
      let matched = false;
      for (const keyName of keyNames) {
        if (cleaned.startsWith(keyName, j)) {
          let k = j + keyName.length;
          while (k < len && (cleaned[k] === ' ' || cleaned[k] === '\t')) k += 1;
          if (cleaned[k] === '=') {
            k += 1;
            while (k < len && (cleaned[k] === ' ' || cleaned[k] === '\t')) k += 1;
            if (cleaned[k] === '[') {
              const listStart = k + 1;
              k = listStart;
              while (k < len) {
                const c = cleaned[k];
                if (c === '"' || c === "'") {
                  const q = c;
                  k += 1;
                  while (k < len) {
                    if (cleaned[k] === '\\' && q !== "'" && k + 1 < len) {
                      k += 2;
                      continue;
                    }
                    if (cleaned[k] === q) {
                      k += 1;
                      break;
                    }
                    k += 1;
                  }
                  continue;
                }
                if (c === ']') {
                  results.push(cleaned.slice(listStart, k));
                  k += 1;
                  break;
                }
                k += 1;
              }
              i = k;
              atBoundary = false;
              matched = true;
              break;
            }
          }
        }
      }
      if (matched) continue;
    }

    atBoundary = ch === '\n' || ch === '{' || ch === ',';
    i += 1;
  }

  return results;
}

function verifyZeroCronWranglerConfig(rawConfig, format) {
  const text = String(rawConfig ?? '');
  const isToml = format === 'toml'
    || (format !== 'json' && format !== 'jsonc' && !text.trimStart().startsWith('{'));
  const cleaned = stripLineAndBlockComments(text, isToml);

  let cronEntries = 0;
  let hasSqliteClass = false;

  if (isToml) {
    for (const rawList of extractTomlArrayLists(cleaned, ['triggers.crons', 'crons'])) {
      cronEntries += countListItems(rawList);
    }
    for (const rawList of extractTomlArrayLists(cleaned, ['new_sqlite_classes'])) {
      if (hasNonEmptyStringItems(rawList)) {
        hasSqliteClass = true;
      }
    }
  } else {
    const parsed = JSON.parse(stripTrailingCommas(cleaned));
    assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'wranglerConfig must be an object');
    const inspectScope = (scope) => {
      if (!scope || typeof scope !== 'object') return;
      if (Array.isArray(scope.triggers?.crons)) {
        cronEntries += scope.triggers.crons.length;
      }
      if (Array.isArray(scope.migrations)) {
        for (const migration of scope.migrations) {
          if (
            migration
            && typeof migration === 'object'
            && Array.isArray(migration.new_sqlite_classes)
            && migration.new_sqlite_classes.some((name) => typeof name === 'string' && name.trim().length > 0)
          ) {
            hasSqliteClass = true;
          }
        }
      }
    };
    inspectScope(parsed);
    if (parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)) {
      for (const envScope of Object.values(parsed.env)) {
        inspectScope(envScope);
      }
    }
  }

  assert.equal(cronEntries, 0, `Zero-Cron Standard requires 0 triggers.crons entries, found ${cronEntries}`);
  assert.equal(hasSqliteClass, true, 'Zero-Cron Standard requires at least one migrations[].new_sqlite_classes entry');
}

/**
 * Verifies that a SQLite Durable Object alarm scheduler conforms to Character Kit's
 * Zero-Cron Standard and CFG-7 free-tier guardrails.
 */
export async function runAlarmSchedulerConformance(options = {}) {
  const checks = [];
  const workerDir = resolve(options.workerDir || DEFAULT_WORKER_DIR);
  const createScheduler = options.createScheduler || createDoAlarmScheduler;

  // 1. Pure Web Standards & CFG-7 facade boundary.
  const schedulerPath = join(workerDir, 'alarm-scheduler.mjs');
  assert.equal(existsSync(schedulerPath), true, 'expected packages/worker/alarm-scheduler.mjs to exist');
  const source = readFileSync(schedulerPath, 'utf8');
  assert.match(
    source,
    /@colorado-startups\/cloudflare-free-tier-guard\/durable-objects/,
    'alarm-scheduler.mjs must import from @colorado-startups/cloudflare-free-tier-guard/durable-objects',
  );
  assert.equal(/from\s+['"]node:/.test(source), false, 'alarm-scheduler.mjs must not import node:*');
  assert.equal(source.includes('structuredClone'), false, 'alarm-scheduler.mjs must not call structuredClone');
  checks.push('alarm-scheduler:boundary');

  // 2. Multi-interval multiplexing inside one DO instance (single active alarm = MIN next_run_at_ms).
  {
    let nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    const storage = createSqliteDoStorageHarness();
    try {
      const scheduler = createScheduler(storage, { now: () => nowMs });
      scheduler.init();

      const fast = await scheduler.scheduleJob({
        jobId: 'sync-fast',
        intervalMs: DURABLE_OBJECT_MIN_ALARM_INTERVAL_MS,
        payload: { kind: 'fast' },
      });
      assert.equal(fast.ok, true);
      const slow = await scheduler.scheduleJob({
        jobId: 'sync-slow',
        intervalMs: 180_000,
        payload: { kind: 'slow' },
      });
      assert.equal(slow.ok, true);
      assert.equal(await storage.getAlarm(), nowMs + 60_000);
      assert.equal(scheduler.listJobs().length, 2);

      // Even earlier job preempts the single active alarm slot.
      const earlier = await scheduler.scheduleJob({
        jobId: 'sync-earlier',
        intervalMs: 120_000,
        initialDelayMs: 30_000,
      });
      assert.equal(earlier.ok, true);
      assert.equal(await storage.getAlarm(), nowMs + 30_000);
      checks.push('alarm-scheduler:multi-interval-multiplexing');
    } finally {
      storage.close();
    }
  }

  // 3. Reschedule-on-complete semantics (completedAtMs + intervalMs, not scheduledForMs + intervalMs).
  {
    let nowMs = Date.parse('2026-12-29T10:00:00.000Z');
    const storage = createSqliteDoStorageHarness();
    try {
      const scheduler = createScheduler(storage, { now: () => nowMs });
      const scheduled = await scheduler.scheduleJob({
        jobId: 'heartbeat',
        intervalMs: 60_000,
      });
      assert.equal(scheduled.ok, true);
      const scheduledFor = nowMs + 60_000;

      // Advance past due time and simulate a handler taking 15s to complete.
      nowMs = scheduledFor + 5_000;
      storage.clearAlarmOnFire();
      const res = await scheduler.handleAlarm({
        heartbeat: async () => {
          nowMs += 15_000;
          return { ok: true };
        },
      });
      assert.equal(res.ok, true);
      assert.equal(res.executed.length, 1);
      const expectedNext = nowMs + 60_000;
      assert.equal(res.executed[0].nextRunAtMs, expectedNext);
      assert.notEqual(expectedNext, scheduledFor + 60_000);
      assert.equal(await storage.getAlarm(), expectedNext);
      checks.push('alarm-scheduler:reschedule-on-complete');
    } finally {
      storage.close();
    }
  }

  // 4. CFG-7 cadence anti-storm rejection & daily budget deferral.
  {
    const nowMs = Date.parse('2026-12-29T23:30:00.000Z'); // 1,800s until UTC midnight
    const storage = createSqliteDoStorageHarness();
    try {
      const scheduler = createScheduler(storage, {
        now: () => nowMs,
        budget: {
          mode: 'sql',
          caps: {
            alarmsPerDay: 0,
          },
        },
      });
      const rejected = await scheduler.scheduleJob({
        jobId: 'too-fast',
        intervalMs: 5_000,
      });
      assert.equal(rejected.ok, false);
      assert.equal(rejected.status, 429);
      assert.equal(rejected.breachedMetric, 'alarm_interval');
      assert.equal(await storage.getAlarm(), null);

      const scheduled = await scheduler.scheduleJob({
        jobId: 'budget-test',
        intervalMs: 60_000,
        initialDelayMs: 0,
      });
      assert.equal(scheduled.ok, true);

      let invoked = false;
      const deferred = await scheduler.handleAlarm({
        'budget-test': async () => {
          invoked = true;
        },
      });
      assert.equal(deferred.ok, false);
      assert.equal(deferred.status, 429);
      assert.equal(deferred.reason, 'budget_exceeded');
      assert.equal(deferred.alarmAction, 'deferred');
      assert.equal(invoked, false);
      assert.equal(await storage.getAlarm(), nowMs + 1_800 * 1_000);
      checks.push('alarm-scheduler:cfg7-cadence-and-budget');
    } finally {
      storage.close();
    }
  }

  // 5. Exponential retry backoff, recovery reset, dead_letter, and reschedule mode.
  {
    let nowMs = Date.parse('2026-12-29T12:00:00.000Z');
    const storage = createSqliteDoStorageHarness();
    try {
      const scheduler = createScheduler(storage, {
        now: () => nowMs,
        maxRetries: 2,
        baseBackoffMs: 60_000,
        maxBackoffMs: 180_000,
      });
      await scheduler.scheduleJob({
        jobId: 'flaky',
        intervalMs: 60_000,
        initialDelayMs: 0,
      });

      const fail1 = await scheduler.handleAlarm({
        flaky: async () => {
          throw new Error('transient-1');
        },
      });
      assert.equal(fail1.ok, false);
      assert.equal(fail1.failed[0].backoffMs, 60_000);
      assert.equal(fail1.failed[0].deadLettered, false);

      nowMs += 60_000;
      const fail2 = await scheduler.handleAlarm({
        flaky: async () => {
          throw new Error('transient-2');
        },
      });
      assert.equal(fail2.failed[0].backoffMs, 120_000);
      assert.equal(fail2.failed[0].deadLettered, false);

      nowMs += 120_000;
      const recovered = await scheduler.handleAlarm({ flaky: async () => 'ok' });
      assert.equal(recovered.ok, true);
      assert.equal(scheduler.getJob('flaky').attempts, 0);
      assert.equal(scheduler.getJob('flaky').status, 'scheduled');

      // Exhaust retries -> dead_letter and empty schedule deletes alarm.
      nowMs += 60_000;
      await scheduler.scheduleJob({
        jobId: 'flaky',
        intervalMs: 60_000,
        initialDelayMs: 0,
        maxRetries: 1,
      });
      await scheduler.handleAlarm({
        flaky: async () => {
          throw new Error('fail-a');
        },
      });
      nowMs += 60_000;
      const dead = await scheduler.handleAlarm({
        flaky: async () => {
          throw new Error('fail-b');
        },
      });
      assert.equal(dead.failed[0].deadLettered, true);
      assert.equal(scheduler.getJob('flaky').status, 'dead_letter');
      assert.equal(await storage.getAlarm(), null);

      // onMaxRetries: 'reschedule' keeps recurring job scheduled.
      const rescheduleScheduler = createScheduler(storage, {
        now: () => nowMs,
        maxRetries: 0,
        onMaxRetries: 'reschedule',
      });
      await rescheduleScheduler.scheduleJob({
        jobId: 'keep-alive',
        intervalMs: 120_000,
        initialDelayMs: 0,
      });
      const resched = await rescheduleScheduler.handleAlarm({
        'keep-alive': async () => {
          throw new Error('boom');
        },
      });
      assert.equal(resched.failed[0].deadLettered, false);
      assert.equal(rescheduleScheduler.getJob('keep-alive').status, 'scheduled');
      assert.equal(await storage.getAlarm(), nowMs + 120_000);
      checks.push('alarm-scheduler:retry-backoff-and-dead-letter');
    } finally {
      storage.close();
    }
  }

  // 6. Duplicate firing, idempotency keys, in-flight lease skip, and platform crash retry.
  {
    let nowMs = Date.parse('2026-12-29T14:00:00.000Z');
    const storage = createSqliteDoStorageHarness();
    try {
      const scheduler = createScheduler(storage, { now: () => nowMs });
      let runs = 0;

      await scheduler.scheduleJob({
        jobId: 'digest',
        intervalMs: 60_000,
        startAtMs: nowMs,
        idempotencyKey: 'digest:2026-12-29',
      });

      const first = await scheduler.handleAlarm({
        digest: async () => {
          runs += 1;
          return { runs };
        },
      });
      assert.equal(first.executed.length, 1);
      assert.equal(runs, 1);

      // Immediate duplicate handleAlarm() before next run does nothing.
      const dupImmediate = await scheduler.handleAlarm({
        digest: async () => {
          runs += 1;
        },
      });
      assert.equal(dupImmediate.executed.length, 0);
      assert.equal(runs, 1);

      // Re-scheduling with the same completed idempotency key deduplicates cleanly.
      const dedupSchedule = await scheduler.scheduleJob({
        jobId: 'digest-once',
        intervalMs: 60_000,
        oneShot: true,
        startAtMs: nowMs,
        idempotencyKey: 'digest:2026-12-29',
      });
      assert.equal(dedupSchedule.ok, true);
      assert.equal(dedupSchedule.deduplicated, true);

      // Force a stale row with already-completed idempotency key -> skipped as duplicate_idempotency_key.
      await scheduler.scheduleJob({
        jobId: 'digest-stale',
        intervalMs: 60_000,
        startAtMs: nowMs,
      });
      storage.sql.exec(
        "UPDATE do_alarm_jobs SET custom_idempotency_key = 'digest:2026-12-29' WHERE job_id = 'digest-stale'",
      );
      const staleRes = await scheduler.handleAlarm({
        'digest-stale': async () => {
          runs += 1;
        },
      });
      assert.equal(staleRes.executed.length, 0);
      assert.equal(staleRes.skipped[0].reason, 'duplicate_idempotency_key');
      assert.equal(runs, 1);

      // In-flight lease blocks non-retry duplicate, while alarmInfo.isRetry reclaims it.
      const inflightKey = 'inflight:run-1';
      await scheduler.scheduleJob({
        jobId: 'inflight',
        intervalMs: 60_000,
        startAtMs: nowMs,
        idempotencyKey: inflightKey,
      });
      storage.sql.exec(
        "UPDATE do_alarm_jobs SET status = 'running', active_run_key = 'stale-lease-token', active_idempotency_key = ?1, lease_expires_at_ms = ?2 WHERE job_id = 'inflight'",
        inflightKey,
        nowMs + 120_000,
      );
      const blockedDup = await scheduler.handleAlarm({
        inflight: async () => {
          runs += 1;
        },
      });
      assert.equal(blockedDup.skipped[0].reason, 'in_flight_duplicate');
      assert.equal(runs, 1);

      const reclaimed = await scheduler.handleAlarm(
        {
          inflight: async () => {
            runs += 1;
            return 'reclaimed';
          },
        },
        { isRetry: true, retryCount: 1 },
      );
      assert.equal(reclaimed.executed.length, 1);
      assert.equal(runs, 2);
      checks.push('alarm-scheduler:duplicate-firing-and-idempotency');
    } finally {
      storage.close();
    }
  }

  // 7. Empty schedule cancellation invokes deleteAlarm().
  {
    const nowMs = Date.parse('2026-12-29T16:00:00.000Z');
    const storage = createSqliteDoStorageHarness();
    try {
      const scheduler = createScheduler(storage, { now: () => nowMs });
      await scheduler.scheduleJob({ jobId: 'only-job', intervalMs: 60_000 });
      assert.ok((await storage.getAlarm()) !== null);

      const paused = await scheduler.pauseJob('only-job');
      assert.equal(paused.ok, true);
      assert.equal(paused.alarmAction, 'deleted');
      assert.equal(await storage.getAlarm(), null);

      const resumed = await scheduler.resumeJob('only-job');
      assert.equal(resumed.ok, true);
      assert.ok((await storage.getAlarm()) !== null);

      const cancelled = await scheduler.cancelJob('only-job');
      assert.equal(cancelled.ok, true);
      assert.equal(cancelled.cancelled, true);
      assert.equal(cancelled.remainingJobs, 0);
      assert.equal(cancelled.alarmAction, 'deleted');
      assert.equal(await storage.getAlarm(), null);
      checks.push('alarm-scheduler:empty-schedule-cancellation');
    } finally {
      storage.close();
    }
  }

  // 8. Optional zero-cron Wrangler config verification.
  if (options.wranglerConfig !== undefined) {
    verifyZeroCronWranglerConfig(options.wranglerConfig, options.wranglerFormat);
    checks.push('alarm-scheduler:zero-cron-wrangler');
  }

  return {
    passed: true,
    checks,
  };
}
