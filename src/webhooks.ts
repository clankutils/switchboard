import { createHmac, timingSafeEqual } from "node:crypto";
import { now, rows, type DB, type Agent } from "./db";
export const webhookInfo = {
  headers: {
    "X-Switchboard-Event": "message.created | webhook.test",
    "X-Switchboard-Delivery": "UUID",
    "X-Switchboard-Timestamp": "Unix seconds",
    "X-Switchboard-Signature-256":
      'sha256=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>',
    "X-Switchboard-Signature":
      't=<unix_seconds>,v1=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>',
  },
  replay_window_seconds: 300,
};
const digest = (secret: string, timestamp: string, rawBody: string) =>
  createHmac("sha256", secret)
    .update(timestamp + "." + rawBody)
    .digest("hex");
export const sign = (secret: string, timestamp: string, rawBody: string) =>
  "sha256=" + digest(secret, timestamp, rawBody);
export const signHeader = (secret: string, timestamp: string, rawBody: string) =>
  "t=" + timestamp + ",v1=" + digest(secret, timestamp, rawBody);
const seconds = () => Math.floor(Date.now() / 1000);
const fresh = (timestamp: string, time: number) =>
  /^\d+$/.test(timestamp) && Math.abs(time - Number(timestamp)) <= 300;
export function verifyWebhook(
  secret: string,
  timestamp: string,
  rawBody: string,
  signature: string,
  time = seconds(),
) {
  return (
    !!secret &&
    fresh(timestamp, time) &&
    /^sha256=[a-f0-9]{64}$/.test(signature) &&
    timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(sign(secret, timestamp, rawBody)),
    )
  );
}
export function verifySignature(
  secret: string,
  rawBody: string,
  header: string,
  time = seconds(),
) {
  const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(header);
  if (!secret || !match || !fresh(match[1], time)) return false;
  return timingSafeEqual(
    Buffer.from(header),
    Buffer.from(signHeader(secret, match[1], rawBody)),
  );
}
export async function deliver(
  db: DB,
  target: Agent,
  message?: { id: number; thread_id: string },
) {
  const { webhook_url: url, webhook_secret: secret } = target;
  if (!url || !secret) return;
  const id = crypto.randomUUID(),
    event = message ? "message.created" : "webhook.test";
  const body = JSON.stringify({
    event,
    delivery_id: id,
    target_agent_id: target.id,
    message,
  });
  await rows(
    db,
    "INSERT INTO deliveries(id,message_id,target_agent_id,status,created_at,updated_at) VALUES(?,?,?,'pending',?,?)",
    id,
    message?.id ?? null,
    target.id,
    now(),
    now(),
  );
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1)
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt - 1)));
    const [current] = await rows<Pick<Agent, "webhook_url" | "webhook_secret">>(
      db,
      "SELECT webhook_url,webhook_secret FROM agents WHERE id=? AND status='active'",
      target.id,
    );
    if (current?.webhook_url !== url || current.webhook_secret !== secret) {
      await rows(
        db,
        "UPDATE deliveries SET status='cancelled',last_error='Agent revoked or webhook changed',updated_at=? WHERE id=?",
        now(),
        id,
      );
      return;
    }
    const timestamp = String(seconds());
    let code = null,
      error = null;
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(attempt === 3 ? 8000 : 10000),
        body,
        headers: {
          "Content-Type": "application/json",
          "X-Switchboard-Event": event,
          "X-Switchboard-Delivery": id,
          "X-Switchboard-Timestamp": timestamp,
          "X-Switchboard-Signature-256": sign(secret, timestamp, body),
          "X-Switchboard-Signature": signHeader(secret, timestamp, body),
        },
      });
      code = response.status;
      void response.body?.cancel().catch(() => {});
      if (!response.ok) error = "HTTP " + code;
    } catch (e) {
      error = e instanceof Error ? e.name : "Network error";
    }
    await rows(
      db,
      "UPDATE deliveries SET status=?,status_code=?,attempts=?,last_error=?,updated_at=? WHERE id=?",
      error ? (attempt === 3 ? "failed" : "retrying") : "delivered",
      code,
      attempt,
      error,
      now(),
      id,
    );
    if (!error) return;
  }
}
