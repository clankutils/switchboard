import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createHmac } from "node:crypto";
import { z } from "zod";
import type { Env } from "./app";
import { now, query, rows } from "./db";
import { allowAttempt, equal, label, secret, ToolError } from "./security";

type RequestContext = Context<Env>;
export const originOf = (c: RequestContext) =>
  new URL(c.env?.PUBLIC_ORIGIN || c.req.url).origin;
export const bearer = (header?: string) =>
  /^Bearer ([^\s]+)$/i.exec(header ?? "")?.[1] ?? "";

const cookie = "__Host-switchboard";
const flags = {
  httpOnly: true,
  secure: true,
  sameSite: "Strict",
  path: "/",
} as const;
const maxAge = 30 * 86400;

// Rotating the recovery token also invalidates outstanding sessions.
function sessionHash(c: RequestContext, id = getCookie(c, cookie)) {
  return id && c.env.ADMIN_TOKEN
    ? createHmac("sha256", c.env.ADMIN_TOKEN).update(id).digest("hex")
    : null;
}

export async function isAdmin(c: RequestContext) {
  const authorization = c.req.header("Authorization");
  if (authorization !== undefined)
    return (
      !!c.env.ADMIN_TOKEN && equal(bearer(authorization), c.env.ADMIN_TOKEN)
    );
  const hash = sessionHash(c);
  if (!hash) return false;
  // The global origin check rejects mismatches. Cookie writes also require it.
  if (!["GET", "HEAD"].includes(c.req.method) && !c.req.header("Origin"))
    throw new ToolError("Invalid origin");
  const [session] = await rows(
    c.env.DB,
    "SELECT 1 FROM admin_sessions WHERE id_hash=? AND expires_at>?",
    hash,
    Date.now(),
  );
  return !!session;
}

async function startSession(
  c: RequestContext,
  {
    bucket,
    salt,
    passkey,
  }: { bucket?: string; salt?: string; passkey?: string },
) {
  const db = c.env.DB;
  const id = secret();
  const time = Date.now();
  const statements = [
    query(
      db,
      "DELETE FROM admin_sessions WHERE expires_at<=? OR id_hash=?",
      time,
      sessionHash(c),
    ),
    query(
      db,
      // Reject a credential removed or replaced while verification was running.
      `INSERT INTO admin_sessions(id_hash,expires_at,password_salt,passkey_id)
       SELECT ?1,?2,?3,?4
       WHERE (?3 IS NULL OR EXISTS (SELECT 1 FROM admin_password WHERE salt=?3))
         AND (?4 IS NULL OR EXISTS (SELECT 1 FROM admin_passkeys WHERE id=?4))
       RETURNING 1`,
      sessionHash(c, id),
      time + maxAge * 1000,
      salt ?? null,
      passkey ?? null,
    ),
  ];
  if (bucket)
    statements.push(
      query(db, "DELETE FROM join_limits WHERE bucket=?", bucket),
    );
  const [, inserted] = await db.batch(statements);
  if (!inserted.results.length)
    return c.json({ error: "Credentials changed. Sign in again." }, 401);
  setCookie(c, cookie, id, { ...flags, maxAge });
  return c.json({ ok: true });
}

export const signIn = new Hono<Env>();
export const credentials = new Hono<Env>();

signIn.use("*", async (c, next) => {
  if (!c.env.ADMIN_TOKEN)
    return c.json({ error: "Admin sign-in unavailable" }, 401);
  if (
    c.req.method === "POST" &&
    !c.req.header("Origin") &&
    !c.req.header("Authorization")
  )
    return c.json({ error: "Invalid origin" }, 403);
  await next();
});
signIn.get("/status", async (c) => {
  const [methods] = await rows(
    c.env.DB,
    "SELECT EXISTS(SELECT 1 FROM admin_passkeys) passkeys, EXISTS(SELECT 1 FROM admin_password) password",
  );
  return c.json({
    signed_in: await isAdmin(c),
    passkeys: !!methods.passkeys,
    password: !!methods.password,
  });
});
credentials.get("/credentials", async (c) => {
  const passkeys = await rows(
    c.env.DB,
    "SELECT id,name,created_at,last_used_at FROM admin_passkeys ORDER BY created_at",
  );
  const [password] = await rows(c.env.DB, "SELECT 1 FROM admin_password");
  return c.json({ passkeys, password: !!password });
});
credentials.post("/logout", async (c) => {
  await rows(
    c.env.DB,
    "DELETE FROM admin_sessions WHERE id_hash=?",
    sessionHash(c),
  );
  deleteCookie(c, cookie, flags);
  return c.json({ ok: true });
});

