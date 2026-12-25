/**
 * Event streams through the browser: captured, learned and called at every tier against the fixture's
 * /live/* pages. Their decoding, the classifier and tier 1 are in test/stream.test.ts.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserAvailable, closeBrowser, openBrowser } from "../src/browser.js";
import { call } from "../src/execute.js";
import { parseBody } from "../src/extract.js";
import { addOperation, capturePage, profileDir } from "../src/heal.js";
import { loadSession } from "../src/session.js";
import type { Operation, Site } from "../src/spec.js";
import { STREAM_MAX_MS } from "../src/stream.js";
import { vetShared } from "../src/vet.js";
import { pass } from "./fixture/clock.js";
import { type Fixture, startFixture } from "./fixture/server.js";
import { items, putOp, readSite, recipe, specFile, whileItPasses } from "./fixture/streams.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-stream-browser-"));
process.env.API_ANYTHING_HOME = HOME;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");
const fast = { minIntervalMs: 0 };
const noChrome = !browserAvailable() && "no Chromium browser installed";
after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 10 }));

/** What `api-anything` prints, run from source. */
function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      ["--import", "tsx", CLI, ...args],
      { cwd: ROOT, env: { ...process.env, API_ANYTHING_HOME: HOME } },
      (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

describe("a stream learned and called at every tier", { skip: noChrome }, () => {
  let fx: Fixture;
  before(async () => (fx = await startFixture()));
  after(async () => {
    await closeBrowser();
    await fx.close();
  });
  const SITE = "live";
  let search: Operation;

  test("add learns the fetch-read stream, with no credential in the spec, and tier 1 calls it", async () => {
    const r = await addOperation({
      site: SITE,
      op: "search",
      trigger: { url: `${fx.url}/live/fetch?q={q}` },
      examples: [{ q: "alpha" }, { q: "bravo" }],
      response: recipe,
    });
    search = r.operation;
    assert.equal(search.request.url.split("?")[0], `${fx.url}/api/live/stream`, r.warnings.join("\n"));
    assert.match(search.response.contentType ?? "", /text\/event-stream/);
    assert.ok(search.slots.some((s) => s.ref === "cookie:ct0"));
    const ct0 = loadSession(SITE).cookies.find((c) => c.name === "ct0");
    assert.ok(ct0);
    assert.ok(!readFileSync(specFile(SITE), "utf8").includes(ct0.value), "the spec never holds a credential");
    const res = await call(SITE, "search", { q: "carol" }, fast);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.tier, 1);
    assert.deepEqual(res.data, items("carol"));
  });

  test("tier 2's page fetch and tier 3's trigger run answer it too", async () => {
    for (const tier of [2, 3] as const) {
      putOp(SITE, { ...search, minTier: tier });
      const res = await call(SITE, "search", { q: `tier${tier}` }, fast);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.tier, tier);
      assert.deepEqual(res.data, items(`tier${tier}`));
    }
    putOp(SITE, search);
  });

  test("an EventSource's stream is captured, learned and called", async () => {
    const r = await addOperation({
      site: SITE,
      op: "searchEs",
      trigger: { url: `${fx.url}/live/es?q={q}` },
      examples: [{ q: "alpha" }, { q: "bravo" }],
      response: recipe,
    });
    assert.equal(r.operation.request.url.split("?")[0], `${fx.url}/api/live/es`, r.warnings.join("\n"));
    assert.ok(r.operation.slots.some((s) => s.ref === "cookie:ct0" && s.at[0] === "query:t"));
    for (const tier of [1, 3] as const) {
      putOp(SITE, { ...r.operation, minTier: tier });
      const res = await call(SITE, "searchEs", { q: `es${tier}` }, fast);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.tier, tier);
      assert.deepEqual(res.data, items(`es${tier}`));
    }
  });

  test("capture keeps the stream's body, and inspect reads it with a recipe and as an outline", async () => {
    const c = await capturePage({ url: `${fx.url}/live/fetch?q=alpha` });
    const e = c.exchanges.find((x) => x.request.url.includes("/api/live/stream"));
    if (!e?.response) throw new Error(`no stream captured: ${c.exchanges.map((x) => x.request.url).join(", ")}`);
    assert.ok(e.response.body?.includes("alpha one"), JSON.stringify(e.response));
    assert.equal(e.response.truncated, undefined);
    const read = await cli("inspect", c.id, String(e.id), "--extract", "[*].data.items", "--pick", "name");
    assert.equal(read.code, 0, read.stderr);
    assert.deepEqual(JSON.parse(read.stdout).data, [{ name: "alpha one" }, { name: "alpha two" }]);
    const o = await cli("inspect", c.id, String(e.id), "--outline", "--example", "q=alpha one");
    assert.equal(o.code, 0, o.stderr);
    assert.match(o.stdout, /items/);
  });

  test("a stream the page's DevTools session does not see is not read whole with no cap: the exchange is cut, saying why", async () => {
    // 3 MiB, under the cap: the read that would have buffered it has no cap of its own
    const c = await capturePage({ url: `${fx.url}/live/framed?q=alpha&mb=3` });
    const e = c.exchanges.find((x) => x.request.url.includes("/api/live/plain?mode=big"));
    if (!e?.response) throw new Error(`no stream captured: ${c.exchanges.map((x) => x.request.url).join(", ")}`);
    const shown = JSON.stringify({
      ...e.response,
      body: e.response.body?.slice(0, 80),
      length: e.response.body?.length,
    });
    assert.equal(e.response.body, undefined, shown);
    assert.match(e.response.truncated ?? "", /did not hand the event stream over as it arrived.*not read/, shown);
  });

  test("a capture of a page whose stream never ends, or goes idle, finishes within the bound, marked cut", async () => {
    for (const [page, cut, step] of [
      ["forever", /still open after/, 1000],
      ["idle", /no event for 3 s/, 1000],
    ] as const) {
      const t0 = Date.now();
      const capture = capturePage({ url: `${fx.url}/live/${page}?q=alpha` });
      const c = await whileItPasses(fx, capture, `/api/live/${page}`, step);
      const took = Date.now() - t0;
      const e = c.exchanges.find((x) => x.request.url.includes(`/api/live/${page}`));
      assert.match(e?.response?.truncated ?? "", cut, JSON.stringify(e?.response));
      assert.ok((parseBody(e!.response!.body ?? "") as unknown[]).length >= 2);
      assert.ok(took < STREAM_MAX_MS + 10_000, `${page}: took ${took} ms`);
    }
  });

  test("an endless stream at tiers 2 and 3 answers within its bound, marked cut, with data", async () => {
    const forever: Operation = {
      ...search,
      name: "forever",
      trigger: { url: `${fx.url}/live/forever?q={q}` },
      request: { ...search.request, url: search.request.url.replace("/api/live/stream", "/api/live/forever") },
      match: { ...search.match, path: "/api/live/forever" },
      response: { format: "json", extract: "[*].data" },
    };
    for (const tier of [2, 3] as const) {
      putOp(SITE, { ...forever, minTier: tier });
      const t0 = Date.now();
      // tier 2 reads it in the page, by the page's own clock
      const inPage = async (ms: number) => {
        const ctx = await openBrowser({ profileDir: profileDir() });
        const page = ctx.pages().find((p) => p.url().startsWith(fx.url));
        await page?.evaluate((ahead) => {
          const now = Date.now;
          Date.now = () => now() + ahead;
        }, ms);
      };
      const reading = call(SITE, "forever", { q: `hotel${tier}` }, fast);
      const res = await whileItPasses(fx, reading, "/api/live/forever", 1000, tier === 2 ? inPage : pass);
      const took = Date.now() - t0;
      assert.equal(res.ok, true, JSON.stringify(res).slice(0, 500));
      assert.equal(res.tier, tier);
      assert.deepEqual((res.data as unknown[])[0], { tick: 0, q: `hotel${tier}` });
      assert.match(res.truncated ?? "", /still open after|browser run ended/);
      assert.ok(took < STREAM_MAX_MS + 15_000, `tier ${tier}: took ${took} ms`);
      const read = Number(/still open after ([\d.]+) s/.exec(res.truncated ?? "")?.[1]);
      assert.ok(read * 1000 >= STREAM_MAX_MS - 100, `tier ${tier} read it for ${read} s`);
    }
  });

  test("vetShared says of a stream op what it says of the same request answered as JSON", () => {
    const shared = (o: Operation): Site => ({ name: "live", baseUrl: "https://live.example", operations: [o] });
    const pub = { ...search, request: { ...search.request, url: "https://live.example/api/live/stream?q=alpha" } };
    const json = { ...pub, response: { ...pub.response, contentType: "application/json" } };
    assert.deepEqual(vetShared(shared(pub)), vetShared(shared(json)));
  });

  test("after the stream's field is renamed the call is drift, and heals by recapture", async () => {
    putOp(SITE, search);
    fx.moveStream();
    const res = await call(SITE, "search", { q: "juliet" }, fast);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.healed, true);
    assert.equal(res.heal?.strategy, "recapture");
    assert.deepEqual(res.data, items("juliet"));
    const healed = readSite(SITE).operations.find((o) => o.name === "search")!;
    assert.ok(
      healed.slots.some((s) => s.param === "q" && s.at[0] === "query:query"),
      JSON.stringify(healed.slots),
    );
    const again = await call(SITE, "search", { q: "kilo" }, fast);
    assert.equal(again.tier, 1, JSON.stringify(again));
    assert.deepEqual(again.data, items("kilo"));
  });
});
