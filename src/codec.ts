/**
 * Read and write values inside a captured request through its decoded layers.
 *
 * A step path like ["form:f.req", "json:/1", "json:/0/1/0/0"] means: take form field f.req, parse it
 * as JSON, take /1 (a string), parse that as JSON, take /0/1/0/0. setAt re-encodes only the layers
 * on that path and splices the result back, so every other byte (key order, whitespace, RestLi
 * parens, big integers, the site's own percent-encoding) stays identical.
 *
 * Root steps: path:<i> (i-th segment after the leading slash), query:<key>, header:<name>,
 * form:<key> (urlencoded or multipart body field), body. A repeated key's later occurrences are
 * query[<n>]:<key> and form[<n>]:<key> (n counts from 0). Below them json:<RFC 6901 pointer>, and b64
 * (the current string is base64 of JSON, as some apps pack their state into one query param).
 */
import { randomBytes } from "node:crypto";
import type { Request } from "./spec.js";
import type { FileArg } from "./types.js";

export type Step = string;

export interface Leaf {
  at: Step[];
  /** decoded text; JSON numbers/booleans/null as their source text */
  value: string;
  type: "string" | "number" | "boolean" | "null";
  /** the string was itself JSON and its leaves follow in the walk */
  container?: boolean;
  /** on a container: the keys objects in its JSON repeat. Step paths reach such a key's first occurrence only. */
  repeated?: Step[][];
}

/* ------------------------------------------------------------- JSON spans */

const isWs = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
const skipWs = (s: string, i: number) => {
  while (isWs(s[i])) i++;
  return i;
};
const LITERAL = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;

/** Index just past the JSON value that starts at i. */
export function jsonValueEnd(s: string, i: number): number {
  const c = s[i];
  if (c === '"') {
    for (i++; i < s.length; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === '"') return i + 1;
    }
    throw new SyntaxError("unterminated JSON string");
  }
  if (c === "{" || c === "[") {
    let depth = 0;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') i = jsonValueEnd(s, i) - 1;
      else if (ch === "{" || ch === "[") depth++;
      else if ((ch === "}" || ch === "]") && --depth === 0) return i + 1;
    }
    throw new SyntaxError("unterminated JSON container");
  }
  LITERAL.lastIndex = i;
  const m = LITERAL.exec(s);
  if (!m) throw new SyntaxError(`unexpected JSON at ${i}`);
  return i + m[0].length;
}

/**
 * Visit each member/element of the container at i as (key, valueStart). The visitor returns true to
 * stop, or the index just past the value when it read it (so it is not scanned again). Returns the
 * index just past the container, or the stopped child's start.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: a visitor that never stops returns nothing
function eachChild(s: string, i: number, fn: (key: string, start: number) => boolean | number | void): number {
  const obj = s[i] === "{";
  const close = obj ? "}" : "]";
  i = skipWs(s, i + 1);
  if (s[i] === close) return i + 1;
  for (let idx = 0; ; idx++) {
    let key = String(idx);
    if (obj) {
      const keyEnd = jsonValueEnd(s, i);
      key = JSON.parse(s.slice(i, keyEnd)) as string;
      i = skipWs(s, keyEnd);
      if (s[i] !== ":") throw new SyntaxError(`expected ':' at ${i}`);
      i = skipWs(s, i + 1);
    }
    const done = fn(key, i);
    if (done === true) return i;
    i = skipWs(s, typeof done === "number" ? done : jsonValueEnd(s, i));
    if (s[i] === ",") i = skipWs(s, i + 1);
    else if (s[i] === close) return i + 1;
    else throw new SyntaxError(`expected ',' or '${close}' at ${i}`);
  }
}

const unescapeToken = (t: string) => t.replace(/~1/g, "/").replace(/~0/g, "~");
const escapeToken = (t: string) => t.replace(/~/g, "~0").replace(/\//g, "~1");

/** [start, end) of the value at an RFC 6901 pointer. */
function locate(s: string, pointer: string): [number, number] {
  if (pointer !== "" && !pointer.startsWith("/")) throw new Error(`bad JSON pointer "${pointer}"`);
  let start = skipWs(s, 0);
  for (const token of pointer ? pointer.slice(1).split("/").map(unescapeToken) : []) {
    let found = -1;
    if (s[start] === "{" || s[start] === "[") {
      eachChild(s, start, (key, at) => {
        if (key !== token) return false;
        found = at;
        return true;
      });
    }
    if (found < 0) throw new Error(`JSON pointer "${pointer}" not found`);
    start = found;
  }
  return [start, jsonValueEnd(s, start)];
}

/** A body nested past the JSON reviver's stack depth: nothing here can walk it, and the depth is the answer's. */
export class BodyTooDeep extends Error {
  constructor() {
    super("the body nests too deeply to parse");
  }
}

