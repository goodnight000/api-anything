/**
 * The OpenCode Browse bridge (API_ANYTHING_BROWSE): env/refusal rules, the tier-2 fetch through a
 * stubbed `browse` CLI that holds to the real one's limits (100,000 characters from a page and in a
 * result, tabs that must be opened by name first), and a whole call through a stub binary.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { AttachError, browseBinary, browseMode } from "../src/attach.js";
import { type BrowseCli, type BrowseCliResult, browseHopScript, fetchViaBrowse } from "../src/browse.js";
import { browserAvailable, openBrowser, pageFetch } from "../src/browser.js";
import { call } from "../src/execute.js";
import { MAX_BODY_BYTES } from "../src/http.js";
import { ownBrowserLogin, windowLogin } from "../src/login.js";
import { CALL_RESULT_SCHEMA, siteStatusSchema } from "../src/schema.js";
import { OperationSchema, parseSite } from "../src/spec.js";
import { status } from "../src/status.js";
import { saveSite } from "../src/store.js";
import { coolStep, wallStep } from "../src/wall.js";
import { startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-browse-home-"));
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

interface HopOpts {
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
  key: string;
}

const OK_STATUS: BrowseCliResult = {
  code: 0,
  stdout: JSON.stringify({ connected: true, pairingState: "connected", extension: { connected: true } }),
  stderr: "",
  timedOut: false,
};

const result = (stdout: string, code = 0, stderr = "", timedOut = false): BrowseCliResult => ({
  code,
  stdout,
  stderr,
  timedOut,
});

function parseOpts(input: string): HopOpts {
  const m = /^const O = (.*);$/m.exec(input);
  assert.ok(m, "the stdin script carries O");
  return JSON.parse(m[1]!) as HopOpts;
}

/** Values from the script's VM realm have that realm's prototypes; compare them as plain data. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface FakeFetchCall {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  credentials?: string;
  redirect?: string;
}

interface FakeResponseSpec {
  status?: number;
  headers?: Record<string, string>;
  url?: string;
  type?: string;
  body?: string;
  stream?: { value: Uint8Array; done: false }[];
}

function fakeResponse(spec: FakeResponseSpec) {
  const map = new Map(Object.entries(spec.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const headers = {
    forEach: (cb: (value: string, key: string) => void) => {
      for (const [k, v] of map) cb(v, k);
    },
    get: (k: string) => map.get(k.toLowerCase()) ?? null,
  };
  if (spec.stream) {
    let i = 0;
    return {
      type: spec.type ?? "basic",
      status: spec.status ?? 200,
      url: spec.url ?? "",
      headers,
      body: {
        getReader: () => ({
          read: () => (i < spec.stream!.length ? Promise.resolve(spec.stream![i++]!) : new Promise(() => {})),
          cancel: async () => {},
        }),
      },
    };
  }
  return {
    type: spec.type ?? "basic",
    status: spec.status ?? 200,
    url: spec.url ?? "",
    headers,
    text: async () => spec.body ?? "",
  };
}

interface FakeState {
  pageUrl?: string;
  fetch?: (url: string, init: FakeFetchCall) => FakeResponseSpec | Promise<FakeResponseSpec>;
  exchanges?: unknown[];
  fetchCalls?: FakeFetchCall[];
  maxEvalChars?: number;
  evalCalls?: number;
  /** the tab's page: what one script leaves there, the next one finds */
  sandbox?: ReturnType<typeof createContext>;
}

