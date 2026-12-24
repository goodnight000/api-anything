/**
 * The OpenCode Browse bridge (API_ANYTHING_BROWSE): env/refusal rules, and the tier-2 fetch through
 * a stubbed `browse` CLI. No real Chrome, relay or network: the stub reads the script's options and
 * answers the way `browse execute` does.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { AttachError, browseBinary, browseMode, browseRefusal } from "../src/attach.js";
import { type BrowseCli, type BrowseCliResult, browseHopScript, fetchViaBrowse } from "../src/browse.js";
import { browserAvailable, openBrowser, pageFetch } from "../src/browser.js";
import { call } from "../src/execute.js";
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
  bodyFile?: string;
  credentials: "include" | "omit";
  left: number;
  gotoTimeoutMs: number;
  stream: { idle: number; max: number; cap: number };
  markerStart: string;
  markerEnd: string;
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

function parseOpts(args: string[]): HopOpts {
  const code = args[args.indexOf("--code") + 1]!;
  const m = /^const OPTS = (.*);$/m.exec(code);
  assert.ok(m, "script carries OPTS");
  return JSON.parse(m[1]!) as HopOpts;
}

function stub(handler: (args: string[]) => BrowseCliResult | Promise<BrowseCliResult>) {
  const calls: string[][] = [];
  const cli: BrowseCli = async (_binary, args) => {
    calls.push(args);
    return handler(args);
  };
  return { cli, calls };
}

async function withSandbox(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-browse-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withBrowseEnv(fn: () => Promise<void>): Promise<void> {
  const before = {
    browse: process.env.API_ANYTHING_BROWSE,
    cdp: process.env.API_ANYTHING_CDP,
    sessions: process.env.API_ANYTHING_CDP_SESSIONS,
  };
  process.env.API_ANYTHING_BROWSE = "1";
  delete process.env.API_ANYTHING_CDP;
  delete process.env.API_ANYTHING_CDP_SESSIONS;
  try {
    await fn();
  } finally {
    if (before.browse === undefined) delete process.env.API_ANYTHING_BROWSE;
    else process.env.API_ANYTHING_BROWSE = before.browse;
    if (before.cdp === undefined) delete process.env.API_ANYTHING_CDP;
    else process.env.API_ANYTHING_CDP = before.cdp;
    if (before.sessions === undefined) delete process.env.API_ANYTHING_CDP_SESSIONS;
    else process.env.API_ANYTHING_CDP_SESSIONS = before.sessions;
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
  assert.equal(browseRefusal({ API_ANYTHING_BROWSE: "1" }), undefined);
  // Coexistence: the bridge setting and a DevTools endpoint no longer refuse each other.
  assert.equal(browseRefusal({ API_ANYTHING_BROWSE: "1", API_ANYTHING_CDP: "chrome" }), undefined);
  assert.equal(browseRefusal({ API_ANYTHING_CDP: "chrome" }), undefined);
});

test("browse mode refuses non-own page fetches and lets an attached browser handle its own", async () => {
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

test("the generated hop script compiles and carries its markers", () => {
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
  });
  assert.doesNotThrow(() => new Function("page", "files", "network", `return (async () => {${script}})();`));
  assert.match(script, /__S__/);
  assert.match(script, /__E__/);
  assert.match(script, /redirect:\s*"manual"/);
});

test("a page fetch reads its response body from the relay sandbox and closes its tab", async () => {
  await withSandbox(async (dir) => {
    const bodyFile = "api-anything-browse-test.body";
    const responsePath = join(dir, bodyFile);
    const seen: HopOpts[] = [];
    const { cli, calls } = stub((args) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result('{"closed":[4242]}');
      const o = parseOpts(args);
      seen.push(o);
      writeFileSync(responsePath, "hello from the page", "utf8");
      return result(
        `tab: 4242\n\n${o.markerStart}${JSON.stringify({
          ok: true,
          meta: { status: 200, headers: { "content-type": "text/plain" }, url: o.url, ms: 4, bodyFile, filesDir: dir },
        })}${o.markerEnd}\n`,
      );
    });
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
    assert.equal(existsSync(responsePath), false);
    assert.equal(seen[0]!.origin, "http://127.0.0.1:9");
    assert.equal(seen[0]!.method, "GET");
    assert.deepEqual(seen[0]!.headers, { accept: "application/json", cookie: "sid=1" });
    assert.equal(seen[0]!.credentials, "include");
    assert.deepEqual(
      calls.map((a) => a[0]),
      ["status", "execute", "tabs"],
    );
    assert.equal(calls[1]!.includes("--tab"), false);
    assert.deepEqual(calls[2], ["tabs", "close", "--tab", "4242"]);
  });
});

test("a redirect is followed one hop at a time with its next request from the caller's policy", async () => {
  await withSandbox(async (dir) => {
    const bodyFile = "api-anything-browse-redirect.body";
    const responsePath = join(dir, bodyFile);
    const hops: HopOpts[] = [];
    const { cli, calls } = stub((args) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result('{"closed":[4242]}');
      const o = parseOpts(args);
      hops.push(o);
      if (hops.length === 1)
        return result(
          `tab: 4242\n\n${o.markerStart}${JSON.stringify({
            ok: true,
            opaque: true,
            redirects: [{ status: 302, location: "/next", headers: { location: "/next", "x-hop": "one" } }],
          })}${o.markerEnd}\n`,
        );
      writeFileSync(responsePath, "done", "utf8");
      return result(
        `tab: 4242\n\n${o.markerStart}${JSON.stringify({
          ok: true,
          meta: { status: 200, headers: { "content-type": "text/plain" }, url: o.url, ms: 2, bodyFile, filesDir: dir },
        })}${o.markerEnd}\n`,
      );
    });
    const asked: { from: string; status: number; location: string; taken: number }[] = [];
    const r = await fetchViaBrowse(
      {
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/redirect",
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "small",
        timeoutMs: 5000,
        redirect: (from, status, location, taken) => {
          asked.push({ from: from.url, status, location, taken });
          return { url: "http://127.0.0.1:9/next", method: "GET", headers: { "x-next": "1" } };
        },
      },
      cli,
    );
    assert.deepEqual(asked, [{ from: "http://127.0.0.1:9/redirect", status: 302, location: "/next", taken: 0 }]);
    assert.equal(hops.length, 2);
    assert.equal(hops[0]!.body, "small");
    assert.equal(hops[1]!.url, "http://127.0.0.1:9/next");
    assert.equal(hops[1]!.method, "GET");
    assert.deepEqual(hops[1]!.headers, { "x-next": "1" });
    assert.equal(hops[1]!.body, undefined);
    assert.equal(r.status, 200);
    assert.equal(r.body, "done");
    assert.equal(r.redirected, true);
    assert.equal(calls.filter((a) => a[0] === "tabs").length, 1);
    assert.equal(existsSync(responsePath), false);
  });
});

test("without a redirect policy the redirect itself is the answer", async () => {
  const { cli } = stub((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(args);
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
      why: /redacted its Location header/,
    },
  ];
  for (const c of cases) {
    const { cli } = stub((args) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result('{"closed":[4242]}');
      const o = parseOpts(args);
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

test("a large request body travels through a temporary relay file that is removed afterwards", async () => {
  await withSandbox(async (dir) => {
    const body = "x".repeat(5000);
    const bodyFile = "api-anything-browse-request-test.body";
    const responsePath = join(dir, bodyFile);
    let seen: HopOpts | undefined;
    let fromFile: string | undefined;
    const { cli } = stub(async (args) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result('{"closed":[4242]}');
      const o = parseOpts(args);
      seen = o;
      if (o.bodyFile) fromFile = await readFile(join(tmpdir(), o.bodyFile), "utf8");
      writeFileSync(responsePath, "ok", "utf8");
      return result(
        `tab: 4242\n\n${o.markerStart}${JSON.stringify({
          ok: true,
          meta: { status: 200, headers: {}, url: o.url, ms: 1, bodyFile, filesDir: dir },
        })}${o.markerEnd}\n`,
      );
    });
    const r = await fetchViaBrowse(
      {
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/upload",
        method: "POST",
        headers: { "content-type": "text/plain" },
        body,
        timeoutMs: 5000,
      },
      cli,
    );
    assert.equal(r.status, 200);
    assert.ok(seen?.bodyFile);
    assert.equal(seen.body, undefined);
    assert.equal(seen.bodyBase64, undefined);
    assert.equal(fromFile, body);
    assert.equal(existsSync(join(tmpdir(), seen.bodyFile)), false);
  });
});

test("setup, relay and execute failures say what happened and still close a tab that was opened", async () => {
  const run = (handler: (args: string[]) => BrowseCliResult, timeoutMs = 5000) => {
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
  assert.deepEqual(failed.calls.at(-1), ["tabs", "close", "--tab", "777"]);

  const fetchFailed = run((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(args);
    return result(
      `tab: 4242\n\n${o.markerStart}${JSON.stringify({ ok: false, phase: "fetch", error: "Failed to fetch" })}${o.markerEnd}\n`,
    );
  });
  await assert.rejects(fetchFailed.promise, /the page's fetch failed through OpenCode Browse: Failed to fetch/);

  const timedOut = run((args) => {
    if (args[0] === "status") return OK_STATUS;
    return result("", 0, "", true);
  }, 2000);
  await assert.rejects(timedOut.promise, /no response within 2000 ms/);

  const captureRefused = run((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(args);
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

test("a truncated event stream and an unexpected body file name are reported", async () => {
  const truncated = stub((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(args);
    return result(
      `tab: 4242\n\n${o.markerStart}${JSON.stringify({
        ok: true,
        meta: {
          status: 200,
          headers: { "content-type": "text/event-stream" },
          url: o.url,
          cut: "idle",
          ms: 4000,
          bodyFile: "x",
          filesDir: tmpdir(),
        },
      })}${o.markerEnd}\n`,
    );
  });
  await assert.rejects(
    fetchViaBrowse(
      { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/events", method: "GET", headers: {}, timeoutMs: 5000 },
      truncated.cli,
    ),
    /unexpected response body file name/,
  );

  await withSandbox(async (dir) => {
    const bodyFile = "api-anything-browse-stream.body";
    writeFileSync(join(dir, bodyFile), "data: one\n\n", "utf8");
    const link = stub((args) => {
      if (args[0] === "status") return OK_STATUS;
      if (args[0] === "tabs") return result('{"closed":[4242]}');
      const o = parseOpts(args);
      return result(
        `tab: 4242\n\n${o.markerStart}${JSON.stringify({
          ok: true,
          meta: {
            status: 200,
            headers: { "content-type": "text/event-stream" },
            url: o.url,
            cut: "idle",
            ms: 4000,
            bodyFile,
            filesDir: dir,
          },
        })}${o.markerEnd}\n`,
      );
    });
    const r = await fetchViaBrowse(
      { origin: "http://127.0.0.1:9", url: "http://127.0.0.1:9/events", method: "GET", headers: {}, timeoutMs: 5000 },
      link.cli,
    );
    assert.equal(r.status, 200);
    assert.equal(r.body, "data: one\n\n");
    assert.match(r.truncated ?? "", /no event for 3 s/);
  });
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
      // a pulled spec must be https-only, so this one is not against the localhost fixture; the refusal
      // comes before any request is built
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

test("a large request body's temporary relay file is removed when the CLI fails after opening a tab", async () => {
  const body = "x".repeat(5000);
  let requestFile: string | undefined;
  const { cli, calls } = stub((args) => {
    if (args[0] === "status") return OK_STATUS;
    if (args[0] === "tabs") return result('{"closed":[4242]}');
    const o = parseOpts(args);
    requestFile = o.bodyFile;
    return result("tab: 4242\n\n", 1, "Error: execute crashed\n");
  });
  await assert.rejects(
    fetchViaBrowse(
      {
        origin: "http://127.0.0.1:9",
        url: "http://127.0.0.1:9/upload",
        method: "POST",
        headers: { "content-type": "text/plain" },
        body,
        timeoutMs: 5000,
      },
      cli,
    ),
    /execute crashed/,
  );
  assert.ok(requestFile, "the body went through a relay temp file");
  assert.equal(existsSync(join(tmpdir(), requestFile)), false);
  assert.deepEqual(calls.at(-1), ["tabs", "close", "--tab", "4242"]);
});

const stubSkip = process.platform === "win32" ? "a #! stub cannot be spawned directly on Windows" : false;

test("a bridge-answered call says so, even with an attached CDP setting that would not answer", {
  skip: stubSkip,
}, async () => {
  const fx = await startFixture();
  const dir = mkdtempSync(join(tmpdir(), "api-anything-browse-bin-"));
  const saved = {
    browse: process.env.API_ANYTHING_BROWSE,
    bin: process.env.API_ANYTHING_BROWSE_BIN,
    cdp: process.env.API_ANYTHING_CDP,
    sessions: process.env.API_ANYTHING_CDP_SESSIONS,
  };
  try {
    const bodyFile = "api-anything-browse-test.body";
    const script = join(dir, "browse-stub.mjs");
    writeFileSync(
      script,
      [
        "#!/usr/bin/env node",
        "import { writeFileSync } from 'node:fs';",
        "const args = process.argv.slice(2);",
        "const out = (s) => process.stdout.write(s);",
        "if (args[0] === 'status') {",
        "  out(JSON.stringify({ connected: true, pairingState: 'connected', extension: { connected: true } }));",
        "} else if (args[0] === 'tabs') {",
        "  out('{\"closed\":[4242]}');",
        "} else {",
        "  const code = args[args.indexOf('--code') + 1];",
        "  const opts = JSON.parse(/^const OPTS = (.*);$/m.exec(code)[1]);",
        "  const start = JSON.parse(/^const START = (.*);$/m.exec(code)[1]);",
        "  const end = JSON.parse(/^const END = (.*);$/m.exec(code)[1]);",
        "  const r = await fetch(opts.url, { method: opts.method, headers: opts.headers });",
        "  const text = await r.text();",
        "  const headers = {};",
        "  r.headers.forEach((v, k) => { headers[k] = v; });",
        `  const bodyPath = ${JSON.stringify(join(dir, bodyFile))};`,
        "  writeFileSync(bodyPath, text);",
        "  out('tab: 4242\\n\\n' + start + JSON.stringify({",
        "    ok: true,",
        `    meta: { status: r.status, headers, url: opts.url, ms: 1, bodyFile: ${JSON.stringify(bodyFile)}, filesDir: ${JSON.stringify(dir)} },`,
        "  }) + end + '\\n');",
        "}",
      ].join("\n"),
      "utf8",
    );
    chmodSync(script, 0o755);
    saveSite(
      parseSite({
        name: "own",
        baseUrl: fx.url,
        operations: [readOp(fx.url, "kept", "/api/kept")],
      }),
    );
    process.env.API_ANYTHING_BROWSE = "1";
    process.env.API_ANYTHING_BROWSE_BIN = script;
    process.env.API_ANYTHING_CDP = "http://127.0.0.1:9";
    delete process.env.API_ANYTHING_CDP_SESSIONS;
    const sent = fx.calls.length;
    const r = await call("own", "kept", {});
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.equal(r.bridge, true);
    assert.equal(fx.calls.length - sent, 1);
    assert.equal(existsSync(join(dir, bodyFile)), false);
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
