// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createPortableSql,
  durableSql,
  isDurableStorage,
  isNodeDatabaseLike,
  isPortableSql,
  nodeSql,
  runSqlMigrations,
} from './sqlite.mjs';
import * as workerIndex from './index.mjs';

const SQLITE_PATH = fileURLToPath(new URL('./sqlite.mjs', import.meta.url));
const WORKER_INDEX_PATH = fileURLToPath(new URL('./index.mjs', import.meta.url));

function createMockDurableStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    sql: {
      exec(query, ...bindings) {
        if (bindings.length === 0 && !/^\s*(SELECT|PRAGMA|WITH)/i.test(query) && !/\bRETURNING\b/i.test(query)) {
          db.exec(query);
          return { toArray: () => [] };
        }
        const stmt = db.prepare(query);
        if (/^\s*(SELECT|PRAGMA|WITH)/i.test(query) || /\bRETURNING\b/i.test(query)) {
          const rows = stmt.all(...bindings);
          return { toArray: () => rows };
        }
        stmt.run(...bindings);
        return { toArray: () => [] };
      },
    },
    transactionSync(fn) {
      db.exec('SAVEPOINT do_tx');
      try {
        const result = fn();
        db.exec('RELEASE do_tx');
        return result;
      } catch (err) {
        db.exec('ROLLBACK TO do_tx; RELEASE do_tx');
        throw err;
      }
    },
    close() {
      db.close();
    },
  };
}

const SHARED_MIGRATIONS = [
  'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL, body TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_notes_slug ON notes (slug)',
  '   ',
];

test('sqlite.mjs stays pure Web Standards and is re-exported from packages/worker/index.mjs', () => {
  const sqliteSrc = readFileSync(SQLITE_PATH, 'utf8');
  const indexSrc = readFileSync(WORKER_INDEX_PATH, 'utf8');
  assert.doesNotMatch(sqliteSrc, /from\s+['"]node:/, 'sqlite.mjs must not import node:*');
  assert.equal(sqliteSrc.includes('structuredClone'), false, 'sqlite.mjs must not use structuredClone');
  assert.doesNotMatch(sqliteSrc, /\u2014| \u2013 /, 'sqlite.mjs must not contain em or spaced en dashes');
  assert.doesNotMatch(indexSrc, /local-mcp\.mjs/, 'packages/worker/index.mjs must not re-export node-only local-mcp.mjs');
  assert.equal(workerIndex.nodeSql, nodeSql);
  assert.equal(workerIndex.durableSql, durableSql);
  assert.equal(workerIndex.createPortableSql, createPortableSql);
  assert.equal(workerIndex.runSqlMigrations, runSqlMigrations);
});

test('nodeSql and durableSql run identical migrations and CRUD queries with savepoint-safe nesting', () => {
  const rawDb = new DatabaseSync(':memory:');
  const mockDo = createMockDurableStorage();
  try {
    assert.equal(isNodeDatabaseLike(rawDb), true);
    assert.equal(isDurableStorage(rawDb), false);
    assert.equal(isDurableStorage(mockDo), true);
    assert.equal(isNodeDatabaseLike(mockDo), false);

    const adapters = [
      ['nodeSql', createPortableSql(rawDb)],
      ['durableSql', createPortableSql(mockDo)],
    ];

    for (const [label, sql] of adapters) {
      assert.equal(isPortableSql(sql), true, `${label} must satisfy isPortableSql`);
      assert.equal(createPortableSql(sql), sql, `${label} must be returned as-is by createPortableSql`);

      const mig = runSqlMigrations(sql, SHARED_MIGRATIONS);
      assert.equal(mig.appliedCount, 2, `${label} should apply 2 non-empty statements`);

      // Multi-statement DDL script must execute every statement on both backends.
      const multiRes = runSqlMigrations(sql, [
        'CREATE TABLE IF NOT EXISTS multi_items (id INTEGER PRIMARY KEY, tag TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_multi_items_tag ON multi_items (tag);',
      ]);
      assert.equal(multiRes.appliedCount, 1);
      const indexRows = sql.all(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_multi_items_tag'",
      );
      assert.equal(indexRows.length, 1, `${label} must create index from multi-statement migration`);

      sql.transaction(() => {
        sql.run('INSERT INTO notes (slug, body) VALUES (?, ?)', 'demo', 'outer-keep');
        assert.throws(() => {
          sql.transaction(() => {
            sql.run('INSERT INTO notes (slug, body) VALUES (?, ?)', 'demo', 'inner-rollback');
            throw new Error('inner fail');
          });
        }, /inner fail/);
        sql.transaction(() => {
          sql.run('INSERT INTO notes (slug, body) VALUES (?, ?)', 'demo', 'inner-commit');
        });
      });

      const rows = sql.all('SELECT body FROM notes WHERE slug = ? ORDER BY id ASC', 'demo');
      assert.deepEqual(
        rows.map((r) => r.body),
        ['outer-keep', 'inner-commit'],
        `${label} nested savepoints must isolate inner rollback`,
      );
    }
  } finally {
    rawDb.close();
    mockDo.close();
  }
});

test('sqlite adapters reject invalid inputs fail-closed', () => {
  assert.throws(() => nodeSql({}), TypeError);
  assert.throws(() => durableSql({}), TypeError);
  assert.throws(() => createPortableSql(null), TypeError);
  assert.throws(() => runSqlMigrations({}, []), TypeError);

  const rawDb = new DatabaseSync(':memory:');
  try {
    const sql = nodeSql(rawDb);
    assert.throws(() => sql.transaction('nope'), TypeError);
    assert.throws(() => runSqlMigrations(sql, 'CREATE TABLE x (id INT)'), TypeError);
    assert.throws(() => runSqlMigrations(sql, ['SELECT 1', 42]), TypeError);
  } finally {
    rawDb.close();
  }

  // Original error must survive if SQLite already exited the transaction before catch.
  const autoRollbackDb = {
    isTransaction: false,
    exec(stmt) {
      if (stmt === 'ROLLBACK') {
        throw new Error('rollback masked original');
      }
    },
    prepare() {
      return { all: () => [], run: () => ({}) };
    },
  };
  assert.throws(() => {
    nodeSql(autoRollbackDb).transaction(() => {
      throw new Error('original boom');
    });
  }, /original boom/);
});
