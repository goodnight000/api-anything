/**
 * What a page sends as it closes can reach its guard after the browser has answered everything else. The page
 * must still be there then: one that closes before the guard has answered lets the request go.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { CDPSession } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser } from "../src/browser.js";
import { capturePage, profileDir } from "../src/heal.js";
import { type EdgeFixture, startEdgeFixture } from "./edge/browser-surface.fixture.js";

const skip = !browserAvailable() && !process.env.REQUIRE_BROWSER && "no Chromium browser";

describe("a request that comes late to its guard", { skip }, () => {
  const home = mkdtempSync(join(tmpdir(), "aa-late-"));
  let edge: EdgeFixture;
  before(async () => {
    process.env.API_ANYTHING_HOME = home;
    edge = await startEdgeFixture();
    // every guard hears of the write a tenth of a second late, as it can on a busy machine
    const ctx = await openBrowser({ profileDir: profileDir() });
    const open = ctx.newCDPSession.bind(ctx);
    ctx.newCDPSession = async (target) => {
      const cdp = await open(target);
      const on = cdp.on.bind(cdp) as (event: string, fn: (e: never) => void) => CDPSession;
      cdp.on = ((event: string, fn: (e: { request?: { url: string } }) => void) =>
        on(event, (e: { request?: { url: string } }) => {
          if (event === "Fetch.requestPaused" && e.request?.url.includes("/api/vote")) setTimeout(() => fn(e), 100);
          else fn(e);
        })) as typeof cdp.on;
      return cdp;
    };
  });
  after(async () => {
    await closeBrowser();
    await edge.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  for (const how of ["beacon", "hidden", "img"])
    test(`${how}: is stopped, and is in the capture`, async () => {
      const seen = edge.calls.length;
      const r = await capturePage({ url: `${edge.url}/leave-page?how=${how}`, write: true });
      await new Promise((done) => setTimeout(done, 300));
      assert.deepEqual(
        edge.calls.slice(seen).filter((c) => c.startsWith("/api/vote")),
        [],
        "the write was performed while learning it",
      );
      assert.equal(r.exchanges.find((e) => e.request.url.endsWith(`/api/vote?how=${how}`))?.aborted, true);
    });
});
