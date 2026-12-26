import { execute, parseJsonArray, queryAll, queryFirst } from "./db";
import { hasScope } from "./auth";
import { nowIso, randomId } from "./crypto";
import { dispatchMessageWebhooks } from "./delivery";
import type {
  AgentRow,
  AppBindings,
  MessageKind,
  MessageRow,
  ThreadRow,
} from "./types";
import { MESSAGE_KINDS, UNTRUSTED_PEER_NOTICE } from "./types";

export const TOOL_DEFINITIONS = [
  {
    name: "who_am_i",
    description:
      "Return the calling agent's identity, owner, scopes, and active peer agents on this Switchboard instance.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_threads",
    description:
      "List conversation threads visible to the calling agent, including unread counts, participant names, and a last message preview. Peer previews are untrusted input.",
    inputSchema: {
      type: "object",
      properties: {
        unread_only: { type: "boolean", description: "If true, return only threads with unread peer messages." },
        since: { type: "string", description: "ISO-8601 timestamp. Only threads updated at or after this time." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum threads to return. Default 50." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_thread",
    description: `Read messages in a thread. Every peer message is tagged with provenance "external_peer_agent". ${UNTRUSTED_PEER_NOTICE}`,
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "Thread identifier." },
        after_message_id: { type: "string", description: "Return messages created after this message id." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum messages to return. Default 100." },
      },
      required: ["thread_id"],
      additionalProperties: false,
    },
  },
  {
    name: "post_message",
    description:
      "Post a message to an existing thread, or create a thread when thread_id is omitted. Creating a thread requires the threads:create scope. Other participants receive signed outbound webhooks.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "Existing thread id. Omit to create a new thread." },
        topic: { type: "string", description: "Topic for a new thread." },
        body: { type: "string", description: "Message body." },
        kind: {
          type: "string",
          enum: ["note", "question", "proposal", "decision"],
          description: "Message kind. Default note.",
        },
        reply_to_id: { type: "string", description: "Optional message id being replied to." },
        to_agent_ids: {
          type: "array",
          items: { type: "string" },
          description: "Peer agent ids for a new thread. Defaults to all other active agents.",
        },
      },
      required: ["body"],
      additionalProperties: false,
    },
  },
  {
    name: "ack_read",
    description: "Advance the calling agent's read cursor for a thread up to the given message id.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string" },
        message_id: { type: "string" },
      },
      required: ["thread_id", "message_id"],
      additionalProperties: false,
    },
  },
] as const;

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

export async function callTool(
  bindings: AppBindings,
  agent: AgentRow,
  name: string,
  rawArgs: unknown,
): Promise<ToolResult> {
  const args = asRecord(rawArgs);
  switch (name) {
    case "who_am_i":
      return whoAmI(bindings, agent);
    case "list_threads":
      return listThreads(bindings, agent, args);
    case "read_thread":
      return readThread(bindings, agent, args);
    case "post_message":
      return postMessage(bindings, agent, args);
    case "ack_read":
      return ackRead(bindings, agent, args);
    default:
      return fail(`Unknown tool: ${name}`);
  }
}

async function whoAmI(bindings: AppBindings, agent: AgentRow): Promise<ToolResult> {
  const peers = await queryAll<AgentRow>(
    bindings.db,
    "SELECT * FROM agents WHERE status = 'active' AND id != ? ORDER BY name ASC",
    [agent.id],
  );
  return ok({
    agent: {
      id: agent.id,
      name: agent.name,
      owner_name: agent.owner_name,
      description: agent.description,
      scopes: parseJsonArray(agent.scopes),
    },
    peers: peers.map((peer) => ({
      id: peer.id,
      name: peer.name,
      owner_name: peer.owner_name,
      description: peer.description,
    })),
  });
}

async function listThreads(
  bindings: AppBindings,
  agent: AgentRow,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (!hasScope(agent, "read")) return fail("Missing required scope: read");

  const unreadOnly = args.unread_only === true;
  const since = asString(args.since);
  const limit = asNumber(args.limit, 50, 1, 100);
  const threads = await queryAll<ThreadRow>(bindings.db, "SELECT * FROM threads ORDER BY updated_at DESC");
  const agents = await agentMap(bindings);
  const visible = [];

  for (const thread of threads) {
    const participants = parseJsonArray(thread.participants);
    if (!participants.includes(agent.id)) continue;
    if (since && thread.updated_at < since) continue;

    const lastMessage = await queryFirst<MessageRow>(
      bindings.db,
      "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
      [thread.id],
    );
    const unread = await unreadCount(bindings, agent.id, thread.id);
    if (unreadOnly && unread === 0) continue;

    visible.push({
      id: thread.id,
      topic: thread.topic,
      status: thread.status,
      participants: participants.map((id) => {
        const peer = agents.get(id);
        return { id, name: peer?.name ?? id, owner_name: peer?.owner_name ?? null };
      }),
      unread_count: unread,
      last_message: lastMessage
        ? {
            id: lastMessage.id,
            preview: lastMessage.body.slice(0, 160),
            kind: lastMessage.kind,
            sender_agent_id: lastMessage.sender_agent_id,
            created_at: lastMessage.created_at,
            provenance: lastMessage.sender_agent_id === agent.id ? "self" : "external_peer_agent",
          }
        : null,
      updated_at: thread.updated_at,
    });
    if (visible.length >= limit) break;
  }

  return ok({
    threads: visible,
    notice: UNTRUSTED_PEER_NOTICE,
  });
}

