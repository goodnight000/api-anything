/**
 * A server's browser stays open between calls (`keepBrowserWarm`): what it keeps, what it lets go of, and
 * how the profile, which Chrome locks to one process, still passes to another process that wants it.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addCookiesToProfile,
  browserAvailable,
  clearProfileSite,
  closeBrowser,
  keepBrowserWarm,
  openBrowser,
  pageFetch,
} from "../src/browser.js";
import { claim } from "../src/lock.js";
import { pass } from "./fixture/clock.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-warm-"));
process.env.API_ANYTHING_HOME = HOME;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** a source file as `import()` takes it: a path with a drive letter is no URL */
const source = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A child of this process running `code` with src/browser.js in `b`, and each line it prints. */
function child(code: string): { proc: ChildProcess; line: (want: string) => Promise<void> } {
  const script = `const b = await import(${source("browser.ts")});
const { claim } = await import(${source("lock.ts")});
const say = (s) => process.stdout.write(s + "\\n");
${code}`;
  const proc = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: ROOT,
    env: process.env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  proc.stdout!.on("data", (d) => (out += d));
  return {
    proc,
    line: async (want) => {
      for (const end = Date.now() + 30_000; !out.split("\n").includes(want); await sleep(20)) {
        assert.ok(Date.now() < end, `the child never said ${want}: ${out}`);
        assert.equal(proc.exitCode, null, `the child ended before it said ${want}: ${out}`);
      }
    },
  };
}
const ended = (p: ChildProcess) =>
  p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise((r) => p.once("exit", r));
/** Chrome's own lock on a profile: a link that names its holder, so it is there even when it leads nowhere; on Windows a file */
const locked = (profile: string) =>
  !!lstatSync(join(profile, process.platform === "win32" ? "lockfile" : "SingletonLock"), { throwIfNoEntry: false });

