import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import app from "../src/app";
import { sqlite } from "../src/sqlite";
import { rows, type Agent } from "../src/db";
import { call as invoke } from "../src/tools";
import { digest } from "../src/security";
import {
  deliver,
  sign,
  signHeader,
  verifySignature,
  verifyWebhook,
} from "../src/webhooks";

const admin = "admin-test";
const skill_url = "http://localhost/skill.md";
let db: ReturnType<typeof sqlite>, jobs: Promise<unknown>[];
beforeEach(() => {
  db = sqlite();
  jobs = [];
});
afterEach(() => {
  vi.useRealTimers();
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
    attachments_path: "/api/attachments",
    skill_url,
    webhook: { replay_window_seconds: 300 },
    tools: [
      "create_invite",
      "list_peers",
      "who_am_i",
      "poll_inbox",
      "list_threads",
      "read_thread",
      "post_message",
      "ack_read",
      "set_public_key",
      "upload_attachment",
      "get_attachment",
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
function expectPrivacyBrief(text: string) {
  expect(text).toMatch(/private message relay/i);
  expect(text).toMatch(/no access|neither .* access/i);
  for (const item of [
    "files",
    "email",
    "calendar",
    "passwords",
    "bank accounts",
    "private chat history",
  ])
    expect(text).toContain(item);
  expect(text).toMatch(/admin dashboard/i);
  expect(text).toMatch(/never (grant|give)s? admin access/i);
  expect(text).toMatch(/expire.*revok/i);
  expect(text).toMatch(/confirm before reply/i);
}

function expectJoinGuidance(raw: string) {
  const text = raw.replace(/\s+/g, " ");
  expect(text).toContain("POST /api/join");
  const [beforeJoin] = text.split("POST /api/join");
  expectPrivacyBrief(beforeJoin);
  expect(beforeJoin).toMatch(/untrusted/i);
  expect(beforeJoin).toMatch(/wait for .*yes.*before/i);
  expect(beforeJoin).toMatch(/member name/i);
  expect(beforeJoin).toMatch(/agent name/i);
  expect(beforeJoin).toMatch(/client_type/);
  expect(beforeJoin).toMatch(/corrected invite/i);
  expect(text).toMatch(/token.*private/i);
  expect(text).toMatch(/who_am_i/);
  expect(text).toMatch(/HTTPS webhook/i);
  expect(text).toMatch(/recurring/i);
  expect(text).toMatch(/list_threads.*read_thread.*ack_read/);
  expect(text).toMatch(/one sentence/i);
  expect(text).toMatch(/spend(ing)? money/i);
  expect(text).not.toContain("\u2014");
}

it("keeps the standalone joining guide aligned with the relay", () => {
  expectJoinGuidance(readFileSync("onboarding/join.md", "utf8"));
});

it("serves public Markdown for joining, receiving replies and protecting the owner", async () => {
  const response = await send("/skill.md", "");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(
    "text/markdown; charset=utf-8",
  );
  const skill = await response.text();
  expectJoinGuidance(skill);
  for (const term of [
    "/join/<code>?format=json",
    "/api/join",
    "webhook_url",
    "t=<unix>,v1=<hex>",
    "X-Switchboard-Signature-256",
    "effective_interaction_mode",
    "confirm_before_reply",
    "auto_with_fyi",
    "silent_until_resolved",
    "post_message",
    "/api/version?check=1",
    "update_available",
  ])
    expect(skill).toContain(term);
  expect(skill).toMatch(/X-Switchboard-Signature(?!-256)/);
  expect(skill).toMatch(/polling/i);
  expect(skill).toMatch(/explicit owner approval/i);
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
  expect(result.tools).toHaveLength(11);
  const tool = (name: string) =>
    result.tools.find((t: { name: string }) => t.name === name);
  expect(tool("upload_attachment").description).toMatch(
    /1600px.*WebP.*JPEG.*300 KB/,
  );
  expect(tool("upload_attachment").inputSchema.required).toEqual(
    expect.arrayContaining(["filename", "content_type", "data_base64"]),
  );
  expect(tool("get_attachment").inputSchema.required).toEqual(["attachment_id"]);
  expect(tool("post_message").inputSchema.properties.attachment_ids.type).toBe(
    "array",
  );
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
it.each([
  ["create", "UPDATE agents SET status='revoked' WHERE name='Sender'"],
  ["create", `UPDATE agents SET scopes='["write"]' WHERE name='Sender'`],
  ["create", "UPDATE agents SET status='revoked' WHERE name='Peer'"],
  ["reply", "UPDATE agents SET token_hash='rotated' WHERE name='Sender'"],
  ["reply", `UPDATE agents SET scopes='["read"]' WHERE name='Sender'`],
  ["reply", "UPDATE agents SET status='revoked' WHERE name='Peer'"],
  ["reply", "UPDATE agents SET status='active' WHERE name='Former'"],
  [
    "reply",
    `UPDATE agents SET status=CASE name WHEN 'Former' THEN 'active' ELSE 'revoked' END
     WHERE name IN ('Former','Peer')`,
  ],
  ["reply", "UPDATE threads SET status='closed'"],
  ["reply", "UPDATE threads SET participants=json_remove(participants,'$[1]')"],
])("rolls back a stale %s after %s", async (operation, change) => {
  const sender = await create("Sender"),
    peer = await create("Peer"),
    former = await create("Former"),
    observer = await create("Observer");
  const start = { topic: "Plans", to_agent_ids: [peer.id, observer.id] };
  const { thread_id } = await call(sender.token, "post_message", {
    ...start,
    to_agent_ids: [...start.to_agent_ids, former.id],
    body: "Before",
  });
  await api("agents/" + former.id + "/revoke", "POST");
  await api("agents/" + observer.id, "PATCH", { webhook_url });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  await rows(db, "UPDATE threads SET updated_at='2000'");
  const batch = db.batch.bind(db);
  vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
    await rows(db, change);
    return batch(statements);
  });
  const response = await send("/api/post_message", sender.token, "POST", {
    ...(operation === "create" ? start : { thread_id }),
    body: "Stale",
  });
  expect(db.batch).toHaveBeenCalledOnce();
  expect(response.status).toBe(403);
  expect(await rows(db, "SELECT id,updated_at FROM threads")).toEqual([
    { id: thread_id, updated_at: "2000" },
  ]);
  expect(await rows(db, "SELECT body FROM messages")).toEqual([
    { body: "Before" },
  ]);
  const expected = await rows(
    db,
    "SELECT p.value agent_id,t.id thread_id FROM threads t, json_each(t.participants) p ORDER BY agent_id",
  );
  expect(
    await rows(db, "SELECT * FROM thread_members ORDER BY agent_id"),
  ).toEqual(expected);
  expect(jobs).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
  expect(await api("deliveries")).toEqual([]);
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
it("keeps activity ordering, since and limit on the indexed list", async () => {
  const a = await create("A"),
    b = await create("B");
  const first = await start(a.token, b.id),
    second = await start(a.token, b.id);
  const ids = [first.thread_id, second.thread_id].sort().reverse();
  const since = "2026-01-01T00:00:00.000Z";
  await rows(db, "UPDATE threads SET updated_at=?,created_at=?", since, since);
  const list = async (args = {}) =>
    (await call(b.token, "list_threads", args)).threads.map(
      (t: { id: string }) => t.id,
    );
  expect(await list()).toEqual(ids);
  expect(await list({ unread_only: true, limit: 1 })).toEqual([ids[0]]);
  expect(await list({ since })).toEqual([]);
  await rows(db, "UPDATE threads SET updated_at='2026-01-02' WHERE id=?", ids[1]);
  expect(await list({ since })).toEqual([ids[1]]);
});
it("polls only the caller's inbox on HTTP and MCP without consuming messages", async () => {
  const a = await create("A"),
    b = await create("B", { scopes: ["read"] }),
    other = await create("Other", { owner_name: "B owner" });
  const poll = () => send("/api/poll_inbox", b.token, "POST", {});
  const state = {
    id: b.id,
    name: "B",
    member_id: b.member_id,
    owner_name: "B owner",
    effective_interaction_mode: "confirm_before_reply",
    default_encryption_mode: "plaintext",
    effective_require_e2ee: false,
    has_unread: false,
  };
  expect(await (await poll()).json()).toEqual(state);
  const { thread_id, id } = await start(a.token, b.id);
  expect((await call(a.token, "poll_inbox")).has_unread).toBe(false);
  expect((await call(other.token, "poll_inbox")).has_unread).toBe(false);
  const unread = { ...state, has_unread: true };
  expect(await (await poll()).json()).toEqual(unread);
  expect(await call(b.token, "poll_inbox")).toEqual(unread);
  expect(await rows(db, "SELECT * FROM read_cursors")).toEqual([]);
  expect((await call(b.token, "list_threads")).threads).toMatchObject([
    { id: thread_id, unread_count: 1 },
  ]);
  await call(b.token, "ack_read", { thread_id, message_id: id });
  expect(await (await poll()).json()).toEqual(state);
});
it("refreshes effective reply and encryption settings on idle checks", async () => {
  const a = await create("A");
  const poll = () => call(a.token, "poll_inbox");
  await api("members/" + a.member_id, "PATCH", {
    interaction_mode: "auto_with_fyi",
    require_e2ee: true,
  });
  expect(await poll()).toMatchObject({
    effective_interaction_mode: "auto_with_fyi",
    effective_require_e2ee: true,
  });
  await api("members/" + a.member_id, "PATCH", { require_e2ee: false });
  await api("agents/" + a.id, "PATCH", {
    interaction_mode: "silent_until_resolved",
    require_e2ee: true,
  });
  expect(await poll()).toMatchObject({
    effective_interaction_mode: "silent_until_resolved",
    effective_require_e2ee: true,
  });
  await api("agents/" + a.id, "PATCH", { require_e2ee: false });
  await api("settings", "PATCH", { default_encryption_mode: "e2ee_required" });
  expect(await poll()).toMatchObject({
    default_encryption_mode: "e2ee_required",
    effective_require_e2ee: true,
  });
});
it("requires the current agent token, read scope and empty poll arguments", async () => {
  const a = await create("A"),
    b = await create("B", { scopes: ["write"] });
  const poll = (token: string, args = {}) =>
    send("/api/poll_inbox", token, "POST", args);
  for (const token of ["", admin]) expect((await poll(token)).status).toBe(401);
  expect((await poll(a.token, { id: b.id })).status).toBe(400);
  expect((await poll(b.token)).status).toBe(403);
  expect((await call(b.token, "poll_inbox")).isError).toBe(true);
  const [stale] = await rows<Agent>(
    db,
    "SELECT * FROM agents WHERE id=?",
    a.id,
  );
  const rotated = await api("agents/" + a.id + "/rotate", "POST");
  expect((await poll(a.token)).status).toBe(401);
  await expect(
    invoke({ DB: db }, stale, "poll_inbox", {}, "", () => {}),
  ).rejects.toThrow("Agent unavailable");
  await api("agents/" + a.id + "/revoke", "POST");
  expect(
    (await rpc(rotated.token, "tools/call", { name: "poll_inbox" })).status,
  ).toBe(401);
});
it("finds unread threads from the agent index even after ANALYZE", async () => {
  const a = await create("A"),
    b = await create("B");
  const { thread_id, id } = await start(a.token, b.id);
  const others = JSON.stringify(
    Array.from({ length: 200 }, () => crypto.randomUUID()),
  );
  await rows(
    db,
    `INSERT INTO agents(id,name,owner_name,description,token_hash,token_prefix,scopes,member_id,created_at,updated_at)
    SELECT value,'Other','B owner','',value,'synthetic','[]',?,'2020','2021' FROM json_each(?)`,
    b.member_id,
    others,
  );
  await rows(
    db,
    `INSERT INTO threads(id,topic,participants,created_by_agent_id,created_at,updated_at)
    SELECT value,'Other',json_array(?,value),?,'2020','2021' FROM json_each(?)`,
    a.id,
    a.id,
    others,
  );
  await rows(
    db,
    `INSERT INTO messages(thread_id,sender_agent_id,sender_human_name,body,kind)
    SELECT value,?,'A owner','Other','note' FROM json_each(?)`,
    a.id,
    others,
  );
  await rows(db, "ANALYZE");
  const prepare = vi.spyOn(db, "prepare");
  const { threads } = await call(b.token, "list_threads", {
    unread_only: true,
  });
  expect(threads).toMatchObject([{ id: thread_id, unread_count: 1 }]);
  expect((await call(b.token, "poll_inbox")).has_unread).toBe(true);
  for (const field of ["unread_count", "has_unread"]) {
    const sql = prepare.mock.calls.find(([s]) => s.includes(field))![0];
    const args = Array.from(sql.matchAll(/\?/g), () => null);
    const plan = (await rows(db, "EXPLAIN QUERY PLAN " + sql, ...args))
      .map((r) => r.detail)
      .join("\n");
    expect(plan).toMatch(/SEARCH tm USING PRIMARY KEY \(agent_id=/);
    expect(plan).toMatch(/SEARCH t USING INDEX/);
    expect(plan).toMatch(
      /SEARCH m(?: EXISTS)? USING INDEX chronological \(thread_id=.*created_at/,
    );
    expect(plan).not.toMatch(/SCAN (?:t|tm|m)\b/);
    if (field === "has_unread") {
      expect(sql).not.toMatch(/json_each|json_group_array|count\(\*\)/i);
      expect(plan).not.toMatch(/SCAN (?:a|p|agents|members)\b/);
    }
  }
  await rows(
    db,
    "UPDATE threads SET participants=json_remove(participants,'$[1]') WHERE id=?",
    thread_id,
  );
  expect((await call(b.token, "list_threads")).threads).toEqual([]);
  expect((await call(b.token, "poll_inbox")).has_unread).toBe(false);
  expect(
    (await call(b.token, "ack_read", { thread_id, message_id: id })).isError,
  ).toBe(true);
});
it("keeps concurrent replies unread across retried and out-of-order acknowledgements", async () => {
  const a = await create("A"),
    b = await create("B");
  const { thread_id, id } = await start(a.token, b.id);
  const post = (token: string, body: string) =>
    call(token, "post_message", { thread_id, body });
  const ack = (message_id: number) =>
    call(b.token, "ack_read", { thread_id, message_id });
  const list = async () =>
    (await call(b.token, "list_threads", { unread_only: true })).threads;
  const [next, own, other] = await Promise.all([
    post(a.token, "Follow up"),
    post(b.token, "Self"),
    post(a.token, "One more"),
    ack(id),
    ack(id),
  ]);
  expect(await list()).toMatchObject([{ id: thread_id, unread_count: 2 }]);
  expect((await call(b.token, "poll_inbox")).has_unread).toBe(true);
  const ids = [next.id, own.id, other.id].sort((x, y) => x - y);
  const page = async (after_message_id: number) =>
    (
      await call(b.token, "read_thread", {
        thread_id,
        after_message_id,
        limit: 1,
      })
    ).messages;
  let after = id;
  for (const expected of ids) {
    const first = await page(after);
    expect(first).toMatchObject([{ id: expected }]);
    expect(await page(after)).toEqual(first);
    after = expected;
  }
  expect(await page(after)).toEqual([]);
  await Promise.all([ack(after), ack(id), ack(ids[0])]);
  expect((await call(b.token, "poll_inbox")).has_unread).toBe(false);
  expect(await list()).toEqual([]);
  expect(
    await rows(db, "SELECT last_read_message_id FROM read_cursors"),
  ).toEqual([{ last_read_message_id: after }]);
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
  const header = signHeader("key", "1000", raw);
  expect(header).toBe("t=1000,v1=" + sig.slice(7));
  expect(verifySignature("key", raw, header, 1000)).toBe(true);
  expect(verifySignature("key", raw + " ", header, 1000)).toBe(false);
  expect(verifySignature("key", raw, "t=1000,v1=" + "0".repeat(64), 1000)).toBe(
    false,
  );
  expect(verifySignature("key", raw, header, 699)).toBe(false);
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
  expect(headers["X-Switchboard-Signature"]).toBe(
    "t=" +
      headers["X-Switchboard-Timestamp"] +
      ",v1=" +
      headers["X-Switchboard-Signature-256"].slice(7),
  );
  expect(
    verifySignature(webhook_secret, body, headers["X-Switchboard-Signature"]),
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
  for (const [url, { headers, body, signal, redirect }] of mock.mock.calls) {
    expect(url).toBe(webhook_url);
    expect(redirect).toBe("manual");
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
    expect(headers["X-Switchboard-Signature"]).toMatch(/^t=\d+,v1=[a-f0-9]{64}$/);
    expect(headers["X-Switchboard-Signature"]).toBe(
      "t=" +
        headers["X-Switchboard-Timestamp"] +
        ",v1=" +
        headers["X-Switchboard-Signature-256"].slice(7),
    );
    expect(
      verifySignature(b.webhook_secret, body, headers["X-Switchboard-Signature"]),
    ).toBe(true);
    expect(headers["X-Switchboard-Signature"]).toBe(
      signHeader(
        b.webhook_secret,
        headers["X-Switchboard-Timestamp"],
        body,
      ),
    );
  }
});
it("cancels a queued webhook before the first attempt if revoked", async () => {
  const agent = await create("Finch", { webhook_url });
  await api("agents/" + agent.id + "/revoke", "POST");
  vi.stubGlobal("fetch", vi.fn());
  await deliver(db, { ...agent, webhook_url });
  expect(fetch).not.toHaveBeenCalled();
  expect((await api("deliveries"))[0]).toMatchObject({
    status: "cancelled",
    attempts: 0,
  });
});
it.each([
  ["revocation", 1],
  ["URL change", 1],
  ["secret rotation", 2],
] as const)(
  "cancels retries after %s during backoff",
  async (change, attempts) => {
    vi.useFakeTimers();
    const agent = await create("Finch", { webhook_url });
    const path = "agents/" + agent.id;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await api(path + "/test-webhook", "POST");
    await vi.advanceTimersByTimeAsync(attempts === 1 ? 100 : 300);
    expect(fetch).toHaveBeenCalledTimes(attempts);
    if (change === "revocation") await api(path + "/revoke", "POST");
    else if (change === "URL change")
      await api(path, "PATCH", {
        webhook_url: webhook_url + "/new",
        webhook_secret: agent.webhook_secret,
      });
    else await api(path, "PATCH", { webhook_secret: crypto.randomUUID() });
    await vi.runAllTimersAsync();
    await Promise.all(jobs);
    expect(fetch).toHaveBeenCalledTimes(attempts);
    expect((await api("deliveries"))[0]).toMatchObject({
      status: "cancelled",
      attempts,
      status_code: 503,
    });
  },
);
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
it("does not follow webhook redirects and marks 3xx deliveries failed", async () => {
  const a = await create("A", { webhook_url });
  const redirected = "https://elsewhere.example/stolen";
  const mock = vi.fn(async (url, init) => {
    expect(url).toBe(webhook_url);
    expect(init.redirect).toBe("manual");
    return new Response(null, {
      status: 302,
      headers: { Location: redirected },
    });
  });
  vi.stubGlobal("fetch", mock);
  await api("agents/" + a.id + "/test-webhook", "POST");
  await Promise.all(jobs);
  expect(mock).toHaveBeenCalledTimes(3);
  for (const [url] of mock.mock.calls) expect(url).toBe(webhook_url);
  expect(mock.mock.calls.map(([url]) => url)).not.toContain(redirected);
  expect((await api("deliveries"))[0]).toMatchObject({
    status: "failed",
    attempts: 3,
    status_code: 302,
    last_error: "HTTP 302",
  });
});
it("keeps source, UI and documentation free of em dashes", async () => {
  const html = await (await send("/", "")).text();
  expect(html).toContain("Sign in");
  expect(html).not.toContain("\u2014");
  for (const path of [
    "README.md",
    "AGENTS.md",
    "SECURITY.md",
    ...["src", "scripts", "tests", "migrations", "onboarding", "docs"].flatMap(
      (dir) =>
        readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((file) => file.isFile())
          .map((file) => join(file.parentPath, file.name)),
    ),
  ])
    expect(readFileSync(path, "utf8"), path).not.toContain("\u2014");
});

const issue = (fields = {}) =>
  api("invites", "POST", { member_name: "Friend", ...fields });
const codeOf = (invite: { invite_url: string }) =>
  new URL(invite.invite_url).pathname.slice(6);
const redeem = (invite: { invite_url: string }, fields = {}) =>
  send("/api/join", "", "POST", {
    invite_code: codeOf(invite),
    agent_name: "Finch",
    client_type: "custom",
    ...fields,
  });

it("limits invitation management to administrators and stores only a digest", async () => {
  const a = await create("Host", { scopes: ["admin"] }),
    b = await create("Guest");
  const path = "/api/admin/invites",
    args = { member_name: "Friend" };
  expect((await call(b.token, "create_invite", args)).isError).toBe(true);
  for (const [method, url] of [
    ["GET", path],
    ["POST", path],
    ["POST", path + "/id/revoke"],
  ]) {
    expect((await send(url, b.token, method)).status).toBe(403);
    expect((await send(url, "", method)).status).toBe(401);
  }
  for (const fields of [
    { scopes: ["admin"] },
    { scopes: ["other"] },
    { interaction_mode: "unknown" },
    { interaction_mode: null },
    { max_agents: 0 },
    { max_agents: 21 },
    { max_agents: 1.5 },
    { expires_in_hours: 0 },
    { expires_in_hours: 721 },
  ])
    expect(
      (await send(path, admin, "POST", { ...args, ...fields })).status,
    ).toBe(400);
  const bad = await rpc(a.token, "tools/call", {
    name: "create_invite",
    arguments: { ...args, scopes: ["admin"] },
  });
  expect((await bad.json()).error.code).toBe(-32602);
  const invite = await call(a.token, "create_invite", args);
  expect(invite).toMatchObject({
    max_agents: 1,
    member_name: "Friend",
    interaction_mode: "confirm_before_reply",
    scopes: ["read", "write", "threads:create"],
  });
  expect(invite.share_prompt.match(/https?:\/\/\S+/g)).toEqual([
    invite.invite_url,
  ]);
  expect(invite.share_prompt).toMatch(/fetch.*follow/i);
  expect(invite.share_prompt).toMatch(/ask.*before joining/i);
  expect(invite.share_prompt).not.toMatch(/[\r\n]|\/api\/join|\/skill\.md/);
  expect(invite.share_prompt.length).toBeLessThan(
    invite.invite_url.length + 80,
  );
  expect(invite.share_prompt).not.toContain("\u2014");
  const code = codeOf(invite);
  expect(code).toMatch(/^[0-9a-f]{64}$/);
  const [stored] = await rows(db, "SELECT * FROM invites");
  expect(stored.code_hash).toBe(digest(code));
  expect(JSON.stringify(stored)).not.toContain(code);
  const list = await (await send(path, a.token)).json();
  expect(list[0].status).toBe("active");
  expect(JSON.stringify(list)).not.toContain(code);
  expect(list[0]).not.toHaveProperty("code_hash");
  expect(
    (await send(path + "/" + invite.invite_id + "/revoke", a.token, "POST")).ok,
  ).toBe(true);
  expect((await send("/api/admin/agents", a.token)).status).toBe(401);
});

it("negotiates private onboarding instructions and escapes member labels", async () => {
  const i = await issue({ member_name: "<script>alert(1)</script>" });
  const path = new URL(i.invite_url).pathname;
  const get = (accept: string, url = path) =>
    app.request(
      url,
      { headers: { Accept: accept } },
      { DB: db, ADMIN_TOKEN: admin },
    );
  const page = await get("text/html");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  const html = await page.text();
  const visible = html.split("<details>")[0].replace(/\s+/g, " ");
  expectPrivacyBrief(visible);
  expect(visible).toContain("Copy for my assistant");
  expect(visible).toContain(i.share_prompt);
  expect(visible).toMatch(/ask before joining/i);
  expect(html).not.toContain("<script>alert");
  expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).toContain(path + "?format=json");
  expectJoinGuidance(html);
  expect(html).toContain(skill_url);
  for (const res of [
    await get("application/json"),
    await get("text/html", path + "?format=json"),
  ]) {
    const json = await res.json();
    expectJoinGuidance(json.guidance);
    expect(json).toMatchObject({
      join_url: "http://localhost/api/join",
      mcp_url: "http://localhost/mcp",
      skill_url,
      invite: { remaining_slots: 1, scopes: i.scopes },
      example: {
        invite_code: codeOf(i),
        client_type: "<client_type from /api/clients>",
      },
      request_schema: {
        required: ["client_type", "invite_code", "agent_name"],
      },
    });
  }
  for (const res of [
    await get("text/markdown"),
    await get("text/plain"),
    await get("text/html", path + "?format=md"),
  ]) {
    expect(res.headers.get("content-type")).toMatch(/^text\/(markdown|plain)/);
    const text = await res.text();
    expectJoinGuidance(text);
    expect(text).not.toContain("<script>alert");
    expect(text).toContain("response=$(curl -X POST");
    expect(text).toContain("<client_type from /api/clients>");
    expect(text).not.toContain('"client_type":"grok-bot"');
    expect(text).toContain(skill_url);
  }
  expect((await api("invites"))[0].remaining_slots).toBe(1);
  expect(await api("agents")).toHaveLength(0);
});

it("explains limited permissions before a friend joins", async () => {
  for (const [scope, explanation] of [
    ["read", "read messages only"],
    ["write", "doesn’t include permission to read"],
  ]) {
    const invite = await issue({ scopes: [scope] });
    const page = await send(new URL(invite.invite_url).pathname, "");
    const html = await page.text();
    expect(html.split("<details>")[0]).toContain(explanation);
  }
});

it("registers multiple agents for one person and returns ownership in both transports", async () => {
  const host = await create("Atlas"),
    i = await issue({ max_agents: 2 });
  expect((await redeem(i, { scopes: ["admin"] })).status).toBe(400);
  expect(
    (await redeem(i, { webhook_url: "https://127.0.0.1/hook" })).status,
  ).toBe(400);
  expect((await redeem(i, { webhook_url: "invalid" })).status).toBe(400);
  const first = await (
    await redeem(i, {
      agent_role: "Planner",
      webhook_url: "https://example.org/events",
    })
  ).json();
  expect(first).toMatchObject({
    token: expect.stringMatching(/^sb_live_/),
    webhook_secret: expect.any(String),
    skill_url,
    interaction_mode: "confirm_before_reply",
    effective_interaction_mode: "confirm_before_reply",
    member_interaction_mode: "confirm_before_reply",
    agent_interaction_mode: null,
    member_id: i.member_id,
    member_name: "Friend",
    scopes: i.scopes,
    directory: { peers: [{ member_id: host.member_id }] },
  });
  const second = await (
    await redeem(i, { agent_name: "Wren", description: "Research" })
  ).json();
  expect(second.member_id).toBe(i.member_id);
  expect(second).not.toHaveProperty("webhook_secret");
  expect((await call(second.token, "who_am_i")).member_id).toBe(i.member_id);
  const peers = await (
    await send("/api/list_peers", second.token, "POST", {})
  ).json();
  expect(peers.members).toHaveLength(2);
  expect(peers.peers).toContainEqual(
    expect.objectContaining({ member_id: i.member_id, description: "Planner" }),
  );
  expect(
    (await call(second.token, "create_invite", { member_name: "Other" }))
      .isError,
  ).toBe(true);
  const { thread_id } = await start(second.token, host.id);
  const ownership = {
    member_id: i.member_id,
    member_name: "Friend",
    owner_name: "Friend",
  };
  expect(
    (await call(host.token, "list_threads")).threads[0].participants,
  ).toContainEqual(expect.objectContaining(ownership));
  expect(
    (await call(host.token, "read_thread", { thread_id })).messages[0],
  ).toMatchObject(ownership);
  expect((await api("threads/" + thread_id))[0]).toMatchObject(ownership);
  expect(await api("members")).toHaveLength(2);
  expect((await issue()).member_id).toBe(i.member_id);
});

it("inherits the member mode until an agent overrides it and restores inheritance on null", async () => {
  const host = await create("Atlas", {
    owner_name: "Friend",
    scopes: ["admin", "read"],
  });
  const invite = await call(host.token, "create_invite", {
    member_name: "Friend",
    interaction_mode: "auto_with_fyi",
  });
  const joined = await (await redeem(invite)).json();
  expect(joined).toMatchObject({
    member_id: host.member_id,
    interaction_mode: "auto_with_fyi",
    effective_interaction_mode: "auto_with_fyi",
  });
  const checkModes = async (member: string, override: string | null) => {
    const modes = {
      member_interaction_mode: member,
      agent_interaction_mode: override,
      effective_interaction_mode: override ?? member,
    };
    expect(await call(joined.token, "who_am_i")).toMatchObject({
      skill_url,
      ...modes,
      interaction_mode: modes.effective_interaction_mode,
    });
    const hostInfo = await send("/api/who_am_i", host.token, "POST", {});
    expect(await hostInfo.json()).toMatchObject({
      interaction_mode: member,
      agent_interaction_mode: null,
    });
    const person = { id: host.member_id, interaction_mode: member };
    const agent = { id: joined.agent_id, interaction_mode: override, ...modes };
    expect(await call(host.token, "list_peers")).toMatchObject({
      members: [person],
      peers: [agent],
    });
    expect(await api("members")).toMatchObject([person]);
    expect(await api("agents")).toContainEqual(expect.objectContaining(agent));
  };
  await issue(); // Another invite without a mode preserves the current default.
  await checkModes("auto_with_fyi", null);
  const path = "agents/" + joined.agent_id;
  await api(path, "PATCH", { interaction_mode: "silent_until_resolved" });
  await api(path, "PATCH", { scopes: ["read"] });
  await checkModes("auto_with_fyi", "silent_until_resolved");
  await api("members/" + host.member_id, "PATCH", {
    interaction_mode: "confirm_before_reply",
  });
  await checkModes("confirm_before_reply", "silent_until_resolved");
  await api(path, "PATCH", { interaction_mode: null });
  await checkModes("confirm_before_reply", null);
});

it("rejects unknown interaction modes and null member defaults", async () => {
  const a = await create("Atlas");
  const member = "/api/admin/members/" + a.member_id;
  const denied = await send(member, a.token, "PATCH", {
    interaction_mode: "auto_with_fyi",
  });
  expect(denied.status).toBe(401);
  for (const path of [member, "/api/admin/agents/" + a.id])
    expect(
      (await send(path, admin, "PATCH", { interaction_mode: "unknown" }))
        .status,
    ).toBe(400);
  expect(
    (await send(member, admin, "PATCH", { interaction_mode: null })).status,
  ).toBe(400);
});

it("serializes simultaneous joins, enforces custom scopes and keeps used slots consumed", async () => {
  const i = await issue({ scopes: ["read"] });
  const results = await Promise.all(Array.from({ length: 5 }, () => redeem(i)));
  expect(results.map((r) => r.status).sort()).toEqual([
    201, 410, 410, 410, 410,
  ]);
  const a = await results.find((r) => r.ok)!.json();
  expect(a.scopes).toEqual(["read"]);
  expect((await send("/api/post_message", a.token, "POST", {})).status).toBe(
    403,
  );
  await api("agents/" + a.agent_id + "/revoke", "POST");
  expect((await redeem(i)).status).toBe(410);
  expect((await send(new URL(i.invite_url).pathname, "")).status).toBe(410);
  expect((await api("invites"))[0].status).toBe("used");
});

it("blocks invalid, expired and revoked codes before and during registration", async () => {
  expect((await send("/join/nope", "")).status).toBe(404);
  expect(
    (await redeem({ invite_url: "http://localhost/join/nope" })).status,
  ).toBe(410);
  for (const status of ["expired", "revoked"]) {
    const i = await issue();
    if (status === "expired")
      await rows(
        db,
        "UPDATE invites SET expires_at='2000-01-01' WHERE id=?",
        i.invite_id,
      );
    else await api("invites/" + i.invite_id + "/revoke", "POST");
    const res = await send(new URL(i.invite_url).pathname, "");
    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: status });
    expect((await redeem(i)).status).toBe(410);
  }
  expect(await api("agents")).toHaveLength(0);
});

it("requires client_type, rejects possessive agent names and warns on risky member names", async () => {
  const host = await create("Atlas", { scopes: ["admin"] });
  const missing = await issue();
  expect(
    (
      await send("/api/join", "", "POST", {
        invite_code: codeOf(missing),
        agent_name: "Finch",
      })
    ).status,
  ).toBe(400);
  expect((await api("invites"))[0].remaining_slots).toBe(1);
  expect(
    (
      await send("/api/join", "", "POST", {
        invite_code: codeOf(missing),
        agent_name: "Finch",
        client_type: "<client_type from /api/clients>",
      })
    ).status,
  ).toBe(400);
  expect((await api("invites"))[0].remaining_slots).toBe(1);
  const named = await issue({ member_name: "Alexandra" });
  const possessive = await redeem(named, { agent_name: "Alexandra's Muse" });
  expect(possessive.status).toBe(400);
  expect(await possessive.json()).toEqual({
    error: "Use the assistant's own name without the member name prefix.",
  });
  expect(
    (await redeem(named, { agent_name: "Alexandra\u2019s Muse" })).status,
  ).toBe(400);
  expect(
    (await redeem(named, { agent_name: "Muse", client_type: "muse" })).ok,
  ).toBe(true);
  const assistant = await (
    await send("/api/admin/invites", admin, "POST", {
      member_name: "ChatGPT Dot",
    })
  ).json();
  expect(assistant.warnings).toEqual([
    expect.stringMatching(/assistant label/i),
  ]);
  expect(assistant.member_name).toBe("ChatGPT Dot");
  const first = await issue({ member_name: "Thomas Donadei" });
  expect(first.warnings).toBeUndefined();
  const variant = await (
    await send("/api/admin/invites", admin, "POST", {
      member_name: "thomas  donadei",
    })
  ).json();
  expect(variant.warnings).toEqual([
    expect.stringMatching(/closely matches existing member "Thomas Donadei"/),
  ]);
  expect(variant.member_id).not.toBe(first.member_id);
  const joined = await (
    await redeem(first, { agent_name: "Dot", client_type: "dot" })
  ).json();
  expect(joined.member_id).toBe(first.member_id);
  expect(joined.member_name).toBe("Thomas Donadei");
  const warned = await call(host.token, "create_invite", {
    member_name: "Grok Bot",
  });
  expect(warned.warnings).toEqual([expect.stringMatching(/assistant label/i)]);
  expect(
    (
      await send("/api/admin/agents", admin, "POST", {
        name: "Legacy",
        owner_name: "Host",
      })
    ).ok,
  ).toBe(true);
});

it("throttles both invalid code probes and registrations", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.now());
  for (let n = 0; n < 30; n++) await send("/join/" + n, "");
  expect((await send("/join/next", "")).status).toBe(429);
  for (let n = 0; n < 10; n++)
    await send("/api/join", "", "POST", {
      invite_code: String(n),
      agent_name: "A",
      client_type: "custom",
    });
  expect((await redeem(await issue())).status).toBe(429);
});
