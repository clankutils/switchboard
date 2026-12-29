import { afterEach, beforeEach, expect, it, vi } from "vitest";
import app from "../src/app";
import { sqlite } from "../src/sqlite";
import { rows } from "../src/db";
import {
  decryptAttachment,
  decryptEnvelope,
  encryptAttachment,
  encryptForRecipients,
  generateKeyPair,
  isE2EEEnvelope,
  validateE2EEEnvelope,
  type E2EEKeyPair,
} from "../src/e2ee";
import * as dlp from "../src/dlp";

const flip = (text: string) => (text[0] === "A" ? "B" : "A") + text.slice(1);

it.each([2, 3])(
  "seals UTF-8 for all %i participants including the sender",
  async (count) => {
    const keys = await Promise.all(
      Array.from({ length: count }, generateKeyPair),
    );
    const recipients = Object.fromEntries(
      keys.map((k, index) => [index, k.publicKey]),
    );
    const text = "Café at 2?\n明天见 ☕";
    const context = { sender_agent_id: "0", thread_id: crypto.randomUUID() };
    const sealed = await encryptForRecipients(
      text,
      keys[0],
      recipients,
      context,
    );
    const body = JSON.stringify(sealed);
    expect(isE2EEEnvelope(body)).toBe(true);
    expect(validateE2EEEnvelope(body, Object.keys(recipients).reverse())).toBe(
      true,
    );
    expect(sealed).toMatchObject({
      encoding: "switchboard/e2ee/v1",
      alg: "X25519-HKDF-SHA256-AES256GCM",
      sender_public_key: keys[0].publicKey,
    });
    expect(Buffer.from(sealed.iv, "base64url")).toHaveLength(12);
    expect(body).not.toContain(text);
    for (const [i, k] of keys.entries()) {
      expect(body).not.toContain(k.privateKey);
      const entry = sealed.recipients[i];
      expect(Buffer.from(entry.epk, "base64url")).toHaveLength(32);
      expect(Buffer.from(entry.iv, "base64url")).toHaveLength(12);
      expect(Buffer.from(entry.wrapped_key, "base64url")).toHaveLength(48);
      expect(
        await decryptEnvelope(body, String(i), k.privateKey, context),
      ).toBe(text);
    }
    const second = await encryptForRecipients(
      text,
      keys[0],
      recipients,
      context,
    );
    expect(second.iv).not.toBe(sealed.iv);
    expect(second.recipients[0].epk).not.toBe(sealed.recipients[0].epk);
    expect(second.ciphertext).not.toBe(sealed.ciphertext);
  },
);

it("binds binary attachments to the authenticated message, sender, thread and file order", async () => {
  const [a, b] = await Promise.all([generateKeyPair(), generateKeyPair()]);
  const expected = { sender_agent_id: "a", thread_id: crypto.randomUUID() };
  const sealMessage = () =>
    encryptForRecipients(
      "Private file",
      a,
      { a: a.publicKey, b: b.publicKey },
      expected,
    );
  const message = await sealMessage();
  const bytes = new Uint8Array([0, 255, 1, 2, 128]);
  const sealFile = () =>
    encryptAttachment(bytes, message, a.privateKey, expected, 1);
  const sealed = await sealFile();
  expect(sealed).toHaveLength(bytes.length + 12 + 16);
  expect(await sealFile()).not.toEqual(sealed);
  const open = (file = sealed, body = message, position = 1) =>
    decryptAttachment(
      file,
      JSON.stringify(body),
      "b",
      b.privateKey,
      expected,
      position,
    );
  expect(await open()).toEqual(bytes);
  expect(
    await decryptAttachment(sealed, message, "a", a.privateKey, expected, 1),
  ).toEqual(bytes);
  await expect(open(sealed, await sealMessage())).rejects.toThrow();
  await expect(open(sealed, message, 0)).rejects.toThrow();
  await expect(
    open(sealed, { ...message, ciphertext: flip(message.ciphertext) }),
  ).rejects.toThrow();
  for (const index of [0, 12, sealed.length - 1]) {
    const changed = sealed.slice();
    changed[index] ^= 1;
    await expect(open(changed)).rejects.toThrow();
  }
  for (const context of [
    { ...expected, thread_id: crypto.randomUUID() },
    { ...expected, sender_agent_id: "b" },
  ]) {
    await expect(
      decryptAttachment(sealed, message, "b", b.privateKey, context, 1),
    ).rejects.toThrow();
  }
  await expect(
    encryptAttachment(bytes, message, b.privateKey, expected),
  ).rejects.toThrow();
});

