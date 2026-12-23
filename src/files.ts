/**
 * Reads that answer a file (`response.format: "file"`): which answers are one, the name it is given,
 * and the metadata a call returns for it. Pure, since the registry Worker bundles the classifier;
 * savefile.ts writes the bytes. See DESIGN.md "Reads that answer a file".
 */
import { createHash } from "node:crypto";
import { isHtmlType } from "./extract.js";
import type { Operation, ResponseSpec } from "./spec.js";

/** A file read's `data`. `bytes` and `sha256` are absent only where the body was not kept (a capture). */
export interface FileData {
  name: string;
  type: string;
  bytes?: number;
  sha256?: string;
  /** where the call saved it, when its caller named a directory */
  path?: string;
}

export const isFileRead = (op: Pick<Operation, "response">): boolean => op.response.format === "file";

/** What of an op's can never run as a trigger run in the browser (tier 3), as a refusal names it. */
export const tierTwoOnly = (op: Pick<Operation, "params" | "response">): string | undefined =>
  op.params.some((p) => p.type === "file") ? "file uploads" : isFileRead(op) ? "reads that answer a file" : undefined;

const MEDIA_TYPE = /^\s*([\w!#$&^.+-]{1,64}\/[\w!#$&^.+-]{1,64})\s*(?:;|$)/;

/** A Content-Type's media type, lower case, without its parameters; "" when there is none. */
export const mediaType = (contentType: string | undefined): string =>
  (MEDIA_TYPE.exec(contentType ?? "")?.[1] ?? "").toLowerCase();

const isJsonType = (type: string) => /^(application|text)\/([\w.-]+\+)?json$/.test(type);

/** A type a site also answers errors, sign-in pages and challenges with: a file only where `accept` names it. */
export const isPageType = (type: string): boolean => isHtmlType(type) || isJsonType(type);

const accepts = (r: Pick<ResponseSpec, "accept">, type: string): boolean =>
  r.accept
    ? r.accept.some((a) => {
        const want = a.toLowerCase();
        return want === "*/*" || want === type || (want.endsWith("/*") && type.startsWith(want.slice(0, -1)));
      })
    : !isPageType(type);

/** An answer with this status and Content-Type is the op's file: its bytes are kept as they came, never read as text. */
export function answersFile(r: Pick<ResponseSpec, "format" | "accept">, status: number, contentType: string): boolean {
  const type = mediaType(contentType);
  // a stream has no end to wait for
  return r.format === "file" && status >= 200 && status < 300 && type !== "text/event-stream" && accepts(r, type);
}

/** The most the op's file may be: its own `maxBytes`, never over `cap`, the bound on any response body. */
export const fileCap = (r: Pick<ResponseSpec, "maxBytes">, cap: number): number => Math.min(r.maxBytes ?? cap, cap);

/**
 * A file's bytes, by the `data` that describes it. Held beside it and never in it: whatever keeps,
 * logs, compares or prints an answer has no field to find them in.
 */
const contents = new WeakMap<object, Uint8Array>();

export const bytesOf = (data: unknown): Uint8Array | undefined =>
  data !== null && typeof data === "object" ? contents.get(data) : undefined;

/** The `data` of an answer that is the op's file. */
export function fileData(
  op: Pick<Operation, "name" | "request">,
  r: { headers: Record<string, string>; url?: string; bytes?: Uint8Array },
): FileData {
  const type = mediaType(r.headers["content-type"]) || "application/octet-stream";
  const data: FileData = {
    name: fileName(op, type, r.headers["content-disposition"], r.url),
    type,
    ...(r.bytes ? { bytes: r.bytes.byteLength, sha256: createHash("sha256").update(r.bytes).digest("hex") } : {}),
  };
  if (r.bytes) contents.set(data, r.bytes);
  return data;
}

/* ---------------------------------------------------------------- names */

/** Room for a number and the temporary name's own text under the 255 bytes a file system takes. */
const MAX_NAME_BYTES = 120;
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3])$/i;
const EXTENSION = /\.[A-Za-z0-9]{1,10}$/;
const EXTENSIONS: Record<string, string> = {
  "application/gzip": ".gz",
  "application/json": ".json",
  "application/msword": ".doc",
  "application/octet-stream": ".bin",
  "application/pdf": ".pdf",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/zip": ".zip",
  "audio/mpeg": ".mp3",
  "image/gif": ".gif",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/svg+xml": ".svg",
  "image/webp": ".webp",
  "text/csv": ".csv",
  "text/html": ".html",
  "text/plain": ".txt",
  "video/mp4": ".mp4",
};

/**
 * `raw`, which the site chose, as one plain name to save under: the last part of any path in it, with
 * no control or invisible character, none that Windows refuses, no leading dot, no device name, and at
 * most MAX_NAME_BYTES bytes with its extension kept. Undefined when nothing is left.
 */
