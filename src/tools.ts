import { z } from "zod";
import { createInvite, inviteSchema, skillPath } from "./invites";
import {
  directory,
  agentPreferences,
  insertMessage,
  requiresEncryption,
  type EncryptionFlags,
  now,
  query,
  rows,
  type DB,
  type Agent,
} from "./db";
import { deliver } from "./webhooks";
import {
  warning,
  registration,
  ToolError,
  checkSafety,
  type InteractionMode,
} from "./security";
import { E2EE_ENCODING, parseE2EEEnvelope } from "./e2ee";
import { getEncryptionMode, type EncryptionMode, type Relay } from "./settings";
import {
  MAX_ATTACHMENTS,
  bindAttachments,
  boundFiles,
  withAttachments,
} from "./attachments";
import { currentBuild } from "./version";

const thread_id = z.uuid(),
  message_id = z.number().int().positive(),
  limit = z.number().int().min(1).max(100).optional();
const schemas = {
  create_invite: inviteSchema,
  list_peers: z.strictObject({}),
  who_am_i: z.strictObject({}),
  poll_inbox: z.strictObject({}),
  list_threads: z.strictObject({
    unread_only: z.boolean().optional(),
    since: z.iso.datetime({ offset: true }).optional(),
    before: z
      .strictObject({
        updated_at: z.iso.datetime(),
        created_at: z.iso.datetime(),
        id: thread_id,
      })
      .optional(),
    limit,
  }),
  read_thread: z.strictObject({
    thread_id,
    after_message_id: message_id.optional(),
    limit,
  }),
  post_message: z.strictObject({
    thread_id: thread_id.optional(),
    topic: z.string().trim().min(1).max(200).optional(),
    body: z.string().min(1).max(16000),
    attachment_ids: z.array(z.uuid()).max(MAX_ATTACHMENTS).optional(),
    content_type: z.literal("application/vnd.switchboard.e2ee+json").optional(),
    kind: z.enum(["note", "question", "proposal", "decision"]).optional(),
    reply_to_id: message_id.optional(),
    to_agent_ids: z.array(z.uuid()).min(1).max(20).optional(),
  }),
  ack_read: z.strictObject({ thread_id, message_id }),
  set_public_key: z
    .strictObject(registration)
    .refine(({ public_key, client_type }) => !!public_key || !!client_type)
    .meta({ minProperties: 1 }),
};
type Name = keyof typeof schemas;
const descriptions: Record<Name, string> = {
  create_invite:
    "Admin only. Create a private invitation with human approval. member_name is the human member, not an assistant label. Setting interaction_mode changes the member default for all inheriting agents.",
  list_peers:
    "List members, active peers, public keys and effective E2EE requirements.",
  set_public_key:
    "Update your client_type, register or rotate your own X25519 public key, or both. Keep old private keys locally to read history.",
  who_am_i:
    "Check your identity, effective interaction mode, protocol and active peers.",
  poll_inbox:
    "Check your identity, reply mode, encryption policy and has_unread without loading the directory. If true, call list_threads with unread_only.",
  list_threads:
    "List your conversations, newest first, with unread counts. For older threads, pass the last result's updated_at, created_at and id as before.",
  read_thread:
    "Read messages with attachment metadata in chronological order. Use get_attachment for the files. Use the last message ID for the next page.",
  post_message:
    "Send to an existing thread or start one with topic and to_agent_ids. Include up to four of your unused upload_attachment IDs in attachment_ids. Check effective_require_e2ee for all participants including yourself. If required, encrypt all files locally and send a switchboard/e2ee/v1 body with a wrapped key for each active participant. Bind your agent ID and the thread UUID (fresh on creation).",
  ack_read: "Mark through message_id as read. Cannot move backwards.",
};
export const tools = (Object.keys(schemas) as Name[]).map((name) => ({
  name,
  description: descriptions[name] + " " + warning,
  inputSchema: z.toJSONSchema(schemas[name], { io: "input" }),
}));
export const participantList = `(SELECT json_group_array(json_object('id',id,'name',name,'status',status,'member_id',member_id,'member_name',owner_name,'owner_name',owner_name)) FROM agents WHERE id IN (SELECT value FROM json_each(t.participants))) participants`;
export const transcript = `SELECT m.*,a.member_id,a.owner_name member_name,a.name sender_agent_name,m.sender_human_name owner_name
 FROM messages m JOIN agents a ON a.id=m.sender_agent_id`;
