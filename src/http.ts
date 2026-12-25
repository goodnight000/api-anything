/** Tier 1: fill the stored template and send it with Node fetch. */
import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import type { Transform } from "node:stream";
import * as zlib from "node:zlib";
import type { SendBudget } from "./budget.js";
import {
  asText,
  decode,
  fillSlotTemplate,
  holdsRef,
  type RequestWithFileBody,
  setAt,
  setFileSlots,
  slotRefs,
  templateRefs,
  walk,
  withoutKeys,
} from "./codec.js";
import { isHtmlType } from "./extract.js";
import { answersFile, fileCap } from "./files.js";
import { matches } from "./match.js";
import { CleartextRefused, hasRawZstd, refuseCleartext, siteFetch } from "./proxy.js";
import { credentialName, SESSION_HEADER } from "./secrets.js";
import { cookieHeaderFor, cookieValue, insecureSet, parseSetCookie, type Session } from "./session.js";
import type { Match, Operation, Param, Request } from "./spec.js";
import { reserveSend } from "./store.js";
import { carriesField, isEventStream, STREAM_IDLE_MS, STREAM_MAX_MS, type StreamCut, streamCut } from "./stream.js";
import type { FileArg, StoredCookie } from "./types.js";
import { badAddress, graphqlDocuments, notARead, writesGraphql } from "./vet.js";

/**
 * The most of one tier-1 response body read from the network, and the most a zstd body this module
 * decodes may grow to. A shared spec may point at any public host, so the body is cut off while it
 * streams, before parsing and extraction see it. Decoding and parsing what is kept still allocate
 * more than this.
 *
 * 32 MiB stays the default: the bundled reads measure at most 2.07 MiB (google-flights logged out,
 * 2026-12-12; then amazon 1.37 MiB, wikipedia 0.76 MiB), but a read that answers a file can hold
 * tens of MB (issue #291). A host that would rather bound the
 * memory one call may hold than accept that headroom sets `API_ANYTHING_MAX_BODY_BYTES`, in bytes.
 */
export const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;

/** The largest a cap may ask for: a typo should not let one answer hold a gigabyte. */
export const MAX_BODY_CAP = 256 * 1024 * 1024;

/**
 * `raw` as a byte cap: a positive whole number of bytes, no larger than `MAX_BODY_CAP`. Anything else
 * is refused with a line on stderr and the default, so a typo cannot silently change the bound.
 */
export function bodyCap(raw = process.env.API_ANYTHING_MAX_BODY_BYTES): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_MAX_BODY_BYTES;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_BODY_CAP) {
    console.error(
      `api-anything: API_ANYTHING_MAX_BODY_BYTES=${JSON.stringify(raw)} is not a byte count between 1 and ${sizeLabel(MAX_BODY_CAP)}; using ${sizeLabel(DEFAULT_MAX_BODY_BYTES)}`,
    );
    return DEFAULT_MAX_BODY_BYTES;
  }
  return n;
}

export const MAX_BODY_BYTES = bodyCap();

/** A response body past `MAX_BODY_BYTES`: the site gives the same answer again, so no retry or tier helps. */
export class BodyTooLarge extends Error {}
export class BrokenCompression extends TypeError {}

/** `n` bytes as a person reads it: whole MiB keep the familiar name, anything else is bytes. */
export function sizeLabel(n: number): string {
  const mib = n / 1024 / 1024;
  return Number.isInteger(mib) ? `${mib} MiB` : `${n} bytes`;
}

/** How a reader raises the bound, as a refusal ends: naming the variable, and the most it may ask for. */
export function capHint(cap = MAX_BODY_BYTES): string {
  return cap === DEFAULT_MAX_BODY_BYTES
    ? " (set API_ANYTHING_MAX_BODY_BYTES to raise it)"
    : ` (API_ANYTHING_MAX_BODY_BYTES is set; its most is ${sizeLabel(MAX_BODY_CAP)})`;
}

const CAP_HINT = capHint();

/** The refusal of a body of `bytes` (or more) over `cap`. */
export const bodyOver = (bytes: number, cap = MAX_BODY_BYTES) =>
  new BodyTooLarge(
    `the response is ${bytes} bytes, over the ${sizeLabel(cap)} cap on a response; refused before reading it all`,
  );

/**
 * An application guardrail for large URLs, which can hit request-line limits before a server can
 * give a useful error. The server's actual limit can differ.
 */
export const MAX_URL_BYTES = 16 * 1024;

export interface Sent {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** final URL after redirects */
  url: string;
  ms: number;
  /** the first answer was a redirect: the server took the request (a write's POST ran); false when it was not */
  redirected?: boolean;
  /** cookies the answers set (every hop), for the jar */
  setCookies?: StoredCookie[];
  /** the body is the part of an event stream read before a bound: why it stopped (stream.ts) */
  truncated?: string;
  /** a file read's answer that is the file (files.ts): its bytes, and `body` is empty */
  bytes?: Uint8Array;
}

/** `jar` with each of `set` in place of the cookie of its name, domain and path, as a browser keeps them. */
export function withCookies(jar: StoredCookie[], set: StoredCookie[]): StoredCookie[] {
  let out = jar;
  for (const c of set)
    out = [
      ...out.filter(
        (x) => !(x.name === c.name && x.domain.toLowerCase() === c.domain.toLowerCase() && x.path === c.path),
      ),
      c,
    ];
  return out;
}

export interface SendOptions {
  /** pacing key; normally the site name */
  site: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** gap between requests to one site, ±30% (default 1 s); 0 sends without pacing */
  minIntervalMs?: number;
  /** a signed-out read at the default interval: a few in a row go at once (`pace`) */
  burst?: number;
  /** called when the send waited for its slot, before it goes: throws when the site said stop meanwhile */
  afterWait?: () => void;
  /**
   * someone else's spec, or a candidate verified in the background: the request and every redirect hop
   * must be https to a public host (`badAddress`) that resolves to no loopback, private, link-local,
   * CGNAT or unique-local address (`publicAddress`). Tiers 2 and 3 are the browser's, which this does
   * not reach.
   */
  publicOnly?: boolean;
  /** the call's seed for its gen slots (`buildRequest`) */
  gen?: string;
  /** the site's budget, checked and counted at the send (`pace`) */
  budget?: SendBudget;
  /** the caller's file params, by param name; bytes stay in memory (http.ts `buildRequest`) */
  files?: Record<string, FileArg>;
}

/** How a public-only send resolves a host before connecting; tests replace it, since they stay off the network. */
export const resolver = {
  lookup: (host: string): Promise<{ address: string }[]> => lookup(host, { all: true, verbatim: true }),
};

/** An IPv4 address as 4 numbers, or undefined. */
const octets = (ip: string) => (isIPv4(ip) ? ip.split(".").map(Number) : undefined);

/**
 * An address no public-only request may reach: this host (0/8, 127/8, ::, ::1), the private ranges
 * (10/8, 172.16/12, 192.168/16), link-local (169.254/16, fe80::/10), CGNAT (100.64/10), unique-local
 * (fc00::/7), multicast and reserved (224/3, ff00::/8); an IPv4-mapped or NAT64 IPv6 address by the
 * IPv4 address inside it.
 */
