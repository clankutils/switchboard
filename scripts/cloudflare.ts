import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

export const local = "wrangler.local.json";
const pending = "wrangler.pending.json";
const name = "switchboard";
const apiBase = "https://api.cloudflare.com/client/v4";

function authToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  try {
    const output = execFileSync("wrangler", ["auth", "token", "--json"], {
      encoding: "utf8",
      stdio: "pipe",
    });
    const { token } = JSON.parse(output);
    if (token) return token;
  } catch {
    // Never include Wrangler's credential output in an error.
  }
  throw Error("Run wrangler login or set CLOUDFLARE_API_TOKEN");
}

export async function verifyTarget(action: "setup" | "deploy") {
  if (existsSync(local) && existsSync(pending))
    throw Error("Conflicting Cloudflare configs. Check both targets.");
  const saved = [local, pending].find(existsSync);
  const data = JSON.parse(readFileSync(saved ?? "wrangler.json", "utf8"));
  const firstSetup = !saved || !data.account_id;
  const db = data.d1_databases?.[0];
  if (
    data.name !== name ||
    data.env ||
    process.env.CLOUDFLARE_ENV ||
    (process.env.WRANGLER_CI_OVERRIDE_NAME ?? name) !== name ||
    data.d1_databases?.length !== 1 ||
    db?.binding !== "DB" ||
    db.database_name !== name
  )
    throw Error(
      "Expected the switchboard Worker and its switchboard D1 binding DB",
    );
  if (action === "deploy" && firstSetup)
    throw Error("Run npm run setup:cf first");

  const account =
    process.env.CLOUDFLARE_ACCOUNT_ID ?? (saved && data.account_id);
  if (typeof account !== "string" || !/^[a-f0-9]{32}$/.test(account))
    throw Error("Set CLOUDFLARE_ACCOUNT_ID to the intended account ID");
  for (const id of [data.account_id, process.env.CF_ACCOUNT_ID])
    if (id && id !== account) throw Error("Cloudflare account ID mismatch");

  const token = authToken();
  async function api(path: string, missing: number[] = [], body?: string) {
    const fail = () => {
      throw Error(`Cloudflare check failed for ${path || "account"}`);
    };
    const response = await fetch(`${apiBase}/accounts/${account}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body,
    }).catch(fail);
    const { result, success, errors } = await response.json().catch(fail);
    if (response.status === 404 && missing.includes(errors?.[0]?.code)) return;
    if (!response.ok || success !== true || !result) fail();
    return result;
  }

  if ((await api("")).id !== account)
    throw Error("Cloudflare account ID mismatch");
  // Only explicit Worker and D1 not-found responses mean a name is free.
  const worker = await api(`/workers/scripts/${name}/settings`, [10007, 10090]);
  let database = await api(`/d1/database/${name}`, [7404]);
  if (saved && (!database || database.uuid !== db.database_id))
    throw Error("Saved D1 database ID does not match Cloudflare");
  const adopt =
    action === "setup" && process.env.SWITCHBOARD_ADOPT_EXISTING === "1";
  if (saved === pending && worker && !adopt)
    throw Error("A Worker appeared after setup. Check its ownership.");
  if (saved === local && !firstSetup && !worker)
    throw Error("Configured Worker not found. Check the account.");
  if (firstSetup && (worker || database) && !adopt)
    throw Error(
      "Verify ownership first, then run SWITCHBOARD_ADOPT_EXISTING=1 npm run setup:cf",
    );
  if (worker) {
    const binding = worker.bindings?.find(
      (b: { name: string }) => b.name === "DB",
    );
    if (!database || binding?.type !== "d1" || binding.id !== database.uuid)
      throw Error("Worker DB binding does not match the switchboard database");
  }
  if (!database)
    database = await api("/d1/database", [], JSON.stringify({ name }));
  if (database.name !== name || !z.guid().safeParse(database.uuid).success)
    throw Error("Invalid D1 database name or ID");

  const config = worker ? local : pending;
  if (saved && saved !== config) renameSync(saved, config);
  if (firstSetup) {
    data.account_id = account;
    db.database_id = database.uuid;
    writeFileSync(config, JSON.stringify(data, null, 2));
  }
  // Pin Wrangler to the target we checked, even when it loads .env.
  const env = {
    ...process.env,
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_BASE_URL: apiBase,
    CLOUDFLARE_ENV: "",
    WRANGLER_CI_OVERRIDE_NAME: name,
  };
  return { config, env };
}
