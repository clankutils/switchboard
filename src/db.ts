export type Value = string | number | null;
export interface Statement {
  bind(...values: Value[]): Statement;
  all(): Promise<{ results: unknown[] }>;
}
export interface DB {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<{ results: unknown[] }[]>;
}
export const now = () => new Date().toISOString();
export function query(db: DB, sql: string, ...args: Value[]) {
  const stmt = db.prepare(sql);
  return args.length ? stmt.bind(...args) : stmt;
}
export async function rows<T = Record<string, Value>>(
  db: DB,
  sql: string,
  ...args: Value[]
) {
  return (await query(db, sql, ...args).all()).results as T[];
}
export interface Agent {
  id: string;
  name: string;
  owner_name: string;
  scopes: string;
  status: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  token_hash: string;
}
