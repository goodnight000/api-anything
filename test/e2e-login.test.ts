/**
 * End to end against the offline fixture site: signing in through a window or by importing the everyday
 * browser's session, and what a call answers signed out. In a file of its own, since these empty the
 * profile's cookies, and a window closes the headless Chrome other tests share.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser, runTrigger } from "../src/browser.js";
import { call } from "../src/execute.js";
import { addOperation, profileDir } from "../src/heal.js";
import { importSession, windowLogin } from "../src/login.js";
import { loadSession, saveSession } from "../src/session.js";
import { makeChromiumDb } from "./fixture/cookie-db.js";
import { type Fixture, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-e2e-login-"));
process.env.API_ANYTHING_HOME = HOME;
const SITE = "private";
const fast = { minIntervalMs: 0 };

describe("signing in and out", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
  let fx: Fixture;
  before(async () => (fx = await startFixture()));
  after(async () => {
    await closeBrowser();
    await fx.close();
    rmSync(HOME, { recursive: true, force: true, maxRetries: 5 });
  });
  /** The profile signed in, as the fixture's /login leaves it on its way to /private. */
  const signIn = () =>
    runTrigger({
      url: `${fx.url}/login`,
      profileDir: profileDir(),
      match: (e) => new URL(e.request.url).pathname === "/private",
    });

  test("a login wall served as 200 HTML is auth, with a login hint", async () => {
    await signIn(); // stands in for `api-anything login`
    await addOperation({
      site: SITE,
      op: "secret",
      trigger: { url: `${fx.url}/private` },
      examples: [{}],
      match: { path: "/private" },
    });
    assert.deepEqual((await call(SITE, "secret", {}, fast)).data, { data: { secret: "only for you" } });

    // log out everywhere: the profile and the jar
    await (await openBrowser({ profileDir: profileDir() })).clearCookies();
    saveSession(SITE, { cookies: [], values: {} });
    const res = await call(SITE, "secret", {}, fast);
    assert.equal(res.ok, false);
    assert.equal(res.class, "auth", JSON.stringify(res));
    assert.match(res.next ?? "", /api-anything login private/);
  });

  test("login imports the session from the browser; a revoke + fresh cookie self-heals by re-import", async () => {
    const host = new URL(fx.url).hostname; // 127.0.0.1
    const browserRoot = mkdtempSync(join(tmpdir(), "aa-e2e-browser-"));
    const writeSession = (token: string) =>
      makeChromiumDb(join(browserRoot, "Default"), [{ host_key: host, name: "session", value: token }], {
        password: "pw",
      });
    const first = fx.mintSession();
    writeSession(first);
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([
      { name: "Chrome", family: "chromium", root: browserRoot, password: "pw" },
    ]);
    try {
      // Learn the op while the profile is signed in, so its response format is JSON not the login wall.
      await signIn();
      await addOperation({
        site: SITE,
        op: "secret2",
        trigger: { url: `${fx.url}/private` },
        examples: [{}],
        match: { path: "/private" },
        response: { extract: "data" },
      });

      // login by import: browserless, no Keychain (password injected), no profile push
      const imported = await importSession(SITE, `${fx.url}/`, { pushProfile: false, confirm: async () => true });
      assert.equal(imported?.source, "chrome:Default");
      assert.equal(loadSession(SITE).source, "chrome:Default");

      let res = await call(SITE, "secret2", {}, { ...fast, maxTier: 1 });
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.deepEqual(res.data, { secret: "only for you" });

      // the server logs the session out; the human re-signs in, so the browser DB now holds a fresh cookie
      fx.revoke(first);
      writeSession(fx.mintSession());
      res = await call(SITE, "secret2", {}, { ...fast, maxTier: 1 });
      assert.equal(res.ok, true, JSON.stringify(res), "self-healed by re-importing from the same profile");
    } finally {
      delete process.env.API_ANYTHING_BROWSER_ROOTS;
      rmSync(browserRoot, { recursive: true, force: true });
    }
  });

  test("a window sign-in counts only when a login cookie appears while it is open", async () => {
    const url = `${fx.url}/members`;
    const site = "members";
    // the session a failed window sign-in must leave as it was
    saveSession(site, { cookies: [], values: {}, source: "chrome:Default" });
    /**
     * Open the window, let the user do `act` in it as soon as it shows the site, then close it as the
     * user would. Closing Chrome's last window on Linux or Windows quits it, and a read of a quitting
     * Chrome's jar misses its session cookies (app_session has no expiry; CI's Linux run lost it). Here
     * that holds on every OS, for a read that starts once the page has closed and for one in flight
     * across the close, made sure of by a response just before it: neither may count.
     */
    const inWindow = async (act: (page: Page) => Promise<unknown> = async () => {}) => {
      const pending = windowLogin(site, url, { waitForEnter: false });
      let page: Page | undefined;
      let ctx: Awaited<ReturnType<typeof openBrowser>> | undefined;
      for (let i = 0; i < 300 && !page; i++) {
        await new Promise((r) => setTimeout(r, 100));
        ctx = await openBrowser({ profileDir: profileDir(), headless: false });
        page = ctx.pages().find((p) => p.url() === url);
      }
      assert.ok(page && ctx, "the window opened on the site");
      const shown = page;
      await act(shown);
      // from here every read of the jar answers only once the page has closed, and then empty
      let closed = false;
      let reads = 0;
      shown.once("close", () => {
        closed = true;
      });
      ctx.cookies = () => {
        reads++;
        return new Promise((resolve) => (closed ? resolve([]) : shown.once("close", () => resolve([]))));
      };
      const before = reads;
      await shown.evaluate(() => fetch("/members?late").then((r) => r.text()));
      for (let i = 0; i < 100 && reads === before; i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(reads > before, "a read of the jar is in flight as the window closes");
      await shown.close({ runBeforeUnload: true }); // as a human closing it: the page may ask first
      return pending;
    };

    const nothing = await inWindow();
    assert.equal(nothing.ok, false);
    assert.match(
      !nothing.ok ? nothing.reason : "",
      /no sign-in seen: .*app_session every visitor is given does not count.*the stored session is unchanged/,
    );
    assert.deepEqual(
      loadSession(site),
      { cookies: [], values: {}, source: "chrome:Default", updatedAt: loadSession(site).updatedAt },
      "the previous session is kept as it was",
    );

    const signedIn = await inWindow((page) => page.goto(`${fx.url}/members/signin`));
    assert.equal(signedIn.ok, true, JSON.stringify(signedIn));
    assert.deepEqual(signedIn.ok && signedIn.renewed, ["auth_token"]);
    assert.equal(loadSession(site).source, "window");
    assert.deepEqual(loadSession(site).guestCookies, ["app_session"]);
    assert.ok(loadSession(site).cookies.some((c) => c.name === "auth_token"));

    // the profile already holds the login: opening and closing the window proves nothing about it
    // and a page that asks before it is left still closes: the window's dialog answer lets it go
    const again = await inWindow(async (page) => {
      await page.click("body");
      await page.evaluate(() =>
        addEventListener("beforeunload", (e) => {
          e.preventDefault();
          e.returnValue = "";
        }),
      );
    });
    assert.equal(again.ok, false);
    assert.match(!again.ok ? again.reason : "", /no new sign-in: the window already held auth_token when it opened/);
  });
});
