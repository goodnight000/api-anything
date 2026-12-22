/**
 * Tier-2 page fetches through the Chrome the OpenCode Browse extension is connected to, using its
 * loopback relay through the `browse` CLI (`API_ANYTHING_BROWSE`). One fresh tab per fetch, closed
 * afterwards; request and response bodies travel through the relay's file sandbox so the CLI's result
 * size limit does not cap a response.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachError, browseBinary } from "./attach.js";
import type { PageFetchResult } from "./browser.js";
import {
  browsePairingUrl,
  discoverExtensionProfiles,
  type ExtensionConnectResult,
  type ExtensionProfile,
  openProfileUrl,
  profileLabel,
  profilesWithExtension,
  type SpawnDetached,
  waitFor,
} from "./extensions.js";
import { MAX_BODY_BYTES } from "./http.js";
import type { Request as Hop } from "./spec.js";
import { STREAM_IDLE_MS, STREAM_MAX_MS, streamCut } from "./stream.js";

const DEFAULT_TIMEOUT_MS = 30_000;
/** Larger request bodies travel through a temporary file instead of the CLI argument. */
const INLINE_BODY_MAX = 4096;
const CLI_STDOUT_MAX = 4 * 1024 * 1024;
const BROWSE_SETUP_NEXT =
  "install OpenCode Browse (https://github.com/anomalyco/browse), pair its extension (`browse install` or `browse status --json`), keep Chrome open, and retry; or unset API_ANYTHING_BROWSE";

export interface BrowseCliResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type BrowseCli = (binary: string, args: string[], timeoutMs: number) => Promise<BrowseCliResult>;

/** Run the `browse` executable with an argument list (no shell) and a hard timeout. */
export const runBrowseCli: BrowseCli = (binary, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: process.env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < CLI_STDOUT_MAX) stdout += chunk.slice(0, CLI_STDOUT_MAX - stdout.length);
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < CLI_STDOUT_MAX) stderr += chunk.slice(0, CLI_STDOUT_MAX - stderr.length);
    });
    child.on("error", (e) => finish(() => reject(e)));
    child.on("close", (code) => finish(() => resolve({ code, stdout, stderr, timedOut })));
  });

const firstLine = (e: unknown) =>
  String((e as Error)?.message ?? e)
    .split("\n")[0]!
    .trim();

function timeoutError(timeoutMs: number, began: number): Error {
  return new Error(
    `no response within ${timeoutMs} ms (${Date.now() - began} ms elapsed since tier 2 Browse fetch started)`,
  );
}

interface BrowseStatus {
  connected?: boolean;
  pairingState?: string;
  nextStep?: string;
  relay?: { endpoint?: string };
  extension?: { connected?: boolean };
}

const browseConnected = (r: BrowseCliResult, status: BrowseStatus): boolean =>
  r.code === 0 &&
  status.connected === true &&
  status.pairingState === "connected" &&
  status.extension?.connected === true;

function relayPort(endpoint: unknown): number {
  try {
    const port = Number(new URL(String(endpoint ?? "")).port);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
  } catch {
    /* default below */
  }
  return 19988;
}

export interface BrowsePairHandle {
  done: Promise<BrowseCliResult>;
  kill: () => void;
}

export type BrowsePairSpawn = (
  binary: string,
  waitSeconds: number,
  timeoutMs: number,
  onCode: (code: string) => void,
) => BrowsePairHandle;

export type BrowsePairingUrl = (code: string, port: number) => string;

