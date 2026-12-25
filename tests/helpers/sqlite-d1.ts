import { Database } from "bun:sqlite";

export interface TestD1Database {
  db: Database;
  writeCount: number;
  resetWriteCount(): void;
  prepare(sql: string): TestD1Statement;
  batch(stmts: TestD1Statement[]): Promise<Array<{ results: unknown[]; meta: { last_row_id: number; changes: number } }>>;
  close(): void;
}

interface TestD1Statement {
  _sql: string;
  _params: unknown[];
  bind(...args: unknown[]): TestD1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; meta: { last_row_id: number; changes: number } }>;
  run(): Promise<{ results: unknown[]; meta: { last_row_id: number; changes: number } }>;
}

const WRITE_RE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;
const READ_RE = /^\s*(SELECT|PRAGMA|WITH)\b/i;

export function createSqliteD1(): TestD1Database {
  const sqlite = new Database(":memory:");
  let writeCount = 0;

  function execOne(sql: string, params: unknown[]) {
    if (WRITE_RE.test(sql)) writeCount++;
    const stmt = sqlite.query(sql);
    if (READ_RE.test(sql)) {
      const results = stmt.all(...(params as never[])) as unknown[];
      return { results, meta: { last_row_id: 0, changes: 0 } };
    }
    const res = stmt.run(...(params as never[]));
    return {
      results: [],
      meta: {
        last_row_id: Number(res.lastInsertRowid || 0),
        changes: Number(res.changes || 0),
      },
    };
  }

  function makeStmt(sql: string, params: unknown[] = []): TestD1Statement {
    return {
      _sql: sql,
      _params: params,
      bind(...args: unknown[]) {
        return makeStmt(sql, args);
      },
      async first<T = Record<string, unknown>>() {
        const res = execOne(sql, params);
        return (res.results[0] as T) ?? null;
      },
      async all<T = Record<string, unknown>>() {
        const res = execOne(sql, params);
        return { results: res.results as T[], meta: res.meta };
      },
      async run() {
        return execOne(sql, params);
      },
    };
  }

  return {
    db: sqlite,
    get writeCount() {
      return writeCount;
    },
    resetWriteCount() {
      writeCount = 0;
    },
    prepare(sql: string) {
      return makeStmt(sql, []);
    },
    async batch(stmts: TestD1Statement[]) {
      const tx = sqlite.transaction((items: TestD1Statement[]) =>
        items.map((s) => execOne(s._sql, s._params))
      );
      return tx(stmts);
    },
    close() {
      sqlite.close();
    },
  };
}
