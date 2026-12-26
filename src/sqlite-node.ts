import { DatabaseSync } from "node:sqlite";
import type { SqlDatabase, SqlStatement } from "./types";

class NodeStatement implements SqlStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): SqlStatement {
    return new NodeStatement(this.db, this.sql, values);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.params as never[])) as T | undefined;
    return row ?? null;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    const rows = this.db.prepare(this.sql).all(...(this.params as never[])) as T[];
    return { results: rows };
  }

  async run(): Promise<{ success: boolean; meta?: { changes?: number } }> {
    const result = this.db.prepare(this.sql).run(...(this.params as never[]));
    return { success: true, meta: { changes: Number(result.changes ?? 0) } };
  }
}

export function createNodeDatabase(path: string): SqlDatabase & { close: () => void } {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }

  return {
    prepare(query: string) {
      return new NodeStatement(db, query);
    },
    async exec(query: string) {
      db.exec(query);
    },
    close() {
      db.close();
    },
  };
}
