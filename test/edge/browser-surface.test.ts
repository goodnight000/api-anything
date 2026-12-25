/**
 * Trigger runs on awkward pages (frames, popups, downloads, pages that never go quiet or hang). Each test is a regression for a bug that was fixed.
 * Run: node --import tsx --test test/edge/browser-surface.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import {
  browserAvailable,
  closeBrowser,
  openBrowser,
  PageUnreachable,
  pageFetch,
  runTrigger,
} from "../../src/browser.js";
import { hurry, pass } from "../fixture/clock.js";
import { type EdgeFixture, startEdgeFixture } from "./browser-surface.fixture.js";

const TMP = mkdtempSync(join(tmpdir(), "api-anything-edge-browser-"));
const _fast = { minIntervalMs: 0 };
const noChrome = !browserAvailable() && "no Chromium browser installed";

let homes = 0;
/** A fresh API_ANYTHING_HOME, made current for in-process calls. */
function newHome(): string {
  const h = join(TMP, `home${++homes}`);
  mkdirSync(join(h, "sites"), { recursive: true });
  process.env.API_ANYTHING_HOME = h;
  return h;
}
// the tests before the first newHome() open the browser too, which keeps its user agent in the home
newHome();

/** A read op whose request is GET <path>?name=alice, triggered by a page on the fixture. */
function _op(fx: EdgeFixture, name: string, trigger: string, path = "/api/data", extra: Record<string, unknown> = {}) {
  return {
    name,
    readOnly: true,
    trigger: { url: `${fx.url}${trigger}` },
    match: { method: "GET", path: "/api/data" },
    request: { method: "GET", url: `${fx.url}${path}?name=alice`, headers: {} },
    slots: [{ param: "name", at: ["query:name"] }],
    params: [{ name: "name", example: "alice" }],
    response: { format: "json", extract: "data" },
    ...extra,
  };
}
const _writeSpec = (home: string, fx: EdgeFixture, ops: unknown[], site = "edge") =>
  writeFileSync(join(home, "sites", `${site}.json`), JSON.stringify({ name: site, baseUrl: fx.url, operations: ops }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (fn()) return true;
  return fn();
}
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10 }));

/** A limit a hung call is raced against; it keeps no process alive. */
const late = (ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref());

/* ------------------------------------------------------------ runTrigger */

