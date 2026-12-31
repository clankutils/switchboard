import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { local, verifyTarget } from "./cloudflare";

const { ADMIN_TOKEN } = process.env;
if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 32)
  throw Error("Set a strong ADMIN_TOKEN of at least 32 characters");
const { config, env } = await verifyTarget("deploy");
execFileSync(
  "wrangler",
  ["d1", "migrations", "apply", "DB", "--remote", "--config", config],
  { env, stdio: ["ignore", "ignore", "inherit"] },
);
const dir = mkdtempSync(join(tmpdir(), "switchboard-"));
try {
  const file = join(dir, "secrets.json");
  writeFileSync(file, JSON.stringify({ ADMIN_TOKEN }), { mode: 0o600 });
  execFileSync(
    "wrangler",
    ["deploy", "--config", config, "--secrets-file", file],
    { env, stdio: "inherit" },
  );
  if (config !== local) renameSync(config, local);
} finally {
  rmSync(dir, { recursive: true });
}
