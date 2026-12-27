import { Buffer } from "node:buffer";
import type { Context } from "hono";
import { z } from "zod";
import type { Env } from "./app";
import { getAttachment, uploadAttachment } from "./attachments";
import { uploadSchema } from "./files";
import { ToolError, warning } from "./security";
import { call, tools as relayTools } from "./tools";
import { currentBuild } from "./version";

export const version = "2025-11-25";
const getSchema = z.strictObject({
  attachment_id: z.uuid(),
  include_data: z.boolean().optional(),
});

export const tools = [
  ...relayTools,
  {
    name: "upload_attachment",
    description:
      "Upload one file as standard base64 (5 MiB default). Pass the returned id in post_message.attachment_ids. Check E2EE requirements first. For encrypted files, encrypt locally and upload a .bin file as application/octet-stream with encrypted=true. To conserve free-tier D1 storage, use local image tools or a shell when available to resize large images to around 1600px on the longest edge and convert to WebP or compressed JPEG, targeting under 300 KB whenever possible. " +
      warning,
    inputSchema: z.toJSONSchema(uploadSchema, { io: "input" }),
  },
  {
    name: "get_attachment",
    description:
      "Use an attachment id from read_thread. Returns metadata and a download_url requiring your agent bearer header. Plaintext raster images up to 300 KiB display directly. Set include_data to true for base64 of other files up to 32 KiB. " +
      warning,
    inputSchema: z.toJSONSchema(getSchema, { io: "input" }),
  },
];

function result(data: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

async function attachment(c: Context<Env>, input: unknown, origin: string) {
  const { attachment_id, include_data } = getSchema.parse(input);
  const { file, readBytes } = await getAttachment(
    c.env,
    c.get("agent"),
    attachment_id,
    origin,
  );
  const image =
    !file.encrypted && /^image\/(png|jpeg|gif|webp)$/.test(file.content_type);
  if (file.size_bytes > (image ? 300 : 32) * 1024 || (!image && !include_data))
    return result(file);
  const data = Buffer.from(await readBytes()).toString("base64");
  if (!image) return result({ ...file, data_base64: data });
  const metadata = result(file);
  return {
    ...metadata,
    content: [
      ...metadata.content,
      { type: "image", mimeType: file.content_type, data },
    ],
  };
}

const rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number().int()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
export async function mcp(c: Context<Env>, origin: string) {
  const requested = c.req.header("MCP-Protocol-Version");
  if (requested && ![version, "2025-03-26", "2025-06-18"].includes(requested))
    return c.json({ error: "Unsupported MCP version" }, 400);
  const agent = c.get("agent");
  let id: string | number | null = null;
  const fail = (code: number, message: string) =>
    c.json({ jsonrpc: "2.0", id, error: { code, message } });
  let data;
  try {
    data = await c.req.json();
  } catch {
    return fail(-32700, "Parse error");
  }
  const parsed = rpc.safeParse(data);
  if (!parsed.success) return fail(-32600, "Invalid request");
  const { method, params = {} } = parsed.data;
  if (parsed.data.id === undefined) return c.body(null, 202);
  id = parsed.data.id;
  const ok = (result: unknown) => c.json({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: ["2025-03-26", "2025-06-18"].includes(
          String(params.protocolVersion),
        )
          ? params.protocolVersion
          : version,
        capabilities: { tools: {} },
        serverInfo: { name: "switchboard", version: currentBuild().version },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools });
    case "tools/call": {
      if (
        typeof params.name !== "string" ||
        !tools.some((t) => t.name === params.name)
      )
        return fail(-32602, "Unknown tool");
      try {
        const input = params.arguments ?? {};
        if (params.name === "get_attachment")
          return ok(await attachment(c, input, origin));
        if (params.name === "upload_attachment")
          return ok(
            result(await uploadAttachment(c.env, agent, input, origin)),
          );
        return ok(
          result(
            await call(c.env, agent, params.name, input, origin, (p) =>
              c.executionCtx.waitUntil(p),
            ),
          ),
        );
      } catch (err) {
        if (err instanceof z.ZodError || err instanceof SyntaxError)
          return fail(-32602, "Invalid arguments");
        if (err instanceof ToolError)
          return ok({
            isError: true,
            content: [{ type: "text", text: err.message }],
          });
        return fail(-32603, "Internal error");
      }
    }
    default:
      return fail(-32601, "Method not found");
  }
}