/** Run a hop script in a fresh page-like context whose evaluate enforces Browse's 100,000-char limit. */
async function runScript(script: string, state: FakeState): Promise<string> {
  const opts = parseOpts(script);
  state.fetchCalls ??= [];
  state.maxEvalChars ??= 0;
  state.evalCalls ??= 0;
  state.sandbox ??= createContext({
    URL,
    Uint8Array,
    TextDecoder,
    TextEncoder,
    AbortSignal,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    setTimeout,
    clearTimeout,
    fetch: async (url: string, init: FakeFetchCall) => {
      state.fetchCalls!.push({
        url,
        method: init.method,
        headers: init.headers,
        body: init.body,
        credentials: init.credentials,
        redirect: init.redirect,
      });
      state.exchanges ??= [];
      const spec = state.fetch ? await state.fetch(url, init) : { status: 200, body: "ok", url };
      return fakeResponse({ url, ...spec });
    },
  });
  const network = {
    start: async () => {},
    stop: async () => ({ exchanges: state.exchanges ?? [] }),
  };
  const page = {
    url: () => state.pageUrl ?? `${opts.origin}/`,
    goto: async (url: string) => {
      state.pageUrl = `${new URL(url).origin}/`;
    },
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => {
      const value = await fn(arg);
      const size = typeof value === "string" ? value.length : (JSON.stringify(value)?.length ?? 0);
      if (size > 100_000) throw new Error(`eval: the result is ${size} characters; return less`);
      state.evalCalls!++;
      state.maxEvalChars = Math.max(state.maxEvalChars!, size);
      return value;
    },
  };
  const run = runInContext(`(async (page, network) => {\n${script}\n})`, state.sandbox) as (
    page: unknown,
    network: unknown,
  ) => Promise<string>;
  return await run(page, network);
}

function fakeCli(state: FakeState = {}) {
  const calls: { args: string[]; input?: string }[] = [];
  let open: string | undefined;
  const cli: BrowseCli = async (_binary, args, _timeoutMs, input = "") => {
    calls.push({ args, ...(input ? { input } : {}) });
    assert.equal(args.includes("--code"), false, "the script never travels in argv");
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs" && args[1] === "new") {
      open = args[args.indexOf("--id") + 1];
      return result('{"tab":4242}');
    }
    if (args[0] === "tabs") {
      assert.deepEqual(args, ["tabs", "close", "--tab", open]);
      open = undefined;
      return result('{"closed":[4242]}');
    }
    assert.deepEqual(args.slice(0, 3), ["execute", "--file", "-"]);
    assert.equal(args[args.indexOf("--tab") + 1], open, "a script runs in the tab opened for the call");
    try {
      const out = await runScript(input, state);
      assert.ok(out.length <= 100_000, "Browse cuts a longer result");
      return result(`tab: 4242\n\n${out}\n`);
    } catch (e) {
      return result("tab: 4242\n\n", 1, `Error: ${(e as Error).message}\n`);
    }
  };
  return { cli, calls, state, tabsLeft: () => open };
}

function stub(handler: (args: string[], input: string) => BrowseCliResult | Promise<BrowseCliResult>) {
  const calls: string[][] = [];
  const inputs: string[] = [];
  const cli: BrowseCli = async (_binary, args, _timeoutMs, input = "") => {
    calls.push(args);
    inputs.push(input);
    return handler(args, input);
  };
  return { cli, calls, inputs };
}

