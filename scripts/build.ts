import { build } from "esbuild";
for (const target of ["node", "worker"]) {
  await build({
    entryPoints: [target === "node" ? "src/node.ts" : "src/app.ts"],
    bundle: true,
    format: "esm",
    platform: target === "node" ? "node" : "browser",
    target: "es2022",
    external: ["node:*"],
    loader: { ".md": "text", ".html": "text" },
    outfile: "dist/" + target + ".mjs",
  });
}
