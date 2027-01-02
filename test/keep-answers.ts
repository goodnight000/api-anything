/**
 * Preloaded into `api-anything verify` by `verify-live run --answers`: writes each plain-HTTP answer to a
 * file of its own in `KEEP_ANSWERS`, as the address, the status, the type and the decoded body. No request
 * or response header besides the type is kept. What Chrome fetches (tiers 2 and 3) is not seen here.
 */
import { subscribe } from "node:diagnostics_channel";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";

const MAX_BYTES = 8 * 1024 * 1024;
// a namespace import: Node 22 before 22.15 has no zstd
const DECODE: Record<string, ((b: Buffer) => Buffer) | undefined> = {
  gzip: zlib.gunzipSync,
  br: zlib.brotliDecompressSync,
  deflate: zlib.inflateSync,
  zstd: zlib.zstdDecompressSync,
};

interface Sent {
  origin: string;
  method: string;
  path: string;
}
interface Answer {
  status: number;
  type: string;
  encoding: string;
  chunks: Buffer[];
  size: number;
}

const dir = process.env.KEEP_ANSWERS;
if (dir) {
  const open = new WeakMap<Sent, Answer>();
  let n = 0;
  subscribe("undici:request:headers", (m) => {
    const { request, response } = m as { request: Sent; response: { statusCode: number; headers: Buffer[] } };
    const header = (name: string) => {
      const at = response.headers.findIndex((h, i) => i % 2 === 0 && h.toString().toLowerCase() === name);
      return at < 0 ? "" : response.headers[at + 1]!.toString();
    };
    open.set(request, {
      status: response.statusCode,
      type: header("content-type"),
      encoding: header("content-encoding").trim().toLowerCase(),
      chunks: [],
      size: 0,
    });
  });
  subscribe("undici:request:bodyChunkReceived", (m) => {
    const { request, chunk } = m as { request: Sent; chunk: Buffer };
    const a = open.get(request);
    if (!a) return;
    a.size += chunk.length;
    if (a.size <= MAX_BYTES) a.chunks.push(Buffer.from(chunk));
  });
  subscribe("undici:request:trailers", (m) => {
    const { request } = m as { request: Sent };
    const a = open.get(request);
    if (!a) return;
    open.delete(request);
    let body: Buffer = Buffer.concat(a.chunks);
    let note = a.size > MAX_BYTES ? ` (cut: ${a.size} bytes came)` : "";
    try {
      body = DECODE[a.encoding]?.(body) ?? body;
    } catch {
      note += ` (still ${a.encoding})`;
    }
    const head = `${request.method} ${request.origin}${request.path}\n${a.status} ${a.type}${note}\n\n`;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${String(++n).padStart(3, "0")}.txt`), Buffer.concat([Buffer.from(head), body]), {
      mode: 0o600,
    });
  });
}
