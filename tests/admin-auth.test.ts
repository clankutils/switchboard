import {
  createHash,
  createHmac,
  generateKeyPairSync,
  pbkdf2Sync,
  randomBytes,
  sign,
} from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { afterEach, expect, it, vi } from "vitest";
import app from "../src/app";
import { rows } from "../src/db";
import { digest, secret } from "../src/security";
import { sqlite } from "../src/sqlite";

const origin = "https://relay.example";
function relay() {
  const db = sqlite();
  const token = secret();
  const env = { DB: db, ADMIN_TOKEN: token, CLIENT_IP: "local" };
  const bearer = { Authorization: "Bearer " + token };
  function request(path: string, headers = {}, method = "GET", body?: unknown) {
    return app.request(
      origin + "/api/admin/" + path,
      {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      },
      env,
    );
  }
  const post = (path: string, body: unknown = {}, headers = {}) =>
    request("auth/" + path, { Origin: origin, ...headers }, "POST", body);
  return { db, env, token, bearer, request, post };
}

function session(response: Response) {
  expect(response.status).toBe(200);
  const cookie = response.headers.get("Set-Cookie")!;
  expect(cookie).toMatch(/^__Host-/);
  for (const attribute of [
    "HttpOnly",
    "Secure",
    "Path=/",
    "SameSite=Strict",
    "Max-Age=2592000",
  ])
    expect(cookie.split("; ")).toContain(attribute);
  expect(cookie).not.toMatch(/Domain=/i);
  return { Cookie: cookie.split(";")[0] };
}

afterEach(() => vi.restoreAllMocks());

it("stores only a session digest, checks cookie origins and revokes on sign-out or expiry", async () => {
  const { db, env, token, request, post } = relay();
  const cookie = session(await post("token", { token }));
  const id = cookie.Cookie.split("=")[1];
  const sessions = await rows(db, "SELECT * FROM admin_sessions");
  expect(sessions).toMatchObject([
    { id_hash: createHmac("sha256", token).update(id).digest("hex") },
  ]);
  expect(JSON.stringify(sessions)).not.toContain(id);
  expect((await request("members", cookie)).status).toBe(200);
  const invalid = { ...cookie, Authorization: "Bearer " + secret() };
  expect((await request("members", invalid)).status).toBe(401);
  expect((await request("invites", cookie)).status).toBe(200);
  expect((await request("invites", cookie, "POST", {})).status).toBe(403);
  expect((await request("auth/logout", cookie, "POST", {})).status).toBe(403);
  expect(
    (await post("logout", {}, { ...cookie, Origin: "https://other.example" }))
      .status,
  ).toBe(403);
  expect((await post("logout", {}, cookie)).status).toBe(200);
  expect((await request("members", cookie)).status).toBe(401);
  expect(await rows(db, "SELECT * FROM admin_sessions")).toHaveLength(0);
  const fresh = session(await post("token", { token }));
  env.ADMIN_TOKEN = secret();
  expect((await request("members", fresh)).status).toBe(401);
  env.ADMIN_TOKEN = token;
  await rows(db, "UPDATE admin_sessions SET expires_at=0");
  expect((await request("members", fresh)).status).toBe(401);
});

it("requires the public origin for cookie writes behind a proxy", async () => {
  const { env, token, post, request } = relay();
  const proxy = "https://admin.example";
  Object.assign(env, { PUBLIC_ORIGIN: proxy });
  const cookie = session(await post("token", { token }, { Origin: proxy }));
  const update = (Origin: string) =>
    request("threads/refresh", { ...cookie, Origin }, "POST", {});
  expect((await update(origin)).status).toBe(403);
  expect((await update(proxy)).status).toBe(200);
});

it("salts, changes and removes the optional password", async () => {
  const { db, bearer, request, post } = relay();
  const password = secret();
  const save = (password: string) =>
    request("auth/password", bearer, "PUT", { password });
  const stored = async () =>
    (await rows(db, "SELECT * FROM admin_password"))[0];
  const previous = "a1";
  expect((await save("")).status).toBe(400);
  expect((await save(previous)).status).toBe(200);
  expect((await post("password", { password: previous })).status).toBe(200);
  const first = await stored();
  expect((await save(password)).status).toBe(200);
  const second = await stored();
  expect(JSON.stringify(second)).not.toContain(password);
  expect(second.salt).not.toBe(first.salt);
  const salt = Buffer.from(String(second.salt), "hex");
  expect(second.password_hash).toBe(
    pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("hex"),
  );
  expect((await post("password", { password: previous })).status).toBe(401);
  const cookie = session(await post("password", { password }));
  expect((await request("members", cookie)).status).toBe(200);
  expect((await request("auth/password", bearer, "DELETE")).status).toBe(200);
  expect((await post("password", { password })).status).toBe(401);
  expect((await request("members", cookie)).status).toBe(401);
});

it("rejects a password removed during verification", async () => {
  const { db, request, bearer, post } = relay();
  const password = secret();
  await request("auth/password", bearer, "PUT", { password });
  const batch = db.batch;
  vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
    await rows(db, "DELETE FROM admin_password");
    return batch(statements);
  });
  const result = await post("password", { password });
  expect(result.status).toBe(401);
  expect(result.headers.has("Set-Cookie")).toBe(false);
  expect(await rows(db, "SELECT * FROM admin_sessions")).toHaveLength(0);
});

