/**
 * API_ANYTHING_CDP_SESSIONS=user: the user's own specs run in the attached browser's own context, in
 * tabs api-anything opens there, with the sign-ins that browser holds. The browser here is started by
 * the test with a profile of its own and stands in for the user's Chrome: their tab, its dialogs,
 * their cookies and their service worker must come through as they were, and someone else's spec
 * must never reach any of it. And API_ANYTHING_CDP=chrome: the endpoint Chrome opened itself, found
 * from a DevToolsActivePort file the test writes.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { type AddressInfo, createServer as tcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  AttachError,
  askWindow,
  attachEndpoint,
  attachLock,
  chromeUserDataDir,
  learnAgain,
  sessionsRefusal,
  userSessions,
} from "../src/attach.js";
import {
  addCookiesToProfile,
  browserAvailable,
  browserChoice,
  clearProfileSite,
  closeBrowser,
  pageFetch,
  runTrigger,
} from "../src/browser.js";
import { call } from "../src/execute.js";
import { addOperation, capturePage, profileDir, runOpTrigger } from "../src/heal.js";
import { learnSite } from "../src/learnsite.js";
import { claim, lockPath } from "../src/lock.js";
import { logout, windowLogin } from "../src/login.js";
import { createServer } from "../src/mcp.js";
import { loadSession } from "../src/session.js";
import { OperationSchema, parseSite } from "../src/spec.js";
import { cooling, saveSite } from "../src/store.js";
import { coolStep, wallStep } from "../src/wall.js";
import { pass, unsolved } from "./fixture/clock.js";
import { type Fixture, startFixture } from "./fixture/server.js";
import {
  freePort,
  sleep,
  startUserBrowser,
  stopUserBrowser,
  type UserBrowser,
  type UserTab,
  userTab,
  userTabs,
} from "./fixture/user-browser.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-attach-user-"));
process.env.API_ANYTHING_HOME = HOME;
// before API_ANYTHING_CDP is set: the browser to start for the "user"
const BIN = browserChoice()?.bin;
const fast = { minIntervalMs: 0 };
/** where Chrome's default user data directory is looked for, by the variable that moves it on this OS */
const CHROME_HOME =
  process.platform === "win32" ? "LOCALAPPDATA" : process.platform === "darwin" ? "HOME" : "CHROME_CONFIG_HOME";
const SETTINGS = ["API_ANYTHING_CDP", "API_ANYTHING_CDP_SESSIONS", CHROME_HOME] as const;
const saved = SETTINGS.map((n) => [n, process.env[n]] as const);
const restore = () => {
  for (const [n, v] of saved)
    if (v === undefined) delete process.env[n];
    else process.env[n] = v;
};
after(() => {
  restore();
  rmSync(HOME, { recursive: true, force: true, maxRetries: 10 });
});

/** A directory that stands in for Chrome's default user data directory: what API_ANYTHING_CDP=chrome reads. */
function fakeChrome(o: { port?: string; path?: string; running?: boolean } = {}): string {
  process.env[CHROME_HOME] = mkdtempSync(join(tmpdir(), "api-anything-chrome-"));
  const dir = chromeUserDataDir();
  mkdirSync(dir, { recursive: true });
  // a running Chrome's singleton lock: a symlink to nothing (a lock file on Windows)
  if (o.running !== false)
    if (process.platform === "win32") writeFileSync(join(dir, "lockfile"), "");
    else symlinkSync("this-host-4242", join(dir, "SingletonLock"));
  if (o.port !== undefined)
    writeFileSync(join(dir, "DevToolsActivePort"), o.path === undefined ? o.port : `${o.port}\n${o.path}`);
  return dir;
}

const read = (base: string, name: string, path: string, minTier: 1 | 2 | 3, trigger = path, steps?: unknown[]) =>
  OperationSchema.parse({
    name,
    readOnly: true,
    minTier,
    trigger: { url: `${base}${trigger}`, ...(steps ? { steps } : {}) },
    match: { method: "GET", path: path.split("?")[0] },
    request: { method: "GET", url: `${base}${path}`, headers: {} },
    slots: [],
    volatile: [],
    params: [],
    response: { format: "json" },
  });

