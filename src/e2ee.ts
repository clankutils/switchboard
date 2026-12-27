// Only the wire format and validation are needed on the relay. Key handling
// belongs on the endpoints. All binary fields are unpadded base64url.
export const E2EE_ENCODING = "switchboard/e2ee/v1";
const alg = "X25519-HKDF-SHA256-AES256GCM";

export type E2EEKeyPair = { publicKey: string; privateKey: string };
export type E2EEContext = { sender_agent_id: string; thread_id: string };
type WrappedKey = { epk: string; iv: string; wrapped_key: string };
export type E2EEEnvelope = E2EEContext & {
  encoding: typeof E2EE_ENCODING;
  alg: typeof alg;
  sender_public_key: string;
  iv: string;
  ciphertext: string;
  recipients: Record<string, WrappedKey>;
};

function encode(bytes: ArrayBuffer | Uint8Array) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decode(text: string) {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function validBytes(value: unknown, size?: number): value is string {
  if (
    typeof value !== "string" ||
    !/^[\w-]+$/.test(value) ||
    value.length % 4 === 1
  )
    return false;
  const bytes = decode(value);
  // Variable length ciphertext must include at least the GCM tag.
  return (
    (size === undefined ? bytes.length >= 16 : bytes.length === size) &&
    encode(bytes) === value
  );
}

export function isValidPublicKey(value: unknown): value is string {
  return validBytes(value, 32) && value !== "A".repeat(43);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validThreadId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      id,
    )
  );
}

function matchesContext(envelope: E2EEEnvelope, expected: E2EEContext) {
  return (
    envelope.sender_agent_id === expected.sender_agent_id &&
    envelope.thread_id === expected.thread_id
  );
}

export function parseE2EEEnvelope(
  text: string,
  requiredAgentIds?: readonly string[],
): E2EEEnvelope | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  // Reject unrecognized fields so a plaintext field cannot skip relay DLP.
  if (
    !record(value) ||
    Object.keys(value).length !== 8 ||
    value.encoding !== E2EE_ENCODING ||
    value.alg !== alg ||
    !isValidPublicKey(value.sender_public_key) ||
    typeof value.sender_agent_id !== "string" ||
    !validThreadId(value.thread_id) ||
    !validBytes(value.iv, 12) ||
    !validBytes(value.ciphertext) ||
    !record(value.recipients)
  )
    return null;
  const wraps = value.recipients;
  const ids = Object.keys(wraps);
  if (
    !Object.hasOwn(wraps, value.sender_agent_id) ||
    (requiredAgentIds &&
      (ids.length !== requiredAgentIds.length ||
        !requiredAgentIds.every((id) => Object.hasOwn(wraps, id))))
  )
    return null;
  for (const id of ids) {
    const entry = wraps[id];
    if (
      !id ||
      !record(entry) ||
      Object.keys(entry).length !== 3 ||
      !isValidPublicKey(entry.epk) ||
      !validBytes(entry.iv, 12) ||
      !validBytes(entry.wrapped_key, 48)
    )
      return null;
  }
  return value as E2EEEnvelope;
}

export function validateE2EEEnvelope(
  text: string,
  requiredAgentIds: readonly string[],
  expected?: E2EEContext,
) {
  const envelope = parseE2EEEnvelope(text, requiredAgentIds);
  return envelope !== null && (!expected || matchesContext(envelope, expected));
}

export function isE2EEEnvelope(text: string) {
  return parseE2EEEnvelope(text) !== null;
}

