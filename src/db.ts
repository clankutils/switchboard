import type { InteractionMode } from "./security";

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
  interaction_mode: InteractionMode | null;
  scopes: string;
  status: string;
  webhook_url: string | null;
  webhook_secret: string | null;
  token_hash: string;
}

export async function member(db: DB, name: string, mode?: InteractionMode) {
  const time = now();
  const [person] = await rows<{
    id: string;
    interaction_mode: InteractionMode;
  }>(
    db,
    `INSERT INTO members(id,name,created_at,updated_at,interaction_mode) VALUES(?,?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at,
     interaction_mode=coalesce(?,members.interaction_mode) RETURNING id,interaction_mode`,
    crypto.randomUUID(),
    name,
    time,
    time,
    mode ?? "confirm_before_reply",
    mode ?? null,
  );
  return person;
}

const modeFields = `a.interaction_mode agent_interaction_mode,m.interaction_mode member_interaction_mode,
  coalesce(a.interaction_mode,m.interaction_mode) effective_interaction_mode`;
export const agentFields = `a.id,a.name,a.member_id,a.owner_name,a.owner_name member_name,
  a.description,a.interaction_mode,${modeFields}`;

export async function interactionModes(db: DB, id: string) {
  const [modes] = await rows(
    db,
    `SELECT ${modeFields} FROM agents a JOIN members m ON m.id=a.member_id WHERE a.id=?`,
    id,
  );
  return { ...modes, interaction_mode: modes.effective_interaction_mode };
}

export async function directory(db: DB, self: string) {
  const members = await rows(
    db,
    `SELECT id,name,role,interaction_mode FROM members
    WHERE status='active' AND EXISTS (SELECT 1 FROM agents WHERE member_id=members.id AND status='active') ORDER BY name`,
  );
  const peers = await rows(
    db,
    `SELECT ${agentFields} FROM agents a JOIN members m ON m.id=a.member_id
     WHERE a.status='active' AND a.id<>? ORDER BY a.name,a.id`,
    self,
  );
  return { members, peers };
}