function spawnBrowsePair(
  env: NodeJS.ProcessEnv,
  binary: string,
  waitSeconds: number,
  timeoutMs: number,
  onCode: (code: string) => void,
): BrowsePairHandle {
  const child = spawn(binary, ["pair", "--wait-seconds", String(waitSeconds)], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env,
  });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let sawCode = false;
  const scan = () => {
    if (sawCode) return;
    const m = /(?:^|\n)Pairing code:\s*([0-9A-Za-z-]{8,9})/.exec(stdout);
    if (m) {
      sawCode = true;
      onCode(m[1]!);
    }
  };
  const timer = setTimeout(
    () => {
      timedOut = true;
      child.kill();
    },
    Math.max(1000, timeoutMs),
  );
  timer.unref?.();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (stdout.length < CLI_STDOUT_MAX) stdout += chunk.slice(0, CLI_STDOUT_MAX - stdout.length);
    scan();
  });
  child.stderr.on("data", (chunk: string) => {
    if (stderr.length < CLI_STDOUT_MAX) stderr += chunk.slice(0, CLI_STDOUT_MAX - stderr.length);
    scan();
  });
  const done = new Promise<BrowseCliResult>((resolve, reject) => {
    let settled = false;
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
  return {
    done,
    kill: () => {
      clearTimeout(timer);
      if (child.exitCode === null && !child.killed) child.kill();
    },
  };
}

async function browseReady(cli: BrowseCli, binary: string, timeoutMs: number, allowAuto = true): Promise<void> {
  let r: BrowseCliResult;
  try {
    r = await cli(binary, ["status", "--json"], timeoutMs);
  } catch (e) {
    throw new AttachError(`OpenCode Browse (${binary}) could not be started: ${firstLine(e)}`, BROWSE_SETUP_NEXT);
  }
  if (r.timedOut)
    throw new AttachError(
      `OpenCode Browse (${binary}) did not answer "browse status" within ${timeoutMs} ms`,
      BROWSE_SETUP_NEXT,
    );
  let status: BrowseStatus;
  try {
    status = JSON.parse(r.stdout) as BrowseStatus;
  } catch {
    throw new AttachError(
      `OpenCode Browse's status did not come back as JSON (exit ${r.code ?? "signal"}): ${firstLine(r.stderr || r.stdout) || "no output"}`,
      BROWSE_SETUP_NEXT,
    );
  }
  if (browseConnected(r, status)) return;
  if (allowAuto) {
    const res = await autoConnectBrowse(Math.min(15_000, Math.max(3000, timeoutMs)));
    if (res.connected) return;
  }
  throw new AttachError(
    `OpenCode Browse is not connected to Chrome${status.pairingState ? ` (pairing ${status.pairingState})` : ""}: ${firstLine(r.stderr || status.nextStep || "") || "browse status reports no connected browser"}`,
    BROWSE_SETUP_NEXT,
  );
}

export interface ConnectBrowseOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Explicit profiles (tests/status); omitted means discover every Chromium browser/profile. */
  profiles?: ExtensionProfile[];
  /** Override the `browse` CLI runner (tests). */
  cli?: BrowseCli;
  /** Override how the pairing process is started and its code read (tests). */
  pair?: BrowsePairSpawn;
  /** Override how a profile URL is opened (tests). */
  spawn?: SpawnDetached;
  open?: (profile: ExtensionProfile, url: string) => unknown;
  /** Override the pairing URL builder (tests). */
  pairingUrl?: BrowsePairingUrl;
  /** Safety cap for the auto-connect wait. Default 15 s. */
  timeoutMs?: number;
  /** Poll spacing while waiting; checks always run immediately first. Default 100 ms. */
  pollMs?: number;
}

const AUTO_CONNECT_RETRY_MS = 10_000;
let autoConnectPromise: Promise<ExtensionConnectResult> | undefined;
let autoConnectFailedAt = 0;

async function autoConnectBrowse(timeoutMs: number): Promise<ExtensionConnectResult> {
  if (autoConnectPromise) return autoConnectPromise;
  if (Date.now() - autoConnectFailedAt < AUTO_CONNECT_RETRY_MS)
    return {
      kind: "browse",
      connected: false,
      profiles: [],
      browsers: [],
      message: "the OpenCode Browse bridge is still unavailable after a recent reconnect attempt",
    };
  autoConnectPromise = connectBrowseExtension({ timeoutMs })
    .catch(
      (e): ExtensionConnectResult => ({
        kind: "browse",
        connected: false,
        profiles: [],
        browsers: [],
        message: `the OpenCode Browse bridge could not be connected: ${firstLine(e)}`,
      }),
    )
    .then((res) => {
      if (!res.connected) autoConnectFailedAt = Date.now();
      return res;
    })
    .finally(() => {
      autoConnectPromise = undefined;
    });
  return autoConnectPromise;
}

