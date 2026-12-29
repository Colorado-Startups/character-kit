// SPDX-License-Identifier: Apache-2.0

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
  type DurableObjectAlarmMetric,
  type DurableObjectAlarmScheduleInput,
  type DurableObjectAlarmScheduleResult,
  type DurableObjectBudgetDecision,
  type DurableObjectBudgetMetric,
  type DurableObjectD1ReservationInput,
  type DurableObjectD1ReservationResult,
  type DurableObjectDailyCaps,
  type DurableObjectDailyGuardInput,
  type DurableObjectDailyGuardResult,
  type DurableObjectDailyMetric,
  type DurableObjectDailyRemaining,
  type DurableObjectDurationInput,
  type DurableObjectReservationInput,
  type DurableObjectSqlCursorLike,
  type DurableObjectSqlOnlyStorageLike,
  type DurableObjectSqlReservationInput,
  type DurableObjectSqlReservationResult,
  type DurableObjectSqlStorageLike,
  type DurableObjectSqlUsage,
  type DurableObjectStorageGuardInput,
  type DurableObjectStorageGuardResult,
  type DurableObjectStorageLike,
  type DurableObjectStorageMetric,
  type DurableObjectStorageRemaining,
  type DurableObjectUsageCaps,
} from '@colorado-startups/cloudflare-free-tier-guard/durable-objects';

import type {
  DurableObjectAlarmScheduleResult,
  DurableObjectBudgetMetric,
  DurableObjectD1ReservationResult,
  DurableObjectSqlReservationResult,
  DurableObjectStorageLike,
  DurableObjectUsageCaps,
} from '@colorado-startups/cloudflare-free-tier-guard/durable-objects';

export const DO_ALARM_SCHEDULER_MIGRATION_STATEMENTS: readonly string[];
export const DO_ALARM_SCHEDULER_MIGRATION_SQL: string;

export type DoAlarmJobStatus = 'scheduled' | 'running' | 'retrying' | 'completed' | 'dead_letter';
export type DoAlarmBudgetMode = 'sql' | 'd1' | 'none';
export type DoAlarmMaxRetryMode = 'dead_letter' | 'reschedule';
export type DoAlarmSyncAction = 'set' | 'deleted' | 'unchanged' | 'deferred';

