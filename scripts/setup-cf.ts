#!/usr/bin/env tsx
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result;
}

const whoami = run("npx", ["wrangler", "whoami"]);
if (whoami.status !== 0 || /not authenticated|You are not logged in/i.test(`${whoami.stdout}\n${whoami.stderr}`)) {
  console.error(
    JSON.stringify({
      ok: false,
      stop: true,
      reason: "cloudflare_auth_required",
      message: "Ask the human to run `npx wrangler login` or provide CLOUDFLARE_API_TOKEN, then rerun npm run setup:cf.",
    }),
  );
  process.exit(2);
}

const listed = run("npx", ["wrangler", "d1", "list", "--json"]);
let databaseId = "";
if (listed.status === 0) {
  try {
    const databases = JSON.parse(listed.stdout) as Array<{ name: string; uuid: string }>;
    databaseId = databases.find((db) => db.name === "switchboard")?.uuid ?? "";
  } catch {
    databaseId = "";
  }
}

if (!databaseId) {
  const created = run("npx", ["wrangler", "d1", "create", "switchboard"]);
  if (created.status !== 0) {
    console.error(created.stderr || created.stdout);
    process.exit(1);
  }
  const match = `${created.stdout}\n${created.stderr}`.match(/database_id\s*=\s*"([^"]+)"/);
  databaseId = match?.[1] ?? "";
}

if (!databaseId) {
  console.error(JSON.stringify({ ok: false, error: "Could not determine D1 database_id" }));
  process.exit(1);
}

const tomlPath = "wrangler.toml";
const toml = readFileSync(tomlPath, "utf8").replace(
  /database_id = "[^"]+"/,
  `database_id = "${databaseId}"`,
);
writeFileSync(tomlPath, toml);

const migrated = run("npx", ["wrangler", "d1", "migrations", "apply", "switchboard", "--remote"]);
if (migrated.status !== 0) {
  console.error(migrated.stderr || migrated.stdout);
  process.exit(1);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      database_name: "switchboard",
      database_id: databaseId,
      next: [
        "Set the admin secret: npx wrangler secret put ADMIN_TOKEN",
        "Deploy: npm run deploy",
      ],
    },
    null,
    2,
  ),
);
