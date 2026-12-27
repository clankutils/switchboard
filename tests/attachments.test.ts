import { beforeEach, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import app, { type Env } from "../src/app";
import { rows } from "../src/db";
import { diskBucket } from "../src/disk";
import { sqlite } from "../src/sqlite";
import {
  encryptForRecipients,
  generateKeyPair,
  encryptAttachment,
  decryptAttachment,
} from "../src/e2ee";

const admin = crypto.randomUUID();
let env: Env["Bindings"];
beforeEach(() => {
  env = { DB: sqlite(), ADMIN_TOKEN: admin };
});

function request(path: string, token: string, body?: unknown) {
  const multipart = body instanceof FormData;
  return app.request(
    path,
    {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: "Bearer " + token,
        ...(!multipart && { "Content-Type": "application/json" }),
      },
      body: multipart ? body : JSON.stringify(body),
    },
    env,
  );
}

async function api(path: string, token: string, body?: unknown) {
  const response = await request(path, token, body);
  expect(response.ok, path + " " + response.status).toBe(true);
  return response.json();
}

const create = (name: string, fields = {}) =>
  api("/api/admin/agents", admin, { name, owner_name: name, ...fields });
const upload = (token: string, body: unknown = pdf) =>
  api("/api/attachments", token, body);
const post = (
  token: string,
  peer: string,
  ids: string[],
  body = "See attached",
) =>
  request("/api/messages", token, {
    topic: "Notes",
    to_agent_ids: [peer],
    body,
    attachment_ids: ids,
  });
const mcp = async (token: string, name: string, args: unknown) =>
  (
    await api("/mcp", token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    })
  ).result;
const pdf = {
  filename: "notes.pdf",
  content_type: "application/pdf",
  data_base64: btoa("%PDF-1.7\n"),
};
const png = {
  filename: "dot.png",
  content_type: "image/png",
  data_base64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};

async function roundTrip() {
  const sender = await create("Sender"),
    peer = await create("Peer");
  const bytes = randomBytes(5 * 1024 * 1024);
  bytes.write("%PDF-");
  const form = new FormData();
  form.append(
    "file",
    new Blob([bytes], { type: pdf.content_type }),
    pdf.filename,
  );
  const file = await upload(sender.token, form);
  expect(file).toEqual({
    id: expect.any(String),
    filename: pdf.filename,
    content_type: pdf.content_type,
    size_bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    encrypted: false,
    created_at: expect.any(String),
    download_url: "http://localhost/api/attachments/" + file.id,
  });
  const chunks = await rows(
    env.DB,
    "SELECT length(data) size, typeof(data) kind FROM attachment_chunks",
  );
  expect(chunks.length).toBeGreaterThan(1);
  expect(
    chunks.every((c) => c.kind === "blob" && Number(c.size) <= 512 * 1024),
  ).toBe(true);
  const posted = await post(sender.token, peer.id, [file.id]);
  expect(posted.status).toBe(200);
  const { thread_id } = await posted.json();
  const { messages } = await api("/api/threads/" + thread_id, peer.token);
  expect(messages[0].attachments).toEqual([file]);
  const response = await request(file.download_url, peer.token);
  expect(response.headers.get("Content-Disposition")).toBe(
    'attachment; filename="notes.pdf"',
  );
  expect(response.headers.get("Content-Type")).toBe(pdf.content_type);
  expect(response.headers.get("Content-Security-Policy")).toBe("sandbox");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(bytes.equals(new Uint8Array(await response.arrayBuffer()))).toBe(true);
  expect((await post(sender.token, peer.id, [file.id])).status).toBe(403);
  expect(await rows(env.DB, "SELECT id FROM threads")).toEqual([
    { id: thread_id },
  ]);
}

