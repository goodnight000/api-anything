/**
 * What a guarded run lets out: nothing of a write that is being learned, whatever sends it (a click, a
 * new tab, a redirect, a page that is going away, an open socket), and nothing of another run's stopped
 * by mistake. Each test is a regression for a bug that was fixed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser, runTrigger, tabsOf } from "../../src/browser.js";
import { addOperation, capturePage, profileDir } from "../../src/heal.js";
import { hurry, pass } from "../fixture/clock.js";
import { type EdgeFixture, startEdgeFixture } from "./browser-surface.fixture.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-edge-guards-"));
process.env.API_ANYTHING_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10 }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(50)) if (fn()) return true;
  return fn();
}

describe("write interception", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
  let fx: EdgeFixture;
  before(async () => (fx = await startEdgeFixture()));
  after(async () => {
    await closeBrowser();
    await fx.close();
  });
  const votes = () => fx.calls.filter((c) => c.startsWith("/api/vote"));
  const pageAt = async (path: string): Promise<Page> => {
    const ctx = await openBrowser({ profileDir: profileDir() });
    const find = () => ctx.pages().find((p) => p.url() === fx.url + path);
    await until(() => !!find(), 20_000);
    const page = find();
    assert.ok(page, `the run's page is at ${path}`);
    return page;
  };
  const clicked = (how: string) =>
    capturePage({
      url: `${fx.url}/vote-page`,
      steps: [{ action: "click", selector: how === "form" ? "#submit" : `#${how}` }],
      write: true,
    });
  const stoppedIn = (r: Awaited<ReturnType<typeof clicked>>, how: string) =>
    r.exchanges.some((e) => e.aborted && e.request.url.endsWith(`/api/vote?how=${how}`));
  /** A step that lasts until the test calls `goOn` on the run's page: no run is over before what is tested has happened. */
  const HOLD = { action: "wait" as const, value: "go on" };
  const goOn = (page: Page) => page.evaluate(() => document.body.append("go on"));

  test("a known write's match aborts it whatever its resource type (image ping)", async () => {
    const before = votes().length;
    // learning itself may refuse (an image request is ranked as noise even with --match); the write must not go out either way
    await addOperation({
      site: "edge",
      op: "vote",
      trigger: { url: `${fx.url}/vote-page`, steps: [{ action: "click", selector: "#img" }] },
      examples: [{}],
      write: true,
      match: { path: "/api/vote" },
    }).catch(() => {});
    assert.equal(votes().length, before, "learning sent the vote");
  });

  for (const [how, what] of [
    ["img", "an image ping (new Image().src, Hacker News style)"],
    ["link", "a link navigation"],
    ["form", "a GET form submission"],
    ["script", "an injected script (JSONP)"],
    ["iframe", "an injected iframe"],
    // still retrying while the run ends: the guard has to outlive the page
    ["retry", "a fetch the page sends again after every failure"],
  ] as const) {
    test(`capture --write: a GET write sent by ${what} during the steps never reaches the server`, async () => {
      const r = await clicked(how);
      assert.deepEqual(
        votes().filter((c) => c.endsWith(`how=${how}`)),
        [],
        "the write was performed while learning it",
      );
      assert.ok(stoppedIn(r, how), "the click did try to send it");
    });
  }

  // Playwright turns interception on page by page: a page still being created when the context's first route goes
  // in is never intercepted, and every request of that run leaves.
  test("two writes learned at the same moment are both stopped", {
    todo: "src/browser.ts opens the run's page before its route is in: the second run's guard is never asked",
  }, async () => {
    const before = votes().length;
    const both = await Promise.all([clicked("img"), clicked("link")]);
    assert.deepEqual(votes().slice(before), [], "a write was performed while learning it");
    assert.deepEqual([stoppedIn(both[0], "img"), stoppedIn(both[1], "link")], [true, true]);
  });

  // routed before Playwright has the new tab's page, so the guard cannot ask whose it is
  for (const [how, what] of [
    ["newtab", "a link that opens in a new tab"],
    ["open", "window.open"],
  ] as const) {
    test(`capture --write: a GET write sent by ${what} never reaches the server, and is recorded as aborted, so it can be learned`, async () => {
      const before = votes().length;
      const r = await clicked(how);
      assert.deepEqual(votes().slice(before), [], "the write was performed while learning it");
      const vote = r.exchanges.find((e) => e.request.url.endsWith(`/api/vote?how=${how}`));
      assert.deepEqual([vote?.aborted, vote?.resourceType], [true, "document"]);
    });
  }

  test("capture --write: a stylesheet the guard allows that is redirected to the write is stopped at the redirect", async () => {
    const before = votes().length;
    const seen = fx.calls.length;
    const r = await capturePage({
      url: `${fx.url}/vote-page`,
      steps: [{ action: "click", selector: "#hop" }],
      write: true,
    });
    assert.ok(
      fx.calls.slice(seen).includes("/safe.css"),
      "the stylesheet itself was allowed, so the redirect happened",
    );
    assert.deepEqual(votes().slice(before), [], "the redirect carried the request to the write");
    const hops = r.exchanges.filter((e) => e.request.url.endsWith("/api/vote?how=hop"));
    assert.deepEqual(
      hops.map((e) => [e.aborted, e.resourceType]),
      [[true, "stylesheet"]],
      "recorded once, as aborted",
    );
  });

  test("capture --write: a new tab that another run's page opens meanwhile is not stopped by this run's guard", async () => {
    const before = votes().length;
    const seen = fx.calls.length;
    let ended = false;
    // The first step loads a stylesheet, which the write guard lets through: once the server has
    // seen it the run is in its steps, where every other GET of its own pages is aborted.
    const steps = [{ action: "click" as const, selector: "#css" }, HOLD];
    const run = capturePage({ url: `${fx.url}/vote-page`, steps, write: true }).finally(() => (ended = true));
    // after the run has started: it holds the browser, which is otherwise closed when idle
    const ctx = await openBrowser({ profileDir: profileDir() });
    const other = await ctx.newPage();
    try {
      await other.goto(`${fx.url}/vote-page?name=other`);
      assert.ok(await until(() => fx.calls.slice(seen).includes("/acting.css"), 20_000), "the run reached its steps");
      const [tab] = await Promise.all([ctx.waitForEvent("page"), other.click("#newtab")]);
      await tab.waitForLoadState();
      await tab.close();
      assert.equal(ended, false, "the run had ended before the other tab opened: nothing was tested");
      assert.deepEqual(votes().slice(before), ["/api/vote?how=newtab"], "this run's guard stopped another run's tab");
    } finally {
      await other.close();
      await goOn(await pageAt("/vote-page")).catch(() => {});
      await run;
    }
  });

  test("another run's new tab still loads after this run's first page has closed while a tab it opened lives on", async () => {
    const before = votes().length;
    let ended = false;
    // Guarded like a write from its step on. Its match never answers, so after the step it waits
    // a few seconds without touching its page, which can be closed under it meanwhile.
    const run = runTrigger({
      url: `${fx.url}/popup?name=mine`,
      steps: [{ action: "click", selector: "#open" }],
      profileDir: profileDir(),
      match: () => false,
      intercept: (_e, acting) => acting,
    }).then(
      () => (ended = true),
      () => (ended = true),
    );
    // after the run has started: it holds the browser, which is otherwise closed when idle
    const ctx = await openBrowser({ profileDir: profileDir() });
    const opened: { close(): Promise<void> }[] = [];
    const onPage = (p: { close(): Promise<void> }) => void opened.push(p);
    ctx.on("page", onPage);
    const other = await ctx.newPage();
    try {
      await other.goto(`${fx.url}/vote-page?name=other`);
      const mine = () => ctx.pages().find((p) => p.url() === `${fx.url}/popup?name=mine`);
      let tabbed = false;
      for (const end = Date.now() + 20_000; !tabbed && Date.now() < end; await sleep(50))
        for (const p of ctx.pages()) tabbed ||= !!mine() && (await p.opener()) === mine();
      assert.ok(tabbed, "the run's page opened its tab");
      await mine()!.close();
      // A tab is reported once its first navigation is over: at its address, or on Chrome's error
      // page when the guard aborted it (Chrome reloads that page a second later, which proves
      // nothing). The run's own tab may be a moment from being held, and a tab opened in that
      // moment is rightly taken for a possible tab of the run: one opened after it must load.
      let loaded = false;
      for (let i = 0; i < 5 && !loaded && !ended; i++) {
        const [tab] = await Promise.all([ctx.waitForEvent("page"), other.click("#newtab")]);
        loaded = tab.url() === `${fx.url}/api/vote?how=newtab`;
        if (!loaded) await sleep(200);
      }
      assert.equal(ended, false, "the run had ended before the other tab loaded: nothing was tested");
      assert.ok(loaded, "this run's guard stopped every tab another run opened once its own first page was gone");
      assert.ok(votes().length > before);
    } finally {
      ctx.off("page", onPage);
      pass(5000); // the run gives a page that went quiet 3 s more for its match
      await run;
      for (const p of [...opened, other]) await p.close().catch(() => {});
    }
  });

  test("the run's only page closes while a tab it opened still has no page: the tab goes with the run, and other runs' tabs load", async () => {
    const before = votes().length;
    const seen = fx.calls.length;
    // Guarded like a write, except that the slow tab's own document may be asked for (and then
    // waits at the server). The match never answers, so the run waits a few seconds without
    // touching its page.
    const run = runTrigger({
      url: `${fx.url}/late-tab-page?name=only`,
      profileDir: profileDir(),
      match: () => false,
      intercept: (e, acting) => acting && !e.request.url.endsWith("/held-vote"),
    }).catch(() => undefined);
    // after the run has started: it holds the browser. The interval is another user of it, so
    // that the browser (and anything the run left behind) is still there once the run is over.
    const ctx = await openBrowser({ profileDir: profileDir() });
    const keep = setInterval(() => void openBrowser({ profileDir: profileDir() }), 1000);
    const other = await ctx.newPage();
    try {
      await other.goto(`${fx.url}/vote-page?name=other`);
      assert.ok(await until(() => fx.calls.slice(seen).includes("/held-vote"), 20_000), "the slow tab was opened");
      await ctx
        .pages()
        .find((p) => p.url() === `${fx.url}/late-tab-page?name=only`)!
        .close();
      pass(5000); // the run gives a page that went quiet 3 s more for its match
      await run;
      // A tab is reported once its first navigation is over: at its address, or on Chrome's error
      // page when a guard aborted it (which Chrome reloads a second later, proving nothing).
      const [tab] = await Promise.all([ctx.waitForEvent("page"), other.click("#newtab")]);
      const landed = tab.url();
      await tab.close();
      assert.equal(landed, `${fx.url}/api/vote?how=newtab`, "what the run left behind aborted another run's tab");
      fx.release(); // the slow tab's document, with a script that POSTs: nobody is left to run it
      await sleep(500);
      assert.deepEqual(votes().slice(before), ["/api/vote?how=newtab"]);
      const open = ctx.pages().map((p) => p.url());
      assert.ok(!open.some((u) => u.includes("/held-vote")), `the run's tab was left open: ${open}`);
    } finally {
      clearInterval(keep);
      await run;
      await other.close().catch(() => {});
    }
  });

  test("when the browser does not say whose a new tab is, its first navigation is still judged, as the run's own", async () => {
    const before = votes().length;
    const seen = fx.calls.length;
    const steps = [
      { action: "click" as const, selector: "#css" }, // the server sees this stylesheet once the steps run
      HOLD,
      { action: "click" as const, selector: "#newtab" },
    ];
    const run = capturePage({ url: `${fx.url}/vote-page`, steps, write: true });
    const tabs = await tabsOf(await openBrowser({ profileDir: profileDir() }));
    const sync = tabs.sync;
    try {
      assert.ok(await until(() => fx.calls.slice(seen).includes("/acting.css"), 20_000), "the run reached its steps");
      // fault injection: from here on, asking the browser for its tabs never answers
      tabs.sync = () => new Promise<void>(() => {});
      await goOn(await pageAt("/vote-page"));
      const r = await hurry(run);
      assert.deepEqual(votes().slice(before), [], "the write was performed while learning it");
      // decided, not left waiting for an answer that never comes: stopped, and in the capture
      const tab = r.exchanges.filter((e) => e.request.url.endsWith("/api/vote?how=newtab"));
      assert.equal(tab[0]?.aborted, true, `the new tab's navigation was never judged: ${JSON.stringify(tab)}`);
    } finally {
      tabs.sync = sync;
      await run.catch(() => {});
    }
  });

  test("the record of who opened which tab keeps nothing of tabs that have closed", async () => {
    await capturePage({ url: `${fx.url}/vote-page`, steps: [{ action: "click", selector: "#newtab" }], write: true });
    // the record lives as long as the browser does: a long-lived server would grow it with every tab
    const tabs = await tabsOf(await openBrowser({ profileDir: profileDir() }));
    assert.ok(await until(() => tabs.openerOf.size === 0, 2000), `${tabs.openerOf.size} closed tabs still on record`);
    assert.deepEqual(Object.keys(tabs).sort(), ["close", "openerOf", "sync", "watchers"], "and no other history");
  });

  test("an app that waits for its shared worker starts, guarded or not", async () => {
    for (const intercept of [undefined, (e: { request: { method: string } }) => e.request.method !== "GET"]) {
      const seen = fx.calls.length;
      const run = runTrigger({ url: `${fx.url}/worker-app?name=app`, profileDir: profileDir(), intercept });
      const started = () => fx.calls.slice(seen).includes("/api/data?name=app");
      assert.ok(await until(started, 20_000), `the app never started ${intercept ? "guarded" : "unguarded"}`);
      // the worker's own script stays open for the run, which takes such a request for a long poll after 3 s
      await sleep(700);
      pass(3000);
      const urls = (await hurry(run)).exchanges.map(
        (e) => new URL(e.request.url).pathname + new URL(e.request.url).search,
      );
      assert.ok(urls.includes("/api/data?name=app"), `${intercept ? "guarded" : "unguarded"}: ${urls}`);
    }
  });

  test("a tab the run's page opened that has no page yet when the run ends is closed with it, and never writes", async () => {
    const before = votes().length;
    const seen = fx.calls.length;
    // guarded like a tier-3 read: the tab's own document (a GET) may load, what it POSTs may not leave
    await runTrigger({
      url: `${fx.url}/late-tab-page`,
      profileDir: profileDir(),
      intercept: (e, acting) => acting && e.request.method !== "GET",
    });
    assert.ok(fx.calls.slice(seen).includes("/held-vote"), "the slow tab was opened");
    fx.release(); // the tab's document arrives only now, with a script that POSTs
    await sleep(500);
    assert.deepEqual(votes().slice(before), [], "the tab wrote once the run's guard was lifted");
    const open = (await openBrowser({ profileDir: profileDir() })).pages().map((p) => p.url());
    assert.deepEqual(
      open.filter((u) => u.includes("/held-vote")),
      [],
      "the tab was left open",
    );
  });

  test("a tab whose opener has closed by the time its page comes is still the run's: what it POSTs mid-run never leaves", async () => {
    const before = votes().length;
    const seen = fx.calls.length;
    let stopped = 0;
    const run = runTrigger({
      url: `${fx.url}/chain-page`,
      steps: [HOLD],
      profileDir: profileDir(),
      intercept: (e, acting) => {
        const stop = acting && e.request.method !== "GET";
        if (stop) stopped++;
        return stop;
      },
    });
    // mid-run: once the slow tab has asked for its document and the tab between has closed itself
    const page = await pageAt("/chain-page");
    assert.ok(await until(() => fx.calls.slice(seen).includes("/held-vote"), 20_000), "the slow tab was opened");
    const between = () =>
      page
        .context()
        .pages()
        .some((p) => p.url().endsWith("/chain-tab"));
    assert.ok(await until(() => !between(), 5000), "the tab between closed itself");
    await sleep(300);
    fx.release();
    assert.ok(await until(() => stopped + votes().length - before > 0, 5000), "the slow tab tried to write mid-run");
    await goOn(page);
    await run;
    await sleep(300);
    assert.deepEqual(votes().slice(before), [], "a tab of the run wrote: its opener was closed, so nobody claimed it");
  });
});
