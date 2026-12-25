/**
 * The browser tiers of execution: tier 2's page fetch and tier 3's trigger run, what they send, what a
 * redirect may carry, how auth recovers and what a timeout covers. Each test is a regression for a bug
 * that was fixed. Without a browser they skip; tier 1's own cases are in execute-classify.test.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  addCookiesToProfile,
  browserAvailable,
  closeBrowser,
  keepBrowserWarm,
  openBrowser,
  pageFetch,
} from "../../src/browser.js";
import { call } from "../../src/execute.js";
import { capturePage, profileDir } from "../../src/heal.js";
import { importSession } from "../../src/login.js";
import { loadSession, saveSession } from "../../src/session.js";
import { parseSite } from "../../src/spec.js";
import { cooling, rememberedTier, rememberTier, saveSite } from "../../src/store.js";
import { pass } from "../fixture/clock.js";
import { makeChromiumDb } from "../fixture/cookie-db.js";
import { cookie, type Fixture, opsOn, startFixture, unwrapped } from "./execute-classify.fixture.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-edge-tiers-"));
process.env.API_ANYTHING_HOME = HOME;
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

let fx: Fixture;
before(async () => {
  keepBrowserWarm();
  fx = await startFixture();
});
after(async () => {
  await closeBrowser();
  fx.close();
  rmSync(HOME, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  rmSync(join(HOME, "state.json"), { force: true });
  rmSync(join(HOME, "sessions"), { recursive: true, force: true });
  fx.hits.length = 0;
  fx.otherHits.length = 0;
});
const { rd, site, wrapped } = opsOn(() => fx);
const t1 = { maxTier: 1 as const, minIntervalMs: 0, timeoutMs: 3000 };

describe("browser tiers", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
  test("a tier-3 read does not retry a trigger page's positive Retry-After", async () => {
    let pageLoads = 0;
    let apiHits = 0;
    const server = createHttpServer((req, res) => {
      if (req.url === "/page") {
        pageLoads++;
        return void res.writeHead(503, { "content-type": "text/html", "retry-after": "60" }).end("<p>Maintenance</p>");
      }
      if (req.url === "/api/items") apiHits++;
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      site("pagewaiting", {
        ...rd("items", "/api/items", { minTier: 3, trigger: { url: `${base}/page` } }),
        request: { method: "GET", url: `${base}/api/items` },
      });
      const r = await call("pagewaiting", "items", {}, { maxTier: 3, minIntervalMs: 0 });
      assert.equal(r.class, "rate", JSON.stringify(r));
      assert.equal(r.retryAfterMs, 60_000);
      assert.equal(pageLoads, 1);
      assert.equal(apiHits, 0);
    } finally {
      server.close();
    }
  });

  test("a write whose POST was redirected (303) to a 403 page ran: it is not re-sent at tier 2", async () => {
    site("prg", {
      name: "follow",
      readOnly: false,
      request: {
        method: "POST",
        url: `${fx.base}/api/follow`,
        headers: { "content-type": "application/json" },
        body: '{"id":"1"}',
      },
      trigger: { url: `${fx.base}/` },
      response: { format: "json" },
    });
    const r = await call("prg", "follow", {}, { allowWrites: true, maxTier: 2, minIntervalMs: 0, timeoutMs: 5000 });
    const posts = fx.hits.filter((h) => h.method === "POST" && h.url === "/api/follow").length;
    assert.equal(posts, 1, `POST sent ${posts} times; result ${JSON.stringify(r)}`);
  });

  test("tier 2 follows tier 1's redirect policy: a cross-origin 307 gets no ref'd header and no body holding a session value", async () => {
    site(
      "t2xo",
      rd("me", "/away?s=307", {
        minTier: 2,
        request: { method: "GET", url: `${fx.base}/away?s=307`, headers: { "x-csrf": "", "x-keep": "1" } },
        slots: [{ ref: "cookie:ct", at: ["header:x-csrf"] }],
        response: { format: "json" },
      }),
      wrapped("/away?s=307", { minTier: 2, readOnly: true }),
    );
    saveSession("t2xo", {
      cookies: [cookie("ct", "SECRET-CSRF-VALUE-123", "127.0.0.1")],
      values: { token: "SECRET-BODY-TOKEN-123" },
    });
    const o = { maxTier: 2 as const, minIntervalMs: 0, timeoutMs: 5000 };
    // the other origin approves every CORS preflight, so only the policy stands between it and the request
    const landed = () => fx.otherHits.filter((h) => h.method !== "OPTIONS");
    const r = await call("t2xo", "me", {}, o);
    assert.equal(fx.hits.find((h) => h.url === "/away?s=307")?.headers["x-csrf"], "SECRET-CSRF-VALUE-123");
    assert.equal(landed().length, 1, JSON.stringify(r));
    assert.equal(landed()[0]!.headers["x-csrf"], undefined, "the CSRF header went to another origin");
    assert.equal(landed()[0]!.headers["x-keep"], "1");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);

    fx.hits.length = 0;
    fx.otherHits.length = 0;
    const w = await call("t2xo", "post", {}, o);
    assert.match(unwrapped(fx.hits.find((h) => h.method === "POST")!.body), /SECRET-BODY-TOKEN-123/);
    assert.equal(landed().length, 0, `the other origin got ${landed()[0]?.body}`);
    assert.equal(w.ok, false, JSON.stringify(w));
    assert.equal(w.tier, 2);
    assert.match(w.reason ?? "", /not following the HTTP 307 redirect to http:\/\/localhost/);
    assert.match(w.next ?? "", /^do not retry: .* re-learn it with api-anything add t2xo post/);
    assert.equal(fx.hits.filter((h) => h.method === "POST").length, 1, "the request was sent once");
  });

  test("tier 2 same-origin redirects: a hop's cookie rides on the next; 307 keeps POST and body, 303 makes a bodiless GET; a loop ends", async () => {
    const post = (s: number) => ({
      ...rd(`post${s}`, `/hop?s=${s}`, { minTier: 2 }),
      // the 307 is a read with a body: a write stops there
      readOnly: s === 307,
      request: {
        method: "POST",
        url: `${fx.base}/hop?s=${s}`,
        headers: { "content-type": "application/json" },
        body: '{"id":"1"}',
      },
    });
    site("t2hop", rd("boot", "/bootstrap", { minTier: 2 }), post(307), post(303), rd("loop", "/loop", { minTier: 2 }));
    const o = { maxTier: 2 as const, minIntervalMs: 0, timeoutMs: 5000 };
    await (await openBrowser({ profileDir: profileDir() })).clearCookies({ name: "step" });
    const r = await call("t2hop", "boot", {}, o);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.match(fx.hits.find((h) => h.url === "/needs-step")?.headers.cookie ?? "", /(^|; )step=1/);

    for (const [s, method, body, type] of [
      [307, "POST", '{"id":"1"}', "application/json"],
      [303, "GET", "", undefined],
    ] as const) {
      fx.hits.length = 0;
      const w = await call("t2hop", `post${s}`, {}, { ...o, allowWrites: true });
      assert.equal(w.ok, true, JSON.stringify(w));
      const landed = fx.hits.find((h) => h.url === "/landed");
      assert.deepEqual([landed?.method, landed?.body, landed?.headers["content-type"]], [method, body, type], `${s}`);
      assert.equal(fx.hits.filter((h) => h.url.startsWith("/hop")).length, 1, "the write was sent once");
    }

    fx.hits.length = 0;
    const loop = await call("t2hop", "loop", {}, o);
    assert.equal(loop.ok, false);
    assert.equal(loop.class, "error", JSON.stringify(loop));
    assert.ok(fx.hits.length <= 21, `${fx.hits.length} requests`);

    // Post/Redirect/Get to a page that refuses scripts: the 403 answers the redirect's follow-up, so the write ran
    site("t2prg", {
      ...post(303),
      name: "follow",
      request: { method: "POST", url: `${fx.base}/api/follow`, headers: {}, body: "x=1" },
    });
    fx.hits.length = 0;
    const ran = await call("t2prg", "follow", {}, { ...o, allowWrites: true });
    assert.equal(ran.tier, 2, JSON.stringify(ran));
    assert.equal(fx.hits.filter((h) => h.method === "POST").length, 1, "the write was sent once");
    assert.match(ran.next ?? "", /may have gone through/, "a redirected write is one that ran");
  });

  for (const tier of [1, 2] as const) {
    const o = { maxTier: tier, minIntervalMs: 0, timeoutMs: 5000 };

    test(`tier ${tier}: a Location that copies a token from inside a header is not followed to another origin`, async () => {
      site(`copy${tier}`, {
        ...rd("me", "/away-copy", { minTier: tier }),
        request: { method: "GET", url: `${fx.base}/away-copy`, headers: { "x-session": '{"token":""}' } },
        slots: [{ ref: "session:token", at: ["header:x-session", "json:/token"] }],
        response: { format: "json" },
      });
      saveSession(`copy${tier}`, { cookies: [], values: { token: "SECRET-token-1234" } });
      const r = await call(`copy${tier}`, "me", {}, o);
      assert.deepEqual(
        fx.otherHits.filter((h) => h.method !== "OPTIONS").map((h) => h.url),
        [],
        "the token reached the other origin in the address",
      );
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.match(r.reason ?? "", /not following the HTTP 302 redirect/);
    });

    test(`tier ${tier}: a POST redirected to a GET loses every body header with its body`, async () => {
      for (const s of [301, 302, 303]) {
        site(`strict${tier}s${s}`, {
          ...rd("q", `/hop-strict?s=${s}`, { minTier: tier }),
          request: {
            method: "POST",
            url: `${fx.base}/hop-strict?s=${s}`,
            headers: { "content-type": "text/plain", "content-language": "en", "content-location": "/x" },
            body: "q",
          },
        });
        const r = await call(`strict${tier}s${s}`, "q", {}, o);
        assert.equal(r.ok, true, `HTTP ${s}: ${JSON.stringify(r)}`);
      }
    });

    test(`tier ${tier}: a GET answered 303 goes on as it was, headers and all`, async () => {
      site(`told${tier}`, {
        ...rd("q", "/hop?s=303&to=/told", { minTier: tier }),
        request: {
          method: "GET",
          url: `${fx.base}/hop?s=303&to=/told`,
          headers: { "content-language": "fr", "content-type": "application/json" },
        },
      });
      const r = await call(`told${tier}`, "q", {}, o);
      assert.deepEqual(r.data, [{ language: "fr", type: "application/json" }], JSON.stringify(r));
    });

    test(`tier ${tier}: a session value no header can carry fails naming the header, never the value`, async () => {
      site(`brk${tier}`, {
        ...rd("me", "/api/brk", { minTier: tier }),
        request: { method: "GET", url: `${fx.base}/api/brk`, headers: { "x-token": "" } },
        slots: [{ ref: "session:tok", at: ["header:x-token"] }],
      });
      saveSession(`brk${tier}`, { cookies: [], values: { tok: "SECRET-source-token-1234\r\nextra" } });
      fx.hits.length = 0;
      const r = await call(`brk${tier}`, "me", {}, o);
      assert.equal(r.ok, false);
      assert.doesNotMatch(JSON.stringify(r), /SECRET|extra/);
      assert.match(r.reason ?? "", /the x-token header/);
      assert.match(r.next ?? "", /api-anything login brk\d/);
      assert.equal(fx.hits.filter((h) => h.url === "/api/brk").length, 0);
    });

    test(`tier ${tier}: a write is not sent a second time by a redirect, and the result says where it stopped`, async () => {
      const write = (name: string, method: string, path: string) => ({
        ...rd(name, path, { minTier: tier }),
        readOnly: false,
        request: { method, url: `${fx.base}${path}`, headers: {}, ...(method === "GET" ? {} : { body: "x=1" }) },
      });
      const sends = () => fx.hits.map((h) => h.url).filter((u) => /^\/(again|hop|landed)/.test(u));
      site(
        `once${tier}`,
        write("loop307", "POST", "/again?s=307"),
        write("loop308", "POST", "/again?s=308"),
        write("moved", "POST", "/hop?s=307"),
        write("put", "PUT", "/hop?s=302"),
        write("vote", "GET", "/again?s=302"),
        write("prg", "GET", "/hop?s=302"),
      );
      for (const [name, status] of [
        ["loop307", 307],
        ["loop308", 308],
        ["moved", 307],
        ["put", 302],
        ["vote", 302],
      ] as const) {
        fx.hits.length = 0;
        const r = await call(`once${tier}`, name, {}, { ...o, allowWrites: true });
        assert.equal(sends().length, 1, `${name} was sent to ${sends()}: ${JSON.stringify(r)}`);
        assert.equal(r.ok, false, `${name}: ${JSON.stringify(r)}`);
        assert.equal(
          r.reason,
          `not following the HTTP ${status} redirect to ${fx.base}: it would send this write again`,
          name,
        );
        assert.match(
          r.next ?? "",
          /^the write was sent once.*check the site first.*Do not retry.*api-anything add once\d \w+ \.\.\. --write/,
        );
      }
      // a GET write's landing page is another request: followed
      fx.hits.length = 0;
      const prg = await call(`once${tier}`, "prg", {}, { ...o, allowWrites: true });
      assert.equal(prg.ok, true, JSON.stringify(prg));
      assert.deepEqual(sends(), ["/hop?s=302", "/landed"]);
    });

    // each tier's cap is the one it had before redirects were followed by hand: 5 at tier 1, 20 at tier 2
    const cap = tier === 1 ? 5 : 20;

    test(`tier ${tier}: a chain is followed up to ${cap} redirects; one more ends saying so, and how to go on`, async () => {
      site(`chain${tier}`, rd("far", "/chain", { minTier: tier }), rd("round", "/loop", { minTier: tier }));
      const far = await call(`chain${tier}`, "far", {}, o);
      if (tier === 2) assert.deepEqual(far.data, [{ end: 6 }], JSON.stringify(far));
      else assert.match(far.reason ?? "", /^stopped after 5 redirects/, JSON.stringify(far));

      fx.hits.length = 0;
      const r = await call(`chain${tier}`, "round", {}, o);
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.match(
        r.reason ?? "",
        new RegExp(`^stopped after ${cap} redirects, the last one to http://127\\.0\\.0\\.1:\\d+$`),
      );
      assert.match(r.next ?? "", /do not retry.*api-anything add chain\d round/);
      assert.equal(fx.hits.filter((h) => h.url === "/loop").length, cap + 1);
    });

    test(`tier ${tier}: a GET write sent on to a new address at each hop reaches the server no more than ${cap + 1} times`, async () => {
      site(`votes${tier}`, { ...rd("vote", "/vote/0", { minTier: tier }), readOnly: false });
      fx.hits.length = 0;
      const r = await call(`votes${tier}`, "vote", {}, { ...o, allowWrites: true });
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.equal(fx.hits.filter((h) => h.url.startsWith("/vote")).length, cap + 1);
      assert.match(r.next ?? "", /check the site first/);
    });
  }

  test("tier 2 follows a redirect while the page's requests are routed: beside a guarded run, and from the blank page of a call that sends no cookies", async () => {
    site("t2routed", rd("boot", "/hop?s=302&to=/landed", { minTier: 2, response: { format: "json" } }));
    const o = { maxTier: 2 as const, minIntervalMs: 0, timeoutMs: 30_000 };
    const ctx = await openBrowser({ profileDir: profileDir() });
    // a run that waits on its page, its guard in place, until told to go on
    const url = `${fx.base}/api/items`;
    const run = capturePage({ url, steps: [{ action: "wait", value: "go on" }], write: true });
    const opened = () => ctx.pages().find((p) => p.url() === url);
    try {
      for (const end = Date.now() + 20_000; !opened(); await new Promise((r) => setTimeout(r, 50)))
        assert.ok(Date.now() < end, "the run's page never opened");
      const r = await call("t2routed", "boot", {}, o);
      assert.equal(r.ok, true, JSON.stringify(r));
    } finally {
      await opened()?.evaluate(() => document.body.append("go on"));
      await run;
    }
    const bare = await pageFetch({
      origin: fx.base,
      url: `${fx.base}/hop?s=302&to=/landed`,
      method: "GET",
      headers: {},
      profileDir: profileDir(),
      credentials: "omit",
    });
    assert.deepEqual([bare.status, bare.headers.location], [302, "/landed"]);
  });

  test("tier 2 refuses a redirect it cannot tell from another's: the origin page sent the same request at the same time", async () => {
    const waiting: ServerResponse[] = [];
    const landed: string[] = [];
    const twin = createHttpServer((req, res) => {
      if (req.url === "/")
        return void res
          .writeHead(200, { "content-type": "text/html" })
          .end(
            '<!doctype html><title>twin</title><script>fetch("/twin?token=SECRET-query-token-123",{method:"POST",body:"q"})</script>',
          );
      // a POST: Chrome's cache makes a second GET of one URL wait for the first
      if (req.url?.startsWith("/twin")) {
        // held until a second copy comes in (the page's own, then the call's); then each is sent
        // somewhere else. One alone goes on after 3 s: a page replaced for a stall sends its own again.
        const mate = waiting.shift();
        if (mate) {
          mate.writeHead(302, { location: "/to-0" }).end();
          return void res.writeHead(302, { location: "/to-1" }).end();
        }
        waiting.push(res);
        setTimeout(() => {
          if (waiting.includes(res))
            waiting.splice(waiting.indexOf(res), 1)[0]!.writeHead(302, { location: "/to-alone" }).end();
        }, 3000).unref();
        return;
      }
      landed.push(req.url!);
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    await new Promise<void>((r) => twin.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(twin.address() as AddressInfo).port}`;
    try {
      const request = { method: "POST", url: `${base}/twin?token=x`, headers: {}, body: "q" };
      const slots = [{ ref: "session:token", at: ["query:token"] }];
      const query = rd("query", "/twin", { minTier: 2, request, slots });
      saveSite(parseSite({ name: "twin", baseUrl: base, operations: [query] }));
      saveSession("twin", { cookies: [], values: { token: "SECRET-query-token-123" } });
      // This checks redirect safety, not speed: leave room for the runner's concurrent browser tests.
      const r = await call("twin", "query", {}, { maxTier: 2, minIntervalMs: 0 });
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.match(r.reason ?? "", /not following a redirect from http:\/\/127\.0\.0\.1:\d+: .* cannot be told apart/);
      assert.doesNotMatch(JSON.stringify(r), /SECRET-query-token-123/, "the result carries the session's token");
      assert.ok(!landed.includes("/to-1"), `followed anyway: ${landed}`);
    } finally {
      twin.closeAllConnections();
      twin.close();
    }
  });

  test("tier 2 tells its redirect from that of a request the page sent to the same address with another method", async () => {
    const held: ServerResponse[] = [];
    const landed: string[] = [];
    const near = createHttpServer((req, res) => {
      if (req.url === "/") return void res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>");
      if (req.url === "/save" && req.method === "PUT") return void held.push(res);
      if (req.url === "/save") {
        held[0]?.writeHead(302, { location: "/own" }).end();
        return void setTimeout(() => res.writeHead(303, { location: "/mine" }).end(), 200);
      }
      landed.push(req.url!);
      res.writeHead(200, { "content-type": "application/json" }).end('{"items":[{"id":1}]}');
    });
    await new Promise<void>((r) => near.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(near.address() as AddressInfo).port}`;
    try {
      const op = (name: string, method: string) =>
        rd(name, "/", { minTier: 2, request: { method, url: `${base}/${name}`, headers: {}, body: "q" } });
      const first = { ...op("first", "GET"), request: { method: "GET", url: `${base}/first`, headers: {} } };
      saveSite(parseSite({ name: "near", baseUrl: base, operations: [first, op("save", "POST")] }));
      const o = { maxTier: 2 as const, minIntervalMs: 0 };
      const up = await call("near", "first", {}, o);
      assert.equal(up.ok, true, JSON.stringify(up));
      const page = (await openBrowser({ profileDir: profileDir() })).pages().find((p) => p.url() === `${base}/`);
      await page!.evaluate(() => void fetch("/save", { method: "PUT", body: "own" }).catch(() => {}));
      for (const end = Date.now() + 20_000; !held.length; await new Promise((r) => setTimeout(r, 20)))
        assert.ok(Date.now() < end, "the page's own request never came");
      const r = await call("near", "save", {}, o);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.ok(landed.includes("/mine"), `landed on ${landed}`);
    } finally {
      near.closeAllConnections();
      near.close();
    }
  });

  test("a param's default reaches the tier-3 trigger: the page opens with it, not with a literal {page}", async () => {
    site("deftrig", {
      ...rd("items", "/api/items?page=1", { minTier: 3 }),
      slots: [{ param: "page", at: ["query:page"] }],
      params: [{ name: "page", default: "7", required: false }],
      trigger: { url: `${fx.base}/paged?page={page}` },
      match: { path: "/api/items" },
    });
    const r = await call("deftrig", "items", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    const pages = fx.hits.filter((h) => h.url.startsWith("/paged")).map((h) => h.url);
    assert.deepEqual(pages, ["/paged?page=7"], JSON.stringify(r));
    assert.equal(r.tier, 3, JSON.stringify(r));
    assert.deepEqual(r.data, [{ page: "7" }]);
  });

  test("auth at tier 2 re-imports the browser session into the profile and retries once; a write is not resent", async () => {
    site("t2auth", rd("me", "/api/me", { minTier: 2 }), {
      ...rd("save", "/api/me", { minTier: 2 }),
      readOnly: false,
      request: { method: "POST", url: `${fx.base}/api/me`, headers: {}, body: "x=1" },
    });
    const root = mkdtempSync(join(HOME, "everyday-browser-"));
    // the human signs in in their everyday browser; the server honours only that session
    const signIn = (sid: string) => {
      fx.state.sid = sid;
      makeChromiumDb(join(root, "Default"), [{ host_key: "127.0.0.1", name: "sid", value: sid }], { password: "pw" });
    };
    const me = () => fx.hits.filter((h) => h.url === "/api/me").length;
    const o = { maxTier: 2 as const, minIntervalMs: 0, timeoutMs: 5000 };
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([
      { name: "Chrome", family: "chromium", root, password: "pw" },
    ]);
    try {
      signIn("first");
      assert.equal(
        (await importSession("t2auth", `${fx.base}/`, { confirm: async () => true }))?.source,
        "chrome:Default",
      );
      assert.deepEqual((await call("t2auth", "me", {}, o)).data, [{ me: "first" }]);

      signIn("second");
      fx.hits.length = 0;
      const r = await call("t2auth", "me", {}, o);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.tier, 2);
      assert.deepEqual(r.data, [{ me: "second" }]);
      assert.equal(me(), 2, "one retry");

      // logged out with nothing new to import: the same cookies again are not retried, and the hint
      // names the profile to sign in to again, since login would import the same ones
      fx.state.sid = "third";
      fx.hits.length = 0;
      const out = await call("t2auth", "me", {}, o);
      assert.equal(out.class, "auth", JSON.stringify(out));
      assert.match(out.next ?? "", /sign in to 127\.0\.0\.1 in Chrome profile "Default"/);
      assert.equal(me(), 1, "no retry with the same cookies");

      // a write answered 200 with the login page may have run: never resent
      fx.hits.length = 0;
      const w = await call("t2auth", "save", {}, { ...o, allowWrites: true });
      assert.equal(w.class, "auth", JSON.stringify(w));
      assert.equal(me(), 1, "the write was sent once");
    } finally {
      delete process.env.API_ANYTHING_BROWSER_ROOTS;
    }
  });

  test("auth on an op whose domain no person approved importing re-imports nothing from the browser", async () => {
    site("crossauth", rd("me", "/api/me"));
    const root = mkdtempSync(join(HOME, "everyday-browser-"));
    const port = new URL(fx.base).port;
    // approved: localhost's cookies, under this site key; the op is on 127.0.0.1, whose sid the server takes
    makeChromiumDb(
      join(root, "Default"),
      [
        { host_key: "localhost", name: "sid", value: "approved" },
        { host_key: "127.0.0.1", name: "sid", value: "unapproved" },
      ],
      { password: "pw" },
    );
    fx.state.sid = "unapproved";
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([
      { name: "Chrome", family: "chromium", root, password: "pw" },
    ]);
    try {
      await importSession("crossauth", `http://localhost:${port}/`, { confirm: async () => true, pushProfile: false });
      const r = await call("crossauth", "me", {}, t1);
      assert.equal(r.class, "auth", JSON.stringify(r));
      const s = loadSession("crossauth");
      assert.deepEqual(
        s.cookies.map((c) => `${c.domain}=${c.value}`),
        ["localhost=approved"],
      );
      assert.deepEqual(s.imports, [{ domain: "localhost", source: "chrome:Default" }]);
    } finally {
      delete process.env.API_ANYTHING_BROWSER_ROOTS;
    }
  });

  test("a tier-3 read's own request may be sent on by a 307, to its own origin or another", async () => {
    for (const far of [false, true]) {
      const q = far ? "?far=1" : "";
      site(`signed${q ? "far" : ""}`, {
        ...rd("q", `/read${q}`, { minTier: 3, trigger: { url: `${fx.base}/signed-page${q}` } }),
        request: { method: "POST", url: `${fx.base}/read${q}`, headers: {}, body: "final" },
        match: { method: "POST", path: "/read" },
      });
      fx.hits.length = 0;
      fx.otherHits.length = 0;
      const r = await call(`signed${q ? "far" : ""}`, "q", {}, { maxTier: 3, minIntervalMs: 0, timeoutMs: 5000 });
      const posts = (hits: typeof fx.hits) => hits.filter((h) => h.method === "POST").map((h) => `${h.url} ${h.body}`);
      // the check is reached, wherever it is, and then the page asks for the data
      assert.deepEqual(
        [...posts(fx.hits), ...posts(fx.otherHits)].sort(),
        ["/answer initial", `/read${q} final`, `/read${q} initial`],
        JSON.stringify(r),
      );
      assert.equal(posts(fx.otherHits).length, far ? 1 : 0);
      assert.equal(r.tier, 3, JSON.stringify(r));
      assert.deepEqual(r.data, [{ name: "alice" }]);
    }
  });

  test("a tier-3 trigger redirected across hosts to HTTP 429 cools the whole site", async () => {
    site(
      "browserlimit",
      rd("limited", "/redirect-rate", {
        minTier: 3,
        match: { method: "GET", path: "/redirect-rate" },
        trigger: { url: `${fx.base}/redirect-rate` },
      }),
      rd("other", "/landed"),
    );
    const r = await call("browserlimit", "limited", {}, { minIntervalMs: 0 });
    assert.equal(fx.otherHits.filter((h) => h.url === "/redirect-rate").length, 1);
    assert.deepEqual([r.class, r.tier], ["rate", 3], JSON.stringify(r));
    assert.match(r.reason ?? "", /HTTP 429/);
    assert.equal(cooling("browserlimit")?.class, "rate", "a redirected answer is not an operation-only hold");
    const before = fx.hits.length;
    assert.equal((await call("browserlimit", "other", {}, t1)).cooling, true);
    assert.equal(fx.hits.length, before, "the other operation sent nothing");
  });

  test("a remembered tier 3 sent to sign in is auth there, and the call tries tier 1 again, which forgets it", async () => {
    site(
      "lapsed",
      rd("items", "/api/lapsed", { trigger: { url: `${fx.base}/lapsed-page` }, match: { path: "/api/lapsed" } }),
    );
    rememberTier("lapsed", "items", 3);
    const r = await call("lapsed", "items", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.deepEqual(r.data, [{ lapsed: "no" }]);
    assert.match(
      r.reason ?? "",
      /tier 3, remembered from an earlier call, said auth \(HTTP 302 to \/accounts\/login\/\); tried tier 1 again/,
    );
    assert.equal(rememberedTier("lapsed", "items"), undefined, "the escalation is forgotten");
  });

  test("a tier-3 run whose own request was redirected to a sign-in page is auth, whatever the page's path", async () => {
    site(
      "gated",
      rd("items", "/api/lapsed?to=/gate", {
        minTier: 3,
        trigger: { url: `${fx.base}/api/lapsed?to=/gate` },
        match: { path: "/api/lapsed" },
        response: { format: "html", html: { items: "li", fields: {} } },
      }),
    );
    const r = await call("gated", "items", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.equal(r.tier, 3);
    assert.match(r.reason ?? "", /the trigger landed on a sign-in page \(\/gate\)/);
    assert.equal(r.nextCall?.action, "login");
  });

  test("a declared failure from a remembered tier ends the call without retrying at tier 1", async () => {
    site(
      "soft-failure",
      rd("items", "/api/soft-failure", {
        response: { extract: "items", failureWhen: [{ path: "error", op: "nonNull" }] },
      }),
    );
    rememberTier("soft-failure", "items", 2);
    fx.hits.length = 0;
    const r = await call("soft-failure", "items", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.class, "error", JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.equal(r.retry, "no");
    assert.match(r.reason ?? "", /response\.failureWhen/);
    assert.equal(fx.hits.filter((h) => h.url === "/api/soft-failure").length, 1);
    assert.equal(rememberedTier("soft-failure", "items"), 2);
  });

  test("after falling back from a remembered tier, the ladder does not climb back into it: that tier's answer ends the call", async () => {
    site("nowhere", rd("items", "/api/nowhere"));
    rememberTier("nowhere", "items", 2);
    fx.hits.length = 0;
    const r = await call("nowhere", "items", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.equal(r.tier, 2);
    const asked = (chrome: boolean) =>
      fx.hits.filter((h) => h.url === "/api/nowhere" && /Chrome\//.test(String(h.headers["user-agent"])) === chrome)
        .length;
    assert.equal(asked(true), 1, "tier 2 was tried once");
    assert.equal(asked(false), 1, "tier 1 was tried once");
    assert.match(
      r.reason ?? "",
      /tier 2, remembered from an earlier call, said auth .*tried tier 1 again; tier 1 was blocked/,
    );
    assert.equal(rememberedTier("nowhere", "items"), 2, "nothing answered lower, so the escalation stays");
  });
  test("auth at tier 3 re-imports the browser session into the profile and retries once", async () => {
    site(
      "t3auth",
      rd("me", "/api/me", { minTier: 3, trigger: { url: `${fx.base}/me-page` }, match: { path: "/api/me" } }),
    );
    const root = mkdtempSync(join(HOME, "everyday-browser-"));
    const signIn = (sid: string) => {
      fx.state.sid = sid;
      makeChromiumDb(join(root, "Default"), [{ host_key: "127.0.0.1", name: "sid", value: sid }], { password: "pw" });
    };
    const me = () => fx.hits.filter((h) => h.url === "/api/me").length;
    const o = { minIntervalMs: 0, timeoutMs: 5000 };
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([
      { name: "Chrome", family: "chromium", root, password: "pw" },
    ]);
    try {
      signIn("first");
      assert.equal(
        (await importSession("t3auth", `${fx.base}/`, { confirm: async () => true }))?.source,
        "chrome:Default",
      );
      assert.deepEqual((await call("t3auth", "me", {}, o)).data, [{ me: "first" }]);

      signIn("second");
      fx.hits.length = 0;
      const r = await call("t3auth", "me", {}, o);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.tier, 3);
      assert.deepEqual(r.data, [{ me: "second" }]);
      assert.equal(me(), 2, "one retry");

      // logged out with nothing new to import: no retry, and the hint names the profile
      fx.state.sid = "third";
      fx.hits.length = 0;
      const out = await call("t3auth", "me", {}, o);
      assert.equal(out.class, "auth", JSON.stringify(out));
      assert.match(out.next ?? "", /sign in to 127\.0\.0\.1 in Chrome profile "Default"/);
      assert.equal(me(), 1, "no retry with the same cookies");
    } finally {
      delete process.env.API_ANYTHING_BROWSER_ROOTS;
    }
  });

  test("a tier-3 write that ran and was then redirected to a refusal is not sent again by auth recovery", async () => {
    site("t3write", {
      ...rd("save", "/api/save", {
        minTier: 3,
        trigger: { url: `${fx.base}/save-page` },
        match: { method: "POST", path: "/api/save" },
      }),
      readOnly: false,
      request: { method: "POST", url: `${fx.base}/api/save`, headers: {}, body: "x=1" },
    });
    // a session to re-import, so recovery would have something to retry with
    const root = mkdtempSync(join(HOME, "everyday-browser-"));
    makeChromiumDb(join(root, "Default"), [{ host_key: "127.0.0.1", name: "sid", value: "any" }], { password: "pw" });
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([
      { name: "Chrome", family: "chromium", root, password: "pw" },
    ]);
    try {
      assert.equal(
        (await importSession("t3write", `${fx.base}/`, { confirm: async () => true }))?.source,
        "chrome:Default",
      );
      fx.hits.length = 0;
      const r = await call("t3write", "save", {}, { allowWrites: true, minIntervalMs: 0, timeoutMs: 5000 });
      const saves = fx.hits.filter((h) => h.method === "POST" && h.url === "/api/save").length;
      assert.equal(saves, 1, `the write was sent ${saves} times; result ${JSON.stringify(r)}`);
      assert.equal(r.ok, false);
      assert.match(r.next ?? "", /check the site/);
      assert.doesNotMatch(r.next ?? "", /retry once/);
      // the server's 307 would have the page send the write a second time: stopped, and said
      assert.deepEqual(
        fx.hits.filter((h) => h.url === "/api/save?login=1").map((h) => h.method),
        [],
        "the redirect sent the write on",
      );
      assert.equal(r.class, "error", JSON.stringify(r));
      assert.match(r.reason ?? "", /^the site answered this write with a redirect that would send it again: stopped/);
      assert.match(r.next ?? "", /api-anything add t3write save \.\.\. --write/);
    } finally {
      delete process.env.API_ANYTHING_BROWSER_ROOTS;
    }
  });

  test("a tier-3 write whose page sends it twice is performed once, and the result says a repeat was stopped", async () => {
    site("t3twice", {
      ...rd("save", "/api/double", {
        minTier: 3,
        trigger: { url: `${fx.base}/double-page`, steps: [{ action: "click", selector: "#go" }] },
        match: { method: "POST", path: "/api/double" },
      }),
      readOnly: false,
      request: { method: "POST", url: `${fx.base}/api/double`, headers: {}, body: "x=1" },
      response: { format: "json" },
    });
    const r = await call("t3twice", "save", {}, { allowWrites: true, minIntervalMs: 0, timeoutMs: 5000 });
    const posts = (path: string) => fx.hits.filter((h) => h.method === "POST" && h.url === path).length;
    assert.equal(posts("/api/double"), 1, `the write reached the server ${posts("/api/double")} times`);
    assert.equal(posts("/api/companion"), 1, "what else the trigger sends is left alone");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 3);
    assert.match(r.reason ?? "", /sent this write 2 times.* stopped/);
  });

  test("auth at tier 2 from a stale cookie behind a header ref: the jar is refreshed from the profile, one retry", async () => {
    site(
      "t2csrf",
      rd("items", "/api/csrf", {
        minTier: 2,
        request: { method: "GET", url: `${fx.base}/api/csrf`, headers: { "x-csrf": "" } },
        slots: [{ ref: "cookie:ct", at: ["header:x-csrf"] }],
      }),
    );
    // the site rotated its token in the profile; the jar still holds the old one
    await addCookiesToProfile([cookie("ct", "fresh", "127.0.0.1")], profileDir());
    saveSession("t2csrf", { cookies: [cookie("ct", "stale", "127.0.0.1")], values: {} });
    const r = await call("t2csrf", "items", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.deepEqual(r.data, [{ ct: "fresh" }]);
    assert.equal(fx.hits.filter((h) => h.url === "/api/csrf").length, 2, "one retry");
  });

  test("auth at tier 2: a cookie: ref the refreshed jar cannot place is a failed call, not a thrown one", async () => {
    site(
      "t2wrap",
      rd("items", "/api/csrf", {
        minTier: 2,
        request: { method: "GET", url: `${fx.base}/api/csrf`, headers: { "x-wrap": "{}" } },
        slots: [{ ref: "cookie:ct", at: ["header:x-wrap", "json:/token"] }],
      }),
    );
    // with no ct in the jar the slot is skipped; the profile has one, and it has nowhere to go in "{}"
    await addCookiesToProfile([cookie("ct", "fresh", "127.0.0.1")], profileDir());
    saveSession("t2wrap", { cookies: [], values: {} });
    const r = await call("t2wrap", "items", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.reason ?? "", /JSON pointer/);
  });

  test("auth at tier 2 for a read with a session: ref: one trigger run refreshes the value and answers", async () => {
    site(
      "t2token",
      rd("items", "/api/token", {
        minTier: 2,
        request: { method: "GET", url: `${fx.base}/api/token`, headers: { "x-token": "" } },
        slots: [{ ref: "session:x-token", at: ["header:x-token"] }],
        trigger: { url: `${fx.base}/tokened` },
        match: { path: "/api/token" },
      }),
    );
    const o = { minIntervalMs: 0, timeoutMs: 5000 };
    const r = await call("t2token", "items", {}, o);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 3);
    assert.match(r.reason ?? "", /^tier 2 said auth .*refreshed the session/);
    assert.equal((await call("t2token", "items", {}, o)).tier, 2, "the refreshed value serves tier 2");
  });

  test("auth with no login on record gets one attempt from a real page before giving up, and the tier that answers is remembered", async () => {
    site("picky", rd("items", "/api/picky"));
    const o = { minIntervalMs: 0, timeoutMs: 5000 };
    fx.hits.length = 0;
    const r = await call("picky", "items", {}, o);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.deepEqual(r.data, [{ picky: "ok" }]);
    assert.match(r.reason ?? "", /tier 1 said auth with no login on record/);
    // the next call starts where this one got through
    fx.hits.length = 0;
    assert.equal((await call("picky", "items", {}, o)).tier, 2);
    assert.equal(fx.hits.filter((h) => h.url === "/api/picky").length, 1, "tier 1 was not tried again");
  });

  test("when the page says auth too, the call ends exactly as it would have: tier 1's auth and the login hint", async () => {
    // /api/me answers its login page to everyone but the one session it honours
    site("walled", rd("me", "/api/me"));
    fx.state.sid = "nobody-has-this";
    fx.hits.length = 0;
    const r = await call("walled", "me", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.match(r.next ?? "", /api-anything login walled/);
    const fromPage = fx.hits.filter((h) => h.url === "/api/me" && /Chrome\//.test(String(h.headers["user-agent"])));
    assert.equal(fromPage.length, 1, "one attempt from a page, and no trigger run");
  });

  test("a write is never given the page attempt: it ends as tier 1's auth, and no page sent it", async () => {
    // 401 is an answer a write may be retried after, so only the read-only rule keeps this one from the page
    const url = `${fx.base}/api/picky?status=401`;
    site(
      "pickywrite",
      rd("save", "/api/picky", { readOnly: false, request: { method: "POST", url, headers: {}, body: "x=1" } }),
    );
    fx.hits.length = 0;
    const r = await call("pickywrite", "save", {}, { allowWrites: true, minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.equal(r.tier, 1);
    // recovery may send it once more after a 401, with the profile's cookies: that is plain HTTP too
    assert.ok(fx.hits.filter((h) => h.method === "POST").length <= 2);
    assert.equal(
      fx.hits.filter((h) => /Chrome\//.test(String(h.headers["user-agent"]))).length,
      0,
      "no page was opened",
    );
  });

  test("a login that recovery finds counts: with one in the jar by then, auth is the answer and no page is opened", async () => {
    // nothing on record at the start; the Chrome profile holds a login cookie the wall does not care about
    site(
      "pickyin",
      rd("items", "/api/picky", { request: { method: "GET", url: `${fx.base}/api/picky`, headers: {} } }),
    );
    await addCookiesToProfile([cookie("sessionid", "signed-in-elsewhere", "127.0.0.1")], profileDir());
    fx.hits.length = 0;
    const r = await call("pickyin", "items", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.equal(
      fx.hits.filter((h) => /Chrome\//.test(String(h.headers["user-agent"]))).length,
      0,
      "no page was opened",
    );
  });

  test("recovery comes before the page attempt: a fresher cookie in the Chrome profile answers at tier 1", async () => {
    // a session with no source (one saved by an older version), an empty jar, and the cookie only in the profile
    site("legacy", rd("me", "/api/me"));
    fx.state.sid = "profile-only";
    await addCookiesToProfile([cookie("sid", "profile-only", "127.0.0.1")], profileDir());
    saveSession("legacy", { cookies: [], values: {} });
    fx.hits.length = 0;
    const r = await call("legacy", "me", {}, { minIntervalMs: 0, timeoutMs: 5000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.deepEqual(r.data, [{ me: "profile-only" }]);
    const fromPage = fx.hits.filter((h) => h.url === "/api/me" && /Chrome\//.test(String(h.headers["user-agent"])));
    assert.equal(fromPage.length, 0, "the jar was refreshed from the profile and plain HTTP answered");
  });

  test("tier 2 honours timeoutMs", async () => {
    site("t2slow", rd("n", "/never", { minTier: 2 }), rd("up", "/plain", { minTier: 2 }));
    // timeoutMs bounds the wait for the site's answer, not Chrome's first start in this process
    // (many seconds on a busy machine): have the browser up on the origin before the clock starts.
    assert.equal((await call("t2slow", "up", {}, { maxTier: 2, minIntervalMs: 0 })).ok, true);
    const t0 = Date.now();
    const r = await Promise.race([
      call("t2slow", "n", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 1000 }),
      new Promise<"hung">((res) => setTimeout(() => res("hung"), 15_000).unref()),
    ]);
    assert.notEqual(r, "hung", `no answer after ${Date.now() - t0} ms with timeoutMs 1000`);
    if (r !== "hung") {
      assert.match(r.reason ?? "", /no response within 1000 ms \(\d+ ms elapsed since tier 2 page fetch started\)/);
    }
  });

  test("tier 2's timeoutMs is one deadline once Chrome is up: opening the site's page and the fetch share it", async () => {
    // a site whose root page takes 2.5 s to come, and whose API never answers
    const slow = createHttpServer((req, res) => {
      if (req.url !== "/") return;
      setTimeout(
        () => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>slow</title>"),
        2500,
      );
    });
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
    try {
      site("t2up", rd("up", "/plain", { minTier: 2 }));
      assert.equal((await call("t2up", "up", {}, { maxTier: 2, minIntervalMs: 0 })).ok, true, "Chrome is up");
      const request = { method: "GET", url: `${base}/api`, headers: {} };
      saveSite(parseSite({ name: "t2late", baseUrl: base, operations: [rd("n", "/api", { minTier: 2, request })] }));
      const t0 = Date.now();
      const r = await call("t2late", "n", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 3000 });
      const ms = Date.now() - t0;
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.match(r.reason ?? "", /no response within 3000 ms/);
      assert.ok(ms < 4500, `${ms} ms with timeoutMs 3000: the page's 2.5 s were not counted`);
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });

  // The budget is a minute. By the clock alone, 45 s of it have gone when the first answer comes, and the rest
  // once the retry has arrived: a busy machine may not get a retry sent in the second a real wait would leave it.
  test("a transient tier-2 retry shares the original timeout budget", async (t) => {
    let sends = 0;
    let gone = 0;
    const now = performance.now.bind(performance);
    t.mock.method(performance, "now", () => now() + gone);
    const server = createHttpServer((req, res) => {
      if (req.url === "/api") {
        if (++sends > 1) return pass(62_000); // the retry hangs, for as long as it was given
        gone = 45_000;
        res.writeHead(503).end("unavailable");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" }).end("<p>ready</p>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      saveSite(
        parseSite({
          name: "t2retry",
          baseUrl: base,
          operations: ["/up", "/api"].map((path) =>
            rd(path.slice(1), path, {
              minTier: 2,
              request: { method: "GET", url: base + path },
              response: { format: "html" },
            }),
          ),
        }),
      );
      const options = { maxTier: 2, minIntervalMs: 0 } as const;
      assert.equal((await call("t2retry", "up", {}, options)).ok, true);
      const r = await call("t2retry", "api", {}, { ...options, timeoutMs: 60_000 });
      assert.equal(sends, 2, JSON.stringify(r));
      assert.equal(r.class, "error", JSON.stringify(r));
      const given = Number(/no response within (\d+) ms/.exec(r.reason ?? "")?.[1]);
      assert.ok(given <= 15_000, `the retry was given ${given} of the 15000 ms left: ${JSON.stringify(r)}`);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test("a tier-2 page still busy at the deadline is reported as the deadline, not as a stalled page", async () => {
    // the root page's renderer is busy for 1.5 s right after load, so its fetch can't start before a 1 s deadline
    const busy = createHttpServer((req, res) => {
      if (req.url !== "/") return;
      res
        .writeHead(200, { "content-type": "text/html" })
        .end("<!doctype html><script>setTimeout(()=>{for(const e=Date.now()+1500;Date.now()<e;);})</script>");
    });
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(busy.address() as AddressInfo).port}`;
    try {
      site("t2up", rd("up", "/plain", { minTier: 2 }));
      assert.equal((await call("t2up", "up", {}, { maxTier: 2, minIntervalMs: 0 })).ok, true, "Chrome is up");
      const request = { method: "GET", url: `${base}/api`, headers: {} };
      saveSite(parseSite({ name: "t2busy", baseUrl: base, operations: [rd("n", "/api", { minTier: 2, request })] }));
      const r = await call("t2busy", "n", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 1000 });
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.match(r.reason ?? "", /no response within 1000 ms: the page never sent the request/);
      assert.doesNotMatch(r.reason ?? "", /within 2000 ms/);
    } finally {
      busy.closeAllConnections();
      busy.close();
    }
  });

  test("a tier-2 call whose origin page never runs again still ends by its deadline, with nothing sent", async () => {
    let asked = 0;
    const stuck = createHttpServer((req, res) => {
      if (req.url === "/api") asked++;
      // /never is not answered: the page waits for it, and runs nothing, for as long as it is open
      if (req.url !== "/") return;
      const wait = `const x = new XMLHttpRequest(); x.open("GET", "/never", false); x.send();`;
      res
        .writeHead(200, { "content-type": "text/html" })
        .end(`<!doctype html><script>setTimeout(() => {${wait}})</script>`);
    });
    await new Promise<void>((r) => stuck.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(stuck.address() as AddressInfo).port}`;
    let timer: NodeJS.Timeout | undefined;
    try {
      site("t2up", rd("up", "/plain", { minTier: 2 }));
      assert.equal((await call("t2up", "up", {}, { maxTier: 2, minIntervalMs: 0 })).ok, true, "Chrome is up");
      const request = { method: "GET", url: `${base}/api`, headers: {} };
      saveSite(parseSite({ name: "t2stuck", baseUrl: base, operations: [rd("n", "/api", { minTier: 2, request })] }));
      const r = await Promise.race([
        call("t2stuck", "n", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 3000 }),
        new Promise<never>((_, no) => {
          timer = setTimeout(() => no(new Error("the call outlived its deadline")), 30_000);
        }),
      ]);
      assert.equal(r.ok, false, JSON.stringify(r));
      assert.match(r.reason ?? "", /the page (never sent|did not send) the request/);
      assert.equal(asked, 0);
    } finally {
      clearTimeout(timer);
      stuck.closeAllConnections();
      stuck.close();
    }
  });

  test("a cached page that never sends the fetch is replaced, the write goes once, and what the page sends when it wakes never leaves", async () => {
    site("t2stall", rd("up", "/plain", { minTier: 2 }), {
      ...rd("save", "/api/stalled", { minTier: 2 }),
      readOnly: false,
      request: { method: "POST", url: `${fx.base}/api/stalled`, headers: {}, body: "x=1" },
    });
    assert.equal((await call("t2stall", "up", {}, { maxTier: 2, minIntervalMs: 0 })).ok, true, "the page is cached");
    const cached = (await openBrowser({ profileDir: profileDir() })).pages().find((p) => p.url() === `${fx.base}/`);
    assert.ok(cached, "the cached origin page");
    // a renderer that runs nothing for longer than the 2 s a page has to send its fetch, as a stalled one did
    const busy = Date.now() + 3500;
    await cached.evaluate(
      (until) =>
        void setTimeout(() => {
          while (Date.now() < until);
        }),
      busy,
    );
    const r = await call("t2stall", "save", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 4000, allowWrites: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 2);
    assert.equal(r.write, "accepted");
    // past the stall, when the page would run the fetch it was handed
    await new Promise((res) => setTimeout(res, Math.max(0, busy + 800 - Date.now())));
    assert.equal(fx.hits.filter((h) => h.url === "/api/stalled").length, 1, "sent once");
  });

  test("a write given up on never leaves a page kept open for another call, which still gets its answer", async () => {
    // closing the page would stop the late write by itself, so another call's read is still waiting in it
    const held = new Map<string, ServerResponse>();
    let saves = 0;
    const kept = createHttpServer((req, res) => {
      if (req.url === "/api/slow" || req.url === "/stall") return void held.set(req.url, res);
      if (req.url === "/api/save") saves++;
      res.writeHead(200, { "content-type": req.url === "/" ? "text/html" : "application/json" });
      res.end(req.url === "/" ? "<!doctype html><title>kept</title>" : '{"items":[]}');
    });
    await new Promise<void>((r) => kept.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(kept.address() as AddressInfo).port}`;
    const asked = async (url: string) => {
      for (const end = Date.now() + 20_000; !held.has(url); await new Promise((r) => setTimeout(r, 20)))
        assert.ok(Date.now() < end, `${url} was never asked for`);
      return held.get(url)!;
    };
    try {
      const on = (method: string, path: string) => ({ method, url: `${base}${path}`, headers: {} });
      const slow = rd("slow", "", { minTier: 2, request: on("GET", "/api/slow") });
      const save = rd("save", "", {
        minTier: 2,
        readOnly: false,
        request: { ...on("POST", "/api/save"), body: "x=1" },
      });
      saveSite(parseSite({ name: "t2kept", baseUrl: base, operations: [slow, save] }));
      const o = { maxTier: 2 as const, minIntervalMs: 0, timeoutMs: 60_000 };
      const reading = call("t2kept", "slow", {}, o);
      const answer = await asked("/api/slow");
      const page = (await openBrowser({ profileDir: profileDir() })).pages().find((p) => p.url() === `${base}/`);
      assert.ok(page, "the page the read waits in");
      // a synchronous request: the page runs nothing until it is answered
      await page.evaluate(
        () =>
          void setTimeout(() => {
            const x = new XMLHttpRequest();
            x.open("GET", "/stall", false);
            x.send();
          }),
      );
      const stall = await asked("/stall");
      const r = await call("t2kept", "save", {}, { ...o, allowWrites: true });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(saves, 1, "sent from a fresh page");

      stall.end();
      await page.evaluate(() => 0); // it runs again, and the fetch it was handed before this has started
      await new Promise((res) => setTimeout(res, 500));
      assert.equal(page.isClosed(), false, "the page was closed: nothing was tested");
      assert.equal(saves, 1, "the write given up on was sent as well");
      answer.writeHead(200, { "content-type": "application/json" }).end('{"items":[]}');
      const read = await reading;
      assert.equal(read.ok, true, JSON.stringify(read));
    } finally {
      kept.closeAllConnections();
      kept.close();
    }
  });

  test("a second process (CLI next to a running MCP server) can still use tier 2", async () => {
    await closeBrowser();
    site("two", rd("l", "/plain", { minTier: 2 }));
    const holder = `
      import { call } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/execute.ts")).href)};
      const r = await call("two", "l", {}, { minIntervalMs: 0 });
      console.log("HOLDER " + r.ok);
      await new Promise((r) => setTimeout(r, 8000)); // an MCP server stays up with Chrome open
      process.exit(0);
    `;
    const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", holder], {
      cwd: ROOT,
      env: { ...process.env, API_ANYTHING_HOME: HOME },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        p.stdout.on("data", (d) => (/HOLDER true/.test(String(d)) ? resolve() : reject(new Error(String(d)))));
        p.on("close", () => reject(new Error("holder exited")));
      });
      const r = await call("two", "l", {}, { minIntervalMs: 0 });
      assert.equal(
        r.ok,
        true,
        `${r.class}: ${(r.reason ?? "").slice(0, 200)} (reason ${(r.reason ?? "").length} chars)`,
      );
    } finally {
      p.kill();
    }
  });
});
