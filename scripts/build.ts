import { build, transform } from "esbuild";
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

function envCommit() {
  return process.env.SWITCHBOARD_COMMIT?.trim() ?? "";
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

const override = envCommit();
const commit = override || git(["rev-parse", "HEAD"]);
const commit_short = override
  ? override.slice(0, 7)
  : git(["rev-parse", "--short", "HEAD"]);

const define = {
  __SB_VERSION__: JSON.stringify(version),
  __SB_COMMIT__: JSON.stringify(commit),
  __SB_COMMIT_SHORT__: JSON.stringify(
    commit_short === "unknown" && commit !== "unknown"
      ? commit.slice(0, 7)
      : commit_short,
  ),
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
    loader: {
      ".md": "text",
      ".umd.min.js": "text",
      ".html": "text",
      ".txt": "text",
      ".svg": "text",
      ".woff2": "dataurl",
    },
    plugins: [
      {
        name: "inline-ui",
        setup(builder) {
          // Keep the readable browser sources separate, without extra requests
          // or a change to the relay's inline script/style policy.
          builder.onLoad(
            { filter: /[\\/]src[\\/](ui|signal)[\\/].*\.(js|css)$/ },
            async ({ path, suffix }) => {
              if (suffix !== "?raw") return;
              const { code } = await transform(readFileSync(path, "utf8"), {
                loader: path.endsWith(".css") ? "css" : "js",
                minify: true,
                target: "es2022",
              });
              return { contents: code, loader: "text" };
            },
          );
        },
      },
    ],
    define,
    outfile: "dist/" + target + ".mjs",
  });
}
