import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, ListToolsResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";
import type { FileArg } from "./types.js";

const FILES = "io.modelcontextprotocol/files";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const MAX_INLINE_BYTES = 512 * 1024;
const capability = { maxInlineBytes: MAX_INLINE_BYTES };
const settings = z.looseObject({ upload: z.looseObject({}).optional() });
const clientCapabilities = z.object({ extensions: z.object({ [FILES]: settings }) });

export const fileInput = z
  .strictObject({
    id: z.string().min(1).max(128),
    name: z.string().optional(),
    mimeType: z.string().regex(/^[\w!#$%&'+.^`|~-]+\/[\w!#$%&'+.^`|~-]+$/),
    size: z.number().int().nonnegative(),
    digest: z.strictObject({ algorithm: z.literal("sha-256"), value: z.string() }).optional(),
    data: z.string().optional(),
  })
  .meta({ "x-mcp-file": { maxSize: MAX_INLINE_BYTES } });

export function inlineFile(value: unknown, maxBytes = MAX_INLINE_BYTES): FileArg | { error: string } {
  const parsed = fileInput.safeParse(value);
  if (!parsed.success) return { error: "file must be a FileInput object, never a path" };
  const { name, mimeType, size, digest, data = "" } = parsed.data;
  const max = Math.min(maxBytes, MAX_INLINE_BYTES);
  if (size > max || data.length > 4 * Math.ceil(max / 3)) return { error: `file exceeds the ${max}-byte inline limit` };
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > max) return { error: `file exceeds the ${max}-byte inline limit` };
  if (bytes.length !== size || bytes.toString("base64") !== data)
    return {
      error: "file needs valid inline base64 data matching its declared size; out-of-band uploads are not supported",
    };
  const hash = createHash("sha256").update(bytes).digest();
  if (digest && hash.toString("base64url") !== digest.value) return { error: "file does not match its digest" };
  return { name: name?.split(/[\\/]/).pop() || "file", type: mimeType, size, digest: hash.toString("hex"), data };
}

export function containsFile(args: Record<string, unknown>): boolean {
  const pending: unknown[] = Object.values(args);
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if ("mimeType" in value && ("data" in value || ("id" in value && "size" in value))) return true;
    for (const item of Object.values(value)) pending.push(item);
  }
  return false;
}

/** Keep draft capability and schema negotiation at the SDK boundary. */
export function negotiateFiles(server: McpServer) {
  const protocol = server.server;
  const supports = (meta: Record<string, unknown> | undefined) =>
    meta && Object.hasOwn(meta, CLIENT_CAPABILITIES)
      ? clientCapabilities.safeParse(meta[CLIENT_CAPABILITIES]).success
      : settings.safeParse(protocol.getClientCapabilities()?.extensions?.[FILES]).success;
  protocol.registerCapabilities({ extensions: { [FILES]: capability } });
  const register = protocol.setRequestHandler.bind(protocol);
  protocol.setRequestHandler = (schema, handler) => {
    if (!Object.is(schema, ListToolsRequestSchema)) return register(schema, handler);
    protocol.setRequestHandler = register;
    register(schema, async (request, extra) => {
      const result = await handler(request, extra);
      if (supports(extra._meta)) return result;
      const parsed = ListToolsResultSchema.safeParse(result);
      if (parsed.success)
        for (const tool of parsed.data.tools) {
          if (tool.name !== "call_write_operation") continue;
          const props = tool.inputSchema.properties;
          if (props) delete props.file;
        }
      return parsed.success ? parsed.data : result;
    });
  };
  return supports;
}
