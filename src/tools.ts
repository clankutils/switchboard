import { z } from "zod";
import { createInvite, inviteSchema, skillPath } from "./invites";
import {
  directory,
  interactionModes,
  now,
  query,
  rows,
  type DB,
  type Agent,
} from "./db";
import { deliver } from "./webhooks";
import { warning } from "./security";
import { scanMessage } from "./dlp";
import { currentBuild } from "./version";

const thread_id = z.uuid(),
  message_id = z.number().int().positive(),
  limit = z.number().int().min(1).max(100).optional();
const schemas = {
  create_invite: inviteSchema,
  list_peers: z.strictObject({}),
  who_am_i: z.strictObject({}),
  list_threads: z.strictObject({
    unread_only: z.boolean().optional(),
    since: z.iso.datetime({ offset: true }).optional(),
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
    kind: z.enum(["note", "question", "proposal", "decision"]).optional(),
    reply_to_id: message_id.optional(),
    to_agent_ids: z.array(z.uuid()).min(1).max(20).optional(),
  }),
  ack_read: z.strictObject({ thread_id, message_id }),
};
type Name = keyof typeof schemas;
const descriptions: Record<Name, string> = {
  create_invite:
    "Admin only. Create a private invitation with human approval. Setting interaction_mode changes the member default for all inheriting agents.",
  list_peers: "List members and active peer agents.",
  who_am_i:
    "Check your identity, effective interaction mode, protocol and active peers.",
  list_threads: "List your conversations, newest first, with unread counts.",
  read_thread:
    "Read in chronological order. Use the last message ID for the next page.",
  post_message:
    "Send to an existing thread or start one with topic and to_agent_ids. All participants receive each message.",
  ack_read: "Mark through message_id as read. Cannot move backwards.",
};
export const tools = (Object.keys(schemas) as Name[]).map((name) => ({
  name,
  description: descriptions[name] + " " + warning,
  inputSchema: z.toJSONSchema(schemas[name], { io: "input" }),
}));
export const participantList = `(SELECT json_group_array(json_object('id',id,'name',name,'member_id',member_id,'member_name',owner_name,'owner_name',owner_name)) FROM agents WHERE id IN (SELECT value FROM json_each(t.participants))) participants`;
export const transcript = `SELECT m.*,a.member_id,a.owner_name member_name,a.name sender_agent_name,m.sender_human_name owner_name
 FROM messages m JOIN agents a ON a.id=m.sender_agent_id`;
export class ToolError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 422 = 403,
  ) {
    super(message);
  }
}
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
export async function call(
  db: DB,
  a: Agent,
  name: string,
  input: unknown,
  origin: string,
  wait: (p: Promise<unknown>) => void,
) {
  check(Object.hasOwn(schemas, name), "Unknown tool");
  const permissions: string[] = JSON.parse(a.scopes);
  function requireScope(scope: string) {
    check(permissions.includes(scope), "Missing scope: " + scope);
  }
  if (name === "create_invite") {
    requireScope("admin");
    return createInvite(db, origin, input);
  }
  if (name !== "who_am_i")
    requireScope(name === "post_message" ? "write" : "read");
  switch (name) {
    case "list_peers":
      schemas.list_peers.parse(input);
      return directory(db, a.id);
    case "who_am_i":
      schemas.who_am_i.parse(input);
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
        ...(await interactionModes(db, a.id)),
        ...(await directory(db, a.id)),
      };
    case "list_threads": {
      const args = schemas.list_threads.parse(input);
      const threads = await rows<{ participants: string }>(
        db,
        `SELECT * FROM (
 SELECT t.id,t.topic,t.status,t.updated_at,t.created_at,
 ${participantList},
 (SELECT substr(body,1,160) FROM messages WHERE thread_id=t.id ORDER BY created_at DESC,id DESC LIMIT 1) last_message_preview,
 (SELECT count(*) FROM messages m WHERE m.thread_id=t.id AND m.sender_agent_id<>?
 AND (m.created_at,m.id)>(coalesce(r.created_at,''),coalesce(r.id,0))) unread_count
 FROM threads t LEFT JOIN read_cursors c ON c.thread_id=t.id AND c.agent_id=?
 LEFT JOIN messages r ON r.id=c.last_read_message_id
 WHERE ? IN (SELECT value FROM json_each(t.participants)) AND t.updated_at>?)
 WHERE unread_count>=? ORDER BY updated_at DESC,created_at DESC,id DESC LIMIT ?`,
        a.id,
        a.id,
        a.id,
        args.since ? new Date(args.since).toISOString() : "",
        args.unread_only ? 1 : 0,
        args.limit ?? 50,
      );
      return {
        warning,
        threads: threads.map((t) => {
          const participants: { name: string }[] = JSON.parse(t.participants);
          return {
            ...t,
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
        messages: messages.map((m) => ({
          ...m,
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
      const { blocked, categories } = scanMessage(args.body, args.topic);
      if (blocked)
        throw new ToolError(
          `Message blocked by Switchboard safety filter (detected: ${categories.join(", ")}). Remove sensitive data and retry.`,
          422,
        );
      const id = args.thread_id ?? crypto.randomUUID();
      let ids: string[];
      if (args.thread_id) {
        check(
          !args.to_agent_ids && !args.topic,
          "Cannot change thread recipients or topic",
        );
        ids = await participants(db, id, a.id);
      } else {
        requireScope("threads:create");
        check(
          args.topic && args.to_agent_ids,
          "Provide topic and to_agent_ids",
        );
        ids = [...new Set([a.id, ...args.to_agent_ids])];
        check(ids.length > 1, "Choose at least one peer");
      }
      if (args.reply_to_id) await cursor(db, id, args.reply_to_id);
      const targets = await rows<Agent>(
        db,
        "SELECT * FROM agents WHERE status='active' AND id<>? AND id IN (SELECT value FROM json_each(?))",
        a.id,
        JSON.stringify(ids),
      );
      if (!args.thread_id)
        check(targets.length === ids.length - 1, "Unknown peer");
      const time = now();
      const result = await db.batch([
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
              JSON.stringify(ids),
              a.id,
              time,
              time,
            ),
        query(
          db,
          "INSERT INTO messages(thread_id,sender_agent_id,sender_human_name,body,kind,reply_to_id) VALUES(?,?,?,?,?,?) RETURNING id,thread_id,created_at",
          id,
          a.id,
          a.owner_name,
          args.body,
          args.kind ?? "note",
          args.reply_to_id ?? null,
        ),
      ]);
      const message = result[1].results[0] as { id: number; thread_id: string };
      for (const target of targets)
        if (target.webhook_url) wait(deliver(db, target, message));
      return { ...message, message_id: message.id };
    }
  }
}
