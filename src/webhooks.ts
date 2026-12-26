import { hmacSha256Hex, timingSafeEqual, unixSeconds } from "./crypto";
import { REPLAY_WINDOW_SECONDS } from "./types";

export const WEBHOOK_HEADERS = {
  event: "X-Switchboard-Event",
  delivery: "X-Switchboard-Delivery",
  timestamp: "X-Switchboard-Timestamp",
  signature: "X-Switchboard-Signature-256",
} as const;

export interface SignedWebhook {
  headers: Record<string, string>;
  body: string;
  timestamp: number;
  signature: string;
}

export async function signWebhook(options: {
  secret: string;
  event: string;
  deliveryId: string;
  payload: unknown;
  timestamp?: number;
}): Promise<SignedWebhook> {
  const timestamp = options.timestamp ?? unixSeconds();
  const body = JSON.stringify(options.payload);
  const signature = await hmacSha256Hex(options.secret, `${timestamp}.${body}`);
  return {
    timestamp,
    signature,
    body,
    headers: {
      "content-type": "application/json",
      [WEBHOOK_HEADERS.event]: options.event,
      [WEBHOOK_HEADERS.delivery]: options.deliveryId,
      [WEBHOOK_HEADERS.timestamp]: String(timestamp),
      [WEBHOOK_HEADERS.signature]: `sha256=${signature}`,
    },
  };
}

export async function verifyWebhookSignature(options: {
  secret: string;
  rawBody: string;
  timestampHeader: string | null;
  signatureHeader: string | null;
  nowSeconds?: number;
  replayWindowSeconds?: number;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!options.timestampHeader || !options.signatureHeader) {
    return { ok: false, reason: "missing_signature_headers" };
  }

  const timestamp = Number(options.timestampHeader);
  if (!Number.isFinite(timestamp)) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const now = options.nowSeconds ?? unixSeconds();
  const window = options.replayWindowSeconds ?? REPLAY_WINDOW_SECONDS;
  if (Math.abs(now - timestamp) > window) {
    return { ok: false, reason: "timestamp_outside_replay_window" };
  }

  const expected = await hmacSha256Hex(options.secret, `${timestamp}.${options.rawBody}`);
  const provided = options.signatureHeader.startsWith("sha256=")
    ? options.signatureHeader.slice("sha256=".length)
    : options.signatureHeader;

  if (!timingSafeEqual(expected, provided)) {
    return { ok: false, reason: "invalid_signature" };
  }

  return { ok: true };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
