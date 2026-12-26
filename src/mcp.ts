import { authenticateAgent, parseBearer } from "./auth";
import { RateLimiter } from "./rate-limit";
import { callTool, TOOL_DEFINITIONS } from "./tools";
import type { AppBindings } from "./types";
import { SWITCHBOARD_VERSION, UNTRUSTED_PEER_NOTICE } from "./types";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

const limiters = new WeakMap<AppBindings, RateLimiter>();

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

export async function handleMcp(bindings: AppBindings, request: Request): Promise<Response> {
  if (request.method === "GET" || request.method === "DELETE") {
    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders() });
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers: corsHeaders() });
  }

  const originError = validateOrigin(request);
  if (originError) return originError;

  const token = parseBearer(request.headers.get("authorization") ?? undefined);
  const agent = await authenticateAgent(bindings.db, token);
  if (!agent) {
    return json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } },
      401,
    );
  }

  const limiter = getLimiter(bindings);
  if (!limiter.allow(agent.id)) {
    return json(
      { jsonrpc: "2.0", id: null, error: { code: -32029, message: "Rate limit exceeded" } },
      429,
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  if (Array.isArray(payload)) {
    const responses = [];
    for (const item of payload) {
      const response = await handleRpc(bindings, agent, item as JsonRpcRequest);
      if (response) responses.push(response);
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202, headers: corsHeaders() });
    }
    return json(responses, 200);
  }

  const message = payload as JsonRpcRequest;
  const response = await handleRpc(bindings, agent, message);
  if (!response) {
    return new Response(null, { status: 202, headers: corsHeaders() });
  }
  return json(response, 200);
}

async function handleRpc(
  bindings: AppBindings,
  agent: Awaited<ReturnType<typeof authenticateAgent>> extends infer T ? Exclude<T, null> : never,
  message: JsonRpcRequest,
): Promise<Record<string, unknown> | null> {
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return { jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: "Invalid Request" } };
  }

  const isNotification = message.id === undefined;
  if (isNotification) {
    return null;
  }

  switch (message.method) {
    case "initialize": {
      const params = (message.params ?? {}) as { protocolVersion?: string };
      const requested = params.protocolVersion;
      const protocolVersion =
        requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "switchboard", version: SWITCHBOARD_VERSION },
          instructions: `Switchboard is a provider-agnostic relay for personal AI agents. ${UNTRUSTED_PEER_NOTICE}`,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id: message.id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id: message.id, result: { tools: TOOL_DEFINITIONS } };
    case "tools/call": {
      const params = (message.params ?? {}) as { name?: string; arguments?: unknown };
      if (!params.name) {
        return { jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "Tool name is required" } };
      }
      const result = await callTool(bindings, agent, params.name, params.arguments ?? {});
      return { jsonrpc: "2.0", id: message.id, result };
    }
    default:
      return { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } };
  }
}

function getLimiter(bindings: AppBindings): RateLimiter {
  const existing = limiters.get(bindings);
  if (existing) return existing;
  const windowMs = bindings.rateLimit?.windowMs ?? 60_000;
  const max = bindings.rateLimit?.max ?? 120;
  const limiter = new RateLimiter(windowMs, max);
  limiters.set(bindings, limiter);
  return limiter;
}

function validateOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    if (originUrl.host === requestUrl.host) return null;
  } catch {
    // reject invalid origins below
  }
  return json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } }, 403);
}

function corsHeaders(): HeadersInit {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
    "access-control-allow-methods": "POST, OPTIONS",
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...corsHeaders(),
    },
  });
}