it("limits concurrent password and token attempts by client and minute", async () => {
  const { post, bearer, request, token, env } = relay();
  const time = vi.spyOn(Date, "now").mockReturnValue(180000);
  const password = secret();
  expect(
    (await request("auth/password", bearer, "PUT", { password })).status,
  ).toBe(200);
  const statuses = await Promise.all(
    Array.from({ length: 6 }, async (_, i) => {
      const method = i % 2 ? "password" : "token";
      return (await post(method, { [method]: secret() })).status;
    }),
  );
  expect(statuses.sort()).toEqual([401, 401, 401, 401, 401, 429]);
  expect((await post("password", { password })).status).toBe(429);
  expect((await post("token", { token })).status).toBe(429);
  expect((await request("members", bearer)).status).toBe(200);
  env.CLIENT_IP = "other";
  expect((await post("token", { token })).status).toBe(200);
  env.CLIENT_IP = "local";
  time.mockReturnValue(240000);
  expect((await post("password", { password })).status).toBe(200);
});

// A platform authenticator with an ES256 key and none attestation.
function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const { x, y } = publicKey.export({ format: "jwk" });
  const key = isoCBOR.encode(
    new Map<number, number | Buffer>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x!, "base64url")],
      [-3, Buffer.from(y!, "base64url")],
    ]),
  );
  const raw = randomBytes(32);
  const id = raw.toString("base64url");
  const credential = {
    id,
    rawId: id,
    type: "public-key",
    clientExtensionResults: {},
  };
  const rp = Buffer.from(digest(new URL(origin).hostname), "hex");
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin }));
  const authData = Buffer.concat([
    rp,
    Buffer.from([0x45]), // UP, UV and attested credential data
    Buffer.alloc(4 + 16), // counter and AAGUID
    Buffer.from([0, raw.length]),
    raw,
    key,
  ]);
  const attestation = isoCBOR.encode(
    new Map(Object.entries({ fmt: "none", authData, attStmt: new Map() })),
  );
  return {
    id,
    create(challenge: string) {
      const client = clientData("webauthn.create", challenge, origin);
      const response = {
        clientDataJSON: client.toString("base64url"),
        attestationObject: Buffer.from(attestation).toString("base64url"),
        transports: ["internal"],
      };
      return {
        name: "Phone",
        challenge,
        response: { ...credential, response },
      };
    },
    get(challenge: string, site = origin, flags = 5) {
      const client = clientData("webauthn.get", challenge, site);
      const data = Buffer.concat([rp, Buffer.from([flags, 0, 0, 0, 1])]);
      const signed = Buffer.concat([
        data,
        createHash("sha256").update(client).digest(),
      ]);
      const response = {
        clientDataJSON: client.toString("base64url"),
        authenticatorData: data.toString("base64url"),
        signature: sign("sha256", signed, privateKey).toString("base64url"),
      };
      return { challenge, response: { ...credential, response } };
    },
  };
}

it("verifies passkey origin, user verification, signature and one-time challenges", async () => {
  const { db, bearer, request, post } = relay();
  const key = authenticator();
  expect((await post("register/options")).status).toBe(401);
  const options = await (await post("register/options", {}, bearer)).json();
  expect(options.rp.id).toBe(new URL(origin).hostname);
  const registration = key.create(options.challenge);
  expect((await post("register/verify", registration, bearer)).status).toBe(
    200,
  );
  expect((await post("register/verify", registration, bearer)).status).toBe(
    400,
  );
  const challenge = async () =>
    (await (await post("login/options")).json()).challenge;
  const verify = (data: unknown) => post("login/verify", data);
  const invalid = authenticator().get(await challenge());
  invalid.response.id = invalid.response.rawId = key.id;
  for (const attempt of [
    invalid,
    key.get(invalid.challenge), // A failed verification spends the challenge too.
    key.get(await challenge(), "https://other.example"),
    key.get(await challenge(), origin, 1),
  ])
    expect([400, 401]).toContain((await verify(attempt)).status);
  const expired = key.get(await challenge());
  await rows(db, "UPDATE admin_challenges SET expires_at=0");
  expect([400, 401]).toContain((await verify(expired)).status);
  const assertion = key.get(await challenge());
  const cookie = session(await verify(assertion));
  expect([400, 401]).toContain((await verify(assertion)).status);
  expect(await rows(db, "SELECT counter FROM admin_passkeys")).toEqual([
    { counter: 1 },
  ]);
  const credentials = await (await request("auth/credentials", cookie)).json();
  expect(credentials.passkeys).toMatchObject([
    {
      id: key.id,
      name: "Phone",
      created_at: expect.any(String),
      last_used_at: expect.any(String),
    },
  ]);
  expect(
    (await request("auth/passkeys/" + key.id, bearer, "DELETE")).status,
  ).toBe(200);
  expect((await (await request("auth/status")).json()).passkeys).toBe(false);
  expect((await request("members", cookie)).status).toBe(401);
});