describe("the settings are refused before anything connects", () => {
  let fx: Fixture;
  before(async () => (fx = await startFixture()));
  after(async () => {
    restore();
    await closeBrowser();
    await fx.close();
  });
  const fetchOnce = () =>
    pageFetch({
      origin: fx.url,
      url: `${fx.url}/list`,
      method: "GET",
      headers: {},
      profileDir: profileDir(),
      own: true,
    });
  /** A browser tier is refused as AttachError, with a step to take, and a call says so having sent nothing. */
  const refused = async (what: string, why: RegExp, next: RegExp) => {
    await assert.rejects(fetchOnce(), (e: Error) => {
      assert.ok(e instanceof AttachError, `${what}: ${e.name}: ${e.message}`);
      assert.match(e.message, why, what);
      assert.match(e.next, next, what);
      return true;
    });
    saveSite(parseSite({ name: "refused", baseUrl: fx.url, operations: [read(fx.url, "who", "/api/mine?name=x", 2)] }));
    const sent = fx.calls.length;
    const r = await call("refused", "who", {}, fast);
    assert.deepEqual([r.ok, r.class], [false, "error"], `${what}: ${JSON.stringify(r)}`);
    assert.match(r.reason ?? "", why, what);
    assert.match(r.next ?? "", next, what);
    assert.equal(fx.calls.length, sent, `${what}: nothing was sent to the site`);
  };

  test("API_ANYTHING_CDP_SESSIONS: unset and guest change nothing; any other value, or user with no browser to attach to, is refused", async () => {
    delete process.env.API_ANYTHING_CDP;
    for (const v of [undefined, "guest", " GUEST "]) {
      if (v === undefined) delete process.env.API_ANYTHING_CDP_SESSIONS;
      else process.env.API_ANYTHING_CDP_SESSIONS = v;
      assert.equal(sessionsRefusal(), undefined, String(v));
      assert.equal(userSessions(), false);
    }
    process.env.API_ANYTHING_CDP = "http://127.0.0.1:9";
    assert.equal(userSessions(), false, "attached with no sessions setting is a guest");
    process.env.API_ANYTHING_CDP_SESSIONS = "user";
    assert.equal(userSessions(), true);
    assert.equal(sessionsRefusal(), undefined);
    for (const v of ["mine", "1", "true", "user,guest"]) {
      process.env.API_ANYTHING_CDP_SESSIONS = v;
      assert.equal(userSessions(), false, v);
      await refused(
        `API_ANYTHING_CDP_SESSIONS=${v}`,
        /API_ANYTHING_CDP_SESSIONS is neither user nor guest/,
        /user .* or guest/,
      );
    }
    delete process.env.API_ANYTHING_CDP;
    process.env.API_ANYTHING_CDP_SESSIONS = "user";
    assert.equal(browserAvailable(), true, "the browser tiers say what is wrong instead of being skipped");
    await refused("user without API_ANYTHING_CDP", /needs a browser to attach to/, /API_ANYTHING_CDP=chrome/);
  });

  test("Chrome's default user data directory, per OS", () => {
    assert.equal(chromeUserDataDir({}, "darwin", "/Users/ann"), "/Users/ann/Library/Application Support/Google/Chrome");
    assert.equal(chromeUserDataDir({}, "linux", "/home/ann"), "/home/ann/.config/google-chrome");
    assert.equal(chromeUserDataDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/ann"), "/x/google-chrome");
    assert.equal(
      chromeUserDataDir({ XDG_CONFIG_HOME: "/x", CHROME_CONFIG_HOME: "/c" }, "linux", "/home/ann"),
      "/c/google-chrome",
    );
    assert.equal(
      chromeUserDataDir({ LOCALAPPDATA: "C:\\Users\\ann\\AppData\\Local" }, "win32", "C:\\Users\\ann"),
      "C:\\Users\\ann\\AppData\\Local\\Google\\Chrome\\User Data",
    );
    assert.equal(
      chromeUserDataDir({}, "win32", "C:\\Users\\ann"),
      "C:\\Users\\ann\\AppData\\Local\\Google\\Chrome\\User Data",
    );
  });

  test("API_ANYTHING_CDP=chrome reads the port and the browser's socket path from DevToolsActivePort, asks no HTTP endpoint, and names 127.0.0.1 only", async () => {
    let asked = 0;
    const http = httpServer((_req, res) => {
      asked++;
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    const { port } = http.address() as AddressInfo;
    try {
      process.env.API_ANYTHING_CDP = "chrome";
      delete process.env.API_ANYTHING_CDP_SESSIONS;
      fakeChrome({ port: String(port), path: "/devtools/browser/0f6e-11" });
      assert.equal(await attachEndpoint(), `ws://127.0.0.1:${port}/devtools/browser/0f6e-11`);
      process.env.API_ANYTHING_CDP = " Chrome ";
      assert.equal(await attachEndpoint(), `ws://127.0.0.1:${port}/devtools/browser/0f6e-11`);
      assert.equal(asked, 0, "the endpoint Chrome opens itself serves no /json/version: none was asked");
      process.env.API_ANYTHING_CDP = "chrome";
      // whatever else the file holds leads nowhere: no other host, no other target
      for (const [p, path] of [
        ["9222@evil.example", "/devtools/browser/x"],
        ["evil.example:9222", "/devtools/browser/x"],
        ["9222", "//evil.example/devtools/browser/x"],
        ["9222", "/devtools/browser/x@evil.example/y"],
        ["9222", "/devtools/page/x"],
        ["9222", "ws://10.0.0.1:9222/devtools/browser/x"],
        ["0", "/devtools/browser/x"],
        ["99999", "/devtools/browser/x"],
        ["9222", undefined],
        ["", undefined],
      ] as const) {
        fakeChrome({ port: p, path });
        await assert.rejects(attachEndpoint(), (e: Error) => {
          assert.ok(e instanceof AttachError, `${p} ${path}: ${e.message}`);
          assert.match(e.message, /does not hold a port and a browser socket path/);
          assert.match(e.next, /chrome:\/\/inspect\/#remote-debugging/);
          return true;
        });
      }
    } finally {
      await new Promise((r) => http.close(r));
    }
  });

  test("Chrome not running, no DevToolsActivePort, and remote debugging turned off each say the step to take", async () => {
    process.env.API_ANYTHING_CDP = "chrome";
    process.env.API_ANYTHING_CDP_SESSIONS = "user";
    const turnOn = /chrome:\/\/inspect\/#remote-debugging.*Allow remote debugging for this browser instance/;
    fakeChrome({ running: false });
    await refused("no Chrome running", /Chrome is not running/, /start Chrome, then open chrome:\/\/inspect/);
    // a user data directory that is not there at all
    rmSync(chromeUserDataDir(), { recursive: true, force: true });
    await refused("no user data directory", /Chrome is not running/, /start Chrome/);
    fakeChrome();
    await refused(
      "Chrome running, no DevToolsActivePort",
      /remote debugging is not turned on in Chrome: it is running/,
      turnOn,
    );
    // the file a Chrome left behind: nothing listens at its port
    const gone = String(await freePort());
    fakeChrome({ port: gone, path: "/devtools/browser/left-behind" });
    await refused("debugging turned off since", /remote debugging is not turned on in Chrome: nothing listens/, turnOn);
    fakeChrome({ port: gone, path: "/devtools/browser/left-behind", running: false });
    await refused("Chrome quit since", /Chrome is not running: nothing listens/, /start Chrome/);
  });

  test("the user declining Chrome's prompt is refused with the step to take", async () => {
    process.env.API_ANYTHING_CDP = "chrome";
    process.env.API_ANYTHING_CDP_SESSIONS = "user";
    // a Chrome whose user said no: the socket is closed, or answered with a refusal, before it opens
    const closes = tcpServer((s) => s.destroy());
    const refuses = httpServer();
    refuses.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"));
    for (const server of [closes, refuses]) {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const { port } = server.address() as AddressInfo;
      try {
        fakeChrome({ port: String(port), path: "/devtools/browser/asks-first" });
        await refused(
          "declined",
          /Chrome did not allow the connection to 127\.0\.0\.1:\d+/,
          /choose Allow in its prompt/,
        );
        const lock = await claim(attachLock(`127.0.0.1:${port}`), 0);
        assert.ok(lock, "a refused connection holds no lock");
        lock();
        rmSync(lockPath(attachLock(`127.0.0.1:${port}`)), { force: true });
      } finally {
        await new Promise((r) => server.close(r));
      }
    }
  });

  test("the hints name the user's own tab where a window would be, and keep the window for someone else's spec", () => {
    const op = read("https://example.com", "data", "/api/data", 2);
    const pulled = { from: "https://registry.example/v1/sites/s", sha256: "0".repeat(64) };
    process.env.API_ANYTHING_CDP = "http://127.0.0.1:9";
    delete process.env.API_ANYTHING_CDP_SESSIONS;
    const guest = wallStep("s", op, undefined, { kind: "challenge" })!;
    assert.match(guest.next, /api-anything login s --window \(a new window of the browser the user runs/);
    assert.match(askWindow("s"), /^ask the user to run api-anything login s --window \(a new window/);
    assert.match(learnAgain("capture again", "a capture", "s", "op", true), /api-anything add s op/);

    process.env.API_ANYTHING_CDP_SESSIONS = "user";
    for (const kind of ["challenge", "consent", "refused"] as const) {
      const own = wallStep("s", op, undefined, { kind })!;
      assert.match(own.next, /in a tab of their own in the browser api-anything is attached to/, kind);
      assert.match(
        own.next,
        /api-anything login s --window, which opens no window in this mode and ends the wait/,
        kind,
      );
      assert.doesNotMatch(own.next, /a new window of the browser/, kind);
      assert.deepEqual([own.nextCall, own.retry], [{ action: "login", mode: "window" }, "after_fix"], kind);
    }
    assert.match(coolStep("s", op, undefined).next, /in a tab of their own.*opens no window in this mode/);
    // someone else's spec never runs in the user's context: its step is api-anything's own browser, as before
    const theirs = wallStep("s", op, pulled, { kind: "challenge" })!;
    assert.match(theirs.next, /pulled from the catalog.*unset API_ANYTHING_CDP and run api-anything login s --window/);
    assert.deepEqual(theirs.nextCall, { action: "report" });
    // an op an agent learned over MCP keeps api-anything's own context, where neither the user's tab nor a window reaches it
    const agents = wallStep("s", { ...op, publicOnly: true as const }, undefined, { kind: "challenge" })!;
    assert.match(
      agents.next,
      /learned by an agent over MCP.*unset API_ANYTHING_CDP_SESSIONS and run api-anything login s --window/,
    );
    assert.deepEqual(agents.nextCall, { action: "report" });
    assert.match(askWindow("s"), /^ask the user to open the page in a tab of their own/);
    assert.equal(learnAgain("capture again", "a capture", "s", "op", true), "capture again");
    assert.match(
      learnAgain("learn again", "learn_site", "s", "op"),
      /api-anything add s op .*learn_site's are signed out/,
    );
  });
});

describe("the user's own context of a running Chromium", { skip: !BIN && "no Chromium browser installed" }, () => {
  let fx: Fixture;
  let port: number;
  let user: UserBrowser | undefined;
  /** the tab the user had open before api-anything attached, and the user's own hold on it */
  let tab: { id: string; url: string };
  let me: UserTab;
  /** the user's sign-in to the site, in their own browser and nowhere else */
  let SESSION: string;
  const OTHER = "other_site";
  const cookieOf = (c: { headers: Fixture["calls"][number]["headers"] }) => String(c.headers.cookie ?? "");
  /** every cookie of the user's browser, as the browser itself lists them */
  const theirCookies = async () =>
    (((await me.send("Storage.getCookies")).result?.cookies ?? []) as { name: string; value: string; domain: string }[])
      .map((c) => `${c.name}=${c.value}@${c.domain}`)
      .sort();
  const whoami = (site = "mine") => call(site, "who", {}, fast);

  before(async () => {
    fx = await startFixture();
    port = await freePort();
    user = await startUserBrowser(BIN!, port, `${fx.url}/list`);
    [tab] = await userTabs(port);
    me = await userTab(port, tab.id);
    await me.send("Page.enable");
    SESSION = fx.mintSession();
    await me.send("Network.setCookie", { name: "session", value: SESSION, url: fx.url, httpOnly: true });
    // a sign-in to another site, which no run on this one may read
    await me.send("Network.setCookie", {
      name: OTHER,
      value: "not-this-sites",
      url: `http://localhost:${new URL(fx.url).port}`,
    });
    process.env.API_ANYTHING_CDP = `http://127.0.0.1:${port}`;
    process.env.API_ANYTHING_CDP_SESSIONS = "user";
    saveSite(parseSite({ name: "mine", baseUrl: fx.url, operations: [read(fx.url, "who", "/api/mine?name=x", 2)] }));
  });
  after(async () => {
    await closeBrowser();
    restore();
    me?.close();
    await stopUserBrowser(user);
    await fx.close();
    rmSync(lockPath(attachLock(`127.0.0.1:${port}`)), { force: true });
  });

  test("a signed-in read answers at tier 2 with the browser's own session and no jar, in a tab of api-anything's that it closes", async () => {
    const r = await whoami();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.deepEqual(Object.keys(r.data as object), [SESSION], "the answer is the signed-in user's");
    assert.deepEqual(loadSession("mine").cookies, [], "nothing was imported, and a tier-2 call copies nothing");
    const open = await userTabs(port);
    assert.ok(
      open.some((t) => t.id === tab.id && t.url === tab.url),
      "the user's tab is where it was",
    );
    assert.equal(open.length, 2, "api-anything's own tab is beside it while it is in use");
    assert.equal(
      (await claim(attachLock(`127.0.0.1:${port}`), 0)) ?? "held",
      "held",
      "one process at a time, as attached",
    );
    // the idle close comes 3 s after the last use, and takes api-anything's tab only
    pass(3500);
    for (const end = performance.now() + 5000; (await userTabs(port)).length > 1 && performance.now() < end; )
      await sleep(50);
    assert.deepEqual(await userTabs(port), [tab]);
    assert.equal(user!.proc.exitCode, null, "the browser is still running");
  });

  test("the user's tab, a dialog it shows and their cookies come through a tier-2 call and a trigger run untouched", async () => {
    const theirs = await theirCookies();
    assert.ok(theirs.some((c) => c.startsWith(`session=${SESSION}@`)) && theirs.some((c) => c.startsWith(`${OTHER}=`)));
    assert.equal((await whoami()).ok, true, "attached");
    // the user's own page asks them something while api-anything works in the same browser
    await me.send("Runtime.evaluate", {
      expression: "void setTimeout(() => { window.answered = confirm('yours to answer?') }, 0)",
    });
    await sleep(300);
    let answered: Awaited<ReturnType<UserTab["send"]>>;
    try {
      assert.equal((await whoami()).ok, true);
      const run = await runTrigger({ url: `${fx.url}/u/alice`, profileDir: profileDir(), own: true });
      assert.ok(run.exchanges.some((e) => e.request.url.includes("/UserByName?") && e.response?.status === 200));
      assert.deepEqual(
        [...new Set(run.cookies.map((c) => c.domain.replace(/^\./, "")))],
        ["127.0.0.1"],
        "the run read back the cookies of its own site and no other",
      );
      assert.ok(run.cookies.some((c) => c.name === "session" && c.value === SESSION));
      assert.ok(!run.cookies.some((c) => c.name === OTHER));
    } finally {
      // the dialog is still theirs: nothing answered it, and their answer is the one the page gets
      answered = await me.send("Page.handleJavaScriptDialog", { accept: true });
    }
    assert.equal(answered.error, undefined, "the dialog was still open");
    assert.equal(await me.value("window.answered"), true);
    await closeBrowser();
    assert.deepEqual(await userTabs(port), [tab], "their tab alone is open, at the page it was on");
    assert.deepEqual(await theirCookies(), theirs, "no cookie of theirs was cleared, changed or added to");
  });

  test("add learns in the user's context; its calls answer at tiers 1 and 3, and only the run's own site reaches the jar", async () => {
    const sent = fx.calls.length;
    const r = await addOperation({
      site: "fixture",
      op: "getUser",
      trigger: { url: `${fx.url}/u/{name}` },
      examples: [{ name: "alice" }, { name: "bob" }],
      response: { extract: "data.user", pick: ["name"] },
    });
    assert.equal(r.operation.minTier, 1, r.warnings.join("\n"));
    const learned = fx.calls.slice(sent).filter((c) => c.path.includes("/UserByName?"));
    assert.ok(
      learned.length >= 2 && learned.every((c) => cookieOf(c).includes(`session=${SESSION}`)),
      "the runs were signed in as the user is",
    );
    const jar = loadSession("fixture").cookies;
    assert.ok(
      jar.some((c) => c.name === "session" && c.value === SESSION),
      "the site's sign-in is copied, so tier 1 sends it",
    );
    assert.deepEqual(
      [...new Set(jar.map((c) => c.domain.replace(/^\./, "")))],
      ["127.0.0.1"],
      "and nothing of another site",
    );
    const one = await call("fixture", "getUser", { name: "carol" }, fast);
    assert.deepEqual([one.ok, one.tier], [true, 1], JSON.stringify(one));
    fx.setRequireSignature(true);
    try {
      const feed = await addOperation({
        site: "fixture",
        op: "feed",
        trigger: { url: `${fx.url}/feed` },
        examples: [{}],
        match: { path: "/api/signed/feed" },
      });
      assert.equal(feed.operation.minTier, 3, feed.warnings.join("\n"));
      const three = await call("fixture", "feed", {}, fast);
      assert.deepEqual([three.ok, three.tier], [true, 3], JSON.stringify(three));
    } finally {
      fx.setRequireSignature(false);
    }
    await closeBrowser();
    assert.deepEqual(await userTabs(port), [tab]);
  });

  test("a call over plain HTTP gets the site's sign-in from the browser when it needs one: a read that answers auth, a write learned signed in", async () => {
    saveSite(
      parseSite({
        name: "plain",
        baseUrl: fx.url,
        loginCookies: ["session"],
        operations: [
          { ...read(fx.url, "secret", "/private", 1), response: { format: "json", extract: "data" } },
          {
            name: "order",
            readOnly: false,
            learnedLoggedIn: true,
            minTier: 1,
            trigger: { url: `${fx.url}/shop/kettle` },
            match: { method: "POST", path: "/api/order" },
            request: {
              method: "POST",
              url: `${fx.url}/api/order`,
              headers: { "content-type": "application/json" },
              body: '{"item":"kettle"}',
            },
            slots: [],
            volatile: [],
            params: [],
            response: { format: "json", extract: "order" },
          },
        ],
      }),
    );
    assert.deepEqual(loadSession("plain").cookies, [], "nothing was ever imported");
    const sent = fx.calls.length;
    const w = await call("plain", "order", {}, { ...fast, allowWrites: true });
    assert.deepEqual([w.ok, w.tier, w.write], [true, 1, "accepted"], JSON.stringify(w));
    const orders = fx.calls.slice(sent).filter((c) => c.path === "/api/order");
    assert.equal(orders.length, 1, "sent once");
    assert.ok(cookieOf(orders[0]!).includes(`session=${SESSION}`), "signed in as the user's browser is");
    await logout("plain");
    const r = await call("plain", "secret", {}, fast);
    assert.deepEqual([r.ok, r.tier, r.data], [true, 1, { secret: "only for you" }], JSON.stringify(r));
    const jar = loadSession("plain").cookies;
    assert.ok(jar.some((c) => c.name === "session" && c.value === SESSION));
    assert.deepEqual(
      [...new Set(jar.map((c) => c.domain.replace(/^\./, "")))],
      ["127.0.0.1"],
      "this site's cookies and no other's",
    );
    await closeBrowser();
    assert.deepEqual(await userTabs(port), [tab]);
  });

  test("someone else's spec, a bare call and learn_site run in api-anything's own context and send none of the user's cookies", async () => {
    // the user's own call leaves a page of the site open in their context
    assert.deepEqual(Object.keys((await whoami()).data as object), [SESSION]);
    const sent = fx.calls.length;
    const stranger = (o: { credentials?: "omit" } = {}) =>
      pageFetch({
        origin: fx.url,
        url: `${fx.url}/api/mine?name=stranger`,
        method: "GET",
        headers: {},
        profileDir: profileDir(),
        ...o,
      });
    // as a call of a spec with a `shared` record fetches: no jar, and not the user's context
    assert.deepEqual(Object.keys(JSON.parse((await stranger()).body)), ["guest"]);
    assert.deepEqual(Object.keys(JSON.parse((await stranger({ credentials: "omit" })).body)), ["guest"], "a bare call");
    // its trigger run, as `runOpTrigger` starts one for a spec with a `shared` record (a pulled spec is
    // https-only, so none can be saved against this fixture): not the user's own, so not their context
    const theirs = await runTrigger({ url: `${fx.url}/u/alice`, profileDir: profileDir() });
    assert.ok(theirs.exchanges.some((e) => e.request.url.includes("/UserByName?") && e.response?.status === 200));
    assert.ok(!theirs.cookies.some((c) => c.name === "session"), "its run read none of the user's cookies back");
    // an op an agent learned over MCP is in the user's own site, and its page was not the user's choice
    const agents = { ...read(fx.url, "user", "/api/graphql/x/UserByName", 3, "/u/alice"), publicOnly: true as const };
    const steered = await runOpTrigger("mine", agents, {});
    assert.ok(steered.capture.exchanges.some((e) => e.request.url.includes("/UserByName?")));
    assert.ok(!steered.capture.cookies.some((c) => c.name === "session"), "nor did a run of an agent-learned op");
    const learned = await learnSite(
      {
        site: "learned",
        trigger: `${fx.url}/u/{name}`,
        args: { name: "alice" },
        args2: { name: "bob" },
        args3: { name: "carol" },
      },
      fast,
    );
    const runs = fx.calls.slice(sent).filter((c) => c.path.includes("/UserByName?"));
    assert.ok(runs.length >= 2, `learn_site ran its pages: ${JSON.stringify(learned).slice(0, 300)}`);
    for (const c of fx.calls.slice(sent))
      assert.ok(!cookieOf(c).includes("session="), `${c.method} ${c.path} carried the user's sign-in: ${cookieOf(c)}`);
    // and the user's own call still runs where they are signed in
    assert.deepEqual(Object.keys((await whoami()).data as object), [SESSION]);
    await closeBrowser();
    assert.deepEqual(await userTabs(port), [tab]);
  });

  test("api-anything's own profile is never opened, and nothing is put into or cleared from the user's browser", async () => {
    const theirs = await theirCookies();
    const cookie = {
      name: "a",
      value: "b",
      domain: "127.0.0.1",
      path: "/",
      expires: -1,
      httpOnly: false,
      secure: false,
    };
    await assert.rejects(addCookiesToProfile([cookie], profileDir()), AttachError);
    await assert.rejects(clearProfileSite("127.0.0.1", profileDir()), AttachError);
    assert.ok(loadSession("fixture").cookies.length > 0, "the jar the earlier runs filled");
    const out = await logout("fixture");
    assert.equal(out.session, true, "the jar is removed");
    assert.notEqual(out.profile, "cleared");
    assert.match(out.browser ?? "", /keeps its own sign-in .*sign out of fixture in that browser/);
    assert.deepEqual(await theirCookies(), theirs, "logout left the browser alone");
    assert.deepEqual(
      Object.keys((await whoami()).data as object),
      [SESSION],
      "and a call there is signed in as before",
    );
    await closeBrowser();
  });

  test("login --window has nothing to open: the answer says where the user signs in, over MCP too", async () => {
    await assert.rejects(windowLogin("mine", fx.url, { waitForEnter: false }), (e: Error) => {
      assert.ok(e instanceof AttachError, e.message);
      assert.match(e.message, /no window was opened/);
      return true;
    });
    const client = new Client({ name: "agent", version: "0" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await createServer({ waitMs: 120_000 }).connect(x);
    await client.connect(y);
    try {
      const said = await client.callTool({ name: "login", arguments: { site: "mine", mode: "window" } });
      const r = JSON.parse((said.content as { text: string }[])[0]!.text);
      assert.deepEqual([r.ok, r.opened, r.site], [true, false, "mine"], JSON.stringify(r));
      assert.match(r.reason, /no window was opened/);
      assert.match(r.next, /sign in to mine .*in that browser, in a tab of their own/);
    } finally {
      await client.close();
    }
    assert.deepEqual(await userTabs(port), [tab], "no window, no tab");
  });

  test("a write is never learned or sent through its page there, and a read's steps never click: refused with a next, nothing opened", async () => {
    const shop = `${fx.url}/shop/kettle`;
    const click = [{ action: "click" as const, selector: "#buy" }];
    const sent = fx.calls.length;
    const isRefused = (what: RegExp) => (e: Error) => {
      assert.ok(e instanceof AttachError, `${e.name}: ${e.message}`);
      assert.match(e.message, what);
      assert.match(e.message, /refused in the user's own context/);
      assert.match(e.next, /run it with API_ANYTHING_CDP_SESSIONS unset/);
      return true;
    };
    const write = isRefused(/learning or sending a write through its page/);
    await assert.rejects(
      addOperation({
        site: "shop",
        op: "buy",
        trigger: { url: `${fx.url}/shop/{item}`, steps: click },
        examples: [{ item: "kettle" }],
        write: true,
      }),
      write,
    );
    await assert.rejects(capturePage({ url: shop, steps: click, write: true, own: true }), write);
    // a write's own page sends its socket messages too: the socket guard is never needed where no write is learned
    await assert.rejects(capturePage({ url: shop, write: true, own: true }), write);
    const buy = OperationSchema.parse({
      name: "buy",
      readOnly: false,
      minTier: 3,
      trigger: { url: `${fx.url}/shop/{item}`, steps: click },
      match: { method: "POST", path: "/api/order" },
      request: {
        method: "POST",
        url: `${fx.url}/api/order`,
        headers: { "content-type": "application/json" },
        body: '{"item":"kettle"}',
      },
      slots: [],
      volatile: [],
      params: [{ name: "item", example: "kettle" }],
      response: { format: "json" },
    });
    // a tier-3 write, for real and as a heal or a token refresh would run it
    await assert.rejects(runOpTrigger("mine", buy, { item: "kettle" }), write);
    await assert.rejects(runOpTrigger("mine", buy, { item: "kettle" }, { intercept: true }), write);
    saveSite(parseSite({ name: "shop3", baseUrl: fx.url, operations: [buy] }));
    const r = await call("shop3", "buy", { item: "kettle" }, { ...fast, allowWrites: true });
    assert.deepEqual([r.ok, r.class], [false, "error"], JSON.stringify(r));
    assert.match(r.reason ?? "", /refused in the user's own context/);
    assert.match(r.next ?? "", /API_ANYTHING_CDP_SESSIONS unset/);
    assert.notEqual(r.write, "accepted");
    // a read whose steps act on the page
    await assert.rejects(
      capturePage({ url: shop, steps: click, own: true }),
      isRefused(/a read whose steps click, fill or press/),
    );
    assert.deepEqual(fx.calls.slice(sent), [], "no page was opened, so nothing reached the site");
    assert.deepEqual(await userTabs(port), [tab]);
    // writes stay gated at every entry point: without allowWrites nothing is tried at all
    const gated = await call("shop3", "buy", { item: "kettle" }, fast);
    assert.equal(gated.class, "refused", JSON.stringify(gated));
  });

  test("a read's guard is on api-anything's own tab: the page's write there is stopped, and the same page in the user's tab is not seen", async () => {
    const seen = () => fx.calls.filter((c) => c.path === "/api/visit/seen");
    const visit = read(fx.url, "visit", "/api/visit/data", 3, "/visit", [{ action: "wait", ms: 1500 }]);
    const run = runOpTrigger("mine", visit, {});
    await sleep(400);
    // the user opens the same page in their own tab while the run's guard is on
    await me.open(`${fx.url}/visit`, "seen");
    const title = await me.value("document.title");
    await me.open(tab.url);
    const r = await run;
    assert.equal(r.matched?.response?.status, 200, "the read answered in the user's context");
    assert.ok(
      r.capture.exchanges.some((e) => e.aborted && e.request.url.endsWith("/api/visit/seen")),
      "the run's own page tried to mark it seen, and was stopped",
    );
    assert.equal(seen().length, 1, "only the user's own tab marked it seen");
    assert.equal(title, "seen", "their page was neither stopped nor slowed into failing");
  });

  test("a tab the run's page opens is the run's to close, and the user's tab is not", async () => {
    await closeBrowser();
    const r = await runTrigger({ url: `${fx.url}/visit?popup=1`, profileDir: profileDir(), own: true });
    assert.ok(r.exchanges.some((e) => e.request.url.endsWith("/api/visit/data") && e.response?.status === 200));
    assert.deepEqual(await userTabs(port), [tab], "the run closed its page and the tab that page opened");
    await closeBrowser();
  });

  test("a service worker of the user's profile does not send a write for api-anything's page", async () => {
    const writes = () => fx.calls.filter((c) => c.path === "/api/sw-write");
    // the user's own visits registered the site's worker, and it relays for their page
    await me.open(`${fx.url}/sw/register`, "registered");
    await me.open(`${fx.url}/sw/page`, "from the worker");
    await me.open(tab.url);
    assert.equal(writes().length, 1, "in the user's own tab the worker answers the page, and sends its write");
    // api-anything's page asks for the same address: it goes past the worker, to the network
    const items = read(fx.url, "items", "/api/sw/items", 3, "/sw/page");
    const r = await runOpTrigger("mine", items, {});
    assert.equal(r.matched?.response?.status, 200);
    const relay = r.capture.exchanges.find((e) => e.request.url.endsWith("/sw/relay"));
    assert.equal(relay?.response?.body, "from the network", "the capture holds what went on the wire");
    assert.equal(writes().length, 1, "the worker sent nothing for api-anything's page");
    await closeBrowser();
  });

  test("a bot challenge: the hint sends the user to a tab of their own, and what they clear there answers the call", async () => {
    saveSite(
      parseSite({
        name: "gate",
        baseUrl: `${fx.url}/gate/`,
        operations: [
          {
            ...read(fx.url, "data", "/api/gate/data", 2, "/gate/"),
            response: { format: "json", extract: "data.items" },
          },
        ],
      }),
    );
    const walled = await unsolved(call("gate", "data", {}, fast));
    assert.equal(walled.class, "blocked", JSON.stringify(walled));
    assert.match(
      walled.next ?? "",
      /open gate's page in a tab of their own in the browser api-anything is attached to/,
    );
    assert.match(walled.next ?? "", /api-anything login gate --window, which opens no window in this mode/);
    assert.deepEqual(walled.nextCall, { action: "login", mode: "window", site: "gate", op: "data" });
    assert.ok(cooling("gate"), "the site cools down, as any blocked one");
    // the user clears it in their own tab
    await me.open(`${fx.url}/gate/`);
    await me.value("document.getElementById('verify').click()");
    for (
      const end = Date.now() + 10_000;
      Date.now() < end && !(await me.value("!!document.getElementById('through')"));
    )
      await sleep(50);
    const through = await me.value("!!document.getElementById('through')");
    await me.open(tab.url);
    assert.equal(through, true);
    // the step the call named: it opens nothing here, and ends the wait
    const client = new Client({ name: "agent", version: "0" });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await createServer({ waitMs: 120_000 }).connect(x);
    await client.connect(y);
    try {
      const said = await client.callTool({ name: "login", arguments: { site: "gate", mode: "window" } });
      assert.equal(JSON.parse((said.content as { text: string }[])[0]!.text).opened, false);
    } finally {
      await client.close();
    }
    assert.equal(cooling("gate"), undefined);
    const r = await call("gate", "data", {}, fast);
    assert.deepEqual([r.ok, r.tier, r.data], [true, 2, ["past the gate"]], JSON.stringify(r));
    assert.ok(
      !loadSession("gate").cookies.some((c) => c.name === "gate_clearance"),
      "with the clearance the browser holds: none is in the jar",
    );
    await closeBrowser();
  });

  test("API_ANYTHING_CDP=chrome: found from DevToolsActivePort, the same browser answers in the user's context", async () => {
    await closeBrowser();
    const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
      webSocketDebuggerUrl: string;
    };
    fakeChrome({ port: String(port), path: new URL(version.webSocketDebuggerUrl).pathname });
    process.env.API_ANYTHING_CDP = "chrome";
    try {
      const r = await whoami();
      assert.deepEqual([r.ok, r.tier], [true, 2], JSON.stringify(r));
      assert.deepEqual(Object.keys(r.data as object), [SESSION]);
    } finally {
      await closeBrowser();
      process.env.API_ANYTHING_CDP = `http://127.0.0.1:${port}`;
    }
    assert.deepEqual(await userTabs(port), [tab]);
    assert.equal(user!.proc.exitCode, null, "the browser is still running");
  });
});