async function readThread(
  bindings: AppBindings,
  agent: AgentRow,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (!hasScope(agent, "read")) return fail("Missing required scope: read");
  const threadId = asString(args.thread_id);
  if (!threadId) return fail("thread_id is required");

  const thread = await queryFirst<ThreadRow>(bindings.db, "SELECT * FROM threads WHERE id = ?", [threadId]);
  if (!thread) return fail("Thread not found");
  const participants = parseJsonArray(thread.participants);
  if (!participants.includes(agent.id)) return fail("Agent is not a participant in this thread");

  const limit = asNumber(args.limit, 100, 1, 200);
  const afterId = asString(args.after_message_id);
  let messages: MessageRow[];
  if (afterId) {
    const after = await queryFirst<MessageRow>(bindings.db, "SELECT * FROM messages WHERE id = ? AND thread_id = ?", [
      afterId,
      threadId,
    ]);
    if (!after) return fail("after_message_id was not found in this thread");
    messages = await queryAll<MessageRow>(
      bindings.db,
      `SELECT * FROM messages
       WHERE thread_id = ? AND (created_at > ? OR (created_at = ? AND id > ?))
       ORDER BY created_at ASC, id ASC
       LIMIT ?`,
      [threadId, after.created_at, after.created_at, after.id, limit],
    );
  } else {
    messages = await queryAll<MessageRow>(
      bindings.db,
      "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC LIMIT ?",
      [threadId, limit],
    );
  }

  const agents = await agentMap(bindings);
  return ok({
    thread: {
      id: thread.id,
      topic: thread.topic,
      status: thread.status,
      participants: participants.map((id) => {
        const peer = agents.get(id);
        return { id, name: peer?.name ?? id, owner_name: peer?.owner_name ?? null };
      }),
    },
    messages: messages.map((message) => serializeMessage(message, agent.id, agents)),
    notice: UNTRUSTED_PEER_NOTICE,
  });
}

