import type { AttachmentConfig } from "./attachments";
import { z } from "zod";
import { now, rows, type DB } from "./db";

export const encryptionMode = z.enum([
  "plaintext",
  "e2ee_optional",
  "e2ee_required",
]);
export type EncryptionMode = z.infer<typeof encryptionMode>;
export type Relay = AttachmentConfig & {
  DB: DB;
  DEFAULT_ENCRYPTION_MODE?: string;
};

// Wrangler accepts a SQL string, so only interpolate the validated enum.
export function initialSettingsSql(mode?: string) {
  const value = encryptionMode.parse(mode || "plaintext");
  return `INSERT OR IGNORE INTO settings(key,value,updated_at)
    VALUES('default_encryption_mode','${value}',strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
}

export async function getEncryptionMode(env: Relay): Promise<EncryptionMode> {
  const read = async () => {
    const [setting] = await rows<{ value: EncryptionMode }>(
      env.DB,
      "SELECT value FROM settings WHERE key='default_encryption_mode'",
    );
    return setting?.value;
  };
  const current = await read();
  if (current) return current;
  // Direct Worker deployments can skip setup. If another request initialized
  // the row concurrently, use its value, including any admin override.
  await rows(env.DB, initialSettingsSql(env.DEFAULT_ENCRYPTION_MODE));
  return read();
}

export async function setEncryptionMode(db: DB, mode: EncryptionMode) {
  await rows(
    db,
    `INSERT INTO settings(key,value,updated_at) VALUES('default_encryption_mode',?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
    mode,
    now(),
  );
}
