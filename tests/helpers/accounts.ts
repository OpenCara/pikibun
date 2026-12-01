import type { DatabaseSync } from "node:sqlite";
import { openDatabase, sqliteHandle } from "../../apps/server/src/db/index.js";
import type { Database, Query } from "../../apps/server/src/db/types.js";

export interface TestDatabase {
  db: Database;
  sqlite: DatabaseSync;
  queryCount(): number;
  setBeforeQuery(hook?: (sql: string) => void): void;
}

export async function testDatabase(): Promise<TestDatabase> {
  const inner = await openDatabase("sqlite::memory:");
  await inner.migrate();
  let queryCount = 0;
  let beforeQuery: ((sql: string) => void) | undefined;
  const db: Database = {
    provider: inner.provider,
    query<T>(sql: string): Query<T> {
      beforeQuery?.(sql);
      queryCount++;
      return inner.query<T>(sql);
    },
    batch: statements => inner.batch(statements),
    transaction: work => inner.transaction(work),
    migrate: () => inner.migrate(),
    close: () => inner.close(),
  };
  return { db, sqlite: sqliteHandle(inner), queryCount: () => queryCount, setBeforeQuery(hook) { beforeQuery = hook; } };
}
