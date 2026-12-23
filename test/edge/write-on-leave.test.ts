/**
 * What a page sends as the run that learns a write leaves or closes it (a pagehide beacon, a deferred
 * fetch), and over a socket it opened before: stopped all the same, for as long as the page is open. Each
 * test is a regression for a bug that was fixed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser, pageFetch } from "../../src/browser.js";
import { capturePage, loadCapture, profileDir } from "../../src/heal.js";
import { hurry, pass } from "../fixture/clock.js";
import { type EdgeFixture, startEdgeFixture } from "./browser-surface.fixture.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-edge-leave-"));
process.env.API_ANYTHING_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10 }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(50)) if (fn()) return true;
  return fn();
}

describe("a page that is left or stays open", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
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
  /** A step that lasts until the test calls `goOn` on the run's page: no run is over before what is tested has happened. */
  const HOLD = { action: "wait" as const, value: "go on" };
  const goOn = (page: Page) => page.evaluate(() => document.body.append("go on"));

  for (const [how, what] of [
    ["beacon", "a pagehide beacon"],
    ["keepalive", "a keepalive fetch on pagehide"],
    ["hidden", "a beacon when the page is hidden"],
    ["img", "an image ping on pagehide"],
    ["slow", "a pagehide handler that takes 400 ms to send"],
    ["later", "a deferred fetchLater()"],
  ] as const) {
    test(`capture --write: ${what} never reaches the server when the run ends, and is in the capture`, async (t) => {
      const before = votes().length;
      const r = await capturePage({ url: `${fx.url}/leave-page?how=${how}`, write: true });
      // nothing arriving proves nothing if the page never registered its deferred request
      if (how === "later" && !r.exchanges.some((e) => e.request.url.endsWith("/api/data?name=registered")))
        return t.skip("this Chrome has no fetchLater()");
      await sleep(300); // what a closing page got out arrives after the run has returned
      assert.deepEqual(votes().slice(before), [], "the write was performed while learning it");
      // stopped as the run ended, and still learnable: a write that is only ever sent on leaving
      const stopped = loadCapture(r.id).exchanges.filter((e) => e.request.url.endsWith(`/api/vote?how=${how}`));
      assert.deepEqual(
        stopped.map((e) => e.aborted),
        [true],
      );
    });
  }

  test("capture --write: a beacon a page sends as the run leaves it for the next is aborted and recorded", async () => {
    const before = votes().length;
    // the neutral page is left by a plain load (it has no router): its pagehide fires mid-run
    const r = await capturePage({
      url: `${fx.url}/data-page`,
      softFrom: `${fx.url}/leave-page?how=beacon`,
      write: true,
    });
    await sleep(300);
    assert.deepEqual(votes().slice(before), [], "the write was performed while learning it");
    const beacon = r.exchanges.find((e) => e.request.url.endsWith("/api/vote?how=beacon"));
    assert.deepEqual(
      [beacon?.aborted, beacon?.request.method, beacon?.request.body],
      [true, "POST", "up"],
      JSON.stringify(r.exchanges.map((e) => e.request.url)),
    );
  });

  test("capture --write: a message sent over an already-open WebSocket never reaches the server", async () => {
    const before = fx.wsMessages();
    await capturePage({
      url: `${fx.url}/chat`,
      steps: [
        { action: "fill", selector: "#msg", value: "a private message" },
        { action: "click", selector: "#send" },
      ],
      write: true,
    });
    await sleep(300);
    assert.equal(fx.wsMessages(), before, "the message was sent while learning it");
  });

  test("a page that will neither empty nor close keeps the socket guard until it is really gone, however long that takes", async () => {
    const before = fx.wsMessages();
    const run = capturePage({ url: `${fx.url}/chat`, steps: [HOLD], write: true });
    let close = async () => {};
    let other: Page | undefined;
    // a call in flight for as long as the test: the browser, and the page the run could not close, stay open
    const using = pageFetch({
      origin: fx.url,
      url: `${fx.url}/held-vote`,
      method: "GET",
      headers: {},
      profileDir: profileDir(),
      timeoutMs: 600_000,
    }).catch(() => {});
    try {
      const page = await pageAt("/chat");
      const send = () => page.evaluate(() => document.getElementById("send")!.click());
      // Fault injection: the run's page answers neither the navigation that empties it nor close().
      const goto = page.goto.bind(page);
      close = page.close.bind(page);
      const never = new Promise<never>(() => {});
      Object.assign(page, {
        goto: (url: string, o?: Parameters<typeof goto>[1]) => (url === "about:blank" ? never : goto(url, o)),
        close: () => never,
      });
      await goOn(page);
      await hurry(run);
      assert.equal(page.isClosed(), false, "the page is still open, with its socket");
      // the socket guard used to be dropped 30 s after such a run: time passing does not make a page unable to write
      pass(120_000);
      await sleep(300); // what that set off has run
      await send();
      await sleep(300);
      assert.equal(fx.wsMessages(), before, "a page the run never managed to close sent over its socket");
      // once the page is really gone the guard goes too: it drops every run's sends, so it must not stay
      await close();
      other = await page.context().newPage();
      await other.goto(`${fx.url}/chat`);
      let sent = false;
      for (const end = performance.now() + 5000; !sent && performance.now() < end; await sleep(100)) {
        await other.click("#send");
        sent = fx.wsMessages() > before;
      }
      assert.ok(sent, "the socket guard outlived the run's last page");
    } finally {
      await other?.close();
      fx.release();
      await using;
      await hurry(run).catch(() => {});
      await close().catch(() => {});
    }
  });
});