/**
 * Ensure the OpenCode Browse extension is connected. If `browse status --json` already reports a
 * connected extension, returns at once. Otherwise discovers every Chromium browser/profile that
 * has the extension, runs `browse pair`, opens the pairing URL in those profiles, and waits
 * (state-based, immediate first check) for the extension to report connected.
 */
export async function connectBrowseExtension(opts: ConnectBrowseOptions = {}): Promise<ExtensionConnectResult> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const pollMs = opts.pollMs ?? 100;
  const started = Date.now();
  const cli = opts.cli ?? runBrowseCli;
  const binary = browseBinary(env) ?? "browse";
  const allProfiles = opts.profiles ?? discoverExtensionProfiles({ env, platform });
  const profiles = profilesWithExtension(allProfiles, "browse");
  const browsers = [...new Set(profiles.map((p) => p.browser))];
  let lastError: unknown;
  const statusNow = async (ms: number): Promise<BrowseStatus | undefined> => {
    try {
      const r = await cli(binary, ["status", "--json"], ms);
      if (r.timedOut || r.code !== 0) return undefined;
      const status = JSON.parse(r.stdout) as BrowseStatus;
      return browseConnected(r, status) ? status : undefined;
    } catch (e) {
      lastError = e;
      return undefined;
    }
  };
  const initial = await statusNow(Math.max(100, Math.min(1000, timeoutMs)));
  if (initial)
    return {
      kind: "browse",
      connected: true,
      profiles,
      browsers,
      message: `OpenCode Browse bridge connected${profiles.length ? ` (${profiles.map(profileLabel).join(", ")})` : ""}`,
    };
  if (!profiles.length)
    return {
      kind: "browse",
      connected: false,
      profiles: [],
      browsers: [],
      message: "no Chromium browser profile has the OpenCode Browse extension installed",
      next: "install the OpenCode Browse extension in Chrome, Edge, Brave, Chromium, Vivaldi or Arc, keep that browser open, then retry",
    };
  const open =
    opts.open ??
    ((profile: ExtensionProfile, url: string) => openProfileUrl(profile, url, { env, platform, spawn: opts.spawn }));
  const pairSpawn: BrowsePairSpawn =
    opts.pair ?? ((bin, waitSeconds, ms, onCode) => spawnBrowsePair(env, bin, waitSeconds, ms, onCode));
  let handle: BrowsePairHandle | undefined;
  let opening: Promise<void> | undefined;
  const urlFor = opts.pairingUrl ?? browsePairingUrl;
  try {
    handle = pairSpawn(binary, Math.max(1, Math.ceil(timeoutMs / 1000)), timeoutMs, (code) => {
      opening = (async () => {
        let port = 19988;
        try {
          const r = await cli(binary, ["status", "--json"], 1000);
          if (!r.timedOut && r.code === 0) {
            const status = JSON.parse(r.stdout) as BrowseStatus;
            port = relayPort(status.relay?.endpoint);
          }
        } catch {
          /* default relay port */
        }
        let url: string;
        try {
          url = urlFor(code, port);
        } catch (e) {
          lastError = e;
          return;
        }
        for (const profile of profiles) {
          try {
            await open(profile, url);
          } catch (e) {
            lastError = e;
          }
        }
      })();
    });
    void handle.done.catch((e) => {
      lastError = e;
    });
  } catch (e) {
    return {
      kind: "browse",
      connected: false,
      profiles,
      browsers,
      message: `could not start OpenCode Browse's pairing: ${firstLine(e)}`,
      next: BROWSE_SETUP_NEXT,
    };
  }
  const remaining = Math.max(0, timeoutMs - (Date.now() - started));
  const connected = await waitFor(
    async () => {
      const left = timeoutMs - (Date.now() - started);
      return statusNow(Math.max(100, Math.min(1000, Math.max(100, left))));
    },
    remaining,
    pollMs,
  );
  if (opening) await opening.catch(() => undefined);
  handle.kill();
  if (connected)
    return {
      kind: "browse",
      connected: true,
      profiles,
      browsers,
      message: `OpenCode Browse bridge connected (${profiles.map(profileLabel).join(", ")})`,
    };
  const detail = lastError ? firstLine(lastError) : "";
  return {
    kind: "browse",
    connected: false,
    profiles,
    browsers,
    message: `OpenCode Browse did not connect within ${timeoutMs} ms${detail ? ` (${detail})` : ""}`,
    next: "keep the browser open with the OpenCode Browse extension enabled and retry; run browse pair if the extension is unpaired",
  };
}

