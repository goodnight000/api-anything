/**
 * Answering a site's cookie-consent question once in api-anything's window: the choice alone is kept,
 * the calls the wall stopped then answer at every tier, and a page learned the first time gets past it.
 * What the wall itself answers is in consent.test.ts. A window closes the headless Chrome, so nothing
 * here runs beside another run.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Page } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser } from "../src/browser.js";
import { call } from "../src/execute.js";
import { profileDir } from "../src/heal.js";
import { learnSite } from "../src/learnsite.js";
import { logout, resolveLoginTarget, windowLogin } from "../src/login.js";
import { loadSession } from "../src/session.js";
import { saveFlights } from "./fixture/flights-site.js";
import { type Fixture, FLIGHTS, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-consent-window-"));
process.env.API_ANYTHING_HOME = HOME;
const fast = { minIntervalMs: 0 };

describe("the window that clears a consent wall", {
  skip: !browserAvailable() && "no Chromium browser installed",
}, () => {
  let fx: Fixture;
  before(async () => {
    fx = await startFixture();
    saveFlights("eu", fx.url);
    saveFlights("eu2", fx.url, 2);
    saveFlights("eu3", fx.url, 3);
  });
  after(async () => {
    await closeBrowser();
    await fx.close();
    rmSync(HOME, { recursive: true, force: true, maxRetries: 5 });
  });

  test("the user answers once in the window: the choice alone is kept, and every tier answers from then on", async () => {
    const before = loadSession("eu");
    const pending = windowLogin("eu", `${fx.url}/eu/flights?q=AMS`, { waitForEnter: false });
    let page: Page | undefined;
    for (let i = 0; i < 300 && !page; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const ctx = await openBrowser({ profileDir: profileDir(), headless: false });
      page = ctx.pages().find((p) => p.url().includes("/eu/consent"));
    }
    assert.ok(page, "the window opened on the consent page");
    await page.click("text=Reject all");
    await page.waitForURL(/\/eu\/flights\?q=AMS/);
    // a read of the jar after the cookie landed, as the window does every half second
    await new Promise((r) => setTimeout(r, 1200));
    await page.close({ runBeforeUnload: true });
    const w = await pending;
    assert.equal(w.ok, true, JSON.stringify(w));
    assert.deepEqual(w.ok && w.kept, ["eu_choice"]);
    const after = loadSession("eu");
    assert.deepEqual(
      after.cookies.map((c) => `${c.name}=${c.value}`),
      ["eu_choice=reject"],
    );
    assert.equal(after.source, before.source, "no sign-in was recorded");

    for (const [site, op, tier] of [
      ["eu", "api", 1],
      ["eu", "page", 1],
      ["eu2", "api", 2],
      ["eu3", "api", 3],
      ["eu3", "page", 3],
      ["eu", "api", 1],
    ] as const) {
      const r = await call(site, op, { q: "AMS" }, fast);
      assert.equal(r.ok, true, `${site} ${op}: ${JSON.stringify(r)}`);
      assert.equal(r.tier, tier);
      assert.equal((r.data as unknown[]).length, FLIGHTS.AMS!.length);
    }
    assert.equal(existsSync(join(HOME, "heals.jsonl")), false, "no heal ran");
  });

  test("for a page learned the first time, the window the hint opens keeps the choice where the next learning reads it", async () => {
    // the profile forgets the choice the last test made: the page shows its consent step again
    await logout("eu");
    const input = {
      site: "eu-loop",
      trigger: `${fx.url}/eu/flights?q={q}`,
      args: { q: "AMS" },
      args2: { q: "BER" },
      args3: { q: "CDG" },
    };
    const walled = await learnSite(input, fast);
    assert.deepEqual([walled.ok, walled.wall], [false, "consent"], JSON.stringify(walled));
    // as written: the command the user is asked to run, and the step an agent over MCP takes
    const command = /api-anything login (.+?) --window/.exec(walled.next ?? "")?.[1];
    assert.ok(command, String(walled.next));
    const [target, flag, name] = command.split(" ");
    assert.equal(flag, "--site");
    assert.equal(name, "eu-loop");
    const url = target!.replace(/^'|'$/g, "");
    assert.deepEqual(walled.nextCall, { action: "login", site: "eu-loop", url, mode: "window" });
    const t = resolveLoginTarget(url, name);
    assert.equal(t.site, "eu-loop", "the window keeps the choice under the name the learning uses");
    const pending = windowLogin(t.site, t.url, { waitForEnter: false });
    let page: Page | undefined;
    for (let i = 0; i < 300 && !page; i++) {
      await new Promise((r) => setTimeout(r, 100));
      page = (await openBrowser({ profileDir: profileDir(), headless: false }))
        .pages()
        .find((p) => p.url().includes("/eu/consent"));
    }
    assert.ok(page, "the window opened on the consent page");
    await page.click("text=Reject all");
    await page.waitForURL(/\/eu\/flights\?q=AMS/);
    await page.close({ runBeforeUnload: true });
    const w = await pending;
    assert.ok(w.ok && w.kept?.includes("eu_choice"), JSON.stringify(w));
    assert.ok(loadSession("eu-loop").cookies.some((c) => c.name === "eu_choice"));
    // learning again, as the hint says, gets past the consent step
    const again = await learnSite(input, fast);
    assert.notEqual(again.wall, "consent", JSON.stringify(again));
    assert.doesNotMatch(again.error ?? "", /cookie-consent/);
  });
});