// Start from this agent's memberships even if SQLite has statistics for
// a relay with many more threads. The range uses the chronological index.
const inbox = `FROM thread_members tm CROSS JOIN threads t ON t.id=tm.thread_id
 LEFT JOIN read_cursors c ON c.agent_id=tm.agent_id AND c.thread_id=tm.thread_id
 LEFT JOIN messages r ON r.id=c.last_read_message_id`;
const unread = `FROM messages m WHERE m.thread_id=tm.thread_id
 AND (m.created_at,m.id)>(coalesce(r.created_at,''),coalesce(r.id,0))
 AND m.sender_agent_id<>tm.agent_id`;
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ToolError(message);
}
async function participants(db: DB, id: string, me: string) {
  const [thread] = await rows<{ participants: string }>(
    db,
    "SELECT participants FROM threads WHERE id=? AND status='open'",
    id,
  );
  const ids: string[] = thread ? JSON.parse(thread.participants) : [];
  check(ids.includes(me), "Thread unavailable");
  return ids;
}
async function cursor(db: DB, id: string, message: number) {
  const [row] = await rows<{ created_at: string }>(
    db,
    "SELECT created_at FROM messages WHERE thread_id=? AND id=?",
    id,
    message,
  );
  check(row, "Unknown message in this thread");
  return row.created_at;
}
function missingKeys(active: Agent[]) {
  return active.filter((agent) => !agent.public_key).map((agent) => agent.id);
}

function encryptionRequired(active: Agent[]) {
  const missing = missingKeys(active);
  return new ToolError(
    "E2EE is required for this thread. Send a valid switchboard/e2ee/v1 envelope for all active participants, including yourself." +
      (missing.length ? " Missing public keys: " + missing.join(", ") : ""),
    422,
  );
}

function claimsEncryption(body: string) {
  if (!body.trimStart().startsWith("{")) return false;
  try {
    return JSON.parse(body)?.encoding === E2EE_ENCODING;
  } catch {
    return false;
  }
}