/** A number the reviver may have to keep as text: 16 digits or more, or an exponent. */
const LONG_NUMBER = /(?:^|[:,[\s])-?(?:\d{16}|\d[\d.]*[eE])/;
/** Nesting the reviver's recursion takes with room to spare; it decides about anything deeper. */
const SHALLOW = 500;

/** Whether no value of `text` nests deeper than `SHALLOW`. */
function shallow(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 34) {
      // past the string: its closing quote is the first with an even run of backslashes before it
      for (;;) {
        i = text.indexOf('"', i + 1);
        if (i < 0) return true; // unterminated: JSON.parse says so
        let slashes = 0;
        while (text.charCodeAt(i - 1 - slashes) === 92) slashes++;
        if (slashes % 2 === 0) break;
      }
    } else if (c === 91 || c === 123) {
      if (++depth > SHALLOW) return false;
    } else if (c === 93 || c === 125) depth--;
  }
  return true;
}

/** JSON.parse that keeps integers beyond 2^53 as their exact digit strings. */
export function parseJson(text: string): unknown {
  // The reviver runs once per value and takes several times as long as the parse: skipped when it would change nothing.
  if (!LONG_NUMBER.test(text) && shallow(text)) return JSON.parse(text);
  try {
    return JSON.parse(text, (_key: string, value: unknown, ctx?: { source?: string }) =>
      typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) && ctx?.source
        ? ctx.source
        : value,
    );
  } catch (error) {
    // The reviver runs once per value, down the whole body, so the body's nesting depth is this stack's
    // depth: 5,000 levels overflow here while plain JSON.parse takes 100,000. Name it, so a caller can
    // report the answer's shape instead of relaying the engine's message.
    if (error instanceof RangeError) throw new BodyTooDeep();
    throw error;
  }
}

/** Encode a value as a JSON leaf, keeping its native type. bigint is written as raw digits. */
function toJson(v: unknown): string {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "number" && !Number.isFinite(v)) throw new TypeError(`cannot encode ${v} as JSON`);
  const out = JSON.stringify(v);
  if (out === undefined) throw new TypeError(`cannot encode ${typeof v} as JSON`);
  return out;
}

/** Text for a non-JSON layer (path, query, header, form, body). */
export function asText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/* ------------------------------------------------------ percent-encoding */

/** Percent-decoded once; text that does not decode stays as it is, pluses included. */
export function decode(raw: string, plusIsSpace: boolean): string {
  try {
    return decodeURIComponent(plusIsSpace ? raw.replace(/\+/g, " ") : raw);
  } catch {
    return raw;
  }
}

/** Raw text cut into pieces that each decode to one character; undefined when it does not decode. */
function units(raw: string, plusIsSpace: boolean): { raw: string; text: string }[] | undefined {
  const out: { raw: string; text: string }[] = [];
  for (let i = 0; i < raw.length; ) {
    if (raw[i] === "%") {
      const lead = parseInt(raw.slice(i + 1, i + 3), 16);
      const bytes = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
      const piece = raw.slice(i, i + 3 * bytes);
      try {
        out.push({ raw: piece, text: decodeURIComponent(piece) });
      } catch {
        return undefined;
      }
      i += piece.length;
    } else {
      const ch = String.fromCodePoint(raw.codePointAt(i)!);
      out.push({ raw: ch, text: plusIsSpace && ch === "+" ? " " : ch });
      i += ch.length;
    }
  }
  return out;
}

/** Whether the raw text nearest the splice wrote ch percent-encoded: inside the replaced text, else the closer side. */
function encodedNearby(ch: string, replaced: string, left: string, right: string): boolean | undefined {
  const hex = ch.charCodeAt(0).toString(16).padStart(2, "0");
  // either case of the escape, found in s itself: upper-casing s would move its indexes (ß is SS)
  const at = (s: string) => [...s.matchAll(new RegExp(`%${hex}`, "gi"))].map((m) => m.index);
  const lastOf = (s: string) => Math.max(s.lastIndexOf(ch), ...at(s));
  const firstOf = (s: string) => {
    const [a, b = -1] = [s.indexOf(ch), at(s)[0]];
    return a < 0 ? b : b < 0 ? a : Math.min(a, b);
  };
  const formAt = (s: string, i: number) => s[i] === "%";
  if (lastOf(replaced) >= 0) return formAt(replaced, lastOf(replaced));
  const l = lastOf(left);
  const r = firstOf(right);
  if (l < 0 && r < 0) return undefined;
  if (r < 0 || (l >= 0 && left.length - l <= r)) return formAt(left, l);
  return formAt(right, r);
}

/**
 * Percent-encode value like the original raw text did. What value shares with the original's decoded
 * text at either end keeps the original's bytes; each character in between is written the way the
 * original wrote it nearest the splice (a Rest.li `urn%3Ali%3A...` keeps its colons encoded while the
 * `(key:value)` colons around it stay literal). `own`: original is the value's own raw text; otherwise
 * (a new key, an empty value judged by the whole query) its bytes only decide each character, so no
 * `&` or `=` of other pairs is copied in.
 */