async function passwordHash(password: string, salt: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  // Keep the work factor compatible with hosted Workers.
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: Buffer.from(salt, "hex"),
      iterations: 100000,
    },
    key,
    256,
  );
  return Buffer.from(bits).toString("hex");
}

const revokePasswordSessions = (c: RequestContext) =>
  query(
    c.env.DB,
    "DELETE FROM admin_sessions WHERE password_salt IS NOT NULL AND id_hash IS NOT ?",
    sessionHash(c),
  );
credentials.put("/password", async (c) => {
  const { password } = z
    .object({ password: z.string().min(15).max(256) })
    .parse(await c.req.json());
  const salt = secret();
  await c.env.DB.batch([
    revokePasswordSessions(c),
    query(
      c.env.DB,
      "INSERT OR REPLACE INTO admin_password(id,salt,password_hash) VALUES(1,?,?)",
      salt,
      await passwordHash(password, salt),
    ),
  ]);
  return c.json({ ok: true });
});
credentials.delete("/password", async (c) => {
  await c.env.DB.batch([
    revokePasswordSessions(c),
    query(c.env.DB, "DELETE FROM admin_password"),
  ]);
  return c.json({ ok: true });
});

const limited = (c: RequestContext) =>
  c.json({ error: "Too many attempts. Try again in a minute." }, 429);

signIn.post("/token", async (c) => {
  const bucket = await allowAttempt(c, "sign-in", 5);
  if (!bucket) return limited(c);
  const { token } = z.object({ token: z.string() }).parse(await c.req.json());
  if (!equal(token, c.env.ADMIN_TOKEN))
    return c.json(
      {
        error:
          "Invalid admin token. Check the token for this relay and try again.",
      },
      401,
    );
  return startSession(c, { bucket });
});
signIn.post("/password", async (c) => {
  const bucket = await allowAttempt(c, "sign-in", 5);
  if (!bucket) return limited(c);
  const { password } = z
    .object({ password: z.string().max(256) })
    .parse(await c.req.json());
  const [saved] = await rows<{ salt: string; password_hash: string }>(
    c.env.DB,
    "SELECT salt,password_hash FROM admin_password",
  );
  if (
    !saved ||
    !equal(await passwordHash(password, saved.salt), saved.password_hash)
  )
    return c.json({ error: "Incorrect password. Try again." }, 401);
  return startSession(c, { bucket, salt: saved.salt });
});

const hasID = (r: unknown) =>
  !!r && typeof r === "object" && "id" in r && typeof r.id === "string";
const rpID = (c: RequestContext) =>
  new URL(c.env.PUBLIC_ORIGIN || c.req.url).hostname;
const registration = (c: RequestContext) =>
  "register:" + (sessionHash(c) ?? "bearer");

async function challenge(
  c: RequestContext,
  options: { challenge: string },
  purpose: string,
) {
  const db = c.env.DB;
  const time = Date.now();
  await db.batch([
    query(db, "DELETE FROM admin_challenges WHERE expires_at<=?", time),
    query(
      db,
      "INSERT INTO admin_challenges(challenge,purpose,expires_at) VALUES(?,?,?)",
      options.challenge,
      originOf(c) + ":" + purpose,
      time + 5 * 60000,
    ),
  ]);
  return c.json(options);
}

