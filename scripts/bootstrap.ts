import { readFileSync } from "node:fs";
import { z } from "zod";
import { origin, request } from "./client";
import { registration, scopes } from "../src/security";
const token = process.env.ADMIN_TOKEN;
if (!token) throw Error("Set ADMIN_TOKEN");
const agents = z
  .array(
    z.object({
      name: z.string().min(1),
      owner_name: z.string().min(1),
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
      webhook_url: z.url({ protocol: /^https$/ }).optional(),
    }),
  )
  .min(1)
  .parse(JSON.parse(process.env.AGENTS_JSON ?? "[]"));
const existing = await request("/api/admin/agents", token);
for (const { template, ...agent } of agents) {
  if (
    existing.some(
      (a: typeof agent) =>
        a.name === agent.name && a.owner_name === agent.owner_name,
    )
  ) {
    console.log(JSON.stringify({ name: agent.name, skipped: true }));
    continue;
  }
  const prompt = readFileSync(
    "onboarding/" + template + ".md",
    "utf8",
  ).replaceAll("{{URL}}", origin + "/mcp");
  const {
    id,
    token: bearer,
    scopes,
    webhook_secret,
  } = await request("/api/admin/agents", token, agent);
  existing.push(agent);
  console.log(
    JSON.stringify({
      id,
      name: agent.name,
      scopes,
      webhook_secret,
      prompt: prompt.replaceAll("{{TOKEN}}", bearer),
    }),
  );
}