function encodeLike(value: string, original: string, plusIsSpace: boolean, own = true): string {
  // text that does not decode keeps none of its bytes, but they still decide each character
  const decoded = own ? units(original, plusIsSpace) : undefined;
  const us = decoded ?? [];
  let a = 0;
  let start = 0;
  while (a < us.length && value.startsWith(us[a]!.text, start)) start += us[a++]!.text.length;
  let b = us.length;
  let end = value.length;
  while (b > a && end - us[b - 1]!.text.length >= start && value.endsWith(us[b - 1]!.text, end))
    end -= us[--b]!.text.length;
  const join = (from: number, to: number) =>
    us
      .slice(from, to)
      .map((u) => u.raw)
      .join("");
  const [left, replaced, right] = [join(0, a), decoded ? join(a, b) : original, join(b, us.length)];
  let middle = "";
  // the three texts are fixed for the splice, so each character's answer is too: asked once, not per use
  const nearby = new Map<string, boolean | undefined>();
  const encodedHere = (ch: string) => {
    if (!nearby.has(ch)) nearby.set(ch, encodedNearby(ch, replaced, left, right));
    return nearby.get(ch);
  };
  for (const ch of value.slice(start, end)) {
    const plain = encodeURIComponent(ch);
    if (ch === " ") middle += plusIsSpace && original.includes("+") ? "+" : "%20";
    else if (ch.charCodeAt(0) >= 0x80 || "%&=#+".includes(ch)) middle += plain;
    else if (plain === ch && !"!'()*~".includes(ch)) middle += ch;
    else {
      const encoded = encodedHere(ch) ?? plain !== ch;
      middle += encoded ? `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}` : ch;
    }
  }
  return left + middle + right;
}

/* ------------------------------------------------------------ root layers */

function splitUrl(url: string) {
  const hashAt = url.indexOf("#");
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const noHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const qAt = noHash.indexOf("?");
  const base = qAt < 0 ? noHash : noHash.slice(0, qAt);
  const query = qAt < 0 ? undefined : noHash.slice(qAt + 1);
  const schemeEnd = base.indexOf("//");
  const pathAt = base.indexOf("/", schemeEnd < 0 ? 0 : schemeEnd + 2);
  const origin = pathAt < 0 ? base : base.slice(0, pathAt);
  const segments = pathAt < 0 ? [] : base.slice(pathAt + 1).split("/");
  return { origin, segments, query, hash };
}

function joinUrl(u: ReturnType<typeof splitUrl>): string {
  const path = u.segments.length ? `/${u.segments.join("/")}` : "";
  return `${u.origin}${path}${u.query === undefined ? "" : `?${u.query}`}${u.hash}`;
}

interface Pair {
  rawKey: string;
  rawValue: string;
  key: string;
}

function parsePairs(raw: string): Pair[] {
  if (!raw) return [];
  return raw.split("&").map((p) => {
    const eq = p.indexOf("=");
    const rawKey = eq < 0 ? p : p.slice(0, eq);
    return { rawKey, rawValue: eq < 0 ? "" : p.slice(eq + 1), key: decode(rawKey, true) };
  });
}

/** The n-th pair with that key. */
function nthPair(pairs: Pair[], key: string, n: number): number {
  for (let i = 0; i < pairs.length; i++) if (pairs[i]!.key === key && n-- === 0) return i;
  return -1;
}

/** Rewrite one pair (the n-th with that key) in a raw a=b&c=d string; untouched pairs keep their bytes. */
function setPair(raw: string, key: string, value: string, n = 0): string {
  const parts = raw ? raw.split("&") : [];
  const pairs = parsePairs(raw);
  const idx = nthPair(pairs, key, n);
  if (idx < 0) {
    parts.push(`${encodeURIComponent(key)}=${encodeLike(value, raw, true, false)}`);
  } else {
    const p = pairs[idx]!;
    parts[idx] =
      `${p.rawKey}=${p.rawValue ? encodeLike(value, p.rawValue, true) : encodeLike(value, raw, true, false)}`;
  }
  return parts.join("&");
}

interface MultipartPart {
  name: string;
  value: string;
  start: number;
  end: number;
  hasFilename: boolean;
  /** the part's own header lines, without the blank line after them */
  head: string;
  delimiter: number;
  headStart: number;
  nextDelimiter: number;
}

/** The request's Content-Type, whatever case its header name has; "" without one. */
const contentTypeOf = (req: Request) =>
  Object.entries(req.headers).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";

function multipartBoundary(req: Request): string | undefined {
  const ct = contentTypeOf(req);
  const m = /(?:^|[;\s])boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(ct);
  return (m?.[1] ?? m?.[2])?.trim() || undefined;
}

