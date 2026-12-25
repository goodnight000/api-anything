/**
 * Tier-2 fetches through the Chrome OpenCode Browse is connected to (`API_ANYTHING_BROWSE`): one fresh
 * tab per fetch, its script on stdin, bodies back in base64 slices through Browse's file sandbox.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { AttachError, browseBinary } from "./attach.js";
import type { PageFetchResult } from "./browser.js";
import { MAX_BODY_BYTES } from "./http.js";
import type { Request as Hop } from "./spec.js";
import { STREAM_IDLE_MS, STREAM_MAX_MS, streamCut } from "./stream.js";

const DEFAULT_TIMEOUT_MS = 30_000,
  CLI_STDOUT_MAX = 4 * 1024 * 1024,
  RESULT_CHUNK = 30_000;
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
  bodyFile: string;
};
/** The script `browse execute --file -` runs for one hop. The body is read in slices for the relay file sandbox. */
export function browseHopScript(o: HopScriptOptions): string {
  return `const O = ${JSON.stringify({ ...o, chunk: RESULT_CHUNK })};
const done = (x) => O.markerStart + JSON.stringify(x) + O.markerEnd, KEY = O.markerStart + "body", msg = (e) => String((e && e.message) || e);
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
      globalThis[o.key] = text; return { opaque: false, status: r.status, headers: h, url: r.url, cut, ms: Date.now() - start, len: text.length };
    }, { url: O.url, method: O.method, headers: O.headers, body: O.body, bodyBase64: O.bodyBase64, credentials: O.credentials, left: O.left, stream: O.stream, key: KEY });
  } catch (e) { await network.stop().catch(() => {}); return done({ ok: false, phase: "fetch", error: msg(e) }); }
  let captured = null; try { captured = await network.stop(); } catch (e) { if (fetched.opaque) return done({ ok: false, phase: "capture-stop", error: "network capture did not stop after a redirect: " + msg(e) }); }
  if (!fetched.opaque) { let text = "", at = 0; try {
    for (; at < fetched.len;) {
      const part = await page.evaluate(({ key, at, size }) => {
        const s = globalThis[key]; if (typeof s !== "string") return null;
        let end = Math.min(s.length, at + size); if (end < s.length && end > at) { const c = s.charCodeAt(end - 1); if (c >= 0xd800 && c <= 0xdbff) end--; }
        const piece = s.slice(at, end), bytes = new Uint8Array(piece.length * 2);
        for (let i = 0; i < piece.length; i++) { const c = piece.charCodeAt(i); bytes[i * 2] = c & 255; bytes[i * 2 + 1] = c >> 8; }
        let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) { const c = bytes.subarray(i, i + 0x8000); for (let j = 0; j < c.length; j++) bin += String.fromCharCode(c[j]); }
        return { end, b64: btoa(bin) };
      }, { key: KEY, at, size: O.chunk });
      if (!part) throw new Error("the response body was no longer in the page");
      const bin = atob(part.b64);
      for (let i = 0; i < bin.length; i += 0x4000) { const u = []; for (let j = i; j < Math.min(bin.length, i + 0x4000); j += 2) u.push(bin.charCodeAt(j) | (bin.charCodeAt(j + 1) << 8)); text += String.fromCharCode.apply(null, u); }
      at = part.end;
    }
    await files.write(O.bodyFile, text);
  } catch (e) { return done({ ok: false, phase: "response-file", error: "the response body could not be read or written: " + msg(e) }); }
  finally { await page.evaluate((key) => { try { delete globalThis[key]; } catch {} }, KEY).catch(() => {}); }
  return done({ ok: true, meta: { ...fetched, len: undefined, filesDir: files.dir } }); }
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
const stripLongPrefix = (dir: string): string => dir.replace(/^\\\\\?\\/, "");
/** Response files written by calls whose CLI answer was lost; cleaned when a file sandbox is next known. */
const orphanFiles = new Set<string>();
async function cleanOrphans(dir: string): Promise<void> {
  for (const name of [...orphanFiles])
    try {
      await rm(join(dir, name), { force: true });
      orphanFiles.delete(name);
    } catch {}
}

interface HopMeta {
  status: number;
  headers: Record<string, string>;
  url: string;
  cut?: "idle" | "time" | "bytes";
  ms?: number;
  filesDir: string;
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
  let redirected = false,
    tab: string | undefined,
    filesDir: string | undefined;

  const once = async (current: Hop, bodyBase64: string | undefined, remaining: number): Promise<HopResult> => {
    const marker = randomUUID().replace(/-/g, "");
    const markerStart = `__AA_BROWSE_${marker}__`,
      markerEnd = `__AA_BROWSE_END_${marker}__`,
      bodyFile = `api-anything-browse-${marker}.body`;
    let responseDone = false;
    try {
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
        bodyFile,
      });
      const args = ["execute", "--file", "-", "--timeoutMs", String(Math.max(1000, remaining + 1500))];
      if (tab) args.push("--tab", tab);
      const r = await cli(binary, args, Math.max(1500, remaining + 3000), script);
      const tabMatch = /^tab: ([^\s]+)/m.exec(r.stdout);
      if (tabMatch && !tab) tab = tabMatch[1];
      const raw = between(r.stdout, markerStart, markerEnd);
      let data: HopData | undefined;
      try {
        data = raw === undefined ? undefined : (JSON.parse(raw) as HopData);
      } catch {}
      if (!data) {
        if (r.timedOut || /timed out|timeout/i.test(`${r.stdout}\n${r.stderr}`)) throw timeoutError(timeoutMs, began);
        const detail =
          firstLine(r.stderr) ||
          firstLine(
            r.stdout
              .split("\n")
              .filter((line) => !/^tab: /.test(line))
              .join(" "),
          ) ||
          `exit ${r.code ?? "signal"}`;
        throw new Error(`OpenCode Browse failed to run the page fetch: ${detail}`);
      }
      if (!data.ok) {
        if (/timed out|timeout/i.test(data.error)) throw timeoutError(timeoutMs, began);
        if (["capture", "capture-stop", "response-file"].includes(data.phase))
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
        if (/\[redacted\]/i.test(location)) throw no("OpenCode Browse's network capture redacted its Location header");
        responseDone = true;
        return { status: answer.status, headers: answer.headers ?? {}, body: "", url: current.url, ms: 0, location };
      }
      const dir = stripLongPrefix(String(data.meta.filesDir ?? ""));
      if (!dir || !isAbsolute(dir))
        throw new Error(`OpenCode Browse returned an invalid response body files directory: ${dir || "(empty)"}`);
      filesDir = dir;
      await cleanOrphans(dir);
      const bodyPath = join(dir, bodyFile);
      let body: string;
      try {
        body = await readFile(bodyPath, "utf8");
      } catch (e) {
        throw new Error(`the response body OpenCode Browse wrote could not be read (${firstLine(e)}): ${bodyPath}`);
      } finally {
        await rm(bodyPath, { force: true }).catch(() => {});
      }
      responseDone = true;
      const { cut, ms, ...meta } = data.meta;
      return {
        status: meta.status,
        headers: meta.headers ?? {},
        body,
        url: meta.url || current.url,
        ms: typeof ms === "number" ? ms : 0,
        ...(cut ? { truncated: streamCut(cut, ms ?? 0) } : {}),
        location: undefined,
      };
    } finally {
      if (!responseDone) orphanFiles.add(bodyFile);
      if (orphanFiles.size && filesDir) await cleanOrphans(filesDir);
    }
  };

  try {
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
    if (tab) await cli(binary, ["tabs", "close", "--tab", tab], 5000).catch(() => undefined);
  }
}
