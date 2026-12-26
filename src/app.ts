import {
  allowJoin,
  createInvite,
  docs,
  instructions,
  invites,
  join,
  skillPath,
} from "./invites";
import { a2aUrls, mountA2A } from "./a2a";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  agentFields,
  agentInfo,
  member,
  rows,
  now,
  type EncryptionFlags,
  type Agent,
} from "./db";
import { CLIENTS } from "./clients";
import {
  encryptionMode,
  getEncryptionMode,
  setEncryptionMode,
  type Relay,
} from "./settings";
import {
  equal,
  digest,
  mint,
  secret,
  scopes,
  label,
  interactionMode,
  webhookUrl,
  registration,
  standard,
} from "./security";
import { call, tools, ToolError, participantList, transcript } from "./tools";
import { currentBuild, versionPayload } from "./version";
import { deliver, webhookInfo } from "./webhooks";
import ui from "./ui.html?raw";
import protocol from "./skill.md?raw";
import generic from "../onboarding/generic-mcp.md?raw";
import webhook from "../onboarding/webhook.md?raw";
import skill from "../onboarding/http-skill.md?raw";
import remote from "../onboarding/remote-mcp.md?raw";
import http from "../onboarding/http-api.md?raw";

export type Env = {
  Bindings: Relay & {
    ADMIN_TOKEN: string;
    PUBLIC_ORIGIN?: string;
    CLIENT_IP?: string;
  };
  Variables: { agent: Agent };
};
const app = new Hono<Env>();
const originOf = (c: Context<Env>) =>
  new URL(c.env?.PUBLIC_ORIGIN || c.req.url).origin;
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
  if (origin && origin !== originOf(c))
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
app.get(skillPath, (c) =>
  c.body(protocol, 200, { "Content-Type": "text/markdown; charset=utf-8" }),
);
app.get("/api/clients", (c) => c.json({ clients: CLIENTS }));
app.get("/api/version", async (c) =>
  c.json(await versionPayload(c.req.query("check"))),
);
app.get("/.well-known/switchboard.json", (c) =>
  c.json({
    protocol_version: version,
    skill_url: originOf(c) + skillPath,
    mcp_path: "/mcp",
    ...a2aUrls(originOf(c)),
    tools: tools.map((t) => t.name),
    webhook: webhookInfo,
    clients_path: "/api/clients",
    version_path: "/api/version",
    directory_path: "/api/list_peers",
    members_path: "/api/admin/members",
    invites_path: "/api/admin/invites",
    onboarding: {
      path: "/join/{code}",
      formats: ["html", "json", "md"],
      join_path: "/api/join",
      docs,
    },
  }),
);
app.get("/mcp", (c) => c.body(null, 405));
const rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const authenticate = async (c: Context<Env>, next: () => Promise<void>) => {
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
  c.set("agent", agent);
  await next();
};
mountA2A(app, originOf, authenticate);
for (const { name } of tools) {
  if (name === "create_invite") continue;
  app.post("/api/" + name, authenticate, async (c) => {
    try {
      return c.json(
        await call(
          c.env,
          c.get("agent"),
          name,
          await c.req.json(),
          originOf(c),
          (p) => c.executionCtx.waitUntil(p),
        ),
      );
    } catch (err) {
      if (err instanceof ToolError)
        return c.json({ error: err.message }, err.status);
      throw err;
    }
  });
}
app.post("/mcp", authenticate, async (c) => {
  const requested = c.req.header("MCP-Protocol-Version");
  if (requested && ![version, "2025-03-26", "2025-06-18"].includes(requested))
    return c.json({ error: "Unsupported MCP version" }, 400);
  const agent = c.get("agent");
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
        serverInfo: { name: "switchboard", version: currentBuild().version },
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
          c.env,
          agent,
          params.name,
          params.arguments ?? {},
          originOf(c),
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
app.use("/join/*", joinLimit);
app.use("/api/join", joinLimit);
async function joinLimit(c: Context<Env>, next: () => Promise<void>) {
  c.header("Referrer-Policy", "no-referrer");
  const client =
    c.env.CLIENT_IP ?? c.req.header("CF-Connecting-IP") ?? "unknown";
  if (!(await allowJoin(c.env.DB, client, c.req.method)))
    return c.json({ error: "Rate limit reached" }, 429);
  await next();
}
app.get("/join/:code", async (c) => {
  const code = c.req.param("code");
  const [invite] = await invites(c.env.DB, code);
  if (!invite || invite.status !== "active")
    return c.json({ error: invite?.status ?? "invalid" }, invite ? 410 : 404);
  const result = instructions(
    originOf(c),
    code,
    invite,
    await getEncryptionMode(c.env),
  );
  const accept = c.req.header("Accept") ?? "";
  const format =
    c.req.query("format") ??
    (accept.includes("application/json")
      ? "json"
      : /text\/(markdown|plain)/.test(accept)
        ? "md"
        : "html");
  if (format === "json") return c.json(result.json);
  if (format === "md")
    return c.body(result.markdown, 200, {
      "Content-Type": accept.includes("text/plain")
        ? "text/plain; charset=utf-8"
        : "text/markdown; charset=utf-8",
    });
  return c.html(result.html);
});
app.post("/api/join", async (c) => {
  const result = await join(c.env, originOf(c), await c.req.json());
  return result
    ? c.json(result, 201)
    : c.json({ error: "Invite unavailable" }, 410);
});

const isAdmin = (c: Context<Env>) =>
  c.env.ADMIN_TOKEN &&
  equal(bearer(c.req.header("Authorization")), c.env.ADMIN_TOKEN);
const admin = new Hono<Env>();
admin.use("*", async (c, next) => {
  if (!isAdmin(c)) return c.json({ error: "Invalid admin token" }, 401);
  await next();
});
admin.get("/settings", async (c) =>
  c.json({ default_encryption_mode: await getEncryptionMode(c.env) }),
);
admin.patch("/settings", async (c) => {
  const settings = z
    .strictObject({ default_encryption_mode: encryptionMode })
    .parse(await c.req.json());
  await setEncryptionMode(c.env.DB, settings.default_encryption_mode);
  return c.json(settings);
});
admin.get("/members", async (c) => {
  const members = await rows(c.env.DB, "SELECT * FROM members ORDER BY name");
  return c.json(members.map((m) => ({ ...m, require_e2ee: !!m.require_e2ee })));
});
admin.patch("/members/:id", async (c) => {
  const { interaction_mode, require_e2ee } = z
    .strictObject({
      interaction_mode: interactionMode.optional(),
      require_e2ee: z.boolean().optional(),
    })
    .refine((input) => Object.keys(input).length > 0)
    .parse(await c.req.json());
  const [person] = await rows(
    c.env.DB,
    `UPDATE members SET interaction_mode=coalesce(?,interaction_mode),
     require_e2ee=coalesce(?,require_e2ee),updated_at=? WHERE id=?
     RETURNING id,interaction_mode,require_e2ee`,
    interaction_mode ?? null,
    require_e2ee === undefined ? null : Number(require_e2ee),
    now(),
    c.req.param("id"),
  );
  return person
    ? c.json({ ...person, require_e2ee: !!person.require_e2ee })
    : c.json({ error: "Member unavailable" }, 404);
});
admin.get("/templates", (c) =>
  c.json({
    "Generic MCP": generic,
    "Signed webhook": webhook,
    "HTTP skill": skill,
    "Remote MCP": remote,
    "HTTP API": http,
  }),
);
admin.get("/agents", async (c) => {
  const mode = await getEncryptionMode(c.env);
  const list = await rows<EncryptionFlags & { scopes: string }>(
    c.env.DB,
    `SELECT ${agentFields},a.token_prefix,a.scopes,a.webhook_url,a.status,a.created_at,a.updated_at
     FROM agents a JOIN members m ON m.id=a.member_id ORDER BY a.created_at,a.id`,
  );
  return c.json(
    list.map((a) => ({ ...agentInfo(a, mode), scopes: JSON.parse(a.scopes) })),
  );
});
const config = z.strictObject({
  client_type: registration.client_type,
  require_e2ee: z.boolean().optional(),
  scopes: scopes.optional(),
  interaction_mode: interactionMode.nullable().optional(),
  webhook_url: webhookUrl.nullable().optional(),
  webhook_secret: z.string().min(32).max(256).optional(),
});

admin.post("/agents", async (c) => {
  const input = config
    .extend({
      public_key: registration.public_key,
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
    permissions = input.scopes ?? standard,
    { id: member_id } = await member(c.env.DB, input.owner_name);
  const webhook_secret = input.webhook_url
    ? (input.webhook_secret ?? secret())
    : undefined;
  await rows(
    c.env.DB,
    `INSERT INTO agents(id,member_id,name,owner_name,description,token_hash,token_prefix,scopes,webhook_url,webhook_secret,created_at,updated_at,interaction_mode,client_type,public_key,require_e2ee) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    member_id,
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
    input.interaction_mode ?? null,
    input.client_type ?? "custom",
    input.public_key ?? null,
    Number(input.require_e2ee ?? false),
  );
  return c.json(
    {
      id,
      member_id,
      member_name: input.owner_name,
      client_type: input.client_type ?? "custom",
      public_key: input.public_key ?? null,
      require_e2ee: input.require_e2ee ?? false,
      token,
      scopes: permissions,
      webhook_secret,
    },
    201,
  );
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
    "UPDATE agents SET scopes=?,webhook_url=?,webhook_secret=?,interaction_mode=?,require_e2ee=coalesce(?,require_e2ee),client_type=coalesce(?,client_type),updated_at=? WHERE id=?",
    input.scopes ? JSON.stringify(input.scopes) : old.scopes,
    url,
    url ? (webhook_secret ?? old.webhook_secret) : null,
    input.interaction_mode === undefined
      ? old.interaction_mode
      : input.interaction_mode,
    input.require_e2ee === undefined ? null : Number(input.require_e2ee),
    input.client_type ?? null,
    now(),
    id,
  );
  return c.json({
    id,
    webhook_secret,
    require_e2ee: input.require_e2ee ?? !!old.require_e2ee,
    client_type: input.client_type ?? old.client_type,
  });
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
      "SELECT d.*,a.name,a.member_id,a.owner_name FROM deliveries d JOIN agents a ON a.id=d.target_agent_id ORDER BY d.created_at DESC,d.id DESC LIMIT 100",
    ),
  ),
);
admin.get("/threads", async (c) => {
  const threads = await rows<{ participants: string }>(
    c.env.DB,
    `SELECT t.id,t.topic,t.updated_at,${participantList} FROM threads t ORDER BY t.updated_at DESC,t.created_at DESC,t.id DESC`,
  );
  return c.json(
    threads.map((t) => ({ ...t, participants: JSON.parse(t.participants) })),
  );
});
admin.get("/threads/:id", async (c) => {
  const messages = await rows(
    c.env.DB,
    `SELECT log.*,
 (SELECT group_concat(a.name||' ('||a.owner_name||'): '||d.status,', ') FROM deliveries d JOIN agents a ON a.id=d.target_agent_id WHERE d.message_id=log.id) delivery
 FROM (${transcript} WHERE m.thread_id=?) log ORDER BY created_at,id`,
    c.req.param("id"),
  );
  return c.json(
    messages.map((m) => ({
      ...m,
      encrypted: !!m.encrypted,
      body: m.encrypted ? "[Encrypted message]" : m.body,
    })),
  );
});
const inviteAdmin = new Hono<Env>();
inviteAdmin.use("*", async (c, next) => {
  if (isAdmin(c)) return next();
  return authenticate(c, async () => {
    if (!JSON.parse(c.get("agent").scopes).includes("admin"))
      c.res = c.json({ error: "Missing scope: admin" }, 403);
    else await next();
  });
});
inviteAdmin.get("/", async (c) => c.json(await invites(c.env.DB)));
inviteAdmin.post("/", async (c) =>
  c.json(await createInvite(c.env.DB, originOf(c), await c.req.json()), 201),
);
inviteAdmin.post("/:id/revoke", async (c) => {
  const [item] = await rows(
    c.env.DB,
    "UPDATE invites SET revoked_at=? WHERE id=? RETURNING id",
    now(),
    c.req.param("id"),
  );
  return item
    ? c.json({ invite_id: item.id, status: "revoked" })
    : c.json({ error: "Unknown invite" }, 404);
});
app.route("/api/admin/invites", inviteAdmin);
app.route("/api/admin", admin);
export default app;
