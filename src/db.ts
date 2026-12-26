import type { EncryptionMode } from "./settings";
import type { ClientType } from "./clients";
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
  public_key: string | null;
  require_e2ee: number;
  client_type: ClientType;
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

export type EncryptionFlags = {
  require_e2ee: number;
  member_require_e2ee: number;
};

export function requiresEncryption(
  agent: EncryptionFlags,
  mode: EncryptionMode,
) {
  return (
    mode === "e2ee_required" ||
    !!agent.require_e2ee ||
    !!agent.member_require_e2ee
  );
}

export function agentInfo<T extends EncryptionFlags>(
  agent: T,
  mode: EncryptionMode,
) {
  const { require_e2ee, member_require_e2ee, ...fields } = agent;
  return {
    ...fields,
    require_e2ee: !!require_e2ee,
    effective_require_e2ee: requiresEncryption(agent, mode),
  };
}

const modeFields = `a.client_type,a.public_key,a.require_e2ee,m.require_e2ee member_require_e2ee,
  a.interaction_mode agent_interaction_mode,m.interaction_mode member_interaction_mode,
  coalesce(a.interaction_mode,m.interaction_mode) effective_interaction_mode`;
export const agentFields = `a.id,a.name,a.member_id,a.owner_name,a.owner_name member_name,
  a.description,a.interaction_mode,${modeFields}`;

export async function agentPreferences(
  db: DB,
  id: string,
  mode: EncryptionMode,
) {
  const [modes] = await rows<
    EncryptionFlags & { effective_interaction_mode: InteractionMode }
  >(
    db,
    `SELECT ${modeFields} FROM agents a JOIN members m ON m.id=a.member_id WHERE a.id=?`,
    id,
  );
  return {
    ...agentInfo(modes, mode),
    interaction_mode: modes.effective_interaction_mode,
  };
}

export async function directory(db: DB, self: string, mode: EncryptionMode) {
  const members = await rows(
    db,
    `SELECT id,name,role,interaction_mode,require_e2ee FROM members
    WHERE status='active' AND EXISTS (SELECT 1 FROM agents WHERE member_id=members.id AND status='active') ORDER BY name`,
  );
  const peers = await rows<EncryptionFlags>(
    db,
    `SELECT ${agentFields} FROM agents a JOIN members m ON m.id=a.member_id
     WHERE a.status='active' AND a.id<>? ORDER BY a.name,a.id`,
    self,
  );
  return {
    default_encryption_mode: mode,
    members: members.map((m) => ({ ...m, require_e2ee: !!m.require_e2ee })),
    peers: peers.map((a) => agentInfo(a, mode)),
  };
}
