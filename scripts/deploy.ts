import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { ADMIN_TOKEN } = process.env;
if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 32)
  throw Error("Set a strong ADMIN_TOKEN of at least 32 characters");
const dir = mkdtempSync(join(tmpdir(), "switchboard-"));
try {
  const file = join(dir, "secrets.json");
  writeFileSync(file, JSON.stringify({ ADMIN_TOKEN }), { mode: 0o600 });
  execFileSync(
    "wrangler",
    ["deploy", "--config", "wrangler.local.json", "--secrets-file", file],
    { stdio: "inherit" },
  );
} finally {
  rmSync(dir, { recursive: true });
}
