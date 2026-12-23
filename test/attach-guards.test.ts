/**
 * What a guarded run does differently in a browser the user runs (API_ANYTHING_CDP). The guards are the
 * same code as in api-anything's own browser, where test/write-guards, test/dialogs and test/edge prove
 * them; what is not the same there is tested here:
 * - the run is in a context opened over a DevTools connection, so the routes, the socket guard, the taps
 *   and the service-worker block are installed on that one, beside a context they must not reach;
 * - the browser keeps a page it leaves (the back/forward cache is on), so a page is emptied another way;
 * - the browser's record of tabs holds the user's tabs too;
 * - more than one DevTools client is connected, and a dialog must still be the run's to answer.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { attachLock } from "../src/attach.js";
import { browserChoice, closeBrowser, pageFetch, runTrigger } from "../src/browser.js";
import { call } from "../src/execute.js";
import { parseBody } from "../src/extract.js";
import { addOperation, capturePage, loadCapture, profileDir, writeGuard } from "../src/heal.js";
import { lockPath } from "../src/lock.js";
import { updateSite } from "../src/store.js";
import { type EdgeFixture, startEdgeFixture } from "./edge/browser-surface.fixture.js";
import { type Fixture, startFixture } from "./fixture/server.js";
import { stuckPageKeepsItsGuard } from "./fixture/stuck-page.js";
import {
  freePort,
  sleep,
  startUserBrowser,
  stopUserBrowser,
  type UserBrowser,
  userCookies,
  userSignIn,
  userTabs,
} from "./fixture/user-browser.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-attach-guards-"));
process.env.API_ANYTHING_HOME = HOME;
// before API_ANYTHING_CDP is set: the browser to start for the "user"
const BIN = browserChoice()?.bin;
const USER_COOKIE = "user_own_session=only-the-users";
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10 }));

describe("guarded runs in an attached browser", { skip: !BIN && "no Chromium browser installed" }, () => {
  let fx: Fixture;
  let edge: EdgeFixture;
  let port: number;
  let user: UserBrowser | undefined;
  /** the tab the user had open before api-anything attached */
  let tab: { id: string; url: string };

  before(async () => {
    fx = await startFixture();
    edge = await startEdgeFixture();
    port = await freePort();
    user = await startUserBrowser(BIN!, port, `${fx.url}/list`);
    [tab] = await userTabs(port);
    await userSignIn(port, fx.url, USER_COOKIE);
    process.env.API_ANYTHING_CDP = `http://127.0.0.1:${port}`;
  });
  after(async () => {
    await closeBrowser();
    delete process.env.API_ANYTHING_CDP;
    await stopUserBrowser(user);
    await fx?.close();
    await edge?.close();
    rmSync(lockPath(attachLock(`127.0.0.1:${port}`)), { force: true });
  });
  const votes = () => edge.calls.filter((c) => c.startsWith("/api/vote"));
  const hits = (path: string) => fx.calls.filter((c) => c.path.startsWith(path)).map((c) => `${c.method} ${c.path}`);

  test("a write behind confirm() is learned with the confirm accepted and nothing sent; its tier-3 call sends it once", async () => {
    const r = await addOperation({
      site: "dlg",
      op: "deletePost",
      trigger: { url: `${fx.url}/delete/{id}`, steps: [{ action: "click", selector: "#delete" }] },
      examples: [{ id: "48213" }, { id: "51977" }],
      write: true,
    });
    await sleep(300);
    assert.deepEqual(hits("/api/delete"), [], "learning sent the delete");
    assert.equal(r.operation.request.method, "POST", JSON.stringify(r.operation.request));
    assert.equal(r.operation.trigger.confirms?.length, 1);
    updateSite("dlg", (s) => ({ ...s!, operations: s!.operations.map((o) => ({ ...o, minTier: 3 as const })) }));
    const res = await call("dlg", "deletePost", { id: "60606" }, { minIntervalMs: 0, allowWrites: true });
    assert.deepEqual([res.ok, res.tier], [true, 3], JSON.stringify(res));
    assert.deepEqual(hits("/api/delete"), ["POST /api/delete?id=60606"]);
  });

  test("a page the run leaves unloads before the run ends, whatever it asks or takes: what it sends then is stopped and in the capture", async (t) => {
    for (const how of ["beacon", "keepalive", "hidden", "img", "slow", "later"]) {
      const before = votes().length;
      const r = await capturePage({ url: `${edge.url}/leave-page?how=${how}`, write: true });
      // nothing arriving proves nothing if the page never registered its deferred request
      if (how === "later" && !r.exchanges.some((e) => e.request.url.endsWith("/api/data?name=registered"))) {
        t.diagnostic("this Chrome has no fetchLater()");
        continue;
      }
      await sleep(300); // what a closing page got out arrives after the run has returned
      assert.deepEqual(votes().slice(before), [], `${how}: the write was performed while learning it`);
      assert.deepEqual(
        loadCapture(r.id)
          .exchanges.filter((e) => e.request.url.endsWith(`/api/vote?how=${how}`))
          .map((e) => e.aborted),
        [true],
        how,
      );
    }
    // a page that asks whether to leave is left all the same
    const url = `${fx.url}/unsaved`;
    const r = await runTrigger({
      url,
      steps: [{ action: "click", selector: "#edit" }],
      profileDir: profileDir(),
      intercept: writeGuard(undefined, { url }),
    });
    await sleep(300);
    assert.deepEqual(hits("/api/autosave"), [], "the page's pagehide beacon left");
    assert.deepEqual(
      r.exchanges.filter((e) => e.request.url.endsWith("/api/autosave")).map((e) => e.aborted),
      [true],
    );
  });

  test("the tabs a run's page opens are told from the user's: a write that is one's first navigation is stopped, a late one is closed", async () => {
    const before = votes().length;
    for (const [selector, how] of [
      ["#newtab", "newtab"],
      ["#open", "open"],
    ] as const) {
      const r = await capturePage({
        url: `${edge.url}/vote-page`,
        steps: [{ action: "click", selector }],
        write: true,
      });
      const vote = r.exchanges.find((e) => e.request.url.endsWith(`/api/vote?how=${how}`));
      assert.deepEqual([vote?.aborted, vote?.resourceType], [true, "document"], how);
    }
    // a tab with no page yet when the run ends is closed through the browser's own session
    const seen = edge.calls.length;
    await runTrigger({
      url: `${edge.url}/late-tab-page`,
      profileDir: profileDir(),
      intercept: (e, acting) => acting && e.request.method !== "GET",
    });
    assert.ok(edge.calls.slice(seen).includes("/held-vote"), "the slow tab was opened");
    edge.release(); // the tab's document arrives only now, with a script that POSTs
    await sleep(500);
    assert.deepEqual(votes().slice(before), []);
    assert.ok(!(await userTabs(port)).some((x) => x.url.includes("/held-vote")), "the tab was left open");
    assert.ok(
      (await userTabs(port)).some((x) => x.id === tab.id),
      "the user's tab is open",
    );
  });

  test("a message over a WebSocket, the page's or a popup's, never leaves while a write is learned", async () => {
    await capturePage({
      url: `${edge.url}/chat`,
      steps: [
        { action: "fill", selector: "#msg", value: "a private message" },
        { action: "click", selector: "#send" },
      ],
      write: true,
    });
    // the run stays 2 s on a page that asks for no data: time for the popup's socket to open
    const popup = [{ action: "click" as const, selector: "#popup" }];
    await capturePage({ url: `${edge.url}/chat-popup`, steps: popup, write: true });
    await sleep(300);
    assert.equal(edge.wsMessages(), 0);
    // control: a run that learns no write lets the popup's message out
    await capturePage({ url: `${edge.url}/chat-popup`, steps: popup });
    assert.equal(edge.wsMessages(), 1);
  });

  test("a page that will neither empty nor close keeps the socket guard until it is really gone", () =>
    stuckPageKeepsItsGuard(edge));

  test("a stylesheet the guard allows that is redirected to a write is stopped at the redirect", async () => {
    const before = votes().length;
    const seen = edge.calls.length;
    const r = await capturePage({
      url: `${edge.url}/vote-page`,
      steps: [{ action: "click", selector: "#hop" }],
      write: true,
    });
    assert.ok(edge.calls.slice(seen).includes("/safe.css"), "the stylesheet itself was allowed");
    assert.deepEqual(votes().slice(before), [], "the redirect carried the request to the write");
    assert.deepEqual(
      r.exchanges.filter((e) => e.request.url.endsWith("/api/vote?how=hop")).map((e) => [e.aborted, e.resourceType]),
      [[true, "stylesheet"]],
    );
  });

  test("no service worker is registered in api-anything's context, so none sends a write past the guard", async () => {
    const run = () =>
      runTrigger({ url: `${fx.url}/sw`, profileDir: profileDir(), intercept: (e) => e.request.method !== "GET" });
    // a worker installed on a first visit would answer the second one's fetches
    await run();
    const again = await run();
    assert.deepEqual(hits("/api/sw-write"), [], "no write reached the server");
    assert.ok(again.exchanges.some((e) => e.request.url.endsWith("/api/sw-write") && e.aborted));
    assert.deepEqual(hits("/sw.js"), [], "the page's worker was registered");
  });

  test("an event stream is read as it arrives, by a trigger run and by a page fetch", async () => {
    const run = await runTrigger({
      url: `${fx.url}/live/fetch?q=alpha`,
      profileDir: profileDir(),
      match: (e) => e.request.url.includes("/api/live/stream"),
    });
    const sent = run.exchanges.find((e) => e.request.url.includes("/api/live/stream"))!;
    const fetched = await pageFetch({
      origin: fx.url,
      url: `${fx.url}/api/live/plain?mode=stream&q=alpha`,
      method: "GET",
      headers: {},
      profileDir: profileDir(),
    });
    for (const [what, body, truncated] of [
      ["the run", sent.response?.body, sent.response?.truncated],
      ["the fetch", fetched.body, fetched.truncated],
    ] as const) {
      assert.equal(truncated, undefined, what);
      const events = parseBody(body ?? "", undefined, "text/event-stream") as { event: string; data: unknown }[];
      assert.deepEqual(
        events.map((e) => e.event),
        ["result", "done"],
        what,
      );
      assert.ok(JSON.stringify(events[0]!.data).includes("alpha two"), what);
    }
  });

  test("the runs left the user's tab and cookie as they were, and never sent that cookie", async () => {
    await closeBrowser();
    assert.deepEqual(await userTabs(port), [tab]);
    assert.ok((await userCookies(port)).includes(USER_COOKIE));
    assert.ok(!fx.calls.some((c) => String(c.headers.cookie ?? "").includes("user_own_session")));
    assert.equal(existsSync(profileDir()), false, "api-anything's own profile was never made or opened");
  });
});