/** The index just past a delimiter line, including its optional horizontal transport padding. */
function endOfDelimiterLine(text: string, delim: string, at: number): number | undefined {
  let i = at + delim.length;
  const closing = text.startsWith("--", i);
  if (closing) i += 2;
  while (text[i] === " " || text[i] === "\t") i++;
  if (i >= text.length) return i;
  if (text.startsWith("\r\n", i)) return i + 2;
  if (text[i] === "\n") return i + 1;
  return undefined;
}

/** A `--boundary` only delimits when it starts a line and the line ends there (or at `--`). */
function nextDelimiter(text: string, delim: string, from: number): number {
  for (let i = text.indexOf(delim, from); i >= 0; i = text.indexOf(delim, i + 1)) {
    if (i > 0 && text[i - 1] !== "\n") continue;
    if (endOfDelimiterLine(text, delim, i) !== undefined) return i;
  }
  return -1;
}

/** Multipart fields with the byte offsets of their values, so a rewrite keeps every other byte. */
function multipartParts(req: Request): MultipartPart[] | undefined {
  if (!isMultipartBody(req)) return undefined;
  const boundary = multipartBoundary(req);
  const body = req.body;
  if (!boundary || body === undefined) return undefined;
  const delim = `--${boundary}`;
  const parts: MultipartPart[] = [];
  let cursor = 0;
  let saw = false;
  for (;;) {
    const at = nextDelimiter(body, delim, cursor);
    if (at < 0) break;
    saw = true;
    const after = at + delim.length;
    if (body.startsWith("--", after)) return parts; // the closing delimiter
    const headStart = endOfDelimiterLine(body, delim, at);
    if (headStart === undefined) return undefined;
    const crlf = body.indexOf("\r\n\r\n", headStart);
    const lf = body.indexOf("\n\n", headStart);
    const headEnd = crlf >= 0 && (lf < 0 || crlf <= lf) ? crlf : lf;
    if (headEnd < 0) return undefined;
    const sep = body.startsWith("\r\n\r\n", headEnd) ? 4 : 2;
    const head = body.slice(headStart, headEnd);
    const name = /content-disposition:[^\r\n]*;\s*name="([^"]*)"/i.exec(head)?.[1];
    // A part without a quoted name="..." (or with name="") is malformed
    // multipart; refuse the whole body rather than partially parse it.
    if (!name) return undefined;
    const start = headEnd + sep;
    const endAt = nextDelimiter(body, delim, start);
    if (endAt < 0) return undefined;
    let end = endAt;
    // the line break before a delimiter belongs to it, but never one the part's own header separator used
    if (end - 2 >= start && body.startsWith("\r\n", end - 2)) end -= 2;
    else if (end - 1 >= start && body[end - 1] === "\n") end -= 1;
    parts.push({
      name,
      value: body.slice(start, end),
      start,
      end,
      hasFilename: /(?:^|[;\s])filename\*?=/i.test(head),
      head,
      delimiter: at,
      headStart,
      nextDelimiter: endAt,
    });
    // the end delimiter is the next part's opening delimiter; keep it for the next pass
    cursor = endAt;
  }
  return saw ? parts : undefined;
}

/** A multipart part that carried a filename in the captured request: a caller's file, not a text field. */
export interface MultipartFileField {
  field: string;
  index?: number;
  filename: string;
  type: string;
}

const quotedFilename = /(?:^|[;\s])filename="([^"]*)"/i;