export function plainName(raw: string): string | undefined {
  const last = raw
    .slice(0, 4096)
    .split(/[\\/]/)
    .findLast((part) => part.trim());
  let name = (last ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const ext = EXTENSION.exec(name)?.[0] ?? "";
  let stem = [...name.slice(0, name.length - ext.length)];
  const room = MAX_NAME_BYTES - ext.length;
  if (Buffer.byteLength(stem.join("")) > room) {
    // a code point is at least a byte: the first cut leaves few to drop one at a time
    stem = stem.slice(0, room);
    while (Buffer.byteLength(stem.join("")) > room) stem.pop();
    name = stem.join("").replace(/[.\s]+$/, "") + ext;
  }
  if (RESERVED.test(name.split(".")[0]!.trim())) name = `_${name}`;
  return name || undefined;
}

/** The name a Content-Disposition gives: `filename*`, else `filename`. */
function dispositionName(header: string | undefined): string | undefined {
  const v = header?.slice(0, 4096);
  if (!v) return undefined;
  const star = /(?:^|;)\s*filename\*\s*=\s*"?([\w-]+)'[^']*'([^;"\s]*)/i.exec(v);
  if (star) {
    try {
      return /^utf-?8$/i.test(star[1]!)
        ? decodeURIComponent(star[2]!)
        : star[2]!.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    } catch {
      /* not the encoding it says: the plain name is next */
    }
  }
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i.exec(v);
  // a backslash is unescaped only before a quote: in the names sites send it is a Windows path's
  const text = plain?.[1]?.replace(/\\"/g, '"') ?? plain?.[2]?.trim();
  if (!text || !/[\u0080-\u00ff]/.test(text) || /[^\0-\u00ff]/.test(text)) return text;
  try {
    // header bytes reach us one character each, and most sites that send raw ones send UTF-8
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(text, "latin1"));
  } catch {
    return text;
  }
}

/** The name an address ends in, when it reads as a file's: a script's name (download.php) takes the type's extension. */
function addressName(url: string | undefined, type: string): string | undefined {
  let last: string;
  try {
    last = new URL(url ?? "").pathname.split("/").at(-1)!;
  } catch {
    return undefined;
  }
  try {
    last = decodeURIComponent(last);
  } catch {
    /* kept as it is spelled */
  }
  const name = plainName(last);
  const ext = name && EXTENSION.exec(name)?.[0];
  if (!ext) return undefined;
  const own = type === "application/octet-stream" || type === "text/plain" ? undefined : EXTENSIONS[type];
  const same = !own || ext.toLowerCase() === own || (own === ".jpg" && ext.toLowerCase() === ".jpeg");
  return same ? name : name.slice(0, -ext.length) + own;
}

/** From Content-Disposition, else the address that answered or was asked for, else the operation. */
function fileName(
  op: Pick<Operation, "name" | "request">,
  type: string,
  disposition: string | undefined,
  url: string | undefined,
): string {
  return (
    plainName(dispositionName(disposition) ?? "") ??
    addressName(url, type) ??
    addressName(op.request.url, type) ??
    plainName(`${op.name}${EXTENSIONS[type] ?? ".bin"}`) ??
    "file"
  );
}

/**
 * A name that holds a secret, as the site can put the session's own or a signed link's in one, gives way to the
 * operation's: the name is in the answer, on disk and in a watcher's baseline.
 */
export function hideName(data: FileData, op: Pick<Operation, "name">, secret: (name: string) => boolean): void {
  if (secret(data.name))
    data.name = plainName(`${op.name}${EXTENSION.exec(data.name)?.[0] ?? EXTENSIONS[data.type] ?? ".bin"}`) ?? "file";
}

/* ------------------------------------------------------------- captures */

/**
 * Whether an answer in a run that learns a file can be one: sent to be saved, or of no type a page is made of
 * (its HTML, scripts and data, which learning reads). `isFileBody` tells the same in any other run, by the bytes.
 */
export const mayBeFile = (contentType: string | undefined, disposition: string | undefined): boolean => {
  const type = mediaType(contentType);
  return isAttachment(disposition) || (!!type && !isPageType(type) && !/javascript|ecmascript/.test(type));
};

/** Sent to be saved, whatever its type. An API can mark any answer so (Google's do): it says file only where one is expected. */
export const isAttachment = (disposition: string | undefined): boolean => /^\s*attachment\b/i.test(disposition ?? "");

const BINARY_TYPE =
  /^(?:(?:image|audio|video|font)\/|application\/(?:pdf|zip|gzip|msword|epub|vnd\.(?:ms-|openxmlformats|oasis)|x-(?:zip|rar|7z|tar|gzip)))(?!.*\+(?:xml|json)$)/;

/**
 * A captured body that is a file's, read as text by the browser layer: of a file's type, or of no text
 * type and holding what no text does (a NUL, or U+FFFD where bytes were not UTF-8). A capture keeps none.
 */
export function isFileBody(contentType: string | undefined, body: string | undefined): boolean {
  const type = mediaType(contentType);
  if (BINARY_TYPE.test(type)) return true;
  if (!body || /^text\/|\+(?:xml|json)$|json|javascript|xml/.test(type)) return false;
  return body.includes("\0") || body.includes("\ufffd");
}
