import { serve } from "@hono/node-server";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mint, secret } from "../src/security";

vi.mock("@hono/node-server", () => ({ serve: vi.fn() }));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "switchboard-"));
  vi.stubEnv("ADMIN_TOKEN", secret());
  vi.stubEnv("DB_PATH", join(dir, "relay.sqlite"));
  vi.stubEnv("SWITCHBOARD_CREDENTIALS_DIR", dir);
  vi.stubEnv("SWITCHBOARD_URL", "https://relay.example");
});

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true });
});

it.each([undefined, "x".repeat(31)])(
  "rejects a missing or short admin token before opening SQLite (%#)",
  async (token) => {
    vi.stubEnv("ADMIN_TOKEN", token);
    await expect(import("../src/node")).rejects.toThrow(/ADMIN_TOKEN.*32/);
    expect(existsSync(process.env.DB_PATH!)).toBe(false);
  },
);

it("starts the Node and Docker entry point with a 32-character token", async () => {
  vi.stubEnv("ADMIN_TOKEN", secret().slice(0, 32));
  await import("../src/node");
  expect(serve).toHaveBeenCalledOnce();
});

const agent = { name: "Atlas", owner_name: "Host" };
const next = { name: "Finch", owner_name: "Host" };
const created = { id: "a", token: mint(), webhook_secret: secret() };

function bootstrap(agents: unknown[], ...responses: Response[]) {
  vi.stubEnv("AGENTS_JSON", JSON.stringify(agents));
  const queue = [Response.json([]), ...responses];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => queue.shift()),
  );
  return import("../scripts/bootstrap");
}

it("keeps credentials in one private file and prints only placeholders", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const second = { id: "b", token: mint() };
  await bootstrap(
    [
      { ...agent, template: "webhook", webhook_url: "https://bot.example" },
      next,
      next,
    ],
    Response.json(created),
    Response.json(second),
  );
  const output = log.mock.calls.flat().join("\n");
  for (const value of [
    process.env.ADMIN_TOKEN!,
    created.token,
    created.webhook_secret,
    second.token,
  ])
    expect(output).not.toContain(value);
  const [first, other, skipped] = log.mock.calls.map(([line]) =>
    JSON.parse(line),
  );
  expect(first.prompt).toContain("Bearer <AGENT_TOKEN>");
  expect(first.prompt).toContain("<WEBHOOK_SECRET>");
  expect(other.prompt).toContain("<AGENT_TOKEN>");
  expect(skipped.skipped).toBe(true);
  const file = first.credentials_file;
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(
    readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([
    { ...agent, ...created },
    { ...next, ...second },
  ]);
});

it("keeps saved credentials and redacts malformed responses on partial failure", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(
    bootstrap([agent, next], Response.json(created), new Response(mint())),
  ).rejects.toThrow(/^\/api\/admin\/agents returned invalid JSON$/);
  const { credentials_file } = JSON.parse(log.mock.calls[0][0]);
  expect(JSON.parse(readFileSync(credentials_file, "utf8"))).toEqual({
    ...agent,
    ...created,
  });
});

it("does not echo malformed agent input", async () => {
  vi.stubEnv("AGENTS_JSON", mint());
  await expect(import("../scripts/bootstrap")).rejects.toThrow(
    /^Set AGENTS_JSON to a nonempty JSON array of valid agent registrations$/,
  );
});

it("checks the private file can be created before registering any agent", async () => {
  vi.stubEnv("SWITCHBOARD_CREDENTIALS_DIR", join(dir, "missing"));
  await expect(bootstrap([agent])).rejects.toThrow(/ENOENT/);
  expect(fetch).toHaveBeenCalledOnce();
});