/** The file parts of a captured multipart request, in body order. */
export function multipartFileFields(req: Request): MultipartFileField[] {
  const parts = multipartParts(req) ?? [];
  const counts = new Map<string, number>();
  for (const { name } of parts) counts.set(name, (counts.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return parts.flatMap((p) => {
    const index = seen.get(p.name) ?? 0;
    seen.set(p.name, index + 1);
    const filename = quotedFilename.exec(p.head)?.[1] ?? "file";
    if (!p.hasFilename || (filename === "" && p.value === "")) return [];
    return [
      {
        field: p.name,
        ...(counts.get(p.name)! > 1 ? { index } : {}),
        filename: filename || "file",
        type: /content-type:\s*([^\r\n]+)/i.exec(p.head)?.[1]?.trim() || "application/octet-stream",
      },
    ];
  });
}

/** A filled request whose multipart body holds a caller's bytes; `body` is still the template. */
export interface RequestWithFileBody extends Request {
  bodyBytes?: Uint8Array;
}

/**
 * Replace one multipart part's text with the caller's file. The boundary is regenerated, so the
 * bytes cannot collide with the template's; every other part keeps its own header and bytes.
 */
export function setFilePart(req: Request, field: string, file: FileArg): RequestWithFileBody {
  return setFileParts(req, new Map([[field, file]]));
}

export function setFileParts(req: Request, files: ReadonlyMap<string, FileArg>): RequestWithFileBody {
  return replaceFileParts(
    req,
    [...files].map(([field, file]) => ({ field, file })),
  );
}

export function setFileSlots(
  req: Request,
  files: ReadonlyMap<string, FileArg>,
  omit: Step[] = [],
): RequestWithFileBody {
  return replaceFileParts(
    req,
    [...files].map(([slot, file]) => {
      const [, index, field] = /^multipart(?:\[(\d+)\])?:(.+)$/.exec(slot)!;
      return { field: field!, ...(index === undefined ? {} : { index: Number(index) }), file };
    }),
    omit,
  );
}

function replaceFileParts(
  req: Request,
  files: { field: string; index?: number; file: FileArg }[],
  omit: Step[] = [],
): RequestWithFileBody {
  const boundary = multipartBoundary(req);
  const parts = multipartParts(req);
  if (!boundary || !parts?.length || req.body === undefined) throw new Error("no multipart body for the files");
  const gone = new Set(
    omit
      .map(parseStep)
      .filter(([k]) => k === "form")
      .map(([, name, n]) => parts.filter((p) => p.name === name)[n]),
  );
  const replacements = new Map<MultipartPart, FileArg>();
  for (const { field, index, file } of files) {
    const hits = parts.filter((p) => p.name === field);
    if (index === undefined && hits.length !== 1)
      throw new Error(`multipart field ${JSON.stringify(field)} appears ${hits.length} times; expected once`);
    const part = hits[index ?? 0];
    if (!part?.hasFilename)
      throw new Error(`multipart field ${JSON.stringify(field)} is not a file part at that index`);
    if (replacements.has(part))
      throw new Error(`more than one file param fills multipart field ${JSON.stringify(field)}`);
    replacements.set(part, file);
  }
  const next = randomBytes(16).toString("hex");
  const safeName = (s: string) => s.replace(/[\r\n"]/g, "");
  const chunks: Uint8Array[] = [];
  const body = req.body;
  let cursor = 0;
  const rewriteDelimiter = (at: number) => {
    chunks.push(Buffer.from(body.slice(cursor, at + 2)), Buffer.from(next));
    cursor = at + 2 + boundary.length;
  };
  for (const p of parts) {
    if (gone.has(p)) {
      chunks.push(Buffer.from(body.slice(cursor, p.delimiter)));
      cursor = p.nextDelimiter;
      continue;
    }
    rewriteDelimiter(p.delimiter);
    const file = replacements.get(p);
    if (file) {
      const eol = body.slice(p.start - 4, p.start) === "\r\n\r\n" ? "\r\n" : "\n";
      chunks.push(
        Buffer.from(body.slice(cursor, p.headStart)),
        Buffer.from(
          `Content-Disposition: form-data; name="${safeName(p.name)}"; filename="${safeName(file.name)}"${eol}` +
            `Content-Type: ${file.type.replace(/[\r\n]/g, "")}${eol}${eol}`,
        ),
        Buffer.from(file.data, "base64"),
      );
      if (p.end === p.nextDelimiter) chunks.push(Buffer.from(eol));
      cursor = p.end;
    }
  }
  rewriteDelimiter(parts.at(-1)!.nextDelimiter);
  chunks.push(Buffer.from(body.slice(cursor)));
  const headers = { ...req.headers };
  const type = Object.keys(headers).find((k) => k.toLowerCase() === "content-type");
  if (!type) throw new Error("a multipart body has no Content-Type");
  headers[type] = headers[type]!.replace(/(^|[;\s])(boundary=)(?:"[^"]*"|[^;\s]+)/i, `$1$2${next}`);
  for (const k of Object.keys(headers)) if (k.toLowerCase() === "content-length") delete headers[k];
  return { ...req, headers, bodyBytes: Buffer.concat(chunks) };
}

export function withoutMultipartFileData(req: Request): Request {
  const parts = multipartParts(req)?.filter((p) => p.hasFilename);
  if (!parts?.length || req.body === undefined) return req;
  let body = req.body;
  for (const p of parts.reverse()) {
    body = body.slice(0, p.start) + body.slice(p.end);
    // Keep a nameless upload distinguishable from an unselected input after dropping its bytes.
    if (p.value !== "" && quotedFilename.exec(p.head)?.[1] === "") {
      const head = p.head.replace(quotedFilename, (match) => `${match.slice(0, -1)}file"`);
      body = body.slice(0, p.headStart) + head + body.slice(p.headStart + p.head.length);
    }
  }
  return { ...req, body };
}

export function isFormBody(req: Request): boolean {
  return /application\/x-www-form-urlencoded/i.test(contentTypeOf(req));
}
function isMultipartBody(req: Request): boolean {
  return /multipart\/form-data/i.test(contentTypeOf(req));
}

function parseStep(step: Step): [string, string, number] {
  const i = step.indexOf(":");
  const [kind, arg] = i < 0 ? [step, ""] : [step.slice(0, i), step.slice(i + 1)];
  const m = /^(query|form)\[(\d+)\]$/.exec(kind);
  return m ? [m[1]!, arg, Number(m[2])] : [kind, arg, 0];
}

/** The text at a root step and how to write it back. */
function rootLayer(req: Request, step: Step): { value: string | undefined; put: (v: string) => Request } {
  const [kind, arg, n] = parseStep(step);
  switch (kind) {
    case "path": {
      const u = splitUrl(req.url);
      const i = Number(arg);
      const raw = u.segments[i];
      return {
        value: raw === undefined ? undefined : decode(raw, false),
        put: (v) => {
          if (raw === undefined) throw new Error(`no path segment ${i} in ${req.url}`);
          const seg = encodeLike(v, raw, false);
          // "." and ".." name no segment: a URL parser drops them, ".." with the segment before it
          if (/^(?:\.|%2e){1,2}$/i.test(seg))
            throw new Error(`path segment ${i} cannot be ${JSON.stringify(v)}: a URL reads it as another address`);
          u.segments[i] = seg;
          return { ...req, url: joinUrl(u) };
        },
      };
    }
    case "query": {
      const u = splitUrl(req.url);
      const pairs = parsePairs(u.query ?? "");
      const p = pairs[nthPair(pairs, arg, n)];
      return {
        value: p ? decode(p.rawValue, true) : undefined,
        put: (v) => ({ ...req, url: joinUrl({ ...u, query: setPair(u.query ?? "", arg, v, n) }) }),
      };
    }
    case "header": {
      const name = arg.toLowerCase();
      return {
        value: req.headers[name],
        put: (v) => ({ ...req, headers: { ...req.headers, [name]: v } }),
      };
    }
    case "form": {
      const parts = multipartParts(req);
      if (isMultipartBody(req) && !parts)
        throw new Error("a multipart form body cannot be parsed; refusing to rewrite it as URL-encoded");
      if (parts) {
        const part = parts.filter((p) => p.name === arg)[n];
        return {
          value: part?.value,
          put: (v) => {
            if (!part) throw new Error(`no multipart form field ${JSON.stringify(arg)} in the body`);
            const text = asText(v);
            // anywhere, not only as a whole line: servers differ in what they read as a delimiter
            if (text.includes(`--${multipartBoundary(req)!}`))
              throw new Error(`multipart form field ${JSON.stringify(arg)} cannot hold the body's multipart boundary`);
            return { ...req, body: req.body!.slice(0, part.start) + text + req.body!.slice(part.end) };
          },
        };
      }
      const pairs = parsePairs(req.body ?? "");
      const p = pairs[nthPair(pairs, arg, n)];
      return {
        value: p ? decode(p.rawValue, true) : undefined,
        put: (v) => ({ ...req, body: setPair(req.body ?? "", arg, v, n) }),
      };
    }
    case "body":
      return { value: req.body, put: (v) => ({ ...req, body: v }) };
    default:
      throw new Error(`step "${step}" is not a request layer (path, query, header, form, body)`);
  }
}

function jsonPointer(step: Step): string {
  const [kind, arg] = parseStep(step);
  if (kind !== "json") throw new Error(`step "${step}" must be json:<pointer> below the request layer`);
  return arg;
}

/* ----------------------------------------------------------------- public */

export function getAt(req: Request, steps: Step[]): unknown {
  const [first, ...rest] = steps;
  if (first === undefined) throw new Error("empty step path");
  let text = rootLayer(req, first).value;
  if (text === undefined) return undefined;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "b64") {
      text = fromB64(text);
      continue;
    }
    const [a, b] = locate(text, jsonPointer(rest[i]!));
    const v = parseJson(text.slice(a, b));
    if (i === rest.length - 1) return v;
    if (typeof v !== "string") throw new Error(`${rest[i]} is not a JSON string, cannot descend`);
    text = v;
  }
  return text;
}

const B64 = /^[A-Za-z0-9+/_-]{16,}={0,2}$/;
const fromB64 = (s: string) => Buffer.from(s, "base64").toString("utf8");
/** Encode like the original: base64url when it used - or _, padding only when it had some. */
function toB64Like(text: string, original: string): string {
  const url = /[-_]/.test(original);
  const out = Buffer.from(text, "utf8").toString(url ? "base64url" : "base64");
  return original.endsWith("=") ? out.padEnd(Math.ceil(out.length / 4) * 4, "=") : out.replace(/=+$/, "");
}

function setNested(text: string, steps: Step[], value: unknown): string {
  const [step, ...rest] = steps;
  if (step === "b64") return toB64Like(rest.length ? setNested(fromB64(text), rest, value) : asText(value), text);
  const [a, b] = locate(text, jsonPointer(step!));
  let replacement: string;
  if (rest.length) {
    const inner = JSON.parse(text.slice(a, b)) as unknown;
    if (typeof inner !== "string") throw new Error(`${step} is not a JSON string, cannot descend`);
    replacement = JSON.stringify(setNested(inner, rest, value));
  } else {
    replacement = toJson(value);
  }
  return text.slice(0, a) + replacement + text.slice(b);
}

/** Return a copy of req with value written at steps. A whole JSON leaf keeps the value's native type. */
export function setAt(req: Request, steps: Step[], value: unknown): Request {
  const [first, ...rest] = steps;
  if (first === undefined) throw new Error("empty step path");
  const layer = rootLayer(req, first);
  if (!rest.length) return layer.put(asText(value));
  if (layer.value === undefined) throw new Error(`nothing at ${first}`);
  return layer.put(setNested(layer.value, rest, value));
}

/** `req` without these query or form keys (steps as in a slot's `at`); every other byte of it stays. */
export function withoutKeys(req: Request, steps: Step[]): Request {
  const keys = (kind: string) => steps.map(parseStep).filter(([k]) => k === kind);
  const drop = (raw: string, kind: string) => {
    const pairs = parsePairs(raw);
    const gone = new Set(keys(kind).map(([, key, n]) => nthPair(pairs, key, n)));
    return raw
      .split("&")
      .filter((_, i) => !gone.has(i))
      .join("&");
  };
  const u = splitUrl(req.url);
  if (keys("query").length && u.query)
    req = { ...req, url: joinUrl({ ...u, query: drop(u.query, "query") || undefined }) };
  if (!keys("form").length || !req.body) return req;
  const parts = multipartParts(req);
  if (!parts) return { ...req, body: drop(req.body, "form") };
  const gone = new Set(keys("form").map(([, name, n]) => parts.filter((p) => p.name === name)[n]));
  let body = req.body;
  for (const p of parts.reverse()) if (gone.has(p)) body = body.slice(0, p.delimiter) + body.slice(p.nextDelimiter);
  return { ...req, body };
}

/**
 * Replace `{name}` for names present in vars; anything else (e.g. minified GraphQL `{id}`) stays.
 * `{{` and `}}` are literal braces, so a learned template can hold text like `{name}` verbatim.
 */
export function fillTemplate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{|\}\}|\{([^{}]+)\}/g, (m, k: string | undefined) =>
    k === undefined ? m[0]! : vars[k] === undefined ? m : asText(vars[k]),
  );
}