interface HopScriptOptions {
  origin: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  bodyFile?: string;
  credentials: "include" | "omit";
  left: number;
  gotoTimeoutMs: number;
  stream: { idle: number; max: number; cap: number };
  markerStart: string;
  markerEnd: string;
}

/** The script `browse execute` runs for one hop. It leaves bodies in the relay's file sandbox. */
export function browseHopScript(o: HopScriptOptions): string {
  return `const OPTS = ${JSON.stringify(o)};
const START = ${JSON.stringify(o.markerStart)};
const END = ${JSON.stringify(o.markerEnd)};
const done = (x) => START + JSON.stringify(x) + END;
try {
  let here = "";
  try { here = new URL(page.url()).origin; } catch {}
  if (here !== OPTS.origin) {
    try {
      await page.goto(OPTS.origin, { waitUntil: "domcontentloaded", timeout: OPTS.gotoTimeoutMs });
    } catch (e) {
      return done({ ok: false, phase: "origin", error: String(e && e.message || e) });
    }
    try { here = new URL(page.url()).origin; } catch {}
    if (here !== OPTS.origin)
      return done({
        ok: false,
        phase: "origin",
        error: "the origin page landed on " + page.url() + " instead of " + OPTS.origin + "; the OpenCode Browse bridge cannot serve a blank page at that origin",
      });
  }
  let bodyText = OPTS.body;
  let bodyBase64 = OPTS.bodyBase64;
  if (OPTS.bodyFile) {
    try {
      const raw = await files.read(OPTS.bodyFile, "utf8");
      if (OPTS.bodyBase64 !== undefined) bodyBase64 = raw;
      else bodyText = raw;
    } catch (e) {
      return done({
        ok: false,
        phase: "request-file",
        error: "the Browse sandbox could not read request body file " + OPTS.bodyFile + ": " + String(e && e.message || e),
      });
    }
  }
  try {
    await network.start();
  } catch (e) {
    return done({ ok: false, phase: "capture", error: "network capture did not start: " + String(e && e.message || e) });
  }
  let fetched;
  try {
    fetched = await page.evaluate(async (o) => {
      const body = o.bodyBase64 ? Uint8Array.from(atob(o.bodyBase64), (c) => c.charCodeAt(0)) : o.body;
      const r = await fetch(o.url, {
        method: o.method,
        headers: o.headers,
        body,
        credentials: o.credentials,
        redirect: "manual",
        signal: AbortSignal.timeout(o.left),
      });
      if (r.type === "opaqueredirect") return { opaque: true, url: r.url };
      const h = {};
      r.headers.forEach((v, k) => { h[k] = v; });
      let cut;
      const start = Date.now();
      if (!r.body || !/^\\s*text\\/event-stream\\s*(;|$)/i.test(r.headers.get("content-type") ?? ""))
        return {
          opaque: false,
          status: r.status,
          headers: h,
          body: await r.text(),
          url: r.url,
          cut,
          ms: Date.now() - start,
        };
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      let bytes = 0;
      let last = start;
      let pending;
      for (;;) {
        const idleAt = last + o.stream.idle;
        const end = start + o.stream.max;
        const wait = Math.min(idleAt, end) - Date.now();
        if (wait <= 0) {
          cut = idleAt < end ? "idle" : "time";
          break;
        }
        pending ??= reader.read();
        let timer;
        const got = await Promise.race([
          pending,
          new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), wait); }),
        ]);
        clearTimeout(timer);
        if (!got) continue;
        pending = undefined;
        if (got.done) break;
        bytes += got.value.byteLength;
        if (bytes > o.stream.cap) {
          cut = "bytes";
          break;
        }
        const piece = decoder.decode(got.value, { stream: true });
        text += piece;
        if (/(?:^|[\\r\\n])[^:\\r\\n]/.test(piece)) last = Date.now();
      }
      if (cut) void reader.cancel().catch(() => {});
      return {
        opaque: false,
        status: r.status,
        headers: h,
        body: text,
        url: r.url,
        cut,
        ms: Date.now() - start,
      };
    }, {
      url: OPTS.url,
      method: OPTS.method,
      headers: OPTS.headers,
      body: bodyText,
      bodyBase64,
      credentials: OPTS.credentials,
      left: OPTS.left,
      stream: OPTS.stream,
    });
  } catch (e) {
    await network.stop().catch(() => {});
    return done({ ok: false, phase: "fetch", error: String(e && e.message || e) });
  }
  let captured = null;
  try {
    captured = await network.stop();
  } catch (e) {
    if (fetched.opaque)
      return done({
        ok: false,
        phase: "capture-stop",
        error: "network capture did not stop after a redirect: " + String(e && e.message || e),
      });
  }
  if (!fetched.opaque) {
    const name = "api-anything-browse-" + Math.random().toString(36).slice(2) + "-" + Date.now() + ".body";
    try {
      await files.write(name, fetched.body);
    } catch (e) {
      return done({
        ok: false,
        phase: "response-file",
        error: "the Browse sandbox could not write the response body: " + String(e && e.message || e),
      });
    }
    return done({
      ok: true,
      meta: { ...fetched, body: undefined, bodyFile: name, filesDir: files.dir },
    });
  }
  const bare = (u) => String(u).split("#")[0];
  const redirects = [];
  for (const ex of (captured && captured.exchanges) || []) {
    if (!ex || !ex.request || !ex.response) continue;
    if (ex.request.method !== OPTS.method) continue;
    if (bare(ex.request.url) !== bare(OPTS.url)) continue;
    const status = ex.response.status;
    if (!(status >= 300 && status < 400)) continue;
    const hs = ex.response.headers || [];
    const loc = hs.find((x) => String(x.name).toLowerCase() === "location");
    if (!loc) continue;
    const headers = {};
    for (const hh of hs) headers[String(hh.name).toLowerCase()] = hh.value;
    if (!redirects.some((r) => r.status === status && r.location === loc.value))
      redirects.push({ status, location: String(loc.value), headers });
  }
  return done({ ok: true, opaque: true, redirects, url: fetched.url });
} catch (e) {
  return done({ ok: false, phase: "script", error: String(e && e.message || e) });
}`;
}

