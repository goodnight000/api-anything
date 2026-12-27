/**
 * Tier-2 fetches through the Chrome OpenCode Browse is connected to (`API_ANYTHING_BROWSE`): one fresh
 * tab per fetch, named here so that it can be closed whatever the CLI answers; its script on stdin; the
 * body back in base64 slices on stdout. Nothing of the answer is written to a file.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { AttachError, browseBinary } from "./attach.js";
import type { PageFetchResult } from "./browser.js";
import { bodyOver, MAX_BODY_BYTES } from "./http.js";
import type { Request as Hop } from "./spec.js";
import { STREAM_IDLE_MS, STREAM_MAX_MS, streamCut } from "./stream.js";

const DEFAULT_TIMEOUT_MS = 30_000,
  CLI_STDOUT_MAX = 4 * 1024 * 1024,
  // bytes: 80,000 characters as base64, under the 100,000 Browse takes from a page and prints of a result
  SLICE = 60_000;
const BROWSE_SETUP_NEXT =
  "run `browse status --json` to check pairing (install or pair OpenCode Browse with its own CLI, or `browse pair`, if it is not connected), keep Chrome open, and retry; or unset API_ANYTHING_BROWSE";

export type BrowseCliResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean };
export type BrowseCli = (binary: string, args: string[], timeoutMs: number, input?: string) => Promise<BrowseCliResult>;

const firstLine = (e: unknown) =>
  String((e as Error)?.message ?? e)
    .split("\n")[0]!
    .trim();
const timeoutError = (timeoutMs: number, began: number) =>
  new Error(`no response within ${timeoutMs} ms (${Date.now() - began} ms elapsed since tier 2 Browse fetch started)`);
const parseJson = <T>(s: string): T | undefined => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return undefined;
  }
};
function spawnCli(
  file: string,
  args: string[],
  timeoutMs: number,
  input: string,
  verbatim = false,
): Promise<BrowseCliResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: CLI_STDOUT_MAX,
        encoding: "utf8",
        windowsHide: true,
        env: process.env,
        ...(verbatim ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        if (!e) resolve({ code: 0, stdout, stderr, timedOut: false });
        else if (e.killed) resolve({ code: null, stdout, stderr, timedOut: true });
        else if (typeof e.code === "number" || e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          resolve({ code: typeof e.code === "number" ? e.code : null, stdout, stderr, timedOut: false });
        else reject(e);
      },
    );
    child.stdin?.on("error", () => {}).end(input);
  });
}

/** An npm-installed `browse` on Windows is a `.cmd` shim, which CreateProcess cannot start directly. */
function cmdShim(binary: string): string | undefined {
  const exts = /\.(cmd|bat)$/i.test(binary) ? [""] : [".cmd", ".bat"];
  if (/[\\/]/.test(binary)) return exts.map((ext) => binary + ext).find(existsSync);
  for (const dir of (process.env.PATH || "").split(delimiter))
    for (const ext of exts) if (dir && existsSync(join(dir, binary + ext))) return join(dir, binary + ext);
  return undefined;
}