/** The names in a template's `{name}` holes; `{{` and `}}` are braces, and refs are names too. */
export const holesOf = (template: string): string[] =>
  [...template.matchAll(/\{\{|\}\}|\{([^{}]+)\}/g)].flatMap((m) => (m[1] ? [m[1]] : []));

/** The `{cookie:x}`/`{session:x}` holes of a template: a param's leaf can carry a credential too. */
export const templateRefs = (template: string): string[] =>
  [...template.matchAll(/\{\{|\}\}|\{((?:cookie|session):[^{}]+)\}/g)].flatMap((m) => (m[1] ? [m[1]] : []));

/** What a slot (an op's or its lookup's) takes from the session: the ref that fills its whole leaf, then its template's. */
export const slotRefs = (s: { ref?: string; template?: string }): string[] => [
  ...(s.ref ? [s.ref] : []),
  ...templateRefs(s.template ?? ""),
];

/** A slot a cookie or session value fills, whole or as a hole in its template. */
export const holdsRef = (s: { ref?: string; template?: string }) => slotRefs(s).length > 0;

/** Literal text as a template: every brace doubled. */
export const escapeTemplate = (text: string) => text.replace(/[{}]/g, (c) => c + c);

/**
 * How a value is written inside a templated leaf: "url" percent-encodes it (the leaf is a URL, so
 * the arg sits one encoding layer deeper: a referer, a next= path), "json" escapes it for a JSON
 * string literal (an inline GraphQL `search(q: "{q}")`).
 */
