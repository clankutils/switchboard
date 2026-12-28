import type { EncryptionMode } from "./settings";
import type { ClientType } from "./clients";
import type { InteractionMode } from "./security";

export type Value = string | number | null;
export interface Result {
  results: unknown[];
  meta?: { rows_read?: number; rows_written?: number };
}
export interface Statement {
  bind(...values: Value[]): Statement;
  all(): Promise<Result>;
}
export interface DB {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<Result[]>;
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

export function insertMessage(
  db: DB,
  sender: Agent,
  participants: string,
  roster: Agent[],
  message: {
    thread_id: string;
    body: string;
    kind: string;
    reply_to_id?: number;
    encrypted: boolean;
    attachment_ids: string[];
  },
) {
  // Compare the credentials and scopes checked at authentication, and every
  // participant's status at preflight. A missing sender yields NULL, so the
  // existing NOT NULL constraint aborts the entire batch, including the thread.
  const statuses = Object.fromEntries(roster.map((a) => [a.id, a.status]));
  return query(
    db,
    `WITH authorized AS (
       SELECT a.id FROM agents a JOIN threads t ON t.id=?
       WHERE a.id=? AND a.status='active' AND a.token_hash=? AND a.scopes=?
         AND t.status='open' AND json(t.participants)=?
         AND (SELECT count(*) FROM attachments
              WHERE id IN (SELECT value FROM json_each(?))
              AND uploader_id=a.id AND message_id IS NULL AND ready=1)=?
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?) expected
           LEFT JOIN agents peer ON peer.id=expected.key
           WHERE peer.status IS NOT expected.value
         )
     )
     INSERT INTO messages(thread_id,sender_agent_id,sender_human_name,body,kind,reply_to_id,encrypted)
     VALUES(?,(SELECT id FROM authorized),?,?,?,?,?) RETURNING id,thread_id,created_at`,
    message.thread_id,
    sender.id,
    sender.token_hash,
    sender.scopes,
    participants,
    JSON.stringify(message.attachment_ids),
    message.attachment_ids.length,
    JSON.stringify(statuses),
    message.thread_id,
    sender.owner_name,
    message.body,
    message.kind,
    message.reply_to_id ?? null,
    Number(message.encrypted),
  );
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
