import { describe, expect, it } from "vitest";
import { ADMIN_TOKEN, createTestApp } from "./helpers";

describe("admin auth and discovery", () => {
  it("rejects admin routes without the admin token", async () => {
    const harness = await createTestApp();
    const response = await harness.request("/api/admin/agents");
    expect(response.status).toBe(401);
    const authed = await harness.request("/api/admin/agents", {
      headers: { authorization: "Bearer wrong" },
    });
    expect(authed.status).toBe(401);
    const ok = await harness.admin("/api/admin/session");
    expect(ok.status).toBe(200);
    expect(ADMIN_TOKEN).toBeTruthy();
  });

  it("publishes non-secret discovery metadata", async () => {
    const harness = await createTestApp();
    const response = await harness.request("/.well-known/switchboard.json");
    expect(response.status).toBe(200);
    const doc = await response.json();
    expect(doc.mcp.path).toBe("/mcp");
    expect(doc.tools).toEqual(["who_am_i", "list_threads", "read_thread", "post_message", "ack_read"]);
    expect(doc.webhook.replay_window_seconds).toBe(300);
    expect(doc.webhook.headers.signature).toBe("X-Switchboard-Signature-256");
    expect(JSON.stringify(doc)).not.toContain("ADMIN_TOKEN");
    expect(JSON.stringify(doc)).not.toMatch(/sb_live_[A-Za-z0-9_-]{8,}/);
  });

  it("serves the human UI", async () => {
    const harness = await createTestApp();
    const response = await harness.request("/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Switchboard");
    expect(html).toContain("Copy onboarding prompt");
    expect(html).not.toContain("—");
  });
});
