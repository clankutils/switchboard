import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { Env } from "./app";
import type { DB, Result, Statement } from "./db";

export type Usage = {
  event: "switchboard_usage";
  day: string;
  endpoint: string;
  status: number;
  requests: number;
  statements: number;
  unmetered: number;
  rows_read: number;
  rows_written: number;
};

// Keep native statements intact for D1.batch and SQLite's transaction adapter.
function measured(
  db: DB,
  record: (results: Result[], count: number) => void,
): DB {
  const originals = new WeakMap<Statement, Statement>();
  async function track<T extends Result | Result[]>(
    work: Promise<T>,
    count: number,
  ) {
    let results: Result[] = [];
    try {
      const result = await work;
      results = Array.isArray(result) ? result : [result];
      return result;
    } finally {
      record(results, count);
    }
  }
  function wrap(stmt: Statement): Statement {
    const wrapped: Statement = {
      bind: (...args) => wrap(stmt.bind(...args)),
      all: () => track(stmt.all(), 1),
    };
    originals.set(wrapped, stmt);
    return wrapped;
  }
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: (stmts) =>
      track(db.batch(stmts.map((s) => originals.get(s) ?? s)), stmts.length),
  };
}

export const measureUsage: MiddlewareHandler<Env> = async (c, next) => {
  const sink = c.env?.USAGE_METRICS;
  if (sink !== "1" && typeof sink !== "function") return next();

  // Only registered route templates. Never log paths, parameters, SQL or headers.
  const route = matchedRoutes(c).at(-1);
  const endpoint =
    route && route.method !== "ALL" ? route.method + " " + route.path : "other";
  const empty = () => ({
    statements: 0,
    unmetered: 0,
    rows_read: 0,
    rows_written: 0,
  });
  let usage = empty();
  let finished = false;
  function emit(requests: number) {
    const event: Usage = {
      event: "switchboard_usage",
      day: new Date().toISOString().slice(0, 10),
      endpoint,
      status: c.res.status,
      requests,
      ...usage,
    };
    try {
      if (typeof sink === "function") sink(event);
      else console.info(JSON.stringify(event));
    } catch {
      // A broken logger must never fail a request or a delivery.
    }
    usage = empty();
  }
  const DB = measured(c.env.DB, (results, count) => {
    usage.statements += count;
    usage.unmetered += count;
    for (const { meta } of results) {
      if (meta?.rows_read === undefined || meta.rows_written === undefined)
        continue;
      usage.unmetered--;
      usage.rows_read += meta.rows_read;
      usage.rows_written += meta.rows_written;
    }
    // Webhook work can finish after the response. Count its DB usage only.
    if (finished) emit(0);
  });
  c.env = { ...c.env, DB };
  await next();
  finished = true;
  emit(1);
};
