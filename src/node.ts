import { getEncryptionMode } from "./settings";
import { serve } from "@hono/node-server";
import { diskBucket } from "./disk";
import app from "./app";
import { sqlite } from "./sqlite";
const {
  ADMIN_TOKEN,
  DB_PATH = "switchboard.sqlite",
  PORT = "8787",
} = process.env;
if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 32)
  throw Error("Set a strong ADMIN_TOKEN of at least 32 characters");
const env = {
  ADMIN_TOKEN,
  USAGE_METRICS: process.env.USAGE_METRICS,
  DEFAULT_ENCRYPTION_MODE: process.env.DEFAULT_ENCRYPTION_MODE,
  PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN,
  DB: sqlite(DB_PATH),
  disk: process.env.ATTACHMENTS_DIR
    ? diskBucket(process.env.ATTACHMENTS_DIR)
    : undefined,
  ATTACHMENT_MAX_BYTES: process.env.ATTACHMENT_MAX_BYTES,
  ATTACHMENT_QUOTA_BYTES: process.env.ATTACHMENT_QUOTA_BYTES,
  ATTACHMENT_MAX_PER_AGENT_BYTES: process.env.ATTACHMENT_MAX_PER_AGENT_BYTES,
};
await getEncryptionMode(env);
serve({
  port: Number(PORT),
  fetch: (req, { incoming }) =>
    app.fetch(
      req,
      { ...env, CLIENT_IP: incoming.socket.remoteAddress ?? "unknown" },
      {
        waitUntil(p) {
          p.catch(console.error);
        },
        passThroughOnException() {},
        props: {},
      },
    ),
});
