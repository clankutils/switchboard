import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqlDatabase } from "./types";

export function migrationSql(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "..", "migrations", "0001_init.sql"),
    join(here, "..", "..", "migrations", "0001_init.sql"),
    join(process.cwd(), "migrations", "0001_init.sql"),
  ];
  for (const candidate of candidates) {
    try {
      return readFileSync(candidate, "utf8");
    } catch {
      // try next path
    }
  }
  throw new Error("Could not find migrations/0001_init.sql");
}

export async function applyMigrations(db: SqlDatabase, sql = migrationSql()): Promise<void> {
  await db.exec(sql);
}
