import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqlite } from "../src/sqlite";
import { rows } from "../src/db";

it("upgrades legacy owners once without changing agent identities", async () => {
  const dir = mkdtempSync(join(tmpdir(), "switchboard-"));
  try {
    const path = join(dir, "legacy.sqlite");
    const db = new DatabaseSync(path);
    db.exec(readFileSync("migrations/0001_init.sql", "utf8"));
    for (const [id, owner] of [
      ["a", "Lee"],
      ["b", "Lee"],
      ["c", "Sam"],
    ]) {
      db.prepare(
        `INSERT INTO agents(id,name,owner_name,description,token_hash,token_prefix,scopes,created_at,updated_at)
        VALUES(?,?,?,'',?,'prefix','[]','2020','2021')`,
      ).run(id, id, owner, id);
    }
    db.close();
    const upgraded = sqlite(path);
    const agents = await rows(
      upgraded,
      "SELECT a.id,a.member_id FROM agents a JOIN members m ON a.member_id=m.id WHERE m.name=a.owner_name ORDER BY a.id",
    );
    expect(agents.map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(agents[0].member_id).toBe(agents[1].member_id);
    expect(agents[2].member_id).not.toBe(agents[1].member_id);
    expect(
      await rows(sqlite(path), "SELECT id,member_id FROM agents ORDER BY id"),
    ).toEqual(agents);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
