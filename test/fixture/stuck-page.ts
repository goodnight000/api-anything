/** A run's page that answers nothing that would end it: the guard over its socket must last as long as it does. */
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { openBrowser, pageFetch } from "../../src/browser.js";
import { capturePage, profileDir } from "../../src/heal.js";
import type { EdgeFixture } from "../edge/browser-surface.fixture.js";
import { hurry, pass } from "./clock.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runsPage(url: string): Promise<Page> {
  const ctx = await openBrowser({ profileDir: profileDir() });
  for (const end = performance.now() + 20_000; performance.now() < end; await sleep(50)) {
    const page = ctx.pages().find((p) => p.url() === url);
    if (page) return page;
  }
  assert.fail(`no page of the run at ${url}`);
}

/** Runs in whichever browser the caller has set up: api-anything's own, or one it is attached to. */
export async function stuckPageKeepsItsGuard(fx: EdgeFixture): Promise<void> {
  const before = fx.wsMessages();
  const run = capturePage({ url: `${fx.url}/chat`, steps: [{ action: "wait", value: "go on" }], write: true });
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
    const page = await runsPage(`${fx.url}/chat`);
    const send = () => page.evaluate(() => document.getElementById("send")!.click());
    // Fault injection: the run's page answers neither the navigation that empties it nor close().
    const goto = page.goto.bind(page);
    close = page.close.bind(page);
    const evaluate = page.evaluate.bind(page) as (fn: unknown, arg?: unknown) => Promise<unknown>;
    const never = new Promise<never>(() => {});
    Object.assign(page, {
      goto: (url: string, o?: Parameters<typeof goto>[1]) => (url === "about:blank" ? never : goto(url, o)),
      // in an attached browser the page is emptied by replacing its history entry
      evaluate: (fn: unknown, arg?: unknown) => (String(fn).includes("about:blank") ? never : evaluate(fn, arg)),
      close: () => never,
    });
    await page.evaluate(() => document.body.append("go on"));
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
}