export type Escape = "url" | "json";

export function escapeValue(v: unknown, escape: Escape | undefined): string {
  const s = asText(v);
  if (escape === "url") return encodeURIComponent(s);
  if (escape === "json") return JSON.stringify(s).slice(1, -1);
  return s;
}

/** fillTemplate with every var escaped for the leaf's encoding layer. */
export function fillSlotTemplate(template: string, vars: Record<string, unknown>, escape?: Escape): string {
  if (!escape) return fillTemplate(template, vars);
  return fillTemplate(
    template,
    Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v === undefined ? v : escapeValue(v, escape)])),
  );
}

/**
 * Deeper than any request a real page sends, and a bound the walk needs: `visit` recurses once per
 * level, so a document nested past this would overflow the stack instead of answering.
 */
const MAX_JSON_DEPTH = 200;
/** JSON inside a string, inside a string: a field carrying JSON is real, a tower of them is not. */
const MAX_JSON_LAYERS = 4;

/**
 * Where a walk stopped at one of its bounds. Nothing past the bound was read, so a caller that must
 * judge a request whole (a guard, the shared-spec rules) refuses on it rather than trust what it saw.
 */
export type WalkNotes = { stopped?: "depth" | "layers" };

/** Walk the leaves of s, the JSON text `holder` holds at `at`, into out. False when s is not JSON. */
function walkJsonString(s: string, at: Step[], out: Leaf[], holder: Leaf, layer: number, notes?: WalkNotes): boolean {
  const start = skipWs(s, 0);
  if (s[start] !== "{" && s[start] !== "[") return false;
  try {
    JSON.parse(s);
  } catch {
    return false;
  }
  if (layer >= MAX_JSON_LAYERS) {
    if (notes) notes.stopped ??= "layers";
    return true;
  }
  // returns the index just past the value at i, so each byte is scanned once however deep it sits
  const visit = (i: number, ptr: string, depth: number): number => {
    const c = s[i];
    if (c === "{" || c === "[") {
      if (depth >= MAX_JSON_DEPTH) {
        if (notes) notes.stopped ??= "depth";
        return jsonValueEnd(s, i);
      }
      const seen = new Set<string>();
      return eachChild(s, i, (key, child) => {
        const p = `${ptr}/${escapeToken(key)}`;
        // noted where the object is walked: a repeated key may hold no leaf at all ({} twice)
        if (c === "{" && seen.has(key)) {
          holder.repeated ??= [];
          holder.repeated.push([...at, `json:${p}`]);
        }
        seen.add(key);
        return visit(child, p, depth + 1);
      });
    }
    const end = jsonValueEnd(s, i);
    const span = s.slice(i, end);
    const steps = [...at, `json:${ptr}`];
    if (c === '"') {
      const leaf: Leaf = { at: steps, value: JSON.parse(span) as string, type: "string" };
      out.push(leaf);
      walkInner(leaf, out, layer + 1, notes);
    } else {
      out.push({ at: steps, value: span, type: c === "t" || c === "f" ? "boolean" : c === "n" ? "null" : "number" });
    }
    return end;
  };
  visit(start, "", 0);
  return true;
}

