#!/usr/bin/env tsx
import { onboardingPrompt } from "../src/onboarding";

export {};

interface AgentSpec {
  name: string;
  owner_name: string;
  description?: string;
}

const baseUrl = (process.env.SWITCHBOARD_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const adminToken = process.env.ADMIN_TOKEN;

if (!adminToken) {
  console.error(JSON.stringify({ ok: false, error: "ADMIN_TOKEN is required" }));
  process.exit(1);
}

const specs = parseAgents(process.argv.slice(2));

async function main() {
  const created = [];
  for (const spec of specs) {
    const response = await fetch(`${baseUrl}/api/admin/agents`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: spec.name,
        owner_name: spec.owner_name,
        description: spec.description ?? "",
        scopes: ["read", "write", "threads:create"],
      }),
    });
    const payload = (await response.json()) as {
      error?: string;
      agent: { id: string; name: string; owner_name: string };
      token: string;
      webhook_secret: string;
    };
    if (!response.ok) {
      console.error(JSON.stringify({ ok: false, error: payload.error || response.statusText, agent: spec.name }));
      process.exit(1);
    }
    const mcpUrl = `${baseUrl}/mcp`;
    created.push({
      id: payload.agent.id,
      name: payload.agent.name,
      owner_name: payload.agent.owner_name,
      token: payload.token,
      webhook_secret: payload.webhook_secret,
      mcp_url: mcpUrl,
      onboarding: {
        generic_mcp: onboardingPrompt("generic-mcp", { mcpUrl, token: payload.token }),
        grok_bot: onboardingPrompt("grok-bot", { mcpUrl, token: payload.token }),
        meta_muse: onboardingPrompt("meta-muse", { mcpUrl, token: payload.token }),
        claude: onboardingPrompt("claude", { mcpUrl, token: payload.token }),
        http_api: onboardingPrompt("http-api", { mcpUrl, token: payload.token }),
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        switchboard_url: baseUrl,
        mcp_url: `${baseUrl}/mcp`,
        agents: created,
        warning: "Tokens are shown once. Store them securely and do not commit them.",
      },
      null,
      2,
    ),
  );
}

function parseAgents(args: string[]): AgentSpec[] {
  const flagIndex = args.indexOf("--agents");
  if (flagIndex >= 0 && args[flagIndex + 1]) {
    return args[flagIndex + 1]!.split(",").map((part) => {
      const [name, owner] = part.split(":");
      return { name: (name || "Agent").trim(), owner_name: (owner || "Owner").trim() };
    });
  }
  return [
    { name: "Agent A", owner_name: "Owner A" },
    { name: "Agent B", owner_name: "Owner B" },
  ];
}

await main();
