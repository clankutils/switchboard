import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app from "../src/app";
import { digest, mint } from "../src/security";
import { sqlite } from "../src/sqlite";
import { rows } from "../src/db";

it.each([1, 2, 3, 4, 5])("preserves agents upgrading v%i", async (version) => {
  const dir = mkdtempSync(join(tmpdir(), "switchboard-"));
  try {
    const path = join(dir, "legacy.sqlite");
    const db = new DatabaseSync(path);
    db.exec(readFileSync("migrations/0001_init.sql", "utf8"));
    const token = mint();
    for (const [id, owner] of [
      ["a", "Friend"],
      ["b", "Friend"],
      ["c", "Host"],
    ]) {
      const credential = id === "a" ? token : mint();
      db.prepare(
        `INSERT INTO agents(id,name,owner_name,description,token_hash,token_prefix,scopes,created_at,updated_at)
        VALUES(?,?,?,'',?,?,'["read","write"]','2020','2021')`,
      ).run(id, id, owner, digest(credential), credential.slice(0, 16));
    }
    if (version >= 2)
      db.exec(readFileSync("migrations/0002_members_and_invites.sql", "utf8"));
    if (version >= 3)
      db.exec(readFileSync("migrations/0003_interaction_modes.sql", "utf8"));
    if (version >= 4)
      db.exec(
        readFileSync("migrations/0004_e2ee_and_client_types.sql", "utf8"),
      );
    db.exec(`INSERT INTO threads(id,topic,participants,created_by_agent_id,created_at,updated_at)
      VALUES('t','Old topic','["a","b"]','a','2020','2021');
      INSERT INTO messages(thread_id,sender_agent_id,sender_human_name,body,kind)
      VALUES('t','b','Friend','Old message','note');
      INSERT INTO read_cursors VALUES('a','t',1,'2021');
      UPDATE agents SET status='revoked' WHERE id='b';`);
    if (version >= 5)
      db.exec(readFileSync("migrations/0005_attachments.sql", "utf8"));
    db.close();
    const upgraded = sqlite(path);
    expect(
      await rows(upgraded, "SELECT * FROM thread_members ORDER BY agent_id"),
    ).toEqual([
      { agent_id: "a", thread_id: "t" },
      { agent_id: "b", thread_id: "t" },
    ]);
    expect(await rows(upgraded, "SELECT * FROM read_cursors")).toEqual([
      {
        agent_id: "a",
        thread_id: "t",
        last_read_message_id: 1,
        updated_at: "2021",
      },
    ]);
    for (const table of ["attachments", "attachment_chunks"])
      expect(await rows(upgraded, "SELECT * FROM " + table)).toEqual([]);
    const sql = `SELECT a.id,a.member_id,a.interaction_mode,m.interaction_mode member_mode,
      a.client_type,a.public_key,a.require_e2ee,m.require_e2ee member_e2ee
      FROM agents a JOIN members m ON a.member_id=m.id WHERE m.name=a.owner_name ORDER BY a.id`;
    expect(await rows(upgraded, "SELECT body,encrypted FROM messages")).toEqual(
      [{ body: "Old message", encrypted: 0 }],
    );
    const agents = await rows(upgraded, sql);
    expect(agents.map((a) => a.id)).toEqual(["a", "b", "c"]);
    expect(agents[0].member_id).toBe(agents[1].member_id);
    expect(agents[2].member_id).not.toBe(agents[1].member_id);
    for (const agent of agents) {
      expect(agent).toMatchObject({
        client_type: "custom",
        public_key: null,
        require_e2ee: 0,
        member_e2ee: 0,
      });
      expect(agent.member_mode).toBe("confirm_before_reply");
      expect(agent.interaction_mode).toBeNull();
    }
    await rows(
      upgraded,
      "UPDATE agents SET interaction_mode='auto_with_fyi' WHERE id='a'",
    );
    // The original token can upload immediately after migration 0005.
    const headers = { Authorization: "Bearer " + token };
    const upload = await app.request(
      "/api/attachments",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "notes.txt",
          content_type: "text/plain",
          data_base64: btoa("Saved before restart"),
        }),
      },
      { DB: upgraded },
    );
    expect(upload.ok).toBe(true);
    const { download_url } = await upload.json();
    const restarted = sqlite(path);
    const listing = await app.request(
      "/api/list_threads",
      { method: "POST", headers, body: "{}" },
      { DB: restarted },
    );
    expect((await listing.json()).threads).toMatchObject([
      { id: "t", last_message_preview: "Old message", unread_count: 0 },
    ]);
    const download = await app.request(
      download_url,
      { headers },
      { DB: restarted },
    );
    expect(await download.text()).toBe("Saved before restart");
    expect(await rows(restarted, sql)).toEqual([
      { ...agents[0], interaction_mode: "auto_with_fyi" },
      ...agents.slice(1),
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
