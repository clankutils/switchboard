import { initialSettingsSql } from "../src/settings";
import { execFileSync } from "node:child_process";
import { verifyTarget } from "./cloudflare";

const token = process.env.ADMIN_TOKEN;
if (!token || token.length < 32)
  throw Error("Set a strong ADMIN_TOKEN of at least 32 characters");
const initialize = initialSettingsSql(process.env.DEFAULT_ENCRYPTION_MODE);
const { config, env } = await verifyTarget("setup");
function cf(args: string[]) {
  return execFileSync("wrangler", args, {
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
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
