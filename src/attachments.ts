import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { now, query, rows, type Agent, type DB, type Value } from "./db";
import { validateUpload } from "./files";
import { ToolError } from "./security";
import type { Relay } from "./settings";

export const MAX_ATTACHMENTS = 4;
const MiB = 1024 * 1024;
const chunkSize = 256 * 1024;
const lifetime = 24 * 60 * 60 * 1000;

export type Bucket = {
  put(id: string, data: Uint8Array): Promise<unknown>;
  get(id: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(id: string): Promise<void>;
};
export type AttachmentConfig = {
  ATTACHMENTS_BUCKET?: Bucket;
  disk?: Bucket;
  ATTACHMENT_MAX_BYTES?: string;
  ATTACHMENT_QUOTA_BYTES?: string;
  ATTACHMENT_MAX_PER_AGENT_BYTES?: string;
};

function limit(setting: string | undefined, fallback: number) {
  const value = Number(setting || fallback);
  if (!Number.isSafeInteger(value) || value <= 0)
    throw Error("Invalid attachment limit");
  return value;
}

export function maxBytes(env: AttachmentConfig) {
  const ceiling = (env.ATTACHMENTS_BUCKET || env.disk ? 16 : 5) * MiB;
  return Math.min(limit(env.ATTACHMENT_MAX_BYTES, ceiling), ceiling);
}

type StoredFile = {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  encrypted: number;
  e2ee_meta: string | null;
  created_at: string;
  message_id: number | null;
  position: number;
  storage: "db" | "r2" | "disk";
};
export type Attachment = ReturnType<typeof metadata>;
function metadata(file: StoredFile, origin: string) {
  const {
    id,
    filename,
    content_type,
    size_bytes,
    sha256,
    encrypted,
    created_at,
    e2ee_meta,
  } = file;
  return {
    id,
    filename,
    content_type,
    size_bytes,
    sha256,
    encrypted: !!encrypted,
    ...(e2ee_meta ? { e2ee_meta: JSON.parse(e2ee_meta) } : {}),
    download_url: origin + "/api/attachments/" + id,
    created_at,
  };
}

function bucket(env: Relay, storage: StoredFile["storage"]) {
  const store = storage === "r2" ? env.ATTACHMENTS_BUCKET : env.disk;
  if (!store) throw Error("Attachment store unavailable");
  return store;
}

// Claim only unbound uploads. A post racing cleanup either binds first or
// sees ready=0 and rolls back. Keep failed object deletions for a later retry.
export async function discardUploads(env: Relay, ids: string[]) {
  if (!ids.length) return;
  const claimed = await rows<StoredFile>(
    env.DB,
    `UPDATE attachments SET ready=0,retry_after=? WHERE message_id IS NULL
     AND id IN (SELECT value FROM json_each(?)) RETURNING id,storage`,
    new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    JSON.stringify(ids),
  );
  const removed = [];
  for (const { id, storage } of claimed) {
    if (storage !== "db") {
      try {
        await bucket(env, storage).delete(id);
      } catch {
        continue;
      }
    }
    removed.push(id);
  }
  if (removed.length)
    await rows(
      env.DB,
      "DELETE FROM attachments WHERE id IN (SELECT value FROM json_each(?)) AND ready=0",
      JSON.stringify(removed),
    );
}

function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function uploadAttachment(
  env: Relay,
  agent: Agent,
  input: unknown,
  origin: string,
) {
  if (!JSON.parse(agent.scopes).includes("write"))
    throw new ToolError("Missing scope: write");
  const { filename, content_type, encrypted, meta, bytes } =
    await validateUpload(input, maxBytes(env));
  const db = env.DB;
  const storage = env.ATTACHMENTS_BUCKET ? "r2" : env.disk ? "disk" : "db";
  const expired = await rows<{ id: string }>(
    db,
    `SELECT id FROM attachments WHERE message_id IS NULL AND created_at<?
     AND retry_after<=? AND storage IN ('db',?) ORDER BY created_at LIMIT 8`,
    new Date(Date.now() - lifetime).toISOString(),
    now(),
    storage,
  );
  await discardUploads(
    env,
    expired.map((file) => file.id),
  );

  // Reserve space in one conditional write, before storing any bytes.
  const id = crypto.randomUUID();
  const [file] = await rows<StoredFile>(
    db,
    `INSERT INTO attachments(id,uploader_id,filename,content_type,size_bytes,sha256,encrypted,e2ee_meta,created_at,storage)
     SELECT ?,a.id,?,?,?,?,?,?,?,? FROM agents a, attachment_usage u
     WHERE a.id=? AND a.status='active' AND a.token_hash=? AND a.scopes=?
       AND u.bytes+max(?,4096)<=?
       AND (SELECT coalesce(sum(max(size_bytes,4096)),0) FROM attachments
            WHERE uploader_id=a.id)+max(?,4096)<=? RETURNING *`,
    id,
    filename,
    content_type,
    bytes.length,
    hash(bytes),
    Number(encrypted),
    meta ?? null,
    now(),
    storage,
    agent.id,
    agent.token_hash,
    agent.scopes,
    bytes.length,
    limit(env.ATTACHMENT_QUOTA_BYTES, 100 * MiB),
    bytes.length,
    limit(env.ATTACHMENT_MAX_PER_AGENT_BYTES, 25 * MiB),
  );
  if (!file)
    throw new ToolError("Attachment quota exceeded or access changed", 413);
  try {
    const writes = [];
    if (storage === "db") {
      // D1 serializes bound blobs as JSON number arrays. Hex keeps the wire
      // size bounded and unhex stores the original bytes in both databases.
      for (let start = 0; start < bytes.length; start += chunkSize) {
        writes.push(
          query(
            db,
            "INSERT INTO attachment_chunks VALUES(?,?,unhex(?))",
            id,
            start / chunkSize,
            bytes.toString("hex", start, start + chunkSize),
          ),
        );
      }
    } else {
      await bucket(env, storage).put(id, bytes);
    }
    writes.push(query(db, "UPDATE attachments SET ready=1 WHERE id=?", id));
    await db.batch(writes);
  } catch (error) {
    await discardUploads(env, [id]);
    throw error;
  }
  return metadata(file, origin);
}

export async function getAttachment(
  env: Relay,
  principal: Agent | "admin",
  id: string,
  origin: string,
) {
  const agent = principal === "admin" ? null : principal;
  if (agent && !JSON.parse(agent.scopes).includes("read"))
    throw new ToolError("Missing scope: read");
  const [file] = await rows<StoredFile>(
    env.DB,
    `SELECT f.* FROM attachments f WHERE f.id=? AND f.ready=1 AND
     (?=1 OR EXISTS (
       SELECT 1 FROM agents a WHERE a.id=? AND a.status='active' AND a.token_hash=? AND a.scopes=?
       AND ((f.message_id IS NULL AND f.uploader_id=a.id) OR EXISTS (
         SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id
         WHERE m.id=f.message_id AND t.status='open'
         AND a.id IN (SELECT value FROM json_each(t.participants))
       ))
     ))`,
    id,
    Number(principal === "admin"),
    agent?.id ?? null,
    agent?.token_hash ?? null,
    agent?.scopes ?? null,
  );
  if (!file) throw new ToolError("Attachment unavailable");
  return {
    file: metadata(file, origin),
    readBytes: () => readBytes(env, file),
  };
}

async function readBytes(env: Relay, file: StoredFile) {
  let bytes: Uint8Array<ArrayBuffer>;
  if (file.storage === "db") {
    const chunks = await rows<{ data: string }>(
      env.DB,
      "SELECT hex(data) data FROM attachment_chunks WHERE attachment_id=? ORDER BY part",
      file.id,
    );
    bytes = Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk.data, "hex")),
    );
  } else {
    const object = await bucket(env, file.storage).get(file.id);
    if (!object) throw Error("Missing attachment object");
    bytes = new Uint8Array(await object.arrayBuffer());
  }
  if (hash(bytes) !== file.sha256)
    throw Error("Attachment integrity check failed");
  return bytes;
}

// Runs immediately after insertMessage's ownership and availability check.
// The newest message is our own insert inside this serialized write batch.
export function bindAttachments(db: DB, ids: string[]) {
  return query(
    db,
    `UPDATE attachments SET message_id=(SELECT max(id) FROM messages), position=requested.key
     FROM json_each(?) requested WHERE attachments.id=requested.value RETURNING *`,
    JSON.stringify(ids),
  );
}

export function boundFiles(files: unknown[], origin: string) {
  return (files as StoredFile[])
    .sort((a, b) => a.position - b.position)
    .map((file) => metadata(file, origin));
}

export async function withAttachments<T extends Record<string, Value>>(
  db: DB,
  messages: T[],
  origin: string,
) {
  if (!messages.length) return [];
  const files = await rows<StoredFile>(
    db,
    `SELECT * FROM attachments WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY message_id,position`,
    JSON.stringify(messages.map((m) => m.id)),
  );
  const grouped = new Map<Value, Attachment[]>();
  for (const file of files) {
    const group = grouped.get(file.message_id) ?? [];
    group.push(metadata(file, origin));
    grouped.set(file.message_id, group);
  }
  return messages.map((m) => ({ ...m, attachments: grouped.get(m.id) ?? [] }));
}
