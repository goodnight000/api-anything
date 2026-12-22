/**
 * Native-messaging host for the ChatGPT Chrome extension (`com.openai.codexextension`), and the
 * setup/removal of its host manifest. Chrome launches `api-anything codex-host` through a generated
 * launcher; that process bridges stdio frames from the extension to a loopback HTTP JSON-RPC
 * endpoint whose ephemeral port and one-run token live in `~/.api-anything/codex-host.json`.
 *
 * Every path is resolved at runtime from the OS, the current install and the environment
 * (`API_ANYTHING_HOME`, `API_ANYTHING_CODEX_MANIFEST_DIR`); no machine-specific path is stored in
 * the source.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { AttachError } from "./attach.js";
import {
  CODEX_EXTENSION_ID,
  codexWakeUrl,
  discoverExtensionProfiles,
  type ExtensionConnectResult,
  type ExtensionProfile,
  nativeMessagingHostsDir,
  nativeMessagingRegistryKey,
  openProfileUrl,
  profilesWithExtension,
  type SpawnDetached,
  waitFor,
} from "./extensions.js";

export { CODEX_EXTENSION_ID };
export const CODEX_HOST_NAME = "com.openai.codexextension";
export const CODEX_SETUP_NEXT =
  "run api-anything codex install once, keep Chrome open with the ChatGPT extension enabled, and retry; or unset API_ANYTHING_CODEX";
/** Where Chrome registers the native-messaging host on Windows. */
export const CODEX_REGISTRY_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${CODEX_HOST_NAME}`;
const firstLine = (e: unknown) =>
  String((e as Error)?.message ?? e)
    .split("\n")[0]!
    .trim();

/** The api-anything home this process uses (`API_ANYTHING_HOME` overrides `~/.api-anything`). */
export const codexHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.API_ANYTHING_HOME || join(homedir(), ".api-anything");

/** The loopback RPC record written by the running native-messaging host. */
export const codexHostFile = (env: NodeJS.ProcessEnv = process.env): string => join(codexHome(env), "codex-host.json");

export interface CodexHostRecord {
  pid: number;
  port: number;
  token: string;
}

interface Pending {
  resolve: (msg: { result?: unknown; error?: { code?: number; message?: string } }) => void;
  timer: NodeJS.Timeout;
}

function writeHostRecord(file: string, record: CodexHostRecord): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Windows has no POSIX mode; the profile directory is the user's own.
  }
  renameSync(tmp, file);
}

function removeHostRecord(file: string, token: string): void {
  try {
    const current = JSON.parse(readFileSync(file, "utf8")) as Partial<CodexHostRecord>;
    if (current.token === token) rmSync(file, { force: true });
  } catch {
    // already gone or replaced by a newer host
  }
}

/**
 * Run as Chrome's native-messaging host until stdin closes. Frames on stdin/stdout are 4-byte
 * little-endian length-prefixed JSON. Extension requests (ping) are answered; responses resolve
 * HTTP `/rpc` calls; `onCDPEvent` notifications are buffered per tab for `bridge.drainEvents`.
 */
export function runCodexHost(): Promise<number> {
  return new Promise((resolve, reject) => {
    const recordFile = codexHostFile();
    const token = randomBytes(32).toString("hex");
    const pending = new Map<string, Pending>();
    const events = new Map<string, { method: string; params: unknown }[]>();
    let nextId = 1;
    let done = false;

    const sendFrame = (obj: unknown) => {
      const json = Buffer.from(JSON.stringify(obj), "utf8");
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32LE(json.length, 0);
      process.stdout.write(Buffer.concat([hdr, json]));
    };

    const rememberEvent = (params: unknown) => {
      if (!params || typeof params !== "object") return;
      const p = params as { source?: { tabId?: unknown }; method?: unknown; params?: unknown };
      if (typeof p.method !== "string" || p.source?.tabId === undefined) return;
      const key = String(p.source.tabId);
      const list = events.get(key) ?? [];
      list.push({ method: p.method, params: p.params ?? {} });
      if (list.length > 1000) list.splice(0, list.length - 1000);
      events.set(key, list);
    };

    const handleMessage = (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const m = msg as {
        id?: string | number;
        method?: string;
        params?: unknown;
        result?: unknown;
        error?: { code?: number; message?: string };
      };
      if (typeof m.method === "string") {
        if (m.id !== undefined) {
          if (m.method === "ping") {
            sendFrame({ jsonrpc: "2.0", id: m.id, result: "pong" });
            return;
          }
          sendFrame({
            jsonrpc: "2.0",
            id: m.id,
            error: { code: -32601, message: `host method not implemented: ${m.method}` },
          });
          return;
        }
        if (m.method === "onCDPEvent") rememberEvent(m.params);
        else if (m.method === "onSessionTabRemoved") {
          const p = m.params as { tabId?: unknown } | undefined;
          if (p?.tabId !== undefined) events.delete(String(p.tabId));
        }
        return;
      }
      if (m.id !== undefined) {
        const key = String(m.id);
        const p = pending.get(key);
        if (p) {
          pending.delete(key);
          clearTimeout(p.timer);
          p.resolve({
            ...(m.result !== undefined ? { result: m.result } : {}),
            ...(m.error ? { error: m.error } : {}),
          });
        }
      }
    };

    // Read native-messaging frames from stdin.
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    process.stdin.on("data", (chunk: Buffer) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
      while (buffer.length >= 4) {
        const len = buffer.readUInt32LE(0);
        if (len > 64 * 1024 * 1024) {
          buffer = Buffer.alloc(0);
          break;
        }
        if (buffer.length < 4 + len) break;
        const raw = buffer.subarray(4, 4 + len).toString("utf8");
        buffer = buffer.subarray(4 + len);
        try {
          handleMessage(JSON.parse(raw));
        } catch {
          // ignore malformed frames from the pipe
        }
      }
    });

    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const onSignal = () => {
      try {
        process.stdin.destroy();
      } catch {
        // already closed
      }
      finish();
    };
    const unbindSignals = () => {
      for (const sig of signals) process.removeListener(sig, onSignal);
    };
    const finish = () => {
      if (done) return;
      done = true;
      unbindSignals();
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.resolve({ error: { code: -32000, message: "the ChatGPT extension disconnected" } });
      }
      pending.clear();
      server.close();
      removeHostRecord(recordFile, token);
      resolve(0);
    };
    process.stdin.on("end", finish);
    process.stdin.on("close", finish);
    process.stdin.on("error", finish);
    process.stdin.resume();
    for (const sig of signals) process.on(sig, onSignal);

    const reply = (res: ServerResponse, status: number, body: unknown) => {
      if (res.writableEnded) return;
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    const server = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/rpc") {
        reply(res, 404, { error: { code: -32601, message: "not found" } });
        return;
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        reply(res, 401, { error: { code: -32001, message: "unauthorized" } });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 4 * 1024 * 1024) {
          reply(res, 413, { error: { code: -32002, message: "request too large" } });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        let body: { method?: unknown; params?: unknown; timeoutMs?: unknown };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          reply(res, 400, { error: { code: -32700, message: "invalid JSON" } });
          return;
        }
        if (typeof body.method !== "string" || !body.method) {
          reply(res, 400, { error: { code: -32600, message: "missing method" } });
          return;
        }
        if (body.method === "bridge.drainEvents") {
          const p = body.params as { tabId?: unknown } | undefined;
          const key = p?.tabId === undefined ? "" : String(p.tabId);
          const list = events.get(key) ?? [];
          events.delete(key);
          reply(res, 200, { jsonrpc: "2.0", id: "local", result: { events: list } });
          return;
        }
        const timeoutMs = Math.min(
          120_000,
          Math.max(1, typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? body.timeoutMs : 30_000),
        );
        const id = `host-${nextId++}`;
        const timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reply(res, 504, {
            jsonrpc: "2.0",
            id: "local",
            error: {
              code: -32000,
              message: `ChatGPT extension did not answer "${body.method}" within ${timeoutMs} ms`,
            },
          });
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, {
          timer,
          resolve: (msg) => {
            reply(res, 200, { jsonrpc: "2.0", id: "local", ...msg });
          },
        });
        try {
          sendFrame({ jsonrpc: "2.0", id, method: body.method, params: body.params ?? {} });
        } catch (e) {
          const p = pending.get(id);
          if (p) {
            pending.delete(id);
            clearTimeout(p.timer);
          }
          reply(res, 500, { error: { code: -32003, message: firstLine(e) } });
        }
      });
    });

    server.on("error", (e) => {
      if (done) return;
      done = true;
      unbindSignals();
      reject(e);
    });

    server.listen(0, "127.0.0.1", () => {
      if (done) return;
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("the codex host has no loopback port");
        writeHostRecord(recordFile, { pid: process.pid, port: address.port, token });
      } catch (e) {
        server.close();
        done = true;
        unbindSignals();
        reject(e);
      }
    });
  });
}

/**
 * Call the running ChatGPT extension host over its loopback RPC endpoint. Throws `AttachError`
 * (with the install/keep-Chrome-open `next`) when the host is not running or cannot be reached.
 */
async function codexRpcRaw(
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<unknown> {
  const file = codexHostFile(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new AttachError(
      `the ChatGPT extension bridge host is not running (${file}: ${firstLine(e)})`,
      CODEX_SETUP_NEXT,
    );
  }
  let record: Partial<CodexHostRecord>;
  try {
    record = JSON.parse(text) as Partial<CodexHostRecord>;
  } catch {
    throw new AttachError(`the ChatGPT extension bridge host record ${file} is not valid JSON`, CODEX_SETUP_NEXT);
  }
  if (
    !Number.isInteger(record.port) ||
    record.port! < 1 ||
    record.port! > 65535 ||
    typeof record.token !== "string" ||
    !record.token
  )
    throw new AttachError(`the ChatGPT extension bridge host record ${file} is incomplete`, CODEX_SETUP_NEXT);
  const port = record.port!;
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${record.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ method, params, timeoutMs: Math.max(1, timeoutMs) }),
      signal: AbortSignal.timeout(Math.max(1000, timeoutMs + 500)),
    });
  } catch (e) {
    const detail = firstLine(e);
    const timedOut = (e as Error)?.name === "TimeoutError" || /aborted due to timeout/i.test(detail);
    throw new AttachError(
      timedOut
        ? `the ChatGPT extension bridge host at 127.0.0.1:${port} did not answer within ${timeoutMs} ms`
        : `the ChatGPT extension bridge host at 127.0.0.1:${port} did not answer: ${detail}`,
      CODEX_SETUP_NEXT,
    );
  }
  let body: { result?: unknown; error?: { message?: string } };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new Error(`the ChatGPT extension bridge host answered ${res.status} with invalid JSON`);
  }
  if (!res.ok)
    throw new Error(
      `the ChatGPT extension bridge host answered ${res.status}: ${body?.error?.message ?? "no error message"}`,
    );
  if (body?.error) throw new Error(`ChatGPT extension error: ${body.error.message ?? JSON.stringify(body.error)}`);
  return body?.result;
}

const AUTO_CONNECT_RETRY_MS = 10_000;
let autoConnectPromise: Promise<ExtensionConnectResult> | undefined;
let autoConnectFailedAt = 0;

async function autoConnectCodex(env: NodeJS.ProcessEnv): Promise<ExtensionConnectResult> {
  if (autoConnectPromise) return autoConnectPromise;
  if (Date.now() - autoConnectFailedAt < AUTO_CONNECT_RETRY_MS)
    return {
      kind: "codex",
      connected: false,
      profiles: [],
      browsers: [],
      message: "the ChatGPT extension bridge is still unavailable after a recent reconnect attempt",
    };
  autoConnectPromise = connectCodexExtension({ env })
    .catch(
      (e): ExtensionConnectResult => ({
        kind: "codex",
        connected: false,
        profiles: [],
        browsers: [],
        message: `the ChatGPT extension bridge could not be connected: ${firstLine(e)}`,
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

/** Auto-connecting loopback RPC: with no explicit `env`, a missing host triggers one discovery/connect attempt. */
export async function codexRpc(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000,
  env?: NodeJS.ProcessEnv,
): Promise<unknown> {
  if (env) return codexRpcRaw(method, params, timeoutMs, env);
  const active = process.env;
  try {
    return await codexRpcRaw(method, params, timeoutMs, active);
  } catch (e) {
    if (!(e instanceof AttachError) || /did not answer within/.test(e.message)) throw e;
    const res = await autoConnectCodex(active);
    if (!res.connected) throw e;
    return codexRpcRaw(method, params, timeoutMs, active);
  }
}

export interface CodexHostPaths {
  stateDir: string;
  launcherPath: string;
  manifestPath: string;
}

export interface CodexHostOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  execPath?: string;
  entry?: string;
  /** Override the `--import` loader used when the entry is a TypeScript source file (dev runs). */
  loader?: string;
  /** Browsers whose native-messaging registration gets the host (default: Google Chrome). */
  browsers?: string[];
  /** Test seam for the Windows `reg add`/`reg delete` calls. */
  registerRegistry?: (key: string, manifestPath: string) => void;
  unregisterRegistry?: (key: string) => void;
}

function chromeNativeHostsDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "darwin") {
    const home = env.HOME?.trim() || homedir();
    return join(home, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts");
  }
  const home = env.HOME?.trim() || homedir();
  const config = env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  return join(config, "google-chrome", "NativeMessagingHosts");
}

export function codexHostPaths(opts: CodexHostOptions = {}): CodexHostPaths {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const stateDir = join(codexHome(env), "codex");
  const launcherPath = join(stateDir, platform === "win32" ? "codex-host.cmd" : "codex-host.sh");
  const manifestDir =
    env.API_ANYTHING_CODEX_MANIFEST_DIR?.trim() ||
    (platform === "win32" ? stateDir : chromeNativeHostsDir(platform, env));
  const manifestPath = join(manifestDir, `${CODEX_HOST_NAME}.json`);
  return { stateDir, launcherPath, manifestPath };
}

interface CodexManifestTarget {
  browser: string;
  manifestPath: string;
  registryKey?: string;
}

function codexManifestTargets(opts: CodexHostOptions, paths: CodexHostPaths): CodexManifestTarget[] {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const browsers = [...new Set(opts.browsers?.length ? opts.browsers : ["Google Chrome"])];
  const override = env.API_ANYTHING_CODEX_MANIFEST_DIR?.trim();
  const targets: CodexManifestTarget[] = [];
  for (const browser of browsers) {
    if (platform === "win32") {
      const registryKey =
        browser === "Google Chrome" ? CODEX_REGISTRY_KEY : nativeMessagingRegistryKey(browser, CODEX_HOST_NAME);
      if (!registryKey) continue;
      targets.push({ browser, manifestPath: paths.manifestPath, registryKey });
      continue;
    }
    const dir = override ? undefined : nativeMessagingHostsDir(browser, platform, env);
    const manifestPath = override ? paths.manifestPath : dir ? join(dir, `${CODEX_HOST_NAME}.json`) : undefined;
    if (manifestPath) targets.push({ browser, manifestPath });
  }
  if (!targets.length)
    throw new Error(
      `cannot install the ChatGPT extension host for ${browsers.join(", ")}: no native-messaging host location is known`,
    );
  return targets;
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const cmdEscape = (s: string) => s.replace(/%/g, "%%").replace(/"/g, '""');

/** The launcher Chrome runs for the native-messaging host: Node + this CLI, paths resolved here. */
export function codexLauncherScript(
  platform: NodeJS.Platform,
  execPath: string,
  entry: string,
  home: string,
  loader?: string,
): string {
  if (platform === "win32") {
    const args = [
      `"${cmdEscape(execPath)}"`,
      ...(loader ? ['"--import"', `"${cmdEscape(loader)}"`] : []),
      `"${cmdEscape(entry)}"`,
      "codex-host",
    ].join(" ");
    return `@echo off\r\nset "API_ANYTHING_HOME=${cmdEscape(home)}"\r\n${args}\r\n`;
  }
  const args = [shQuote(execPath), ...(loader ? ["--import", shQuote(loader)] : []), shQuote(entry), "codex-host"].join(
    " ",
  );
  return `#!/bin/sh\nAPI_ANYTHING_HOME=${shQuote(home)}\nexport API_ANYTHING_HOME\nexec ${args}\n`;
}

