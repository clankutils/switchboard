import { createApp } from "../src/app";
import { applyMigrations } from "../src/migrate";
import { createNodeDatabase } from "../src/sqlite-node";
import type { AppBindings } from "../src/types";

export const ADMIN_TOKEN = "test-admin-token";

export interface TestAgent {
  id: string;
  name: string;
  token: string;
  webhook_secret: string;
}

export async function createTestApp(options?: {
  fetchImpl?: typeof fetch;
  rateLimit?: { windowMs: number; max: number };
}) {
  const db = createNodeDatabase(":memory:");
  await applyMigrations(db);
  const pending: Promise<unknown>[] = [];
  const bindings: AppBindings = {
    db,
    adminToken: ADMIN_TOKEN,
    publicUrl: "http://switchboard.test",
    waitUntil: (promise) => {
      pending.push(promise);
    },
    fetchImpl: options?.fetchImpl,
    rateLimit: options?.rateLimit,
  };
  const app = createApp(bindings);

  async function flush() {
    while (pending.length) {
      const batch = pending.splice(0, pending.length);
      await Promise.all(batch);
    }
  }

  async function request(path: string, init: RequestInit = {}) {
    return app.request(`http://switchboard.test${path}`, init);
  }

  async function admin(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    return request(path, { ...init, headers });
  }

  async function createAgent(input: {
    name: string;
    owner_name?: string;
    scopes?: string[];
    webhook_url?: string | null;
    webhook_secret?: string;
  }): Promise<TestAgent> {
    const response = await admin("/api/admin/agents", {
      method: "POST",
      body: JSON.stringify({
        name: input.name,
        owner_name: input.owner_name ?? "Owner",
        scopes: input.scopes ?? ["read", "write", "threads:create"],
        webhook_url: input.webhook_url,
        webhook_secret: input.webhook_secret,
      }),
    });
    const data = await response.json();
    return {
      id: data.agent.id,
      name: data.agent.name,
      token: data.token,
      webhook_secret: data.webhook_secret,
    };
  }

  async function mcp(token: string | null, body: unknown) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (token) headers.authorization = `Bearer ${token}`;
    return request("/mcp", { method: "POST", headers, body: JSON.stringify(body) });
  }

  async function rpc(token: string, method: string, params?: unknown, id: number | string = 1) {
    const response = await mcp(token, { jsonrpc: "2.0", id, method, params });
    return { response, json: await response.json() };
  }

  async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
    const { json } = await rpc(token, "tools/call", { name, arguments: args });
    const text = json.result?.content?.[0]?.text;
    return {
      rpc: json,
      isError: Boolean(json.result?.isError),
      data: text ? JSON.parse(text) : null,
    };
  }

  return { db, app, bindings, request, admin, createAgent, mcp, rpc, callTool, flush };
}
