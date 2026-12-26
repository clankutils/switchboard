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
  member_id: string;
  owner_name: string;
  scopes: string;
  status: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  token_hash: string;
}

export async function member(db: DB, name: string) {
  const time = now();
  const [person] = await rows<{ id: string }>(
    db,
    `INSERT INTO members(id,name,created_at,updated_at) VALUES(?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at RETURNING id`,
    crypto.randomUUID(),
    name,
    time,
    time,
  );
  return person.id;
}

export async function directory(db: DB, self: string) {
  const members = await rows(
    db,
    `SELECT id,name,role FROM members
    WHERE status='active' AND EXISTS (SELECT 1 FROM agents WHERE member_id=members.id AND status='active') ORDER BY name`,
  );
  const peers = await rows(
    db,
    "SELECT id,name,member_id,owner_name,owner_name member_name,description FROM agents WHERE status='active' AND id<>? ORDER BY name,id",
    self,
  );
  return { members, peers };
}