async function consume(c: RequestContext, value: string, purpose: string) {
  const [used] = await rows(
    c.env.DB,
    "DELETE FROM admin_challenges WHERE challenge=? AND purpose=? AND expires_at>? RETURNING challenge",
    value,
    originOf(c) + ":" + purpose,
    Date.now(),
  );
  if (!used) throw new ToolError("Passkey request expired. Try again.", 400);
  return {
    expectedChallenge: value,
    expectedOrigin: originOf(c),
    expectedRPID: rpID(c),
    requireUserVerification: true,
  };
}

credentials.post("/register/options", async (c) => {
  const keys = await rows<{ id: string; transports: string }>(
    c.env.DB,
    "SELECT id,transports FROM admin_passkeys",
  );
  const options = await generateRegistrationOptions({
    rpID: rpID(c),
    rpName: "Switchboard",
    userName: "Admin",
    authenticatorSelection: {
      authenticatorAttachment: "platform",
      residentKey: "required",
      userVerification: "required",
    },
    excludeCredentials: keys.map(({ id, transports }) => ({
      id,
      transports: JSON.parse(transports),
    })),
  });
  return challenge(c, options, registration(c));
});
credentials.post("/register/verify", async (c) => {
  const { name, challenge, response } = z
    .object({
      name: label,
      challenge: z.string(),
      response: z.custom<RegistrationResponseJSON>(hasID),
    })
    .parse(await c.req.json());
  const verified = await verifyRegistrationResponse({
    response,
    ...(await consume(c, challenge, registration(c))),
  }).catch(() => null);
  if (!verified?.verified)
    return c.json({ error: "Could not verify this passkey." }, 400);
  const key = verified.registrationInfo.credential;
  const [created] = await rows(
    c.env.DB,
    `INSERT INTO admin_passkeys(id,public_key,counter,transports,name,created_at)
     VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING id`,
    key.id,
    Buffer.from(key.publicKey).toString("base64url"),
    key.counter,
    JSON.stringify(key.transports ?? []),
    name,
    now(),
  );
  return created
    ? c.json({ ok: true })
    : c.json({ error: "This passkey is already registered." }, 409);
});
credentials.delete("/passkeys/:id", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.batch([
    query(c.env.DB, "DELETE FROM admin_passkeys WHERE id=?", id),
    query(
      c.env.DB,
      "DELETE FROM admin_sessions WHERE passkey_id=? AND id_hash IS NOT ?",
      id,
      sessionHash(c),
    ),
  ]);
  return c.json({ ok: true });
});

signIn.post("/login/options", async (c) => {
  if (!(await allowAttempt(c, "passkey", 30))) return limited(c);
  const options = await generateAuthenticationOptions({
    rpID: rpID(c),
    userVerification: "required",
  });
  return challenge(c, options, "login");
});
signIn.post("/login/verify", async (c) => {
  const { challenge, response } = z
    .object({
      challenge: z.string(),
      response: z.custom<AuthenticationResponseJSON>(hasID),
    })
    .parse(await c.req.json());
  const expected = await consume(c, challenge, "login");
  const [key] = await rows<{ public_key: string; counter: number }>(
    c.env.DB,
    "SELECT public_key,counter FROM admin_passkeys WHERE id=?",
    response.id,
  );
  const invalid = () =>
    c.json({ error: "Could not verify this passkey." }, 401);
  if (!key) return invalid();
  const verified = await verifyAuthenticationResponse({
    response,
    ...expected,
    credential: {
      id: response.id,
      publicKey: Buffer.from(key.public_key, "base64url"),
      counter: key.counter,
    },
  }).catch(() => null);
  if (!verified?.verified) return invalid();
  const [updated] = await rows(
    c.env.DB,
    `UPDATE admin_passkeys SET counter=?,last_used_at=?
     WHERE id=? AND public_key=? AND counter=? RETURNING id`,
    verified.authenticationInfo.newCounter,
    now(),
    response.id,
    key.public_key,
    key.counter,
  );
  return updated ? startSession(c, { passkey: response.id }) : invalid();
});
