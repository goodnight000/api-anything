/**
 * Native-messaging host for the Claude in Chrome extension (`fcoeoabgfenejglbffodgkkbkcdhcgfn`), and
 * the setup/removal of its host manifest. Chrome launches `api-anything claude-host` through a
 * generated launcher; that process bridges stdio frames from the extension to a loopback HTTP
 * endpoint whose ephemeral port and one-run token live in `~/.api-anything/claude-host.json`.
 *
 * Every path is resolved at runtime from the OS, the current install and the environment
 * (`API_ANYTHING_HOME`, `API_ANYTHING_CLAUDE_MANIFEST_DIR`); no machine-specific path is stored in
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
  CLAUDE_EXTENSION_ID,
  CLAUDE_RECONNECT_URL,
  claudeReconnectUrl,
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

export { CLAUDE_EXTENSION_ID, CLAUDE_RECONNECT_URL };
export const CLAUDE_HOST_NAME = "com.anthropic.claude_code_browser_extension";
export const CLAUDE_SETUP_NEXT =
  "run api-anything claude install once, keep Chrome open with Claude in Chrome enabled, open https://clau.de/chrome/reconnect, and retry";
/** Where Chrome registers the native-messaging host on Windows. */
export const CLAUDE_REGISTRY_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${CLAUDE_HOST_NAME}`;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

const firstLine = (e: unknown) =>
  String((e as Error)?.message ?? e)
    .split("\n")[0]!
    .trim();

/** The api-anything home this process uses (`API_ANYTHING_HOME` overrides `~/.api-anything`). */
export const claudeHome = (env: NodeJS.ProcessEnv = process.env): string =>
  env.API_ANYTHING_HOME || join(homedir(), ".api-anything");

/** The loopback RPC record written by the running native-messaging host. */
export const claudeHostFile = (env: NodeJS.ProcessEnv = process.env): string =>
  join(claudeHome(env), "claude-host.json");

export interface ClaudeHostRecord {
  pid: number;
  port: number;
  token: string;
}

type ExtensionResponse = { result?: unknown; error?: unknown };

interface Pending {
  resolve: (msg: ExtensionResponse) => void;
  timer: NodeJS.Timeout;
}

function writeHostRecord(file: string, record: ClaudeHostRecord): void {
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
    const current = JSON.parse(readFileSync(file, "utf8")) as Partial<ClaudeHostRecord>;
    if (current.token === token) rmSync(file, { force: true });
  } catch {
    // already gone or replaced by a newer host
  }
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (!error || typeof error !== "object") return JSON.stringify(error);
  const e = error as { message?: unknown; content?: unknown };
  if (typeof e.message === "string" && e.message) return e.message;
  if (typeof e.content === "string" && e.content) return e.content;
  if (Array.isArray(e.content)) {
    const text = e.content
      .map((item) =>
        item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string"
          ? (item as { text: string }).text
          : "",
      )
      .filter(Boolean)
      .join("\n");
    if (text) return text;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Run as Chrome's native-messaging host until stdin closes. Frames on stdin/stdout are 4-byte
 * little-endian length-prefixed JSON. The extension's `ping` is answered with the handshake it
 * expects; `tool_response` frames resolve pending loopback `/rpc` calls.
 */
export function runClaudeHost(): Promise<number> {
  return new Promise((resolve, reject) => {
    const recordFile = claudeHostFile();
    const token = randomBytes(32).toString("hex");
    const pending = new Map<string, Pending>();
    const clientId = 1;
    let connected = false;
    let done = false;

    const failPending = (message: string) => {
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.resolve({ error: { message } });
      }
      pending.clear();
    };

    const sendFrame = (obj: unknown) => {
      const json = Buffer.from(JSON.stringify(obj), "utf8");
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32LE(json.length, 0);
      process.stdout.write(Buffer.concat([hdr, json]));
    };

    const handleMessage = (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const m = msg as { type?: unknown; tool_use_id?: unknown; result?: unknown; error?: unknown };
      if (m.type === "ping") {
        connected = true;
        sendFrame({ type: "pong" });
        sendFrame({ type: "status_response", computer_name: "api-anything" });
        sendFrame({ type: "mcp_connected", client_id: clientId });
        return;
      }
      if (m.type === "mcp_disconnected") {
        connected = false;
        failPending("the Claude extension disconnected");
        return;
      }
      if (m.type === "tool_response" && typeof m.tool_use_id === "string") {
        const p = pending.get(m.tool_use_id);
        if (p) {
          pending.delete(m.tool_use_id);
          clearTimeout(p.timer);
          p.resolve(m.error !== undefined ? { error: m.error } : { result: m.result });
        }
      }
    };

    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    process.stdin.on("data", (chunk: Buffer) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
      while (buffer.length >= 4) {
        const len = buffer.readUInt32LE(0);
        if (len > MAX_FRAME_BYTES) {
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
      failPending("the Claude extension disconnected");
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
        if (size > MAX_REQUEST_BYTES) {
          reply(res, 413, { error: { code: -32002, message: "request too large" } });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (res.writableEnded) return;
        let body: {
          method?: unknown;
          params?: unknown;
          tool?: unknown;
          args?: unknown;
          timeoutMs?: unknown;
        };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          reply(res, 400, { error: { code: -32700, message: "invalid JSON" } });
          return;
        }
        if (!connected) {
          reply(res, 503, {
            error: {
              code: -32004,
              message:
                "the Claude extension is not connected to the api-anything host yet; open https://clau.de/chrome/reconnect in Chrome and retry",
            },
          });
          return;
        }
        const method = typeof body.method === "string" && body.method ? body.method : body.tool ? "execute_tool" : "";
        if (!method) {
          reply(res, 400, { error: { code: -32600, message: "missing tool or method" } });
          return;
        }
        const params =
          body.params && typeof body.params === "object" && !Array.isArray(body.params)
            ? { ...(body.params as Record<string, unknown>) }
            : {};
        if (typeof body.tool === "string" && body.tool) {
          params.tool = body.tool;
          params.args =
            body.args && typeof body.args === "object" && !Array.isArray(body.args)
              ? (body.args as Record<string, unknown>)
              : {};
          params.supports_tool_result_error_code = true;
        }
        const timeoutMs = Math.min(
          MAX_TIMEOUT_MS,
          Math.max(
            1,
            typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? body.timeoutMs : DEFAULT_TIMEOUT_MS,
          ),
        );
        const id = `call-${randomUUID()}`;
        params.tool_use_id = id;
        const timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reply(res, 504, {
            error: {
              code: -32000,
              message: `Claude extension did not answer "${typeof body.tool === "string" ? body.tool : method}" within ${timeoutMs} ms`,
            },
          });
        }, timeoutMs);
        timer.unref?.();
        pending.set(id, {
          timer,
          resolve: (msg) => {
            if (msg.error !== undefined) {
              reply(res, 200, { error: { code: -32000, message: errorMessage(msg.error) } });
            } else {
              reply(res, 200, { result: msg.result });
            }
          },
        });
        try {
          sendFrame({ type: "tool_request", method, params, client_id: clientId });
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
        if (!address || typeof address === "string") throw new Error("the Claude host has no loopback port");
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
 * Call the running Claude extension host over its loopback RPC endpoint. `tool` is an extension
 * tool name (`navigate`, `computer`, `read_page`, `javascript_tool`, `form_input`, ...).
 * Throws `AttachError` (with the install/keep-Chrome-open `next`) when the host is not running.
 */
async function claudeRpcRaw(
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<unknown> {
  const file = claudeHostFile(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new AttachError(
      `the Claude extension bridge host is not running (${file}: ${firstLine(e)})`,
      CLAUDE_SETUP_NEXT,
    );
  }
  let record: Partial<ClaudeHostRecord>;
  try {
    record = JSON.parse(text) as Partial<ClaudeHostRecord>;
  } catch {
    throw new AttachError(`the Claude extension bridge host record ${file} is not valid JSON`, CLAUDE_SETUP_NEXT);
  }
  if (
    !Number.isInteger(record.port) ||
    record.port! < 1 ||
    record.port! > 65535 ||
    typeof record.token !== "string" ||
    !record.token
  )
    throw new AttachError(`the Claude extension bridge host record ${file} is incomplete`, CLAUDE_SETUP_NEXT);
  const port = record.port!;
  const wait = Math.min(MAX_TIMEOUT_MS, Math.max(1, timeoutMs));
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${record.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ tool, args, timeoutMs: wait }),
      signal: AbortSignal.timeout(Math.max(1000, wait + 2000)),
    });
  } catch (e) {
    const detail = firstLine(e);
    const cause = (e as { cause?: unknown })?.cause;
    const causeDetail = cause ? firstLine(cause) : "";
    const reason = causeDetail && causeDetail !== detail ? `${detail} (${causeDetail})` : detail;
    const timedOut = (e as Error)?.name === "TimeoutError" || /aborted due to timeout/i.test(detail);
    throw new AttachError(
      timedOut
        ? `the Claude extension bridge host at 127.0.0.1:${port} did not answer within ${wait} ms`
        : `the Claude extension bridge host at 127.0.0.1:${port} did not answer: ${reason}`,
      CLAUDE_SETUP_NEXT,
    );
  }
  let body: { result?: unknown; error?: { message?: string } };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new Error(`the Claude extension bridge host answered ${res.status} with invalid JSON`);
  }
  if (!res.ok)
    throw new Error(
      `the Claude extension bridge host answered ${res.status}: ${body?.error?.message ?? "no error message"}`,
    );
  if (body?.error) throw new Error(`Claude extension error: ${body.error.message ?? JSON.stringify(body.error)}`);
  return body?.result;
}

const AUTO_CONNECT_RETRY_MS = 10_000;
let autoConnectPromise: Promise<ExtensionConnectResult> | undefined;
let autoConnectFailedAt = 0;

async function autoConnectClaude(env: NodeJS.ProcessEnv): Promise<ExtensionConnectResult> {
  if (autoConnectPromise) return autoConnectPromise;
  if (Date.now() - autoConnectFailedAt < AUTO_CONNECT_RETRY_MS)
    return {
      kind: "claude",
      connected: false,
      profiles: [],
      browsers: [],
      message: "the Claude extension bridge is still unavailable after a recent reconnect attempt",
    };
  autoConnectPromise = connectClaudeExtension({ env })
    .catch(
      (e): ExtensionConnectResult => ({
        kind: "claude",
        connected: false,
        profiles: [],
        browsers: [],
        message: `the Claude extension bridge could not be connected: ${firstLine(e)}`,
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
 * Call the running Claude extension host over its loopback RPC endpoint. `tool` is an extension
 * tool name (`navigate`, `computer`, `read_page`, `javascript_tool`, `form_input`, ...).
 * Throws `AttachError` (with the install/keep-Chrome-open `next`) when the host is not running.
 * With no explicit `env`, a missing host triggers one discovery/connect attempt first.
 */
export async function claudeRpc(
  tool: string,
  args: Record<string, unknown> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env?: NodeJS.ProcessEnv,
): Promise<unknown> {
  if (env) return claudeRpcRaw(tool, args, timeoutMs, env);
  const active = process.env;
  try {
    return await claudeRpcRaw(tool, args, timeoutMs, active);
  } catch (e) {
    if (!(e instanceof AttachError) || /did not answer within/.test(e.message)) throw e;
    const res = await autoConnectClaude(active);
    if (!res.connected) throw e;
    return claudeRpcRaw(tool, args, timeoutMs, active);
  }
}

export interface ClaudeHostPaths {
  stateDir: string;
  launcherPath: string;
  manifestPath: string;
}

export interface ClaudeHostOptions {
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

export function claudeHostPaths(opts: ClaudeHostOptions = {}): ClaudeHostPaths {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const stateDir = join(claudeHome(env), "claude");
  const launcherPath = join(stateDir, platform === "win32" ? "claude-host.cmd" : "claude-host.sh");
  const manifestDir =
    env.API_ANYTHING_CLAUDE_MANIFEST_DIR?.trim() ||
    (platform === "win32" ? stateDir : chromeNativeHostsDir(platform, env));
  const manifestPath = join(manifestDir, `${CLAUDE_HOST_NAME}.json`);
  return { stateDir, launcherPath, manifestPath };
}

interface ClaudeManifestTarget {
  browser: string;
  manifestPath: string;
  registryKey?: string;
}

function claudeManifestTargets(opts: ClaudeHostOptions, paths: ClaudeHostPaths): ClaudeManifestTarget[] {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const browsers = [...new Set(opts.browsers?.length ? opts.browsers : ["Google Chrome"])];
  const override = env.API_ANYTHING_CLAUDE_MANIFEST_DIR?.trim();
  const targets: ClaudeManifestTarget[] = [];
  for (const browser of browsers) {
    if (platform === "win32") {
      const registryKey =
        browser === "Google Chrome" ? CLAUDE_REGISTRY_KEY : nativeMessagingRegistryKey(browser, CLAUDE_HOST_NAME);
      if (!registryKey) continue;
      targets.push({ browser, manifestPath: paths.manifestPath, registryKey });
      continue;
    }
    const dir = override ? undefined : nativeMessagingHostsDir(browser, platform, env);
    const manifestPath = override ? paths.manifestPath : dir ? join(dir, `${CLAUDE_HOST_NAME}.json`) : undefined;
    if (manifestPath) targets.push({ browser, manifestPath });
  }
  if (!targets.length)
    throw new Error(
      `cannot install the Claude extension host for ${browsers.join(", ")}: no native-messaging host location is known`,
    );
  return targets;
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const cmdEscape = (s: string) => s.replace(/%/g, "%%").replace(/"/g, '""');

/** The launcher Chrome runs for the native-messaging host: Node + this CLI, paths resolved here. */
export function claudeLauncherScript(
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
      "claude-host",
    ].join(" ");
    return `@echo off\r\nset "API_ANYTHING_HOME=${cmdEscape(home)}"\r\n${args}\r\n`;
  }
  const args = [
    shQuote(execPath),
    ...(loader ? ["--import", shQuote(loader)] : []),
    shQuote(entry),
    "claude-host",
  ].join(" ");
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
      `could not register ${CLAUDE_HOST_NAME} under ${key}: ${firstLine(r.stderr || r.stdout || r.error || `exit ${r.status}`)}`,
    );
}

function runRegDelete(env: NodeJS.ProcessEnv, key: string): void {
  const root = env.SystemRoot || env.WINDIR;
  const reg = root ? join(root, "System32", "reg.exe") : "reg.exe";
  spawnSync(reg, ["delete", key, "/f"], { encoding: "utf8", windowsHide: true });
}

/**
 * Install the Claude in Chrome extension's native-messaging host for Chrome (or the browsers named
 * in `browsers`): a generated launcher (dynamic Node/package/home paths), the host manifest(s), and
 * on Windows the HKCU registry value(s) pointing at the manifest. Existing hosts of the same name
 * are replaced; run `remove` to undo it.
 */
export function installClaudeHost(opts: ClaudeHostOptions = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const execPath = opts.execPath ?? process.execPath;
  const entry = opts.entry ?? process.argv[1];
  if (!entry) throw new Error("cannot install the Claude host: the api-anything CLI entry point is unknown");
  const loader = opts.loader ?? (/\.[cm]?ts$/i.test(entry) ? import.meta.resolve("tsx") : undefined);
  const paths = claudeHostPaths({ ...opts, env, platform });
  const targets = claudeManifestTargets({ ...opts, env, platform }, paths);
  const home = claudeHome(env);
  mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  const launcher = claudeLauncherScript(platform, execPath, entry, home, loader);
  writeFileSync(paths.launcherPath, launcher, { mode: 0o755 });
  if (platform !== "win32") chmodSync(paths.launcherPath, 0o755);
  const manifest = {
    name: CLAUDE_HOST_NAME,
    description: "api-anything bridge for the Claude in Chrome extension",
    path: paths.launcherPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${CLAUDE_EXTENSION_ID}/`],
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
    host: CLAUDE_HOST_NAME,
    extensionId: CLAUDE_EXTENSION_ID,
    manifestPath: targets[0]!.manifestPath,
    manifestPaths,
    browsers: [...new Set(targets.map((t) => t.browser))],
    launcherPath: paths.launcherPath,
    next: `keep Chrome open with Claude in Chrome enabled, open ${CLAUDE_RECONNECT_URL} in Chrome so the extension reconnects, then use ClaudeDriver or claudeRpc`,
  };
}

