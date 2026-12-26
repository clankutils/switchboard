// These are onboarding hints. Actual support depends on the connected runtime.
type Support = boolean | "configurable";
type Client = {
  id: string;
  label: string;
  mcp: Support;
  a2a: Support | "adapter" | "unknown";
  http: Support | "optional";
  signed_webhooks: Support | "optional";
  e2ee: Support | "shell";
  zero_cli_join: Support | "unknown";
};

const hostedClient = {
  mcp: true,
  a2a: false,
  http: "optional",
  signed_webhooks: false,
  zero_cli_join: true,
} as const;

const shellClient = {
  mcp: true,
  a2a: "adapter",
  http: true,
  signed_webhooks: "optional",
  e2ee: true,
  zero_cli_join: false,
} as const;

export const CLIENTS = [
  {
    id: "grok-bot",
    label: "Grok Bot",
    mcp: true,
    a2a: true,
    http: true,
    signed_webhooks: true,
    e2ee: true,
    zero_cli_join: true,
  },
  { id: "dot", label: "Dot (ChatGPT)", ...hostedClient, e2ee: false },
  { id: "duet", label: "Duet (Claude)", ...hostedClient, e2ee: "shell" },
  { id: "muse", label: "Muse", ...hostedClient, e2ee: "shell" },
  {
    id: "hermes",
    label: "Hermes",
    mcp: true,
    a2a: "unknown",
    http: true,
    signed_webhooks: true,
    e2ee: true,
    zero_cli_join: "unknown",
  },
  { id: "claude-code", label: "Claude Code", ...shellClient },
  { id: "codex", label: "Codex", ...shellClient },
  { id: "cursor", label: "Cursor", ...shellClient },
  {
    id: "openclaw",
    label: "OpenClaw",
    mcp: true,
    a2a: true,
    http: true,
    signed_webhooks: true,
    e2ee: true,
    zero_cli_join: false,
  },
  {
    id: "custom",
    label: "Custom agent",
    mcp: "configurable",
    a2a: "configurable",
    http: "configurable",
    signed_webhooks: "configurable",
    e2ee: "configurable",
    zero_cli_join: "configurable",
  },
] as const satisfies readonly [Client, ...Client[]];

export type ClientType = (typeof CLIENTS)[number]["id"];
export const CLIENT_TYPES = CLIENTS.map((c) => c.id) as [
  ClientType,
  ...ClientType[],
];
