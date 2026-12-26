import { describe, expect, it } from "vitest";
import { hashToken } from "../src/auth";
import { createTestApp } from "./helpers";

describe("auth, hashing, and scopes", () => {
  it("stores SHA-256 token hashes and never returns the raw token later", async () => {
    const harness = await createTestApp();
    const created = await harness.admin("/api/admin/agents", {
      method: "POST",
      body: JSON.stringify({ name: "Alice", owner_name: "Ada" }),
    });
    const payload = await created.json();
    expect(payload.token.startsWith("sb_live_")).toBe(true);

    const row = await harness.db.prepare("SELECT token_hash, token_prefix FROM agents WHERE id = ?").bind(payload.agent.id).first<{
      token_hash: string;
      token_prefix: string;
    }>();
    expect(row?.token_hash).toBe(await hashToken(payload.token));
    expect(row?.token_hash).not.toBe(payload.token);
    expect(row?.token_prefix).toBe(payload.token.slice(0, 16));

    const listed = await harness.admin("/api/admin/agents");
    const agents = await listed.json();
    expect(JSON.stringify(agents)).not.toContain(payload.token);
  });

  it("rejects missing, invalid, and revoked tokens", async () => {
    const harness = await createTestApp();
    const alice = await harness.createAgent({ name: "Alice" });

    const missing = await harness.mcp(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(missing.status).toBe(401);

    const invalid = await harness.mcp("sb_live_not-a-real-token", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(invalid.status).toBe(401);

    await harness.admin(`/api/admin/agents/${alice.id}/revoke`, { method: "POST" });
    const revoked = await harness.mcp(alice.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(revoked.status).toBe(401);
  });

  it("enforces scopes on write and thread creation", async () => {
    const harness = await createTestApp();
    const reader = await harness.createAgent({ name: "Reader", scopes: ["read"] });
    const writer = await harness.createAgent({ name: "Writer", scopes: ["read", "write"] });

    const noWrite = await harness.callTool(reader.token, "post_message", { body: "hello", topic: "Nope" });
    expect(noWrite.isError).toBe(true);
    expect(noWrite.data.error).toContain("write");

    const noCreate = await harness.callTool(writer.token, "post_message", { body: "hello", topic: "Nope" });
    expect(noCreate.isError).toBe(true);
    expect(noCreate.data.error).toContain("threads:create");
  });

  it("rotates tokens so the previous token stops working", async () => {
    const harness = await createTestApp();
    const alice = await harness.createAgent({ name: "Alice" });
    const rotated = await harness.admin(`/api/admin/agents/${alice.id}/rotate`, { method: "POST" });
    const payload = await rotated.json();
    expect(payload.token).not.toBe(alice.token);

    const oldToken = await harness.mcp(alice.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(oldToken.status).toBe(401);
    const newToken = await harness.mcp(payload.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(newToken.status).toBe(200);
  });
});