/** A string leaf that holds JSON, directly or base64-encoded, is a container: its leaves follow it in out. */
function walkInner(leaf: Leaf, out: Leaf[], layer = 0, notes?: WalkNotes): void {
  const s = leaf.value;
  if (walkJsonString(s, leaf.at, out, leaf, layer, notes)) leaf.container = true;
  else if (B64.test(s)) {
    const text = fromB64(s);
    // only a clean round trip counts: a hash or token decodes to bytes that are not JSON text
    const clean =
      /^\s*[[{]/.test(text) &&
      Buffer.from(text, "utf8").toString("base64").replace(/=+$/, "") ===
        s.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    if (clean && walkJsonString(text, [...leaf.at, "b64"], out, leaf, layer, notes)) leaf.container = true;
  }
}

/**
 * Every decoded leaf of the request with its step path, including JSON inside strings, recursively.
 * `notes` says where the walk stopped at its bound: a caller judging the request whole must refuse on it.
 */
export function walk(req: Request, notes?: WalkNotes): Leaf[] {
  const out: Leaf[] = [];
  const add = (at: Step[], value: string) => {
    const leaf: Leaf = { at, value, type: "string" };
    out.push(leaf);
    walkInner(leaf, out, 0, notes);
  };
  const u = splitUrl(req.url);
  u.segments.forEach((seg, i) => {
    if (seg) add([`path:${i}`], decode(seg, false));
  });
  // A repeated key (tag=a&tag=b) is walked at every occurrence: query:tag, query[1]:tag, ...
  const pairs = (kind: string, raw: string) => {
    const seen = new Map<string, number>();
    for (const p of parsePairs(raw)) {
      const n = seen.get(p.key) ?? 0;
      seen.set(p.key, n + 1);
      add([n ? `${kind}[${n}]:${p.key}` : `${kind}:${p.key}`], decode(p.rawValue, true));
    }
  };
  pairs("query", u.query ?? "");
  for (const [name, value] of Object.entries(req.headers)) add([`header:${name.toLowerCase()}`], value);
  if (req.body !== undefined && req.body !== "") {
    const parts = multipartParts(req);
    if (parts) {
      const seen = new Map<string, number>();
      for (const part of parts) {
        // counted before the skip, so the index matches rootLayer's, which counts file parts too
        const n = seen.get(part.name) ?? 0;
        seen.set(part.name, n + 1);
        if (part.hasFilename) continue;
        add([n ? `form[${n}]:${part.name}` : `form:${part.name}`], part.value);
      }
    } else if (isFormBody(req) && !/^\s*[[{]/.test(req.body)) {
      // Some clients (Algolia's) send a JSON body labeled form-urlencoded to skip the CORS preflight.
      pairs("form", req.body);
    } else {
      add(["body"], req.body);
    }
  }
  return out;
}