/** Remove the launcher, manifest(s), discovery record and (on Windows) registry value(s). */
export function removeClaudeHost(opts: ClaudeHostOptions = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const paths = claudeHostPaths({ ...opts, env, platform });
  let targets: ClaudeManifestTarget[];
  try {
    targets = claudeManifestTargets({ ...opts, env, platform }, paths);
  } catch {
    targets = [{ browser: "Google Chrome", manifestPath: paths.manifestPath, registryKey: CLAUDE_REGISTRY_KEY }];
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
  rmSync(claudeHostFile(env), { force: true });
  return {
    ok: true as const,
    host: CLAUDE_HOST_NAME,
    removed: manifestPaths.every((p) => !existsSync(p)),
    manifestPath: targets[0]!.manifestPath,
    manifestPaths,
    launcherPath: paths.launcherPath,
  };
}

export interface ConnectClaudeOptions {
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
  rpc?: (tool: string, args: Record<string, unknown>, timeoutMs: number) => Promise<unknown>;
  /** Safety cap for the auto-connect wait. Default 15 s. */
  timeoutMs?: number;
  /** Poll spacing while waiting; checks always run immediately first. Default 100 ms. */
  pollMs?: number;
}

/**
 * Ensure the Claude extension bridge is connected. If its native host is already answering,
 * returns at once. Otherwise discovers every Chromium browser/profile that has the extension,
 * installs the host manifest/registry entries for those browsers, opens the reconnect URL in those
 * profiles, and waits (state-based, immediate first check) for the loopback RPC host to answer.
 */
export async function connectClaudeExtension(opts: ConnectClaudeOptions = {}): Promise<ExtensionConnectResult> {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const pollMs = opts.pollMs ?? 100;
  const started = Date.now();
  const allProfiles = opts.profiles ?? discoverExtensionProfiles({ env, platform });
  const profiles = profilesWithExtension(allProfiles, "claude");
  const browsers = [...new Set(profiles.map((p) => p.browser))];
  const rpc =
    opts.rpc ?? ((tool: string, args: Record<string, unknown>, ms: number) => claudeRpcRaw(tool, args, ms, env));
  const probeMs = Math.max(100, Math.min(1000, timeoutMs));
  const probe = async () => {
    await rpc("tabs_context_mcp", {}, probeMs);
  };
  let lastError: unknown;
  try {
    await probe();
    return {
      kind: "claude",
      connected: true,
      profiles,
      browsers,
      message: `Claude extension bridge connected${profiles.length ? ` (${profiles.map((p) => `${p.browser} / ${p.profile}`).join(", ")})` : ""}`,
    };
  } catch (e) {
    lastError = e;
  }
  if (!profiles.length)
    return {
      kind: "claude",
      connected: false,
      profiles: [],
      browsers: [],
      message: "no Chromium browser profile has the Claude in Chrome extension installed",
      next: "install the Claude in Chrome extension in Chrome, Edge, Brave, Chromium, Vivaldi or Arc, keep that browser open, then retry",
    };
  try {
    if (opts.installHost) await opts.installHost(browsers, { env, platform });
    else installClaudeHost({ env, platform, browsers });
  } catch (e) {
    return {
      kind: "claude",
      connected: false,
      profiles,
      browsers,
      message: `could not install the Claude extension bridge host: ${firstLine(e)}`,
      next: "run api-anything claude install, then retry",
    };
  }
  const open =
    opts.open ??
    ((profile: ExtensionProfile, url: string) => openProfileUrl(profile, url, { env, platform, spawn: opts.spawn }));
  for (const profile of profiles) {
    try {
      await open(profile, claudeReconnectUrl());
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
      kind: "claude",
      connected: true,
      profiles,
      browsers,
      message: `Claude extension bridge connected (${profiles.map((p) => `${p.browser} / ${p.profile}`).join(", ")})`,
    };
  const detail = lastError ? firstLine(lastError) : "";
  return {
    kind: "claude",
    connected: false,
    profiles,
    browsers,
    message: `the Claude extension bridge did not connect within ${timeoutMs} ms${detail ? ` (${detail})` : ""}`,
    next: "keep the browser open with Claude in Chrome enabled and retry; run api-anything claude install if the native host is missing",
  };
}
