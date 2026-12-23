/**
 * A POST answered with an event stream is held to what any POST is: never sent to learn it unless pinned as a
 * read, and a write stays a write.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { browserAvailable, closeBrowser } from "../src/browser.js";
import { call } from "../src/execute.js";
import { addOperation } from "../src/heal.js";
import { type Fixture, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-stream-writes-"));
process.env.API_ANYTHING_HOME = HOME;
const fast = { minIntervalMs: 0 };
const noChrome = !browserAvailable() && "no Chromium browser installed";
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10 }));

describe("a streamed POST", { skip: noChrome }, () => {
  const SITE = "live";
  let fx: Fixture;
  before(async () => (fx = await startFixture()));
  after(async () => {
    await closeBrowser();
    await fx.close();
  });

  test("a streamed POST is judged as a plain POST: stopped unless --write or pinned, and a write stays a write", async () => {
    const learn = (path: string, o: { write?: boolean; match?: boolean } = {}) =>
      addOperation({
        site: SITE,
        op: `${path.replace("-", "_")}${o.write ? "_w" : o.match ? "_m" : ""}`,
        trigger: { url: `${fx.url}/live/${path}?q={q}`, steps: [{ action: "click", selector: "#ask" }] },
        examples: [{ q: "alpha" }, { q: "bravo" }],
        ...(o.write ? { write: true } : {}),
        ...(o.match ? { match: { method: "POST", path: `/api/live/${path}` } } : {}),
      });
    const said = async (p: Promise<unknown>) => {
      try {
        await p;
        return "learned";
      } catch (e) {
        return (e as Error).message.replaceAll("ask-plain", "ask").replaceAll("ask_plain", "ask");
      }
    };
    const sent = () => fx.calls.filter((c) => c.method === "POST" && c.path.startsWith("/api/live/ask")).length;
    const before = sent();
    const refusal = await said(learn("ask"));
    assert.equal(refusal, await said(learn("ask-plain")));
    assert.match(refusal, /stopped in the browser/);
    assert.equal(sent(), before, "nothing was sent while learning");

    const [w, wp] = [await learn("ask", { write: true }), await learn("ask-plain", { write: true })];
    assert.equal(sent(), before, "a write is never sent to learn it");
    assert.deepEqual(
      [w.operation.readOnly, w.operation.minTier, w.operation.slots.map((s) => s.ref ?? s.param)],
      [wp.operation.readOnly, wp.operation.minTier, wp.operation.slots.map((s) => s.ref ?? s.param)],
    );
    assert.equal(w.operation.readOnly, false);
    const refused = await call(SITE, w.operation.name, { q: "x" }, fast);
    const refusedPlain = await call(SITE, wp.operation.name, { q: "x" }, fast);
    assert.deepEqual([refused.class, refusedPlain.class], ["refused", "refused"]);
    assert.equal(sent(), before);

    // pinned with --match, both are sent on each learning run and saved as reads
    const [m, mp] = [await learn("ask", { match: true }), await learn("ask-plain", { match: true })];
    assert.deepEqual([m.operation.readOnly, mp.operation.readOnly], [true, true]);
    const read = await call(SITE, m.operation.name, { q: "india" }, fast);
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.ok(JSON.stringify(read.data).includes("asked india"), JSON.stringify(read.data));
  });
});
