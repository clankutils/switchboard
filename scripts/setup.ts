import { initialSettingsSql } from "../src/settings";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const token = process.env.ADMIN_TOKEN;
if (!token || token.length < 32)
  throw Error("Set a strong ADMIN_TOKEN of at least 32 characters");
const initialize = initialSettingsSql(process.env.DEFAULT_ENCRYPTION_MODE);
const config = "wrangler.local.json";
function cf(args: string[]) {
  return execFileSync("wrangler", args, {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
  });
}
if (!existsSync(config)) {
  const data = JSON.parse(readFileSync("wrangler.json", "utf8"));
  const binding = data.d1_databases[0];
  const list = () =>
    JSON.parse(cf(["d1", "list", "--json"])).find(
      (d: { name: string }) => d.name === binding.database_name,
    );
  if (!list())
    cf(["d1", "create", binding.database_name, "--config", "wrangler.json"]);
  const db = list();
  if (!db?.uuid) throw Error("Check Cloudflare account and D1 access");
  binding.database_id = db.uuid;
  writeFileSync(config, JSON.stringify(data, null, 2));
}
cf(["d1", "migrations", "apply", "DB", "--remote", "--config", config]);
cf([
  "d1",
  "execute",
  "DB",
  "--remote",
  "--config",
  config,
  "--command",
  initialize,
]);
console.log(JSON.stringify({ configured: true, config }));
