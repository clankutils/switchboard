import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createHmac } from "node:crypto";
import app from "../src/app";
import { sqlite } from "../src/sqlite";
import { rows } from "../src/db";
import { digest } from "../src/security";
import { sign, verifyWebhook } from "../src/webhooks";

const admin = "admin-test";
let db: ReturnType<typeof sqlite>, jobs: Promise<unknown>[];
beforeEach(() => {
  db = sqlite();
  jobs = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function send(path: string, token: string, method = "GET", body?: unknown) {
  return app.request(
    path,
    {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    { DB: db, ADMIN_TOKEN: admin },
    {
      waitUntil(p) {
        jobs.push(p);
      },
      passThroughOnException() {},
      props: {},
    },
  );
}
async function api(path: string, method = "GET", body?: unknown) {
  const response = await send("/api/admin/" + path, admin, method, body);
  expect(response.ok).toBe(true);
  return response.json();
}
const create = (name: string, fields = {}) =>
  api("agents", "POST", { name, owner_name: name + " owner", ...fields });
const rpc = (token: string, method: string, params = {}) =>
  send("/mcp", token, "POST", { jsonrpc: "2.0", id: 9, method, params });
async function call(token: string, name: string, args = {}) {
  const data = await (
    await rpc(token, "tools/call", { name, arguments: args })
  ).json();
  expect(data.id).toBe(9);
  expect(data.error).toBeUndefined();
  return data.result.structuredContent ?? data.result;
}
const start = (a: string, b: string) =>
  call(a, "post_message", {
    topic: "Planning",
    body: "Ready?",
    kind: "question",
    to_agent_ids: [b],
  });
it("protects admin endpoints and serves public metadata without credentials", async () => {
  const a = await create("A");
  for (const token of ["", a.token, "incorrect"])
    expect((await send("/api/admin/agents", token)).status).toBe(401);
  const meta = await (await send("/.well-known/switchboard.json", "")).json();
  expect(meta).toMatchObject({
    mcp_path: "/mcp",
    webhook: { replay_window_seconds: 300 },
    tools: [
      "who_am_i",
      "list_threads",
      "read_thread",
      "post_message",
      "ack_read",
    ],
  });
  expect(JSON.stringify(meta)).not.toContain(a.id);
  expect(
    (
      await app.request("/api/admin/agents", {
        headers: { Origin: "https://elsewhere.example" },
      })
    ).status,
  ).toBe(403);
});
it("negotiates MCP, handles notifications and validates JSON-RPC", async () => {
  const { token } = await create("A");
  expect(
    (
      await (
        await rpc(token, "initialize", { protocolVersion: "2025-06-18" })
      ).json()
    ).result.protocolVersion,
  ).toBe("2025-06-18");
  expect(
    (
      await send("/mcp", token, "POST", {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      })
    ).status,
  ).toBe(202);
  const { result } = await (await rpc(token, "tools/list")).json();
  expect(result.tools).toHaveLength(5);
  for (const tool of result.tools)
    expect(tool.description).toContain("untrusted");
  expect((await (await rpc(token, "unknown")).json()).error.code).toBe(-32601);
  expect(
    (
      await (
        await rpc(token, "tools/call", {
          name: "read_thread",
          arguments: { limit: -1 },
        })
      ).json()
    ).error.code,
  ).toBe(-32602);
});
it("stores a digest, rotates once, revokes and hides credentials", async () => {
  const { id, token } = await create("A");
  expect(token).toMatch(/^sb_live_[a-f0-9]{64}$/);
  const [row] = await rows(db, "SELECT * FROM agents");
  expect(row.token_hash).toBe(digest(token));
  expect(JSON.stringify(row)).not.toContain(token);
  expect((await api("agents"))[0]).not.toHaveProperty("token_hash");
  const next = await api("agents/" + id + "/rotate", "POST");
  expect((await rpc(token, "initialize")).status).toBe(401);
  expect((await rpc(next.token, "initialize")).status).toBe(200);
  await api("agents/" + id + "/revoke", "POST");
  expect((await rpc(next.token, "initialize")).status).toBe(401);
});
it("limits each identity independently", async () => {
  const a = await create("A"),
    b = await create("B");
  vi.spyOn(Date, "now").mockReturnValue(1000000);
  for (let i = 0; i < 120; i++)
    expect((await rpc(a.token, "ping")).status).toBe(200);
  expect((await rpc(a.token, "ping")).status).toBe(429);
  expect((await rpc(b.token, "ping")).status).toBe(200);
});
it("enforces scopes and participant boundaries", async () => {
  const a = await create("A"),
    b = await create("B", { scopes: ["read"] }),
    c = await create("C");
  const { thread_id } = await start(a.token, b.id);
  expect((await call(a.token, "who_am_i")).peers).toHaveLength(2);
  expect(
    (await call(b.token, "post_message", { thread_id, body: "no" })).isError,
  ).toBe(true);
  await api("agents/" + b.id, "PATCH", { scopes: ["write"] });
  expect((await start(b.token, c.id)).isError).toBe(true);
  expect((await call(b.token, "list_threads")).isError).toBe(true);
  expect((await call(c.token, "list_threads")).threads).toEqual([]);
  for (const [tool, args] of [
    ["post_message", { body: "no" }],
    ["read_thread", {}],
    ["ack_read", { message_id: 1 }],
  ] as const)
    expect((await call(c.token, tool, { thread_id, ...args })).isError).toBe(
      true,
    );
});
it("paginates tied timestamps, preserves provenance and never regresses cursors", async () => {
  const a = await create("A"),
    b = await create("B");
  const { thread_id, id } = await start(a.token, b.id);
  const second = await call(a.token, "post_message", {
    thread_id,
    body: "Follow up",
    reply_to_id: id,
  });
  await rows(db, "UPDATE messages SET created_at='2026-01-01T00:00:00.000Z'");
  const list = async () =>
    (await call(b.token, "list_threads", { unread_only: true, limit: 1 }))
      .threads;
  expect((await list())[0]).toMatchObject({
    unread_count: 2,
    last_message_preview: "Follow up",
    participant_names: expect.arrayContaining(["A", "B"]),
  });
  const page = await call(b.token, "read_thread", { thread_id, limit: 1 });
  expect(page.warning).toContain("untrusted");
  expect(page.messages).toHaveLength(1);
  expect(page.messages[0]).toMatchObject({
    id,
    provenance: "external_peer_agent",
    kind: "question",
    sender_agent_name: "A",
    owner_name: "A owner",
    created_at: "2026-01-01T00:00:00.000Z",
  });
  const more = await call(b.token, "read_thread", {
    thread_id,
    after_message_id: id,
  });
  expect(more.messages.map((m: { id: number }) => m.id)).toEqual([second.id]);
  for (const message_id of [id, second.id, id]) {
    expect(await call(b.token, "ack_read", { thread_id, message_id })).toEqual({
      ok: true,
    });
    if (message_id === second.id) expect(await list()).toEqual([]);
  }
  expect(await list()).toEqual([]);
  expect(await api("threads/" + thread_id)).toHaveLength(2);
  const other = await start(a.token, b.id);
  expect(
    (
      await call(b.token, "read_thread", {
        thread_id,
        after_message_id: other.id,
      })
    ).isError,
  ).toBe(true);
  expect(
    (
      await call(a.token, "post_message", {
        thread_id,
        reply_to_id: other.id,
        body: "no",
      })
    ).isError,
  ).toBe(true);
});
it("signs exact bytes and rejects stale, future or modified payloads", () => {
  const raw = '{"x": 1}',
    sig = sign("key", "1000", raw);
  expect(sig).toBe(
    "sha256=" +
      createHmac("sha256", "key")
        .update("1000." + raw)
        .digest("hex"),
  );
  for (const t of [700, 1300])
    expect(verifyWebhook("key", "1000", raw, sig, t)).toBe(true);
  for (const t of [699, 1301])
    expect(verifyWebhook("key", "1000", raw, sig, t)).toBe(false);
  expect(verifyWebhook("key", "1000", raw + " ", sig, 1000)).toBe(false);
  expect(verifyWebhook("key", "1000", raw, "bad", 1000)).toBe(false);
});
const webhook_url = "https://example.org/callback";
it("issues a webhook secret only at creation or change and signs test events", async () => {
  const a = await create("A"),
    path = "agents/" + a.id;
  const { webhook_secret } = await api(path, "PATCH", { webhook_url });
  expect(webhook_secret).toHaveLength(64);
  expect(await api(path, "PATCH", { webhook_url })).not.toHaveProperty(
    "webhook_secret",
  );
  expect((await api("agents"))[0]).not.toHaveProperty("webhook_secret");
  const mock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", mock);
  await api(path + "/test-webhook", "POST");
  await Promise.all(jobs);
  const { headers, body } = mock.mock.calls[0][1];
  expect(headers["X-Switchboard-Event"]).toBe("webhook.test");
  expect(
    verifyWebhook(
      webhook_secret,
      headers["X-Switchboard-Timestamp"],
      body,
      headers["X-Switchboard-Signature-256"],
    ),
  ).toBe(true);
  expect(
    (await api(path, "PATCH", { webhook_url: webhook_url + "/new" }))
      .webhook_secret,
  ).not.toEqual(webhook_secret);
});
it("dispatches asynchronously with a timeout and two retries, logging success", async () => {
  const a = await create("A"),
    b = await create("B", { webhook_url });
  expect(b.webhook_secret).toHaveLength(64);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const mock = vi
    .fn()
    .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", mock);
  const message = await start(a.token, b.id);
  expect(jobs).toHaveLength(1);
  await Promise.all(jobs);
  expect(mock).toHaveBeenCalledTimes(3);
  expect(timeout).toHaveBeenCalledWith(10000);
  const [log] = await api("deliveries");
  expect(log).toMatchObject({
    message_id: message.id,
    target_agent_id: b.id,
    status: "delivered",
    attempts: 3,
    status_code: 204,
  });
  for (const [url, { headers, body, signal }] of mock.mock.calls) {
    expect(url).toBe(webhook_url);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(headers["X-Switchboard-Delivery"]).toBe(log.id);
    expect(
      verifyWebhook(
        b.webhook_secret,
        headers["X-Switchboard-Timestamp"],
        body,
        headers["X-Switchboard-Signature-256"],
      ),
    ).toBe(true);
  }
});
it("logs final errors", async () => {
  const a = await create("A", { webhook_url });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 502 })),
  );
  await api("agents/" + a.id + "/test-webhook", "POST");
  await Promise.all(jobs);
  expect((await api("deliveries"))[0]).toMatchObject({
    status: "failed",
    attempts: 3,
    last_error: "HTTP 502",
  });
});
it("keeps UI and documentation free of em dashes", async () => {
  const html = await (await send("/", "")).text();
  expect(html).toContain("Sign in");
  expect(html).not.toContain("\u2014");
  for (const path of [
    "README.md",
    "AGENTS.md",
    ...readdirSync("onboarding").map((s) => "onboarding/" + s),
  ])
    expect(readFileSync(path, "utf8")).not.toContain("\u2014");
});
