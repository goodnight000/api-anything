/**
 * A sign-in that cannot be renewed starts no browser again for ten minutes: what a repeated call still does
 * (plain HTTP first, a re-import), what it leaves out, and what ends that. Chrome's starts are counted by a
 * wrapper around it.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { browserChoice, closeBrowser } from "../src/browser.js";
import { call } from "../src/execute.js";
import { profileDir } from "../src/heal.js";
import { importSession, logout } from "../src/login.js";
import { loadSession, saveSession } from "../src/session.js";
import { parseSite } from "../src/spec.js";
import { recoveryHold, rememberedTier, rememberTier, saveSite, staleMark } from "../src/store.js";
import type { StoredCookie } from "../src/types.js";
import { makeChromiumDb } from "./fixture/cookie-db.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const chrome = browserChoice()?.bin;
const skip = process.platform === "win32" ? "counts starts with a shell script" : !chrome && "no Chromium browser";

describe("a failed sign-in recovery is held", { skip }, () => {
  const ROOT = mkdtempSync(join(tmpdir(), "aa-hold-"));
  const starts = join(ROOT, "starts.log");
  const launches = () => readFileSync(starts, "utf8").split("\n").length - 1;
  const saved = { browser: process.env.API_ANYTHING_BROWSER, allow: process.env.API_ANYTHING_ALLOW_IMPORT };
  let server: Server;
  let base = "";
  let hits: { method: string; path: string; page: boolean; browser: boolean }[] = [];
  /** the session /api/me honours; whether a refusal sets a new visitor cookie; whether /api/list lost its data */
  let state = { sid: "none", rotate: false, moved: false, blocked: false, v: 1 };
  let visitor = 0;
  /** what the browser's request to /api/slow waits for */
  let release: Promise<void> = Promise.resolve();

  const sent = (path: string, method = "GET") => hits.filter((h) => h.path === path && h.method === method).length;
  const pages = () => hits.filter((h) => h.page).length;
  const sid = (value: string): StoredCookie => ({
    name: "sessionid",
    value,
    domain: "127.0.0.1",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: false,
  });
  const op = (name: string, path: string, over: Record<string, unknown> = {}) => ({
    name,
    readOnly: true,
    request: { method: "GET", url: `${base}${path}`, headers: {} },
    trigger: { url: `${base}/app` },
    response: { format: "json", extract: "items" },
    ...over,
  });
  const site = (name: string, ...operations: Record<string, unknown>[]) =>
    saveSite(parseSite({ name, baseUrl: base, operations }));
  // a browser step that times out sets no hold, and a busy machine takes a while to start one
  const o = { minIntervalMs: 0, timeoutMs: 30_000 };
  /** One call from a process with no browser open, as each CLI call is: its answer, and how often Chrome started. */
  const cold = async (name: string, opName: string, more: Parameters<typeof call>[3] = {}) => {
    await closeBrowser();
    hits = [];
    const from = launches();
    const r = await call(name, opName, {}, { ...o, ...more });
    return { r, starts: launches() - from };
  };
  const held = /the browser was not opened to sign in again or heal: at .* ended with/;

  before(async () => {
    server = createServer((req, res) => {
      const { pathname, searchParams } = new URL(req.url!, "http://x");
      hits.push({ method: req.method!, path: pathname, page: isPage(req), browser: isBrowser(req) });
      const json = (status: number, body: unknown, headers = {}) =>
        void res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
      const html = (body: string) => void res.writeHead(200, { "content-type": "text/html" }).end(body);
      switch (pathname) {
        case "/api/me":
        case "/api/save": {
          if (state.blocked && !isBrowser(req))
            return void res.writeHead(403, { "content-type": "text/plain" }).end("no");
          if ((req.headers.cookie ?? "").includes(`sessionid=${state.sid}`))
            return json(200, { items: [{ me: state.sid }] });
          const cookie = state.rotate ? { "set-cookie": `visitor=v${++visitor}; Path=/` } : {};
          return json(401, { error: "login required" }, cookie);
        }
        case "/api/doc":
          if (searchParams.get("id") === "private") return json(401, { error: "login required" });
          return searchParams.get("v") === String(state.v)
            ? json(200, { items: [{ doc: searchParams.get("id") }] })
            : json(404, { error: "no such version" });
        case "/docs":
          return html(
            `<!doctype html><script>fetch("/api/doc?v=${state.v}&id="+new URLSearchParams(location.search).get("id"))</script>`,
          );
        case "/api/echo":
          return json(401, { error: `login required, not ${searchParams.get("token")}` });
        case "/api/slow":
          return void (isBrowser(req) ? release : Promise.resolve()).then(() => json(401, { error: "login required" }));
        case "/api/list":
          return json(200, state.moved ? { rows: [1] } : { items: [1] });
        case "/list":
          return state.moved
            ? void res.writeHead(302, { location: "/login" }).end()
            : html('<!doctype html><script>fetch("/api/list")</script>');
        case "/login":
          return html('<!doctype html><form><input name="user"><input type="password" name="password"></form>');
        case "/form":
          return html(
            '<!doctype html><script>fetch("/api/save",{method:"POST",headers:{"x-token":"t1"},body:"x=1"})</script>',
          );
        default:
          return html("<!doctype html><title>app</title>");
      }
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(starts, "");
    const wrapper = join(ROOT, "chrome");
    writeFileSync(wrapper, `#!/bin/sh\necho start >> '${starts}'\nexec '${chrome}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    process.env.API_ANYTHING_BROWSER = wrapper;
    process.env.API_ANYTHING_ALLOW_IMPORT = "127.0.0.1";
  });
  const isBrowser = (req: IncomingMessage) => !!req.headers["sec-fetch-site"];
  const isPage = (req: IncomingMessage) => req.headers["sec-fetch-dest"] === "document";
  beforeEach(async () => {
    await closeBrowser();
    process.env.API_ANYTHING_HOME = mkdtempSync(join(ROOT, "h-"));
    state = { sid: "none", rotate: false, moved: false, blocked: false, v: 1 };
  });
  after(async () => {
    await closeBrowser();
    for (const [name, value] of [
      ["API_ANYTHING_BROWSER", saved.browser],
      ["API_ANYTHING_ALLOW_IMPORT", saved.allow],
    ] as const)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 });
  });

  test("no login on record: the page attempt is made once, plain HTTP on every call, and a rotated cookie is no new session", async () => {
    site("walled", op("me", "/api/me"));
    state.rotate = true;
    const first = await cold("walled", "me");
    assert.equal(first.r.class, "auth", JSON.stringify(first.r));
    assert.ok(first.starts > 0 && pages() === 1, `${first.starts} starts, ${pages()} pages`);
    assert.doesNotMatch(first.r.reason ?? "", held);
    for (let i = 0; i < 2; i++) {
      const again = await cold("walled", "me");
      assert.deepEqual([again.starts, pages()], [0, 0], "no browser");
      assert.ok(sent("/api/me") >= 1, "the stored template still goes first");
      assert.deepEqual([again.r.class, again.r.tier, again.r.nextCall?.action], ["auth", 1, "login"]);
      assert.match(again.r.reason ?? "", held);
    }
    // an ok answer ends it
    state.sid = "back";
    saveSession("walled", { ...loadSession("walled"), cookies: [sid("back")] });
    assert.equal((await cold("walled", "me")).r.ok, true);
    assert.equal(recoveryHold("walled", "me"), undefined);
  });

  test("the hold ends with its ten minutes, with another session, and for verify", async () => {
    site("walled", op("me", "/api/me"));
    assert.ok((await cold("walled", "me")).starts > 0);
    assert.equal((await cold("walled", "me", { ignoreStale: true })).starts > 0, true, "verify looks for itself");
    assert.equal((await cold("walled", "me")).starts, 0);

    const file = join(process.env.API_ANYTHING_HOME!, "state.json");
    const s = JSON.parse(readFileSync(file, "utf8"));
    const h = s.recovery["walled/me"];
    assert.equal(h.until - h.at, 10 * 60_000);
    assert.doesNotMatch(JSON.stringify(s.cool), /walled/, "no cool-down: calls are still sent");
    h.until = Date.now() - 1;
    writeFileSync(file, JSON.stringify(s));
    assert.ok((await cold("walled", "me")).starts > 0, "ran out");

    assert.equal((await cold("walled", "me")).starts, 0);
    saveSession("walled", { cookies: [{ ...sid("x"), name: "member" }], values: {} });
    assert.ok((await cold("walled", "me")).starts > 0, "another session");
  });

  test("a call capped below the browser steps sets no hold", async () => {
    site("walled", op("me", "/api/me"));
    assert.equal((await cold("walled", "me", { maxTier: 1 })).starts, 0);
    assert.equal(recoveryHold("walled", "me"), undefined);
    await cold("walled", "me", { maxTier: 2 });
    assert.equal(recoveryHold("walled", "me"), undefined, "tier 3 was not this call's to try");
  });

  test("a profile whose files hold no cookie of the site is not opened to look for one", async () => {
    site("signed", op("me", "/api/me"));
    saveSession("signed", { cookies: [sid("dead")], values: {}, source: "file" });
    assert.equal(existsSync(profileDir()), false);
    const { r, starts } = await cold("signed", "me");
    assert.deepEqual([r.class, starts], ["auth", 0], JSON.stringify(r));
    assert.doesNotMatch(r.reason ?? "", held);
  });

  test("a login imported from a browser: re-imported on every call, put into Chrome once, and a new sign-in there works at once", async () => {
    const root = mkdtempSync(join(ROOT, "everyday-"));
    const everyday = (value: string) =>
      makeChromiumDb(join(root, "Default"), [{ host_key: "127.0.0.1", name: "sessionid", value, secure: false }], {
        password: "pw",
      });
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([
      { name: "Chrome", family: "chromium", root, password: "pw" },
    ]);
    try {
      everyday("ended-by-the-site");
      site("mirror", op("me", "/api/me"));
      assert.equal((await importSession("mirror", base))?.source, "chrome:Default");
      assert.ok((await cold("mirror", "me")).starts > 0, "Chrome is asked for its cookies once");
      const again = await cold("mirror", "me");
      assert.deepEqual([again.r.class, again.starts], ["auth", 0], JSON.stringify(again.r));
      assert.match(again.r.reason ?? "", held);
      assert.equal(again.r.nextCall?.action, "sign_in_browser");

      state.sid = "signed-in-again";
      everyday("signed-in-again");
      const back = await cold("mirror", "me");
      assert.equal(back.r.ok, true, JSON.stringify(back.r));
      assert.equal(back.r.tier, 1);

      // a login a person runs ends a hold, and always reaches Chrome
      state.sid = "none";
      await cold("mirror", "me");
      assert.ok(recoveryHold("mirror", "me"));
      await closeBrowser();
      const from = launches();
      await importSession("mirror", base);
      assert.ok(launches() > from);
      assert.equal(recoveryHold("mirror", "me"), undefined);
      const pushed = () => JSON.parse(readFileSync(join(process.env.API_ANYTHING_HOME!, "state.json"), "utf8")).pushed;
      assert.ok(pushed().mirror);
      await logout("mirror");
      assert.deepEqual(pushed(), {}, "a cleared profile holds nothing of what it was given");
    } finally {
      delete process.env.API_ANYTHING_BROWSER_ROOTS;
    }
  });

  test("a remembered tier that failed too is not where a held call starts; a read blocked at tier 1 does not climb", async () => {
    site("up", op("me", "/api/me"));
    rememberTier("up", "me", 2);
    assert.ok((await cold("up", "me")).starts > 0);
    const again = await cold("up", "me");
    assert.deepEqual([again.r.class, again.r.tier, again.starts], ["auth", 1, 0], JSON.stringify(again.r));

    state.blocked = true;
    site("shut", op("me", "/api/me"));
    const shut = await cold("shut", "me");
    assert.equal(shut.r.class, "auth", JSON.stringify(shut.r));
    assert.ok(shut.starts > 0);
    const still = await cold("shut", "me");
    assert.deepEqual([still.r.class, still.starts], ["auth", 0], JSON.stringify(still.r));
    assert.match(still.r.reason ?? "", held);

    // an answer at tier 1 forgets the remembered tier, as without a hold
    state = { ...state, blocked: false, sid: "back" };
    const answers = async () => Response.json({ items: [1] });
    assert.equal(rememberedTier("up", "me"), 2);
    assert.ok(recoveryHold("up", "me"));
    assert.equal((await cold("up", "me", { fetchImpl: answers as typeof fetch })).r.tier, 1);
    assert.equal(rememberedTier("up", "me"), undefined);
  });

  test("a heal that ends at a sign-in page is not repeated: the op is not stale, and the answer keeps its login step", async () => {
    site("list", op("all", "/api/list", { trigger: { url: `${base}/list` }, match: { path: "/api/list" } }));
    assert.equal((await cold("list", "all")).r.ok, true);
    state.moved = true;
    const first = await cold("list", "all");
    assert.equal(first.r.class, "auth", JSON.stringify(first.r));
    assert.match(first.r.reason ?? "", /heal stopped: the trigger landed on a sign-in page/);
    assert.ok(first.starts > 0);
    const again = await cold("list", "all");
    assert.deepEqual([again.r.class, again.starts, pages()], ["auth", 0, 0], JSON.stringify(again.r));
    assert.ok(sent("/api/list") >= 1);
    assert.match(again.r.reason ?? "", held);
    assert.deepEqual([again.r.next, again.r.nextCall], [first.r.next, first.r.nextCall]);
    assert.equal(staleMark("list", "all"), undefined);
    state.moved = false;
    assert.equal((await cold("list", "all")).r.ok, true);
    assert.equal(recoveryHold("list", "all"), undefined);
  });

  test("a held write is sent no more often than before, and its page is not run again for a token", async () => {
    site(
      "form",
      op("save", "/api/save", {
        readOnly: false,
        request: { method: "POST", url: `${base}/api/save`, headers: { "x-token": "" }, body: "x=1" },
        slots: [{ ref: "session:x-token", at: ["header:x-token"] }],
        trigger: { url: `${base}/form` },
        match: { method: "POST", path: "/api/save" },
        response: { format: "json" },
      }),
    );
    const first = await cold("form", "save", { allowWrites: true });
    assert.equal(first.r.class, "auth", JSON.stringify(first.r));
    assert.ok(first.starts > 0);
    assert.equal(sent("/api/save", "POST"), 2, "once, and once with the fresh token");
    const again = await cold("form", "save", { allowWrites: true });
    assert.deepEqual([again.r.class, again.starts], ["auth", 0], JSON.stringify(again.r));
    assert.equal(sent("/api/save", "POST"), 1);
    assert.match(again.r.reason ?? "", held);
  });

  test("one arg's sign-in does not keep the op from healing for another", async () => {
    site(
      "docs",
      op("get", "/api/doc?v=1&id=doc-alpha", {
        params: [{ name: "id", example: "doc-alpha" }],
        slots: [{ param: "id", at: ["query:id"] }],
        trigger: { url: `${base}/docs?id={id}` },
        match: { method: "GET", path: "/api/doc" },
      }),
    );
    await closeBrowser();
    assert.equal((await call("docs", "get", { id: "private" }, o)).class, "auth");
    assert.ok(recoveryHold("docs", "get"), "the failure is held");
    // the site moves the op to a new version: every doc drifts, and the page still shows the public ones
    state.v = 2;
    const r = await call("docs", "get", { id: "doc-bravo" }, o);
    assert.deepEqual([r.ok, r.healed, r.data], [true, true, [{ doc: "doc-bravo" }]], JSON.stringify(r));
  });

  test("a credential the call's args held is not kept, nor said to a later call", async () => {
    site(
      "echo",
      op("me", "/api/echo?token=t", { params: [{ name: "token" }], slots: [{ param: "token", at: ["query:token"] }] }),
    );
    const mine = randomBytes(16).toString("hex");
    await closeBrowser();
    const first = await call("echo", "me", { token: mine }, o);
    assert.equal(first.class, "auth", JSON.stringify(first));
    assert.ok(recoveryHold("echo", "me"), "the failure is held");
    const files = readFileSync(join(process.env.API_ANYTHING_HOME!, "state.json"), "utf8");
    assert.ok(!files.includes(mine), files);
    const other = await call("echo", "me", { token: randomBytes(16).toString("hex") }, o);
    assert.match(other.reason ?? "", held);
    assert.ok(!JSON.stringify(other).includes(mine), JSON.stringify(other));
  });

  test("a held write goes as it is remembered to, once: no other tier is tried first", async () => {
    site(
      "write",
      op("save", "/api/save", {
        readOnly: false,
        request: { method: "POST", url: `${base}/api/save`, headers: {}, body: "x=1" },
        match: { method: "POST", path: "/api/save" },
        response: { format: "json" },
      }),
    );
    rememberTier("write", "save", 2);
    const first = await cold("write", "save", { allowWrites: true });
    assert.equal(first.r.class, "auth", JSON.stringify(first.r));
    // plain HTTP would answer a bare 403, and the write climb from it
    state.blocked = true;
    const session = recoveryHold("write", "save")?.session;
    assert.ok(session, "the failure is held");
    await cold("write", "save", { allowWrites: true, again: true });
    const posts = hits.filter((h) => h.path === "/api/save");
    assert.deepEqual(
      posts.map((h) => h.browser),
      [true],
      JSON.stringify(posts),
    );
  });

  test("a login while a failing call is still out leaves no hold on the new session", async () => {
    site("slow", op("me", "/api/slow"));
    let open = () => {};
    release = new Promise((r) => (open = r));
    await closeBrowser();
    hits = [];
    const out = call("slow", "me", {}, o);
    for (const end = Date.now() + 30_000; !hits.some((h) => h.path === "/api/slow" && h.browser); await sleep(20))
      assert.ok(Date.now() < end, "the browser never asked");
    const file = join(ROOT, "cookies.json");
    writeFileSync(file, JSON.stringify([{ ...sid("new"), secure: false }]));
    assert.ok(await importSession("slow", `${base}/app`, { file, pushProfile: false }));
    open();
    assert.equal((await out).class, "auth");
    assert.equal(recoveryHold("slow", "me"), undefined);
  });
});
