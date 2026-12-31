import { measureUsage, type Usage } from "./usage";
import {
  createInvite,
  docs,
  instructions,
  invites,
  join,
  skillPath,
  unavailableInvite,
} from "./invites";
import { a2aUrls, mountA2A } from "./a2a";
import { bearer, credentials, isAdmin, originOf, signIn } from "./admin-auth";
import { adminMessages, refreshThreads } from "./dashboard";
import { Hono, type Context, type MiddlewareHandler } from "hono";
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
  allowAttempt,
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
  ToolError,
} from "./security";
import { call, tools as relayTools, participantList } from "./tools";
import { mcp, tools, version } from "./mcp";
import { getAttachment, maxBytes, uploadAttachment } from "./attachments";
import { versionPayload } from "./version";
import { deliver, webhookInfo } from "./webhooks";
import { assets, page } from "./signal";
import host from "./ui.html?raw";
import controls from "./ui/icons.html?raw";
import styles from "./ui/dashboard.css?raw";
import threads from "./ui/threads.js?raw";
import management from "./ui/management.js?raw";
import dashboard from "./ui/dashboard.js?raw";
import auth from "./ui/auth.js?raw";
import browserLicense from "../node_modules/@simplewebauthn/browser/LICENSE.md?raw";
import webauthn from "../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js?raw";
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
    USAGE_METRICS?: string | ((usage: Usage) => void);
  };
  Variables: { agent: Agent };
};
const app = new Hono<Env>();
app.use("*", measureUsage);
app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  const origin = c.req.header("Origin");
  if (origin && origin !== originOf(c))
    return c.json({ error: "Invalid origin" }, 403);
  await next();
});
function requestLimit(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: (c) => c.json({ error: "Request too large" }, 413),
  });
}
const uploadLimit: MiddlewareHandler<Env> = (c, next) =>
  requestLimit(Math.ceil(maxBytes(c.env) / 3) * 4 + 128 * 1024)(c, next);
app.onError((err, c) => {
  if (err instanceof ToolError)
    return c.json({ error: err.message }, err.status);
  if (err instanceof z.ZodError || err instanceof SyntaxError)
    return c.json({ error: "Invalid request fields" }, 400);
  console.error(err.name);
  return c.json({ error: "Internal error" }, 500);
});
const ui = page(
  host,
  styles,
  [`/* ${browserLicense} */`, webauthn, threads, management, dashboard, auth],
  controls,
);
app.get("/", (c) => c.html(ui));
app.get("/assets/:file", (c) => {
  const asset = assets.get(c.req.param("file"));
  if (!asset) return c.notFound();
  c.header("Cache-Control", "public, max-age=31536000, immutable");
  c.header("Content-Type", asset.type);
  c.header("X-Content-Type-Options", "nosniff");
  return c.body(asset.body);
});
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
    attachments_path: "/api/attachments",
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
const agentLimit = 120;
const authenticate = async (c: Context<Env>, next: () => Promise<void>) => {
  const db = c.env.DB,
    token = bearer(c.req.header("Authorization"));
  const candidates = await rows<{
    id: string;
    token_hash: string;
    rate_count: number;
    rate_window: number;
  }>(
    db,
    "SELECT id,token_hash,rate_count,rate_window FROM agents WHERE token_prefix=? AND status='active'",
    token.slice(0, 16),
  );
  const hash = digest(token);
  const candidate = candidates.find((a) => equal(a.token_hash, hash));
  const invalid = () => {
    c.header("WWW-Authenticate", "Bearer");
    return c.json({ error: "Invalid agent token" }, 401);
  };
  if (!candidate) return invalid();
  const minute = Math.floor(Date.now() / 60000);
  const limited = () => c.json({ error: "Rate limit reached" }, 429);
  // A snapshot can reject a full bucket. Only the atomic update can admit.
  if (
    candidate.rate_window > minute ||
    (candidate.rate_window === minute && candidate.rate_count >= agentLimit)
  )
    return limited();
  const [agent] = await rows<Agent>(
    db,
    `UPDATE agents SET rate_count=CASE WHEN rate_window=?1 THEN rate_count+1 ELSE 1 END,rate_window=?1
     WHERE id=?2 AND token_hash=?3 AND status='active'
       AND (rate_window<?1 OR (rate_window=?1 AND rate_count<?4)) RETURNING *`,
    minute,
    candidate.id,
    hash,
    agentLimit,
  );
  if (!agent) {
    // A concurrent request filled the bucket or an admin changed credentials.
    const [active] = await rows(
      db,
      "SELECT 1 FROM agents WHERE id=? AND token_hash=? AND status='active'",
      candidate.id,
      hash,
    );
    return active ? limited() : invalid();
  }
  c.set("agent", agent);
  await next();
};
mountA2A(app, originOf, authenticate, uploadLimit);
app.post("/mcp", authenticate, uploadLimit, (c) => mcp(c, originOf(c)));
app.post("/api/attachments", authenticate, uploadLimit, async (c) => {
  const multipart = /^multipart\/form-data\b/i.test(
    c.req.header("Content-Type") ?? "",
  );
  const input = multipart
    ? await c.req.formData().catch(() => {
        throw new ToolError("Invalid multipart upload", 400);
      })
    : await c.req.json();
  return c.json(
    await uploadAttachment(c.env, c.get("agent"), input, originOf(c)),
    201,
  );
});

