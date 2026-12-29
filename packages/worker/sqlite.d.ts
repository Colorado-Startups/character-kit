// SPDX-License-Identifier: Apache-2.0

export type SqlValue = string | number | null;

export interface Sql {
  all<T = Record<string, SqlValue>>(query: string, ...params: SqlValue[]): T[];
  run(query: string, ...params: SqlValue[]): void;
  exec?(script: string): void;
  transaction<T>(fn: () => T): T;
}

export interface DurableStorage {
  sql: {
    exec: (query: string, ...bindings: SqlValue[]) => { toArray(): unknown[] };
  };
  transactionSync<T>(fn: () => T): T;
}

export interface NodeDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: SqlValue[]): unknown[];
    run(...params: SqlValue[]): unknown;
  };
  isTransaction?: boolean;
}

export function isNodeDatabaseLike(value: unknown): value is NodeDatabaseLike;
export function isDurableStorage(value: unknown): value is DurableStorage;
export function isPortableSql(value: unknown): value is Sql;
export function nodeSql(db: NodeDatabaseLike): Sql;
export function durableSql(storage: DurableStorage): Sql;
export function createPortableSql(target: Sql | NodeDatabaseLike | DurableStorage): Sql;
export function runSqlMigrations(sql: Sql, statements: readonly string[]): { appliedCount: number };