function runRegAdd(env: NodeJS.ProcessEnv, key: string, manifestPath: string): void {
  const root = env.SystemRoot || env.WINDIR;
  const reg = root ? join(root, "System32", "reg.exe") : "reg.exe";
  const r = spawnSync(reg, ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0)
    throw new Error(
      `could not register ${CODEX_HOST_NAME} under ${key}: ${firstLine(r.stderr || r.stdout || r.error || `exit ${r.status}`)}`,
    );
}

function runRegDelete(env: NodeJS.ProcessEnv, key: string): void {
  const root = env.SystemRoot || env.WINDIR;
  const reg = root ? join(root, "System32", "reg.exe") : "reg.exe";
  spawnSync(reg, ["delete", key, "/f"], { encoding: "utf8", windowsHide: true });
}

/**
 * Install the ChatGPT extension's native-messaging host for Chrome (or the browsers named in
 * `browsers`): a generated launcher (dynamic Node/package/home paths), the host manifest(s), and on
 * Windows the HKCU registry value(s) pointing at the manifest. Existing hosts of the same name are
 * replaced; run `remove` to undo it.
 */
export function installCodexHost(opts: CodexHostOptions = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const execPath = opts.execPath ?? process.execPath;
  const entry = opts.entry ?? process.argv[1];
  if (!entry) throw new Error("cannot install the codex host: the api-anything CLI entry point is unknown");
  const loader = opts.loader ?? (/\.[cm]?ts$/i.test(entry) ? import.meta.resolve("tsx") : undefined);
  const paths = codexHostPaths({ ...opts, env, platform });
  const targets = codexManifestTargets({ ...opts, env, platform }, paths);
  const home = codexHome(env);
  mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  const launcher = codexLauncherScript(platform, execPath, entry, home, loader);
  writeFileSync(paths.launcherPath, launcher, { mode: 0o755 });
  if (platform !== "win32") chmodSync(paths.launcherPath, 0o755);
  const manifest = {
    name: CODEX_HOST_NAME,
    description: "api-anything bridge for the ChatGPT Chrome extension",
    path: paths.launcherPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${CODEX_EXTENSION_ID}/`],
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestPaths = [...new Set(targets.map((t) => t.manifestPath))];
  for (const manifestPath of manifestPaths) {
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, manifestText);
  }
  if (platform === "win32") {
    for (const target of targets) {
      if (!target.registryKey) continue;
      if (opts.registerRegistry) opts.registerRegistry(target.registryKey, target.manifestPath);
      else runRegAdd(env, target.registryKey, target.manifestPath);
    }
  }
  return {
    ok: true as const,
    host: CODEX_HOST_NAME,
    extensionId: CODEX_EXTENSION_ID,
    manifestPath: targets[0]!.manifestPath,
    manifestPaths,
    browsers: [...new Set(targets.map((t) => t.browser))],
    launcherPath: paths.launcherPath,
    next: "keep Chrome open with the ChatGPT extension enabled, then set API_ANYTHING_CODEX=1; the extension reconnects on its own",
  };
}

/** Remove the launcher, manifest(s), discovery record and (on Windows) registry value(s). */
export function removeCodexHost(opts: CodexHostOptions = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const paths = codexHostPaths({ ...opts, env, platform });
  let targets: CodexManifestTarget[];
  try {
    targets = codexManifestTargets({ ...opts, env, platform }, paths);
  } catch {
    targets = [{ browser: "Google Chrome", manifestPath: paths.manifestPath, registryKey: CODEX_REGISTRY_KEY }];
  }
  if (platform === "win32") {
    for (const target of targets) {
      if (!target.registryKey) continue;
      if (opts.unregisterRegistry) opts.unregisterRegistry(target.registryKey);
      else runRegDelete(env, target.registryKey);
    }
  }
  rmSync(paths.launcherPath, { force: true });
  const manifestPaths = [...new Set(targets.map((t) => t.manifestPath))];
  for (const manifestPath of manifestPaths) rmSync(manifestPath, { force: true });
  rmSync(paths.stateDir, { recursive: true, force: true });
  rmSync(codexHostFile(env), { force: true });
  return {
    ok: true as const,
    host: CODEX_HOST_NAME,
    removed: manifestPaths.every((p) => !existsSync(p)),
    manifestPath: targets[0]!.manifestPath,
    manifestPaths,
    launcherPath: paths.launcherPath,
  };
}

export interface ConnectCodexOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Explicit profiles (tests/status); omitted means discover every Chromium browser/profile. */
  profiles?: ExtensionProfile[];
  /** Override host installation (tests); default installs for every browser with the extension. */
  installHost?: (browsers: string[], opts: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform }) => unknown;
  /** Override how a profile URL is opened (tests). */
  spawn?: SpawnDetached;
  open?: (profile: ExtensionProfile, url: string) => unknown;
  /** Override the extension RPC probe (tests). */
  rpc?: (method: string, params: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
  /** Safety cap for the auto-connect wait. Default 15 s. */
  timeoutMs?: number;
  /** Poll spacing while waiting; checks always run immediately first. Default 100 ms. */
  pollMs?: number;
}

/**
 * Ensure the ChatGPT extension bridge is connected. If its native host is already answering,
 * returns at once. Otherwise discovers every Chromium browser/profile that has the extension,
 * installs the host manifest/registry entries for those browsers, opens the extension page in
 * those profiles to wake the extension, and waits (state-based, immediate first check) for the
 * loopback RPC host to answer. Throws no error for an absent extension; returns the outcome.
 */
export async function connectCodexExtension(opts: ConnectCodexOptions = {}): Promise<ExtensionConnectResult> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const pollMs = opts.pollMs ?? 100;
  const started = Date.now();
  const allProfiles = opts.profiles ?? discoverExtensionProfiles({ env, platform });
  const profiles = profilesWithExtension(allProfiles, "codex");
  const browsers = [...new Set(profiles.map((p) => p.browser))];
  const rpc =
    opts.rpc ?? ((method: string, params: Record<string, unknown>, ms: number) => codexRpc(method, params, ms, env));
  const probeMs = Math.max(100, Math.min(1000, timeoutMs));
  const probe = async () => {
    await rpc("getInfo", {}, probeMs);
  };
  let lastError: unknown;
  try {
    await probe();
    return {
      kind: "codex",
      connected: true,
      profiles,
      browsers,
      message: `ChatGPT extension bridge connected${profiles.length ? ` (${profiles.map((p) => `${p.browser} / ${p.profile}`).join(", ")})` : ""}`,
    };
  } catch (e) {
    lastError = e;
  }
  if (!profiles.length)
    return {
      kind: "codex",
      connected: false,
      profiles: [],
      browsers: [],
      message: "no Chromium browser profile has the ChatGPT extension installed",
      next: "install the ChatGPT extension in Chrome, Edge, Brave, Chromium, Vivaldi or Arc, keep that browser open, then retry",
    };
  try {
    if (opts.installHost) await opts.installHost(browsers, { env, platform });
    else installCodexHost({ env, platform, browsers });
  } catch (e) {
    return {
      kind: "codex",
      connected: false,
      profiles,
      browsers,
      message: `could not install the ChatGPT extension bridge host: ${firstLine(e)}`,
      next: "run api-anything codex install, then retry",
    };
  }
  const open =
    opts.open ??
    ((profile: ExtensionProfile, url: string) => openProfileUrl(profile, url, { env, platform, spawn: opts.spawn }));
  for (const profile of profiles) {
    try {
      await open(profile, codexWakeUrl());
    } catch (e) {
      lastError = e;
    }
  }
  const remaining = Math.max(0, timeoutMs - (Date.now() - started));
  const ok = await waitFor(
    async () => {
      try {
        await probe();
        return true;
      } catch (e) {
        lastError = e;
        return false;
      }
    },
    remaining,
    pollMs,
  );
  if (ok)
    return {
      kind: "codex",
      connected: true,
      profiles,
      browsers,
      message: `ChatGPT extension bridge connected (${profiles.map((p) => `${p.browser} / ${p.profile}`).join(", ")})`,
    };
  const detail = lastError ? firstLine(lastError) : "";
  return {
    kind: "codex",
    connected: false,
    profiles,
    browsers,
    message: `the ChatGPT extension bridge did not connect within ${timeoutMs} ms${detail ? ` (${detail})` : ""}`,
    next: "keep the browser open with the ChatGPT extension enabled and retry; run api-anything codex install if the native host is missing",
  };
}

/** A fresh id prefix for one bridge session, kept here so both sides agree on the shape. */
export const codexSessionId = () => `aa-${randomUUID()}`;