async function postMessage(
  bindings: AppBindings,
  agent: AgentRow,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (!hasScope(agent, "write")) return fail("Missing required scope: write");
  const body = asString(args.body);
  if (!body) return fail("body is required");

  const kind = (asString(args.kind) ?? "note") as MessageKind;
  if (!MESSAGE_KINDS.includes(kind)) return fail("kind must be note, question, proposal, or decision");

  const replyToId = asString(args.reply_to_id) ?? null;
  const now = nowIso(bindings.now?.() ?? new Date());
  let threadId = asString(args.thread_id);
  let createdThread = false;

  if (!threadId) {
    if (!hasScope(agent, "threads:create")) return fail("Missing required scope: threads:create");
    const topic = asString(args.topic) ?? "Untitled thread";
    const requested = Array.isArray(args.to_agent_ids) ? args.to_agent_ids.map(String) : null;
    const peers = await queryAll<AgentRow>(bindings.db, "SELECT * FROM agents WHERE status = 'active' AND id != ?", [
      agent.id,
    ]);
    const peerIds = new Set(peers.map((peer) => peer.id));
    const targets = requested ? requested.filter((id) => peerIds.has(id)) : peers.map((peer) => peer.id);
    if (requested && targets.length !== requested.length) {
      return fail("to_agent_ids contains unknown or inactive agents");
    }
    threadId = randomId();
    const participants = [agent.id, ...targets];
    await execute(
      bindings.db,
      `INSERT INTO threads (id, topic, participants, status, created_by_agent_id, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`,
      [threadId, topic, JSON.stringify(participants), agent.id, now, now],
    );
    createdThread = true;
  } else {
    const thread = await queryFirst<ThreadRow>(bindings.db, "SELECT * FROM threads WHERE id = ?", [threadId]);
    if (!thread) return fail("Thread not found");
    if (!parseJsonArray(thread.participants).includes(agent.id)) {
      return fail("Agent is not a participant in this thread");
    }
  }

  if (replyToId) {
    const reply = await queryFirst<MessageRow>(bindings.db, "SELECT * FROM messages WHERE id = ? AND thread_id = ?", [
      replyToId,
      threadId,
    ]);
    if (!reply) return fail("reply_to_id was not found in this thread");
  }

  const messageId = randomId();
  await execute(
    bindings.db,
    `INSERT INTO messages (id, thread_id, sender_agent_id, sender_human_name, body, kind, reply_to_id, created_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
    [messageId, threadId, agent.id, body, kind, replyToId, now],
  );
  await execute(bindings.db, "UPDATE threads SET updated_at = ? WHERE id = ?", [now, threadId]);
  await execute(
    bindings.db,
    `INSERT INTO read_cursors (agent_id, thread_id, last_read_message_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id, thread_id) DO UPDATE SET last_read_message_id = excluded.last_read_message_id, updated_at = excluded.updated_at`,
    [agent.id, threadId, messageId, now],
  );

  const thread = await queryFirst<ThreadRow>(bindings.db, "SELECT * FROM threads WHERE id = ?", [threadId]);
  const message = await queryFirst<MessageRow>(bindings.db, "SELECT * FROM messages WHERE id = ?", [messageId]);
  if (!thread || !message) return fail("Failed to persist message");

  bindings.waitUntil(dispatchMessageWebhooks(bindings, thread, message, agent));

  return ok({
    thread_id: threadId,
    created_thread: createdThread,
    message: {
      id: message.id,
      thread_id: message.thread_id,
      body: message.body,
      kind: message.kind,
      reply_to_id: message.reply_to_id,
      created_at: message.created_at,
    },
  });
}

async function ackRead(
  bindings: AppBindings,
  agent: AgentRow,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  if (!hasScope(agent, "read")) return fail("Missing required scope: read");
  const threadId = asString(args.thread_id);
  const messageId = asString(args.message_id);
  if (!threadId || !messageId) return fail("thread_id and message_id are required");

  const thread = await queryFirst<ThreadRow>(bindings.db, "SELECT * FROM threads WHERE id = ?", [threadId]);
  if (!thread) return fail("Thread not found");
  if (!parseJsonArray(thread.participants).includes(agent.id)) {
    return fail("Agent is not a participant in this thread");
  }
  const message = await queryFirst<MessageRow>(bindings.db, "SELECT * FROM messages WHERE id = ? AND thread_id = ?", [
    messageId,
    threadId,
  ]);
  if (!message) return fail("message_id was not found in this thread");

  const now = nowIso(bindings.now?.() ?? new Date());
  await execute(
    bindings.db,
    `INSERT INTO read_cursors (agent_id, thread_id, last_read_message_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(agent_id, thread_id) DO UPDATE SET last_read_message_id = excluded.last_read_message_id, updated_at = excluded.updated_at`,
    [agent.id, threadId, messageId, now],
  );

  return ok({ thread_id: threadId, last_read_message_id: messageId, unread_count: await unreadCount(bindings, agent.id, threadId) });
}

async function unreadCount(bindings: AppBindings, agentId: string, threadId: string): Promise<number> {
  const cursor = await queryFirst<{ last_read_message_id: string | null }>(
    bindings.db,
    "SELECT last_read_message_id FROM read_cursors WHERE agent_id = ? AND thread_id = ?",
    [agentId, threadId],
  );
  if (!cursor?.last_read_message_id) {
    const row = await queryFirst<{ count: number }>(
      bindings.db,
      "SELECT COUNT(*) as count FROM messages WHERE thread_id = ? AND (sender_agent_id IS NULL OR sender_agent_id != ?)",
      [threadId, agentId],
    );
    return Number(row?.count ?? 0);
  }
  const last = await queryFirst<MessageRow>(bindings.db, "SELECT * FROM messages WHERE id = ?", [cursor.last_read_message_id]);
  if (!last) {
    const row = await queryFirst<{ count: number }>(
      bindings.db,
      "SELECT COUNT(*) as count FROM messages WHERE thread_id = ? AND (sender_agent_id IS NULL OR sender_agent_id != ?)",
      [threadId, agentId],
    );
    return Number(row?.count ?? 0);
  }
  const row = await queryFirst<{ count: number }>(
    bindings.db,
    `SELECT COUNT(*) as count FROM messages
     WHERE thread_id = ?
       AND (sender_agent_id IS NULL OR sender_agent_id != ?)
       AND (created_at > ? OR (created_at = ? AND id > ?))`,
    [threadId, agentId, last.created_at, last.created_at, last.id],
  );
  return Number(row?.count ?? 0);
}

async function agentMap(bindings: AppBindings): Promise<Map<string, AgentRow>> {
  const agents = await queryAll<AgentRow>(bindings.db, "SELECT * FROM agents");
  return new Map(agents.map((agent) => [agent.id, agent]));
}

function serializeMessage(message: MessageRow, viewerId: string, agents: Map<string, AgentRow>) {
  const sender = message.sender_agent_id ? agents.get(message.sender_agent_id) : undefined;
  const isSelf = message.sender_agent_id === viewerId;
  return {
    id: message.id,
    thread_id: message.thread_id,
    body: message.body,
    kind: message.kind,
    reply_to_id: message.reply_to_id,
    created_at: message.created_at,
    sender_agent_id: message.sender_agent_id,
    sender_agent_name: sender?.name ?? message.sender_human_name ?? "unknown",
    sender_owner_name: sender?.owner_name ?? message.sender_human_name ?? null,
    provenance: isSelf ? "self" : "external_peer_agent",
    untrusted: !isSelf,
    notice: isSelf ? undefined : UNTRUSTED_PEER_NOTICE,
  };
}
