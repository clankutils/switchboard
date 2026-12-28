import { expect, it, vi } from "vitest";
import app from "../src/app";
import { sqlite } from "../src/sqlite";
import type { Usage } from "../src/usage";

const ADMIN_TOKEN = crypto.randomUUID();
const headers = { Authorization: "Bearer " + ADMIN_TOKEN };
const path = "/api/admin/threads/private-thread?query=private-query";

it("opts in explicitly and reports only registered templates, even on failures", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const env = { DB: sqlite(), ADMIN_TOKEN };
    await app.request(path, { headers }, env);
    expect(log).not.toHaveBeenCalled();
    const enabled = { ...env, USAGE_METRICS: "1" };
    await app.request(path, { headers }, enabled);
    await app.request("/join/private-code", {}, enabled);
    await app.request("/unknown/private", {}, enabled);
    await app.request(path, {}, enabled);
    const events = log.mock.calls.map(([line]) => JSON.parse(line));
    expect(events.map((e) => e.endpoint)).toEqual([
      "GET /api/admin/threads/:id",
      "GET /join/:code",
      "other",
      "GET /api/admin/threads/:id",
    ]);
    expect(events[0]).toMatchObject({
      requests: 1,
      statements: 1,
      unmetered: 1,
      status: 200,
    });
    expect(events[3]).toMatchObject({
      requests: 1,
      statements: 0,
      status: 401,
    });
    for (const value of ["private", ADMIN_TOKEN, "SELECT", "Bearer"]) {
      expect(JSON.stringify(events)).not.toContain(value);
    }
    expect(enabled.DB).toBe(env.DB);
  } finally {
    log.mockRestore();
  }
});

it("counts D1 metadata once across native batches and does not write for metrics", async () => {
  const DB = sqlite();
  const events: Usage[] = [];
  const env = { DB, ADMIN_TOKEN, USAGE_METRICS: (e: Usage) => events.push(e) };
  const create = async (name: string) =>
    (
      await app.request(
        "/api/admin/agents",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ name, owner_name: name }),
        },
        env,
      )
    ).json();
  const a = await create("A"),
    b = await create("B");
  await app.request("/api/admin/settings", { headers }, env);
  events.length = 0;
  const prepare = DB.prepare;
  const batch = DB.batch;
  DB.batch = async (statements) =>
    (await batch(statements)).map((r) => ({
      ...r,
      meta: { rows_read: 5, rows_written: 3 },
    }));
  const queries: string[] = [];
  DB.prepare = (sql) => {
    queries.push(sql);
    return prepare(sql);
  };
  const post = await app.request(
    "/api/post_message",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + a.token },
      body: JSON.stringify({
        to_agent_ids: [b.id],
        topic: "private",
        body: "private",
      }),
    },
    env,
  );
  expect(post.ok).toBe(true);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    endpoint: "POST /api/post_message",
    requests: 1,
    rows_read: 10,
    rows_written: 6,
    statements: queries.length,
    unmetered: queries.length - 2,
  });
  expect(JSON.stringify(events)).not.toContain("private");
  const measured = queries.splice(0);
  const next = await app.request(
    "/api/post_message",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + a.token },
      body: JSON.stringify({
        to_agent_ids: [b.id],
        topic: "private",
        body: "private",
      }),
    },
    { DB, ADMIN_TOKEN },
  );
  expect(next.ok).toBe(true);
  expect(queries).toEqual(measured);
});

it("isolates simultaneous requests and tolerates a failing metrics sink", async () => {
  const env = { DB: sqlite(), ADMIN_TOKEN };
  const events: Usage[] = [];
  const responses = await Promise.all([
    app.request(
      path,
      { headers },
      { ...env, USAGE_METRICS: (e: Usage) => events.push(e) },
    ),
    app.request(
      "/api/admin/members",
      { headers },
      {
        ...env,
        USAGE_METRICS: () => {
          throw Error("unavailable");
        },
      },
    ),
  ]);
  expect(responses.map((r) => r.status)).toEqual([200, 200]);
  expect(events).toHaveLength(1);
  expect(events[0].endpoint).toBe("GET /api/admin/threads/:id");
});

it("attributes background delivery statements without counting a second request", async () => {
  const DB = sqlite(),
    events: Usage[] = [],
    pending: Promise<unknown>[] = [];
  const env = { DB, ADMIN_TOKEN };
  const create = await app.request(
    "/api/admin/agents",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "A",
        owner_name: "A",
        webhook_url: "https://example.test/private",
      }),
    },
    env,
  );
  const { id } = await create.json();
  let complete!: (response: Response) => void;
  const result = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  vi.stubGlobal("fetch", () => result);
  try {
    const response = await app.request(
      "/api/admin/agents/" + id + "/test-webhook",
      {
        method: "POST",
        headers,
      },
      { ...env, USAGE_METRICS: (e: Usage) => events.push(e) },
      {
        waitUntil: (p: Promise<unknown>) => pending.push(p),
        passThroughOnException() {},
        props: {},
      },
    );
    expect(response.status).toBe(202);
    complete(new Response());
    await Promise.all(pending);
    expect(events[0].requests).toBe(1);
    expect(events.at(-1)?.requests).toBe(0);
    expect(events.reduce((total, e) => total + e.statements, 0)).toBe(4);
    expect(JSON.stringify(events)).not.toContain(id);
  } finally {
    vi.unstubAllGlobals();
  }
});
