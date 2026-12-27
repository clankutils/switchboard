import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  MAX_ATTACHMENTS,
  discardUploads,
  uploadAttachment,
  type Attachment,
} from "./attachments";
import type { Env } from "./app";
import { rows } from "./db";
import { E2EE_ENCODING } from "./e2ee";
import { mimeTypes } from "./files";
import { ToolError } from "./security";
import { call } from "./tools";
import { currentBuild } from "./version";

const cardPath = "/.well-known/agent.json";
const transport = "/a2a";

export const a2aUrls = (origin: string) => ({
  a2a_url: origin + transport,
  agent_card_url: origin + cardPath,
});

// Public discovery must never depend on the directory or the caller's identity.
function agentCard(origin: string) {
  return {
    name: "Switchboard",
    description:
      "A private relay for exchanging messages between personal agents.",
    url: origin + transport,
    version: currentBuild().version,
    protocolVersion: "0.3.0",
    preferredTransport: "JSONRPC",
    capabilities: { streaming: false, pushNotifications: false },
    authentication: { schemes: ["Bearer"] },
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    security: [{ bearerAuth: [] }],
    defaultInputModes: mimeTypes,
    defaultOutputModes: mimeTypes,
    skills: [
      {
        id: "relay_message",
        name: "Relay a message",
        description:
          "Use message/send with text, data or file parts. Send file.bytes as base64 with name and mimeType, or file.uri from your own unused relay upload.",
        tags: ["messaging"],
      },
      {
        id: "list_peers",
        name: "List peers",
        description: "Use peers/list to find active peers and their members.",
        tags: ["directory"],
      },
      {
        id: "read_thread",
        name: "Read a thread",
        description:
          "Use tasks/list for unread counts and tasks/get for message history.",
        tags: ["threads"],
      },
    ],
  };
}

const inlinePart = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().min(1) }),
  z.object({
    kind: z.literal("data"),
    data: z.record(z.string(), z.unknown()),
  }),
]);
const filePart = z.object({
  kind: z.literal("file"),
  file: z.union([
    z.strictObject({
      name: z.string(),
      mimeType: z.string(),
      bytes: z.string(),
    }),
    z.strictObject({
      uri: z.string(),
      name: z.string().optional(),
      mimeType: z.string().optional(),
    }),
  ]),
  metadata: z.object({ encrypted: z.boolean().optional() }).optional(),
});
const parts = z
  .array(z.discriminatedUnion("kind", [inlinePart, filePart]))
  .min(1);
const threadRef = {
  contextId: z.uuid().optional(),
  thread_id: z.uuid().optional(),
};
const routing = {
  ...threadRef,
  metadata: z
    .object({
      ...threadRef,
      topic: z.string().optional(),
      to_agent_ids: z.array(z.string()).optional(),
    })
    .optional(),
};
const sendParams = z.object({
  ...routing,
  message: z.object({
    ...routing,
    kind: z.literal("message").optional(),
    role: z.enum(["user", "agent"]).optional(),
    messageId: z.string().optional(),
    taskId: z.uuid().optional(),
    parts,
  }),
});

function destination(args: z.infer<typeof sendParams>) {
  const { message: m, metadata } = args;
  const ids = new Set<string>();
  for (const ref of [args, m, metadata, m.metadata]) {
    if (ref?.contextId) ids.add(ref.contextId);
    if (ref?.thread_id) ids.add(ref.thread_id);
  }
  if (m.taskId) ids.add(m.taskId);
  if (ids.size > 1) throw new ToolError("Conflicting thread IDs");
  for (const field of ["topic", "to_agent_ids"] as const) {
    if (
      metadata?.[field] !== undefined &&
      m.metadata?.[field] !== undefined &&
      JSON.stringify(metadata[field]) !== JSON.stringify(m.metadata[field])
    )
      throw new ToolError("Conflicting " + field);
  }
  return {
    thread_id: ids.values().next().value,
    topic: m.metadata?.topic ?? metadata?.topic,
    to_agent_ids: m.metadata?.to_agent_ids ?? metadata?.to_agent_ids,
  };
}

