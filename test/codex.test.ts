/**
 * The ChatGPT extension bridge (API_ANYTHING_CODEX): env/refusal rules, the tier-2 fetch through a
 * stubbed native host RPC, and the native-messaging host's paths, launchers, stdio framing and
 * loopback RPC. No real Chrome or network: only 127.0.0.1 and a child process.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  AttachError,
  bridgeBackend,
  bridgeEnv,
  bridgeName,
  browseMode,
  browseRefusal,
  codexMode,
} from "../src/attach.js";
import { pageFetch } from "../src/browser.js";
import { type CodexRpc, codexHopScript, fetchViaCodex } from "../src/codex.js";
import { CodexDriver } from "../src/codex-driver.js";
import {
  CODEX_EXTENSION_ID,
  CODEX_HOST_NAME,
  CODEX_REGISTRY_KEY,
  codexHostPaths,
  codexLauncherScript,
  codexRpc,
  installCodexHost,
  removeCodexHost,
} from "../src/codex-host.js";
import { call } from "../src/execute.js";
import { ownBrowserLogin, windowLogin } from "../src/login.js";
import { OperationSchema, parseSite } from "../src/spec.js";
import { saveSite } from "../src/store.js";
import { coolStep, wallStep } from "../src/wall.js";
import { startFixture } from "./fixture/server.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");
const HOME = mkdtempSync(join(tmpdir(), "api-anything-codex-home-"));
process.env.API_ANYTHING_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));

const readOp = (base: string, name: string, path: string, extra: Record<string, unknown> = {}) =>
  OperationSchema.parse({
    name,
    readOnly: true,
    minTier: 2,
    trigger: { url: `${base}${path}` },
    match: { method: "GET", path },
    request: { method: "GET", url: `${base}${path}`, headers: {} },
    slots: [],
    volatile: [],
    params: [],
    response: { format: "json" },
    ...extra,
  });

async function withCodexEnv(fn: () => Promise<void>): Promise<void> {
  const before = {
    codex: process.env.API_ANYTHING_CODEX,
    browse: process.env.API_ANYTHING_BROWSE,
    cdp: process.env.API_ANYTHING_CDP,
    sessions: process.env.API_ANYTHING_CDP_SESSIONS,
  };
  process.env.API_ANYTHING_CODEX = "1";
  delete process.env.API_ANYTHING_BROWSE;
  delete process.env.API_ANYTHING_CDP;
  delete process.env.API_ANYTHING_CDP_SESSIONS;
  try {
    await fn();
  } finally {
    if (before.codex === undefined) delete process.env.API_ANYTHING_CODEX;
    else process.env.API_ANYTHING_CODEX = before.codex;
    if (before.browse === undefined) delete process.env.API_ANYTHING_BROWSE;
    else process.env.API_ANYTHING_BROWSE = before.browse;
    if (before.cdp === undefined) delete process.env.API_ANYTHING_CDP;
    else process.env.API_ANYTHING_CDP = before.cdp;
    if (before.sessions === undefined) delete process.env.API_ANYTHING_CDP_SESSIONS;
    else process.env.API_ANYTHING_CDP_SESSIONS = before.sessions;
  }
}

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-codex-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("API_ANYTHING_CODEX parsing, bridge selection and coexistence", () => {
  for (const off of [undefined, "", "  ", "0", "false", "off", "no", "NO"]) {
    assert.equal(codexMode({ API_ANYTHING_CODEX: off }), false, String(off));
    assert.equal(browseMode({ API_ANYTHING_CODEX: off }), false, String(off));
  }
  for (const on of ["1", "yes", "true", "on", "anything"]) {
    assert.equal(codexMode({ API_ANYTHING_CODEX: on }), true, on);
    assert.equal(browseMode({ API_ANYTHING_CODEX: on }), true, on);
    assert.equal(bridgeBackend({ API_ANYTHING_CODEX: on }), "codex", on);
    assert.equal(bridgeEnv({ API_ANYTHING_CODEX: on }), "API_ANYTHING_CODEX", on);
    assert.match(bridgeName({ API_ANYTHING_CODEX: on }), /ChatGPT extension bridge/, on);
  }
  assert.equal(browseMode({}), false);
  assert.equal(bridgeBackend({}), "opencode");
  assert.equal(bridgeEnv({ API_ANYTHING_BROWSE: "1" }), "API_ANYTHING_BROWSE");
  assert.equal(browseRefusal({ API_ANYTHING_CODEX: "1" }), undefined);
  assert.equal(browseRefusal({ API_ANYTHING_BROWSE: "1", API_ANYTHING_CODEX: "off" }), undefined);

  assert.equal(browseRefusal({ API_ANYTHING_BROWSE: "1", API_ANYTHING_CODEX: "1" }), undefined);
  assert.equal(browseRefusal({ API_ANYTHING_CODEX: "1", API_ANYTHING_CDP: "chrome" }), undefined);
  assert.equal(browseRefusal({ API_ANYTHING_CDP: "chrome" }), undefined);
});

test("codex mode refuses non-own page fetches and hints name the setting and ChatGPT bridge", async () => {
  await withCodexEnv(async () => {
    await assert.rejects(
      pageFetch({
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/api",
        method: "GET",
        headers: {},
        profileDir: join(tmpdir(), "api-anything-codex-profile"),
        own: false,
      }),
      (e: unknown) =>
        e instanceof AttachError &&
        /ChatGPT extension bridge \(API_ANYTHING_CODEX\)/.test(e.message) &&
        /runs only the user's own operations/.test(e.message) &&
        /unset API_ANYTHING_CODEX/.test(e.next),
    );
    const op = readOp("https://example.com", "data", "/api/data");
    for (const kind of ["challenge", "consent", "refused"] as const) {
      const own = wallStep("s", op, undefined, { kind })!;
      assert.match(own.next, /in the Chrome they are signed into/, kind);
      assert.match(own.next, /API_ANYTHING_CODEX/, kind);
      assert.doesNotMatch(own.next, /API_ANYTHING_BROWSE/, kind);
    }
    const cool = coolStep("s", op, undefined).next;
    assert.match(cool, /in the Chrome they are signed into/);
    assert.doesNotMatch(cool, /API_ANYTHING_BROWSE/);
    const agents = wallStep("s", { ...op, publicOnly: true as const }, undefined, { kind: "challenge" })!;
    assert.match(agents.next, /ChatGPT extension bridge \(API_ANYTHING_CODEX\)/);
    assert.match(agents.next, /unset API_ANYTHING_CODEX/);
    assert.doesNotMatch(agents.next, /API_ANYTHING_BROWSE/);
    assert.deepEqual(agents.nextCall, { action: "report" });
    const ans = ownBrowserLogin("s");
    assert.equal(ans.opened, false);
    assert.match(ans.reason, /API_ANYTHING_CODEX/);
    assert.match(ans.next, /in the Chrome they are signed into/);
    await assert.rejects(
      windowLogin("s", "https://example.com/login"),
      (e: unknown) =>
        e instanceof AttachError && /API_ANYTHING_CODEX/.test(e.message) && /unset API_ANYTHING_CODEX/.test(e.next),
    );
  });
});

test("codex mode refuses tier-2 runs of shared specs, MCP-learned ops and writes, sending nothing", async () => {
  const fx = await startFixture();
  try {
    await withCodexEnv(async () => {
      const refused = async (siteName: string, opName: string, why: RegExp, next: RegExp, opts = {}) => {
        const sent = fx.calls.length;
        const r = await call(siteName, opName, {}, { minIntervalMs: 0, ...opts });
        assert.deepEqual([r.ok, r.class], [false, "error"], JSON.stringify(r));
        assert.match(r.reason ?? "", why);
        assert.match(r.next ?? "", next);
        assert.doesNotMatch(`${r.reason ?? ""}\n${r.next ?? ""}`, /API_ANYTHING_BROWSE/);
        assert.equal(fx.calls.length, sent, "nothing was sent to the site");
      };
      saveSite(
        parseSite({
          name: "codex-pulled",
          baseUrl: "https://example.com",
          operations: [readOp("https://example.com", "data", "/api/data")],
          shared: { from: "https://registry.example/v1/sites/s", sha256: "0".repeat(64) },
        }),
      );
      await refused(
        "codex-pulled",
        "data",
        /ChatGPT extension bridge \(API_ANYTHING_CODEX\) does not run specs someone else wrote/,
        /unset API_ANYTHING_CODEX/,
      );
      saveSite(
        parseSite({
          name: "codex-agents",
          baseUrl: fx.url,
          operations: [readOp(fx.url, "data", "/api/data", { publicOnly: true })],
        }),
      );
      await refused("codex-agents", "data", /learned by an agent over MCP/, /unset API_ANYTHING_CODEX/);
      saveSite(
        parseSite({
          name: "codex-writes",
          baseUrl: fx.url,
          operations: [readOp(fx.url, "send", "/api/data", { readOnly: false })],
        }),
      );
      await refused("codex-writes", "send", /does not send writes/, /unset API_ANYTHING_CODEX/, { allowWrites: true });
    });
  } finally {
    await fx.close();
  }
});

interface StubCall {
  method: string;
  params: Record<string, unknown>;
  timeoutMs: number;
}

type HopAnswer =
  | { ok: true; opaque: true; url?: string }
  | {
      ok: true;
      opaque: false;
      status: number;
      headers?: Record<string, string>;
      url?: string;
      body?: string;
      cut?: "idle" | "time" | "bytes";
      ms?: number;
    }
  | { ok: false; phase?: string; error?: string };

interface StubOptions {
  origin?: string;
  originHref?: string;
  originReady?: string;
  hops?: HopAnswer[];
  drains?: { events: { method: string; params: Record<string, unknown> }[] }[];
  failOn?: string;
  failMessage?: string;
}

function stubRpc(o: StubOptions = {}) {
  const origin = o.origin ?? "https://example.com";
  const calls: StubCall[] = [];
  const hopScripts: string[] = [];
  let hopIndex = 0;
  let drainIndex = 0;
  let body = "";
  const rpc: CodexRpc = async (method, params, timeoutMs) => {
    calls.push({ method, params, timeoutMs });
    if (o.failOn === method) throw new Error(o.failMessage ?? "rpc failed");
    if (method === "getInfo") return { type: "extension", name: "Chrome" };
    if (method === "createTab") return { id: 42 };
    if (method === "attach") return {};
    if (method === "finalizeTabs" || method === "turnEnded") return {};
    if (method === "bridge.drainEvents") return o.drains?.[drainIndex++] ?? { events: [] };
    if (method === "executeCdp") {
      const cdpMethod = String(params.method);
      const cp = (params.commandParams ?? {}) as Record<string, unknown>;
      if (cdpMethod === "Page.navigate" || cdpMethod === "Network.enable") return {};
      if (cdpMethod === "Runtime.evaluate") {
        const expr = String(cp.expression ?? "");
        if (expr.includes("document.readyState"))
          return {
            result: {
              type: "object",
              value: { href: o.originHref ?? `${origin}/`, ready: o.originReady ?? "complete" },
            },
          };
        if (expr.includes("(async () =>")) {
          hopScripts.push(expr);
          const ans = o.hops?.[hopIndex++] ?? {
            ok: true,
            opaque: false,
            status: 200,
            headers: { "content-type": "text/plain" },
            ms: 7,
          };
          if (ans.ok && !ans.opaque) body = ans.body ?? "";
          return { result: { type: "object", value: ans } };
        }
        if (expr.includes("body.slice(")) {
          const m = /slice\((\d+),\s*(\d+)\)/.exec(expr);
          const start = m ? Number(m[1]) : 0;
          const end = m ? Number(m[2]) : body.length;
          return { result: { type: "string", value: body.slice(start, end) } };
        }
        return { result: { type: "object", value: undefined } };
      }
    }
    throw new Error(`unexpected RPC ${method}`);
  };
  return { rpc, calls, hopScripts };
}

const cdpCalls = (calls: StubCall[], cdpMethod: string) =>
  calls.filter((c) => c.method === "executeCdp" && c.params.method === cdpMethod);

const evalExpr = (c: StubCall) => String((c.params.commandParams as { expression?: unknown }).expression ?? "");

test("fetchViaCodex sets up a fresh tab, fetches in the origin page and cleans up", async () => {
  const s = stubRpc({
    origin: "https://example.com",
    hops: [
      {
        ok: true,
        opaque: false,
        status: 200,
        headers: { "content-type": "text/plain" },
        url: "https://example.com/data",
        body: "hello world",
        ms: 7,
      },
    ],
  });
  const r = await fetchViaCodex(
    {
      origin: "https://example.com",
      url: "https://example.com/data",
      method: "GET",
      headers: { accept: "application/json", ":authority": "example.com" },
      credentials: "include",
    },
    s.rpc,
  );
  assert.equal(r.status, 200);
  assert.equal(r.body, "hello world");
  assert.equal(r.url, "https://example.com/data");
  assert.equal(r.redirected, false);

  const info = s.calls.find((c) => c.method === "getInfo");
  const created = s.calls.find((c) => c.method === "createTab");
  const attaches = s.calls.filter((c) => c.method === "attach");
  assert.ok(info && created && attaches.length >= 1);
  assert.match(String(created.params.session_id), /^aa-/);
  assert.match(String(created.params.turn_id), /^turn-/);
  const attach = attaches[0]!;
  assert.deepEqual(attach.params.networkPolicy, { constraints: [] });
  assert.equal(attach.params.tabId, 42);
  assert.equal(attach.params.session_id, created.params.session_id);
  assert.equal(attach.params.turn_id, created.params.turn_id);

  const nav = cdpCalls(s.calls, "Page.navigate")[0]!;
  assert.equal(nav.params.target && (nav.params.target as { tabId?: unknown }).tabId, 42);
  assert.deepEqual(nav.params.commandParams, { url: "https://example.com" });
  // navigation detaches the debugger, so the next CDP command re-attaches first
  assert.equal(attaches.length, 2);
  const net = cdpCalls(s.calls, "Network.enable")[0]!;
  assert.equal(net.params.target && (net.params.target as { tabId?: unknown }).tabId, 42);

  assert.equal(s.hopScripts.length, 1);
  assert.match(s.hopScripts[0]!, /https:\/\/example\.com\/data/);
  assert.match(s.hopScripts[0]!, /"accept":"application\/json"/);
  assert.doesNotMatch(s.hopScripts[0]!, /:authority/);
  assert.match(s.hopScripts[0]!, /"credentials":"include"/);
  assert.match(s.hopScripts[0]!, /redirect: "manual"/);
  assert.ok(s.calls.some((c) => c.method === "bridge.drainEvents"));
  const fin = s.calls.find((c) => c.method === "finalizeTabs")!;
  assert.deepEqual(fin.params.keep, []);
  const ended = s.calls.find((c) => c.method === "turnEnded")!;
  assert.equal(ended.params.session_id, created.params.session_id);
});

test("fetchViaCodex sends request bodies in base64 chunks under the native-messaging limit", async () => {
  const bodyBase64 = "A".repeat(600_000);
  const s = stubRpc({
    hops: [{ ok: true, opaque: false, status: 201, headers: {}, body: "ok", ms: 1 }],
  });
  const r = await fetchViaCodex(
    {
      origin: "https://example.com",
      url: "https://example.com/upload",
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      bodyBase64,
      timeoutMs: 5000,
    },
    s.rpc,
  );
  assert.equal(r.status, 201);
  assert.equal(r.body, "ok");
  const appends = s.calls
    .filter((c) => c.method === "executeCdp" && c.params.method === "Runtime.evaluate")
    .map(evalExpr)
    .filter((expr) => expr.includes(".b64 +="));
  assert.equal(appends.length, 3);
  assert.ok(
    appends.every((expr) => expr.startsWith("void (window[")),
    "each append discards the growing base64 string instead of sending it back",
  );
  const sizes = appends.map((expr) => {
    const m = /\.b64 \+= ("(?:[^"\\]|\\.)*")\)$/.exec(expr);
    assert.ok(m, expr.slice(0, 80));
    return (JSON.parse(m[1]!) as string).length;
  });
  assert.deepEqual(sizes, [262_144, 262_144, 75_712]);
  assert.equal(
    sizes.reduce((a, b) => a + b, 0),
    bodyBase64.length,
  );
  assert.match(s.hopScripts[0]!, /"method":"POST"/);
  assert.match(s.hopScripts[0]!, /req\.b64/);
});

test("fetchViaCodex reads redirects from extension Network events and follows the caller's policy", async () => {
  const origin = "https://example.com";
  const s = stubRpc({
    origin,
    drains: [
      { events: [] },
      {
        events: [
          {
            method: "Network.requestWillBeSent",
            params: {
              requestId: "r1",
              request: { method: "GET", url: `${origin}/start` },
              redirectResponse: { status: 302, headers: { Location: "/next" }, url: `${origin}/start` },
            },
          },
        ],
      },
      { events: [] },
    ],
    hops: [
      { ok: true, opaque: true, url: `${origin}/start` },
      {
        ok: true,
        opaque: false,
        status: 200,
        headers: { "content-type": "text/html" },
        url: `${origin}/next`,
        body: "landed",
        ms: 3,
      },
    ],
  });
  const redirects: { from: unknown; status: number; location: string; taken: number }[] = [];
  const r = await fetchViaCodex(
    {
      origin,
      url: `${origin}/start`,
      method: "GET",
      headers: {},
      redirect: (from, status, location, taken) => {
        redirects.push({ from, status, location, taken });
        return { ...from, url: new URL(location, from.url).href, method: "GET", body: undefined };
      },
    },
    s.rpc,
  );
  assert.equal(r.status, 200);
  assert.equal(r.body, "landed");
  assert.equal(r.url, `${origin}/next`);
  assert.equal(r.redirected, true);
  assert.equal(redirects.length, 1);
  assert.equal(redirects[0]!.status, 302);
  assert.equal(redirects[0]!.location, "/next");
  assert.equal(redirects[0]!.taken, 0);
  assert.equal(s.hopScripts.length, 2);
  assert.match(s.hopScripts[1]!, /https:\/\/example\.com\/next/);
  assert.equal(Array.isArray(s.calls.find((c) => c.method === "finalizeTabs")?.params.keep), true);
});

test("fetchViaCodex refuses an opaque redirect whose answer was not captured or was redacted", async () => {
  const origin = "https://example.com";
  const missing = stubRpc({
    origin,
    drains: [{ events: [] }, { events: [] }],
    hops: [{ ok: true, opaque: true, url: `${origin}/start` }],
  });
  await assert.rejects(
    fetchViaCodex(
      {
        origin,
        url: `${origin}/start`,
        method: "GET",
        headers: {},
        redirect: (from) => from,
      },
      missing.rpc,
    ),
    /its answer was not seen in the ChatGPT extension's network capture/,
  );
  assert.ok(missing.calls.some((c) => c.method === "finalizeTabs"));

  const redacted = stubRpc({
    origin,
    drains: [
      { events: [] },
      {
        events: [
          {
            method: "Network.requestWillBeSent",
            params: {
              requestId: "r1",
              request: { method: "GET", url: `${origin}/start` },
              redirectResponse: { status: 301, headers: { location: "[redacted]" }, url: `${origin}/start` },
            },
          },
        ],
      },
    ],
    hops: [{ ok: true, opaque: true, url: `${origin}/start` }],
  });
  await assert.rejects(
    fetchViaCodex(
      { origin, url: `${origin}/start`, method: "GET", headers: {}, redirect: (from) => from },
      redacted.rpc,
    ),
    /redacted its Location header/,
  );
});

test("fetchViaCodex cleans up the tab after early failures and maps host timeouts", async () => {
  const failed = stubRpc({ failOn: "attach", failMessage: "debugger unattached" });
  await assert.rejects(
    fetchViaCodex(
      { origin: "https://example.com", url: "https://example.com/", method: "GET", headers: {} },
      failed.rpc,
    ),
    /debugger unattached/,
  );
  const fin = failed.calls.find((c) => c.method === "finalizeTabs");
  assert.ok(fin);
  assert.deepEqual(fin.params.keep, []);
  const ended = failed.calls.find((c) => c.method === "turnEnded");
  assert.ok(ended);
  assert.equal(ended.params.session_id, fin.params.session_id);

  const wrongOrigin = stubRpc({
    origin: "https://example.com",
    originHref: "https://other.example/login",
    originReady: "complete",
  });
  await assert.rejects(
    fetchViaCodex(
      { origin: "https://example.com", url: "https://example.com/", method: "GET", headers: {} },
      wrongOrigin.rpc,
    ),
    /landed on https:\/\/other\.example\/login instead of https:\/\/example\.com/,
  );
  assert.ok(wrongOrigin.calls.some((c) => c.method === "finalizeTabs"));
  assert.ok(wrongOrigin.calls.some((c) => c.method === "turnEnded"));

  const timedOut = stubRpc({
    failOn: "getInfo",
    failMessage:
      'the ChatGPT extension bridge host answered 504: ChatGPT extension did not answer "getInfo" within 5000 ms',
  });
  await assert.rejects(
    fetchViaCodex(
      {
        origin: "https://example.com",
        url: "https://example.com/",
        method: "GET",
        headers: {},
        timeoutMs: 12_345,
      },
      timedOut.rpc,
    ),
    (e: unknown) =>
      e instanceof Error &&
      /no response within 12345 ms/.test(e.message) &&
      /since tier 2 ChatGPT extension fetch started/.test(e.message),
  );

  const failedFetch = stubRpc({
    hops: [{ ok: false, phase: "fetch", error: "TypeError: Failed to fetch" }],
  });
  await assert.rejects(
    fetchViaCodex(
      { origin: "https://example.com", url: "https://example.com/", method: "GET", headers: {} },
      failedFetch.rpc,
    ),
    /the page's fetch failed through the ChatGPT extension: TypeError: Failed to fetch/,
  );
  assert.ok(failedFetch.calls.some((c) => c.method === "finalizeTabs"));
});

test("codex host paths are resolved from the OS and environment overrides", async () => {
  await withTempDir((dir) => {
    const env = { API_ANYTHING_HOME: dir };
    const win = codexHostPaths({ env, platform: "win32" });
    assert.equal(win.stateDir, join(dir, "codex"));
    assert.equal(win.launcherPath, join(dir, "codex", "codex-host.cmd"));
    assert.equal(win.manifestPath, join(dir, "codex", `${CODEX_HOST_NAME}.json`));

    const overridden = codexHostPaths({
      env: { API_ANYTHING_HOME: dir, API_ANYTHING_CODEX_MANIFEST_DIR: join(dir, "manifests") },
      platform: "win32",
    });
    assert.equal(overridden.manifestPath, join(dir, "manifests", `${CODEX_HOST_NAME}.json`));

    const linux = codexHostPaths({
      env: { API_ANYTHING_HOME: dir, HOME: join(dir, "home"), XDG_CONFIG_HOME: join(dir, "config") },
      platform: "linux",
    });
    assert.equal(linux.launcherPath, join(dir, "codex", "codex-host.sh"));
    assert.equal(
      linux.manifestPath,
      join(dir, "config", "google-chrome", "NativeMessagingHosts", `${CODEX_HOST_NAME}.json`),
    );

    const linuxDefault = codexHostPaths({
      env: { API_ANYTHING_HOME: dir, HOME: join(dir, "home") },
      platform: "linux",
    });
    assert.equal(
      linuxDefault.manifestPath,
      join(dir, "home", ".config", "google-chrome", "NativeMessagingHosts", `${CODEX_HOST_NAME}.json`),
    );

    const mac = codexHostPaths({
      env: { API_ANYTHING_HOME: dir, HOME: join(dir, "home") },
      platform: "darwin",
    });
    assert.equal(
      mac.manifestPath,
      join(
        dir,
        "home",
        "Library",
        "Application Support",
        "Google",
        "Chrome",
        "NativeMessagingHosts",
        `${CODEX_HOST_NAME}.json`,
      ),
    );
  });
});

test("generated launchers quote paths, pass the dynamic home and optional loader", () => {
  const win = codexLauncherScript(
    "win32",
    "C:\\Program Files\\nodejs\\node.exe",
    "C:\\Users\\a b\\api-anything\\dist\\cli.js",
    "C:\\Users\\a b\\.api-anything",
  );
  assert.match(win, /^@echo off\r\n/);
  assert.match(win, /set "API_ANYTHING_HOME=C:\\Users\\a b\\.api-anything"/);
  assert.match(win, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\Users\\a b\\api-anything\\dist\\cli\.js" codex-host/);
  assert.doesNotMatch(win, /--import/);

  const devWin = codexLauncherScript(
    "win32",
    "C:\\node.exe",
    "C:\\repo\\src\\cli.ts",
    "C:\\home",
    "file:///C:/repo/node_modules/tsx/dist/loader.mjs",
  );
  assert.match(devWin, /"--import" "file:\/\/\/C:\/repo\/node_modules\/tsx\/dist\/loader\.mjs"/);

  const posix = codexLauncherScript(
    "linux",
    "/usr/bin/node",
    "/home/a b/api-anything/dist/cli.js",
    "/home/a b/.api-anything",
  );
  assert.match(posix, /^#!\/bin\/sh\n/);
  assert.match(posix, /API_ANYTHING_HOME='\/home\/a b\/\.api-anything'/);
  assert.match(posix, /exec '\/usr\/bin\/node' '\/home\/a b\/api-anything\/dist\/cli\.js' codex-host/);
  assert.doesNotMatch(posix, /--import/);

  const quoted = codexLauncherScript(
    "darwin",
    "/usr/bin/node",
    "/Users/o'brien/app/cli.js",
    "/Users/o'brien/.api-anything",
  );
  assert.ok(quoted.includes("'/Users/o'\\''brien/app/cli.js'"));
  assert.match(
    quoted,
    /^#!\/bin\/sh\nAPI_ANYTHING_HOME='\/Users\/o'\\''brien\/\.api-anything'\nexport API_ANYTHING_HOME\nexec /,
  );
});

test("codex install writes the launcher and manifest, registers on Windows, and remove deletes them", async () => {
  await withTempDir(async (dir) => {
    const env = { API_ANYTHING_HOME: dir };
    const paths = codexHostPaths({ env, platform: "win32" });
    const registered: Array<[string, string]> = [];
    const res = installCodexHost({
      env,
      platform: "win32",
      execPath: "C:\\node\\node.exe",
      entry: "C:\\app\\dist\\cli.js",
      registerRegistry: (key, manifestPath) => registered.push([key, manifestPath]),
    });
    assert.equal(res.ok, true);
    assert.equal(res.host, CODEX_HOST_NAME);
    assert.equal(res.extensionId, CODEX_EXTENSION_ID);
    assert.equal(res.manifestPath, paths.manifestPath);
    assert.equal(res.launcherPath, paths.launcherPath);
    assert.match(res.next, /API_ANYTHING_CODEX=1/);

    const manifest = JSON.parse(readFileSync(paths.manifestPath, "utf8")) as {
      name: string;
      description: string;
      path: string;
      type: string;
      allowed_origins: string[];
    };
    assert.equal(manifest.name, CODEX_HOST_NAME);
    assert.equal(manifest.type, "stdio");
    assert.equal(manifest.path, paths.launcherPath);
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${CODEX_EXTENSION_ID}/`]);
    assert.equal(
      readFileSync(paths.launcherPath, "utf8"),
      codexLauncherScript("win32", "C:\\node\\node.exe", "C:\\app\\dist\\cli.js", dir),
    );
    assert.deepEqual(registered, [[CODEX_REGISTRY_KEY, paths.manifestPath]]);
    assert.match(
      CODEX_REGISTRY_KEY,
      /^HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com\.openai\.codexextension$/,
    );

    const removed: string[] = [];
    const gone = removeCodexHost({ env, platform: "win32", unregisterRegistry: (key) => removed.push(key) });
    assert.equal(gone.ok, true);
    assert.equal(gone.removed, true);
    assert.deepEqual(removed, [CODEX_REGISTRY_KEY]);
    assert.equal(existsSync(paths.manifestPath), false);
    assert.equal(existsSync(paths.launcherPath), false);
    assert.equal(existsSync(paths.stateDir), false);

    const linuxEnv = {
      API_ANYTHING_HOME: join(dir, "home"),
      HOME: join(dir, "user"),
      XDG_CONFIG_HOME: join(dir, "xdg"),
    };
    const linuxPaths = codexHostPaths({ env: linuxEnv, platform: "linux" });
    const lres = installCodexHost({
      env: linuxEnv,
      platform: "linux",
      execPath: "/usr/bin/node",
      entry: "/opt/api-anything/dist/cli.js",
    });
    assert.equal(lres.manifestPath, linuxPaths.manifestPath);
    assert.equal(lres.launcherPath, linuxPaths.launcherPath);
    assert.equal(existsSync(linuxPaths.manifestPath), true);
    assert.equal(
      (JSON.parse(readFileSync(linuxPaths.manifestPath, "utf8")) as { path: string }).path,
      linuxPaths.launcherPath,
    );
    const lgone = removeCodexHost({ env: linuxEnv, platform: "linux" });
    assert.equal(lgone.removed, true);
    assert.equal(existsSync(linuxPaths.manifestPath), false);
    assert.equal(existsSync(linuxPaths.launcherPath), false);

    const linuxOverride = join(dir, "custom-manifests");
    const ores = installCodexHost({
      env: { ...linuxEnv, API_ANYTHING_HOME: join(dir, "home2"), API_ANYTHING_CODEX_MANIFEST_DIR: linuxOverride },
      platform: "linux",
      execPath: "/usr/bin/node",
      entry: "/opt/api-anything/dist/cli.js",
    });
    assert.equal(ores.manifestPath, join(linuxOverride, `${CODEX_HOST_NAME}.json`));
    assert.equal(existsSync(ores.manifestPath), true);
  });
});

test("codexRpc authenticates to the host record, returns results, and reports host errors", async () => {
  await withTempDir(async (dir) => {
    const token = "test-token";
    const seen: { auth?: string; method: string }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { method: string };
        seen.push({ auth: req.headers.authorization, method: body.method });
        if (req.headers.authorization !== `Bearer ${token}`) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "unauthorized" } }));
          return;
        }
        if (body.method === "bad-json") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("not json");
          return;
        }
        if (body.method === "http-503") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "extension offline" } }));
          return;
        }
        if (body.method === "fail") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: -1, message: "boom" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ result: { answer: 42, method: body.method } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    try {
      const env = { API_ANYTHING_HOME: dir };
      const record = join(dir, "codex-host.json");
      writeFileSync(record, JSON.stringify({ pid: 1, port: address.port, token }));
      assert.deepEqual(await codexRpc("ok", { a: 1 }, 1000, env), { answer: 42, method: "ok" });
      assert.equal(seen[0]!.auth, `Bearer ${token}`);
      await assert.rejects(codexRpc("fail", {}, 1000, env), /ChatGPT extension error: boom/);
      await assert.rejects(codexRpc("bad-json", {}, 1000, env), /answered 200 with invalid JSON/);
      await assert.rejects(codexRpc("http-503", {}, 1000, env), /answered 503: extension offline/);

      writeFileSync(record, JSON.stringify({ pid: 1, port: address.port, token: "wrong" }));
      await assert.rejects(codexRpc("ok", {}, 1000, env), /answered 401/);
      writeFileSync(record, JSON.stringify({ pid: 1, port: address.port }));
      await assert.rejects(
        codexRpc("ok", {}, 1000, env),
        (e: unknown) => e instanceof AttachError && /incomplete/.test(e.message) && /codex install/.test(e.next),
      );
      writeFileSync(record, "{not json");
      await assert.rejects(
        codexRpc("ok", {}, 1000, env),
        (e: unknown) => e instanceof AttachError && /not valid JSON/.test(e.message),
      );
      rmSync(record, { force: true });
      await assert.rejects(
        codexRpc("ok", {}, 1000, env),
        (e: unknown) => e instanceof AttachError && /not running/.test(e.message) && /codex install/.test(e.next),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test("the codex host speaks native-messaging frames and loopback RPC, then cleans up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-codex-host-"));
  const child = spawn(process.execPath, ["--import", "tsx", CLI, "codex-host"], {
    cwd: ROOT,
    env: { ...process.env, API_ANYTHING_HOME: dir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  const queued: Record<string, unknown>[] = [];
  const waiters: Array<(frame: Record<string, unknown>) => void> = [];
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const len = buffer.readUInt32LE(0);
      if (buffer.length < 4 + len) break;
      const frame = JSON.parse(buffer.subarray(4, 4 + len).toString("utf8")) as Record<string, unknown>;
      buffer = buffer.subarray(4 + len);
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else queued.push(frame);
    }
  });
  const nextFrame = (ms = 8000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const frame = queued.shift();
      if (frame) {
        resolve(frame);
        return;
      }
      const waiter = (f: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(f);
      };
      const timer = setTimeout(() => {
        const at = waiters.indexOf(waiter);
        if (at >= 0) waiters.splice(at, 1);
        reject(new Error(`no frame from the codex host${stderr ? `: ${stderr.trim()}` : ""}`));
      }, ms);
      waiters.push(waiter);
    });
  const sendFrame = (obj: unknown) => {
    const json = Buffer.from(JSON.stringify(obj), "utf8");
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(json.length, 0);
    child.stdin.write(Buffer.concat([hdr, json]));
  };
  try {
    const recordFile = join(dir, "codex-host.json");
    const deadline = Date.now() + 20_000;
    while (!existsSync(recordFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(recordFile), `host record should appear${stderr ? `: ${stderr.trim()}` : ""}`);
    const env = { API_ANYTHING_HOME: dir };

    sendFrame({ jsonrpc: "2.0", id: 7, method: "ping" });
    const pong = await nextFrame();
    assert.equal(pong.id, 7);
    assert.equal(pong.result, "pong");

    sendFrame({
      jsonrpc: "2.0",
      method: "onCDPEvent",
      params: {
        source: { tabId: 9 },
        method: "Network.responseReceived",
        params: { requestId: "1", response: { status: 204 } },
      },
    });
    sendFrame({ jsonrpc: "2.0", id: 8, method: "ping" });
    assert.equal((await nextFrame()).id, 8);
    const drained = (await codexRpc("bridge.drainEvents", { tabId: 9 }, 2000, env)) as {
      events: { method: string }[];
    };
    assert.deepEqual(
      drained.events.map((e) => e.method),
      ["Network.responseReceived"],
    );
    const drainedAgain = (await codexRpc("bridge.drainEvents", { tabId: 9 }, 2000, env)) as {
      events: unknown[];
    };
    assert.deepEqual(drainedAgain.events, []);

    const pending = codexRpc("getInfo", {}, 5000, env);
    const request = await nextFrame();
    assert.equal(request.method, "getInfo");
    assert.equal(typeof request.id, "string");
    sendFrame({ jsonrpc: "2.0", id: request.id, result: { name: "Chrome" } });
    assert.deepEqual(await pending, { name: "Chrome" });

    await assert.rejects(codexRpc("slow", {}, 50, env), /answered 504.*did not answer "slow" within 50 ms/);
    const slowRequest = await nextFrame();
    assert.equal(slowRequest.method, "slow");

    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    child.stdin.end();
    assert.equal(await exited, 0, stderr);
    assert.equal(existsSync(recordFile), false);
  } finally {
    if (child.exitCode === null) child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the generated hop script compiles and carries its options", () => {
  const script = codexHopScript({
    key: "__apiAnythingCodexTest",
    url: "http://127.0.0.1:9/api?q=1",
    method: "POST",
    headers: { accept: "application/json" },
    credentials: "include",
    left: 2000,
    stream: { idle: 3000, max: 10_000, cap: 1024 },
  });
  assert.doesNotThrow(() => new Function(`return ${script}`));
  assert.match(script, /__apiAnythingCodexTest/);
  assert.match(script, /redirect: "manual"/);
  assert.match(script, /atob\(req\.b64\)/);
  assert.match(script, /event-stream/);
  assert.match(script, /AbortSignal\.timeout/);
});

test("codex driver waits by state, exposes raw RPC and hides the cursor after idle", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let selectorChecks = 0;
  const rpc: CodexRpc = async (method, params) => {
    calls.push({ method, params });
    if (method === "getInfo") return { type: "extension" };
    if (method === "createTab") return { id: 77 };
    if (method === "focusTab") return true;
    if (method === "getTabs") return [];
    if (method === "executeCdp") {
      const cdpMethod = String(params.method);
      const cp = (params.commandParams ?? {}) as { expression?: string };
      if (cdpMethod === "Runtime.evaluate") {
        const expr = String(cp.expression ?? "");
        if (expr.includes("querySelectorAll")) {
          selectorChecks += 1;
          return {
            result: {
              value:
                selectorChecks === 1 ? { hidden: true } : { ok: true, value: { x: 50, y: 60, width: 100, height: 20 } },
            },
          };
        }
        if (expr.includes("document.readyState")) return { result: { value: { ok: true, value: true } } };
        if (expr.includes("location.href")) return { result: { value: "https://example.com/" } };
      }
      return {};
    }
    return {};
  };

  const driver = new CodexDriver({ rpc, idleHideMs: 40 });
  assert.equal(new CodexDriver({ rpc }).idleHideMs, 500, "default cursor idle hide is 0.5 s");
  assert.equal(await driver.open("https://example.com/"), 77);
  assert.equal(driver.isCursorShown, false);

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(driver.isHidden, false, "a tab with no cursor shown stays open");
  assert.equal(
    calls.some((c) => c.method === "finalizeTabs"),
    false,
  );

  assert.deepEqual(await driver.request("getTabs", driver.context), []);
  const rect = await driver.waitForSelector("#search");
  assert.deepEqual(rect, { x: 50, y: 60, width: 100, height: 20 });
  assert.equal(selectorChecks, 2, "checked immediately and returned once the element appeared");

  await driver.moveMouse(10, 20);
  assert.equal(driver.isCursorShown, true);
  const moves = calls.filter((c) => c.method === "executeCdp" && c.params.method === "Input.dispatchMouseEvent");
  assert.equal(moves.length, 1);
  assert.equal((moves[0].params.commandParams as { type: string }).type, "mouseMoved");

  await driver.scroll(12, 34, 500);
  await driver.scroll(12, 34, -120);
  const wheels = calls
    .filter(
      (c) =>
        c.method === "executeCdp" && (c.params.commandParams as { type?: string } | undefined)?.type === "mouseWheel",
    )
    .map((c) => c.params.commandParams);
  assert.deepEqual(wheels, [
    { type: "mouseWheel", x: 12, y: 34, deltaX: 0, deltaY: 500 },
    { type: "mouseWheel", x: 12, y: 34, deltaX: 0, deltaY: -120 },
  ]);
  assert.equal(
    calls.some(
      (c) => (c.params.commandParams as { gestureSourceType?: string } | undefined)?.gestureSourceType === "mouse",
    ),
    false,
  );

  await driver.whenIdle();
  assert.equal(driver.isHidden, true);
  const finalized = calls.find((c) => c.method === "finalizeTabs");
  assert.deepEqual(finalized?.params, { session_id: driver.sessionId, turn_id: driver.turnId, keep: [] });
  assert.equal(
    calls.some((c) => c.method === "turnEnded"),
    true,
  );
});

test("CodexDriver waitFor resolves in-page in one evaluate, and falls back when hidden", async () => {
  const evaluations: string[] = [];
  let hiddenPolls = 0;
  const rpc: CodexRpc = async (method, params) => {
    if (method === "getInfo") return { type: "extension" };
    if (method === "createTab") return { id: 51 };
    if (method === "focusTab") return true;
    if (method === "attach") return true;
    if (method === "executeCdp" && params.method === "Runtime.evaluate") {
      const expr = String((params.commandParams as { expression?: string }).expression ?? "");
      evaluations.push(expr);
      if (expr.includes("window.__single")) return { result: { value: { ok: true, value: "ready" } } };
      if (expr.includes("window.__hidden")) {
        hiddenPolls += 1;
        return {
          result: { value: hiddenPolls === 1 ? { hidden: true } : { ok: true, value: 9 } },
        };
      }
    }
    return {};
  };
  const driver = new CodexDriver({ rpc });
  await driver.open();
  assert.equal(await driver.waitFor<string>("window.__single === 'ready' && 'ready'"), "ready");
  assert.equal(evaluations.length, 1, "a visible tab waits inside one evaluated promise");
  const script = evaluations[0]!;
  assert.match(script, /async \(\) =>/);
  assert.match(script, /visibilityState/);
  assert.match(script, /performance\.now\(\)/);
  assert.equal(await driver.waitFor<number>("window.__hidden === 9 && 9"), 9);
  assert.equal(hiddenPolls, 2, "a hidden tab returns at once and the driver retries");
});

test("CodexDriver press sends keyDown with text plus keyUp, not a separate char call", async () => {
  const events: { type?: string; key?: string; text?: string }[] = [];
  const rpc: CodexRpc = async (method, params) => {
    if (method === "getInfo") return { type: "extension" };
    if (method === "createTab") return { id: 52 };
    if (method === "focusTab") return true;
    if (method === "attach") return true;
    if (method === "executeCdp" && params.method === "Input.dispatchKeyEvent") {
      events.push(params.commandParams as { type?: string; key?: string; text?: string });
      return {};
    }
    return {};
  };
  const driver = new CodexDriver({ rpc });
  await driver.open();
  await driver.typeText("a4");
  assert.deepEqual(
    events.map((e) => [e.type, e.key, e.text]),
    [
      ["keyDown", "a", "a"],
      ["keyUp", "a", undefined],
      ["keyDown", "4", "4"],
      ["keyUp", "4", undefined],
    ],
  );
});

test("CodexDriver open reuses a tab held by its stable session, with reuse:false to create", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let held: { id: number; url?: string }[] = [{ id: 88, url: "https://example.com/" }];
  const rpc: CodexRpc = async (method, params) => {
    calls.push({ method, params });
    if (method === "getInfo") return { type: "extension" };
    if (method === "getTabs") return held;
    if (method === "createTab") return { id: 99 };
    if (method === "focusTab") return true;
    if (method === "attach") return true;
    if (method === "executeCdp" && params.method === "Runtime.evaluate") {
      const expr = String((params.commandParams as { expression?: string }).expression ?? "");
      if (expr.includes("async () =>")) return { result: { value: { ok: true, value: true } } };
      if (expr.includes("location.href")) return { result: { value: "https://example.com/" } };
    }
    return {};
  };
  const first = new CodexDriver({ rpc });
  assert.equal(first.sessionId, "aa-api-anything", "default session is stable so kept tabs resume");
  assert.equal(await first.open("https://example.com/"), 88);
  assert.deepEqual(
    calls.find((c) => c.method === "getTabs")?.params,
    first.context,
    "checks tabs held by the session before creating",
  );
  assert.equal(
    calls.some((c) => c.method === "createTab"),
    false,
  );
  assert.equal(calls.find((c) => c.method === "focusTab")?.params.tabId, 88, "focuses the reused tab");

  held = [];
  const forced = new CodexDriver({ rpc, sessionId: "other" });
  assert.equal(await forced.open(undefined, { reuse: false }), 99);
  assert.equal(calls.filter((c) => c.method === "createTab").length, 1);
  const fresh = new CodexDriver({ rpc });
  assert.equal(await fresh.open(), 99, "creates one when the session holds no tab");
  assert.equal(calls.filter((c) => c.method === "createTab").length, 2);
});

test("CodexDriver navigate requires a new document on same-URL reloads and honors waitUntil", async () => {
  const evaluations: string[] = [];
  let markerKey = "";
  let markerToken = "";
  const rpc = async (method: string, params: Record<string, unknown>) => {
    if (method === "getInfo") return { type: "extension" };
    if (method === "getTabs") return [{ id: 61 }];
    if (method === "focusTab") return true;
    if (method === "attach") return true;
    if (method === "executeCdp") {
      if (params.method === "Runtime.evaluate") {
        const expr = String((params.commandParams as { expression?: string }).expression ?? "");
        evaluations.push(expr);
        const m = /window\["(__apiAnythingNav_[^"]+)"\] = "([^"]+)"/.exec(expr);
        if (m) {
          markerKey = m[1]!;
          markerToken = m[2]!;
          return { result: { value: { href: "https://example.com/same", marked: true } } };
        }
        if (expr.includes("async () =>")) return { result: { value: { ok: true, value: true } } };
      }
      return {};
    }
    return {};
  };
  const driver = new CodexDriver({ rpc });
  await driver.open();
  await driver.navigate("https://example.com/same");
  const interactive = evaluations.filter((e) => e.includes("async () =>")).at(-1) ?? "";
  assert.match(interactive, /document\.readyState !== "loading"/);
  assert.ok(interactive.includes(`window["${markerKey}"] !== "${markerToken}"`));
  assert.ok(
    !interactive.includes(`h === "https://example.com/same"`),
    "a same-URL reload must not resolve against the old document",
  );
  await driver.navigate("https://example.com/same", { waitUntil: "complete" });
  const complete = evaluations.filter((e) => e.includes("async () =>")).at(-1) ?? "";
  assert.match(complete, /document\.readyState === "complete"/);
  await driver.hide();
});

test("CodexDriver typeInto clears the visible focused match instead of a hidden first match", async () => {
  const evaluations: string[] = [];
  const rpc = async (method: string, params: Record<string, unknown>) => {
    if (method === "getInfo") return { type: "extension" };
    if (method === "getTabs") return [{ id: 62 }];
    if (method === "focusTab") return true;
    if (method === "attach") return true;
    if (method === "moveMouse") return true;
    if (method === "executeCdp") {
      if (params.method === "Runtime.evaluate") {
        const expr = String((params.commandParams as { expression?: string }).expression ?? "");
        evaluations.push(expr);
        if (expr.includes("async () =>"))
          return {
            result: {
              value: {
                ok: true,
                value: expr.includes("isVisible") ? true : { x: 5, y: 6, width: 10, height: 10 },
              },
            },
          };
      }
      return {};
    }
    return {};
  };
  const driver = new CodexDriver({ rpc });
  await driver.open();
  await driver.typeInto("input.dup", "a", { clear: true });
  const clear = evaluations.find((e) => e.includes("isVisible") && e.includes("document.activeElement"));
  assert.ok(clear);
  assert.ok(clear.includes("document.querySelectorAll"));
  assert.ok(!clear.includes("document.querySelector("));
  assert.ok(clear.includes("el.select()"));
  await driver.hide();
});
