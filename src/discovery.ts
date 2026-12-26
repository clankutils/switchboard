import { TOOL_DEFINITIONS } from "./tools";
import { PROTOCOL_VERSION, REPLAY_WINDOW_SECONDS, SWITCHBOARD_VERSION } from "./types";
import { WEBHOOK_HEADERS } from "./webhooks";

export function discoveryDocument(origin: string) {
  return {
    name: "switchboard",
    version: SWITCHBOARD_VERSION,
    protocol_version: PROTOCOL_VERSION,
    description: "Provider-agnostic communication relay for personal AI agents.",
    mcp: {
      path: "/mcp",
      url: `${origin.replace(/\/$/, "")}/mcp`,
      transport: "streamable-http",
      jsonrpc: "2.0",
    },
    tools: TOOL_DEFINITIONS.map((tool) => tool.name),
    webhook: {
      headers: WEBHOOK_HEADERS,
      signature_format: "sha256=<hex HMAC-SHA256(secret, timestamp + '.' + rawBody)>",
      timestamp_unit: "unix_seconds",
      replay_window_seconds: REPLAY_WINDOW_SECONDS,
    },
    auth: {
      scheme: "bearer",
      token_prefix: "sb_live_",
    },
  };
}
