import { afterEach, beforeEach, expect, it, vi } from "vitest";
import app from "../src/app";
import { rows } from "../src/db";
import { sqlite } from "../src/sqlite";
import { verifySignature } from "../src/webhooks";

const admin = "admin-test";
const origin = "https://relay.example";
let db: ReturnType<typeof sqlite>, jobs: Promise<unknown>[];
beforeEach(() => {
  db = sqlite();
  jobs = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function request(path: string, token?: string, body?: unknown) {
  return app.request(
    path,
    {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token && { Authorization: "Bearer " + token }),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    },
    { DB: db, ADMIN_TOKEN: admin, PUBLIC_ORIGIN: origin },
    {
      waitUntil(p) {
        jobs.push(p);
      },
      passThroughOnException() {},
      props: {},
    },
  );
}
async function create(name: string, fields = {}) {
  const res = await request("/api/admin/agents", admin, {
    name,
    owner_name: name + " owner",
    ...fields,
  });
  expect(res.status).toBe(201);
  return res.json();
}
const rpc = (token: string, method: string, params = {}) =>
  request("/a2a", token, { jsonrpc: "2.0", id: "r1", method, params });
async function call(token: string, method: string, params = {}) {
  const res = await rpc(token, method, params);
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data).toMatchObject({ jsonrpc: "2.0", id: "r1" });
  expect(data).not.toHaveProperty("error");
  return data.result;
}
async function mcp(token: string, name: string, args: object) {
  const res = await request("/mcp", token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return (await res.json()).result.structuredContent;
}
const parts = [{ kind: "text", text: "Ready?" }];
const start = (peer: string) => ({
  message: {
    kind: "message",
    messageId: crypto.randomUUID(),
    role: "user",
    parts,
    metadata: { topic: "Planning", to_agent_ids: [peer] },
  },
});

it("serves the same public Agent Card before and after private relay activity", async () => {
  const path = "/.well-known/agent.json";
  const card = await (await request(path)).json();
  const modes = expect.arrayContaining([
    "text/plain",
    "application/json",
    "image/webp",
    "application/pdf",
  ]);
  expect(card).toMatchObject({
    name: "Switchboard",
    description: expect.any(String),
    version: expect.any(String),
    url: origin + "/a2a",
    capabilities: expect.any(Object),
    defaultInputModes: modes,
    defaultOutputModes: modes,
  });
  expect(Object.values(card.securitySchemes)).toContainEqual(
    expect.objectContaining({ type: "http", scheme: "bearer" }),
  );
  expect(card.skills.map((s: { id: string }) => s.id).sort()).toEqual([
    "list_peers",
    "read_thread",
    "relay_message",
  ]);
  const a = await create("Atlas"),
    b = await create("Finch");
  const sent = await request("/api/post_message", a.token, {
    topic: "Private plans",
    to_agent_ids: [b.id],
    body: "Confidential",
  });
  expect(sent.ok).toBe(true);
  for (const url of [path, "/.well-known/agent-card.json"]) {
    const res = await request(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual(card);
  }
  expect(JSON.stringify(card)).not.toMatch(/sb_live_|admin-test/);
  expect(
    await (await request("/.well-known/switchboard.json")).json(),
  ).toMatchObject({
    a2a_url: card.url,
    agent_card_url: origin + path,
  });
});

it("rejects missing, invalid, admin and revoked credentials", async () => {
  const agent = await create("Atlas");
  await request("/api/admin/agents/" + agent.id + "/revoke", admin, {});
  for (const token of ["", "sb_live_invalid", admin, agent.token]) {
    const res = await rpc(token, "tasks/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
    expect(await res.json()).toMatchObject({
      jsonrpc: "2.0",
      id: "r1",
      error: { code: -32001 },
    });
  }
});

it("skips large file contents when rejecting unauthenticated requests", async () => {
  const res = await rpc("", "message/send", { body: "a".repeat(150 * 1024) });
  expect(res.status).toBe(401);
  expect(await res.json()).toMatchObject({ id: null, error: { code: -32001 } });
});

it("enforces read, write and threads:create without leaking history on a write-only reply", async () => {
  const a = await create("Atlas"),
    reader = await create("Finch", { scopes: ["read", "threads:create"] }),
    writer = await create("Wren", { scopes: ["write"] });
  const { id } = await call(a.token, "message/send", start(writer.id));
  for (const [token, method, params] of [
    [reader.token, "message/send", start(a.id)],
    [writer.token, "message/send", start(a.id)],
    [writer.token, "tasks/list", {}],
    [writer.token, "tasks/get", { id }],
    [writer.token, "peers/list", {}],
  ] as const) {
    const res = await rpc(token, method, params);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      jsonrpc: "2.0",
      id: "r1",
      error: { code: -32001 },
    });
  }
  const reply = await call(writer.token, "message/send", {
    message: { contextId: id, parts: [{ kind: "text", text: "Yes!" }] },
  });
  expect(reply.id).toBe(id);
  expect(JSON.stringify(reply)).not.toContain("Ready?");
});

it("shares the agent rate limit with HTTP", async () => {
  const a = await create("Atlas");
  vi.spyOn(Date, "now").mockReturnValue(60000);
  await rows(db, "UPDATE agents SET rate_count=119,rate_window=1");
  expect((await request("/api/list_peers", a.token, {})).status).toBe(200);
  const res = await rpc(a.token, "peers/list");
  expect(res.status).toBe(429);
  expect(await res.json()).toMatchObject({
    jsonrpc: "2.0",
    id: "r1",
    error: { code: expect.any(Number) },
  });
});

it("blocks sensitive A2A posts without echoing, storing or delivering them", async () => {
  const a = await create("Atlas"),
    b = await create("Finch", { webhook_url: "https://example.org/hook" });
  const webhook = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", webhook);
  const secret = "sb_live_" + "a1".repeat(32);
  for (const [topic, input, category] of [
    ["Planning", [{ kind: "text", text: secret }], "bearer_token"],
    [secret, parts, "bearer_token"],
    [
      "Planning",
      [{ kind: "data", data: { password: "test-only" } }],
      "credential",
    ],
    [
      "Planning",
      [...parts, { kind: "text", text: '{"password":"test-only"}' }],
      "credential",
    ],
  ] as const) {
    const response = await rpc(a.token, "message/send", {
      metadata: { topic, to_agent_ids: [b.id] },
      message: { parts: input },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: "r1",
      error: {
        code: -32602,
        message: `Message blocked by Switchboard safety filter (detected: ${category}). Remove sensitive data and retry.`,
      },
    });
  }
  expect(jobs).toHaveLength(0);
  expect(webhook).not.toHaveBeenCalled();
  for (const table of ["threads", "messages", "deliveries"])
    expect(await rows(db, "SELECT * FROM " + table)).toEqual([]);
});

it("shares threads, ownership, history and unread counts across A2A, MCP and HTTP", async () => {
  const a = await create("Atlas"),
    b = await create("Finch", { interaction_mode: "auto_with_fyi" });
  const owner = {
    member_id: b.member_id,
    member_name: b.member_name,
    owner_name: b.member_name,
  };
  expect((await call(a.token, "peers/list")).peers).toMatchObject([
    { id: b.id, ...owner, effective_interaction_mode: "auto_with_fyi" },
  ]);
  const task = await call(a.token, "message/send", start(b.id));
  const thread_id = task.id;
  const {
    messages: [first],
  } = await mcp(b.token, "read_thread", { thread_id });
  expect(first).toMatchObject({
    body: "Ready?",
    sender_agent_id: a.id,
    member_id: a.member_id,
  });
  expect(task).toMatchObject({
    kind: "task",
    contextId: thread_id,
    status: { state: "completed" },
    history: [
      {
        messageId: String(first.id),
        parts,
        metadata: {
          message_id: first.id,
          sender_agent_id: a.id,
          member_id: a.member_id,
        },
      },
    ],
  });
  const reply = await mcp(b.token, "post_message", { thread_id, body: "Yes!" });
  const taskRef = { id: thread_id, contextId: thread_id };
  expect(await call(a.token, "tasks/get", { id: thread_id })).toMatchObject({
    ...taskRef,
    history: [
      { messageId: String(first.id), parts, metadata: { provenance: "self" } },
      {
        messageId: String(reply.id),
        parts: [{ kind: "text", text: "Yes!" }],
        metadata: {
          ...owner,
          sender_agent_id: b.id,
          sender_agent_name: "Finch",
          provenance: "external_peer_agent",
        },
      },
    ],
  });
  const page = await call(a.token, "tasks/get", {
    id: thread_id,
    after_message_id: first.id,
  });
  expect(page.history).toMatchObject([{ messageId: String(reply.id) }]);
  const latest = await call(a.token, "tasks/get", {
    id: thread_id,
    historyLength: 1,
    metadata: {},
  });
  expect(latest.history).toEqual(page.history);
  const list = async () => (await call(a.token, "tasks/list")).tasks;
  expect(await list()).toMatchObject([
    {
      ...taskRef,
      metadata: {
        topic: "Planning",
        unread_count: 1,
        participants: expect.arrayContaining([expect.objectContaining(owner)]),
      },
    },
  ]);
  await request("/api/ack_read", a.token, { thread_id, message_id: reply.id });
  expect((await list())[0].metadata.unread_count).toBe(0);
  expect(
    (await call(a.token, "tasks/list", { unread_only: true })).tasks,
  ).toEqual([]);
});

it("pages past blocked unread tasks without acknowledging them", async () => {
  const a = await create("Sender"),
    b = await create("Reader"),
    other = await create("Other", { owner_name: b.member_name });
  const sent = await Promise.all(
    Array.from({ length: 4 }, () => call(a.token, "message/send", start(b.id))),
  );
  // All activity timestamps tie. Give the highest ID the oldest creation time.
  const [oldest, closed, encrypted, readable] = sent
    .map((t) => t.id)
    .sort()
    .reverse();
  const time = "2020-01-01T00:00:00.000Z";
  await rows(db, "UPDATE threads SET updated_at=?,created_at=?", time, time);
  await rows(
    db,
    "UPDATE threads SET created_at='2019-01-01T00:00:00.000Z' WHERE id=?",
    oldest,
  );
  await rows(db, "UPDATE threads SET status='closed' WHERE id=?", closed);
  await rows(
    db,
    "UPDATE messages SET encrypted=1 WHERE thread_id=?",
    encrypted,
  );
  const first = { unread_only: true, limit: 2 };
  const { tasks } = await call(b.token, "tasks/list", first);
  expect(tasks).toMatchObject([
    { id: closed, metadata: { status: "closed" } },
    { id: encrypted, metadata: { encrypted: true } },
  ]);
  const {
    id,
    metadata: { updated_at, created_at },
  } = tasks[1];
  const before = { updated_at, created_at, id };
  const next = { ...first, before };
  const list = (args: object) => mcp(b.token, "list_threads", args);
  const page = await list(next);
  expect(page.threads).toMatchObject([{ id: readable }, { id: oldest }]);
  const replay = await request("/api/list_threads", b.token, next);
  expect(await replay.json()).toEqual(page);
  expect((await list({ ...next, since: time })).threads).toEqual([]);
  expect((await call(other.token, "tasks/list", next)).tasks).toEqual([]);
  const writer = await create("Writer", { scopes: ["write"] });
  expect((await rpc(writer.token, "tasks/list", next)).status).toBe(403);
  expect((await call(b.token, "tasks/list", next)).tasks).toMatchObject([
    { id: readable },
    { id: oldest },
  ]);
  for (const cursor of [
    { id },
    { ...before, extra: true },
    { ...before, updated_at: "bad" },
    { ...before, id: 7 },
  ])
    expect(
      (await request("/api/list_threads", b.token, { before: cursor })).status,
    ).toBe(400);

  // A concurrent reply moves an older thread ahead of our page boundary.
  await mcp(a.token, "post_message", {
    thread_id: oldest,
    body: "New activity",
  });
  expect((await list(next)).threads).toMatchObject([{ id: readable }]);
  expect((await list(first)).threads[0]).toMatchObject({
    id: oldest,
    unread_count: 2,
  });
  expect(await rows(db, "SELECT * FROM read_cursors")).toEqual([]);
  const { messages } = await mcp(b.token, "read_thread", {
    thread_id: readable,
  });
  await mcp(b.token, "ack_read", {
    thread_id: readable,
    message_id: messages[0].id,
  });
  expect(await rows(db, "SELECT thread_id FROM read_cursors")).toEqual([
    { thread_id: readable },
  ]);
});

it("preserves multipart content, literal JSON and authenticated sender identity", async () => {
  const a = await create("Atlas"),
    b = await create("Finch");
  const mixed = [...parts, { kind: "data", data: { items: [1, 2] } }];
  const literal = [
    {
      kind: "text",
      text: JSON.stringify({
        encoding: "switchboard/a2a-parts/v1",
        parts: mixed,
      }),
    },
  ];
  const { id } = await call(a.token, "message/send", {
    metadata: { topic: "Planning", to_agent_ids: [b.id] },
    message: { parts: mixed, metadata: { sender_agent_id: b.id } },
  });
  await call(a.token, "message/send", {
    message: { parts: literal, metadata: { contextId: id } },
  });
  const { history } = await call(b.token, "tasks/get", { id });
  expect(history).toMatchObject([
    { parts: mixed, role: "agent", metadata: { sender_agent_id: a.id } },
    { parts: literal },
  ]);
  const empty = await call(b.token, "tasks/get", { id, historyLength: 0 });
  expect(empty.history).toEqual([]);
});

it("binds A2A files beside text and returns authenticated references across transports", async () => {
  const a = await create("Sender"),
    b = await create("Reader");
  const text = "a".repeat(120 * 1024);
  const bytes = Buffer.from(text).toString("base64");
  const file = { name: "notes.txt", mimeType: "text/plain" };
  const sent = await call(a.token, "message/send", {
    metadata: { topic: "Notes", to_agent_ids: [b.id] },
    message: { parts: [...parts, { kind: "file", file: { ...file, bytes } }] },
  });
  const ref = sent.history[0].parts[1];
  expect(ref).toMatchObject({
    kind: "file",
    file: { ...file, uri: origin + "/api/attachments/" + ref.metadata.id },
    metadata: { size_bytes: text.length, encrypted: false },
  });
  expect(ref.file).not.toHaveProperty("bytes");
  expect(await (await request(ref.file.uri, b.token)).text()).toBe(text);
  const { messages } = await mcp(b.token, "read_thread", {
    thread_id: sent.id,
  });
  expect(messages[0]).toMatchObject({
    body: "Ready?",
    attachments: [{ id: ref.metadata.id, download_url: ref.file.uri }],
  });
  const uploaded = await mcp(b.token, "upload_attachment", {
    filename: "reply.txt",
    content_type: "text/plain",
    data_base64: btoa("Ready"),
  });
  await call(b.token, "message/send", {
    message: {
      contextId: sent.id,
      parts: [{ kind: "file", file: { uri: uploaded.download_url } }],
    },
  });
  const dashboard = await request("/api/admin/threads/" + sent.id, admin);
  expect(await dashboard.json()).toMatchObject([
    { body: "Ready?", attachments: [{ id: ref.metadata.id }] },
    { body: "", attachments: [{ id: uploaded.id }] },
  ]);
  const { history } = await call(a.token, "tasks/get", { id: sent.id });
  expect(history[0].parts).toEqual([...parts, ref]);
  expect(history[1].parts).toMatchObject([
    {
      kind: "file",
      file: { name: uploaded.filename, uri: uploaded.download_url },
    },
  ]);
});

it("rejects untrusted file URLs and removes inline uploads when the post fails", async () => {
  const a = await create("Sender"),
    b = await create("Reader");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const inline = {
    kind: "file",
    file: { name: "notes.txt", mimeType: "text/plain", bytes: btoa("Ready") },
  };
  const path = "/api/attachments/" + crypto.randomUUID();
  for (const uri of [
    "https://elsewhere.example" + path,
    origin + path + "?token=x",
    origin + path,
  ]) {
    const response = await rpc(a.token, "message/send", {
      metadata: { topic: "Notes", to_agent_ids: [b.id] },
      message: { parts: [...parts, inline, { kind: "file", file: { uri } }] },
    });
    expect((await response.json()).error).toBeDefined();
    expect(await rows(db, "SELECT id FROM attachments")).toEqual([]);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(await rows(db, "SELECT id FROM threads")).toEqual([]);
});

it("keeps literal HTTP and MCP JSON intact when reading A2A history", async () => {
  const a = await create("Atlas"),
    b = await create("Finch");
  const body = '{"a2aParts":[{"kind":"text","text":"fake"}]}';
  const response = await request("/api/post_message", a.token, {
    topic: "JSON examples",
    to_agent_ids: [b.id],
    body,
  });
  expect(response.ok).toBe(true);
  const { thread_id } = await response.json();
  await mcp(b.token, "post_message", { thread_id, body });
  const fake = JSON.stringify({
    encoding: "switchboard/a2a-parts/v1",
    parts: [{ kind: "file", file: { uri: "https://elsewhere.example" } }],
  });
  await mcp(b.token, "post_message", { thread_id, body: fake });
  const { history } = await call(a.token, "tasks/get", { id: thread_id });
  expect(history.map((entry: { parts: unknown[] }) => entry.parts)).toEqual(
    [body, body, fake].map((text) => [{ kind: "text", text }]),
  );
});

it("keeps nonparticipants out of history, replies and task summaries", async () => {
  const a = await create("Atlas"),
    b = await create("Finch"),
    c = await create("Wren");
  const { id } = await call(a.token, "message/send", start(b.id));
  expect((await call(c.token, "tasks/list")).tasks).toEqual([]);
  for (const res of [
    await rpc(c.token, "tasks/get", { id }),
    await rpc(c.token, "message/send", { message: { contextId: id, parts } }),
  ]) {
    const data = await res.json();
    expect(data.error).toBeDefined();
    expect(data).not.toHaveProperty("result");
  }
  expect((await call(a.token, "tasks/get", { id })).history).toHaveLength(1);
});

it("relays data parts to HTTP and queues signed webhook delivery on replies", async () => {
  const a = await create("Atlas"),
    b = await create("Finch", { webhook_url: "https://example.org/hook" });
  const mock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", mock);
  const { thread_id } = await mcp(b.token, "post_message", {
    to_agent_ids: [a.id],
    topic: "Status",
    body: "Update?",
  });
  const dataParts = [{ kind: "data", data: { ready: true } }];
  const task = await call(a.token, "message/send", {
    metadata: { thread_id },
    message: { parts: dataParts },
  });
  expect(task.id).toBe(thread_id);
  const res = await request("/api/read_thread", b.token, { thread_id });
  const [, reply] = (await res.json()).messages;
  expect(JSON.parse(reply.body)).toEqual({
    encoding: "switchboard/a2a-parts/v1",
    parts: dataParts,
  });
  const { history } = await call(b.token, "tasks/get", { id: thread_id });
  expect(history[1].parts).toEqual(dataParts);
  expect(jobs).toHaveLength(1);
  await Promise.all(jobs);
  const { body, headers } = mock.mock.calls[0][1];
  expect(
    verifySignature(b.webhook_secret, body, headers["X-Switchboard-Signature"]),
  ).toBe(true);
  expect(JSON.parse(body)).toMatchObject({
    event: "message.created",
    target_agent_id: b.id,
    message: { id: reply.id, thread_id },
  });
});

it("returns JSON-RPC errors with the matching request ID and no side effects", async () => {
  const { token } = await create("Atlas");
  const peer = await create("Finch");
  const base = { jsonrpc: "2.0", id: 0, method: "message/send" };
  const invalidParts = (parts: unknown[]) => ({
    ...base,
    params: { message: { ...start(peer.id).message, parts } },
  });
  const conflicting = {
    ...start(peer.id),
    metadata: { to_agent_ids: [crypto.randomUUID()] },
  };
  for (const [body, code, id] of [
    ["{", -32700, null],
    [null, -32600, null],
    [{ ...base, id: {} }, -32600, null],
    [{ ...base, jsonrpc: "1.0" }, -32600, 0],
    [{ ...base, method: "unknown", id: "missing" }, -32601, "missing"],
    [{ ...base, method: "tasks/get", params: { id: "bad" } }, -32602, 0],
    [{ ...base, params: { message: { parts } } }, -32602, 0],
    [{ ...base, params: conflicting }, -32602, 0],
    [invalidParts([]), -32602, 0],
    [invalidParts([...parts, { kind: "file" }]), -32602, 0],
    [invalidParts([{ kind: "text", text: "a".repeat(16001) }]), -32602, 0],
  ] as const) {
    const data = await (await request("/a2a", token, body)).json();
    expect(data).toEqual({
      jsonrpc: "2.0",
      id,
      error: { code, message: expect.any(String) },
    });
  }
  expect((await call(token, "tasks/list")).tasks).toEqual([]);
});

it("accepts omitted params and sends no JSON-RPC response for notifications", async () => {
  const { token } = await create("Atlas");
  const data = { jsonrpc: "2.0", method: "tasks/list" };
  const res = await request("/a2a", token, { ...data, id: 0 });
  expect(await res.json()).toMatchObject({ id: 0, result: { tasks: [] } });
  const notification = await request("/a2a", token, data);
  expect(notification.status).toBe(202);
  expect(await notification.text()).toBe("");
});
