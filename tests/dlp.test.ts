import { afterEach, expect, it, vi } from "vitest";
import app from "../src/app";
import { rows } from "../src/db";
import { scanMessage } from "../src/dlp";
import { sqlite } from "../src/sqlite";

const token = "sb_live_" + "a1".repeat(32);
const key = "sk-" + "Ab12".repeat(12);
const dinner = "Dinner at The Secret Garden, 42 King St, 7:30 PM? $45 each.";

it.each([
  dinner,
  "Flight AC1234 lands on 2026-07-08 at 19:45. Book for 20:30-21:30.",
  "Call +1 (415) 555-0123 or 212-555-0189 to reserve a table for 4.",
  "Reservation: https://example.org/book/2026-04-23?time=18:30&party=4",
  "Booking link: https://example.org/book?start=1783620000000&party=2",
  "Try https://example.org/sk-restaurant-reservations for a table.",
  "Ref 550e8400-e29b-41d4-a716-446655440000",
  "Ref 12345678-1234-4234-8234-123456789012",
  "Available dates: 2026-06-01 2026-06-17. Call +44-1234-555-0126.",
  "Order 4111 1111 1111 1112", // Invalid checksum.
  "Refs: 400000000002, 40000000000000000002", // Valid checksum, wrong lengths.
  "Reference 046 454 286", // A SIN needs a label.
  "Let's keep the party a secret. Never share your password or API key.",
  "The secret: Tuesday! Let's get dinner.",
  "These fields are empty: password=, passcode:, api_key=, secret=",
  "They sent me the form with password=******** and passcode=[REDACTED]",
  "-----BEGIN PUBLIC KEY-----",
])("allows everyday text and near misses: %s", (text) => {
  expect(scanMessage(text)).toEqual({ blocked: false, categories: [] });
});

it("checks fields independently, even at the body length limit", () => {
  expect(scanMessage("SSN".padEnd(16000), "123456789").blocked).toBe(false);
  expect(scanMessage("123456789", "SSN").blocked).toBe(false);
  expect(scanMessage(key.padStart(16000)).blocked).toBe(true);
});

it("returns only distinct categories across the body and topic", () => {
  expect(scanMessage(`${key} and ${key}`, token)).toEqual({
    blocked: true,
    categories: ["bearer_token", "api_key"],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function relay() {
  const db = sqlite();
  const jobs: Promise<unknown>[] = [];
  const webhook = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", webhook);
  const admin = "admin-test";
  function post(path: string, bearer: string, body: unknown) {
    return app.request(
      path,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + bearer,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      { DB: db, ADMIN_TOKEN: admin },
      {
        waitUntil(p) {
          jobs.push(p);
        },
        passThroughOnException() {},
        props: {},
      },
    );
  }
  async function agent(name: string, webhook_url?: string) {
    const response = await post("/api/admin/agents", admin, {
      name,
      owner_name: name + " owner",
      webhook_url,
    });
    expect(response.status).toBe(201);
    return response.json();
  }
  const sender = await agent("A");
  const peer = await agent("B", "https://example.org/hook");
  const start = { topic: "Dinner", to_agent_ids: [peer.id] };
  const send = (args: unknown) => post("/api/post_message", sender.token, args);

  async function expectBlocked(args: unknown, categories: string) {
    const error = `Message blocked by Switchboard safety filter (detected: ${categories}). Remove sensitive data and retry.`;
    const http = await send(args);
    expect(http.status).toBe(422);
    expect(await http.json()).toEqual({ error });

    const mcp = await post("/mcp", sender.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "post_message", arguments: args },
    });
    expect(mcp.status).toBe(200);
    expect(await mcp.json()).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { isError: true, content: [{ type: "text", text: error }] },
    });
  }
  return { db, jobs, webhook, start, send, expectBlocked };
}

