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

  // A page takes a while to close on a slow machine, and every ask for the socket route fails until it has
  test("a socket guard that could not go in is asked for again: a little later, and by the next run", async () => {
    sent = [];
    /** a new browser, where asks fail as beside a closing page for `ms` from the first one */
    const failing = async (ms: number) => {
      await closeBrowser();
      const ctx = await openBrowser({ profileDir: profileDir() });
      const ask = ctx.routeWebSocket.bind(ctx);
      let until = 0;
      ctx.routeWebSocket = async (...args) => {
        until ||= Date.now() + ms;
        if (Date.now() < until)
          throw new Error("browserContext.routeWebSocket: Target page, context or browser has been closed");
        return ask(...args);
      };
      return () => {
        until = 1;
      };
    };
    const stopped = async (id: string) => {
      const { exchanges } = await run("POST", id, true);
      assert.equal(exchanges.find((e) => e.request.url.endsWith(`/item?id=${id}`))?.aborted, true, id);
    };

    await failing(300);
    await stopped("later");

    const recover = await failing(60_000);
    await assert.rejects(run("POST", "never", true), /has been closed/);
    recover();
    await stopped("next");
    assert.deepEqual(sent, []);
  });
});
