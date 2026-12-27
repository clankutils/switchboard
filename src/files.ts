import { Buffer } from "node:buffer";
import { z } from "zod";
import { checkSafety, ToolError } from "./security";

const office = "application/vnd.openxmlformats-officedocument.";
const types: Record<string, string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg", "jpe"],
  "image/webp": ["webp"],
  "image/gif": ["gif"],
  "application/pdf": ["pdf"],
  "text/plain": ["txt", "log"],
  "text/markdown": ["md", "markdown"],
  "text/csv": ["csv"],
  "application/json": ["json"],
  [office + "wordprocessingml.document"]: ["docx"],
  [office + "spreadsheetml.sheet"]: ["xlsx"],
  [office + "presentationml.presentation"]: ["pptx"],
};
const binary = [
  "application/octet-stream",
  "application/vnd.switchboard.e2ee+octet-stream",
];
export const mimeTypes = [...Object.keys(types), ...binary];

const fields = z.strictObject({
  filename: z.string().min(1).max(200),
  content_type: z.enum(mimeTypes),
  encrypted: z.boolean().optional(),
  e2ee_meta: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});
export const uploadSchema = fields.extend({ data_base64: z.string().min(1) });

function signature(type: string, bytes: Buffer) {
  const header = bytes.toString("latin1", 0, 12);
  switch (type) {
    case "image/png":
      return header.startsWith("\x89PNG\r\n\x1a\n");
    case "image/jpeg":
      return header.startsWith("\xff\xd8\xff");
    case "image/gif":
      return /^GIF8[79]a/.test(header);
    case "image/webp":
      return header.startsWith("RIFF") && header.slice(8) === "WEBP";
    case "application/pdf":
      return header.startsWith("%PDF-");
    default:
      return !type.startsWith(office) || header.startsWith("PK\x03\x04");
  }
}

async function parseUpload(input: unknown, max: number) {
  if (input instanceof FormData) {
    const file = input.get("file");
    const meta = input.get("e2ee_meta");
    const encrypted = input.get("encrypted");
    if (
      !file ||
      typeof file === "string" ||
      input.getAll("file").length !== 1 ||
      (encrypted !== null && encrypted !== "true" && encrypted !== "false")
    )
      throw new ToolError(
        "Expected one file and an optional encrypted flag",
        400,
      );
    if (file.size > max) throw new ToolError("Attachment too large", 413);
    const info = fields.parse({
      filename: file.name,
      content_type: file.type,
      encrypted: encrypted === "true",
      e2ee_meta: meta === null ? undefined : JSON.parse(String(meta)),
    });
    return { ...info, bytes: Buffer.from(await file.arrayBuffer()) };
  }
  const { data_base64, ...info } = uploadSchema.parse(input);
  if (data_base64.length > Math.ceil(max / 3) * 4)
    throw new ToolError("Attachment too large", 413);
  const bytes = Buffer.from(data_base64, "base64");
  if (bytes.toString("base64") !== data_base64)
    throw new ToolError("Invalid base64", 400);
  return { ...info, bytes };
}

function checkJsonStrings(text: string) {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    // Malformed input has already passed the raw text scan.
    return;
  }
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") checkSafety(value);
    if (Array.isArray(value)) {
      for (const child of value) pending.push(child);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        // Keep the assignment intact for credential labels in escaped keys.
        checkSafety(
          key,
          typeof child === "object"
            ? undefined
            : `${key}:${JSON.stringify(child)}`,
        );
        pending.push(child);
      }
    }
  }
}

export async function validateUpload(input: unknown, max: number) {
  const {
    filename,
    content_type,
    encrypted = false,
    e2ee_meta,
    bytes,
  } = await parseUpload(input, max);
  if (bytes.length > max) throw new ToolError("Attachment too large", 413);
  if (!bytes.length) throw new ToolError("Empty attachment", 400);
  checkSafety(filename);
  if (binary.includes(content_type) !== encrypted)
    throw new ToolError(
      "Use encrypted binary MIME types only for ciphertext",
      400,
    );
  const extensions = encrypted
    ? ["bin", "enc", "e2ee", "dat"]
    : types[content_type];
  if (
    filename !== filename.trim() ||
    /^[.]|[. ]$|[\p{Cc}\p{Cf}<>:"/\\|?*]/u.test(filename) ||
    (filename.includes(".") &&
      !extensions.includes(filename.split(".").pop()!.toLowerCase()))
  )
    throw new ToolError(
      "Unsafe filename or extension does not match MIME type",
      400,
    );

  const meta = e2ee_meta && JSON.stringify(e2ee_meta);
  if (meta) {
    if (!encrypted || Buffer.byteLength(meta) > 2048)
      throw new ToolError("Invalid encryption metadata", 400);
    checkSafety(meta);
  }
  if (!signature(content_type, bytes))
    throw new ToolError("File signature does not match MIME type", 400);
  if (content_type.startsWith("text/") || content_type === "application/json") {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new ToolError("Expected UTF-8 text", 400);
    }
    if (text.includes("\0")) throw new ToolError("Unexpected binary data", 400);
    checkSafety(text);
    if (content_type === "application/json") checkJsonStrings(text);
  }
  return { filename, content_type, encrypted, meta, bytes };
}
