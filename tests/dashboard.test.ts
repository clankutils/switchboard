import { expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import app from "../src/app";
import { rows, type DB } from "../src/db";
import { sqlite } from "../src/sqlite";

const path = "/api/admin/threads/refresh";
const admin = crypto.randomUUID();
function client(DB: DB) {
  const request = (url: string, token: string, input?: unknown) =>
    app.request(
      url,
      {
        method: input ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      },
      { DB, ADMIN_TOKEN: admin },
    );
  async function api(url: string, token: string, input?: unknown) {
    const response = await request(url, token, input);
    expect(response.status).toBeLessThan(300);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    return response.json();
  }
  const agent = (name: string, extra = {}) =>
    api("/api/admin/agents", admin, { name, owner_name: name, ...extra });
  const poll = (input = {}) => api(path, admin, input);
  return { api, request, agent, poll };
}
const next = ({
  thread_id,
  cursor,
}: {
  thread_id: string | null;
  cursor: unknown;
}) => ({ thread_id, cursor });
const empty = { threads: [], messages: [], deliveries: [] };

it("requires the host token and bounds client cursors", async () => {
  const { request, agent } = client(sqlite());
  const a = await agent("A", { scopes: ["admin"] });
  for (const token of ["", "wrong", a.token])
    expect((await request(path, token, {})).status).toBe(401);
  for (const input of [
    { cursor: { message: -1 } },
    {
      cursor: {
        thread_id: null,
        delivery: null,
        message: 0,
        pending: Array(4097).fill(1),
      },
    },
    { thread_id: true },
    { extra: true },
  ])
    expect((await request(path, admin, input)).status).toBe(400);
});

async function exercise(db: DB) {
  const { api, agent, poll } = client(db);
  const start = await poll();
  expect(start).toMatchObject({ ...empty, reset: true, thread_id: null });
  const a = await agent("A"),
    b = await agent("B");
  const create = (topic: string) =>
    api("/api/messages", a.token, { topic, body: topic, to_agent_ids: [b.id] });
  const { thread_id, id } = await create("First");
  const first = await poll(next(start));
  expect(first).toMatchObject({
    reset: false,
    thread_id,
    messages: [{ id }],
    threads: [{ id: thread_id }],
  });
  const snapshot = await poll();
  expect(snapshot.messages).toEqual(first.messages);
  expect(await poll(next(snapshot))).toMatchObject({ ...empty, reset: false });
  expect(
    await poll({ thread_id, cursor: { ...snapshot.cursor, message: id + 1 } }),
  ).toMatchObject({ reset: true, messages: [{ id }] });
  const other = await create("Second");
  const changed = await poll(next(first));
  expect(changed).toMatchObject({
    thread_id,
    threads: [{ id: other.thread_id }],
    messages: [],
  });
  const switchThread = await poll({
    ...next(changed),
    thread_id: other.thread_id,
  });
  expect(switchThread).toMatchObject({
    reset: true,
    messages: [{ id: other.id }],
  });
  const file = await api("/api/attachments", b.token, {
    filename: "example.txt",
    content_type: "text/plain",
    data_base64: btoa("Example"),
  });
  const send = (attachment_ids: string[] = []) =>
    api("/api/messages", b.token, {
      thread_id,
      body: "Follow-up",
      attachment_ids,
    });
  const [one, two] = await Promise.all([send(), send([file.id])]);
  await rows(
    db,
    "UPDATE messages SET created_at='2000' WHERE id IN (?,?)",
    one.id,
    two.id,
  );
  await rows(db, "UPDATE messages SET encrypted=1 WHERE id=?", one.id);
  const delta = await poll(next(changed));
  expect(delta.threads).toHaveLength(1);
  expect(delta.messages.map((m: { id: number }) => m.id)).toEqual(
    [one.id, two.id].sort((a, b) => a - b),
  );
  expect(delta.messages.find((m: { id: number }) => m.id === one.id).body).toBe(
    "[Encrypted message]",
  );
  expect(
    delta.messages.find((m: { id: number }) => m.id === two.id).attachments,
  ).toMatchObject([{ id: file.id, filename: "example.txt" }]);
  expect(await poll(next(changed))).toEqual(delta);
  expect(await poll(next(delta))).toMatchObject(empty);
  const log = await api("/api/admin/threads/" + thread_id, admin);
  expect(log).toHaveLength(3);
  expect(log.at(-1).id).toBe(id);
  expect(log[0]).not.toHaveProperty("pending");

  // Webhook records can appear after the message and finish without another post.
  await rows(
    db,
    `INSERT INTO deliveries(id,message_id,target_agent_id,status,created_at,updated_at)
    VALUES('d',?,?,'pending','2000','2000'),('e',?,?,'delivered','2000','2000')`,
    id,
    b.id,
    other.id,
    b.id,
  );
  let current = delta;
  for (const status of ["pending", "retrying", "cancelled"]) {
    await rows(db, "UPDATE deliveries SET status=? WHERE id='d'", status);
    current = await poll(next(current));
    expect(current).toMatchObject({
      threads: [],
      messages: [],
      deliveries: [{ id, delivery: "B (B): " + status }],
    });
  }
  const settled = await poll(next(current));
  expect(settled).toMatchObject(empty);
}

it("refreshes changed threads, messages and late deliveries on SQLite", async () => {
  const db = sqlite();
  await exercise(db);
  const { poll } = client(db);
  const snapshot = await poll();
  const statements = vi.spyOn(db, "prepare");
  expect(await poll(next(snapshot))).toMatchObject(empty);
  expect(statements).toHaveBeenCalledTimes(1);
  expect(statements.mock.calls[0][0]).toMatch(/^SELECT /);
});

it("refreshes through the local D1 binding", async () => {
  const { getPlatformProxy, unstable_splitSqlQuery } = await import("wrangler");
  const proxy = await getPlatformProxy<{ DB: DB }>({
    persist: false,
    configPath: "wrangler.json",
  });
  try {
    const db = proxy.env.DB;
    for (const file of readdirSync("migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await db.batch(
        unstable_splitSqlQuery(readFileSync("migrations/" + file, "utf8")).map(
          (sql) => db.prepare(sql),
        ),
      );
    await exercise(db);
  } finally {
    await proxy.dispose();
  }
}, 30000);
