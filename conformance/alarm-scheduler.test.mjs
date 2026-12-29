// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createSqliteDoStorageHarness,
  runAlarmSchedulerConformance,
} from './alarm-scheduler.mjs';

test('runAlarmSchedulerConformance passes default checks and zero-cron JSONC Wrangler config', async () => {
  const wranglerJsonc = `{
    // Zero triggers.crons in production
    "name": "example-hero-worker",
    "compatibility_date": "2026-12-29",
    "durable_objects": {
      "bindings": [
        { "name": "SCHEDULER", "class_name": "HeroAlarmScheduler" }
      ]
    },
    "migrations": [
      { "tag": "v1", "new_sqlite_classes": ["HeroAlarmScheduler"] }
    ],
    "triggers": {
      "crons": []
    }
  }`;

  const result = await runAlarmSchedulerConformance({ wranglerConfig: wranglerJsonc });
  assert.equal(result.passed, true);
  assert.ok(result.checks.includes('alarm-scheduler:boundary'));
  assert.ok(result.checks.includes('alarm-scheduler:multi-interval-multiplexing'));
  assert.ok(result.checks.includes('alarm-scheduler:reschedule-on-complete'));
  assert.ok(result.checks.includes('alarm-scheduler:cfg7-cadence-and-budget'));
  assert.ok(result.checks.includes('alarm-scheduler:retry-backoff-and-dead-letter'));
  assert.ok(result.checks.includes('alarm-scheduler:duplicate-firing-and-idempotency'));
  assert.ok(result.checks.includes('alarm-scheduler:empty-schedule-cancellation'));
  assert.ok(result.checks.includes('alarm-scheduler:zero-cron-wrangler'));
});

test('runAlarmSchedulerConformance accepts zero-cron TOML config and rejects cron triggers or missing sqlite class', async () => {
  const validToml = `
name = "example-hero-worker"
# triggers.crons = ["*/5 * * * *"]
[[migrations]]
tag = "v1"
new_sqlite_classes = ["HeroAlarmScheduler"]
`;
  const ok = await runAlarmSchedulerConformance({
    wranglerConfig: validToml,
    wranglerFormat: 'toml',
  });
  assert.equal(ok.passed, true);
  assert.ok(ok.checks.includes('alarm-scheduler:zero-cron-wrangler'));

  await assert.rejects(
    () =>
      runAlarmSchedulerConformance({
        wranglerConfig: JSON.stringify({
          name: 'bad-cron-worker',
          triggers: { crons: ['0 * * * *'] },
          migrations: [{ tag: 'v1', new_sqlite_classes: ['HeroAlarmScheduler'] }],
        }),
      }),
    /0 triggers\.crons/,
  );

  await assert.rejects(
    () =>
      runAlarmSchedulerConformance({
        wranglerConfig: JSON.stringify({
          name: 'missing-sqlite-worker',
          triggers: { crons: [] },
        }),
      }),
    /new_sqlite_classes/,
  );
});

test('runAlarmSchedulerConformance handles leading JSONC comments and table-scoped TOML keys', async () => {
  const leadingLineCommentJsonc = `// Leading line comment
{
  "name": "commented-jsonc",
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["HeroAlarmScheduler"] }],
  "triggers": { "crons": [] }
}`;
  const leadingBlockCommentJsonc = `/* Leading block comment */
{
  "name": "block-commented-jsonc",
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["HeroAlarmScheduler"] }],
  "triggers": { "crons": [] }
}`;
  assert.equal((await runAlarmSchedulerConformance({ wranglerConfig: leadingLineCommentJsonc })).passed, true);
  assert.equal((await runAlarmSchedulerConformance({ wranglerConfig: leadingBlockCommentJsonc })).passed, true);

  // Quoted "crons" under [triggers] must be rejected.
  const quotedCronToml = `
name = "quoted-cron-worker"
[triggers]
"crons" = ["0 * * * *"]
[[migrations]]
tag = "v1"
new_sqlite_classes = ["HeroAlarmScheduler"]
`;
  await assert.rejects(
    () => runAlarmSchedulerConformance({ wranglerConfig: quotedCronToml, wranglerFormat: 'toml' }),
    /0 triggers\.crons/,
  );

  // Bare crons under [vars] is NOT a Cron Trigger and must be accepted.
  const varsCronToml = `
name = "vars-cron-worker"
[vars]
crons = ["not-a-cron"]
[[migrations]]
tag = "v1"
new_sqlite_classes = ["HeroAlarmScheduler"]
`;
  assert.equal(
    (await runAlarmSchedulerConformance({ wranglerConfig: varsCronToml, wranglerFormat: 'toml' })).passed,
    true,
  );

  // new_sqlite_classes under [vars] without [[migrations]] must be rejected.
  const varsFakeMigrationToml = `
name = "vars-fake-migration"
[vars]
new_sqlite_classes = ["FakeClass"]
`;
  await assert.rejects(
    () => runAlarmSchedulerConformance({ wranglerConfig: varsFakeMigrationToml, wranglerFormat: 'toml' }),
    /new_sqlite_classes/,
  );
});

test('createSqliteDoStorageHarness rolls back nested SAVEPOINT transactions on error', () => {
  const storage = createSqliteDoStorageHarness();
  try {
    storage.sql.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT NOT NULL)');
    storage.transactionSync(() => {
      storage.sql.exec('INSERT INTO t (id, val) VALUES (?1, ?2)', 1, 'outer');
      assert.throws(
        () => {
          storage.transactionSync(() => {
            storage.sql.exec('INSERT INTO t (id, val) VALUES (?1, ?2)', 2, 'inner');
            throw new Error('rollback-inner');
          });
        },
        /rollback-inner/,
      );
    });
    const rows = storage.sql.exec('SELECT id, val FROM t ORDER BY id ASC').toArray();
    assert.deepEqual(rows, [{ id: 1, val: 'outer' }]);
  } finally {
    storage.close();
  }
});
