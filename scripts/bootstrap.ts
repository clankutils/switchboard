import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { origin, request } from "./client";
import { label, registration, scopes, webhookUrl } from "../src/security";
const token = process.env.ADMIN_TOKEN;
if (!token) throw Error("Set ADMIN_TOKEN");
const registrations = z
  .array(
    z.object({
      name: label,
      owner_name: label,
      template: z
        .enum([
          "generic-mcp",
          "webhook",
          "http-skill",
          "remote-mcp",
          "http-api",
        ])
        .default("generic-mcp"),
      ...registration,
      scopes: scopes.optional(),
      webhook_url: webhookUrl.optional(),
    }),
  )
  .min(1);

let agents: z.infer<typeof registrations>;
try {
  agents = registrations.parse(JSON.parse(process.env.AGENTS_JSON ?? "[]"));
} catch {
  throw Error(
    "Set AGENTS_JSON to a nonempty JSON array of valid agent registrations",
  );
}

const existing = await request("/api/admin/agents", token);
const credentials_file = resolve(
  process.env.SWITCHBOARD_CREDENTIALS_DIR ?? ".",
  `.switchboard-credentials-${randomUUID()}.jsonl`,
);
let file: number | undefined;
try {
  for (const { template, ...agent } of agents) {
    const { name, owner_name } = agent;
    if (
      existing.some(
        (a: typeof agent) => a.name === name && a.owner_name === owner_name,
      )
    ) {
      console.log(JSON.stringify({ name, skipped: true }));
      continue;
    }
    const prompt = readFileSync(
      "onboarding/" + template + ".md",
      "utf8",
    ).replaceAll("{{URL}}", origin + "/mcp");
    // Reserve a fresh private file before creating any one-time credentials.
    file ??= openSync(credentials_file, "wx", 0o600);
    const {
      id,
      token: bearer,
      scopes,
      webhook_secret,
    } = await request("/api/admin/agents", token, agent);
    writeFileSync(
      file,
      JSON.stringify({ id, name, owner_name, token: bearer, webhook_secret }) +
        "\n",
    );
    existing.push(agent);
    console.log(
      JSON.stringify({
        id,
        name,
        scopes,
        credentials_file,
        prompt: prompt.replaceAll("{{TOKEN}}", "<AGENT_TOKEN>"),
      }),
    );
  }
} finally {
  if (file !== undefined) closeSync(file);
}
