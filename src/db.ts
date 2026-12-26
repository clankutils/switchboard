import type { SqlDatabase } from "./types";

export async function queryAll<T>(db: SqlDatabase, sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await db.prepare(sql).bind(...params).all<T>();
  return result.results ?? [];
}

export async function queryFirst<T>(db: SqlDatabase, sql: string, params: unknown[] = []): Promise<T | null> {
  return db.prepare(sql).bind(...params).first<T>();
}

export async function execute(db: SqlDatabase, sql: string, params: unknown[] = []): Promise<void> {
  await db.prepare(sql).bind(...params).run();
}

export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function wrapD1(db: SqlDatabase): SqlDatabase {
  return db;
}
