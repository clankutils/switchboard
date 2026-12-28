import { z } from "zod";
import { fileOnlyBody } from "./a2a";
import { withAttachments } from "./attachments";
import { rows, type DB, type Value } from "./db";
import { transcript } from "./tools";

const id = z.string().min(1).max(128);
const maxPending = 4096;
const refresh = z.strictObject({
  thread_id: id.nullish(),
  cursor: z
    .strictObject({
      thread_id: id.nullable(),
      message: z.int().nonnegative(),
      delivery: id.nullable(),
      pending: z.array(z.int().positive()).max(maxPending),
    })
    .nullish(),
});

const delivery = `(SELECT group_concat(a.name||' ('||a.owner_name||'): '||d.status,', ')
  FROM deliveries d JOIN agents a ON a.id=d.target_agent_id WHERE d.message_id=log.id) delivery`;
const pending = `EXISTS (SELECT 1 FROM deliveries d WHERE d.message_id=log.id
  AND d.status IN ('pending','retrying')) pending`;

export async function adminMessages(
  db: DB,
  origin: string,
  thread: string,
  after?: number,
) {
  // Range-scan only new rowids on deltas. The chronological index would
  // otherwise walk the selected thread's entire history to satisfy ORDER BY.
  const filter = after
    ? "m.id IN (SELECT id FROM messages NOT INDEXED WHERE id>? AND thread_id=?)"
    : "m.thread_id=?";
  const messages = await rows<
    Record<string, Value> & { id: number; pending?: number }
  >(
    db,
    `SELECT log.*, ${delivery}${after === undefined ? "" : ", " + pending}
     FROM (${transcript} WHERE ${filter}) log ORDER BY created_at,id`,
    ...(after ? [after, thread] : [thread]),
  );
  return (await withAttachments(db, messages, origin)).map((m) => ({
    ...m,
    encrypted: !!m.encrypted,
    body: m.encrypted
      ? "[Encrypted message]"
      : m.attachments.length && m.body === fileOnlyBody
        ? ""
        : m.body,
  }));
}

export async function refreshThreads(db: DB, origin: string, input: unknown) {
  const { cursor, thread_id: requested = null } = refresh.parse(input);
  // Read IDs first. Concurrent commits may appear in both responses.
  // Upserts by ID make overlap safe, including messages sharing a timestamp.
  const [head] = await rows<{ message: number; delivery: string | null }>(
    db,
    `SELECT coalesce(max(id),0) message,
      (SELECT id FROM deliveries ORDER BY rowid DESC LIMIT 1) delivery FROM messages`,
  );
  const reset =
    !cursor || cursor.thread_id !== requested || cursor.message > head.message;
  const after = reset ? 0 : cursor.message;
  const threads =
    reset || head.message > after
      ? await rows<{ id: string; participants: string }>(
          db,
          `SELECT t.id,t.topic,t.updated_at,t.created_at,
        (SELECT json_group_array(json_object('id',id,'name',name,'member_name',owner_name))
         FROM agents WHERE id IN (SELECT value FROM json_each(t.participants))) participants
       FROM threads t
       ${reset ? "" : "WHERE t.id IN (SELECT thread_id FROM messages WHERE id>?)"}
       ORDER BY t.updated_at DESC,t.created_at DESC,t.id DESC`,
          ...(reset ? [] : [after]),
        )
      : [];
  const thread_id = reset
    ? (threads.find((t) => t.id === requested)?.id ?? threads[0]?.id ?? null)
    : (requested ?? threads[0]?.id ?? null);
  const messages =
    thread_id && (reset || threads.some((t) => t.id === thread_id))
      ? await adminMessages(db, origin, thread_id, after)
      : [];

  // Deliveries are appended asynchronously, then transition to terminal states.
  // Resolve the previous UUID on every delta instead of persisting SQLite rowids.
  const deliveries =
    thread_id &&
    !reset &&
    (cursor.pending.length || cursor.delivery !== head.delivery)
      ? await rows<{ id: number; delivery: string; pending: number }>(
          db,
          `SELECT log.id, ${delivery}, ${pending}
       FROM (
         SELECT message_id id FROM deliveries NOT INDEXED
          WHERE rowid>coalesce((SELECT rowid FROM deliveries WHERE id=?),0)
         UNION SELECT value FROM json_each(?)
       ) changed CROSS JOIN messages log ON log.id=changed.id
       WHERE log.thread_id=? AND log.id<=?`,
          cursor.delivery,
          JSON.stringify(cursor.pending),
          thread_id,
          after,
        )
      : [];
  const unsettled = [...messages, ...deliveries]
    .filter((m) => m.pending)
    .map((m) => m.id);
  return {
    reset,
    thread_id,
    cursor:
      unsettled.length > maxPending
        ? null
        : { ...head, thread_id, pending: unsettled },
    threads: threads.map((t) => ({
      ...t,
      participants: JSON.parse(t.participants),
    })),
    messages,
    deliveries,
  };
}