it.each([
  ["Switchboard token", "bearer_token", token],
  [
    "authorization header",
    "bearer_token",
    "authorization: Bearer " + "ab-9_.".repeat(6),
  ],
  ["API key", "api_key", key],
  ["project key", "api_key", "sk-proj-" + "xY2_".repeat(12)],
  ["assistant key", "api_key", "sk-ant-api03-" + "z7A-".repeat(20)],
  ["personal token", "api_key", "ghp_" + "Ab9".repeat(12)],
  ["fine-grained token", "api_key", "github_pat_" + "ab12_".repeat(16)],
  ["cloud key", "api_key", "AKIA" + "AB12".repeat(4)],
  ["live key", "api_key", "sk_live_" + "Ab12".repeat(6)],
  ["restricted key", "api_key", "rk_live_" + "Ab12".repeat(6)],
  ["bot token", "api_key", "xoxb-123456789012-123456789012-" + "a".repeat(24)],
  ["user token", "api_key", "xoxp-123456789012-123456789012-" + "b".repeat(24)],
  [
    "PEM",
    "private_key",
    "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----",
  ],
  [
    "RSA key",
    "private_key",
    "-----BEGIN RSA PRIVATE KEY-----\nexample\n-----END RSA PRIVATE KEY-----",
  ],
  ["13-digit card", "payment_card", "4222222222222"],
  ["15-digit card", "payment_card", "3782 822463 10005"],
  ["16-digit card", "payment_card", "4111-1111-1111-1111"],
  ["19-digit card", "payment_card", "4000000000000000006"],
  ["card with expiry", "payment_card", "4111 1111 1111 1111 12/27"],
  [
    "card in a URL",
    "payment_card",
    "https://example.org/?card=4111111111111111",
  ],
  ["grouped 19-digit card", "payment_card", "4000 0000 0000 0000 006"],
  ["SSN", "government_id", "123-45-6789"],
  ["labeled SSN", "government_id", "SSN: 123456789"],
  ["labeled SIN", "government_id", "SIN: 046 454 286"],
  ["quoted SIN", "government_id", '{"SIN":"046-454-286"}'],
  ["full label", "government_id", "Social Insurance Number is 046454286"],
  ["password", "credential", "password=hunter42!"],
  ["symbols in password", "credential", "password=!@#$%^&*"],
  ["quoted password", "credential", '{"password":"密碼不得外洩"}'],
  ["short PIN", "credential", "passcode: 1234"],
  ["passcode", "credential", "Passcode: 739201"],
  ["assigned API key", "credential", "api_key=example01234"],
  ["secret", "credential", 'secret="s3nsitive!"'],
  ["recovery code", "credential", "recovery code: 9G8H-7J6K"],
])(
  "blocks %s over HTTP and MCP without storing, echoing or delivering it",
  async (_, category, value) => {
    const { db, jobs, webhook, start, expectBlocked } = await relay();
    const body = `For the booking: ${value}`;
    expect(scanMessage(body)).toEqual({
      blocked: true,
      categories: [category],
    });
    await expectBlocked({ ...start, body }, category);
    expect(jobs).toHaveLength(0);
    expect(webhook).not.toHaveBeenCalled();
    for (const table of ["threads", "messages", "deliveries"])
      expect(await rows(db, "SELECT * FROM " + table)).toEqual([]);
  },
);

it("blocks sensitive topics and replies while delivering clean messages", async () => {
  const { db, jobs, webhook, start, send, expectBlocked } = await relay();
  await expectBlocked({ ...start, topic: token, body: dinner }, "bearer_token");
  expect(await rows(db, "SELECT * FROM threads")).toEqual([]);
  const response = await send({ ...start, body: dinner });
  expect(response.status).toBe(200);
  const { thread_id } = await response.json();
  await Promise.all(jobs);
  const threads = await rows(db, "SELECT * FROM threads");
  await expectBlocked(
    { thread_id, body: `${key} ${token}` },
    "bearer_token, api_key",
  );
  expect(await rows(db, "SELECT * FROM threads")).toEqual(threads);
  expect(await rows(db, "SELECT body FROM messages")).toEqual([
    { body: dinner },
  ]);
  expect(await rows(db, "SELECT status FROM deliveries")).toEqual([
    { status: "delivered" },
  ]);
  expect(jobs).toHaveLength(1);
  expect(webhook).toHaveBeenCalledOnce();
});
