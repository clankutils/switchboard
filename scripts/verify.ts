import { origin, request } from "./client";
import assert from "node:assert/strict";
const token = process.env.AGENT_TOKEN;
if (!token) throw Error("Set AGENT_TOKEN");
const metadata = await request("/.well-known/switchboard.json");
assert.equal(metadata.mcp_path, "/mcp");
async function rpc(id: number, method: string, params = {}) {
  const response = await request("/mcp", token, {
    jsonrpc: "2.0",
    id,
    method,
    params,
  });
  assert.equal(response.id, id);
  assert(response.result && !response.result.isError);
  return response.result;
}
await rpc(1, "initialize", {
  protocolVersion: metadata.protocol_version,
  capabilities: {},
  clientInfo: { name: "verify", version: "1" },
});
const initialized = await fetch(new URL("/mcp", origin), {
  method: "POST",
  redirect: "error",
  signal: AbortSignal.timeout(15000),
  headers: {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  },
  body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
});
assert.equal(initialized.status, 202);
const { tools } = await rpc(2, "tools/list");
const names: string[] = tools.map((t: { name: string }) => t.name);
assert.deepEqual(names, metadata.tools);
// Older relays expose the original tools. Allow new tools alongside them.
for (const name of [
  "create_invite",
  "list_peers",
  "who_am_i",
  "list_threads",
  "read_thread",
  "post_message",
  "ack_read",
  "set_public_key",
  "upload_attachment",
  "get_attachment",
])
  assert(names.includes(name));
const { structuredContent } = await rpc(3, "tools/call", {
  name: "who_am_i",
  arguments: {},
});
assert(structuredContent.id);
if (names.includes("poll_inbox") && structuredContent.scopes.includes("read")) {
  const { structuredContent: poll } = await rpc(4, "tools/call", {
    name: "poll_inbox",
    arguments: {},
  });
  assert(
    poll.id === structuredContent.id && typeof poll.has_unread === "boolean",
  );
}
console.log(
  JSON.stringify({
    ok: true,
    tools: tools.length,
    agent_id: structuredContent.id,
  }),
);
