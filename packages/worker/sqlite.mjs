// SPDX-License-Identifier: Apache-2.0
// Portable SQLite adapter interface so Hero Agent engines reuse identical schemas
// under local Node (`node:sqlite`) and Cloudflare Durable Objects (`ctx.storage.sql`).
// Pure Web Standards module: zero static Node imports and zero deep-cloning globals.

function isObjectLike(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Returns true if `value` matches the minimal `node:sqlite` DatabaseSync shape.
 */
export function isNodeDatabaseLike(value) {
  return isObjectLike(value)
    && typeof value.exec === 'function'
    && typeof value.prepare === 'function';
}

/**
 * Returns true if `value` matches Cloudflare Durable Object `ctx.storage` SQL shape.
 */
export function isDurableStorage(value) {
  return isObjectLike(value)
    && isObjectLike(value.sql)
    && typeof value.sql.exec === 'function'
    && typeof value.transactionSync === 'function';
}

/**
 * Returns true if `value` already implements the portable `Sql` interface.
 */
export function isPortableSql(value) {
  return isObjectLike(value)
    && typeof value.all === 'function'
    && typeof value.run === 'function'
    && typeof value.transaction === 'function';
}

/**
 * Wraps a `node:sqlite` DatabaseSync instance as a portable `Sql` handle with savepoint-safe nesting.
 */
export function nodeSql(db) {
  if (!isNodeDatabaseLike(db)) {
    throw new TypeError('nodeSql expects a DatabaseSync-like object with exec() and prepare()');
  }
  let depth = 0;
  return {
    all(query, ...params) {
      return db.prepare(query).all(...params);
    },
    run(query, ...params) {
      db.prepare(query).run(...params);
    },
    exec(script) {
      db.exec(script);
    },
    transaction(fn) {
      if (typeof fn !== 'function') {
        throw new TypeError('sql.transaction expects a callback function');
      }
      const outer = depth === 0 && !db.isTransaction;
      const mark = `sp_${depth}`;
      db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${mark}`);
      depth += 1;
      let result;
      try {
        result = fn();
      } catch (err) {
        depth -= 1;
        try {
          if (outer) {
            if (db.isTransaction !== false) {
              db.exec('ROLLBACK');
            }
          } else {
            db.exec(`ROLLBACK TO ${mark}; RELEASE ${mark}`);
          }
        } catch {
          // Preserve the original transaction error if SQLite already rolled back.
        }
        throw err;
      }
      depth -= 1;
      try {
        db.exec(outer ? 'COMMIT' : `RELEASE ${mark}`);
      } catch (err) {
        if (outer && db.isTransaction) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Preserve the original commit error.
          }
        }
        throw err;
      }
      return result;
    },
  };
}

/**
 * Wraps Cloudflare Durable Object `ctx.storage` SQLite as a portable `Sql` handle.
 */
export function durableSql(storage) {
  if (!isDurableStorage(storage)) {
    throw new TypeError('durableSql expects a DurableStorage object with sql.exec() and transactionSync()');
  }
  return {
    all(query, ...params) {
      return storage.sql.exec(query, ...params).toArray();
    },
    run(query, ...params) {
      storage.sql.exec(query, ...params).toArray();
    },
    exec(script) {
      storage.sql.exec(script).toArray();
    },
    transaction(fn) {
      if (typeof fn !== 'function') {
        throw new TypeError('sql.transaction expects a callback function');
      }
      return storage.transactionSync(fn);
    },
  };
}

/**
 * Returns a portable `Sql` handle for a `Sql`, `node:sqlite` DatabaseSync, or Durable Object storage.
 */
export function createPortableSql(target) {
  if (isPortableSql(target)) {
    return target;
  }
  if (isNodeDatabaseLike(target)) {
    return nodeSql(target);
  }
  if (isDurableStorage(target)) {
    return durableSql(target);
  }
  throw new TypeError(
    'createPortableSql expects a portable Sql handle, a node:sqlite DatabaseSync, or Durable Object storage',
  );
}

/**
 * Applies an ordered list of SQL migration statements inside a single portable transaction.
 */
export function runSqlMigrations(sql, statements) {
  if (!isPortableSql(sql)) {
    throw new TypeError('runSqlMigrations expects a portable Sql handle');
  }
  if (!Array.isArray(statements)) {
    throw new TypeError('runSqlMigrations expects an array of SQL statement strings');
  }
  for (let i = 0; i < statements.length; i += 1) {
    if (typeof statements[i] !== 'string') {
      throw new TypeError(`runSqlMigrations statement at index ${i} must be a string`);
    }
  }
  let appliedCount = 0;
  sql.transaction(() => {
    for (const raw of statements) {
      const stmt = raw.trim();
      if (!stmt) {
        continue;
      }
      if (typeof sql.exec === 'function') {
        sql.exec(stmt);
      } else {
        sql.run(stmt);
      }
      appliedCount += 1;
    }
  });
  return { appliedCount };
}
