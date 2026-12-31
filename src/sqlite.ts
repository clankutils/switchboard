import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import type { DB, Statement, Value } from "./db";
export function sqlite(file = ":memory:"): DB {
  const db = new DatabaseSync(file);
  const hasAgentColumn = (name: string) =>
    db
      .prepare("SELECT 1 FROM pragma_table_info('agents') WHERE name=?")
      .get(name);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(readFileSync("migrations/0001_init.sql", "utf8"));
    if (!hasAgentColumn("member_id"))
      db.exec(readFileSync("migrations/0002_members_and_invites.sql", "utf8"));
    if (!hasAgentColumn("interaction_mode"))
      db.exec(readFileSync("migrations/0003_interaction_modes.sql", "utf8"));
    if (!hasAgentColumn("client_type"))
      db.exec(
        readFileSync("migrations/0004_e2ee_and_client_types.sql", "utf8"),
      );
    db.exec(readFileSync("migrations/0005_attachments.sql", "utf8"));
    if (
      !db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='thread_members'",
        )
        .get()
    )
      db.exec(readFileSync("migrations/0006_thread_members.sql", "utf8"));
    db.exec(readFileSync("migrations/0007_admin_auth.sql", "utf8"));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  type Local = Statement & { execute: () => { results: unknown[] } };
  function prepare(sql: string, params: Value[] = []): Local {
    const execute = () => ({ results: db.prepare(sql).all(...params) });
    return {
      execute,
      bind: (...values) => prepare(sql, values),
      async all() {
        return execute();
      },
    };
  }
  // Execute the whole batch synchronously so requests cannot interleave.
  return {
    prepare,
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = statements.map((s) => (s as Local).execute());
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