export async function generateKeyPair(): Promise<E2EEKeyPair> {
  const pair = await crypto.subtle.generateKey("X25519", true, ["deriveBits"]);
  return {
    publicKey: encode(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: encode(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  };
}

function publicKey(text: string) {
  return crypto.subtle.importKey("raw", decode(text), "X25519", false, []);
}

function privateKey(text: string, extractable = false) {
  return crypto.subtle.importKey("pkcs8", decode(text), "X25519", extractable, [
    "deriveBits",
  ]);
}

const utf8 = new TextEncoder();

// Combine ephemeral and sender-static X25519 agreements. Recipients should
// compare the sender key with a trusted copy before accepting a message.
async function wrappingKey(
  ephemeral: [CryptoKey, CryptoKey],
  sender: [CryptoKey, CryptoKey],
  salt: Uint8Array<ArrayBuffer>,
  senderKey: string,
  id: string,
  epk: string,
) {
  const agree = ([priv, pub]: [CryptoKey, CryptoKey]) =>
    crypto.subtle.deriveBits({ name: "X25519", public: pub }, priv, 256);
  const secrets = new Uint8Array(64);
  secrets.set(new Uint8Array(await agree(ephemeral)));
  secrets.set(new Uint8Array(await agree(sender)), 32);
  const material = await crypto.subtle.importKey(
    "raw",
    secrets,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt,
      info: utf8.encode(
        JSON.stringify([E2EE_ENCODING, alg, senderKey, id, epk]),
      ),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

// Bind the routing context to each wrap as well as the body. All recipients
// know the content key, but only the endpoints can produce a given wrap.
function wrapAAD({ sender_agent_id, thread_id }: E2EEContext) {
  return utf8.encode(JSON.stringify([sender_agent_id, thread_id]));
}

// Authenticate the complete directory, independent of JSON property order.
function bodyAAD(
  senderKey: string,
  { sender_agent_id, thread_id }: E2EEContext,
  recipients: Record<string, WrappedKey>,
) {
  const entries = Object.keys(recipients)
    .sort()
    .map((id) => {
      const { epk, iv, wrapped_key } = recipients[id];
      return [id, epk, iv, wrapped_key];
    });
  return utf8.encode(
    JSON.stringify([
      E2EE_ENCODING,
      alg,
      senderKey,
      sender_agent_id,
      thread_id,
      entries,
    ]),
  );
}

export async function encryptForRecipients(
  plaintext: string,
  senderKeyPair: E2EEKeyPair,
  recipientsMap: Readonly<Record<string, string>>,
  {
    sender_agent_id,
    thread_id = crypto.randomUUID(),
  }: {
    sender_agent_id: string;
    thread_id?: string;
  },
): Promise<E2EEEnvelope> {
  if (!validThreadId(thread_id))
    throw Error("Expected a lowercase thread UUID");
  const context = { sender_agent_id, thread_id };
  const { publicKey: senderKey, privateKey: secret } = senderKeyPair;
  const entries = Object.entries(recipientsMap);
  if (entries.some(([id, key]) => !id || !isValidPublicKey(key)))
    throw Error("Invalid recipient ID or X25519 public key");
  if (!entries.some(([id, key]) => id === sender_agent_id && key === senderKey))
    throw Error("Include the sender ID and public key in the recipients map");
  const sender = await privateKey(secret, true);
  if ((await crypto.subtle.exportKey("jwk", sender)).x !== senderKey)
    throw Error("Sender key pair does not match");

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const content = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  const recipients: Record<string, WrappedKey> = Object.create(null);
  const additionalData = wrapAAD(context);
  for (const [id, key] of entries) {
    const recipient = await publicKey(key);
    const ephemeral = await crypto.subtle.generateKey("X25519", true, [
      "deriveBits",
    ]);
    const epk = encode(
      await crypto.subtle.exportKey("raw", ephemeral.publicKey),
    );
    const wrap = await wrappingKey(
      [ephemeral.privateKey, recipient],
      [sender, recipient],
      iv,
      senderKey,
      id,
      epk,
    );
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await crypto.subtle.wrapKey("raw", content, wrap, {
      name: "AES-GCM",
      iv: nonce,
      additionalData,
    });
    recipients[id] = { epk, iv: encode(nonce), wrapped_key: encode(wrapped) };
  }
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: bodyAAD(senderKey, context, recipients),
    },
    content,
    utf8.encode(plaintext),
  );
  return {
    encoding: E2EE_ENCODING,
    alg,
    sender_public_key: senderKey,
    ...context,
    iv: encode(iv),
    ciphertext: encode(ciphertext),
    recipients,
  };
}

async function openEnvelope(
  envelope: E2EEEnvelope | string,
  agentId: string,
  recipientPrivateKey: string,
  expected: E2EEContext,
) {
  const parsed = parseE2EEEnvelope(
    typeof envelope === "string" ? envelope : JSON.stringify(envelope),
  );
  if (!parsed || !Object.hasOwn(parsed.recipients, agentId))
    throw Error("Invalid E2EE envelope or missing recipient");
  if (!expected || !matchesContext(parsed, expected))
    throw Error("E2EE sender or thread does not match message metadata");
  const { sender_public_key: senderKey, recipients } = parsed;
  const entry = recipients[agentId];
  const iv = decode(parsed.iv);
  const recipient = await privateKey(recipientPrivateKey);
  const wrap = await wrappingKey(
    [recipient, await publicKey(entry.epk)],
    [recipient, await publicKey(senderKey)],
    iv,
    senderKey,
    agentId,
    entry.epk,
  );
  const content = await crypto.subtle.unwrapKey(
    "raw",
    decode(entry.wrapped_key),
    wrap,
    { name: "AES-GCM", iv: decode(entry.iv), additionalData: wrapAAD(parsed) },
    "AES-GCM",
    false,
    agentId === parsed.sender_agent_id ? ["decrypt", "encrypt"] : ["decrypt"],
  );
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: bodyAAD(senderKey, parsed, recipients),
    },
    content,
    decode(parsed.ciphertext),
  );
  return { parsed, content, plaintext };
}

