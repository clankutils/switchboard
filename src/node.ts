import { serve } from "@hono/node-server";
import app from "./app";
import { sqlite } from "./sqlite";
const {
  ADMIN_TOKEN,
  DB_PATH = "switchboard.sqlite",
  PORT = "8787",
} = process.env;
if (!ADMIN_TOKEN) throw Error("Set ADMIN_TOKEN");
const env = {
  ADMIN_TOKEN,
  PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN,
  DB: sqlite(DB_PATH),
};
serve({
  port: Number(PORT),
  fetch: (req) =>
    app.fetch(req, env, {
      waitUntil(p) {
        p.catch(console.error);
      },
      passThroughOnException() {},
      props: {},
    }),
});