describe("runTrigger on awkward pages", { skip: noChrome }, () => {
  let fx: EdgeFixture;
  let prof: string;
  before(async () => {
    fx = await startEdgeFixture();
    prof = mkdtempSync(join(TMP, "profile-"));
  });
  after(async () => {
    await closeBrowser();
    await fx.close();
  });
  const data = (r: { exchanges: { request: { url: string }; response?: { body?: string } }[] }, name: string) =>
    r.exchanges.find((e) => e.request.url.includes(`/api/data?name=${name}`));

  describe("what the page asks for is captured", { concurrency: 4 }, () => {
    test("iframe: requests made inside a frame are captured with bodies", async () => {
      const r = await runTrigger({ url: `${fx.url}/iframe?name=frida`, profileDir: prof });
      assert.equal(JSON.parse(data(r, "frida")?.response?.body ?? "{}").data?.name, "frida");
    });

    test("very large page: a 2.4 MB document and a 6.7 MB JSON body come through intact", async () => {
      const r = await runTrigger({ url: `${fx.url}/big-page?name=bigs`, profileDir: prof });
      const big = r.exchanges.find((e) => e.request.url.includes("/api/big"));
      assert.equal(JSON.parse(big?.response?.body ?? "{}").data?.items?.length, 20_000);
      assert.ok((r.exchanges.find((e) => e.resourceType === "document")?.response?.body?.length ?? 0) > 2_000_000);
    });

    test("debounced typeahead (600 ms after fill) is captured", async () => {
      const r = await runTrigger({
        url: `${fx.url}/debounce`,
        steps: [{ action: "fill", selector: "#q", value: "kittens" }],
        profileDir: prof,
      });
      assert.ok(r.exchanges.some((e) => e.request.url.endsWith("/api/search?q=kittens")));
    });

    test("steps wait for the page's first request: a delayed cursor is set before Show more", async () => {
      const after: string[] = [];
      const server = createServer((req, res) => {
        const u = new URL(req.url ?? "/", "http://127.0.0.1");
        if (u.pathname === "/") {
          res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><ul id="posts"></ul>
            <button id="more">Show more</button><script>
              let after = "";
              const load = () => fetch("/api/posts?after=" + encodeURIComponent(after))
                .then((r) => r.json())
                .then((v) => { after = v.next || ""; });
              load();
              document.getElementById("more").onclick = load;
            </script>`);
          return;
        }
        if (u.pathname === "/api/posts") {
          const cursor = u.searchParams.get("after") ?? "";
          after.push(cursor);
          const body = cursor ? { next: "" } : { next: "page2" };
          const send = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
          if (cursor) send();
          else setTimeout(send, 800);
          return;
        }
        res.writeHead(404).end();
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        const r = await runTrigger({
          url: `${base}/`,
          steps: [{ action: "click", selector: "#more" }],
          profileDir: prof,
        });
        assert.deepEqual(after, ["", "page2"], JSON.stringify(r));
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });

    test("the last step's debounced request is captured on a page quiet since before it", async () => {
      const server = createServer((req, res) => {
        if (req.url === "/")
          return void res
            .writeHead(200, { "content-type": "text/html" })
            .end(`<!doctype html><input id="q"><script>fetch("/api/config");let t;document.getElementById("q").oninput =
              (e) => { clearTimeout(t); t = setTimeout(() => fetch("/api/search?q=" + e.target.value), 450); };</script>`);
        res.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      try {
        const r = await runTrigger({
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
          steps: [
            { action: "wait", ms: 600 },
            { action: "fill", selector: "#q", value: "kittens" },
          ],
          profileDir: prof,
        });
        assert.ok(
          r.exchanges.some((e) => e.request.url.endsWith("/api/search?q=kittens")),
          JSON.stringify(r.exchanges.map((e) => e.request.url)),
        );
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });

    test("a run does not wait out its time for the op's request once that failed, was cancelled, or its page is gone", async () => {
      const server = createServer((req, res) => {
        if (req.url === "/api/reset") return void res.destroy();
        if (req.url === "/api/hung") return;
        res.writeHead(200, { "content-type": "text/html" });
        if (req.url === "/reset") return void res.end('<script>fetch("/api/reset").catch(() => {})</script>');
        // a typeahead takes its last request back
        if (req.url === "/cancels")
          return void res.end(
            '<script>const c = new AbortController(); fetch("/api/hung", { signal: c.signal }).catch(() => {}); setTimeout(() => c.abort(), 200)</script>',
          );
        // it leaves once its request is on its way
        if (req.url === "/leaves")
          return void res.end(
            '<script>fetch("/api/hung"); setTimeout(() => { location.href = "/left"; }, 300)</script>',
          );
        res.end("<p>no request here</p>");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      try {
        for (const [page, api, failed] of [
          ["/reset", "/api/reset", /./],
          ["/cancels", "/api/hung", /ERR_ABORTED/],
          ["/leaves", "/api/hung", /./],
        ] as const) {
          const own = (e: { request: { url: string } }) => e.request.url === base + api;
          const pinned = await runTrigger({ url: base + page, match: own, profileDir: prof });
          assert.match(
            pinned.exchanges.find(own)?.failed ?? "",
            failed,
            `${page} sent its request, and why it has no answer`,
          );
          assert.equal(pinned.wait?.ended, "quiet", page);
          const learning = await runTrigger({ url: base + page, needs: (_, open) => open.some(own), profileDir: prof });
          assert.equal(learning.wait?.ended, "quiet", page);
        }
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });

    test("clicking a download link does not break the capture", async () => {
      const r = await runTrigger({
        url: `${fx.url}/dl-page?name=dolly`,
        steps: [{ action: "click", selector: "#dl" }],
        profileDir: prof,
      });
      assert.ok(data(r, "dolly"));
      assert.ok(r.exchanges.some((e) => e.request.url.includes("/file.csv")));
    });

    test("a subresource that never answers (no load event) still yields the data the page fetched", async () => {
      const r = await runTrigger({ url: `${fx.url}/hang-img?name=hank`, profileDir: prof, timeoutMs: 3000 });
      assert.ok(data(r, "hank"));
    });

    test("a data request fired 1.2 s after load (deferred hydration) is captured", async () => {
      const r = await runTrigger({ url: `${fx.url}/late?name=lately`, profileDir: prof });
      assert.ok(data(r, "lately"), `captured: ${r.exchanges.map((e) => e.request.url).join(", ")}`);
    });

    test("a trigger URL that answers with a download is captured, not a thrown 'Download is starting'", async () => {
      const r = await runTrigger({ url: `${fx.url}/file.csv?name=carla`, profileDir: prof });
      assert.ok(r.exchanges.some((e) => e.request.url.includes("/file.csv")));
    });
  });

  test("a step whose selector is gone fails within the budget and names the selector", async () => {
    const t0 = performance.now();
    const run = runTrigger({
      url: `${fx.url}/data-page?name=gone`,
      steps: [{ action: "click", selector: "#gone-button" }],
      profileDir: prof,
      timeoutMs: 30_000,
    });
    const failed = assert.rejects(run, /#gone-button/);
    // Once the page is up, all but 3 s of the budget go: a short one from the start can end before the step begins.
    assert.ok(await until(() => fx.calls.includes("/api/data?name=gone"), 25_000), "the page never loaded");
    const up = performance.now();
    pass(27_000 - (up - t0));
    await failed;
    assert.ok(performance.now() - up < 15_000, "the step was given a budget of its own");
  });

  test("popup: the data request made in a tab the trigger opens is captured, and the tab is closed afterwards", async () => {
    const ctx = await openBrowser({ profileDir: prof });
    const before = ctx.pages().length;
    const r = await runTrigger({
      url: `${fx.url}/popup?name=pop`,
      steps: [{ action: "click", selector: "#open" }],
      profileDir: prof,
    });
    assert.ok(data(r, "pop"), `captured: ${r.exchanges.map((e) => e.request.url).join(", ")}`);
    // a long-lived MCP server would grow by a tab with every such run
    assert.equal(ctx.pages().length, before, "the tab was left open");
  });

  // How such a run ended is asked, not how long it took: on a busy machine the page alone can take seconds.
  test("a page with an open EventSource finishes long before the timeout", async () => {
    const r = await runTrigger({ url: `${fx.url}/sse-page?name=sse`, profileDir: prof });
    assert.ok(data(r, "sse"));
    assert.deepEqual([r.wait?.ended, r.wait?.open], ["quiet", 0], "the open stream held the run up");
    const stream = r.exchanges.find((e) => e.request.url.endsWith("/api/sse"));
    assert.match(stream?.response?.truncated ?? "", /sent no event for 3 s and was still open/);
  });

  test("a page with a 150 ms analytics beacon finishes long before the timeout", async () => {
    const r = await runTrigger({ url: `${fx.url}/beacon-page?name=bea`, profileDir: prof });
    assert.ok(data(r, "bea"));
    assert.equal(r.wait?.ended, "quiet", "the beacons held the run up");
    // one every 150 ms: 40 are the 6 s it may take from the first on
    const sat = r.exchanges.filter((e) => e.request.url.endsWith("/api/beacon")).length;
    assert.ok(sat < 40, `the run sat through ${sat} beacons`);
  });

  test("a page that does not load is said to be unreachable, not a page that sent nothing", async () => {
    const gone = await startEdgeFixture();
    await gone.close();
    await assert.rejects(runTrigger({ url: `${gone.url}/data-page`, profileDir: prof }), PageUnreachable);
  });

  test("a run leaves no timer behind that would keep the process alive", async () => {
    const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    const before = timers();
    await runTrigger({ url: `${fx.url}/data-page?name=tidy`, profileDir: prof });
    // the bound on a call into the page is a 5 s timer: one left running would still be counted here
    assert.ok(await until(() => timers() <= before, 1500), `${timers() - before} timers left behind by the run`);
  });

  test("a page whose renderer hangs: the run still ends, and the browser is free for the next one", async () => {
    const t0 = Date.now();
    const ended = await Promise.race([
      hurry(
        runTrigger({
          url: `${fx.url}/stuck-page?name=stuck`,
          profileDir: prof,
          timeoutMs: 3000,
          intercept: (e, acting) => acting && e.request.method !== "GET",
        }),
      ).then(
        (r) => !!data(r, "stuck"),
        () => true,
      ),
      late(45_000).then(() => "hung"),
    ]);
    assert.equal(ended, true, `after ${Date.now() - t0} ms with timeoutMs 3000`);
    const next = await runTrigger({ url: `${fx.url}/data-page?name=after`, profileDir: prof });
    assert.ok(data(next, "after")?.response?.body);
  });

  test("tier 2 works when the API origin's root redirects to another origin", async () => {
    const fx2 = await startEdgeFixture({ rootRedirect: true });
    try {
      const r = await pageFetch({
        origin: fx2.url,
        url: `${fx2.url}/api/data?name=zed`,
        method: "GET",
        headers: {},
        profileDir: prof,
      });
      assert.equal(r.status, 200);
      assert.equal(JSON.parse(r.body).data.name, "zed");
    } finally {
      await fx2.close();
    }
  });
});