function between(output: string, start: string, end: string): string | undefined {
  const a = output.indexOf(start);
  if (a < 0) return undefined;
  const b = output.indexOf(end, a + start.length);
  if (b < 0) return undefined;
  return output.slice(a + start.length, b);
}

function stripLongPrefix(dir: string): string {
  return dir.replace(/^\\\\\?\\/, "");
}

type HopResult = PageFetchResult & { location?: string };

export interface BrowseFetchOptions {
  origin: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutMs?: number;
  redirect?: (from: Hop, status: number, location: string, taken: number) => Hop | Promise<Hop>;
  credentials?: "include" | "omit";
  pace?: () => Promise<void>;
  own?: boolean;
}

/**
 * A tier-2 fetch in the Chrome connected to OpenCode Browse. The fetch stays in that browser's page,
 * with its own cookies, one redirect hop at a time; the CLI's network capture supplies a redirect's
 * status and location because `fetch(..., { redirect: "manual" })` hides them as an opaque redirect.
 */
export async function fetchViaBrowse(o: BrowseFetchOptions, cli: BrowseCli = runBrowseCli): Promise<PageFetchResult> {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const began = Date.now();
  const deadline = began + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const binary = browseBinary() ?? "browse";
  // Auto-connect discovers/opens real browsers, so only the real CLI path runs it (tests pass a stub).
  await browseReady(cli, binary, Math.min(5000, Math.max(1000, left())), cli === runBrowseCli);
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
  let tab: string | undefined;

  const once = async (current: Hop, bodyBase64: string | undefined, remaining: number): Promise<HopResult> => {
    const marker = randomUUID().replace(/-/g, "");
    const markerStart = `__AA_BROWSE_${marker}__`;
    const markerEnd = `__AA_BROWSE_END_${marker}__`;
    const payload = bodyBase64 ?? current.body;
    const largeBody = payload !== undefined && payload.length > INLINE_BODY_MAX;
    const requestFile = largeBody ? `api-anything-browse-req-${marker}.body` : undefined;
    let requestPath: string | undefined;
    if (requestFile) {
      requestPath = join(tmpdir(), requestFile);
      await writeFile(requestPath, payload!, { encoding: "utf8", mode: 0o600 });
    }
    try {
      const script = browseHopScript({
        origin: o.origin,
        url: current.url,
        method: current.method,
        headers: current.headers,
        ...(current.body !== undefined && bodyBase64 === undefined && !requestFile ? { body: current.body } : {}),
        ...(bodyBase64 !== undefined && !requestFile ? { bodyBase64 } : {}),
        ...(requestFile ? { bodyFile: requestFile } : {}),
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
      });
      const args = ["execute", "--code", script, "--timeoutMs", String(Math.max(1000, remaining + 1500))];
      if (tab) args.push("--tab", tab);
      const r = await cli(binary, args, Math.max(1500, remaining + 3000));
      const tabMatch = /^tab: ([^\s]+)/m.exec(r.stdout);
      if (tabMatch && !tab) tab = tabMatch[1];
      const raw = between(r.stdout, markerStart, markerEnd);
      let data:
        | {
            ok: false;
            phase: string;
            error: string;
          }
        | {
            ok: true;
            opaque?: false;
            meta: {
              status: number;
              headers: Record<string, string>;
              url: string;
              cut?: "idle" | "time" | "bytes";
              ms?: number;
              bodyFile: string;
              filesDir: string;
            };
          }
        | {
            ok: true;
            opaque: true;
            redirects: { status: number; location: string; headers: Record<string, string> }[];
          }
        | undefined;
      try {
        data = raw === undefined ? undefined : JSON.parse(raw);
      } catch {
        data = undefined;
      }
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
        if (data.phase === "request-file" || data.phase === "capture")
          throw new AttachError(`OpenCode Browse could not run the tier-2 fetch: ${data.error}`, BROWSE_SETUP_NEXT);
        if (data.phase === "origin") throw new Error(`OpenCode Browse could not open the origin page: ${data.error}`);
        if (data.phase === "fetch") throw new Error(`the page's fetch failed through OpenCode Browse: ${data.error}`);
        throw new Error(`OpenCode Browse could not complete the page fetch: ${data.error}`);
      }
      if (data.opaque) {
        if (!data.redirects.length)
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: its answer was not seen in OpenCode Browse's network capture`,
          );
        if (data.redirects.length > 1)
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: OpenCode Browse's network capture saw more than one answer for the request, so which one is this call's cannot be told`,
          );
        const answer = data.redirects[0]!;
        const location = String(answer.location ?? "");
        if (!location)
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: its Location header was empty`,
          );
        if (/\[redacted\]/i.test(location))
          throw new Error(
            `not following a redirect from ${new URL(current.url).origin}: OpenCode Browse's network capture redacted its Location header`,
          );
        return {
          status: answer.status,
          headers: answer.headers ?? {},
          body: "",
          url: current.url,
          ms: 0,
          location,
        };
      }
      const file = String(data.meta.bodyFile ?? "");
      if (!/^api-anything-browse-[\w.-]+$/.test(file))
        throw new Error(`OpenCode Browse returned an unexpected response body file name: ${file}`);
      const dir = stripLongPrefix(String(data.meta.filesDir ?? ""));
      const bodyPath = join(dir, file);
      let body: string;
      try {
        body = await readFile(bodyPath, "utf8");
      } catch (e) {
        throw new Error(`the response body OpenCode Browse wrote could not be read (${firstLine(e)}): ${bodyPath}`);
      } finally {
        await rm(bodyPath, { force: true }).catch(() => {});
      }
      const { bodyFile: _bodyFile, filesDir: _filesDir, cut, ms, ...meta } = data.meta;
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
      if (requestPath) await rm(requestPath, { force: true }).catch(() => {});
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