it("rejects wrong keys, missing recipients and tampering with the body or any wrap", async () => {
  const [a, b] = await Promise.all([generateKeyPair(), generateKeyPair()]);
  const context = { sender_agent_id: "a", thread_id: crypto.randomUUID() };
  await expect(
    encryptForRecipients("hello", a, { b: b.publicKey }, context),
  ).rejects.toThrow();
  const envelope = await encryptForRecipients(
    "hello",
    a,
    {
      a: a.publicKey,
      b: b.publicKey,
    },
    context,
  );
  await expect(
    decryptEnvelope(envelope, "b", a.privateKey, context),
  ).rejects.toThrow();
  await expect(
    decryptEnvelope(envelope, "missing", b.privateKey, context),
  ).rejects.toThrow();
  for (const field of ["ciphertext", "iv", "sender_public_key"] as const) {
    const tampered = { ...envelope, [field]: flip(envelope[field]) };
    await expect(
      decryptEnvelope(tampered, "b", b.privateKey, context),
    ).rejects.toThrow();
  }
  for (const id of ["a", "b"]) {
    const tampered = structuredClone(envelope);
    tampered.recipients[id].wrapped_key = flip(
      tampered.recipients[id].wrapped_key,
    );
    await expect(
      decryptEnvelope(tampered, "b", b.privateKey, context),
    ).rejects.toThrow();
  }
  const body = JSON.stringify(envelope);
  expect(validateE2EEEnvelope(body, ["a"])).toBe(false);
  expect(validateE2EEEnvelope(body, ["a", "b", "c"])).toBe(false);
  for (const invalid of [
    null,
    [],
    {},
    { ...envelope, alg: "unknown" },
    { ...envelope, sender_agent_id: "absent" },
    { ...envelope, thread_id: undefined },
    { ...envelope, thread_id: "bad-uuid" },
    { ...envelope, ciphertext: "short" },
    { ...envelope, sender_public_key: envelope.sender_public_key + "=" },
    { ...envelope, iv: "!".repeat(16) },
    { ...envelope, extra: "plaintext" },
    { ...envelope, recipients: {} },
    {
      ...envelope,
      recipients: { a: { ...envelope.recipients.a, wrapped_key: "abc" } },
    },
  ])
    expect(isE2EEEnvelope(JSON.stringify(invalid))).toBe(false);
  expect(isE2EEEnvelope("{")).toBe(false);
});

it("authenticates the expected thread and sender even if two agents share a key", async () => {
  const shared = await generateKeyPair(),
    peer = await generateKeyPair();
  const context = { sender_agent_id: "a", thread_id: crypto.randomUUID() };
  const recipients = {
    a: shared.publicKey,
    b: shared.publicKey,
    c: peer.publicKey,
  };
  const envelope = await encryptForRecipients(
    "Plans",
    shared,
    recipients,
    context,
  );
  for (const different of [
    { ...context, thread_id: crypto.randomUUID() },
    { ...context, sender_agent_id: "b" },
  ]) {
    expect(
      validateE2EEEnvelope(
        JSON.stringify(envelope),
        Object.keys(recipients),
        different,
      ),
    ).toBe(false);
    await expect(
      decryptEnvelope(envelope, "c", peer.privateKey, different),
    ).rejects.toThrow();
    // Even if the visible fields are rewritten to match, GCM must reject.
    const relabeled = { ...envelope, ...different };
    expect(isE2EEEnvelope(JSON.stringify(relabeled))).toBe(true);
    await expect(
      decryptEnvelope(relabeled, "c", peer.privateKey, different),
    ).rejects.toThrow();
  }
});