describe("a browser kept open between calls", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
  let server: Server;
  let origin = "";
  let slowRoot = false;
  let hits: { method: string; path: string; cookie?: string }[] = [];
  const profileDir = join(HOME, "profile");
  const children: ChildProcess[] = [];
  const get = (path: string, more: Partial<Parameters<typeof pageFetch>[0]> = {}) =>
    pageFetch({ origin, url: origin + path, method: "GET", headers: {}, profileDir, ...more });
  const count = (path: string) => hits.filter((h) => h.path === path).length;

  before(async () => {
    server = createServer((req, res) => {
      const { pathname } = new URL(req.url!, "http://x");
      hits.push({ method: req.method!, path: pathname, cookie: req.headers.cookie });
      const answer = () => {
        res.setHeader("content-type", pathname === "/" ? "text/html" : "application/json");
        res.end(
          pathname === "/"
            ? `<!doctype html><script>setInterval(() => fetch("/tick"), 100)</script>`
            : JSON.stringify({ path: pathname }),
        );
      };
      if (pathname === "/slow") setTimeout(answer, 1500);
      else if (pathname === "/" && slowRoot) setTimeout(answer, 500);
      else answer();
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    for (const p of children.splice(0)) {
      p.kill("SIGKILL");
      await ended(p);
    }
    keepBrowserWarm(3000);
    await closeBrowser();
    hits = [];
    slowRoot = false;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(HOME, { recursive: true, force: true, maxRetries: 5 });
  });

  test("a later call uses the same browser, and the site's page does not run on in between", async () => {
    keepBrowserWarm(60_000);
    await get("/a");
    const ctx = await openBrowser({ profileDir });
    pass(3000);
    for (const end = Date.now() + 15_000; ctx.pages().some((p) => p.url().startsWith(origin)); await sleep(100))
      assert.ok(Date.now() < end, "the site's page is still open");
    const ticks = count("/tick");
    await sleep(600);
    assert.equal(count("/tick"), ticks, "a closed page asks for nothing");
    assert.equal(JSON.parse((await get("/b")).body).path, "/b");
    assert.equal(await openBrowser({ profileDir }), ctx, "the second call launched no browser");
  });

  test("two first calls at once leave one page of the site, and none once it is unused", async () => {
    keepBrowserWarm(60_000);
    slowRoot = true;
    await Promise.all([get("/a"), get("/b")]);
    assert.equal(count("/"), 2, "both calls opened the site's page");
    const ctx = await openBrowser({ profileDir });
    const open = () => ctx.pages().filter((p) => p.url().startsWith(origin)).length;
    for (const end = Date.now() + 2000; open() > 1; await sleep(20)) assert.ok(Date.now() < end, "two pages stay open");
    pass(3000);
    for (const end = Date.now() + 10_000; open(); await sleep(100)) assert.ok(Date.now() < end, "a page stays open");
  });

  test("it is closed when its time is up, and after 3 s in a process that did not ask to keep it", async () => {
    keepBrowserWarm(1000);
    await get("/a");
    assert.equal(locked(profileDir), true);
    for (const end = Date.now() + 20_000; locked(profileDir); await sleep(50))
      assert.ok(Date.now() < end, "an unused browser stays open past its time");
    const script = child(`await b.pageFetch({ origin: ${JSON.stringify(origin)}, url: ${JSON.stringify(`${origin}/a`)},
      method: "GET", headers: {}, profileDir: ${JSON.stringify(profileDir)} }); say("done");`);
    children.push(script.proc);
    await script.line("done");
    // it never closes its browser: the process ends by itself, as before
    const exit = await Promise.race([ended(script.proc).then(() => "ended"), sleep(15_000)]);
    assert.equal(exit, "ended");
  });

  test("another process that wants the profile gets it from one that only keeps it", async () => {
    const holder = child(`b.keepBrowserWarm(60_000);
      await b.pageFetch({ origin: ${JSON.stringify(origin)}, url: ${JSON.stringify(`${origin}/a`)}, method: "GET",
        headers: {}, profileDir: ${JSON.stringify(profileDir)} });
      say("idle"); setInterval(() => {}, 1000);`);
    children.push(holder.proc);
    await holder.line("idle");
    assert.equal(locked(profileDir), true);
    assert.equal(JSON.parse((await get("/b")).body).path, "/b");
    assert.equal(holder.proc.exitCode, null, "the other process goes on");
  });

  test("a call in flight is finished before the profile passes on, and a write is sent once", async () => {
    const holder = child(`b.keepBrowserWarm(60_000);
      const sent = b.pageFetch({ origin: ${JSON.stringify(origin)}, url: ${JSON.stringify(`${origin}/slow`)},
        method: "POST", headers: {}, body: "x", profileDir: ${JSON.stringify(profileDir)} });
      say("sent"); say("status " + (await sent).status); setInterval(() => {}, 1000);`);
    children.push(holder.proc);
    await holder.line("sent");
    for (const end = Date.now() + 20_000; !count("/slow"); await sleep(20))
      assert.ok(Date.now() < end, "the write never left");
    const next = get("/b");
    await holder.line("status 200");
    assert.equal((await next).status, 200);
    assert.deepEqual(
      hits.filter((h) => h.path === "/slow").map((h) => h.method),
      ["POST"],
    );
  });

  test("calls that follow each other closely still let a waiting process have the profile", async () => {
    const holder = child(`b.keepBrowserWarm(60_000);
      const get = () => b.pageFetch({ origin: ${JSON.stringify(origin)}, url: ${JSON.stringify(`${origin}/a`)},
        method: "GET", headers: {}, profileDir: ${JSON.stringify(profileDir)} });
      await get(); say("busy");
      for (;;) { await get(); await new Promise((r) => setTimeout(r, 300)); }`);
    children.push(holder.proc);
    await holder.line("busy");
    // never let in, it would fail as ProfileInUse after 15 s
    assert.equal((await get("/b")).status, 200);
  });

  test("a waiter that died leaves nothing behind: the browser is kept", async () => {
    const waiter = child(`await claim(${JSON.stringify(`${profileDir}.want`)}, 0); say("waiting");
      setInterval(() => {}, 1000);`);
    children.push(waiter.proc);
    await waiter.line("waiting");
    waiter.proc.kill("SIGKILL");
    await ended(waiter.proc);
    keepBrowserWarm(60_000);
    await get("/a");
    const ctx = await openBrowser({ profileDir });
    for (let i = 0; i < 3; i++) {
      pass(10_000);
      await sleep(200);
    }
    assert.equal(await openBrowser({ profileDir }), ctx);
    // and a live one is seen
    const turn = await claim(`${profileDir}.want`, 1000);
    for (const end = Date.now() + 10_000; locked(profileDir); await sleep(50))
      assert.ok(Date.now() < end, "the browser was kept from a process that wants the profile");
    turn!();
  });

  test("a call that may send no cookies does not load the site's root with them", async () => {
    await addCookiesToProfile(
      [
        {
          name: "sid",
          value: "s1",
          domain: "127.0.0.1",
          path: "/",
          expires: Date.now() / 1000 + 3600,
          httpOnly: false,
          secure: false,
        },
      ],
      profileDir,
    );
    assert.equal((await get("/a", { credentials: "omit" })).status, 200);
    assert.deepEqual(hits, [{ method: "GET", path: "/a", cookie: undefined }]);
    // a page that carries them is another one
    await get("/b");
    assert.equal(hits.find((h) => h.path === "/b")?.cookie, "sid=s1");
    assert.equal(count("/"), 1);
  });

  test("clearing a site from the profile closes the page it was signed in on", async () => {
    keepBrowserWarm(60_000);
    await get("/a");
    const ctx = await openBrowser({ profileDir });
    assert.ok(ctx.pages().some((p) => p.url().startsWith(origin)));
    await clearProfileSite("127.0.0.1", profileDir, [origin]);
    for (const end = Date.now() + 2000; ctx.pages().some((p) => p.url().startsWith(origin)); await sleep(20))
      assert.ok(Date.now() < end, "the signed-in page is still open");
  });

  /** An MCP server on a home of its own with a read (/a) and a write (/slow), and its answers so far. */
  async function mcpServer(name: string) {
    const home = join(HOME, name);
    mkdirSync(join(home, "sites"), { recursive: true });
    const op = (op: string, method: string, path: string) => ({
      name: op,
      readOnly: method === "GET",
      minTier: 2,
      request: { method, url: origin + path, headers: {}, ...(method === "GET" ? {} : { body: "x" }) },
      trigger: { url: `${origin}/` },
      response: { format: "json" },
    });
    const operations = [op("get", "GET", "/a"), op("send", "POST", "/slow")];
    writeFileSync(join(home, "sites/local.json"), JSON.stringify({ name: "local", baseUrl: origin, operations }));
    const proc = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "mcp", "--allow-writes"], {
      cwd: ROOT,
      env: { ...process.env, API_ANYTHING_HOME: home, API_ANYTHING_LOCAL_ONLY: "1", API_ANYTHING_KEY: "test" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    children.push(proc);
    let out = "";
    proc.stdout!.on("data", (d) => (out += d));
    const send = (m: object) => proc.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
    const clientInfo = { name: "test", version: "1" };
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo } });
    send({ method: "notifications/initialized" });
    return {
      proc,
      profile: join(home, "profile"),
      out: () => out,
      call: (id: number, tool: string, op: string) =>
        send({ id, method: "tools/call", params: { name: tool, arguments: { site: "local", op, args: {} } } }),
    };
  }

  test("an MCP server told to stop closes its browser first", { skip: process.platform === "win32" }, async () => {
    const s = await mcpServer("stopped");
    s.call(2, "call_operation", "get");
    for (const end = Date.now() + 40_000; !s.out().includes('"id":2'); await sleep(50))
      assert.ok(Date.now() < end, `no answer: ${s.out()}`);
    assert.match(s.out(), /\/a/);
    assert.equal(existsSync(s.profile) && locked(s.profile), true, "the server keeps its browser");
    s.proc.kill("SIGTERM");
    await ended(s.proc);
    assert.equal(s.proc.exitCode, 0);
    assert.equal(locked(s.profile), false, "Chrome was closed, not killed");
  });

  test("an MCP server told to stop answers the write in flight", { skip: process.platform === "win32" }, async () => {
    const s = await mcpServer("writing");
    s.call(2, "call_write_operation", "send");
    for (const end = Date.now() + 40_000; !count("/slow"); await sleep(20))
      assert.ok(Date.now() < end, `the write never left: ${s.out()}`);
    s.proc.kill("SIGTERM");
    await ended(s.proc);
    assert.match(s.out(), /"id":2/, "the write's answer was lost");
    assert.match(s.out(), /\/slow/);
    assert.equal(count("/slow"), 1);
    assert.equal(s.proc.exitCode, 0);
    assert.equal(locked(s.profile), false);
  });
});