async function withBrowseEnv(fn: () => Promise<void>): Promise<void> {
  const before = {
    browse: process.env.API_ANYTHING_BROWSE,
    bin: process.env.API_ANYTHING_BROWSE_BIN,
    cdp: process.env.API_ANYTHING_CDP,
    sessions: process.env.API_ANYTHING_CDP_SESSIONS,
  };
  process.env.API_ANYTHING_BROWSE = "1";
  delete process.env.API_ANYTHING_BROWSE_BIN;
  delete process.env.API_ANYTHING_CDP;
  delete process.env.API_ANYTHING_CDP_SESSIONS;
  try {
    await fn();
  } finally {
    for (const [name, value] of [
      ["API_ANYTHING_BROWSE", before.browse],
      ["API_ANYTHING_BROWSE_BIN", before.bin],
      ["API_ANYTHING_CDP", before.cdp],
      ["API_ANYTHING_CDP_SESSIONS", before.sessions],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("API_ANYTHING_BROWSE parsing, binary override and coexistence", () => {
  for (const off of [undefined, "", "  ", "0", "false", "off", "no", "NO"]) {
    assert.equal(browseMode({ API_ANYTHING_BROWSE: off }), false, String(off));
  }
  for (const on of ["1", "yes", "true", "on", "anything"]) {
    assert.equal(browseMode({ API_ANYTHING_BROWSE: on }), true, on);
  }
  assert.equal(browseBinary({}), undefined);
  assert.equal(browseBinary({ API_ANYTHING_BROWSE_BIN: "  C:\\tools\\browse.exe " }), "C:\\tools\\browse.exe");
});

test("browse mode refuses non-own fetches and file responses before starting the CLI", async () => {
  await withBrowseEnv(async () => {
    assert.equal(browserAvailable(), true);
    await assert.rejects(
      openBrowser({ profileDir: join(tmpdir(), "api-anything-browse-profile") }),
      (e: unknown) => e instanceof AttachError && /not available with API_ANYTHING_BROWSE/.test(e.message),
    );
    await assert.rejects(
      pageFetch({
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/api",
        method: "GET",
        headers: {},
        profileDir: join(tmpdir(), "api-anything-browse-profile"),
        own: false,
      }),
      (e: unknown) =>
        e instanceof AttachError &&
        /runs only the user's own operations/.test(e.message) &&
        /unset API_ANYTHING_BROWSE/.test(e.next),
    );
    process.env.API_ANYTHING_BROWSE_BIN = join(tmpdir(), "api-anything-no-such-browse-cli-12345");
    await assert.rejects(
      pageFetch({
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/api",
        method: "GET",
        headers: {},
        profileDir: join(tmpdir(), "api-anything-browse-profile"),
        own: true,
        file: () => 1024,
      }),
      (e: unknown) =>
        e instanceof AttachError &&
        /does not read file responses/.test(e.message) &&
        !/could not be started/.test(e.message),
    );
    process.env.API_ANYTHING_CDP = "http://127.0.0.1:9222";
    await assert.rejects(
      pageFetch({
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/api",
        method: "GET",
        headers: {},
        profileDir: join(tmpdir(), "api-anything-browse-profile"),
        own: true,
      }),
      (e: unknown) => e instanceof AttachError && /nothing answers as a browser at 127\.0\.0\.1:9222/.test(e.message),
    );
  });
});

test("the hop script compiles and keeps redirect manual", () => {
  const script = browseHopScript({
    origin: "http://127.0.0.1:9",
    url: "http://127.0.0.1:9/api?q=1",
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "include",
    left: 2000,
    gotoTimeoutMs: 1500,
    stream: { idle: 3000, max: 10000, cap: 1024 },
    markerStart: "__S__",
    markerEnd: "__E__",
    key: "__body",
  });
  assert.doesNotThrow(() => new Function("page", "network", `return (async () => {${script}})();`));
  assert.match(script, /__S__/);
  assert.match(script, /__E__/);
  assert.match(script, /redirect:\s*"manual"/);
});

test("a page fetch reads its response body from the page and closes its tab", async () => {
  const state: FakeState = {
    fetch: () => ({ status: 200, headers: { "content-type": "text/plain" }, body: "hello from the page" }),
  };
  const { cli, calls } = fakeCli(state);
  const r = await fetchViaBrowse(
    {
      origin: "http://127.0.0.1:9",
      url: "http://127.0.0.1:9/api",
      method: "GET",
      headers: { accept: "application/json", cookie: "sid=1" },
      timeoutMs: 5000,
    },
    cli,
  );
  assert.equal(r.status, 200);
  assert.equal(r.body, "hello from the page");
  assert.equal(r.url, "http://127.0.0.1:9/api");
  assert.equal(r.redirected, false);
  assert.deepEqual(
    calls.map((c) => c.args[0]),
    ["status", "tabs", "execute", "execute", "tabs"],
  );
  const execute = calls[2]!;
  assert.equal(execute.args.join(" ").includes("sid=1"), false, "headers travel on stdin, not argv");
  assert.equal(execute.args.join(" ").includes("__AA_BROWSE_"), false, "the script travels on stdin");
  assert.match(execute.input ?? "", /const O = /);
  assert.equal(state.fetchCalls?.length, 1);
  assert.equal(state.fetchCalls![0]!.url, "http://127.0.0.1:9/api");
  assert.equal(state.fetchCalls![0]!.method, "GET");
  assert.deepEqual(plain(state.fetchCalls![0]!.headers), { accept: "application/json", cookie: "sid=1" });
  assert.equal(state.fetchCalls![0]!.body, undefined);
  assert.equal(state.fetchCalls![0]!.credentials, "include");
  assert.equal(state.fetchCalls![0]!.redirect, "manual");
});

test("a response body over 100,000 characters with NULs travels in slices under the limit", async () => {
  const big = "a\u0000b\ud83d\ude00".repeat(25_000);
  assert.ok(big.length > 100_000);
  const state: FakeState = {
    fetch: () => ({ status: 200, headers: { "content-type": "text/plain" }, body: big }),
  };
  const { cli, calls } = fakeCli(state);
  const r = await fetchViaBrowse(
    {
      origin: "http://127.0.0.1:9",
      url: "http://127.0.0.1:9/big",
      method: "GET",
      headers: {},
      timeoutMs: 10_000,
    },
    cli,
  );
  assert.equal(r.status, 200);
  assert.equal(r.body, big);
  assert.ok((state.evalCalls ?? 0) > 2, "the body is read in several evaluate slices");
  assert.ok((state.maxEvalChars ?? 0) <= 100_000);
  assert.ok(calls.filter((c) => c.args[0] === "execute").length > 2, "one more run for each slice");
});

test("an idle event stream is cut by the script and reported", async () => {
  const state: FakeState = {
    fetch: () => ({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      stream: [{ value: new TextEncoder().encode("data: one\n\n"), done: false }],
    }),
  };
  const script = browseHopScript({
    origin: "http://127.0.0.1:9",
    url: "http://127.0.0.1:9/events",
    method: "GET",
    headers: {},
    credentials: "include",
    left: 2000,
    gotoTimeoutMs: 1500,
    stream: { idle: 20, max: 2000, cap: 1024 },
    markerStart: "__S__",
    markerEnd: "__E__",
    key: "__body",
  });
  const out = await runScript(script, state);
  assert.match(out, /^__S__/);
  assert.match(out, /__E__$/);
  const data = JSON.parse(out.slice(5, -5)) as {
    ok: boolean;
    meta: { cut?: string; ms: number; size: number };
  };
  assert.equal(data.ok, true);
  assert.equal(data.meta.cut, "idle");
  assert.ok(data.meta.ms >= 15);
  assert.equal(data.meta.size, "data: one\n\n".length);
});

test("a redirect is followed one hop at a time with its next request from the caller's policy", async () => {
  let hop = 0;
  const state: FakeState = {
    fetch: (url) => {
      hop++;
      if (hop === 1) {
        state.exchanges = [
          {
            request: { method: "POST", url: "http://127.0.0.1:9/redirect" },
            response: {
              status: 302,
              headers: [
                { name: "Location", value: "/next" },
                { name: "X-Hop", value: "one" },
              ],
            },
          },
        ];
        return { type: "opaqueredirect", url };
      }
      return { status: 200, headers: { "content-type": "text/plain" }, body: "done", url };
    },
  };
  const { cli, calls } = fakeCli(state);
  const asked: { from: string; status: number; location: string; taken: number }[] = [];
  const r = await fetchViaBrowse(
    {
      origin: "http://127.0.0.1:9",
      url: "http://127.0.0.1:9/redirect",
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "small",
      timeoutMs: 5000,
      redirect: (from, status_, location, taken) => {
        asked.push({ from: from.url, status: status_, location, taken });
        return { url: "http://127.0.0.1:9/next", method: "GET", headers: { "x-next": "1" } };
      },
    },
    cli,
  );
  assert.deepEqual(asked, [{ from: "http://127.0.0.1:9/redirect", status: 302, location: "/next", taken: 0 }]);
  assert.equal(hop, 2);
  assert.equal(state.fetchCalls?.[0]?.body, "small");
  assert.equal(state.fetchCalls?.[1]?.url, "http://127.0.0.1:9/next");
  assert.equal(state.fetchCalls?.[1]?.method, "GET");
  assert.deepEqual(plain(state.fetchCalls?.[1]?.headers), { "x-next": "1" });
  assert.equal(state.fetchCalls?.[1]?.body, undefined);
  assert.equal(r.status, 200);
  assert.equal(r.body, "done");
  assert.equal(r.redirected, true);
  assert.equal(calls.filter((c) => c.args[0] === "tabs").length, 2, "one tab for every hop");
});

test("without a redirect policy the redirect itself is the answer", async () => {
  const { cli, calls } = stub((args, input) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(input);
    return result(
      `tab: 4242\n\n${o.markerStart}${JSON.stringify({
        ok: true,
        opaque: true,
        redirects: [{ status: 303, location: "/elsewhere", headers: { location: "/elsewhere", "x-hop": "one" } }],
      })}${o.markerEnd}\n`,
    );
  });
  const r = await fetchViaBrowse(
    { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/redirect", method: "GET", headers: {}, timeoutMs: 5000 },
    cli,
  );
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, "/elsewhere");
  assert.equal(r.headers["x-hop"], "one");
  assert.equal(r.body, "");
  assert.equal(r.redirected, true);
  assert.deepEqual(calls.at(-1)?.slice(0, 2), ["tabs", "close"]);
});

test("redirects that cannot be told apart or were redacted are refused", async () => {
  const cases: { redirects: { status: number; location: string; headers: Record<string, string> }[]; why: RegExp }[] = [
    { redirects: [], why: /was not seen in OpenCode Browse's network capture/ },
    {
      redirects: [
        { status: 302, location: "/a", headers: { location: "/a" } },
        { status: 302, location: "/b", headers: { location: "/b" } },
      ],
      why: /more than one answer/,
    },
    {
      redirects: [{ status: 302, location: "[redacted]", headers: { location: "[redacted]" } }],
      why: /looks like a credential/,
    },
  ];
  for (const c of cases) {
    const { cli } = stub((args, input) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result('{"closed":[4242]}');
      const o = parseOpts(input);
      return result(
        `tab: 4242\n\n${o.markerStart}${JSON.stringify({ ok: true, opaque: true, redirects: c.redirects })}${o.markerEnd}\n`,
      );
    });
    await assert.rejects(
      fetchViaBrowse(
        {
          origin: "http://127.0.0.1:9",
          url: "http://127.0.0.1:9/redirect",
          method: "GET",
          headers: {},
          timeoutMs: 5000,
          redirect: () => ({ url: "http://127.0.0.1:9/a", method: "GET", headers: {} }),
        },
        cli,
      ),
      c.why,
    );
  }
});

test("request bodies over 4 KB travel in the stdin script, never in argv", async () => {
  const body = "request-body-".repeat(500);
  assert.ok(body.length > 4096);
  const state: FakeState = { fetch: () => ({ status: 200, body: "ok" }) };
  const { cli, calls } = fakeCli(state);
  const r = await fetchViaBrowse(
    {
      origin: "http://127.0.0.1:9",
      url: "http://127.0.0.1:9/upload",
      method: "POST",
      headers: { "content-type": "text/plain", authorization: "Bearer SECRET" },
      body,
      timeoutMs: 5000,
    },
    cli,
  );
  assert.equal(r.status, 200);
  assert.equal(state.fetchCalls?.[0]?.body, body);
  const execute = calls.find((c) => c.args[0] === "execute")!;
  assert.equal(execute.args.join(" ").includes("request-body-"), false);
  assert.equal(execute.args.join(" ").includes("SECRET"), false);
  assert.equal(execute.input?.includes(body), true);

  const bytes = Buffer.from([0, 1, 2, 255, ...Buffer.from("binary-body-".repeat(400))]);
  const state2: FakeState = { fetch: () => ({ status: 200, body: "ok" }) };
  const second = fakeCli(state2);
  await fetchViaBrowse(
    {
      origin: "http://127.0.0.1:9",
      url: "http://127.0.0.1:9/upload",
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      bodyBase64: bytes.toString("base64"),
      timeoutMs: 5000,
    },
    second.cli,
  );
  assert.deepEqual(Array.from(state2.fetchCalls?.[0]?.body as Uint8Array), Array.from(bytes));
  assert.equal(
    second.calls
      .find((c) => c.args[0] === "execute")!
      .args.join(" ")
      .includes(bytes.toString("base64")),
    false,
  );
});

test("setup, relay and execute failures say what happened and still close a tab that was opened", async () => {
  const run = (handler: (args: string[], input: string) => BrowseCliResult, timeoutMs = 5000) => {
    const { cli, calls } = stub(handler);
    return {
      calls,
      promise: fetchViaBrowse(
        { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/api", method: "GET", headers: {}, timeoutMs },
        cli,
      ),
    };
  };
  const disconnected = run(() => result("{}", 0));
  await assert.rejects(
    disconnected.promise,
    (e: unknown) => e instanceof AttachError && /not connected/.test(e.message),
  );

  const invalid = run(() => result("not json", 0));
  await assert.rejects(
    invalid.promise,
    (e: unknown) => e instanceof AttachError && /did not come back as JSON/.test(e.message),
  );

  const missing = run(() => {
    throw Object.assign(new Error("spawn browse ENOENT"), { code: "ENOENT" });
  });
  await assert.rejects(
    missing.promise,
    (e: unknown) => e instanceof AttachError && /could not be started/.test(e.message),
  );

  const failed = run((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[777]}');
    return result("tab: 777\n\n", 1, "Error: boom\n");
  });
  await assert.rejects(failed.promise, /OpenCode Browse failed to run the page fetch: Error: boom/);
  assert.deepEqual(failed.calls.at(-1)?.slice(0, 2), ["tabs", "close"]);

  const fetchFailed = run((args, input) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(input);
    return result(
      `tab: 4242\n\n${o.markerStart}${JSON.stringify({ ok: false, phase: "fetch", error: "Failed to fetch" })}${o.markerEnd}\n`,
    );
  });
  await assert.rejects(fetchFailed.promise, /the page's fetch failed through OpenCode Browse: Failed to fetch/);

  const timedOut = run((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result("{}");
    return result("", 0, "", true);
  }, 2000);
  await assert.rejects(timedOut.promise, /no response within 2000 ms/);

  const captureRefused = run((args, input) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(input);
    return result(
      `tab: 4242\n\n${o.markerStart}${JSON.stringify({ ok: false, phase: "capture", error: "network capture did not start" })}${o.markerEnd}\n`,
    );
  });
  await assert.rejects(
    captureRefused.promise,
    (e: unknown) =>
      e instanceof AttachError && /could not run the tier-2 fetch/.test(e.message) && /browse status/.test(e.next),
  );
});

test("a truncated event stream is mapped to the stream-cut reason", async () => {
  const { cli } = stub((args, input) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result("{}");
    const o = parseOpts(input) as HopOpts & { at?: number };
    const body = Buffer.from("data: one\n\n");
    const meta = { status: 200, headers: { "content-type": "text/event-stream" }, url: o.url, cut: "idle", ms: 4000 };
    const said = o.at === undefined ? { ok: true, meta: { ...meta, size: body.length } } : body.toString("base64");
    return result(`tab: 4242\n\n${o.markerStart}${JSON.stringify(said)}${o.markerEnd}\n`);
  });
  const r = await fetchViaBrowse(
    { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/events", method: "GET", headers: {}, timeoutMs: 5000 },
    cli,
  );
  assert.equal(r.status, 200);
  assert.equal(r.body, "data: one\n\n");
  assert.match(r.truncated ?? "", /no event for 3 s/);
});

test("a call whose CLI answer never comes still closes its tab", async () => {
  const lost = stub((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result("{}");
    return { code: null, stdout: "", stderr: "", timedOut: false };
  });
  await assert.rejects(
    fetchViaBrowse(
      { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/api", method: "GET", headers: {}, timeoutMs: 5000 },
      lost.cli,
    ),
    /OpenCode Browse failed to run the page fetch: exit signal/,
  );
  const [opened, closed] = lost.calls.filter((a) => a[0] === "tabs");
  assert.match(opened![3]!, /^api-anything-[0-9a-f-]+$/);
  assert.deepEqual(closed, ["tabs", "close", "--tab", opened![3]]);
});

test("a body over the cap, one that comes back short, and a page that went away are refused", async () => {
  const answer = (size: number, piece: string | null) =>
    stub((args, input) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result("{}");
      const o = parseOpts(input) as HopOpts & { at?: number };
      const said = o.at === undefined ? { ok: true, meta: { status: 200, headers: {}, url: o.url, size } } : piece;
      return result(`${o.markerStart}${JSON.stringify(said)}${o.markerEnd}`);
    });
  for (const [size, piece, why] of [
    [MAX_BODY_BYTES + 1, "", /over the .* cap/],
    [10, "aGk=", /returned 2 of the response's 10 bytes/],
    [10, null, /went to another address/],
  ] as const) {
    const { cli, calls } = answer(size, piece);
    await assert.rejects(
      fetchViaBrowse(
        { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/api", method: "GET", headers: {}, timeoutMs: 5000 },
        cli,
      ),
      why,
    );
    assert.deepEqual(calls.at(-1)?.slice(0, 2), ["tabs", "close"]);
  }
});

test("browse mode refuses tier-2 runs of shared specs, MCP-learned ops and writes, sending nothing", async () => {
  const fx = await startFixture();
  try {
    await withBrowseEnv(async () => {
      const refused = async (siteName: string, opName: string, why: RegExp, next: RegExp, opts = {}) => {
        const sent = fx.calls.length;
        const r = await call(siteName, opName, {}, { minIntervalMs: 0, ...opts });
        assert.deepEqual([r.ok, r.class], [false, "error"], JSON.stringify(r));
        assert.match(r.reason ?? "", why);
        assert.match(r.next ?? "", next);
        assert.equal(fx.calls.length, sent, "nothing was sent to the site");
      };
      saveSite(
        parseSite({
          name: "pulled",
          baseUrl: "https://example.com",
          operations: [readOp("https://example.com", "data", "/api/data")],
          shared: { from: "https://registry.example/v1/sites/s", sha256: "0".repeat(64) },
        }),
      );
      await refused("pulled", "data", /does not run specs someone else wrote/, /unset API_ANYTHING_BROWSE/);
      saveSite(
        parseSite({
          name: "agents",
          baseUrl: fx.url,
          operations: [readOp(fx.url, "data", "/api/data", { publicOnly: true })],
        }),
      );
      await refused("agents", "data", /learned by an agent over MCP/, /unset API_ANYTHING_BROWSE/);
      saveSite(
        parseSite({
          name: "writes",
          baseUrl: fx.url,
          operations: [readOp(fx.url, "send", "/api/data", { readOnly: false })],
        }),
      );
      await refused("writes", "send", /does not send writes/, /unset API_ANYTHING_BROWSE/, { allowWrites: true });
    });
  } finally {
    await fx.close();
  }
});

test("browse mode hints point at the user's Chrome and login --window opens nothing", async () => {
  await withBrowseEnv(async () => {
    const op = readOp("https://example.com", "data", "/api/data");
    const pulled = { from: "https://registry.example/v1/sites/s", sha256: "0".repeat(64) };
    for (const kind of ["challenge", "consent", "refused"] as const) {
      const own = wallStep("s", op, undefined, { kind })!;
      assert.match(own.next, /in the Chrome they are signed into/, kind);
      assert.doesNotMatch(own.next, /a new window of the browser/, kind);
      assert.deepEqual([own.nextCall, own.retry], [{ action: "login", mode: "window" }, "after_fix"], kind);
    }
    assert.match(coolStep("s", op, undefined).next, /in the Chrome they are signed into/);
    const theirs = wallStep("s", op, pulled, { kind: "challenge" })!;
    assert.doesNotMatch(theirs.next, /in the Chrome they are signed into/);
    const agents = wallStep("s", { ...op, publicOnly: true as const }, undefined, { kind: "challenge" })!;
    assert.match(agents.next, /unset API_ANYTHING_BROWSE/);
    assert.deepEqual(agents.nextCall, { action: "report" });
    const ans = ownBrowserLogin("s");
    assert.equal(ans.opened, false);
    assert.match(ans.reason, /API_ANYTHING_BROWSE/);
    assert.match(ans.next, /in the Chrome they are signed into/);
    await assert.rejects(
      windowLogin("s", "https://example.com/login"),
      (e: unknown) =>
        e instanceof AttachError && /API_ANYTHING_BROWSE/.test(e.message) && /unset API_ANYTHING_BROWSE/.test(e.next),
    );
  });
});

test("a disconnected Browse CLI is refused before any page fetch, with its setup command", async () => {
  const { cli, calls } = stub(() =>
    result(JSON.stringify({ connected: false, pairingState: "unpaired", nextStep: "browse pair" }), 0),
  );
  await assert.rejects(
    fetchViaBrowse(
      { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/api", method: "GET", headers: {}, timeoutMs: 5000 },
      cli,
    ),
    (e: unknown) =>
      e instanceof AttachError &&
      /not connected/.test(e.message) &&
      /browse pair/.test(e.message) &&
      /browse status --json/.test(e.next) &&
      /unset API_ANYTHING_BROWSE/.test(e.next),
  );
  assert.deepEqual(
    calls.map((a) => a.slice(0, 2)),
    [["status", "--json"]],
    "only status ran: nothing paired, discovered or fetched",
  );
});

test("status reports the bridge is on only when API_ANYTHING_BROWSE is", async () => {
  await withBrowseEnv(async () => {
    const on = status();
    assert.equal(on.ok, true);
    assert.equal(on.bridge, true);
    process.env.API_ANYTHING_BROWSE = "off";
    assert.equal(status().bridge, undefined);
  });
  assert.equal(status().bridge, undefined);
});

test("call result and status schemas include the bridge marker", () => {
  assert.ok((CALL_RESULT_SCHEMA as { properties?: Record<string, unknown> }).properties?.bridge);
  assert.ok((siteStatusSchema() as { properties?: Record<string, unknown> }).properties?.bridge);
});

test("a bridge-answered call says so, even with an attached CDP setting that would not answer", async () => {
  const fx = await startFixture();
  const dir = mkdtempSync(join(tmpdir(), "api-anything-browse-bin-"));
  const saved = {
    browse: process.env.API_ANYTHING_BROWSE,
    bin: process.env.API_ANYTHING_BROWSE_BIN,
    cdp: process.env.API_ANYTHING_CDP,
    sessions: process.env.API_ANYTHING_CDP_SESSIONS,
  };
  try {
    const binStub = join(dir, "browse-stub.mjs");
    writeFileSync(
      binStub,
      [
        "#!/usr/bin/env node",
        "import { readFileSync, writeFileSync } from 'node:fs';",
        "const args = process.argv.slice(2);",
        "const out = (s) => process.stdout.write(s);",
        "if (args[0] === 'status') {",
        "  out(JSON.stringify({ connected: true, pairingState: 'connected', extension: { connected: true } }));",
        "} else if (args[0] === 'tabs') {",
        "  out('{\"closed\":[4242]}');",
        "} else {",
        "  const source = readFileSync(0, 'utf8');",
        "  const opts = JSON.parse(/^const O = (.*);$/m.exec(source)[1]);",
        "  const say = (x) => out('tab: 4242\\n\\n' + opts.markerStart + JSON.stringify(x) + opts.markerEnd + '\\n');",
        // each run is a process of its own: the page's kept body is this file
        `  const kept = ${JSON.stringify(join(dir, "page"))};`,
        "  if (opts.at !== undefined) say(readFileSync(kept).subarray(opts.at, opts.at + opts.size).toString('base64'));",
        "  else {",
        "    const r = await fetch(opts.url, { method: opts.method, headers: opts.headers, body: opts.body });",
        "    const body = Buffer.from(await r.arrayBuffer());",
        "    writeFileSync(kept, body);",
        "    const headers = Object.fromEntries(r.headers);",
        "    say({ ok: true, meta: { status: r.status, headers, url: opts.url, ms: 1, size: body.length } });",
        "  }",
        "}",
      ].join("\n"),
      "utf8",
    );
    let bin = binStub;
    if (process.platform === "win32") {
      bin = join(dir, "browse.cmd");
      writeFileSync(bin, '@echo off\r\nnode "%~dp0browse-stub.mjs" %*\r\n', "ascii");
    } else {
      chmodSync(binStub, 0o755);
    }
    saveSite(
      parseSite({
        name: "own",
        baseUrl: fx.url,
        operations: [readOp(fx.url, "kept", "/api/kept")],
      }),
    );
    process.env.API_ANYTHING_BROWSE = "1";
    process.env.API_ANYTHING_BROWSE_BIN = bin;
    process.env.API_ANYTHING_CDP = "http://127.0.0.1:9";
    delete process.env.API_ANYTHING_CDP_SESSIONS;
    const sent = fx.calls.length;
    const r = await call("own", "kept", {});
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.equal(r.bridge, true);
    assert.equal(fx.calls.length - sent, 1);
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.endsWith(".body")),
      [],
    );
  } finally {
    for (const [name, value] of [
      ["API_ANYTHING_BROWSE", saved.browse],
      ["API_ANYTHING_BROWSE_BIN", saved.bin],
      ["API_ANYTHING_CDP", saved.cdp],
      ["API_ANYTHING_CDP_SESSIONS", saved.sessions],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
    await fx.close();
  }
});
