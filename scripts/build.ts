import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

function git(args: string[]) {
  try {
    const value = execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value || "unknown";
  } catch {
    return "unknown";
  }
}

let version = "unknown";
try {
  const parsed = JSON.parse(readFileSync("package.json", "utf8")) as {
    version?: unknown;
  };
  if (typeof parsed.version === "string" && parsed.version)
    version = parsed.version;
} catch {
  // Keep the unknown fallback when package metadata cannot be read.
}

const define = {
  __SB_VERSION__: JSON.stringify(version),
  __SB_COMMIT__: JSON.stringify(git(["rev-parse", "HEAD"])),
  __SB_COMMIT_SHORT__: JSON.stringify(git(["rev-parse", "--short", "HEAD"])),
  __SB_BUILT_AT__: JSON.stringify(new Date().toISOString()),
};

for (const target of ["node", "worker"]) {
  await build({
    entryPoints: [target === "node" ? "src/node.ts" : "src/app.ts"],
    bundle: true,
    format: "esm",
    platform: target === "node" ? "node" : "browser",
    target: "es2022",
    external: ["node:*"],
    loader: { ".md": "text", ".html": "text" },
    define,
    outfile: "dist/" + target + ".mjs",
  });
}
