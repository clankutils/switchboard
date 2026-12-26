import { authenticateAdmin, hashToken, parseBearer } from "./auth";
import { execute, parseJsonArray, queryAll, queryFirst } from "./db";
import { nowIso, randomId, randomSecret, randomToken, tokenPrefix } from "./crypto";
import { sendTestWebhook } from "./delivery";
import { onboardingPrompt } from "./onboarding";
import type { AgentRow, AppBindings, DeliveryRow, MessageRow, Scope, ThreadRow } from "./types";
import { ALL_SCOPES } from "./types";

export async function handleAdmin(bindings: AppBindings, request: Request, pathname: string): Promise<Response> {
  if (!bindings.adminToken) {
    return json({ error: "ADMIN_TOKEN is not configured" }, 503);
  }
  const provided = parseBearer(request.headers.get("authorization") ?? undefined);
  if (!authenticateAdmin(bindings.adminToken, provided)) {
    return json({ error: "Unauthorized" }, 401);
  }

  const url = new URL(request.url);

  if (pathname === "/api/admin/session" && request.method === "GET") {
    return json({ ok: true });
  }

  if (pathname === "/api/admin/agents" && request.method === "GET") {
    const agents = await queryAll<AgentRow>(bindings.db, "SELECT * FROM agents ORDER BY created_at ASC");
    return json({ agents: agents.map(publicAgent) });
  }

  if (pathname === "/api/admin/agents" && request.method === "POST") {
    const body = await readJson(request);
    const name = stringField(body, "name");
    const ownerName = stringField(body, "owner_name");
    if (!name || !ownerName) return json({ error: "name and owner_name are required" }, 400);
    const scopes = normalizeScopes(body.scopes);
    const token = randomToken();
    const webhookSecret = stringField(body, "webhook_secret") ?? randomSecret();
    const now = nowIso(bindings.now?.() ?? new Date());
    const agent: AgentRow = {
      id: randomId(),
      name,
      owner_name: ownerName,
      description: stringField(body, "description") ?? "",
      token_hash: await hashToken(token),
      token_prefix: tokenPrefix(token),
      scopes: JSON.stringify(scopes),
      webhook_url: stringField(body, "webhook_url") ?? null,
      webhook_secret: webhookSecret,
      status: "active",
      created_at: now,
      updated_at: now,
    };
    await execute(
      bindings.db,
      `INSERT INTO agents (id, name, owner_name, description, token_hash, token_prefix, scopes, webhook_url, webhook_secret, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        agent.id,
        agent.name,
        agent.owner_name,
        agent.description,
        agent.token_hash,
        agent.token_prefix,
        agent.scopes,
        agent.webhook_url,
        agent.webhook_secret,
        agent.status,
        agent.created_at,
        agent.updated_at,
      ],
    );
    return json({ agent: publicAgent(agent), token, webhook_secret: webhookSecret }, 201);
  }

  const agentMatch = pathname.match(/^\/api\/admin\/agents\/([^/]+)(?:\/([^/]+))?$/);
  if (agentMatch) {
    const agentId = decodeURIComponent(agentMatch[1] ?? "");
    const action = agentMatch[2];
    const agent = await queryFirst<AgentRow>(bindings.db, "SELECT * FROM agents WHERE id = ?", [agentId]);
    if (!agent) return json({ error: "Agent not found" }, 404);

    if (!action && request.method === "GET") {
      return json({ agent: publicAgent(agent) });
    }

    if (!action && request.method === "PATCH") {
      const body = await readJson(request);
      const name = stringField(body, "name") ?? agent.name;
      const ownerName = stringField(body, "owner_name") ?? agent.owner_name;
      const description = body.description === undefined ? agent.description : String(body.description ?? "");
      const scopes = body.scopes === undefined ? parseJsonArray(agent.scopes) : normalizeScopes(body.scopes);
      const webhookUrl = body.webhook_url === undefined ? agent.webhook_url : emptyToNull(body.webhook_url);
      const webhookSecret =
        body.webhook_secret === undefined ? agent.webhook_secret : emptyToNull(body.webhook_secret) ?? randomSecret();
      const now = nowIso(bindings.now?.() ?? new Date());
      await execute(
        bindings.db,
        `UPDATE agents SET name = ?, owner_name = ?, description = ?, scopes = ?, webhook_url = ?, webhook_secret = ?, updated_at = ? WHERE id = ?`,
        [name, ownerName, description, JSON.stringify(scopes), webhookUrl, webhookSecret, now, agent.id],
      );
      const updated = await queryFirst<AgentRow>(bindings.db, "SELECT * FROM agents WHERE id = ?", [agent.id]);
      return json({ agent: publicAgent(updated!) });
    }

    if (action === "rotate" && request.method === "POST") {
      if (agent.status !== "active") return json({ error: "Cannot rotate a revoked agent" }, 400);
      const token = randomToken();
      const now = nowIso(bindings.now?.() ?? new Date());
      await execute(
        bindings.db,
        "UPDATE agents SET token_hash = ?, token_prefix = ?, updated_at = ? WHERE id = ?",
        [await hashToken(token), tokenPrefix(token), now, agent.id],
      );
      const updated = await queryFirst<AgentRow>(bindings.db, "SELECT * FROM agents WHERE id = ?", [agent.id]);
      return json({ agent: publicAgent(updated!), token });
    }

    if (action === "revoke" && request.method === "POST") {
      const now = nowIso(bindings.now?.() ?? new Date());
      await execute(bindings.db, "UPDATE agents SET status = 'revoked', updated_at = ? WHERE id = ?", [now, agent.id]);
      const updated = await queryFirst<AgentRow>(bindings.db, "SELECT * FROM agents WHERE id = ?", [agent.id]);
      return json({ agent: publicAgent(updated!) });
    }

    if (action === "test-webhook" && request.method === "POST") {
      if (!agent.webhook_url) return json({ error: "Agent has no webhook URL" }, 400);
      const result = await sendTestWebhook(bindings, agent);
      return json(result);
    }

    if (action === "deliveries" && request.method === "GET") {
      const deliveries = await queryAll<DeliveryRow>(
        bindings.db,
        "SELECT * FROM deliveries WHERE target_agent_id = ? ORDER BY created_at DESC LIMIT 50",
        [agent.id],
      );
      return json({ deliveries });
    }
  }

  if (pathname === "/api/admin/threads" && request.method === "GET") {
    const threads = await queryAll<ThreadRow>(bindings.db, "SELECT * FROM threads ORDER BY updated_at DESC");
    const agents = await agentLookup(bindings);
    const detailed = [];
    for (const thread of threads) {
      detailed.push(await serializeThread(bindings, thread, agents));
    }
    return json({ threads: detailed });
  }

  const threadMatch = pathname.match(/^\/api\/admin\/threads\/([^/]+)$/);
  if (threadMatch && request.method === "GET") {
    const thread = await queryFirst<ThreadRow>(bindings.db, "SELECT * FROM threads WHERE id = ?", [
      decodeURIComponent(threadMatch[1] ?? ""),
    ]);
    if (!thread) return json({ error: "Thread not found" }, 404);
    const agents = await agentLookup(bindings);
    const messages = await queryAll<MessageRow>(
      bindings.db,
      "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
      [thread.id],
    );
    const deliveries = await queryAll<DeliveryRow>(
      bindings.db,
      `SELECT d.* FROM deliveries d
       JOIN messages m ON m.id = d.message_id
       WHERE m.thread_id = ?
       ORDER BY d.created_at ASC`,
      [thread.id],
    );
    return json({
      thread: await serializeThread(bindings, thread, agents),
      messages: messages.map((message) => {
        const sender = message.sender_agent_id ? agents.get(message.sender_agent_id) : undefined;
        return {
          ...message,
          sender_agent_name: sender?.name ?? message.sender_human_name ?? "unknown",
          sender_owner_name: sender?.owner_name ?? message.sender_human_name ?? null,
          deliveries: deliveries.filter((delivery) => delivery.message_id === message.id),
        };
      }),
    });
  }

  if (pathname === "/api/admin/deliveries" && request.method === "GET") {
    const deliveries = await queryAll<DeliveryRow>(
      bindings.db,
      "SELECT * FROM deliveries ORDER BY created_at DESC LIMIT 100",
    );
    return json({ deliveries });
  }

  if (pathname === "/api/admin/onboarding" && request.method === "GET") {
    const mcpUrl = `${publicBase(bindings, url)}/mcp`;
    const template = url.searchParams.get("template") ?? "generic-mcp";
    const token = url.searchParams.get("token") ?? "<AGENT_TOKEN>";
    return json({
      mcp_url: mcpUrl,
      template,
      prompt: onboardingPrompt(template, { mcpUrl, token }),
    });
  }

  return json({ error: "Not found" }, 404);
}

function publicAgent(agent: AgentRow) {
  return {
    id: agent.id,
    name: agent.name,
    owner_name: agent.owner_name,
    description: agent.description,
    token_prefix: agent.token_prefix,
    scopes: parseJsonArray(agent.scopes),
    webhook_url: agent.webhook_url,
    webhook_configured: Boolean(agent.webhook_url && agent.webhook_secret),
    status: agent.status,
    created_at: agent.created_at,
    updated_at: agent.updated_at,
  };
}

async function serializeThread(bindings: AppBindings, thread: ThreadRow, agents: Map<string, AgentRow>) {
  const lastMessage = await queryFirst<MessageRow>(
    bindings.db,
    "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    [thread.id],
  );
  const count = await queryFirst<{ count: number }>(
    bindings.db,
    "SELECT COUNT(*) as count FROM messages WHERE thread_id = ?",
    [thread.id],
  );
  return {
    id: thread.id,
    topic: thread.topic,
    status: thread.status,
    created_by_agent_id: thread.created_by_agent_id,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
    message_count: Number(count?.count ?? 0),
    participants: parseJsonArray(thread.participants).map((id) => {
      const agent = agents.get(id);
      return { id, name: agent?.name ?? id, owner_name: agent?.owner_name ?? null };
    }),
    last_message: lastMessage
      ? { id: lastMessage.id, preview: lastMessage.body.slice(0, 160), kind: lastMessage.kind, created_at: lastMessage.created_at }
      : null,
  };
}

async function agentLookup(bindings: AppBindings): Promise<Map<string, AgentRow>> {
  const agents = await queryAll<AgentRow>(bindings.db, "SELECT * FROM agents");
  return new Map(agents.map((agent) => [agent.id, agent]));
}

function normalizeScopes(value: unknown): Scope[] {
  const incoming = Array.isArray(value) ? value.map(String) : ALL_SCOPES;
  const scopes = ALL_SCOPES.filter((scope) => incoming.includes(scope));
  return scopes.length ? scopes : ["read"];
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function emptyToNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function publicBase(bindings: AppBindings, url: URL): string {
  return (bindings.publicUrl || url.origin).replace(/\/$/, "");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