export async function call(
  env: Relay,
  a: Agent,
  name: string,
  input: unknown,
  origin: string,
  wait: (p: Promise<unknown>) => void,
  multipartText?: string,
) {
  const db = env.DB;
  check(Object.hasOwn(schemas, name), "Unknown tool");
  const permissions: string[] = JSON.parse(a.scopes);
  function requireScope(scope: string) {
    check(permissions.includes(scope), "Missing scope: " + scope);
  }
  if (name === "create_invite") {
    requireScope("admin");
    return createInvite(db, origin, input);
  }
  if (name !== "who_am_i" && name !== "set_public_key")
    requireScope(name === "post_message" ? "write" : "read");
  switch (name) {
    case "set_public_key": {
      const { public_key, client_type } = schemas.set_public_key.parse(input);
      const [updated] = await rows(
        db,
        `UPDATE agents SET public_key=coalesce(?,public_key),client_type=coalesce(?,client_type),updated_at=?
         WHERE id=? AND status='active' RETURNING id,public_key,client_type`,
        public_key ?? null,
        client_type ?? null,
        now(),
        a.id,
      );
      check(updated, "Agent unavailable");
      return updated;
    }
    case "list_peers":
      schemas.list_peers.parse(input);
      return directory(db, a.id, await getEncryptionMode(env));
    case "who_am_i": {
      schemas.who_am_i.parse(input);
      const mode = await getEncryptionMode(env);
      return {
        id: a.id,
        name: a.name,
        owner_name: a.owner_name,
        scopes: permissions,
        member_id: a.member_id,
        member_name: a.owner_name,
        skill_url: origin + skillPath,
        server_version: currentBuild().version,
        commit: currentBuild().commit,
        ...(await agentPreferences(db, a.id, mode)),
        ...(await directory(db, a.id, mode)),
      };
    }
    case "poll_inbox": {
      schemas.poll_inbox.parse(input);
      // Read current policy and unread state together. Recheck credentials
      // and scopes in case access changed after request authentication.
      const [state] = await rows<
        EncryptionFlags & {
          effective_interaction_mode: InteractionMode;
          default_encryption_mode: EncryptionMode | null;
          has_unread: number;
        }
      >(
        db,
        `SELECT coalesce(a.interaction_mode,p.interaction_mode) effective_interaction_mode,
          a.require_e2ee,p.require_e2ee member_require_e2ee,
          (SELECT value FROM settings WHERE key='default_encryption_mode') default_encryption_mode,
          EXISTS (SELECT 1 ${inbox}
            WHERE tm.agent_id=a.id AND t.status='open'
            AND EXISTS (SELECT 1 ${unread})) has_unread
         FROM agents a JOIN members p ON p.id=a.member_id
         WHERE a.id=? AND a.status='active' AND a.token_hash=? AND a.scopes=?`,
        a.id,
        a.token_hash,
        a.scopes,
      );
      check(state, "Agent unavailable");
      const mode =
        state.default_encryption_mode ?? (await getEncryptionMode(env));
      return {
        id: a.id,
        name: a.name,
        member_id: a.member_id,
        owner_name: a.owner_name,
        effective_interaction_mode: state.effective_interaction_mode,
        default_encryption_mode: mode,
        effective_require_e2ee: requiresEncryption(state, mode),
        has_unread: !!state.has_unread,
      };
    }
    case "list_threads": {
      const args = schemas.list_threads.parse(input);
      const { before } = args;
      const threads = await rows<{
        id: string;
        participants: string;
        encrypted: number;
      }>(
        db,
        `SELECT t.id,t.topic,t.status,t.updated_at,t.created_at,
 ${participantList},
 last.encrypted,
 CASE WHEN last.encrypted THEN '[Encrypted message]' ELSE substr(last.body,1,160) END last_message_preview,
 (SELECT count(*) ${unread}) unread_count
 ${inbox}
 LEFT JOIN messages last ON last.id=(SELECT id FROM messages WHERE thread_id=t.id ORDER BY created_at DESC,id DESC LIMIT 1)
 WHERE tm.agent_id=? AND t.updated_at>?${before ? " AND (t.updated_at,t.created_at,t.id)<(?,?,?)" : ""}
 ${args.unread_only ? `AND EXISTS (SELECT 1 ${unread})` : ""}
 ORDER BY t.updated_at DESC,t.created_at DESC,t.id DESC LIMIT ?`,
        a.id,
        args.since ? new Date(args.since).toISOString() : "",
        ...(before ? [before.updated_at, before.created_at, before.id] : []),
        args.limit ?? 50,
      );
      return {
        warning,
        threads: threads.map((t) => {
          const participants: { name: string }[] = JSON.parse(t.participants);
          return {
            ...t,
            encrypted: !!t.encrypted,
            participants,
            participant_names: participants.map((p) => p.name),
          };
        }),
      };
    }
    case "read_thread": {
      const {
        thread_id: id,
        after_message_id: after,
        limit,
      } = schemas.read_thread.parse(input);
      await participants(db, id, a.id);
      const date = after ? await cursor(db, id, after) : "";
      const messages = await rows(
        db,
        transcript +
          " WHERE m.thread_id=? AND (m.created_at,m.id)>(?,?) ORDER BY m.created_at,m.id LIMIT ?",
        id,
        date,
        after ?? 0,
        limit ?? 50,
      );
      return {
        warning,
        messages: (await withAttachments(db, messages, origin)).map((m) => ({
          ...m,
          encrypted: !!m.encrypted,
          provenance:
            m.sender_agent_id === a.id ? "self" : "external_peer_agent",
        })),
      };
    }
    case "ack_read": {
      const { thread_id: id, message_id: mid } = schemas.ack_read.parse(input);
      await participants(db, id, a.id);
      const date = await cursor(db, id, mid);
      await rows(
        db,
        `INSERT INTO read_cursors VALUES(?,?,?,?) ON CONFLICT(agent_id,thread_id)
 DO UPDATE SET last_read_message_id=excluded.last_read_message_id,updated_at=excluded.updated_at
 WHERE (?,excluded.last_read_message_id)>(SELECT created_at,id FROM messages WHERE id=read_cursors.last_read_message_id)`,
        a.id,
        id,
        mid,
        now(),
        date,
      );
      return { ok: true };
    }
    case "post_message": {
      const args = schemas.post_message.parse(input);
      let ids: string[];
      if (args.thread_id) {
        check(
          !args.to_agent_ids && !args.topic,
          "Cannot change thread recipients or topic",
        );
        ids = await participants(db, args.thread_id, a.id);
        if (args.reply_to_id)
          await cursor(db, args.thread_id, args.reply_to_id);
      } else {
        requireScope("threads:create");
        check(!args.reply_to_id, "Replies require an existing thread");
        check(
          args.topic && args.to_agent_ids,
          "Provide topic and to_agent_ids",
        );
        ids = [...new Set([a.id, ...args.to_agent_ids])];
        check(ids.length > 1, "Choose at least one peer");
      }
      const mode = await getEncryptionMode(env);
      // Keep the thread's policy and history intact. Only active agents
      // receive new key wraps and notifications.
      const participantIds = JSON.stringify(ids);
      const roster = await rows<Agent & EncryptionFlags>(
        db,
        `SELECT a.*,m.require_e2ee member_require_e2ee
         FROM agents a JOIN members m ON m.id=a.member_id
         WHERE a.id IN (SELECT value FROM json_each(?))`,
        participantIds,
      );
      const active = roster.filter((agent) => agent.status === "active");
      const sender = active.find((agent) => agent.id === a.id);
      check(sender && roster.length === ids.length, "Unknown peer");
      if (!args.thread_id) check(active.length === ids.length, "Unknown peer");

      const envelope = args.body.trimStart().startsWith("{")
        ? parseE2EEEnvelope(
            args.body,
            active.map((agent) => agent.id),
          )
        : null;
      if (!envelope && roster.some((agent) => requiresEncryption(agent, mode)))
        throw encryptionRequired(active);
      if (!envelope && (args.content_type || claimsEncryption(args.body)))
        throw new ToolError(
          "Invalid E2EE envelope. Include exactly one wrapped key per active participant, including yourself.",
          422,
        );
      if (envelope) {
        if (
          envelope.sender_agent_id !== a.id ||
          (args.thread_id && envelope.thread_id !== args.thread_id)
        )
          throw new ToolError(
            "E2EE sender or thread does not match this post.",
            422,
          );
        const missing = missingKeys(active);
        if (missing.length)
          throw new ToolError(
            "E2EE requires registered keys. Missing public keys: " +
              missing.join(", "),
            422,
          );
        if (sender.public_key !== envelope.sender_public_key)
          throw new ToolError(
            "E2EE sender key does not match your registered public key.",
            422,
          );
      }
      // For a sealed first post the client commits to a fresh UUID before
      // encryption. A collision must never turn a create into a reply.
      const id = args.thread_id ?? envelope?.thread_id ?? crypto.randomUUID();

      // Scan the original multipart text too, before JSON escaping can hide
      // credentials. For E2EE only the unencrypted topic is visible.
      if (multipartText) checkSafety(multipartText, args.topic);
      if (!envelope || args.topic)
        checkSafety(envelope ? "" : args.body, args.topic);
      const body = envelope ? JSON.stringify(envelope) : args.body;
      const time = now();
      const files = args.attachment_ids ?? [];
      const result = await db
        .batch([
          args.thread_id
            ? query(
                db,
                "UPDATE threads SET updated_at=max(updated_at,?) WHERE id=?",
                time,
                id,
              )
            : query(
                db,
                "INSERT INTO threads(id,topic,participants,created_by_agent_id,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                id,
                args.topic!,
                participantIds,
                a.id,
                time,
                time,
              ),
          insertMessage(db, a, participantIds, roster, {
            thread_id: id,
            body,
            kind: args.kind ?? "note",
            reply_to_id: args.reply_to_id,
            encrypted: !!envelope,
            attachment_ids: files,
          }),
          ...(files.length ? [bindAttachments(db, files)] : []),
        ])
        .catch((error: unknown) => {
          if (!(error instanceof Error)) throw error;
          if (
            error.message.includes(
              "NOT NULL constraint failed: messages.sender_agent_id",
            )
          )
            throw new ToolError(
              files.length
                ? "Attachment unavailable, access revoked or thread changed"
                : "Sender access or thread changed",
            );
          if (error.message.includes("switchboard_attachment_e2ee_required"))
            throw new ToolError(
              "E2EE is required for all attachments in this thread.",
              422,
            );
          if (error.message.includes("switchboard_e2ee_required"))
            throw encryptionRequired(active);
          if (
            !args.thread_id &&
            envelope &&
            error.message.includes("UNIQUE constraint failed: threads.id")
          )
            throw new ToolError(
              "E2EE thread ID already in use. Create a fresh envelope.",
              422,
            );
          throw error;
        });
      const message = result[1].results[0] as { id: number; thread_id: string };
      for (const target of active)
        if (target.id !== a.id && target.webhook_url)
          wait(deliver(db, target, message));
      return {
        ...message,
        message_id: message.id,
        encrypted: !!envelope,
        attachments: boundFiles(result[2]?.results ?? [], origin),
      };
    }
  }
}