/** Run `browse` with an argument list, script on stdin, and a hard timeout. */
export const runBrowseCli: BrowseCli = async (binary, args, timeoutMs, input = "") => {
  try {
    return await spawnCli(binary, args, timeoutMs, input);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const shim = process.platform === "win32" && (code === "ENOENT" || code === "EINVAL") ? cmdShim(binary) : undefined;
    if (!shim) throw e;
    const quoted = [shim, ...args].map((a) => `"${a.replace(/"/g, '""')}"`).join(" ");
    return spawnCli(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${quoted}"`], timeoutMs, input, true);
  }
};

type BrowseStatus = {
  connected?: boolean;
  pairingState?: string;
  nextStep?: string;
  extension?: { connected?: boolean };
};

/** Refuse before sending unless the user's own `browse` CLI reports the extension connected. */
async function browseReady(cli: BrowseCli, binary: string, timeoutMs: number): Promise<void> {
  const fail = (m: string) => new AttachError(m, BROWSE_SETUP_NEXT);
  const r = await cli(binary, ["status", "--json"], timeoutMs).catch((e) => {
    throw fail(`OpenCode Browse (${binary}) could not be started: ${firstLine(e)}`);
  });
  if (r.timedOut) throw fail(`OpenCode Browse (${binary}) did not answer "browse status" within ${timeoutMs} ms`);
  const s = parseJson<BrowseStatus>(r.stdout);
  if (!s)
    throw fail(
      `OpenCode Browse's status did not come back as JSON (exit ${r.code ?? "signal"}): ${firstLine(r.stderr || r.stdout) || "no output"}`,
    );
  if (r.code === 0 && s.connected === true && s.pairingState === "connected" && s.extension?.connected === true) return;
  throw fail(
    `OpenCode Browse is not connected to Chrome${s.pairingState ? ` (pairing ${s.pairingState})` : ""}: ${firstLine(r.stderr || s.nextStep || "") || "browse status reports no connected browser"}`,
  );
}

type HopScriptOptions = {
  origin: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  credentials: "include" | "omit";
  left: number;
  gotoTimeoutMs: number;
  stream: { idle: number; max: number; cap: number };
  markerStart: string;
  markerEnd: string;
  /** the page global that holds the body's bytes until they are read */
  key: string;
};

/** In the page: one slice of the kept body as base64, or null once the page that kept it is gone. */
const readSlice = `(o) => {
  const b = globalThis[o.key]; if (!(b instanceof Uint8Array)) return null;
  const end = Math.min(b.length, o.at + o.size); let s = "";
  for (let i = o.at; i < end; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(end, i + 0x8000)));
  return btoa(s);
}`;

/** The script for one more slice of a body the hop's script left in the page. */
export const browseSliceScript = (o: { key: string; at: number; markerStart: string; markerEnd: string }): string =>
  `const O = ${JSON.stringify({ ...o, size: SLICE })};
return O.markerStart + JSON.stringify(await page.evaluate(${readSlice}, { key: O.key, at: O.at, size: O.size })) + O.markerEnd;`;

/** The script `browse execute --file -` runs for one hop. The body stays in the page, and its size is returned. */
export function browseHopScript(o: HopScriptOptions): string {
  return `const O = ${JSON.stringify(o)};
const done = (x) => O.markerStart + JSON.stringify(x) + O.markerEnd, msg = (e) => String((e && e.message) || e);
try {
  let here = ""; try { here = new URL(page.url()).origin; } catch {}
  if (here !== O.origin) {
    try { await page.goto(O.origin, { waitUntil: "domcontentloaded", timeout: O.gotoTimeoutMs }); } catch (e) { return done({ ok: false, phase: "origin", error: msg(e) }); }
    try { here = new URL(page.url()).origin; } catch {}
    if (here !== O.origin) return done({ ok: false, phase: "origin", error: "the origin page landed on " + page.url() + " instead of " + O.origin + "; the OpenCode Browse bridge cannot serve a blank page at that origin" });
  }
  try { await network.start(); } catch (e) { return done({ ok: false, phase: "capture", error: "network capture did not start: " + msg(e) }); }
  let fetched; try {
    fetched = await page.evaluate(async (o) => {
      const body = o.bodyBase64 ? Uint8Array.from(atob(o.bodyBase64), (c) => c.charCodeAt(0)) : o.body;
      const r = await fetch(o.url, { method: o.method, headers: o.headers, body, credentials: o.credentials, redirect: "manual", signal: AbortSignal.timeout(o.left) });
      if (r.type === "opaqueredirect") return { opaque: true, url: r.url };
      const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
      const mark = (s) => { let nl = true; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c === 10 || c === 13) nl = true; else { if (nl && c !== 58) return true; nl = false; } } return false; };
      const start = Date.now(); let cut, text = "";
      if (r.body && (r.headers.get("content-type") || "").toLowerCase().split(";")[0].trim() === "text/event-stream") {
        const reader = r.body.getReader(), decoder = new TextDecoder(); let bytes = 0, last = start, pending;
        for (;;) {
          const idleAt = last + o.stream.idle, end = start + o.stream.max, wait = Math.min(idleAt, end) - Date.now();
          if (wait <= 0) { cut = idleAt < end ? "idle" : "time"; break; }
          pending ??= reader.read(); let timer;
          const got = await Promise.race([pending, new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), wait); })]);
          clearTimeout(timer); if (!got) continue; pending = undefined; if (got.done) break;
          bytes += got.value.byteLength; if (bytes > o.stream.cap) { cut = "bytes"; break; }
          const piece = decoder.decode(got.value, { stream: true }); text += piece; if (mark(piece)) last = Date.now();
        }
        if (cut) void reader.cancel().catch(() => {});
      } else text = await r.text();
      const kept = new TextEncoder().encode(text); globalThis[o.key] = kept;
      return { opaque: false, status: r.status, headers: h, url: r.url, cut, ms: Date.now() - start, size: kept.length };
    }, { url: O.url, method: O.method, headers: O.headers, body: O.body, bodyBase64: O.bodyBase64, credentials: O.credentials, left: O.left, stream: O.stream, key: O.key });
  } catch (e) { await network.stop().catch(() => {}); return done({ ok: false, phase: "fetch", error: msg(e) }); }
  let captured = null; try { captured = await network.stop(); } catch (e) { if (fetched.opaque) return done({ ok: false, phase: "capture-stop", error: "network capture did not stop after a redirect: " + msg(e) }); }
  if (!fetched.opaque) return done({ ok: true, meta: fetched });
  const bare = (u) => String(u).split("#")[0], redirects = [];
  for (const ex of (captured && captured.exchanges) || []) {
    if (!ex || !ex.request || !ex.response || ex.request.method !== O.method || bare(ex.request.url) !== bare(O.url)) continue;
    const status = ex.response.status, hs = ex.response.headers || [], loc = hs.find((x) => String(x.name).toLowerCase() === "location");
    if (!(status >= 300 && status < 400) || !loc) continue;
    const headers = {}; for (const hh of hs) headers[String(hh.name).toLowerCase()] = hh.value;
    if (!redirects.some((r) => r.status === status && r.location === loc.value)) redirects.push({ status, location: String(loc.value), headers });
  }
  return done({ ok: true, opaque: true, redirects, url: fetched.url });
} catch (e) { return done({ ok: false, phase: "script", error: msg(e) }); }`;
}

function between(output: string, a: string, b: string): string | undefined {
  const i = output.indexOf(a),
    j = i < 0 ? -1 : output.indexOf(b, i + a.length);
  return i < 0 || j < 0 ? undefined : output.slice(i + a.length, j);
}
interface HopMeta {
  status: number;
  headers: Record<string, string>;
  url: string;
  cut?: "idle" | "time" | "bytes";
  ms?: number;
  /** the body's bytes, left in the page */
  size: number;
}
type HopData =
  | { ok: false; phase: string; error: string }
  | { ok: true; opaque?: false; meta: HopMeta }
  | { ok: true; opaque: true; redirects: { status: number; location: string; headers: Record<string, string> }[] };
type HopResult = PageFetchResult & { location?: string };
export interface BrowseFetchOptions {
  origin: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutMs?: number;
  credentials?: "include" | "omit";
  pace?: () => Promise<void>;
  redirect?: (from: Hop, status: number, location: string, taken: number) => Hop | Promise<Hop>;
}

/**
 * A tier-2 fetch in the Chrome connected to OpenCode Browse. The fetch stays in that browser's page,
 * with its own cookies, one redirect hop at a time; the CLI's network capture supplies a redirect's
 * status and location because `fetch(..., { redirect: "manual" })` hides them as an opaque redirect.
 */
export async function fetchViaBrowse(o: BrowseFetchOptions, cli: BrowseCli = runBrowseCli): Promise<PageFetchResult> {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    began = Date.now(),
    deadline = began + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now()),
    binary = browseBinary() ?? "browse";
  await browseReady(cli, binary, Math.min(5000, Math.max(1000, left())));
  await o.pace?.();
  const headers = Object.fromEntries(Object.entries(o.headers).filter(([k]) => !k.startsWith(":")));
  let hop: Hop = {
    url: o.url,
    method: o.method,
    headers,
    body: o.method === "GET" || o.method === "HEAD" ? undefined : o.body,
  };
  const t0 = performance.now();
  let redirected = false;
  // named here, not read from the CLI's answer: a tab whose answer never came is closed all the same
  const tab = `api-anything-${randomUUID()}`;

  /** Run a script in the tab; what it returned, or a throw saying why there is nothing. */
  const execute = async <T>(script: string, markerStart: string, markerEnd: string, remaining: number): Promise<T> => {
    const args = ["execute", "--file", "-", "--timeoutMs", String(Math.max(1000, remaining + 1500)), "--tab", tab];
    const r = await cli(binary, args, Math.max(1500, remaining + 3000), script);
    const raw = between(r.stdout, markerStart, markerEnd);
    const data = raw === undefined ? undefined : parseJson<T>(raw);
    if (data !== undefined) return data;
    if (r.timedOut || /timed out|timeout/i.test(`${r.stdout}\n${r.stderr}`)) throw timeoutError(timeoutMs, began);
    const said = r.stdout.split("\n").filter((line) => !/^tab: /.test(line));
    const detail = firstLine(r.stderr) || firstLine(said.join(" ")) || `exit ${r.code ?? "signal"}`;
    throw new Error(`OpenCode Browse failed to run the page fetch: ${detail}`);
  };

  const once = async (current: Hop, bodyBase64: string | undefined, remaining: number): Promise<HopResult> => {
    const marker = randomUUID().replace(/-/g, "");
    const markerStart = `__AA_BROWSE_${marker}__`,
      markerEnd = `__AA_BROWSE_END_${marker}__`,
      key = `__aa_body_${marker}`;
    const script = browseHopScript({
      origin: o.origin,
      url: current.url,
      method: current.method,
      headers: current.headers,
      ...(current.body !== undefined && bodyBase64 === undefined ? { body: current.body } : {}),
      ...(bodyBase64 !== undefined ? { bodyBase64 } : {}),
      credentials: o.credentials ?? "include",
      left: Math.max(1, remaining - 300),
      gotoTimeoutMs: Math.min(10_000, Math.max(1000, remaining - 100)),
      stream: {
        idle: STREAM_IDLE_MS,
        max: Math.max(0, Math.min(STREAM_MAX_MS, remaining - 500)),
        cap: MAX_BODY_BYTES,
      },
      markerStart,
      markerEnd,
      key,
    });
    const data = await execute<HopData>(script, markerStart, markerEnd, remaining);
    if (!data.ok) {
      if (/timed out|timeout/i.test(data.error)) throw timeoutError(timeoutMs, began);
      if (["capture", "capture-stop"].includes(data.phase))
        throw new AttachError(`OpenCode Browse could not run the tier-2 fetch: ${data.error}`, BROWSE_SETUP_NEXT);
      if (data.phase === "origin") throw new Error(`OpenCode Browse could not open the origin page: ${data.error}`);
      if (data.phase === "fetch") throw new Error(`the page's fetch failed through OpenCode Browse: ${data.error}`);
      throw new Error(`OpenCode Browse could not complete the page fetch: ${data.error}`);
    }
    if (data.opaque) {
      const origin = new URL(current.url).origin,
        [answer, extra] = data.redirects;
      const no = (why: string) => new Error(`not following a redirect from ${origin}: ${why}`);
      if (!answer) throw no("its answer was not seen in OpenCode Browse's network capture");
      if (extra)
        throw no(
          "OpenCode Browse's network capture saw more than one answer for the request, so which one is this call's cannot be told",
        );
      const location = String(answer.location ?? "");
      if (!location) throw no("its Location header was empty");
      if (/\[redacted\]/i.test(location))
        throw no("its address carries what looks like a credential, which OpenCode Browse's network capture hides");
      return { status: answer.status, headers: answer.headers ?? {}, body: "", url: current.url, ms: 0, location };
    }
    const { cut, ms, size, ...meta } = data.meta;
    if (size > MAX_BODY_BYTES) throw bodyOver(size);
    const pieces: Buffer[] = [];
    for (let at = 0; at < size; at += SLICE) {
      if (left() <= 1) throw timeoutError(timeoutMs, began);
      const slice = browseSliceScript({ key, at, markerStart, markerEnd });
      const piece = await execute<string | null>(slice, markerStart, markerEnd, left());
      if (piece === null)
        throw new Error("the page OpenCode Browse fetched from went to another address before its answer was read");
      pieces.push(Buffer.from(piece, "base64"));
    }
    const body = Buffer.concat(pieces);
    if (body.length !== size)
      throw new Error(`OpenCode Browse returned ${body.length} of the response's ${size} bytes`);
    return {
      status: meta.status,
      headers: meta.headers ?? {},
      body: body.toString("utf8"),
      url: meta.url || current.url,
      ms: ms ?? 0,
      ...(cut ? { truncated: streamCut(cut, ms ?? 0) } : {}),
    };
  };

  try {
    const opened = await cli(binary, ["tabs", "new", "--id", tab], Math.min(10_000, Math.max(1000, left())));
    if (opened.code !== 0)
      throw new AttachError(
        `OpenCode Browse could not open a tab: ${firstLine(opened.stderr || opened.stdout) || `exit ${opened.code ?? "signal"}`}`,
        BROWSE_SETUP_NEXT,
      );
    for (let hops = 0; ; hops++) {
      const remaining = left();
      if (remaining <= 50) throw timeoutError(timeoutMs, began);
      const { location, ...r } = await once(hop, hops === 0 ? o.bodyBase64 : undefined, remaining);
      redirected ||= !!location;
      if (!location || !o.redirect) {
        const { ms: _ms, ...answer } = r;
        return { ...answer, ms: Math.round(performance.now() - t0), redirected };
      }
      hop = await o.redirect(hop, r.status, location, hops);
    }
  } finally {
    await cli(binary, ["tabs", "close", "--tab", tab], 5000).catch(() => undefined);
  }
}
