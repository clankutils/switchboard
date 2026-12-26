#!/usr/bin/env tsx

export {};

const baseUrl = (process.env.SWITCHBOARD_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const adminToken = process.env.ADMIN_TOKEN;

async function main() {
  const health = await fetch(`${baseUrl}/health`);
  const discovery = await fetch(`${baseUrl}/.well-known/switchboard.json`);
  const ui = await fetch(`${baseUrl}/`);
  const discoveryJson = (await discovery.json()) as { mcp?: { path?: string } };

  const checks = {
    health: health.ok,
    discovery: discovery.ok && discoveryJson.mcp?.path === "/mcp",
    ui: ui.ok && (await ui.text()).includes("Switchboard"),
    admin: false,
    mcp_unauthorized: false,
  };

  const unauthorized = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  checks.mcp_unauthorized = unauthorized.status === 401;

  if (adminToken) {
    const session = await fetch(`${baseUrl}/api/admin/session`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    checks.admin = session.ok;
  }

  const ok = checks.health && checks.discovery && checks.ui && checks.mcp_unauthorized && (!adminToken || checks.admin);
  console.log(JSON.stringify({ ok, switchboard_url: baseUrl, checks, discovery: discoveryJson }, null, 2));
  process.exit(ok ? 0 : 1);
}

await main();
