/**
 * What a page sends as it closes can reach its guard after the browser has answered everything else. The page
 * must still be there then: one that closes before the guard has answered lets the request go.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { CDPSession } from "playwright-core";
import { browserAvailable, closeBrowser, openBrowser, runTrigger } from "../src/browser.js";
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

describe("a popup whose page comes while its run closes", { skip }, () => {
  const home = mkdtempSync(join(tmpdir(), "aa-late-tab-"));
  let server: Server;
  let base = "";
  let tab: ServerResponse | undefined;
  let votes = 0;
  before(async () => {
    process.env.API_ANYTHING_HOME = home;
    server = createServer((req, res) => {
      if (req.url === "/tab") {
        tab = res; // held
        return;
      }
      if (req.url === "/vote") votes++;
      res.setHeader("content-type", "text/html");
      res.end(req.url === "/" ? `<button onclick="window.open('/tab')">open</button>` : "");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await closeBrowser();
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test("it is emptied under its guard, not closed as a stray: its last write is stopped", async () => {
    const ctx = await openBrowser({ profileDir: profileDir() });
    // its guard takes longer to attach than the emptied page is watched, as it can on a busy machine
    const open = ctx.newCDPSession.bind(ctx);
    ctx.newCDPSession = async (target) => {
      if ("url" in target && target.url().endsWith("/tab")) await new Promise((r) => setTimeout(r, 600));
      return open(target);
    };
    // its document arrives only once the run has emptied its own page
    ctx.on("page", (p) =>
      p.on("framenavigated", (f) => {
        if (f.url() !== "about:blank" || !tab || tab.writableEnded) return;
        tab.setHeader("content-type", "text/html");
        tab.end(`<script>addEventListener("pagehide", () => navigator.sendBeacon("/vote", "up"))</script>`);
      }),
    );
    const r = await runTrigger({
      url: `${base}/`,
      steps: [{ action: "click", selector: "button" }],
      profileDir: profileDir(),
      intercept: (e) => e.request.url.endsWith("/vote"),
    });
    await new Promise((done) => setTimeout(done, 300));
    assert.ok(tab?.writableEnded, "the popup's page never came: nothing was tested");
    assert.equal(votes, 0, "the popup's write was performed");
    assert.equal(r.exchanges.find((e) => e.request.url.endsWith("/vote"))?.aborted, true);
  });
});
