/**
 * Two guarded browser runs that start at the same moment: what each page's steps send is stopped, as when it runs
 * alone. Playwright never intercepts a page that is being created as its context's first route goes in, so the
 * second run's page used to send what it liked: the write it was learning, or a read's click that deletes.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Route } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser, routeAll } from "../src/browser.js";
import { capturePage, profileDir } from "../src/heal.js";

const skip = !browserAvailable() && !process.env.REQUIRE_BROWSER && "no Chromium browser";
/** without the fix nearly every round sends one, but it is a race */
const ROUNDS = 4;
/** the requests a busy page sends, one a millisecond */
const BUSY = 600;

describe("two guarded runs at once", { skip }, () => {
  const home = mkdtempSync(join(tmpdir(), "aa-write-race-"));
  const saved = process.env.API_ANYTHING_HOME;
  let server: Server;
  let base = "";
  let sent: string[] = [];
  const run = (method: string, id: string, write: boolean) =>
    capturePage({
      url: `${base}/page?method=${method}&id=${id}`,
      steps: [{ action: "click", selector: "button" }],
      ...(write ? { write } : {}),
    });

  before(async () => {
    process.env.API_ANYTHING_HOME = home;
    server = createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/item") sent.push(`${req.method} ${url.searchParams.get("id")}`);
      if (url.pathname === "/late") return void setTimeout(() => res.end("{}"), 1500);
      if (url.pathname.startsWith("/busy/")) return void res.end(JSON.stringify({ path: url.pathname }));
      if (url.pathname === "/moved") return void res.writeHead(302, { location: "/one" }).end();
      if (url.pathname === "/one") {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.end(`<script>fetch("/busy/0")</script>`);
      }
      if (url.pathname === "/deletes") {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.end(
          `<script>fetch(new URLSearchParams(location.search).get("to"), { method: "DELETE" }).catch(() => {})</script>`,
        );
      }
      if (url.pathname === "/busy") {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.end(
          `<script>let i = 0; const t = setInterval(() => { fetch("/busy/" + i); if (++i === ${BUSY}) clearInterval(t); }, 1)</script>`,
        );
      }
      if (url.pathname === "/slow") {
        res.setHeader("content-type", "text/html");
        return void res.end("<script>fetch('/late')</script>");
      }
      if (url.pathname !== "/page") return void res.end("{}");
      const [method, id] = [url.searchParams.get("method"), url.searchParams.get("id")];
      res.setHeader("content-type", "text/html");
      res.end(`<button onclick="fetch('/item?id=${id}',{method:'${method}'}).catch(()=>{})">go</button>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // the first start asks Chrome for its user agent, which keeps the two runs of a round apart
    await run("POST", "first", true);
  });
  after(async () => {
    await closeBrowser();
    server.close();
    if (saved === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = saved;
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  for (const [what, method, write] of [
    ["writes being learned", "POST", true],
    ["reads whose click deletes", "DELETE", false],
  ] as const)
    test(`two ${what} are both stopped`, async () => {
      sent = [];
      for (let i = 0; i < ROUNDS; i++) {
        await closeBrowser(); // only a context's first route is raced
        const ids = [`a${i}`, `b${i}`];
        const both = await Promise.all(ids.map((id) => run(method, id, write)));
        for (const [n, id] of ids.entries()) {
          const tried = both[n]!.exchanges.find((e) => e.request.url.endsWith(`/item?id=${id}`));
          assert.equal(tried?.aborted, true, `${id}: the click's request was seen and stopped`);
        }
      }
      assert.deepEqual(sent, [], "the server got what the guard stops");
    });

  // Playwright turns a route on page by page, and fails when one of them closes meanwhile: about one ask in three here
  test("a route goes in though another page closes meanwhile, and is there once", async () => {
    const ctx = await openBrowser({ profileDir: profileDir() });
    for (let i = 0; i < 40; i++) {
      // used again: a browser no run holds is closed after 3 s, about as long as this takes on a slow machine
      assert.equal(await openBrowser({ profileDir: profileDir() }), ctx);
      const page = await ctx.newPage();
      const closed = new Promise((r) => setTimeout(() => r(page.close()), i % 4));
      let asked = 0;
      const count = (route: Route) => {
        asked++;
        return route.fulfill({ body: "" });
      };
      await routeAll(ctx, count);
      await closed;
      if (i % 10 === 0) {
        const p = await ctx.newPage();
        await p.goto(`${base}/item?id=routed${i}`);
        await p.close();
        assert.equal(asked, 1);
      }
      // a page still closing fails this too; the handler is gone all the same
      await ctx.unroute("**/*", count).catch(() => {});
    }
  });

  // Playwright never reports some of them: the server had the request, the capture did not
  test("a run with no guard records everything its page sends while guarded runs come and go beside it", async () => {
    const reading = capturePage({ url: `${base}/busy` });
    const ctx = await openBrowser({ profileDir: profileDir() });
    let over = false;
    void reading.finally(() => (over = true)).catch(() => {});
    const passOn = (route: Route) => route.fallback();
    while (!over) {
      await routeAll(ctx, passOn);
      await new Promise((r) => setTimeout(r, 15));
      await ctx.unroute("**/*", passOn).catch(() => {});
      await new Promise((r) => setTimeout(r, 15));
    }
    const [page, ...rest] = (await reading).exchanges;
    assert.equal(page!.request.url, `${base}/busy`);
    const recorded = rest.map((e) => {
      const path = new URL(e.request.url).pathname;
      return `${path} ${e.response?.status} ${e.response?.body === `{"path":"${path}"}`} ${e.request.headers.accept}`;
    });
    assert.deepEqual(
      recorded.sort(),
      Array.from({ length: BUSY }, (_, i) => `/busy/${i} 200 true */*`).sort(),
      "each once, with its answer",
    );
  });

  test("a run with no guard has the page itself, before what the page sent, though routing goes on as it loads", async () => {
    const ctx = await openBrowser({ profileDir: profileDir() });
    const passOn = (route: Route) => route.fallback();
    let over = false;
    const switching = (async () => {
      while (!over) {
        await routeAll(ctx, passOn);
        await ctx.unroute("**/*", passOn).catch(() => {});
      }
    })();
    try {
      for (let i = 0; i < 8; i++) {
        const moved = i % 2 === 1;
        const { exchanges, wait } = await capturePage({ url: `${base}/${moved ? "moved" : "one"}` });
        if (moved) assert.equal(exchanges[0]!.request.url, `${base}/moved`);
        assert.deepEqual(
          exchanges
            .slice(moved ? 1 : 0)
            .map((e) => [e.id, e.resourceType, e.response?.status, (e.response?.body ?? "").slice(0, 9)]),
          [
            [moved ? 2 : 1, "document", 200, "<script>f"],
            [moved ? 3 : 2, "fetch", 200, '{"path":"'],
          ],
        );
        assert.equal(wait?.status, 200);
      }
    } finally {
      over = true;
      await switching;
    }
  });

  // With a route on, Playwright answers every preflight itself, and what the site refuses would be sent
  test("a run with no guard leaves a preflight to the site, which refuses the write", async () => {
    await closeBrowser();
    const asked: string[] = [];
    const api = createServer((req, res) => {
      asked.push(req.method!);
      res.writeHead(403).end();
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    try {
      const to = `http://127.0.0.1:${(api.address() as AddressInfo).port}/item`;
      await capturePage({ url: `${base}/deletes?to=${encodeURIComponent(to)}` });
      assert.deepEqual(asked, ["OPTIONS"]);
    } finally {
      api.close();
    }
  });

  test("a guarded run that starts while other runs' pages close runs as if alone", async () => {
    await closeBrowser();
    sent = [];
    const ids = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const runs = await Promise.all(
      ids.map(async (id, i) => {
        await new Promise((r) => setTimeout(r, i * 60));
        return run("POST", id, true);
      }),
    );
    for (const [i, id] of ids.entries())
      assert.equal(runs[i]!.exchanges.find((e) => e.request.url.endsWith(`/item?id=${id}`))?.aborted, true, id);
    assert.deepEqual(sent, []);
  });

  // Playwright's first socket route fails when a page closes meanwhile, and Playwright keeps that failure for the
  // life of the context: every later guarded run in the browser used to fail too
  test("a browser that cannot take the socket guard is left to its other runs, and the guarded ones take a new one", async () => {
    await closeBrowser();
    sent = [];
    const spoil = async (times: number) => {
      const ctx = await openBrowser({ profileDir: profileDir() });
      // the server side of the context, in this process: where the page that closes is met
      const { _connection } = ctx as unknown as { _connection: { toImpl(x: unknown): Record<string, unknown> } };
      const impl = _connection.toImpl(ctx) as { doExposePlaywrightBinding(): Promise<void> };
      const expose = impl.doExposePlaywrightBinding.bind(impl);
      impl.doExposePlaywrightBinding = async () => {
        if (times-- > 0) throw new Error("Target page, context or browser has been closed");
        return expose();
      };
      return ctx;
    };
    const first = await spoil(1);
    let closed = false;
    first.on("close", () => {
      closed = true;
    });
    const reading = capturePage({ url: `${base}/slow` }).then((r) => ({ r, closed }));
    const guarded = await Promise.all(["x", "y"].map((id) => run("POST", id, true)));
    for (const [i, id] of ["x", "y"].entries())
      assert.equal(guarded[i]!.exchanges.find((e) => e.request.url.endsWith(`/item?id=${id}`))?.aborted, true, id);
    const read = await reading;
    assert.equal(read.r.exchanges.find((e) => e.request.url.endsWith("/late"))?.response?.status, 200);
    assert.deepEqual([read.closed, closed], [false, true], "closed only after its other run had its answer");

    const next = await openBrowser({ profileDir: profileDir() });
    assert.notEqual(next, first);
    await run("POST", "z", true);
    assert.equal(await openBrowser({ profileDir: profileDir() }), next, "the new browser is kept");
    assert.deepEqual(sent, []);
  });
});