const getParams = z.strictObject({
  id: z.uuid(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  historyLength: z.int().min(0).max(100).optional(),
  after_message_id: z.int().positive().optional(),
  limit: z.int().min(1).max(100).optional(),
});

// Only the versioned envelope reserves a prefix in the shared text body.
// Unmarked JSON (including an a2aParts field) is ordinary relay text.
const encoding = "switchboard/a2a-parts/v1";
const prefix = `{"encoding":"${encoding}",`;
function encode(input: z.infer<typeof inlinePart>[]) {
  const [part] = input;
  if (
    input.length === 1 &&
    part.kind === "data" &&
    part.data.encoding === E2EE_ENCODING
  )
    return JSON.stringify(part.data);
  if (
    input.length === 1 &&
    part.kind === "text" &&
    !part.text.startsWith(prefix)
  )
    return part.text;
  return JSON.stringify({ encoding, parts: input });
}
export const fileOnlyBody = encode([]);

function decode(body: string, hasFiles: boolean) {
  if (body.startsWith(prefix)) {
    try {
      // Never turn peer-supplied JSON into a file URI. Only bound rows are files.
      const parsed = z.array(inlinePart).safeParse(JSON.parse(body).parts);
      if (
        parsed.success &&
        (hasFiles || parsed.data.length) &&
        encode(parsed.data) === body
      )
        return parsed.data;
    } catch {
      // Plain HTTP and MCP messages may contain arbitrary text.
    }
  }
  return [{ kind: "text", text: body }];
}

function task(id: string, metadata = {}) {
  return {
    kind: "task",
    id,
    contextId: id,
    status: { state: "completed" },
    metadata,
  };
}
type Message = {
  attachments: Attachment[];
  id: number;
  thread_id: string;
  body: string;
  encrypted: boolean;
  provenance: string;
  sender_agent_id: string;
  sender_agent_name: string;
  member_id: string;
  member_name: string;
  owner_name: string;
};
function message({ id, thread_id, body, attachments, ...metadata }: Message) {
  return {
    kind: "message",
    messageId: String(id),
    contextId: thread_id,
    taskId: thread_id,
    role: metadata.provenance === "self" ? "user" : "agent",
    parts: [
      ...decode(body, attachments.length > 0),
      ...attachments.map(
        ({ filename, content_type, download_url, ...metadata }) => ({
          kind: "file",
          file: { name: filename, mimeType: content_type, uri: download_url },
          metadata,
        }),
      ),
    ],
    metadata: { message_id: id, ...metadata },
  };
}

// Resolve only canonical relay upload references. Never fetch a peer's URL.
function uploadId(uri: string, origin: string) {
  const path = uri.startsWith(origin + "/") ? uri.slice(origin.length) : uri;
  return z.uuid().parse(/^\/api\/attachments\/([^/]+)$/.exec(path)?.[1]);
}

async function dispatch(
  c: Context<Env>,
  origin: string,
  method: string,
  params: unknown,
) {
  const agent = c.get("agent");
  const run = (tool: string, args: unknown, multipartText?: string) =>
    call(
      c.env,
      agent,
      tool,
      args,
      origin,
      (p) => c.executionCtx.waitUntil(p),
      multipartText,
    );

  switch (method) {
    case "peers/list":
      return run("list_peers", params);
    case "tasks/list": {
      const { warning, threads } = (await run("list_threads", params)) as {
        warning: string;
        threads: {
          id: string;
          participants: { name: string }[];
          participant_names: string[];
        }[];
      };
      return {
        warning,
        tasks: threads.map(({ id, ...summary }) => task(id, summary)),
      };
    }
    case "tasks/get": {
      const { id, historyLength, limit, after_message_id } =
        getParams.parse(params);
      if (historyLength !== undefined && (limit || after_message_id))
        throw new ToolError("Choose historyLength or cursor pagination");
      const read = async (limit?: number, after_message_id?: number) =>
        (await run("read_thread", {
          thread_id: id,
          limit,
          after_message_id,
        })) as { warning: string; messages: Message[] };
      const page = await read(
        historyLength === 0 ? 1 : (historyLength ?? limit),
        after_message_id,
      );
      const { warning } = page;
      let { messages } = page;
      // A2A requests the newest N messages. Only look up a tail cursor after
      // read_thread has authorized this participant and returned a full page.
      if (historyLength === 0) messages = [];
      else if (historyLength && messages.length === historyLength) {
        const [cursor] = await rows<{ id: number }>(
          c.env.DB,
          "SELECT id FROM messages WHERE thread_id=? ORDER BY created_at DESC,id DESC LIMIT 1 OFFSET ?",
          id,
          historyLength,
        );
        if (cursor) messages = (await read(historyLength, cursor.id)).messages;
      }
      return { ...task(id, { warning }), history: messages.map(message) };
    }
    case "message/send": {
      const args = sendParams.parse(params);
      const target = destination(args);
      const inline = args.message.parts.filter((p) => p.kind !== "file");
      const files = args.message.parts.filter((p) => p.kind === "file");
      if (files.length > MAX_ATTACHMENTS)
        throw new ToolError("Too many attachments", 422);
      const body = encode(inline);
      const multipartText = body.startsWith(prefix)
        ? inline.map((p) => (p.kind === "text" ? p.text : "")).join("\n")
        : undefined;
      const staged: string[] = [];
      let sent;
      try {
        const attachment_ids: string[] = [];
        for (const { file, metadata } of files) {
          if ("uri" in file) {
            attachment_ids.push(uploadId(file.uri, origin));
          } else {
            const uploaded = await uploadAttachment(
              c.env,
              agent,
              {
                filename: file.name,
                content_type: file.mimeType,
                data_base64: file.bytes,
                encrypted: metadata?.encrypted,
              },
              origin,
            );
            staged.push(uploaded.id);
            attachment_ids.push(uploaded.id);
          }
        }
        sent = (await run(
          "post_message",
          {
            ...target,
            body,
            attachment_ids,
          },
          multipartText,
        )) as Pick<Message, "id" | "thread_id" | "encrypted" | "attachments">;
      } catch (err) {
        await discardUploads(c.env, staged);
        throw err;
      }
      // Sending requires write only. Never fetch prior messages on this path.
      const own = message({
        ...sent,
        body,
        provenance: "self",
        sender_agent_id: agent.id,
        sender_agent_name: agent.name,
        member_id: agent.member_id,
        member_name: agent.owner_name,
        owner_name: agent.owner_name,
      });
      return { ...task(sent.thread_id), history: [own] };
    }
  }
}

const requestId = z.union([z.string(), z.number(), z.null()]);
const rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: requestId.optional(),
  method: z.string(),
  params: z.unknown().optional(),
});
function error(data: unknown, code: number, message: string) {
  const id = z.object({ id: requestId }).safeParse(data).data?.id ?? null;
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export function mountA2A(
  app: Hono<Env>,
  originOf: (c: Context<Env>) => string,
  authenticate: MiddlewareHandler<Env>,
  uploadLimit: MiddlewareHandler<Env>,
) {
  for (const path of [cardPath, "/.well-known/agent-card.json"])
    app.get(path, (c) => c.json(agentCard(originOf(c))));

  app.post(
    transport,
    async (c, next) => {
      const denied = await authenticate(c, next);
      if (!denied) return;
      // Retain small request IDs without parsing a denied file upload.
      let data = null;
      await bodyLimit({ maxSize: 128 * 1024, onError: () => denied })(
        c,
        async () => {
          data = await c.req.json().catch(() => null);
        },
      );
      const { error: reason } = await denied.json();
      return denied.status === 429
        ? c.json(error(data, -32029, reason), 429)
        : c.json(error(data, -32001, reason), 401);
    },
    uploadLimit,
    async (c) => {
      let data;
      try {
        data = await c.req.json();
      } catch {
        return c.json(error(null, -32700, "Parse error"));
      }
      const parsed = rpc.safeParse(data);
      if (!parsed.success)
        return c.json(error(data, -32600, "Invalid Request"));
      const { method, id, params = {} } = parsed.data;
      try {
        const result = await dispatch(c, originOf(c), method, params);
        if (id === undefined) return c.body(null, 202);
        if (result === undefined)
          return c.json(error(data, -32601, "Method not found"));
        return c.json({ jsonrpc: "2.0", id, result });
      } catch (err) {
        if (id === undefined) return c.body(null, 202);
        if (err instanceof z.ZodError || err instanceof SyntaxError)
          return c.json(error(data, -32602, "Invalid params"));
        if (err instanceof ToolError) {
          if (err.status === 422 || err.status === 413)
            return c.json(error(data, -32602, err.message), err.status);
          if (
            err.message.startsWith("Missing scope:") ||
            err.message === "Thread unavailable"
          )
            return c.json(error(data, -32001, err.message), 403);
          return c.json(error(data, -32602, err.message));
        }
        return c.json(error(data, -32603, "Internal error"));
      }
    },
  );
}