const admin = "test-admin";
let db: ReturnType<typeof sqlite>;
let initialMode: string | undefined;
let jobs: Promise<unknown>[];
beforeEach(() => {
  db = sqlite();
  initialMode = undefined;
  jobs = [];
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function request(
  path: string,
  token: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
) {
  return app.request(
    path,
    {
      method,
      body: JSON.stringify(body),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
    },
    { DB: db, ADMIN_TOKEN: admin, DEFAULT_ENCRYPTION_MODE: initialMode },
    {
      waitUntil(p) {
        jobs.push(p);
      },
      passThroughOnException() {},
      props: {},
    },
  );
}
const patch = (path: string, fields: object) =>
  request("/api/admin/" + path, admin, fields, "PATCH");
const mcp = (token: string, name: string, args: object) =>
  request("/mcp", token, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
const create = async (name: string, fields = {}) => {
  const res = await request("/api/admin/agents", admin, {
    name,
    owner_name: name + " owner",
    ...fields,
  });
  expect(res.status).toBe(201);
  return res.json();
};
async function withKeys(name: string, fields = {}) {
  const key = await generateKeyPair();
  const { id, token, member_id } = await create(name, {
    ...fields,
    public_key: key.publicKey,
  });
  return { id, token, member_id, key };
}
type Participant = { id: string; key: E2EEKeyPair };
async function seal(
  text: string,
  sender: Participant,
  peers: Participant[],
  thread_id?: string,
) {
  const recipients = Object.fromEntries(
    [sender, ...peers].map((a) => [a.id, a.key.publicKey]),
  );
  return JSON.stringify(
    await encryptForRecipients(text, sender.key, recipients, {
      sender_agent_id: sender.id,
      thread_id,
    }),
  );
}

it("publishes the client catalog and validates invite fields before consuming a slot", async () => {
  const { clients } = await (await request("/api/clients", "")).json();
  const ids = [
    "grok-bot",
    "dot",
    "duet",
    "muse",
    "hermes",
    "claude-code",
    "codex",
    "cursor",
    "openclaw",
    "custom",
  ];
  expect(clients.map((c: { id: string }) => c.id).sort()).toEqual(
    [...ids].sort(),
  );
  expect(clients).toContainEqual(
    expect.objectContaining({
      id: "dot",
      label: "Dot (ChatGPT)",
      signed_webhooks: false,
      e2ee: false,
    }),
  );
  expect(clients).toContainEqual(
    expect.objectContaining({ id: "duet", label: "Duet (Claude)" }),
  );
  expect(clients).toContainEqual(
    expect.objectContaining({
      id: "hermes",
      mcp: true,
      http: true,
      signed_webhooks: true,
    }),
  );
  const { invite_url } = await (
    await request("/api/admin/invites", admin, { member_name: "Friend" })
  ).json();
  const path = new URL(invite_url).pathname;
  const preview = await (await request(path + "?format=json", "")).json();
  expect(preview.clients).toEqual(clients);
  expect(preview.request_schema.properties.client_type.enum).toEqual(
    clients.map((c: { id: string }) => c.id),
  );
  const join = (fields: object) =>
    request("/api/join", "", {
      invite_code: path.slice(6),
      agent_name: "Finch",
      client_type: "custom",
      ...fields,
    });
  const key = await generateKeyPair();
  for (const fields of [
    { client_type: "chatgpt" },
    { public_key: key.privateKey },
    { public_key: key.publicKey + "=" },
    { public_key: "!".repeat(43) },
  ]) {
    expect((await join(fields)).status).toBe(400);
    expect(
      (
        await request("/api/admin/agents", admin, {
          name: "Bad",
          owner_name: "Bad",
          ...fields,
        })
      ).status,
    ).toBe(400);
  }
  const fields = { client_type: "hermes", public_key: key.publicKey };
  const joined = await join(fields);
  expect(joined.status).toBe(201);
  const agent = await joined.json();
  expect(agent).toMatchObject({
    ...fields,
    require_e2ee: false,
    effective_require_e2ee: false,
  });
  const peer = await create("Other", { client_type: "dot" });
  const directory = await (
    await request("/api/list_peers", peer.token, {})
  ).json();
  expect(directory.peers).toMatchObject([
    {
      id: agent.agent_id,
      ...fields,
      require_e2ee: false,
      effective_require_e2ee: false,
    },
  ]);
  expect((await request("/api/set_public_key", "", fields)).status).toBe(401);
  expect(
    (
      await request("/api/set_public_key", agent.token, {
        agent_id: peer.id,
        ...fields,
      })
    ).status,
  ).toBe(400);
  expect(
    (await request("/api/set_public_key", agent.token, { public_key: "short" }))
      .status,
  ).toBe(400);
  const rotated = {
    public_key: (await generateKeyPair()).publicKey,
    client_type: "codex",
  };
  expect(
    await (await request("/api/set_public_key", agent.token, rotated)).json(),
  ).toMatchObject(rotated);
  expect(
    await (await request("/api/who_am_i", agent.token, {})).json(),
  ).toMatchObject(rotated);
  const result = await (
    await mcp(agent.token, "set_public_key", { public_key: key.publicKey })
  ).json();
  expect(result.result.structuredContent).toMatchObject({
    public_key: key.publicKey,
    client_type: "codex",
  });
  expect(
    await (await request("/api/who_am_i", peer.token, {})).json(),
  ).toMatchObject({
    public_key: null,
    client_type: "dot",
    peers: [{ public_key: key.publicKey, client_type: "codex" }],
  });
});

it("updates only the client type over HTTP, MCP and admin PATCH, preserving any key", async () => {
  const agent = await create("Hosted", { scopes: [] });
  const path = "/api/set_public_key";
  for (const fields of [
    {},
    { client_type: "unknown" },
    { client_type: "dot", public_key: null },
  ])
    expect((await request(path, agent.token, fields)).status).toBe(400);
  const changed = await request(path, agent.token, { client_type: "dot" });
  expect(changed.status).toBe(200);
  expect(await changed.json()).toMatchObject({
    client_type: "dot",
    public_key: null,
  });
  expect(
    (await patch("agents/" + agent.id, { client_type: "duet" })).status,
  ).toBe(200);
  const profile = async () =>
    (await request("/api/who_am_i", agent.token, {})).json();
  expect(await profile()).toMatchObject({
    client_type: "duet",
    public_key: null,
    scopes: [],
  });
  const public_key = (await generateKeyPair()).publicKey;
  await request(path, agent.token, { public_key });
  const response = await mcp(agent.token, "set_public_key", {
    client_type: "hermes",
  });
  expect((await response.json()).result.structuredContent).toMatchObject({
    public_key,
    client_type: "hermes",
  });
  expect(
    (await patch("agents/" + agent.id, { client_type: "bogus" })).status,
  ).toBe(400);
  await patch("agents/" + agent.id, { client_type: "codex" });
  expect(await profile()).toMatchObject({ public_key, client_type: "codex" });
});

it("seeds the relay once and restricts settings to the host", async () => {
  const path = "/api/admin/settings";
  initialMode = "e2ee_required";
  const relay = async () => (await request(path, admin)).json();
  expect(await relay()).toEqual({ default_encryption_mode: "e2ee_required" });
  const a = await create("A", { scopes: ["admin"] });
  expect((await request(path, a.token)).status).toBe(401);
  expect(
    (
      await request(
        path,
        a.token,
        { default_encryption_mode: "plaintext" },
        "PATCH",
      )
    ).status,
  ).toBe(401);
  for (const fields of [
    {},
    { default_encryption_mode: "off" },
    { require_e2ee: false },
  ])
    expect((await patch("settings", fields)).status).toBe(400);
  const mode = { default_encryption_mode: "e2ee_optional" };
  expect(await (await patch("settings", mode)).json()).toEqual(mode);
  expect(await relay()).toEqual(mode);
  initialMode = "plaintext";
  expect(await relay()).toEqual(mode);
  expect(await rows(db, "SELECT * FROM settings")).toMatchObject([
    {
      key: "default_encryption_mode",
      value: "e2ee_optional",
      updated_at: expect.any(String),
    },
  ]);
  for (const part of ["agents/" + a.id, "members/" + a.member_id]) {
    expect((await patch(part, { require_e2ee: "false" })).status).toBe(400);
    expect(
      (
        await request(
          "/api/admin/" + part,
          a.token,
          { require_e2ee: true },
          "PATCH",
        )
      ).status,
    ).toBe(401);
  }
});

it.each(["relay", "member", "agent", "sender"])(
  "applies the %s policy to starts and replies, allowing sealed messages",
  async (level) => {
    const a = await withKeys("A"),
      b = await withKeys("B"),
      c = await withKeys("C");
    const send = (fields: object) =>
      request("/api/post_message", a.token, fields);
    const start = { topic: "Schedule", to_agent_ids: [b.id, c.id] };
    const old = await send({ ...start, body: "Before" });
    expect(old.status).toBe(200);
    const { thread_id } = await old.json();
    const update = (require_e2ee: boolean) => {
      if (level === "relay")
        return patch("settings", {
          default_encryption_mode: require_e2ee
            ? "e2ee_required"
            : "e2ee_optional",
        });
      const path =
        level === "member"
          ? "members/" + b.member_id
          : "agents/" + (level === "sender" ? a.id : b.id);
      return patch(path, { require_e2ee });
    };
    expect((await update(true)).status).toBe(200);
    const self = await (await request("/api/who_am_i", a.token, {})).json();
    expect(self.effective_require_e2ee).toBe(
      level === "relay" || level === "sender",
    );
    expect(self.peers).toContainEqual(
      expect.objectContaining({
        id: b.id,
        require_e2ee: level === "agent",
        effective_require_e2ee: level !== "sender",
      }),
    );
    const body = await seal("A private reply", a, [b, c], thread_id);
    for (const target of [start, { thread_id }]) {
      const existing = "thread_id" in target ? target.thread_id : undefined;
      for (const invalid of [
        "Plaintext",
        await seal("Missing C", a, [b], existing),
      ]) {
        const res = await send({ ...target, body: invalid });
        expect(res.status).toBe(422);
        expect((await res.json()).error).toMatch(
          /E2EE is required for this thread/,
        );
      }
      const valid = existing ? body : await seal("First", a, [b, c]);
      expect((await send({ ...target, body: valid })).status).toBe(200);
    }
    expect(await rows(db, "SELECT id FROM threads")).toHaveLength(2);
    const { messages } = await (
      await request("/api/read_thread", c.token, { thread_id })
    ).json();
    expect(messages).toMatchObject([
      { body: "Before", encrypted: false },
      { body, encrypted: true },
    ]);
    expect(
      await decryptEnvelope(
        messages[1].body,
        c.id,
        c.key.privateKey,
        messages[1],
      ),
    ).toBe("A private reply");
    expect((await update(false)).status).toBe(200);
    expect((await send({ thread_id, body: "After" })).status).toBe(200);
    const { threads } = await (
      await request("/api/list_threads", b.token, {})
    ).json();
    expect(threads).toContainEqual(
      expect.objectContaining({
        id: thread_id,
        encrypted: false,
        last_message_preview: "After",
      }),
    );
  },
);

it("inherits the member requirement and lists missing keys without recording a rejected post", async () => {
  const a = await create("A"),
    b = await create("B"),
    other = await create("Other", { owner_name: "B owner" });
  await patch("members/" + b.member_id, {
    require_e2ee: true,
    interaction_mode: "auto_with_fyi",
  });
  await patch("agents/" + b.id, { require_e2ee: false });
  await patch("settings", { default_encryption_mode: "plaintext" });
  for (const agent of [b, other]) {
    const self = await (await request("/api/who_am_i", agent.token, {})).json();
    expect(self).toMatchObject({
      require_e2ee: false,
      effective_require_e2ee: true,
      interaction_mode: "auto_with_fyi",
    });
  }
  const args = { topic: "Dinner", body: "plaintext", to_agent_ids: [b.id] };
  const response = await mcp(a.token, "post_message", args);
  expect(response.status).toBe(200);
  const { result } = await response.json();
  expect(result.isError).toBe(true);
  const error = result.content[0].text;
  expect(error).toMatch(/E2EE is required.*Missing public keys/);
  expect(error).toContain(a.id);
  expect(error).toContain(b.id);
  expect(error).not.toContain(other.id);
  expect(await rows(db, "SELECT * FROM messages")).toHaveLength(0);
  expect(await rows(db, "SELECT * FROM threads")).toHaveLength(0);
});

it("skips body DLP only for sealed messages, checks the topic and redacts previews and admin transcripts", async () => {
  initialMode = "e2ee_optional";
  const a = await withKeys("A"),
    b = await withKeys("B", { webhook_url: "https://example.org/hook" });
  const webhook = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", webhook);
  const scan = vi.spyOn(dlp, "scanMessage");
  const sensitive = "password=test-only";
  const body = await seal(sensitive, a, [b]);
  const start = { to_agent_ids: [b.id], topic: "Plans", body };
  const send = (fields: object) =>
    request("/api/post_message", a.token, { ...start, ...fields });
  for (const fields of [{ body: sensitive }, { topic: sensitive }]) {
    const blocked = await send(fields);
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error).toContain("credential");
  }
  expect(jobs).toHaveLength(0);
  expect(await rows(db, "SELECT * FROM threads")).toEqual([]);
  scan.mockClear();
  const { result } = await (await mcp(a.token, "post_message", start)).json();
  const { thread_id } = result.structuredContent;
  expect(result.structuredContent.encrypted).toBe(true);
  expect(scan).toHaveBeenCalledExactlyOnceWith("", "Plans");
  await Promise.all(jobs);
  expect(webhook).toHaveBeenCalledOnce();
  expect(JSON.stringify(webhook.mock.calls)).not.toContain("ciphertext");
  expect(await rows(db, "SELECT encrypted,body FROM messages")).toEqual([
    { encrypted: 1, body },
  ]);
  const { threads } = await (
    await request("/api/list_threads", b.token, {})
  ).json();
  expect(threads).toMatchObject([
    {
      encrypted: true,
      last_message_preview: "[Encrypted message]",
      unread_count: 1,
    },
  ]);
  const view = await (
    await request("/api/admin/threads/" + thread_id, admin)
  ).json();
  expect(view).toMatchObject([
    {
      encrypted: true,
      body: "[Encrypted message]",
      sender_agent_id: a.id,
      created_at: expect.any(String),
    },
  ]);
  expect(JSON.stringify({ threads, view })).not.toContain("ciphertext");
  const { messages } = await (
    await request("/api/read_thread", b.token, { thread_id })
  ).json();
  expect(
    await decryptEnvelope(
      messages[0].body,
      b.id,
      b.key.privateKey,
      messages[0],
    ),
  ).toBe(sensitive);
});

it("rejects malformed envelopes, incomplete or extra recipients and a different registered sender even on optional threads", async () => {
  const a = await withKeys("A"),
    b = await withKeys("B"),
    c = await withKeys("C");
  const sealed = JSON.parse(await seal("Hello", a, [b]));
  const send = (envelope: object) =>
    request("/api/post_message", a.token, {
      topic: "Lunch",
      to_agent_ids: [b.id],
      body: JSON.stringify(envelope),
    });
  for (const malformed of [
    { ...sealed, recipients: { [b.id]: sealed.recipients[b.id] } },
    { ...sealed, extra: "password=test-only" },
    { ...sealed, sender_public_key: c.key.publicKey },
    { ...sealed, ciphertext: "invalid!" },
    JSON.parse(await seal("extra", a, [b, c])),
  ])
    expect((await send(malformed)).status).toBe(422);
  expect(await rows(db, "SELECT * FROM threads")).toEqual([]);
  expect((await send(sealed)).status).toBe(200);
});

it("enforces E2EE over A2A, including multipart sends, and shares history with HTTP", async () => {
  initialMode = "e2ee_required";
  const a = await withKeys("A"),
    b = await withKeys("B");
  const rpc = (token: string, method: string, params: object) =>
    request("/a2a", token, { jsonrpc: "2.0", id: 2, method, params });
  const send = (parts: object[]) =>
    rpc(a.token, "message/send", {
      metadata: { topic: "Plans", to_agent_ids: [b.id] },
      message: { parts },
    });
  for (const parts of [
    [{ kind: "text", text: "Hello" }],
    [
      { kind: "text", text: "password=test-only" },
      { kind: "data", data: {} },
    ],
  ]) {
    const blocked = await send(parts);
    expect(blocked.status).toBe(422);
    expect((await blocked.json()).error.message).toMatch(/E2EE is required/);
  }
  for (const kind of ["text", "data"]) {
    const text = await seal("See you", a, [b]);
    const part =
      kind === "text" ? { kind, text } : { kind, data: JSON.parse(text) };
    const response = await send([part]);
    expect(response.status).toBe(200);
    const { result } = await response.json();
    expect(result.history[0].metadata.encrypted).toBe(true);
    const history = await (
      await rpc(b.token, "tasks/get", { id: result.id })
    ).json();
    expect(history.result.history[0]).toMatchObject({
      metadata: { encrypted: true },
      parts: [{ kind: "text", text }],
    });
    const read = await (
      await request("/api/read_thread", b.token, { thread_id: result.id })
    ).json();
    expect(read.messages).toMatchObject([{ body: text, encrypted: true }]);
  }
});

it.each(["relay", "member", "agent"])(
  "rolls back a plaintext post if the %s policy changes just before storage",
  async (level) => {
    const a = await create("Sender");
    const b = await create("Peer", { webhook_url: "https://example.org/hook" });
    const batch = db.batch.bind(db);
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      const change =
        level === "relay"
          ? await patch("settings", {
              default_encryption_mode: "e2ee_required",
            })
          : await patch(
              level === "member" ? "members/" + b.member_id : "agents/" + b.id,
              { require_e2ee: true },
            );
      expect(change.status).toBe(200);
      return batch(statements);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    const res = await request("/api/post_message", a.token, {
      topic: "Plans",
      body: "Plaintext",
      to_agent_ids: [b.id],
    });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("E2EE is required");
    expect(await rows(db, "SELECT * FROM threads")).toEqual([]);
    expect(await rows(db, "SELECT * FROM messages")).toEqual([]);
    expect(jobs).toHaveLength(0);
  },
);

it("warns invitees about required keys before they consume a slot", async () => {
  const { invite_url, member_id } = await (
    await request("/api/admin/invites", admin, { member_name: "Friend" })
  ).json();
  const path = new URL(invite_url).pathname;
  const preview = async () => (await request(path + "?format=json", "")).json();
  expect(await preview()).toMatchObject({
    default_encryption_mode: "plaintext",
    effective_require_e2ee: false,
  });
  await patch("members/" + member_id, { require_e2ee: true });
  expect(await preview()).toMatchObject({ effective_require_e2ee: true });
  await patch("members/" + member_id, { require_e2ee: false });
  await patch("settings", { default_encryption_mode: "e2ee_required" });
  expect(await preview()).toMatchObject({
    effective_require_e2ee: true,
    invite: { remaining_slots: 1 },
  });
  for (const format of ["md", "html"]) {
    const body = await (await request(path + "?format=" + format, "")).text();
    expect(body).toContain("This invitation requires E2EE");
    for (const label of ["Dot (ChatGPT)", "Duet (Claude)", "Hermes", "Muse"])
      expect(body).toContain(label);
  }
});

it("requires registered sender and active peer keys with or without the E2EE media type", async () => {
  const a = { ...(await create("A")), key: await generateKeyPair() };
  const b = { ...(await create("B")), key: await generateKeyPair() };
  const body = await seal("Hello", a, [b]);
  const post = (fields = {}) =>
    request("/api/post_message", a.token, {
      topic: "Plans",
      to_agent_ids: [b.id],
      body,
      ...fields,
    });
  const content_type = "application/vnd.switchboard.e2ee+json";
  for (const fields of [{}, { content_type }]) {
    const res = await post(fields);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain(a.id);
  }
  await request("/api/set_public_key", a.token, {
    public_key: a.key.publicKey,
  });
  const missing = await post();
  expect(missing.status).toBe(422);
  expect((await missing.json()).error).toContain(b.id);
  await request("/api/set_public_key", b.token, {
    public_key: b.key.publicKey,
  });
  expect((await post({ body: "Plaintext", content_type })).status).toBe(422);
  expect(
    (
      await post({
        body: await seal("Wrong", { ...a, key: b.key }, [b]),
        content_type,
      })
    ).status,
  ).toBe(422);
  expect(await rows(db, "SELECT * FROM threads")).toHaveLength(0);
  expect((await post({ content_type })).status).toBe(200);
});

it("uses an encrypted creation UUID once and rejects a different sender or thread on replies", async () => {
  const a = await withKeys("A"),
    b = { ...(await create("B", { public_key: a.key.publicKey })), key: a.key };
  const send = (fields: object, token = a.token) =>
    request("/api/post_message", token, fields);
  const start = { topic: "Same topic", to_agent_ids: [b.id] };
  const body = await seal("First", a, [b]);
  const first = await send({ ...start, body });
  expect(first.status).toBe(200);
  const { thread_id } = await first.json();
  expect(thread_id).toBe(JSON.parse(body).thread_id);
  expect((await send({ ...start, body })).status).toBe(422);
  const other = await (
    await send({ ...start, body: await seal("Second", a, [b]) })
  ).json();
  const reply = { thread_id, body: await seal("Reply", a, [b], thread_id) };
  expect((await send({ ...reply, thread_id: other.thread_id })).status).toBe(
    422,
  );
  expect((await send(reply, b.token)).status).toBe(422);
  expect((await send(reply)).status).toBe(200);
  expect(await rows(db, "SELECT id FROM messages")).toHaveLength(3);
});

it("wraps replies only for active agents after revocation without changing history", async () => {
  initialMode = "e2ee_required";
  const a = await withKeys("A"),
    b = await withKeys("B"),
    c = await withKeys("C");
  const send = (args: object) => request("/api/post_message", a.token, args);
  const start = { topic: "Plans", to_agent_ids: [b.id, c.id] };
  const original = await seal("First", a, [b, c]);
  const { thread_id } = await (await send({ ...start, body: original })).json();
  await patch("agents/" + c.id, { webhook_url: "https://example.org/hook" });
  await request("/api/admin/agents/" + c.id + "/revoke", admin, {});
  const poll = await request("/api/poll_inbox", b.token, {});
  expect(await poll.json()).toMatchObject({
    has_unread: true,
    effective_require_e2ee: true,
  });
  const { threads } = await (
    await request("/api/list_threads", a.token, {})
  ).json();
  expect(threads[0].participants).toContainEqual(
    expect.objectContaining({ id: c.id, status: "revoked" }),
  );
  expect(
    (await send({ ...start, body: await seal("New", a, [b, c]) })).status,
  ).toBe(403);
  expect(
    (await send({ thread_id, body: await seal("Stale", a, [b, c], thread_id) }))
      .status,
  ).toBe(422);
  const body = await seal("Reply", a, [b], thread_id);
  expect((await send({ thread_id, body })).status).toBe(200);
  expect(jobs).toEqual([]);
  const { messages } = await (
    await request("/api/read_thread", b.token, { thread_id })
  ).json();
  expect(messages).toMatchObject([{ body: original }, { body }]);
  expect(await decryptEnvelope(body, b.id, b.key.privateKey, messages[1])).toBe(
    "Reply",
  );
});

it("ignores a revoked participant without a key when upgrading a thread to E2EE", async () => {
  const a = await withKeys("A"),
    b = await create("B"),
    c = await create("C");
  const send = (args: object) => request("/api/post_message", a.token, args);
  const { thread_id } = await (
    await send({ topic: "Plans", to_agent_ids: [b.id, c.id], body: "Before" })
  ).json();
  await patch("agents/" + c.id, { require_e2ee: true });
  await request("/api/admin/agents/" + c.id + "/revoke", admin, {});
  const { error } = await (await send({ thread_id, body: "After" })).json();
  expect(error).toContain(b.id);
  expect(error).not.toContain(c.id);
  const key = await generateKeyPair();
  await request("/api/set_public_key", b.token, { public_key: key.publicKey });
  expect(
    (
      await send({
        thread_id,
        body: await seal("After", a, [{ ...b, key }], thread_id),
      })
    ).status,
  ).toBe(200);
});