export function privateAddress(ip: string): boolean {
  const v4 = octets(ip);
  if (v4) {
    const [a, b] = v4 as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (!isIPv6(ip)) return true;
  const h = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const tail = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(h)?.[1];
  if (tail) return privateAddress(tail);
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
  if (hex) {
    const n = (Number.parseInt(hex[1]!, 16) << 16) | Number.parseInt(hex[2]!, 16);
    return privateAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."));
  }
  if (h === "::" || h === "::1") return true;
  const first = Number.parseInt(h.split(":")[0] || "0", 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

/**
 * Why a public-only request may not go to `url`, or undefined when it may: `badAddress`, then every
 * address the host resolves to. ponytail: fetch resolves the host again when it connects, so a DNS
 * answer that changes in between (rebinding) is not caught; pin the address in an undici dispatcher if
 * that is ever needed.
 */
export async function publicAddress(url: string, signal?: AbortSignal): Promise<string | undefined> {
  const bad = badAddress(url);
  if (bad) return bad;
  const host = new URL(url).hostname;
  let found: { address: string }[];
  try {
    found = await lookupHost(host, signal);
  } catch (e) {
    signal?.throwIfAborted();
    return `has a host that does not resolve (${host}: ${(e as { code?: string }).code ?? (e as Error).message})`;
  }
  if (!found.length) return `has a host that does not resolve (${host})`;
  const inside = found.find((a) => privateAddress(a.address));
  return inside ? `has a host that resolves to the non-public address ${inside.address} (${host})` : undefined;
}

/** A public-only request whose own address is not public: nothing was sent. */
export class AddressRefused extends Error {}

/** Throws `AddressRefused` when `url`, the first address a public-only request of `op` goes to, is not public. */
export async function refusePrivate(op: Operation, url: string): Promise<void> {
  const bad = await publicAddress(url);
  if (bad) throw new AddressRefused(`not sending ${op.name}: ${new URL(url).origin} ${bad}`);
}

/** Throws `RedirectRefused` when the next hop of a public-only request is not public. */
export async function refusePrivateHop(hop: Request, status: number, signal?: AbortSignal): Promise<void> {
  const bad = await publicAddress(hop.url, signal);
  if (bad)
    throw new RedirectRefused(`not following the HTTP ${status} redirect to ${new URL(hop.url).origin}: it ${bad}`);
}

/** Why a redirect hop goes to a private address, or undefined when it does not. The hop is the
 * server's choice, so this is narrower than `publicAddress`: no https or public-host rule, only
 * "this address is inside the caller's own network", literal or resolved. */
async function privateHop(url: string, signal: AbortSignal): Promise<string | undefined> {
  const host = new URL(url).hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return "is a loopback host (localhost)";
  const address = host.replace(/^\[|\]$/g, "");
  if (isIPv4(address) || isIPv6(address)) return privateAddress(address) ? `is a private address (${host})` : undefined;
  let found: { address: string }[];
  try {
    found = await lookupHost(host, signal);
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
  const inside = found.find((a) => privateAddress(a.address));
  return inside ? `resolves to a private address ${inside.address} (${host})` : undefined;
}

async function lookupHost(host: string, signal?: AbortSignal): Promise<{ address: string }[]> {
  if (!signal) return resolver.lookup(host);
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([resolver.lookup(host), stopped]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Throws `RedirectRefused` when a redirect hop of any tier-1 call goes to a private address
 * on another host than the request first went to. Same-host hops (a dev server's own
 * redirects) stay allowed: the user's spec chose that host already. */
export async function refusePrivateRedirectHop(
  hop: Request,
  status: number,
  firstUrl: string,
  signal: AbortSignal,
): Promise<void> {
  if (new URL(hop.url).hostname.toLowerCase() === new URL(firstUrl).hostname.toLowerCase()) return;
  const bad = await privateHop(hop.url, signal);
  if (bad)
    throw new RedirectRefused(`not following the HTTP ${status} redirect to ${new URL(hop.url).origin}: it ${bad}`);
}

/** Whether a decimal or exponent literal's exact value is past the largest safe integer (2^53 - 1) in size. */
function pastSafeInteger(v: string): boolean {
  const [, int = "", frac = "", exp = "0"] = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(v) ?? [];
  const digits = (int + frac).replace(/^0+/, "");
  const shift = Number(exp) - frac.length;
  // The limit has 16 digits: a value with more is past it, one with fewer is under it, and only 16 needs comparing.
  const places = digits.length + shift;
  if (!digits || places !== 16) return !!digits && places > 16;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  return shift >= 0 ? BigInt(digits) * 10n ** BigInt(shift) > max : BigInt(digits) > max * 10n ** BigInt(-shift);
}

/**
 * Coerce an arg to the param's declared type. A numeric string past the largest safe integer is
 * never rounded: plain digits become a bigint, and any other form is refused.
 */
function coerce(p: Param, v: unknown): unknown {
  const bad = () => new Error(`param "${p.name}" must be ${p.type}, got ${JSON.stringify(v)}`);
  switch (p.type) {
    case "number":
      if (typeof v === "number" || typeof v === "bigint") return v;
      if (typeof v === "string" && /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(v)) {
        if (!pastSafeInteger(v)) return Number(v);
        if (/^-?\d+$/.test(v)) return BigInt(v);
        // ponytail: also refuses 1e21, which a double holds; parse the exponent into a bigint if that form is needed
        throw new Error(
          `param "${p.name}" would lose precision: ${JSON.stringify(v)} is past 2^53 and would be sent as ${Number(v)}; write the integer as plain digits`,
        );
      }
      throw bad();
    case "boolean":
      if (typeof v === "boolean") return v;
      if (v === "true" || v === "false") return v === "true";
      throw bad();
    case "object":
    case "array":
      if (typeof v !== "string") return v;
      try {
        return JSON.parse(v);
      } catch {
        throw bad();
      }
    default:
      return typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  }
}

function resolveRef(ref: string, session: Session, url: string): string | undefined {
  const i = ref.indexOf(":");
  const name = ref.slice(i + 1);
  if (ref.startsWith("cookie:")) return cookieValue(session.cookies, name, url);
  const bound = session.valueHosts?.[name];
  return bound === undefined || bound === new URL(url).hostname.toLowerCase() ? session.values[name] : undefined;
}

function transform(v: string, t: "strip-quotes" | "url-decode" | undefined): string {
  if (t === "strip-quotes") return v.replace(/^"|"$/g, "");
  return t === "url-decode" ? decode(v, false) : v;
}

/**
 * The cookies `buildRequest` puts into `op`'s request through a `cookie:` ref, each with its value.
 * One can be a host-only cookie of another host of the site (`cookieValue`), which the request's
 * Cookie header never carries. Throws for a request address that is no URL.
 */
export function filledCookies(op: Pick<Operation, "request" | "slots">, session: Session): [string, string][] {
  const names = new Set(
    op.slots
      .flatMap(slotRefs)
      .filter((r) => r.startsWith("cookie:"))
      .map((r) => r.slice("cookie:".length)),
  );
  return [...names].flatMap((name): [string, string][] => {
    const value = cookieValue(session.cookies, name, op.request.url);
    return value ? [[name, value]] : [];
  });
}

/** The names of the stored, non-empty session values `buildRequest` puts into `op`'s request. */
export function filledValues(op: Pick<Operation, "request" | "slots">, session: Session): string[] {
  const refs = op.slots.flatMap(slotRefs);
  const filled = (ref: string) => {
    try {
      return !!resolveRef(ref, session, op.request.url);
    } catch {
      return !!session.values[ref.slice("session:".length)]; // an unparseable URL: count what is stored
    }
  };
  return [...new Set(refs.filter((r) => r.startsWith("session:") && filled(r)).map((r) => r.slice("session:".length)))];
}

/**
 * A gen slot's value: a UUID v4 drawn from `seed` and the slot's place, so every request one call
 * builds carries the same one. With no seed, a fresh one.
 */
function generated(seed: string | undefined, at: string[]): string {
  if (seed === undefined) return randomUUID();
  const b = createHash("sha256")
    .update(JSON.stringify([seed, at]))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The args a call runs with at every tier: a param the caller left out takes its default. */
export function withDefaults(op: Operation, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of op.params) {
    const v = args[p.name] ?? p.default;
    if (v !== undefined) out[p.name] = v;
  }
  return out;
}

/** The op's stored example args, with defaults; undefined when a required param has none. */
export function exampleArgs(op: Pick<Operation, "params">): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const p of op.params) {
    const v = p.example ?? p.default;
    if (v !== undefined) out[p.name] = v;
    else if (p.required) return undefined;
  }
  return out;
}

/** Why the args name a param the op doesn't take, or undefined: a misspelled optional arg would silently fall back to its default. */
export function unknownArgs(op: Operation, args: Record<string, unknown>): string | undefined {
  const file = op.params.find((p) => p.type === "file" && Object.hasOwn(args, p.name));
  if (file) return `file param ${JSON.stringify(file.name)} needs a separate file input`;
  const unknown = Object.keys(args).filter((k) => !op.params.some((p) => p.name === k));
  if (!unknown.length) return undefined;
  return `unknown arg ${unknown.join(", ")}; ${op.name} takes ${op.params.map((p) => p.name).join(", ") || "no args"}`;
}

/** What a value the param does not allow should be instead (its pattern, enum or bounds), or undefined when it is allowed. */
export function refusal(p: Pick<Param, "pattern" | "hint" | "enum" | "min" | "max">, text: string): string | undefined {
  if (p.pattern !== undefined && !new RegExp(`^(?:${p.pattern})$`).test(text))
    return p.hint ?? `a value matching /${p.pattern}/`;
  if (p.enum && !p.enum.includes(text)) return `one of ${p.enum.map((x) => JSON.stringify(x)).join(", ")}`;
  if (p.min === undefined && p.max === undefined) return undefined;
  const n = text.trim() === "" ? Number.NaN : Number(text);
  if (Number.isNaN(n))
    return p.min !== undefined && p.max !== undefined
      ? `a number from ${p.min} to ${p.max}`
      : `a number ${p.min !== undefined ? `of at least ${p.min}` : `of at most ${p.max}`}`;
  if (p.min !== undefined && n < p.min) return `at least ${p.min}`;
  if (p.max !== undefined && n > p.max) return `at most ${p.max}`;
  return undefined;
}

/** The args as the request carries them: defaults filled, each coerced to its param's type and checked; throws when one cannot go. */
export function requestArgs(
  op: Operation,
  args: Record<string, unknown>,
  files?: Record<string, FileArg>,
): Record<string, unknown> {
  const given = withDefaults(op, args);
  const vals: Record<string, unknown> = {};
  for (const p of op.params) {
    if (p.type === "file") {
      const f = files && Object.hasOwn(files, p.name) ? files[p.name] : undefined;
      if (!f) throw new Error(`missing required file param "${p.name}"`);
      if (p.accept && !p.accept.includes(f.type))
        throw new Error(`file param "${p.name}" must be ${p.accept.join(" or ")}, got ${JSON.stringify(f.type)}`);
      const size = Buffer.byteLength(f.data, "base64");
      if (p.maxBytes !== undefined && size > p.maxBytes)
        throw new Error(`file param "${p.name}" is ${size} bytes; at most ${p.maxBytes}`);
      if (size !== f.size) throw new Error(`file param "${p.name}" does not match its declared size`);
      continue;
    }
    const v = given[p.name];
    if (v === undefined) {
      if (p.required) throw new Error(`missing required param "${p.name}"`);
      continue;
    }
    vals[p.name] = coerce(p, v);
    const wrong = refusal(p, asText(vals[p.name]));
    if (wrong) throw new Error(`param "${p.name}" must be ${wrong}, got ${JSON.stringify(v)}`);
  }
  return vals;
}

/**
 * The fully materialized request: params, cookie/session refs, gen slots from `gen` (the call's
 * seed; without one each build makes new values), and the jar's Cookie header. A file param's part
 * is rebuilt with the caller's bytes; `body` stays the template, `bodyBytes` is what goes out.
 */
export function buildRequest(
  op: Operation,
  args: Record<string, unknown>,
  session: Session,
  gen?: string,
  files?: Record<string, FileArg>,
): RequestWithFileBody {
  const vals = requestArgs(op, args, files);
  const fileParams = new Set(op.params.filter((p) => p.type === "file").map((p) => p.name));

  let req: RequestWithFileBody = {
    ...op.request,
    method: op.request.method.toUpperCase(),
    headers: { ...op.request.headers },
  };
  let leafTypes: Map<string, string> | undefined;
  const stringLeaf = (at: string[]) => {
    leafTypes ??= new Map(walk(op.request).map((l) => [JSON.stringify(l.at), l.type]));
    return leafTypes.get(JSON.stringify(at)) === "string";
  };
  delete req.headers.cookie;
  const omitted: string[] = [];
  for (const slot of op.slots) {
    // a derived leaf keeps the value it holds: `derive` (lookup.ts) set it from this call's lookup
    if (slot.from) continue;
    // a file's part is rebuilt from bytes, not filled as text
    if (slot.param !== undefined && fileParams.has(slot.param)) continue;
    if (slot.gen) {
      req = setAt(req, slot.at, generated(gen, slot.at));
      continue;
    }
    const name = slot.param ?? slot.ref!;
    let v: unknown = slot.param !== undefined ? vals[slot.param] : resolveRef(slot.ref!, session, op.request.url);
    if (v === undefined && slot.omit) {
      omitted.push(slot.at[0]!);
      continue;
    }
    // No cursor is the first page. An op learned from the request that loads page 2 holds page 2's
    // cursor, which must not go: the slot is emptied (null in a JSON leaf).
    if (v === undefined && op.paging?.next && slot.param === op.paging.param)
      v = slot.template === undefined && slot.at.at(-1)!.startsWith("json:") ? null : "";
    if (v === undefined) {
      // A missing session value: drop the header rather than send it blank.
      const only = slot.at.length === 1 ? slot.at[0]! : "";
      if (slot.ref && only.startsWith("header:")) delete req.headers[only.slice(7).toLowerCase()];
      continue;
    }
    if (slot.ref) v = transform(v as string, slot.transform);
    if (slot.template !== undefined) {
      // A Referer/Origin is a URL: specs learned before `escape` existed still get the arg percent-encoded.
      const escape = slot.escape ?? (slot.param && /^header:(referer|origin)$/i.test(slot.at[0]!) ? "url" : undefined);
      const refs = Object.fromEntries(
        templateRefs(slot.template).map((r) => [r, resolveRef(r, session, op.request.url) ?? ""]),
      );
      v = fillSlotTemplate(slot.template, { ...refs, ...vals, [name]: v }, escape);
    } else if (
      typeof v !== "string" &&
      typeof v !== "object" &&
      slot.at.at(-1)!.startsWith("json:") &&
      stringLeaf(slot.at)
    ) {
      // the same number can sit in a JSON string ("id":"12345") and a JSON number (ids:[12345]); each leaf keeps its type
      v = asText(v);
    }
    req = setAt(req, slot.at, v);
  }
  // A file param's slot names the multipart field; its bytes replace the template's part.
  const fileParts = new Map<string, FileArg>();
  for (const name of fileParams) {
    const file = files![name]!;
    const slots = op.slots.filter(
      (s) => s.param === name && s.at.length === 1 && /^multipart(?:\[\d+\])?:.+$/.test(s.at[0]!),
    );
    if (slots.length !== 1)
      throw new Error(`file param "${name}" needs exactly one multipart:<field> slot, found ${slots.length}`);
    const slot = slots[0]!.at[0]!;
    if (fileParts.has(slot)) throw new Error(`more than one file param fills multipart slot ${JSON.stringify(slot)}`);
    fileParts.set(slot, file);
  }
  if (fileParts.size) {
    // Drop omitted query keys separately; omitted multipart form parts go in the same pass as file
    // replacement so dropping an earlier text part of the same name does not shift a file slot's index.
    const queryOmitted = omitted.filter((s) => /^query(?:\[\d+\])?:/.test(s));
    const formOmitted = omitted.filter((s) => /^form(?:\[\d+\])?:/.test(s));
    if (queryOmitted.length) req = withoutKeys(req, queryOmitted);
    req = setFileSlots(req, fileParts, formOmitted);
  } else if (omitted.length) {
    // once every slot is filled: a repeated key's steps count the ones before it
    req = withoutKeys(req, omitted);
  }

  // Header values must be bytes: a value that is not ASCII goes percent-encoded, as a browser sends a URL.
  for (const [k, h] of Object.entries(req.headers))
    if (/[^\x00-\x7f]/.test(h)) req.headers[k] = h.replace(/[^\x00-\x7f]+/g, encodeURIComponent);
  const cookie = cookieHeaderFor(session.cookies, req.url);
  if (cookie) req.headers.cookie = cookie;
  // fetch would refuse it quoting the value, which may be a session's: name the header only
  for (const [k, h] of Object.entries(req.headers)) if (/[\r\n\0]/.test(h)) throw new BadHeader(k);
  // The spec's rules see only the stored document: an arg, a default or a slot template must not make a
  // read a mutation, as a looked-up value must not (lookup.ts `derive`).
  if (op.readOnly && graphqlDocuments(req).some((d) => writesGraphql(d) && OPERATION.test(d)))
    throw new ReadWrites(op.name);
  const urlBytes = Buffer.byteLength(req.url);
  if (urlBytes > MAX_URL_BYTES) {
    const widest = op.params
      .filter((p) => p.type !== "file" && vals[p.name] !== undefined)
      .map((p) => [p.name, Buffer.byteLength(asText(vals[p.name]))] as const)
      .sort((a, b) => b[1] - a[1])[0];
    throw new Error(
      `the filled URL is ${urlBytes} bytes; api-anything's URL guardrail is ${MAX_URL_BYTES} bytes` +
        (widest ? `. The widest arg is "${widest[0]}" at ${widest[1]} bytes` : ""),
    );
  }
  return req;
}

// What GraphQL ignores between tokens: whitespace (a BOM too), commas, and comments. A comment is
// taken whole to its line's end, so a run of `#` has one reading and a long one cannot stall the match.
const IGNORED = "(?:[\\s,]|#[^\\n\\r]*(?=[\\n\\r]|$))*";
/**
 * How the grammar opens a mutation or subscription: the keyword, at most one name, then its
 * variables `(`, a directive `@` or its selection `{`. `writesGraphql` finds the keyword leading a
 * top-level definition whatever stands between it and the `{`, which a search phrase filled into a
 * `query` field can do ("mutation testing tools {2024}"); no GraphQL parser reads that as an
 * operation, so only text of this shape is refused.
 */
const OPERATION = new RegExp(`(?<!\\w)(?:mutation|subscription)${IGNORED}(?:[A-Za-z_]\\w*${IGNORED})?[{(@]`);

/**
 * A read whose filled request is a GraphQL mutation or subscription: a read never sends one, so none
 * was sent. The test is the document's shape (`writesGraphql`, `OPERATION`), which text typed into a search box
 * can have too, so the reason says what was read and what to change; it repeats no arg.
 */
export class ReadWrites extends Error {
  constructor(name: string) {
    super(
      `${name} is a read, and with these args its filled request reads as a GraphQL mutation or subscription (its query text holds an operation that opens with that keyword and a "{"); a read never sends one: nothing was sent. If that was search text and not a document, rephrase it without the braces`,
    );
  }
}

/** A filled header whose value holds a line break or a NUL: no request can carry it, so none was sent. */
export class BadHeader extends Error {
  constructor(name: string) {
    super(`the ${name} header was filled with a value that holds a line break, which no request can carry`);
  }
}

/**
 * Reserve the next send slot for a site, then wait for it; concurrent callers, in any process, queue
 * up. Under a `budget` the reservation checks and counts it in the same locked step, and throws
 * `BudgetSpent` without reserving when the send would go over it. `burst`: the first few in a row wait
 * for nothing (`reserveSend`).
 */
export async function pace(site: string, minIntervalMs = 1000, budget?: SendBudget, burst = 0): Promise<boolean> {
  if (minIntervalMs <= 0 && !budget) return false;
  const at = reserveSend(site, Math.max(0, minIntervalMs), Date.now(), budget, burst);
  const wait = at - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  return wait > 0;
}

export const REDIRECT = new Set([301, 302, 303, 307, 308]);
// What describes a body, and goes with it when a redirect makes the request a GET: the Fetch
// standard's request-body header names, and the length.
const BODY_HEADERS = new Set([
  "content-encoding",
  "content-language",
  "content-length",
  "content-location",
  "content-type",
]);

/**
 * How many redirects one request is taken through, per tier: what each took before redirects were
 * followed by hand. Tier 1 stopped after 5 (more would send a GET write, or carry a value, further
 * than it ever did); a page's fetch, and the rescan's, follow 20.
 */
export const TIER1_REDIRECTS = 5;
export const MAX_REDIRECTS = 20;

/**
 * A redirect the policy does not take: nothing was sent to its target. `kind`: it was one too many
 * ("limit"), or it would have sent a write a second time ("again").
 */
export class RedirectRefused extends Error {
  constructor(
    message: string,
    readonly kind?: "limit" | "again",
  ) {
    super(message);
  }
}

/** What tells an op's own request: its `match`, or with none its template's method and address. */
export const ownMatch = (op: Operation): Match =>
  Object.keys(op.match).length
    ? op.match
    : { method: op.request.method, host: new URL(op.request.url).hostname, path: new URL(op.request.url).pathname };

/**
 * The redirect policy of tiers 1 and 2: the request a redirect asks for next, or a refusal.
 * 303 after anything but a GET or HEAD, and 301/302 after a POST, make a bodiless GET. A write is
 * sent once, so no redirect is taken that would send it again: one that keeps its method and body
 * (307, 308; 301/302 after a PUT), or one that leads back to the op's own request. On an origin
 * change the credential headers go (authorization, cookie, every header a ref fills), since neither
 * undici nor a page's fetch() would keep a CSRF header from the other origin. A hop that would
 * still carry a session's value there is not taken: a body it re-sends when any ref slot lives in
 * the body (decided from the slots: a value can sit under any number of encoding layers, so
 * searching the bytes misses it), or a Location that repeats the value of any ref slot, wherever
 * the request carried it. `taken`: the redirects before this one; one past `limit` is refused
 * too, saying that it is the limit.
 */
export function nextHop(
  op: Operation,
  session: Session,
  from: Request,
  status: number,
  location: string,
  taken = 0,
  limit = MAX_REDIRECTS,
): Request {
  const next = new URL(location, from.url);
  if (taken >= limit)
    throw new RedirectRefused(`stopped after ${limit} redirects, the last one to ${next.origin}`, "limit");
  const refused = (why: string) =>
    new RedirectRefused(`not following the HTTP ${status} redirect to ${next.origin}: ${why}`);
  if (!/^https?:$/.test(next.protocol)) throw refused("it is not an http(s) address");
  // The Fetch standard's two cases; a GET stays what it was, headers and all.
  const toGet =
    (status === 303 && from.method !== "GET" && from.method !== "HEAD") ||
    ((status === 301 || status === 302) && from.method === "POST");
  const method = toGet ? "GET" : from.method;
  const carriesOn = !toGet && from.method !== "GET" && from.method !== "HEAD";
  if (!op.readOnly && (carriesOn || matches(ownMatch(op), { url: next.href, method, headers: {} })))
    throw new RedirectRefused(
      `not following the HTTP ${status} redirect to ${next.origin}: it would send this write again`,
      "again",
    );
  const cross = next.origin !== new URL(from.url).origin;
  // The slots that hold a cookie:/session: value, by the layer their path starts in ("header:x-csrf", "form[1]:tok").
  const held = op.slots.filter(holdsRef).map((s) => ({
    s,
    refs: slotRefs(s),
    layer: /^[a-z]+/.exec(s.at[0]!)?.[0],
  }));
  const secret = new Set(["authorization", "cookie"]);
  for (const h of held) if (h.layer === "header") secret.add(h.s.at[0]!.slice(7).toLowerCase());
  // A static credential header (no ref slot: a learned public-ish key left literal) is still a
  // credential to the next origin; dropping by name mirrors what fetch does for Authorization.
  for (const name of Object.keys(from.headers)) {
    const n = name.toLowerCase();
    if (SESSION_HEADER.test(n) || credentialName(n)) secret.add(n);
  }
  const drop = (name: string) => (toGet && BODY_HEADERS.has(name)) || (cross && secret.has(name));
  const headers = Object.fromEntries(Object.entries(from.headers).filter(([k]) => !drop(k.toLowerCase())));
  const body = toGet ? undefined : from.body;
  if (cross) {
    const inBody = body !== undefined && held.some((h) => h.layer === "body" || h.layer === "form");
    // every slot's, a header's too: the header is dropped, and the site may still have copied what it held
    const carried = held.flatMap(({ s, refs }) =>
      refs.flatMap((r) => {
        const v = resolveRef(r, session, op.request.url);
        return v && v.length >= 4 ? [s.ref === r ? transform(v, s.transform) : v] : [];
      }),
    );
    // ponytail: a search, not a proof. The address is percent- and form-decoded (a `+` is a space
    // only before its level is decoded, or a literal %2B would become one) until nothing changes,
    // every reading kept, so nested return addresses open; the value is looked for as it is, as a
    // JSON string's contents, and in base64. What still passes: a copy that is encrypted, hashed,
    // split, hex or \u-escaped, base64 at an offset or of an escaped form. Refuse every
    // cross-origin hop of an op with ref slots if one is ever met.
    const unpct = (u: string) =>
      u.replace(/(%[0-9a-f]{2})+/gi, (m) => {
        try {
          return decodeURIComponent(m);
        } catch {
          return m;
        }
      });
    const readings = new Set([next.href]);
    // a Set is walked through what is added to it: each reading is decoded in turn, to a bound
    for (const u of readings) {
      if (readings.size > 64) break;
      readings.add(unpct(u)).add(unpct(u.replaceAll("+", " ")));
    }
    const forms = (v: string) => {
      const json = JSON.stringify(v).slice(1, -1);
      return [
        v,
        json,
        json.replaceAll("/", "\\/"),
        Buffer.from(v).toString("base64").replace(/=+$/, ""),
        Buffer.from(v).toString("base64url"),
      ];
    };
    if (inBody || carried.some((v) => forms(v).some((f) => [...readings].some((u) => u.includes(f)))))
      throw refused("the request would carry this session's values to another origin");
  }
  return { url: next.href, method, headers, body };
}

/**
 * `refuseCleartext` for a redirect's next hop: the request before it was sent (a write's POST ran),
 * so the refusal is the redirect's, as any other hop the policy does not take.
 */
export function refuseCleartextHop(url: string, carries: boolean, status: number): void {
  try {
    refuseCleartext(url, carries);
  } catch (e) {
    if (!(e instanceof CleartextRefused)) throw e;
    throw new RedirectRefused(`not following the HTTP ${status} redirect to ${new URL(url).origin}: ${e.message}`);
  }
}

/** Whether a request of `op` built from `session` holds one of its values: a `cookie:` or `session:` ref that resolves. */
export function carriesSessionRefs(op: Operation, session: Session): boolean {
  const held = session.cookies.length > 0 || Object.keys(session.values ?? {}).length > 0;
  return held && op.slots.some(holdsRef);
}

/** A connection that ended before any answer: undici's own word for it, or the system's. */
const wasReset = (e: unknown): boolean => {
  const code = e instanceof Error && (e.cause as { code?: unknown } | undefined)?.code;
  return code === "UND_ERR_SOCKET" || code === "ECONNRESET";
};

/** Whether asking `hop` a second time can change nothing: a read, whose own request (a redirect's too) is one. */
const repeatable = (op: Operation, { method, url, headers, body, bodyBytes }: RequestWithFileBody): boolean =>
  op.readOnly && !bodyBytes && !notARead({ request: { method, url, headers, body }, slots: [], params: [] });

/**
 * Send the filled template. Redirects are followed by hand, each hop decided by `nextHop`. A read whose
 * connection is reset before an answer is asked once more on a new one, as a browser does: a site closes a
 * connection kept for the next call after a few idle seconds, and a process that slept or was busy then has
 * not heard of it yet. It is the same request, which most likely never arrived: it takes no second send slot,
 * and the call's time limit runs on. A write is never asked again: it may have run.
 */
export async function send(
  op: Operation,
  args: Record<string, unknown>,
  session: Session,
  opts: SendOptions,
): Promise<Sent> {
  const req = buildRequest(op, args, session, opts.gen, opts.files);
  if (opts.publicOnly) await refusePrivate(op, req.url);
  if (await pace(opts.site, opts.minIntervalMs, opts.budget, opts.burst)) opts.afterWait?.();
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const signal = AbortSignal.timeout(timeoutMs);
  let hop: RequestWithFileBody = {
    ...req,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    ...(req.method === "GET" || req.method === "HEAD" ? { bodyBytes: undefined } : {}),
  };
  const t0 = performance.now();
  // Cookies set along the way (a consent or session bootstrap hop) ride on the next hop, as in a browser.
  let jar = session.cookies;
  const setCookies: StoredCookie[] = [];
  let redirected: boolean | undefined;
  let askedAgain = false;
  const refs = carriesSessionRefs(op, session);
  refuseCleartext(hop.url, refs || !!hop.headers.cookie);
  try {
    for (let hops = 0; ; hops++) {
      const { url, bodyBytes, ...init } = hop;
      const ask = () =>
        (opts.fetchImpl ?? siteFetch)(url, {
          ...init,
          ...(bodyBytes ? { body: bodyBytes as unknown as BodyInit } : {}),
          redirect: "manual",
          signal,
        });
      const res = await ask()
        .catch((e: unknown) => {
          if (askedAgain || !wasReset(e) || !repeatable(op, hop)) throw e;
          askedAgain = true;
          return ask();
        })
        .catch((e: unknown) => transportFailure(op, hop, e, false, t0));
      for (const line of res.headers.getSetCookie?.() ?? []) {
        const c = parseSetCookie(line, url);
        // a plain-http answer is whatever the network returned: it cannot touch a Secure cookie
        if (!c || insecureSet(jar, c, url)) continue;
        setCookies.push(c);
        jar = withCookies(jar, [c]);
      }
      const location = res.headers.get("location");
      redirected ??= REDIRECT.has(res.status) && !!location;
      if (hop.bodyBytes && REDIRECT.has(res.status) && location) {
        await res.body?.cancel();
        throw new Error(
          `${op.name}: the upload was answered with a redirect (${res.status}), which a file body does not follow; the write may have run`,
        );
      }
      if (REDIRECT.has(res.status) && location) {
        await res.body?.cancel();
        hop = nextHop(op, session, hop, res.status, location, hops, TIER1_REDIRECTS);
        // A redirect is the server's choice, not the user's spec: a hop into a private
        // address is refused on every tier-1 call, publicOnly or not.
        if (opts.publicOnly) await refusePrivateHop(hop, res.status, signal);
        else await refusePrivateRedirectHop(hop, res.status, req.url, signal);
        // the jar's cookies for the new address, whichever origin it is
        const { cookie: _sent, ...headers } = hop.headers;
        const cookie = cookieHeaderFor(jar, hop.url);
        hop.headers = cookie ? { ...headers, cookie } : headers;
        refuseCleartextHop(hop.url, refs || !!cookie, res.status);
        continue;
      }
      const type = res.headers.get("content-type") ?? "";
      // a stream is read to its end or a bound, inside what is left of the request's timeout
      const failedRead = (e: unknown): never => transportFailure(op, hop, e, true, t0);
      const streamed = isEventStream(type)
        ? await readStream(res, timeoutMs - (performance.now() - t0) - STREAM_MARGIN_MS).catch(failedRead)
        : undefined;
      const file = answersFile(op.response, res.status, type);
      const cap = file ? fileCap(op.response, MAX_BODY_BYTES) : MAX_BODY_BYTES;
      const raw = streamed?.raw ?? (await readCappedBody(res, cap).catch(failedRead));
      const bytes = streamed ? raw : unzstd(raw, res.headers.get("content-encoding"), hasRawZstd(res), cap);
      const text = file ? "" : decodeBody(bytes, type);
      return {
        ...(file ? { bytes } : {}),
        ...(streamed?.truncated ? { truncated: streamed.truncated } : {}),
        status: res.status,
        headers: Object.fromEntries(res.headers),
        body: text,
        url: res.url || url,
        ms: Math.round(performance.now() - t0),
        // every hop is taken here, so whether one was is known: false lets a login path asked for stand
        redirected: !!redirected,
        ...(setCookies.length ? { setCookies } : {}),
      };
    }
  } catch (e) {
    let error = e;
    if (e instanceof Error && e.name === "TimeoutError") {
      // the bound is the promise; the socket and its teardown cost a little more, so say both
      const elapsed = Math.round(performance.now() - t0);
      error = new Error(
        `${op.name}: no response within ${timeoutMs} ms (${elapsed} ms elapsed since tier 1 send started)`,
      );
    }
    if (!op.readOnly && redirected) {
      if (!(error instanceof Error)) throw new Error(`${op.name}: the redirect failed; the write may have run`);
      if (error instanceof RedirectRefused || error.message.includes("the write may have run")) throw error;
      const reason = `${error.message}; the write may have run`;
      if (error instanceof BodyTooLarge) throw new BodyTooLarge(reason);
      if (error instanceof TypeError) throw new TypeError(reason);
      throw new Error(reason);
    }
    throw error;
  }
}

function tlsFailure(code: unknown): string | undefined {
  if (typeof code !== "string") return undefined;
  if (
    /^(?:CERT_|DEPTH_ZERO_SELF_SIGNED_CERT$|SELF_SIGNED_CERT_IN_CHAIN$|UNABLE_TO_(?:GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE))/.test(
      code,
    ) ||
    code === "ERR_TLS_CERT_ALTNAME_INVALID"
  )
    return "the TLS certificate could not be verified";
  if (/^ERR_(?:SSL|TLS)_/.test(code)) return "the TLS handshake failed; the request may not have been received";
}

function transportFailure(op: Operation, hop: RequestWithFileBody, e: unknown, answered: boolean, t0: number): never {
  if (!(e instanceof TypeError) || e.message !== (answered ? "terminated" : "fetch failed")) throw e;
  const code = (e.cause as { code?: unknown } | undefined)?.code;
  const socket = wasReset(e);
  const compression =
    typeof code === "string" &&
    (code === "Z_DATA_ERROR" || code === "Z_BUF_ERROR" || /^(?:ERR__ERROR_|ZSTD_error_)/.test(code));
  const why = answered
    ? compression
      ? "the answer's compression could not be read; the request was sent"
      : socket
        ? "the answer ended early (its body was cut short); the request was sent"
        : undefined
    : socket
      ? "the connection was reset; the request may not have been received"
      : code === "ECONNREFUSED"
        ? "the connection was refused"
        : code === "ENOTFOUND" || code === "EAI_AGAIN"
          ? `the host could not be resolved (${code})`
          : code === "UND_ERR_HEADERS_OVERFLOW"
            ? "the answer's headers exceed the plain HTTP limit (UND_ERR_HEADERS_OVERFLOW)"
            : new URL(hop.url).protocol === "https:"
              ? tlsFailure(code)
              : undefined;
  if (!why) throw e;
  const Failure = answered && compression ? BrokenCompression : TypeError;
  throw new Failure(
    `${op.name}: ${why} (${hop.method} ${new URL(hop.url).host}; after ${Math.round(performance.now() - t0)} ms)`,
  );
}

/** A body read to its end; past `max` bytes the stream is cancelled and `over()` thrown, given the bytes read. */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null | undefined,
  max: number,
  over: (bytes: number) => Error,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body?.getReader();
  for (;;) {
    if (!reader) break;
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw over(size);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * The body, refused once it passes `cap`: a declared length is checked before any of it is
 * read, and a streamed body stops at the cap. This is a byte bound, not a time one: the request's
 * timeout does not limit how much a host can send.
 */
async function readCappedBody(res: Response, cap = MAX_BODY_BYTES): Promise<Uint8Array> {
  const over = (bytes: number) => bodyOver(bytes, cap);
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) {
    // unread, the body would hold the connection open until the request's timeout
    await res.body?.cancel().catch(() => {});
    throw over(declared);
  }
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  return readCapped(res.body, cap, over);
}

/** What a stream's read leaves of the request's timeout: it stops before the abort would throw away what arrived. */
const STREAM_MARGIN_MS = 250;

/**
 * An event stream's body, read until it ends, sends no event for `STREAM_IDLE_MS`, has been read for
 * `STREAM_MAX_MS` (or `budgetMs`, when less is left of the request's time), or passes
 * `MAX_BODY_BYTES`; a bound keeps what arrived before it, and closes the connection. A zstd body that
 * fetch left compressed (`unzstd`) is decoded as it arrives, so the idle bound reads its lines and a
 * cut keeps what was decoded; the bytes bound counts what it decodes to.
 */
async function readStream(res: Response, budgetMs: number): Promise<{ raw: Uint8Array; truncated?: string }> {
  const encoding = res.headers.get("content-encoding");
  const wireZstd = hasRawZstd(res);
  if (!res.body) return { raw: unzstd(new Uint8Array(await res.arrayBuffer()), encoding, wireZstd) };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const chunks: Uint8Array[] = [];
  const start = Date.now();
  const end = start + Math.max(0, Math.min(STREAM_MAX_MS, budgetMs));
  let last = start;
  let total = 0;
  let cut: StreamCut | undefined;
  let pending: ReturnType<typeof reader.read> | undefined;
  // the first bytes say whether fetch decoded it already: held until there are enough to tell
  let head: Buffer | undefined = /\bzstd\b/i.test(encoding ?? "") ? Buffer.alloc(0) : undefined;
  let zstd: ReturnType<typeof zstdFrames> | undefined;
  const take = async (piece: Uint8Array): Promise<{ bytes: Uint8Array; over?: boolean }> => {
    if (head) {
      head = Buffer.concat([head, piece]);
      if (head.byteLength < 4) return { bytes: new Uint8Array(0) };
      piece = head;
      head = undefined;
      if (wireZstd || zstdFrame(piece) || skippableFrame(piece)) {
        if (!zstdCodec.stream) throw noZstd();
        zstd = zstdFrames(zstdCodec.stream, MAX_BODY_BYTES);
      }
    }
    return zstd ? zstd.write(piece) : { bytes: piece };
  };
  // a piece that crosses the cap keeps its part before it: the bound cuts there, not at the piece
  const keep = (got: { bytes: Uint8Array; over?: boolean }): boolean => {
    const room = MAX_BODY_BYTES - total;
    const bytes = got.bytes.byteLength > room ? got.bytes.subarray(0, room) : got.bytes;
    total += bytes.byteLength;
    if (bytes.byteLength) {
      chunks.push(bytes);
      if (carriesField(decoder.decode(bytes, { stream: true }))) last = Date.now();
    }
    return !got.over && got.bytes.byteLength <= room;
  };
  try {
    for (;;) {
      const idleAt = last + STREAM_IDLE_MS;
      const wait = Math.min(idleAt, end) - Date.now();
      if (wait <= 0) {
        cut = idleAt < end ? "idle" : "time";
        break;
      }
      pending ??= reader.read();
      let timer: NodeJS.Timeout | undefined;
      const got = await Promise.race([
        pending,
        new Promise<undefined>((r) => {
          timer = setTimeout(() => r(undefined), wait);
        }),
      ]).finally(() => clearTimeout(timer));
      if (!got) continue;
      pending = undefined;
      if (got.done) {
        // fewer than 4 bytes in all are no zstd frame; a body that ends inside one throws (`zstdFrames`)
        if (head?.byteLength) {
          if (wireZstd) throw brokenZstd(CUT_FRAME);
          keep({ bytes: head });
        } else if (zstd && !keep(await zstd.end())) cut = "bytes";
        break;
      }
      if (!keep(await take(got.value))) {
        cut = "bytes";
        break;
      }
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    zstd?.close();
    throw e;
  }
  if (cut) {
    await reader.cancel().catch(() => {});
    zstd?.close();
  }
  return { raw: Buffer.concat(chunks), ...(cut ? { truncated: streamCut(cut, Date.now() - start) } : {}) };
}

/** zlib's zstd decoders, where this Node has them (22.15 and later); a test takes them away. */
export const zstdCodec: {
  stream?: () => Transform;
  sync?: (buf: Uint8Array, o: { maxOutputLength: number }) => Uint8Array;
} = { stream: zlib.createZstdDecompress, sync: zlib.zstdDecompressSync };

const zstdFrame = (b: Uint8Array) => b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd;
/** The standard lets a zstd stream open with skippable frames (magic 0x184D2A50 to 0x184D2A5F, little-endian). */
const skippableFrame = (b: Uint8Array) => (b[0]! & 0xf0) === 0x50 && b[1] === 0x2a && b[2] === 0x4d && b[3] === 0x18;

const CUT_FRAME = "the zstd body ends inside a frame";
const brokenZstd = (detail?: string) =>
  new BrokenCompression(
    `the answer's compression could not be read; the request was sent${detail ? `: ${detail}` : ""}`,
  );

/**
 * Where a zstd body's frames begin and end, read from their headers and block headers (RFC 8878),
 * without decoding: Node 22's decoder stops at the end of the first frame, and says nothing of the
 * rest. `push` answers each piece of a zstd frame in order, with `end` on the frame's last byte;
 * skippable frames are dropped. `done` says whether the body ended between frames.
 */
export class ZstdFrames {
  private buf = Buffer.alloc(0);
  private state: "start" | "fhd" | "header" | "blockHead" | "block" | "checksum" | "skip" = "start";
  private left = 0;
  private last = false;
  private checksum = false;

  push(piece: Uint8Array): { bytes: Buffer; end: boolean }[] {
    this.buf = Buffer.concat([this.buf, piece]);
    const out: { bytes: Buffer; end: boolean }[] = [];
    const emit = (n: number, end = false) => {
      out.push({ bytes: this.buf.subarray(0, n), end });
      this.buf = this.buf.subarray(n);
    };
    for (;;) {
      if (this.state === "start") {
        if (this.buf.byteLength < 4) break;
        if (zstdFrame(this.buf)) {
          emit(4);
          this.state = "fhd";
        } else if (skippableFrame(this.buf)) {
          if (this.buf.byteLength < 8) break;
          this.left = this.buf.readUInt32LE(4);
          this.buf = this.buf.subarray(8);
          this.state = "skip";
        } else throw brokenZstd("the zstd body contains bytes outside a frame");
      } else if (this.state === "fhd") {
        if (!this.buf.byteLength) break;
        const fhd = this.buf[0]!;
        const single = (fhd & 0x20) !== 0;
        const fcs = [single ? 1 : 0, 2, 4, 8][fhd >> 6]!;
        this.checksum = (fhd & 0x04) !== 0;
        this.left = (single ? 0 : 1) + [0, 1, 2, 4][fhd & 0x03]! + fcs;
        emit(1);
        this.state = "header";
      } else if (this.state === "blockHead") {
        if (this.buf.byteLength < 3) break;
        const h = this.buf.readUIntLE(0, 3);
        const type = (h >> 1) & 0x03;
        if (type === 3) throw brokenZstd("a zstd block has a reserved type");
        this.last = (h & 1) === 1;
        this.left = type === 1 ? 1 : h >>> 3;
        emit(3);
        this.state = "block";
      } else if (this.state === "skip") {
        const n = Math.min(this.left, this.buf.byteLength);
        this.buf = this.buf.subarray(n);
        this.left -= n;
        if (this.left) break;
        this.state = "start";
      } else {
        // the rest of a header, a block's content, or the checksum: passed on as it comes
        const n = Math.min(this.left, this.buf.byteLength);
        this.left -= n;
        if (this.left) {
          if (n) emit(n);
          break;
        }
        if (this.state === "header" || (this.state === "block" && !this.last)) {
          emit(n);
          this.state = "blockHead";
        } else if (this.state === "block" && this.checksum) {
          emit(n);
          this.state = "checksum";
          this.left = 4;
        } else {
          // the frame's last byte
          emit(n, true);
          this.state = "start";
        }
      }
    }
    return out;
  }

  get done(): boolean {
    return this.state === "start" && !this.buf.byteLength;
  }
}

/** Each zstd frame of a whole body, in order, the skippable ones dropped; throws when it ends inside one. */
function framesOf(buf: Uint8Array): Buffer[] {
  const split = new ZstdFrames();
  const frames: Buffer[] = [];
  let at: Buffer[] = [];
  for (const p of split.push(buf)) {
    at.push(p.bytes);
    if (p.end) {
      frames.push(Buffer.concat(at));
      at = [];
    }
  }
  if (!split.done) throw brokenZstd(CUT_FRAME);
  return frames;
}

/** Read as it came, the body would be its compressed bytes: a wrong answer that says nothing of why. */
const noZstd = () =>
  new Error(
    `the answer is zstd-encoded and this Node (${process.version}) has no zstd decoder (22.15 and later have one), so its body could not be read`,
  );

/**
 * A zstd decoder fed a stream's pieces as they arrive: each write answers what its piece decoded to,
 * `over` once all of them pass `cap` (the decoder stops there: a few KB of zstd expand to gigabytes).
 */
function zstdPieces(make: () => Transform, cap: number) {
  const d = make();
  let out: Buffer[] = [];
  let size = 0;
  let over = false;
  let failed: Error | undefined;
  d.on("data", (b: Buffer) => {
    if (over) return;
    if (size + b.byteLength > cap) {
      // what decoded up to the cap is kept; the decoder stops there
      out.push(b.subarray(0, cap - size));
      size = cap;
      over = true;
      d.destroy();
    } else {
      size += b.byteLength;
      out.push(b);
    }
  });
  d.on("error", (e) => {
    failed ??= e;
  });
  const settle = (begin: (done: () => void) => void) =>
    new Promise<{ bytes: Uint8Array; over: boolean }>((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        // a write's callback usually wins: its listeners must not outlive it, one more per piece
        d.off("close", done);
        d.off("end", done);
        // what a write decoded may still be on its way to "data"
        setImmediate(() => {
          if (failed && !over) return reject(brokenZstd());
          const bytes = Buffer.concat(out);
          out = [];
          resolve({ bytes, over });
        });
      };
      d.once("close", done);
      begin(done);
    });
  return {
    write: (piece: Uint8Array) => settle((done) => d.write(piece, () => done())),
    end: () =>
      settle((done) => {
        d.once("end", done);
        d.end();
      }),
    close: () => d.destroy(),
  };
}

/**
 * `zstdPieces` for every frame of a stream (`ZstdFrames`): a decoder per frame, under one cap. `end`
 * throws when the stream ended inside a frame.
 */
function zstdFrames(make: () => Transform, cap: number) {
  const split = new ZstdFrames();
  let current: ReturnType<typeof zstdPieces> | undefined;
  let size = 0;
  const write = async (piece: Uint8Array): Promise<{ bytes: Uint8Array; over: boolean }> => {
    const out: Uint8Array[] = [];
    for (const p of split.push(piece)) {
      current ??= zstdPieces(make, cap - size);
      const got = await current.write(p.bytes);
      size += got.bytes.byteLength;
      out.push(got.bytes);
      if (got.over) return { bytes: Buffer.concat(out), over: true };
      if (!p.end) continue;
      const last = await current.end();
      current = undefined;
      size += last.bytes.byteLength;
      out.push(last.bytes);
      if (last.over) return { bytes: Buffer.concat(out), over: true };
    }
    return { bytes: Buffer.concat(out), over: false };
  };
  return {
    write,
    end: async (): Promise<{ bytes: Uint8Array; over: boolean }> => {
      if (!split.done) {
        current?.close();
        throw brokenZstd(CUT_FRAME);
      }
      return { bytes: new Uint8Array(0), over: false };
    },
    close: () => current?.close(),
  };
}

/**
 * Site fetch leaves zstd compressed so we can check each frame. An injected fetch may already
 * have decoded it. The output is bounded: a few KB of zstd expand to gigabytes.
 */
export function unzstd(buf: Uint8Array, encoding: string | null, wireZstd: boolean, cap = MAX_BODY_BYTES): Uint8Array {
  if (!/\bzstd\b/i.test(encoding ?? "")) return buf;
  if (!buf.byteLength || (!wireZstd && !(zstdFrame(buf) || skippableFrame(buf)))) return buf;
  const frames = framesOf(buf);
  if (!frames.length) return new Uint8Array(0);
  if (!zstdCodec.sync) throw noZstd();
  const out: Uint8Array[] = [];
  let size = 0;
  try {
    for (const frame of frames) {
      const d = zstdCodec.sync(frame, { maxOutputLength: Math.max(1, cap - size) });
      size += d.byteLength;
      if (size > cap) throw new BodyTooLarge();
      out.push(d);
    }
  } catch (e) {
    if (e instanceof BodyTooLarge || (e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE")
      throw new BodyTooLarge(
        `the response is ${buf.byteLength} bytes of zstd that decode to over the ${sizeLabel(cap)} cap on a response; refused${CAP_HINT}`,
      );
    throw brokenZstd();
  }
  return Buffer.concat(out);
}

/** Decode with the declared charset (header, else an HTML <meta>), else UTF-8. A BOM is dropped. */
export function decodeBody(buf: Uint8Array, contentType: string): string {
  let charset = /charset=["']?([\w.:-]+)/i.exec(contentType)?.[1];
  if (!charset && isHtmlType(contentType))
    charset = /<meta[^>]+charset=["']?([\w.:-]+)/i.exec(new TextDecoder("latin1").decode(buf.subarray(0, 2048)))?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(buf);
  } catch {
    return new TextDecoder().decode(buf);
  }
}
