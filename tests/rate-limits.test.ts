import { afterEach, expect, it, vi } from "vitest";
import app from "../src/app";
import { rows } from "../src/db";
import { digest } from "../src/security";
import { sqlite } from "../src/sqlite";

function relay() {
  vi.spyOn(Date, "now").mockReturnValue(180000);
  const db = sqlite();
  const admin = "test-admin";
  function request(path: string, token = "", body?: unknown, client = "test") {
    return app.request(
      path,
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      { DB: db, ADMIN_TOKEN: admin, CLIENT_IP: client },
    );
  }
  async function agent() {
    const response = await request("/api/admin/agents", admin, {
      owner_name: "Owner",
      name: "Agent",
    });
    return (await response.json()).token as string;
  }
  return { db, request, agent };
}

afterEach(() => vi.restoreAllMocks());

it("admits the last request once across transports, skips exhausted updates and resets next minute", async () => {
  const { db, request, agent } = relay();
  const token = await agent();
  await rows(db, "UPDATE agents SET rate_window=3,rate_count=119");
  const responses = await Promise.all([
    request("/api/list_threads", token, {}),
    request("/mcp", token, { jsonrpc: "2.0", method: "ping", id: 1 }),
    request("/a2a", token, { jsonrpc: "2.0", method: "peers/list", id: 2 }),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 429, 429]);
  const prepare = vi.spyOn(db, "prepare");
  expect((await request("/api/list_threads", token, {})).status).toBe(429);
  expect(prepare).toHaveBeenCalledOnce();
  expect((await request("/api/list_threads", token + "x", {})).status).toBe(
    401,
  );
  expect(await rows(db, "SELECT rate_count FROM agents")).toEqual([
    { rate_count: 120 },
  ]);
  vi.mocked(Date.now).mockReturnValue(240000);
  expect((await request("/api/list_threads", token, {})).status).toBe(200);
  expect(await rows(db, "SELECT rate_window,rate_count FROM agents")).toEqual([
    { rate_window: 4, rate_count: 1 },
  ]);
  vi.mocked(Date.now).mockReturnValue(180000);
  expect((await request("/api/list_threads", token, {})).status).toBe(429);
  expect(await rows(db, "SELECT rate_window,rate_count FROM agents")).toEqual([
    { rate_window: 4, rate_count: 1 },
  ]);
});

it.each([
  ["status='revoked'", 401],
  ["token_hash='rotated'", 401],
  [`scopes='["write"]'`, 403],
])(
  "honors %s between token comparison and admission",
  async (assignment, status) => {
    const { db, request, agent } = relay();
    const token = await agent();
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation((sql) => {
      if (sql.includes("UPDATE agents SET rate_count")) {
        // Local SQLite executes the statement synchronously.
        void prepare("UPDATE agents SET " + assignment).all();
      }
      return prepare(sql);
    });
    expect((await request("/api/list_threads", token, {})).status).toBe(status);
    if (status === 401)
      expect(await rows(db, "SELECT rate_count FROM agents")).toEqual([
        { rate_count: 0 },
      ]);
  },
);

it("reuses an expired row without resetting current or legacy invite buckets", async () => {
  const { db, request } = relay();
  await rows(
    db,
    "INSERT INTO join_limits(rowid,bucket,minute,attempts) VALUES(41,'expired',1,30),(42,?,3,29)",
    digest("test:GET:3"),
  );
  const join = () =>
    request("/api/join", "", {
      invite_code: "invalid",
      agent_name: "A",
      client_type: "custom",
    });
  expect((await join()).status).toBe(410);
  expect(
    await rows(
      db,
      "SELECT rowid,minute,attempts FROM join_limits WHERE bucket=?",
      digest("test:POST:3"),
    ),
  ).toEqual([{ rowid: 41, minute: 3, attempts: 1 }]);
  expect((await request("/join/invalid")).status).toBe(404);
  const prepare = vi.spyOn(db, "prepare");
  expect((await request("/join/invalid")).status).toBe(429);
  expect(prepare).toHaveBeenCalledOnce();
  const statuses = await Promise.all(
    Array.from({ length: 12 }, async () => (await join()).status),
  );
  expect(statuses.filter((s) => s === 410)).toHaveLength(9);
  expect(statuses.filter((s) => s === 429)).toHaveLength(3);
  expect(
    (await request("/join/invalid", "", undefined, "another")).status,
  ).toBe(404);
  vi.mocked(Date.now).mockReturnValue(240000);
  expect((await request("/join/invalid")).status).toBe(404);
  expect((await join()).status).toBe(410);
  vi.mocked(Date.now).mockReturnValue(180000);
  expect((await request("/join/invalid")).status).toBe(429);
  expect((await join()).status).toBe(429);
  vi.mocked(Date.now).mockReturnValue(300000);
  expect((await request("/join/invalid")).status).toBe(404);
  expect(
    await rows(db, "SELECT minute FROM join_limits WHERE minute<4"),
  ).toEqual([]);
});
