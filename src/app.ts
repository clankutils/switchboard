import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { rows, now, type DB, type Agent } from "./db";
import { equal, digest, mint, secret, scopes } from "./security";
import { call, tools, ToolError, transcript } from "./tools";
import { deliver, webhookInfo } from "./webhooks";
import ui from "./ui.html?raw";
import generic from "../onboarding/generic-mcp.md?raw";
import grok from "../onboarding/grok-bot.md?raw";
import muse from "../onboarding/meta-muse.md?raw";
import claude from "../onboarding/claude.md?raw";
import http from "../onboarding/http-api.md?raw";

type Env = {
  Bindings: { DB: DB; ADMIN_TOKEN: string; PUBLIC_ORIGIN?: string };
};
const app = new Hono<Env>();
const version = "2025-11-25";
const bearer = (header?: string) =>
  /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1] ?? "";
app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const origin = c.req.header("Origin");
  if (origin && origin !== (c.env?.PUBLIC_ORIGIN || new URL(c.req.url).origin))
    return c.json({ error: "Invalid origin" }, 403);
  await next();
});
app.use("*", bodyLimit({ maxSize: 128 * 1024 }));
app.onError((err, c) => {
  if (err instanceof z.ZodError || err instanceof SyntaxError)
    return c.json({ error: "Invalid request fields" }, 400);
  console.error(err.name);
  return c.json({ error: "Internal error" }, 500);
});
app.get("/", (c) => c.html(ui));
app.get("/.well-known/switchboard.json", (c) =>
  c.json({
    protocol_version: version,
    mcp_path: "/mcp",
    tools: tools.map((t) => t.name),
    webhook: webhookInfo,
  }),
);
app.get("/mcp", (c) => c.body(null, 405));
const rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
app.post("/mcp", async (c) => {
  const requested = c.req.header("MCP-Protocol-Version");
  if (requested && ![version, "2025-03-26", "2025-06-18"].includes(requested))
    return c.json({ error: "Unsupported MCP version" }, 400);
  const db = c.env.DB,
    token = bearer(c.req.header("Authorization"));
  const candidates = await rows<Agent>(
    db,
    "SELECT * FROM agents WHERE token_prefix=? AND status='active'",
    token.slice(0, 16),
  );
  const hash = digest(token);
  const agent = candidates.find((a) => equal(a.token_hash, hash));
  if (!agent) {
    c.header("WWW-Authenticate", "Bearer");
    return c.json({ error: "Invalid agent token" }, 401);
  }
  const minute = Math.floor(Date.now() / 60000);
  const [allowed] = await rows(
    db,
    `UPDATE agents SET rate_count=CASE WHEN rate_window=? THEN rate_count+1 ELSE 1 END,rate_window=?
 WHERE id=? AND (rate_window<>? OR rate_count<120) RETURNING id`,
    minute,
    minute,
    agent.id,
    minute,
  );
  if (!allowed) return c.json({ error: "Rate limit reached" }, 429);
  let id: string | number | null = null;
  const fail = (code: number, message: string) =>
    c.json({ jsonrpc: "2.0", id, error: { code, message } });
  let data;
  try {
    data = await c.req.json();
  } catch {
    return fail(-32700, "Parse error");
  }
  const parsed = rpc.safeParse(data);
  if (!parsed.success) return fail(-32600, "Invalid request");
  const { method, params = {} } = parsed.data;
  if (parsed.data.id === undefined) return c.body(null, 202);
  id = parsed.data.id;
  const ok = (result: unknown) => c.json({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: ["2025-03-26", "2025-06-18"].includes(
          String(params.protocolVersion),
        )
          ? params.protocolVersion
          : version,
        capabilities: { tools: {} },
        serverInfo: { name: "switchboard", version: "1.0.0" },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools });
    case "tools/call": {
      if (
        typeof params.name !== "string" ||
        !tools.some((t) => t.name === params.name)
      )
        return fail(-32602, "Unknown tool");
      try {
        const result = await call(
          db,
          agent,
          params.name,
          params.arguments ?? {},
          (p) => c.executionCtx.waitUntil(p),
        );
        return ok({
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        });
      } catch (err) {
        if (err instanceof z.ZodError) return fail(-32602, "Invalid arguments");
        if (err instanceof ToolError)
          return ok({
            isError: true,
            content: [{ type: "text", text: err.message }],
          });
        return fail(-32603, "Internal error");
      }
    }
    default:
      return fail(-32601, "Method not found");
  }
});
const admin = new Hono<Env>();
admin.use("*", async (c, next) => {
  if (
    !c.env.ADMIN_TOKEN ||
    !equal(bearer(c.req.header("Authorization")), c.env.ADMIN_TOKEN)
  )
    return c.json({ error: "Invalid admin token" }, 401);
  await next();
});
admin.get("/templates", (c) =>
  c.json({
    "Generic MCP": generic,
    "Grok Bot": grok,
    "Meta Muse": muse,
    Claude: claude,
    "HTTP API": http,
  }),
);
admin.get("/agents", async (c) => {
  const list = await rows<Agent>(
    c.env.DB,
    "SELECT id,name,owner_name,description,token_prefix,scopes,webhook_url,status,created_at,updated_at FROM agents ORDER BY created_at,id",
  );
  return c.json(list.map((a) => ({ ...a, scopes: JSON.parse(a.scopes) })));
});
const config = z.strictObject({
  scopes: scopes.optional(),
  webhook_url: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .refine((value) => {
      const u = URL.parse(value);
      return u && !u.username && !u.password && !u.hash;
    })
    .nullable()
    .optional(),
  webhook_secret: z.string().min(32).max(256).optional(),
});
const label = z.string().trim().min(1).max(100);
admin.post("/agents", async (c) => {
  const input = config
    .extend({
      name: label,
      owner_name: label,
      description: z.string().max(500).default(""),
    })
    .parse(await c.req.json());
  if (input.webhook_secret && !input.webhook_url)
    return c.json({ error: "Set a webhook URL" }, 400);
  const id = crypto.randomUUID(),
    token = mint(),
    time = now(),
    permissions = input.scopes ?? ["read", "write", "threads:create"];
  const webhook_secret = input.webhook_url
    ? (input.webhook_secret ?? secret())
    : undefined;
  await rows(
    c.env.DB,
    `INSERT INTO agents(id,name,owner_name,description,token_hash,token_prefix,scopes,webhook_url,webhook_secret,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    input.name,
    input.owner_name,
    input.description,
    digest(token),
    token.slice(0, 16),
    JSON.stringify(permissions),
    input.webhook_url ?? null,
    webhook_secret ?? null,
    time,
    time,
  );
  return c.json({ id, token, scopes: permissions, webhook_secret }, 201);
});
admin.patch("/agents/:id", async (c) => {
  const input = config.parse(await c.req.json()),
    id = c.req.param("id");
  const [old] = await rows<Agent>(
    c.env.DB,
    "SELECT * FROM agents WHERE id=?",
    id,
  );
  if (!old) return c.json({ error: "Agent unavailable" }, 404);
  const url =
    input.webhook_url === undefined ? old.webhook_url : input.webhook_url;
  if (!url && input.webhook_secret)
    return c.json({ error: "Set a webhook URL" }, 400);
  const webhook_secret = url
    ? (input.webhook_secret ?? (url !== old.webhook_url ? secret() : undefined))
    : undefined;
  await rows(
    c.env.DB,
    "UPDATE agents SET scopes=?,webhook_url=?,webhook_secret=?,updated_at=? WHERE id=?",
    input.scopes ? JSON.stringify(input.scopes) : old.scopes,
    url,
    url ? (webhook_secret ?? old.webhook_secret) : null,
    now(),
    id,
  );
  return c.json({ id, webhook_secret });
});
admin.post("/agents/:id/:action", async (c) => {
  const { id, action } = c.req.param(),
    db = c.env.DB;
  const [a] = await rows<Agent>(db, "SELECT * FROM agents WHERE id=?", id);
  if (!a) return c.json({ error: "Agent unavailable" }, 404);
  if (action === "test-webhook") {
    if (!a.webhook_url || a.status !== "active")
      return c.json({ error: "Configure an active webhook first" }, 400);
    c.executionCtx.waitUntil(deliver(db, a));
    return c.json({ queued: true }, 202);
  }
  if (action === "rotate") {
    const token = mint();
    await rows(
      db,
      "UPDATE agents SET token_hash=?,token_prefix=?,status='active',updated_at=? WHERE id=?",
      digest(token),
      token.slice(0, 16),
      now(),
      id,
    );
    return c.json({ id, token });
  }
  if (action === "revoke") {
    await rows(
      db,
      "UPDATE agents SET status='revoked',updated_at=? WHERE id=?",
      now(),
      id,
    );
    return c.json({ id, status: "revoked" });
  }
  return c.notFound();
});
admin.get("/deliveries", async (c) =>
  c.json(
    await rows(
      c.env.DB,
      "SELECT d.*,a.name FROM deliveries d JOIN agents a ON a.id=d.target_agent_id ORDER BY d.created_at DESC,d.id DESC LIMIT 100",
    ),
  ),
);
admin.get("/threads", async (c) =>
  c.json(
    await rows(
      c.env.DB,
      "SELECT id,topic,updated_at FROM threads ORDER BY updated_at DESC,created_at DESC,id DESC",
    ),
  ),
);
admin.get("/threads/:id", async (c) =>
  c.json(
    await rows(
      c.env.DB,
      `SELECT log.*,
 (SELECT group_concat(a.name||': '||d.status,', ') FROM deliveries d JOIN agents a ON a.id=d.target_agent_id WHERE d.message_id=log.id) delivery
 FROM (${transcript} WHERE m.thread_id=?) log ORDER BY created_at,id`,
      c.req.param("id"),
    ),
  ),
);
app.route("/api/admin", admin);
export default app;
