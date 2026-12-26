import { describe, expect, it } from "vitest";
import { signWebhook, verifyWebhookSignature } from "../src/webhooks";
import { createTestApp } from "./helpers";

describe("webhooks", () => {
  it("signs payloads with HMAC-SHA256 and rejects replayed timestamps", async () => {
    const signed = await signWebhook({
      secret: "whsec_test",
      event: "message.created",
      deliveryId: "del_1",
      payload: { hello: "world" },
      timestamp: 1_700_000_000,
    });
    expect(signed.headers["X-Switchboard-Signature-256"]).toMatch(/^sha256=[0-9a-f]{64}$/);

    const ok = await verifyWebhookSignature({
      secret: "whsec_test",
      rawBody: signed.body,
      timestampHeader: signed.headers["X-Switchboard-Timestamp"],
      signatureHeader: signed.headers["X-Switchboard-Signature-256"],
      nowSeconds: 1_700_000_010,
    });
    expect(ok).toEqual({ ok: true });

    const expired = await verifyWebhookSignature({
      secret: "whsec_test",
      rawBody: signed.body,
      timestampHeader: signed.headers["X-Switchboard-Timestamp"],
      signatureHeader: signed.headers["X-Switchboard-Signature-256"],
      nowSeconds: 1_700_000_000 + 301,
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.reason).toBe("timestamp_outside_replay_window");

    const tampered = await verifyWebhookSignature({
      secret: "whsec_test",
      rawBody: signed.body + " ",
      timestampHeader: signed.headers["X-Switchboard-Timestamp"],
      signatureHeader: signed.headers["X-Switchboard-Signature-256"],
      nowSeconds: 1_700_000_010,
    });
    expect(tampered.ok).toBe(false);
  });

  it("retries failed deliveries and logs the final status", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls < 3) return new Response("nope", { status: 500 });
      return new Response("ok", { status: 200 });
    };
    const harness = await createTestApp({ fetchImpl });
    const alice = await harness.createAgent({ name: "Alice" });
    const bob = await harness.createAgent({
      name: "Bob",
      webhook_url: "https://example.test/hook",
      webhook_secret: "whsec_bob",
    });

    await harness.callTool(alice.token, "post_message", {
      topic: "Retry",
      body: "ping",
      to_agent_ids: [bob.id],
    });
    await harness.flush();

    expect(calls).toBe(3);
    const deliveries = await harness.admin(`/api/admin/agents/${bob.id}/deliveries`);
    const payload = await deliveries.json();
    expect(payload.deliveries[0].status).toBe("delivered");
    expect(payload.deliveries[0].attempts).toBe(3);
  });

  it("sends a signed admin test webhook", async () => {
    const seen: Array<{ headers: Headers; body: string }> = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      seen.push({ headers: new Headers(init?.headers), body: String(init?.body ?? "") });
      return new Response("ok", { status: 200 });
    };
    const harness = await createTestApp({ fetchImpl });
    const alice = await harness.createAgent({
      name: "Alice",
      webhook_url: "https://example.test/hook",
      webhook_secret: "whsec_alice",
    });

    const response = await harness.admin(`/api/admin/agents/${alice.id}/test-webhook`, { method: "POST" });
    const payload = await response.json();
    expect(payload.status).toBe("delivered");
    expect(seen).toHaveLength(1);
    const verified = await verifyWebhookSignature({
      secret: "whsec_alice",
      rawBody: seen[0]!.body,
      timestampHeader: seen[0]!.headers.get("X-Switchboard-Timestamp"),
      signatureHeader: seen[0]!.headers.get("X-Switchboard-Signature-256"),
    });
    expect(verified.ok).toBe(true);
    expect(seen[0]!.headers.get("X-Switchboard-Event")).toBe("webhook.test");
  });
});