app.use("*", requestLimit(128 * 1024));
app.get(
  "/api/attachments/:id",
  async (c, next) => ((await isAdmin(c)) ? next() : authenticate(c, next)),
  async (c) => {
    const { file, readBytes } = await getAttachment(
      c.env,
      c.get("agent") ?? "admin",
      c.req.param("id"),
      originOf(c),
    );
    const filename = file.filename.replace(/[^a-zA-Z0-9_. -]/g, "_");
    return c.body(await readBytes(), 200, {
      "Content-Type": file.content_type,
      "Content-Disposition": 'attachment; filename="' + filename + '"',
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox",
    });
  },
);
function invoke(c: Context<Env>, name: string, input: unknown) {
  return call(c.env, c.get("agent"), name, input, originOf(c), (p) =>
    c.executionCtx.waitUntil(p),
  );
}
for (const { name } of relayTools) {
  if (name === "create_invite") continue;
  app.post("/api/" + name, authenticate, async (c) =>
    c.json(await invoke(c, name, await c.req.json())),
  );
}
app.post("/api/messages", authenticate, async (c) =>
  c.json(await invoke(c, "post_message", await c.req.json())),
);
app.get("/api/threads/:id", authenticate, async (c) => {
  const { after_message_id, limit } = c.req.query();
  return c.json(
    await invoke(c, "read_thread", {
      thread_id: c.req.param("id"),
      after_message_id:
        after_message_id === undefined ? undefined : Number(after_message_id),
      limit: limit === undefined ? undefined : Number(limit),
    }),
  );
});
app.use("/join/*", joinLimit);
app.use("/api/join", joinLimit);
function invitationError(
  c: Context<Env>,
  error: string,
  status: 404 | 410 | 429,
) {
  const format = c.req.query("format");
  const accept = c.req.header("Accept") ?? "";
  const html =
    format === "html" ||
    (!format &&
      accept.includes("text/html") &&
      !/application\/json|text\/(markdown|plain)/.test(accept));
  if (c.req.method === "GET" && c.req.path.startsWith("/join/") && html)
    return c.html(
      unavailableInvite(status === 429 ? "limited" : error),
      status,
    );
  return c.json({ error }, status);
}
async function joinLimit(c: Context<Env>, next: () => Promise<void>) {
  c.header("Referrer-Policy", "no-referrer");
  const method = c.req.method;
  if (!(await allowAttempt(c, method, method === "POST" ? 10 : 30)))
    return invitationError(c, "Rate limit reached", 429);
  await next();
}
app.get("/join/:code", async (c) => {
  const code = c.req.param("code");
  const [invite] = await invites(c.env.DB, code);
  if (!invite || invite.status !== "active")
    return invitationError(c, invite?.status ?? "invalid", invite ? 410 : 404);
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

const admin = new Hono<Env>();
admin.route("/auth", signIn);
admin.use("*", async (c, next) => {
  if (!(await isAdmin(c))) return c.json({ error: "Invalid admin token" }, 401);
  await next();
});
admin.route("/auth", credentials);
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
admin.get("/threads/:id", async (c) =>
  c.json(await adminMessages(c.env.DB, originOf(c), c.req.param("id"))),
);
admin.post("/threads/refresh", async (c) =>
  c.json(await refreshThreads(c.env.DB, originOf(c), await c.req.json())),
);
const inviteAdmin = new Hono<Env>();
inviteAdmin.use("*", async (c, next) => {
  if (await isAdmin(c)) return next();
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
