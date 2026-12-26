import { serve } from "@hono/node-server";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createApp } from "./app";
import { applyMigrations } from "./migrate";
import { createNodeDatabase } from "./sqlite-node";

const port = Number(process.env.PORT || 8787);
const databasePath = process.env.DATABASE_PATH || "./data/switchboard.sqlite";
const adminToken = process.env.ADMIN_TOKEN;

if (!adminToken) {
  console.error("ADMIN_TOKEN is required");
  process.exit(1);
}

if (databasePath !== ":memory:") {
  mkdirSync(dirname(databasePath), { recursive: true });
}

const db = createNodeDatabase(databasePath);
await applyMigrations(db);

const pending = new Set<Promise<unknown>>();
const app = createApp({
  db,
  adminToken,
  publicUrl: process.env.SWITCHBOARD_PUBLIC_URL,
  waitUntil: (promise) => {
    pending.add(promise);
    void promise.finally(() => pending.delete(promise));
  },
});

serve({
  fetch: app.fetch,
  port,
  hostname: "0.0.0.0",
});

console.log(`Switchboard listening on http://127.0.0.1:${port}`);