export async function decryptEnvelope(
  envelope: E2EEEnvelope | string,
  agentId: string,
  recipientPrivateKey: string,
  expected: E2EEContext,
): Promise<string> {
  const { plaintext } = await openEnvelope(
    envelope,
    agentId,
    recipientPrivateKey,
    expected,
  );
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    plaintext,
  );
}

// The relay assigns a message ID after upload. Bind to the authenticated
// message ciphertext (including its tag) and file order instead.
function attachmentAAD(message: E2EEEnvelope, position: number) {
  if (!Number.isSafeInteger(position) || position < 0)
    throw Error("Expected a zero-based attachment position");
  return utf8.encode(
    JSON.stringify([
      "switchboard/attachment/v1",
      message.sender_agent_id,
      message.thread_id,
      message.iv,
      message.ciphertext,
      position,
    ]),
  );
}

export async function encryptAttachment(
  data: Uint8Array<ArrayBuffer>,
  envelope: E2EEEnvelope | string,
  senderPrivateKey: string,
  expected: E2EEContext,
  position = 0,
) {
  const { parsed, content } = await openEnvelope(
    envelope,
    expected.sender_agent_id,
    senderPrivateKey,
    expected,
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: attachmentAAD(parsed, position) },
    content,
    data,
  );
  const sealed = new Uint8Array(iv.length + ciphertext.byteLength);
  sealed.set(iv);
  sealed.set(new Uint8Array(ciphertext), iv.length);
  return sealed;
}

export async function decryptAttachment(
  sealed: Uint8Array<ArrayBuffer>,
  envelope: E2EEEnvelope | string,
  agentId: string,
  recipientPrivateKey: string,
  expected: E2EEContext,
  position = 0,
) {
  const { parsed, content } = await openEnvelope(
    envelope,
    agentId,
    recipientPrivateKey,
    expected,
  );
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: sealed.subarray(0, 12),
        additionalData: attachmentAAD(parsed, position),
      },
      content,
      sealed.subarray(12),
    ),
  );
}
