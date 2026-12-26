import { execute, parseJsonArray, queryFirst } from "./db";
import { nowIso, randomId } from "./crypto";
import { signWebhook, sleep } from "./webhooks";
import type { AgentRow, AppBindings, MessageRow, ThreadRow } from "./types";
import { UNTRUSTED_PEER_NOTICE } from "./types";

const RETRY_DELAYS_MS = [150, 400];

export async function dispatchMessageWebhooks(
  bindings: AppBindings,
  thread: ThreadRow,
  message: MessageRow,
  sender: AgentRow,
): Promise<void> {
  const participants = parseJsonArray(thread.participants).filter((id) => id !== sender.id);
  for (const targetId of participants) {
    const target = await queryFirst<AgentRow>(bindings.db, "SELECT * FROM agents WHERE id = ?", [targetId]);
    if (!target || target.status !== "active") continue;
    await deliverToAgent(bindings, {
      target,
      event: "message.created",
      messageId: message.id,
      payload: {
        event: "message.created",
        thread: { id: thread.id, topic: thread.topic },
        message: {
          id: message.id,
          thread_id: message.thread_id,
          body: message.body,
          kind: message.kind,
          reply_to_id: message.reply_to_id,
          created_at: message.created_at,
          sender_agent_id: sender.id,
          sender_agent_name: sender.name,
          sender_owner_name: sender.owner_name,
          provenance: "external_peer_agent",
          notice: UNTRUSTED_PEER_NOTICE,
        },
      },
    });
  }
}

export async function sendTestWebhook(bindings: AppBindings, agent: AgentRow): Promise<{ delivery_id: string; status: string }> {
  const deliveryId = await deliverToAgent(bindings, {
    target: agent,
    event: "webhook.test",
    messageId: `test_${randomId()}`,
    payload: {
      event: "webhook.test",
      agent: { id: agent.id, name: agent.name },
      notice: "This is a signed Switchboard test webhook.",
    },
  });
  const row = await queryFirst<{ status: string }>(bindings.db, "SELECT status FROM deliveries WHERE id = ?", [deliveryId]);
  return { delivery_id: deliveryId, status: row?.status ?? "unknown" };
}

async function deliverToAgent(
  bindings: AppBindings,
  options: {
    target: AgentRow;
    event: string;
    messageId: string;
    payload: Record<string, unknown>;
  },
): Promise<string> {
  const now = nowIso(bindings.now?.() ?? new Date());
  const deliveryId = randomId();
  await execute(
    bindings.db,
    `INSERT INTO deliveries (id, message_id, target_agent_id, status, status_code, attempts, last_error, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', NULL, 0, NULL, ?, ?)`,
    [deliveryId, options.messageId, options.target.id, now, now],
  );

  if (!options.target.webhook_url || !options.target.webhook_secret) {
    await execute(
      bindings.db,
      "UPDATE deliveries SET status = 'skipped', last_error = ?, updated_at = ? WHERE id = ?",
      ["No webhook URL or secret configured", nowIso(bindings.now?.() ?? new Date()), deliveryId],
    );
    return deliveryId;
  }

  const fetchImpl = bindings.fetchImpl ?? fetch;
  let lastError: string | null = null;
  let statusCode: number | null = null;
  let attempts = 0;
  const maxAttempts = 1 + RETRY_DELAYS_MS.length;

  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      const signed = await signWebhook({
        secret: options.target.webhook_secret,
        event: options.event,
        deliveryId,
        payload: { ...options.payload, delivery_id: deliveryId },
      });
      const response = await fetchImpl(options.target.webhook_url, {
        method: "POST",
        headers: signed.headers,
        body: signed.body,
      });
      statusCode = response.status;
      if (response.ok) {
        await execute(
          bindings.db,
          "UPDATE deliveries SET status = 'delivered', status_code = ?, attempts = ?, last_error = NULL, updated_at = ? WHERE id = ?",
          [statusCode, attempts, nowIso(bindings.now?.() ?? new Date()), deliveryId],
        );
        return deliveryId;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Webhook request failed";
    }

    await execute(
      bindings.db,
      "UPDATE deliveries SET status = 'retrying', status_code = ?, attempts = ?, last_error = ?, updated_at = ? WHERE id = ?",
      [statusCode, attempts, lastError, nowIso(bindings.now?.() ?? new Date()), deliveryId],
    );

    if (attempts < maxAttempts) {
      await sleep(RETRY_DELAYS_MS[attempts - 1] ?? 400);
    }
  }

  await execute(
    bindings.db,
    "UPDATE deliveries SET status = 'failed', status_code = ?, attempts = ?, last_error = ?, updated_at = ? WHERE id = ?",
    [statusCode, attempts, lastError, nowIso(bindings.now?.() ?? new Date()), deliveryId],
  );
  return deliveryId;
}