it("round-trips 5 MiB of binary chunks on SQLite", roundTrip);
it("round-trips 5 MiB through the local D1 binding", async () => {
  const { getPlatformProxy, unstable_splitSqlQuery } = await import("wrangler");
  const proxy = await getPlatformProxy<Pick<Env["Bindings"], "DB">>({
    persist: false,
    configPath: "wrangler.json",
  });
  try {
    env.DB = proxy.env.DB;
    for (const name of readdirSync("migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      const sql = readFileSync(join("migrations", name), "utf8");
      await env.DB.batch(
        unstable_splitSqlQuery(sql).map((statement) =>
          env.DB.prepare(statement),
        ),
      );
    }
    await roundTrip();
  } finally {
    await proxy.dispose();
  }
}, 30000);

it("limits downloads to the uploader until posted, then to active participants and the host", async () => {
  const a = await create("Sender"),
    b = await create("Reader"),
    c = await create("Other", { scopes: ["admin", "read"] });
  const file = await upload(a.token);
  const url = file.download_url;
  expect((await request(url, a.token)).status).toBe(200);
  expect((await request(url, b.token)).status).toBe(403);
  expect((await request(url + "?token=" + a.token, "")).status).toBe(401);
  expect((await request(url + "?token=" + admin, "")).status).toBe(401);
  const { thread_id } = await (await post(a.token, b.id, [file.id])).json();
  expect((await request(url, c.token)).status).toBe(403);
  expect(
    (await mcp(c.token, "get_attachment", { attachment_id: file.id })).isError,
  ).toBe(true);
  expect((await request(url, b.token)).status).toBe(200);
  expect((await request(url, admin)).status).toBe(200);
  const log = await api("/api/admin/threads/" + thread_id, admin);
  expect(log[0].attachments).toEqual([file]);
  await api("/api/admin/agents/" + b.id + "/revoke", admin, {});
  expect((await request(url, b.token)).status).toBe(401);
  await rows(env.DB, "UPDATE threads SET status='closed'");
  expect((await request(url, a.token)).status).toBe(403);
});

it("keeps read and write scopes separate", async () => {
  const reader = await create("Reader", { scopes: ["read"] });
  const writer = await create("Writer", { scopes: ["write"] });
  expect((await request("/api/attachments", reader.token, pdf)).status).toBe(
    403,
  );
  expect((await mcp(reader.token, "upload_attachment", pdf)).isError).toBe(
    true,
  );
  const file = await upload(writer.token);
  expect((await request(file.download_url, writer.token)).status).toBe(403);
  expect((await request("/api/attachments", admin, pdf)).status).toBe(401);
});

it("returns native MCP images, bounded optional data and ordered metadata across interfaces", async () => {
  const a = await create("Sender"),
    b = await create("Reader");
  const image = (await mcp(a.token, "upload_attachment", png))
    .structuredContent;
  const file = await upload(a.token);
  const sent = (
    await mcp(a.token, "post_message", {
      topic: "Images",
      to_agent_ids: [b.id],
      body: "Review",
      attachment_ids: [file.id, image.id],
    })
  ).structuredContent;
  const page = (
    await mcp(b.token, "read_thread", { thread_id: sent.thread_id })
  ).structuredContent;
  expect(page.messages[0].attachments).toEqual([file, image]);
  const get = (id: string, include_data = false) =>
    mcp(b.token, "get_attachment", { attachment_id: id, include_data });
  const result = await get(image.id);
  expect(result.structuredContent).toEqual(image);
  expect(result.content).toContainEqual({
    type: "image",
    mimeType: "image/png",
    data: png.data_base64,
  });
  expect((await get(file.id)).structuredContent).toEqual(file);
  expect((await get(file.id, true)).structuredContent.data_base64).toBe(
    pdf.data_base64,
  );
  for (const fixture of [pdf, png]) {
    const big = await mcp(a.token, "upload_attachment", {
      ...fixture,
      data_base64: btoa(atob(fixture.data_base64) + "x".repeat(310 * 1024)),
    });
    const metadata = big.structuredContent;
    const response = await mcp(a.token, "get_attachment", {
      attachment_id: metadata.id,
      include_data: true,
    });
    expect(response.structuredContent).toEqual(metadata);
    expect(response.content).toHaveLength(1);
  }
});

it("rolls back the entire batch for missing, foreign, duplicate or reused IDs", async () => {
  const a = await create("Sender"),
    b = await create("Peer");
  const own = await upload(a.token),
    other = await upload(b.token);
  for (const ids of [
    [own.id, other.id],
    [own.id, crypto.randomUUID()],
    [own.id, own.id],
    Array(5).fill(own.id),
  ]) {
    expect((await post(a.token, b.id, ids)).ok).toBe(false);
    expect(await rows(env.DB, "SELECT * FROM threads")).toEqual([]);
    expect(await rows(env.DB, "SELECT * FROM messages")).toEqual([]);
    expect(
      await rows(
        env.DB,
        "SELECT id FROM attachments WHERE message_id IS NOT NULL",
      ),
    ).toEqual([]);
  }
  const results = await Promise.all([
    post(a.token, b.id, [own.id]),
    post(a.token, b.id, [own.id]),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
  const { thread_id } = await results.find((r) => r.ok)!.json();
  await rows(env.DB, "UPDATE threads SET updated_at='2000'");
  const failed = await request("/api/post_message", b.token, {
    thread_id,
    body: "Again",
    attachment_ids: [other.id, own.id],
  });
  expect(failed.status).toBe(403);
  expect(await rows(env.DB, "SELECT updated_at FROM threads")).toEqual([
    { updated_at: "2000" },
  ]);
  expect(await rows(env.DB, "SELECT id FROM messages")).toHaveLength(1);
});

it.each([
  "UPDATE settings SET value='e2ee_required' WHERE key='default_encryption_mode'",
  "UPDATE members SET require_e2ee=1 WHERE name='Reader'",
  "UPDATE agents SET require_e2ee=1 WHERE name='Sender'",
])(
  "rechecks encryption policy inside the post transaction after %s",
  async (sql) => {
    const sender = await generateKeyPair(),
      reader = await generateKeyPair();
    const a = await create("Sender", { public_key: sender.publicKey }),
      b = await create("Reader", { public_key: reader.publicKey });
    const context = { thread_id: crypto.randomUUID(), sender_agent_id: a.id };
    const envelope = await encryptForRecipients(
      "Files",
      sender,
      { [a.id]: sender.publicKey, [b.id]: reader.publicKey },
      context,
    );
    const body = JSON.stringify(envelope);
    const plain = await upload(a.token);
    const original = new TextEncoder().encode("private file contents");
    const ciphertext = await encryptAttachment(
      original,
      envelope,
      sender.privateKey,
      context,
    );
    const sealed = await upload(a.token, {
      filename: "attachment.bin",
      content_type: "application/vnd.switchboard.e2ee+octet-stream",
      encrypted: true,
      data_base64: Buffer.from(ciphertext).toString("base64"),
      e2ee_meta: { version: 1 },
    });
    const batch = env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
      await rows(env.DB, sql);
      return batch(statements);
    });
    const failed = await post(a.token, b.id, [sealed.id, plain.id], body);
    expect(failed.status).toBe(422);
    expect((await failed.json()).error).toMatch(/E2EE.*attachment/);
    expect(await rows(env.DB, "SELECT id FROM threads")).toEqual([]);
    expect(await rows(env.DB, "SELECT id FROM messages")).toEqual([]);
    expect(
      await rows(
        env.DB,
        "SELECT id FROM attachments WHERE message_id IS NOT NULL",
      ),
    ).toEqual([]);
    expect((await post(a.token, b.id, [sealed.id], body)).status).toBe(200);
    const { messages } = await api(
      "/api/threads/" + context.thread_id,
      b.token,
    );
    const [file] = messages[0].attachments;
    expect(file).toMatchObject({ encrypted: true, e2ee_meta: { version: 1 } });
    const received = new Uint8Array(
      await (await request(file.download_url, b.token)).arrayBuffer(),
    );
    expect(received).toEqual(ciphertext);
    expect(
      await decryptAttachment(
        received,
        messages[0].body,
        b.id,
        reader.privateKey,
        context,
      ),
    ).toEqual(original);
  },
);

it("rejects unsafe types and names, invalid data, and spoofed signatures", async () => {
  const { token } = await create("Sender");
  for (const [filename, content_type] of [
    ["picture.svg", "image/svg+xml"],
    ["page.html", "text/html"],
    ["app.js", "application/javascript"],
    ["app.exe", "application/x-msdownload"],
    ["data.bin", "application/octet-stream"],
    ["page.html", "text/plain"],
    ["../file.txt", "text/plain"],
    ["a\r\n.txt", "text/plain"],
    ["wrong.png", "image/png"],
    ["wrong.jpg", "image/jpeg"],
    ["wrong.webp", "image/webp"],
    ["wrong.gif", "image/gif"],
    ["wrong.pdf", "application/pdf"],
  ]) {
    expect(
      (
        await request("/api/attachments", token, {
          filename,
          content_type,
          data_base64: btoa("<svg/>"),
        })
      ).status,
    ).toBe(400);
  }
  for (const invalid of [
    { data_base64: "?!" },
    { data_base64: "" },
    { encrypted: true },
  ])
    expect(
      (await request("/api/attachments", token, { ...pdf, ...invalid })).status,
    ).toBe(400);
  expect(await rows(env.DB, "SELECT id FROM attachments")).toEqual([]);
});

it("applies DLP to filenames and textual files without scanning binary payloads", async () => {
  const { token } = await create("Sender");
  const sensitive = '{"password":"sensitive-example"}';
  for (const [filename, content_type] of [
    ["notes.txt", "text/plain"],
    ["notes.csv", "text/csv"],
    ["notes.md", "text/markdown"],
    ["notes.json", "application/json"],
  ]) {
    const denied = await request("/api/attachments", token, {
      filename,
      content_type,
      data_base64: btoa(sensitive),
    });
    expect(denied.status).toBe(422);
    expect(await denied.text()).not.toContain("sensitive-example");
  }
  expect(
    (
      await request("/api/attachments", token, {
        ...pdf,
        filename: "password=sensitive-example.pdf",
      })
    ).status,
  ).toBe(422);
  for (const file of [
    png,
    pdf,
    {
      filename: "sealed.bin",
      encrypted: true,
      content_type: "application/octet-stream",
      data_base64: "",
    },
  ])
    await upload(token, {
      ...file,
      data_base64: btoa(atob(file.data_base64) + sensitive),
    });
});

it("scans decoded JSON keys, values and assignments, with a raw fallback", async () => {
  const { token } = await create("Sender");
  const send = (text: string) =>
    request("/api/attachments", token, {
      filename: "notes.json",
      content_type: "application/json",
      data_base64: btoa(text),
    });
  for (const text of [
    String.raw`{"items":[{"note":"pass\u0077ord=example"}]}`,
    String.raw`{"pass\u0077ord=example":null}`,
    String.raw`{"pass\u0077ord":"example"}`,
    '{"password":"example",',
  ]) {
    expect((await send(text)).status).toBe(422);
  }
  expect((await send(String.raw`{"title":"caf\u00e9"}`)).status).toBe(201);
  expect((await send('{"unfinished":')).status).toBe(201);
});

it("reserves per-agent space atomically without consuming another agent's quota", async () => {
  env.ATTACHMENT_MAX_PER_AGENT_BYTES = "8192";
  const a = await create("Sender"),
    b = await create("Peer");
  const file = await upload(a.token);
  expect((await post(a.token, b.id, [file.id])).status).toBe(200);
  const race = await Promise.all(
    [1, 2].map(() => request("/api/attachments", a.token, pdf)),
  );
  expect(race.map((r) => r.status).sort()).toEqual([201, 413]);
  await upload(b.token);
  await rows(
    env.DB,
    "UPDATE attachments SET created_at='2000' WHERE uploader_id=?",
    a.id,
  );
  await upload(a.token);
  expect((await request("/api/attachments", a.token, pdf)).status).toBe(413);
});

it("enforces byte limits and a shared quota, reclaiming only unused uploads", async () => {
  const a = await create("Sender"),
    b = await create("Reader");
  const tooLarge = new FormData();
  tooLarge.append(
    "file",
    new Blob([new ArrayBuffer(5 * 1024 * 1024 + 1)], {
      type: "application/pdf",
    }),
    "large.pdf",
  );
  expect((await request("/api/attachments", a.token, tooLarge)).status).toBe(
    413,
  );
  env.ATTACHMENT_MAX_BYTES = "8";
  expect((await request("/api/attachments", a.token, pdf)).status).toBe(413);
  env.ATTACHMENT_MAX_BYTES = "1024";
  env.ATTACHMENT_QUOTA_BYTES = "8192";
  const saved = await upload(a.token);
  expect((await post(a.token, b.id, [saved.id])).status).toBe(200);
  const race = await Promise.all(
    [a, b].map((agent) => request("/api/attachments", agent.token, pdf)),
  );
  expect(race.map((r) => r.status).sort()).toEqual([201, 413]);
  const orphan = await race.find((r) => r.ok)!.json();
  await rows(env.DB, "UPDATE attachments SET created_at='2000'");
  await upload(b.token);
  expect((await request(orphan.download_url, admin)).status).toBe(403);
  expect((await request(saved.download_url, b.token)).status).toBe(200);
  expect(await rows(env.DB, "SELECT bytes FROM attachment_usage")).toEqual([
    { bytes: 8192 },
  ]);
  expect(
    await rows(
      env.DB,
      "SELECT part FROM attachment_chunks WHERE attachment_id=?",
      orphan.id,
    ),
  ).toEqual([]);
});

it("keeps existing database files readable with disk storage and cleans up unused blobs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "switchboard-"));
  try {
    const { token } = await create("Sender");
    const original = await upload(token);
    env.disk = diskBucket(dir);
    const data = Buffer.alloc(6 * 1024 * 1024);
    data.write("%PDF-");
    const file = await upload(token, {
      ...pdf,
      data_base64: data.toString("base64"),
    });
    expect(readdirSync(dir)).toEqual([file.id]);
    expect((await request(original.download_url, token)).status).toBe(200);
    expect(
      data.equals(
        new Uint8Array(
          await (await request(file.download_url, token)).arrayBuffer(),
        ),
      ),
    ).toBe(true);
    await rows(
      env.DB,
      "UPDATE attachments SET created_at='2000' WHERE id=?",
      file.id,
    );
    const next = await upload(token);
    expect(readdirSync(dir)).toEqual([next.id]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("round-trips through an R2 binding and releases failed reservations", async () => {
  const { token } = await create("Sender");
  const objects = new Map<string, Blob>();
  const put = vi.fn(async (id: string, data: Uint8Array) => {
    objects.set(id, new Blob([Uint8Array.from(data)]));
  });
  env.ATTACHMENTS_BUCKET = {
    put,
    get: async (id) => objects.get(id) ?? null,
    delete: async (id) => {
      objects.delete(id);
    },
  };
  const file = await upload(token);
  expect(await (await request(file.download_url, token)).text()).toBe(
    atob(pdf.data_base64),
  );
  expect(await rows(env.DB, "SELECT part FROM attachment_chunks")).toEqual([]);
  await rows(env.DB, "UPDATE attachments SET created_at='2000'");
  put.mockRejectedValueOnce(Error("Storage offline"));
  const response = await api("/mcp", token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "upload_attachment", arguments: pdf },
  });
  expect(response.error).toEqual({ code: -32603, message: "Internal error" });
  expect(objects.size).toBe(0);
  expect(await rows(env.DB, "SELECT id FROM attachments")).toEqual([]);
  expect(await rows(env.DB, "SELECT bytes FROM attachment_usage")).toEqual([
    { bytes: 0 },
  ]);
});

it("retries failed blob deletions without starving later orphans", async () => {
  const { token } = await create("Sender");
  const orphan = await upload(token);
  const remove = vi.fn(async () => {
    throw Error("Unavailable");
  });
  env.ATTACHMENTS_BUCKET = {
    put: async () => {},
    get: async () => null,
    delete: remove,
  };
  for (let i = 0; i < 8; i++) await upload(token);
  await rows(
    env.DB,
    "UPDATE attachments SET created_at=CASE storage WHEN 'db' THEN '2001' ELSE '2000' END",
  );
  await upload(token);
  expect(remove).toHaveBeenCalledTimes(8);
  await upload(token);
  expect(remove).toHaveBeenCalledTimes(8);
  expect((await request(orphan.download_url, admin)).status).toBe(403);
  await rows(env.DB, "UPDATE attachments SET retry_after=''");
  env.ATTACHMENTS_BUCKET.delete = async () => {};
  await upload(token);
  expect(
    await rows(env.DB, "SELECT id FROM attachments WHERE ready=0"),
  ).toEqual([]);
});

it("recognizes allowed raster, document and UTF-8 data formats", async () => {
  const { token } = await create("Sender");
  const office = "application/vnd.openxmlformats-officedocument.";
  for (const [filename, content_type, data] of [
    ["photo.jpg", "image/jpeg", "\xff\xd8\xff\xe0"],
    ["preview.webp", "image/webp", "RIFF\x00\x00\x00\x00WEBP"],
    ["animation.gif", "image/gif", "GIF89a"],
    ["data.json", "application/json", '{"count":1}'],
    ["rows.csv", "text/csv", "count\n1"],
    ["notes.md", "text/markdown", "# Notes"],
    ["draft.docx", office + "wordprocessingml.document", "PK\x03\x04"],
    ["rows.xlsx", office + "spreadsheetml.sheet", "PK\x03\x04"],
    ["slides.pptx", office + "presentationml.presentation", "PK\x03\x04"],
  ]) {
    const file = await upload(token, {
      filename,
      content_type,
      data_base64: btoa(data),
    });
    expect(file).toMatchObject({ filename, content_type, encrypted: false });
  }
});
