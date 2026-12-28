// Run only the local bundle and Wrangler's ephemeral D1 binding.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { digest, mint, standard } from "../src/security";

import type { Usage } from "../src/usage";

// Only this in-memory test entry point returns metrics to the benchmark.
const harness = `
import app from "./worker.mjs";
export default {
  async fetch(request, env, ctx) {
    let usage;
    const response = await app.fetch(request, { ...env, USAGE_METRICS: e => usage = e }, ctx);
    response.headers.set("X-Usage", JSON.stringify(usage));
    return response;
  }
};`;
const optimized = process.argv.includes("--optimized");
const pollInbox = optimized || process.argv.includes("--poll");
const delta = optimized || process.argv.includes("--delta");
const dashboard = process.argv.includes("--dashboard");
const sizes = process.argv.includes("--smoke") ? [10] : [10, 100, 500];

async function run(n: number) {
  const admin = mint();
  const proxy = new Miniflare(
    convertV4MiniflareOptions({
      compatibilityDate: "2026-01-15",
      compatibilityFlags: ["nodejs_compat"],
      modules: [
        { type: "ESModule", path: "dist/harness.mjs", contents: harness },
        { type: "ESModule", path: "dist/worker.mjs" },
      ],
      d1Databases: ["DB"],
      bindings: { ADMIN_TOKEN: admin },
    }),
  );
  try {
    const DB = await proxy.getD1Database("DB");
    for (const file of readdirSync("migrations")
      .filter((s) => s.endsWith(".sql"))
      .sort()) {
      const sql = readFileSync("migrations/" + file, "utf8");
      await DB.batch(unstable_splitSqlQuery(sql).map((s) => DB.prepare(s)));
    }
    // A ring of private conversations. Each agent has two memberships and
    // one incoming message already acknowledged before measurements start.
    const agents = Array.from({ length: n }, () => ({
      id: crypto.randomUUID(),
      token: mint(),
      thread: crypto.randomUUID(),
    }));
    const peer = (i: number) => agents[(i + 1) % n];
    const seed = JSON.stringify(
      agents.map((a, i) => ({
        id: a.id,
        thread: a.thread,
        to: peer(i).id,
        hash: digest(a.token),
        prefix: a.token.slice(0, 16),
      })),
    );
    const insert = (sql: string) =>
      DB.prepare(sql + " FROM json_each(?)").bind(seed);
    await DB.batch([
      insert(`INSERT INTO members(id,name,created_at,updated_at)
        SELECT value->>'id','Owner '||key,'2020','2020'`),
      DB.prepare(
        `INSERT INTO agents(id,member_id,name,owner_name,description,token_hash,token_prefix,scopes,created_at,updated_at)
        SELECT value->>'id',value->>'id','Agent '||key,'Owner '||key,'',value->>'hash',value->>'prefix',?,'2020','2020'
        FROM json_each(?)`,
      ).bind(JSON.stringify(standard), seed),
      insert(`INSERT INTO threads(id,topic,participants,created_by_agent_id,created_at,updated_at)
        SELECT value->>'thread','test',json_array(value->>'id',value->>'to'),value->>'id','2020','2020'`),
      insert(`INSERT INTO messages(id,thread_id,sender_agent_id,sender_human_name,body,kind,created_at)
        SELECT key+1,value->>'thread',value->>'id','Owner','test','note','2020'`),
      insert(
        `INSERT INTO read_cursors SELECT value->>'to',value->>'thread',key+1,'2020'`,
      ),
    ]);
    const events: Usage[] = [];
    const times: number[] = [];
    async function api(
      token: string,
      path: string,
      args?: object,
      measure = true,
    ) {
      const start = performance.now();
      const response = await proxy.dispatchFetch(
        "http://localhost/api/" + path,
        {
          method: args ? "POST" : "GET",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(args),
        },
      );
      const data = JSON.parse(await response.text());
      if (measure) {
        events.push(JSON.parse(response.headers.get("X-Usage")!));
        times.push(performance.now() - start);
      }
      if (!response.ok) throw Error(path + " returned HTTP " + response.status);
      return data;
    }
    const ticks: number[] = [];
    function p95(samples: number[]) {
      samples.sort((a, b) => a - b);
      return Number(samples[Math.ceil(samples.length * 0.95) - 1]?.toFixed(2));
    }
    async function sample(scenario: string, work: () => Promise<void>) {
      events.length = times.length = ticks.length = 0;
      try {
        await work();
      } finally {
        const sum = (
          key: "requests" | "rows_read" | "rows_written" | "unmetered",
        ) => events.reduce((total, e) => total + e[key], 0);
        assert.equal(sum("requests"), times.length);
        assert.equal(sum("unmetered"), 0);
        console.log(
          JSON.stringify({
            agents: n,
            scenario,
            pollInbox,
            delta,
            requests: times.length,
            rows_read: sum("rows_read"),
            rows_written: sum("rows_written"),
            p95_ms: p95(times),
            tick_p95_ms: ticks.length ? p95(ticks) : undefined,
            errors: events.filter((e) => e.status >= 400).length,
          }),
        );
      }
    }
    await api(admin, "admin/settings"); // initialize policy outside measurements
    for (const active of dashboard ? [] : [false, true]) {
      await sample(active ? "active" : "idle", async () => {
        for (const [i, a] of agents.entries()) {
          const id = a.thread,
            to = peer(i).token;
          const sent =
            active &&
            (await api(a.token, "post_message", {
              thread_id: id,
              body: "test",
            }));
          if (pollInbox) {
            const poll = await api(to, "poll_inbox", {});
            assert.equal(poll.has_unread, active);
            if (!active) continue;
          } else {
            await api(to, "who_am_i", {});
          }
          const { threads } = await api(to, "list_threads", {
            unread_only: true,
          });
          assert.equal(threads.length, active ? 1 : 0);
          if (active) {
            assert.equal(threads[0].id, id);
            const { messages } = await api(to, "read_thread", {
              thread_id: id,
              after_message_id: i + 1,
            });
            assert.equal(messages.length, 1);
            assert.equal(messages[0].id, sent.message_id);
            await api(to, "ack_read", {
              thread_id: id,
              message_id: sent.message_id,
            });
          }
        }
      });
    }
    const id = agents[0].thread;
    const refresh = "admin/threads/refresh";
    let cursor = delta
      ? (await api(admin, refresh, { thread_id: id })).cursor
      : undefined;
    for (const busy of dashboard ? [false, true] : [false]) {
      await sample(busy ? "dashboard-busy" : "dashboard-idle", async () => {
        for (let i = 0; i < (dashboard ? 60 : 20); i++) {
          // Generate activity through the public API. Only time and count the
          // dashboard traffic. The active scenario measures agent costs.
          const posted =
            busy &&
            (await api(
              agents[0].token,
              "post_message",
              { thread_id: id, body: "test" },
              false,
            ));
          const start = performance.now();
          if (delta) {
            const change = await api(admin, refresh, { thread_id: id, cursor });
            assert.equal(change.threads.length, busy ? 1 : 0);
            assert.equal(change.messages.length, busy ? 1 : 0);
            if (busy) assert.equal(change.messages[0].id, posted.message_id);
            cursor = change.cursor;
          } else {
            await api(admin, "admin/threads");
            const messages = await api(admin, "admin/threads/" + id);
            if (busy) assert.equal(messages.at(-1).id, posted.message_id);
          }
          ticks.push(performance.now() - start);
        }
      });
    }
  } finally {
    await proxy.dispose();
  }
}

for (const size of sizes) await run(size);
