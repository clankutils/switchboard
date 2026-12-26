import { Hono } from "hono";
import { handleAdmin } from "./admin";
import { discoveryDocument } from "./discovery";
import { handleMcp } from "./mcp";
import { renderUi } from "./ui";
import type { AppBindings } from "./types";

export function createApp(bindings: AppBindings) {
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true, name: "switchboard" }));

  app.get("/favicon.ico", (c) => c.body(null, 204));

  app.get("/.well-known/switchboard.json", (c) => {
    const origin = bindings.publicUrl || new URL(c.req.url).origin;
    return c.json(discoveryDocument(origin));
  });

  app.all("/mcp", (c) => handleMcp(bindings, c.req.raw));

  app.all("/api/admin/*", (c) => handleAdmin(bindings, c.req.raw, new URL(c.req.url).pathname));
  app.all("/api/admin", (c) => handleAdmin(bindings, c.req.raw, new URL(c.req.url).pathname));

  app.get("/", (c) => c.html(renderUi()));

  app.notFound((c) => c.json({ error: "Not found" }, 404));

  return app;
}