export interface DoAlarmStorageLike extends DurableObjectStorageLike {
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DoAlarmInfoLike {
  retryCount?: number;
  isRetry?: boolean;
}

export interface DoAlarmJobRecord {
  jobId: string;
  intervalMs: number;
  nextRunAtMs: number;
  occurrenceScheduledAtMs: number;
  payload: unknown;
  enabled: boolean;
  oneShot: boolean;
  status: DoAlarmJobStatus;
  attempts: number;
  maxRetries: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  estimatedDurationMs: number | null;
  estimatedSqlRowsRead: number | null;
  estimatedSqlRowsWritten: number | null;
  customIdempotencyKey: string | null;
  lastRunAtMs: number | null;
  lastCompletedAtMs: number | null;
  lastIdempotencyKey: string | null;
  lastError: string | null;
  activeRunKey: string | null;
  activeIdempotencyKey: string | null;
  leaseExpiresAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface DoAlarmExecutionContext {
  jobId: string;
  payload: unknown;
  idempotencyKey: string;
  scheduledForMs: number;
  startedAtMs: number;
  deadlineAtMs: number;
  remainingWallMs: number;
  attempt: number;
  maxRetries: number;
  alarmInfo: DoAlarmInfoLike | null;
}

export type DoAlarmJobHandler = (ctx: DoAlarmExecutionContext) => Promise<unknown> | unknown;
export type DoAlarmHandlerMap = Record<string, DoAlarmJobHandler>;

export interface DoAlarmBudgetOptions {
  mode?: DoAlarmBudgetMode;
  db?: unknown;
  perObjectStorageBytesCap?: number;
  otherObjectsStoredBytes?: number;
  ledgerPageHeadroomBytes?: number;
  estimatedDurationMsPerAlarm?: number;
  estimatedSqlRowsReadPerAlarm?: number;
  estimatedSqlRowsWrittenPerAlarm?: number;
  memoryMb?: number;
  caps?: DurableObjectUsageCaps;
}

export interface DoAlarmSchedulerOptions {
  minIntervalMs?: number;
  maxWallTimeMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  leaseMs?: number;
  idempotencyTtlMs?: number;
  maxJobsPerAlarm?: number;
  maxPayloadBytes?: number;
  maxJobs?: number;
  activeObjects?: number;
  onMaxRetries?: DoAlarmMaxRetryMode;
  now?: () => number;
  handlers?: DoAlarmHandlerMap | null;
  onJobError?: ((error: unknown, failure: DoAlarmFailureRecord) => void) | null;
  budget?: DoAlarmBudgetOptions;
}

export interface DoAlarmScheduleJobInput {
  jobId: string;
  intervalMs: number;
  payload?: unknown;
  oneShot?: boolean;
  startAtMs?: number;
  initialDelayMs?: number;
  idempotencyKey?: string | null;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  activeObjects?: number;
  estimatedDurationMsPerAlarm?: number;
  estimatedSqlRowsReadPerAlarm?: number;
  estimatedSqlRowsWrittenPerAlarm?: number;
}

export type DoAlarmScheduleJobResult =
  | {
      ok: true;
      deduplicated: boolean;
      job: DoAlarmJobRecord | null;
      nextAlarmAtMs: number | null;
      alarmAction: DoAlarmSyncAction;
      cadence: DurableObjectAlarmScheduleResult;
    }
  | {
      ok: false;
      status: 400 | 429;
      reason: string;
      breachedMetric?: DurableObjectBudgetMetric | null;
      retryAfterSeconds?: number;
      decision?: DurableObjectAlarmScheduleResult;
      error?: string;
    };

export interface DoAlarmExecutedRecord {
  jobId: string;
  idempotencyKey: string;
  completedAtMs: number;
  nextRunAtMs: number | null;
  result: unknown;
}

export interface DoAlarmSkippedRecord {
  jobId: string;
  idempotencyKey?: string;
  reason: 'budget_exceeded' | 'duplicate_idempotency_key' | 'in_flight_duplicate';
}

export interface DoAlarmFailureRecord {
  jobId: string;
  idempotencyKey: string;
  attempt: number;
  maxRetries: number;
  backoffMs: number | null;
  nextRetryAtMs: number | null;
  deadLettered: boolean;
  error: string;
}

export interface DoAlarmHandleResult {
  ok: boolean;
  status: 200 | 429 | 500;
  reason?: 'budget_exceeded';
  breachedMetric?: DurableObjectBudgetMetric | null;
  retryAfterSeconds?: number;
  decision?: DurableObjectSqlReservationResult | DurableObjectD1ReservationResult;
  executed: DoAlarmExecutedRecord[];
  skipped: DoAlarmSkippedRecord[];
  failed: DoAlarmFailureRecord[];
  nextAlarmAtMs: number | null;
  alarmAction: DoAlarmSyncAction;
}

export interface DoAlarmScheduler {
  init: () => void;
  scheduleJob: (input: DoAlarmScheduleJobInput) => Promise<DoAlarmScheduleJobResult>;
  cancelJob: (
    jobId: string,
  ) => Promise<
    | { ok: true; cancelled: boolean; remainingJobs: number; nextAlarmAtMs: number | null; alarmAction: DoAlarmSyncAction }
    | { ok: false; status: 400; reason: string; error: string }
  >;
  pauseJob: (
    jobId: string,
  ) => Promise<
    | { ok: true; job: DoAlarmJobRecord; nextAlarmAtMs: number | null; alarmAction: DoAlarmSyncAction }
    | { ok: false; status: 400 | 404; reason: string; error: string }
  >;
  resumeJob: (
    jobId: string,
    options?: { nextRunAtMs?: number; runImmediately?: boolean; resetRetries?: boolean },
  ) => Promise<
    | { ok: true; job: DoAlarmJobRecord; nextAlarmAtMs: number | null; alarmAction: DoAlarmSyncAction }
    | { ok: false; status: 400 | 404; reason: string; error: string }
  >;
  getJob: (jobId: string) => DoAlarmJobRecord | null;
  listJobs: (options?: { enabledOnly?: boolean; status?: DoAlarmJobStatus }) => DoAlarmJobRecord[];
  hasCompletedIdempotencyKey: (key: string) => boolean;
  syncAlarm: (options?: { force?: boolean }) => Promise<{ nextAlarmAtMs: number | null; action: DoAlarmSyncAction }>;
  handleAlarm: (handlersOrCallback?: DoAlarmJobHandler | DoAlarmHandlerMap, alarmInfo?: DoAlarmInfoLike) => Promise<DoAlarmHandleResult>;
}

export const DEFAULT_DO_ALARM_SCHEDULER_OPTIONS: Readonly<{
  minIntervalMs: number;
  maxWallTimeMs: number;
  maxRetries: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  leaseMs: number;
  idempotencyTtlMs: number;
  maxJobsPerAlarm: number;
  maxPayloadBytes: number;
  maxJobs: number;
  perObjectStorageBytesCap: number;
  estimatedDurationMsPerAlarm: number;
  estimatedSqlRowsReadPerAlarm: number;
  estimatedSqlRowsWrittenPerAlarm: number;
  activeObjects: number;
  onMaxRetries: DoAlarmMaxRetryMode;
}>;

export function validateAlarmJobId(jobId: unknown): { valid: true; jobId: string } | { valid: false; reason: string };
export function buildAlarmIdempotencyKey(jobId: string, scheduledForMs: number, customKey?: string | null): string;
export function computeAlarmRetryBackoffMs(
  attempt: number,
  options?: { baseBackoffMs?: number; maxBackoffMs?: number; minBackoffMs?: number },
): number;
export function ensureDoAlarmSchedulerSchema(storage: {
  sql: { exec: (query: string, ...bindings: unknown[]) => unknown };
  transactionSync: <T>(closure: () => T) => T;
}): void;
export function createDoAlarmScheduler(storage: DoAlarmStorageLike, options?: DoAlarmSchedulerOptions): DoAlarmScheduler;
