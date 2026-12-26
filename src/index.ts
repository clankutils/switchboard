import { createApp } from "./app";
import { wrapD1 } from "./db";
import type { AppBindings, SqlDatabase } from "./types";

export interface Env {
  DB: SqlDatabase;
  ADMIN_TOKEN: string;
  SWITCHBOARD_PUBLIC_URL?: string;
}

interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
}

let cachedApp: ReturnType<typeof createApp> | undefined;
const bindings: AppBindings = {
  db: null as unknown as SqlDatabase,
  adminToken: "",
  waitUntil: () => undefined,
};

export default {
  async fetch(request: Request, env: Env, ctx: WorkerContext): Promise<Response> {
    bindings.db = wrapD1(env.DB);
    bindings.adminToken = env.ADMIN_TOKEN;
    bindings.publicUrl = env.SWITCHBOARD_PUBLIC_URL;
    bindings.waitUntil = (promise) => ctx.waitUntil(promise);
    if (!cachedApp) cachedApp = createApp(bindings);
    return cachedApp.fetch(request, env, ctx as never);
  },
};
