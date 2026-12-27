/**
 * Heal edge cases against small local servers: which args a recapture learns from, what a failed
 * heal leaves behind, what validates a candidate, and that call() never throws.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { browserAvailable, closeBrowser } from "../src/browser.js";
import { call } from "../src/execute.js";
import { addOperation, type CaptureFile, loadCapture, refPart } from "../src/heal.js";
import { parseSite } from "../src/spec.js";
import { loadSite, markStale, saveSite, staleMark } from "../src/store.js";
import type { Exchange } from "../src/types.js";
import { type Fixture, startFixture } from "./fixture/server.js";
import { shareBrowser } from "./fixture/share-browser.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-heal-"));
process.env.API_ANYTHING_HOME = HOME;
const fast = { minIntervalMs: 0 };

async function serve(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; base: string }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A capture of `page` as a browser makes it: the document, then the request its script sends. */
async function captureOf(fx: Fixture, page: string, api: string): Promise<CaptureFile> {
  const exchange = async (id: number, resourceType: string, path: string): Promise<Exchange> => {
    const res = await fetch(`${fx.url}${path}`);
    const body = await res.text();
    const contentType = res.headers.get("content-type") ?? "";
    return {
      id,
      resourceType,
      request: { method: "GET", url: `${fx.url}${path}`, headers: {} },
      response: { status: res.status, headers: { "content-type": contentType }, body, contentType },
    };
  };
  const url = `${fx.url}${page}`;
  return {
    id: `c-heal-${captureCount++}`,
    at: new Date().toISOString(),
    url,
    finalUrl: url,
    cookies: [],
    exchanges: [await exchange(1, "document", page), await exchange(2, "fetch", api)],
  };
}
let captureCount = 0;

describe("add: what it refuses to save, and what it doubts", () => {
  let fx: Fixture;
  before(async () => (fx = await startFixture()));
  after(() => fx.close());

  test("a server that answers both examples with the same data: saved with a warning, and marked unproven", async () => {
    const r = await addOperation({
      site: "stores",
      op: "near",
      examples: [{ city: "Sydney" }, { city: "Hobart" }],
      from: { capture: await captureOf(fx, "/stores?city=Sydney", "/api/stores?city=Sydney") },
      from2: await captureOf(fx, "/stores?city=Hobart", "/api/stores?city=Hobart"),
      response: { extract: "stores" },
    });
    const w = r.warnings.find((x) => /example 1's data/.test(x));
    assert.ok(w, r.warnings.join(" | "));
    assert.match(w, /example 2 \(city=Hobart\) was answered with example 1's data/);
    assert.match(w, /excludes something example 1 returned/);
    assert.deepEqual(r.operation.unproven?.params, ["city"]);
    assert.deepEqual(loadSite("stores")!.site.operations[0]!.unproven, r.operation.unproven);
  });

  test("example 2 changing two params: each is sent alone, and only the one that leaves the answer alone is unproven", async () => {
    const from = { capture: await captureOf(fx, "/stores?city=Sydney&open=yes", "/api/stores?city=Sydney&open=yes") };
    const from2 = await captureOf(fx, "/stores?city=Hobart&open=no", "/api/stores?city=Hobart&open=no");
    const before = fx.calls.length;
    const r = await addOperation({
      site: "stores-filter",
      op: "near",
      examples: [
        { city: "Sydney", open: "yes" },
        { city: "Hobart", open: "no" },
      ],
      from,
      from2,
      response: { extract: "stores" },
    });
    // open=no answered one store to example 1's two, so the whole-answer check sees nothing
    assert.deepEqual(r.operation.unproven?.params, ["city"]);
    assert.match(r.operation.unproven!.reason, /example 1's args with only city=Hobart from example 2 was answered/);
    const w = r.warnings.find((x) => /example 1's data/.test(x));
    assert.ok(w, r.warnings.join(" | "));
    assert.match(w, /may not read city from this request/);
    assert.match(w, /example 2 whose city alone excludes something example 1 returned/);
    // one tier-1 read per changed param, each example 1's args with that one value from example 2
    const probes = fx.calls.slice(before).map((c) => c.path);
    assert.deepEqual(probes.sort(), ["/api/stores?city=Hobart&open=yes", "/api/stores?city=Sydney&open=no"]);
    assert.deepEqual(loadSite("stores-filter")!.site.operations[0]!.unproven, r.operation.unproven);
  });

  test("examples answered with different data prove nothing is ignored: no mark", async () => {
    const r = await addOperation({
      site: "scoped",
      op: "search",
      examples: [{ q: "kittens" }, { q: "puppies" }],
      from: { capture: await captureOf(fx, "/scoped?q=kittens", "/api/scoped?q=kittens") },
      from2: await captureOf(fx, "/scoped?q=puppies", "/api/scoped?q=puppies"),
    });
    assert.equal(r.operation.unproven, undefined);
    assert.equal(
      r.warnings.some((x) => /example 1's data/.test(x)),
      false,
      r.warnings.join(" | "),
    );
  });

  test("allowed values are set at add, must fit the examples, and stay with checks when the op is learned again", async () => {
    const from = async () => ({ capture: await captureOf(fx, "/scoped?q=kittens", "/api/scoped?q=kittens") });
    await assert.rejects(
      addOperation({
        site: "allowed",
        op: "search",
        examples: [{ q: "kittens" }],
        from: await from(),
        allowed: { q: { enum: ["cats", "dogs"] } },
      }),
      /example q=kittens is not a value q allows: it must be one of "cats", "dogs"/,
    );
    await assert.rejects(
      addOperation({
        site: "allowed",
        op: "search",
        examples: [{ q: "kittens" }],
        from: await from(),
        allowed: { page: { max: 5 } },
      }),
      /page is no param of search; its params are q/,
    );
    const r = await addOperation({
      site: "allowed",
      op: "search",
      examples: [{ q: "kittens" }],
      from: await from(),
      allowed: { q: { enum: ["kittens", "puppies"] } },
    });
    assert.deepEqual(r.operation.params[0]!.enum, ["kittens", "puppies"]);
    const site = loadSite("allowed")!.site;
    site.operations[0]!.checks = [{ args: { q: "puppies" }, expect: "result" }];
    site.operations[0]!.links = [{ from: "q", to: { op: "search", arg: "q" } }];
    saveSite(site);
    const again = await addOperation({
      site: "allowed",
      op: "search",
      examples: [{ q: "kittens" }],
      from: await from(),
    });
    assert.deepEqual(again.operation.params[0]!.enum, ["kittens", "puppies"]);
    assert.deepEqual(again.operation.checks, [{ args: { q: "puppies" }, expect: "result" }]);
    assert.deepEqual(again.operation.links, site.operations[0]!.links);
  });

  test("an op learned from a sign-in page is not saved: add says to log in, then add again", async () => {
    await assert.rejects(
      addOperation({
        site: "walled-add",
        op: "secret",
        examples: [{ q: "kittens" }],
        from: { capture: await captureOf(fx, "/stores?city=x", "/private?q=kittens"), id: 2 },
        response: { html: { items: "li", fields: { name: "" } } },
      }),
      // no site "walled-add" yet: the login names the page as typed, keeping its session under the add's name
      /refusing to save .*sign-in page.*api-anything login '[^']+\/stores\?city=x' --site walled-add, then add again/,
    );
    assert.equal(loadSite("walled-add"), undefined);
  });

  test("the page is not learned in place of its request whose answer was not read", async () => {
    // the page's address carries the example too, so it is the one candidate left
    const unread = async (response?: Exchange["response"]) => {
      const capture = await captureOf(fx, "/stores?city=Sydney", "/api/stores?city=Sydney");
      capture.exchanges[1] = { ...capture.exchanges[1]!, response };
      return capture;
    };
    const lost = { status: 200, headers: {}, contentType: "application/json" };
    const add = (capture: CaptureFile, over: Partial<Parameters<typeof addOperation>[0]> = {}) =>
      addOperation({
        site: "unread",
        op: "near",
        examples: [{ city: "Sydney" }],
        from: { capture },
        response: { extract: "stores" },
        ...over,
      });
    const said = (why: RegExp) => (e: Error) => {
      assert.match(e.message, /The page sent GET \/api\/stores, but its answer was not read/);
      assert.match(e.message, why);
      assert.match(e.message, /capture the page again/);
      return true;
    };
    await assert.rejects(add(await unread()), said(/none came before the run ended/));
    await assert.rejects(add(await unread(lost)), said(/the browser gave no body for it/));
    await assert.rejects(add(await unread(), { response: { pick: ["name"] } }), said(/none came/));
    // pinned: the op's own request, and nothing was learned about its answer
    await assert.rejects(add(await unread(), { response: {}, match: { path: "/api/stores" } }), said(/none came/));
    assert.equal(loadSite("unread"), undefined, "nothing was saved");

    // no recipe says what the answer is, so the page may be it: saved, and the add says what it did not see
    const r = await add(await unread(), { response: {} });
    assert.ok(
      r.warnings.some((w) => /The page sent GET \/api\/stores, but its answer was not read/.test(w)),
      r.warnings.join(" | "),
    );
  });

  test("a recipe the data request does not have is saved with both doubts, not blamed on another request", async () => {
    const add = async (site: string, other: Partial<Exchange>) => {
      const capture = await captureOf(fx, "/stores?city=Sydney", "/api/stores?city=Sydney");
      const request = { method: "GET", url: `${fx.url}/api/hint?city=Sydney`, headers: {} };
      capture.exchanges.push({ id: 3, resourceType: "fetch", request, ...other });
      const r = await addOperation({
        site,
        op: "near",
        examples: [{ city: "Sydney" }],
        from: { capture },
        response: { extract: "store" },
      });
      assert.equal(new URL(r.operation.request.url).pathname, "/api/stores");
      const said = r.warnings.join(" | ");
      assert.match(
        said,
        /extract path "store" missing\. Fix --extract.*but its answer was not read/,
        "the recipe first",
      );
      return said;
    };
    // the page took it back, as a typeahead does: nothing was slow
    const cancelled = await add("typo-cancelled", { failed: "net::ERR_ABORTED" });
    assert.match(cancelled, /GET \/api\/hint, but its answer was not read \(it failed or the page cancelled it/);
    assert.doesNotMatch(cancelled, /slow/);
    assert.match(await add("typo-open", {}), /GET \/api\/hint, but its answer was not read \(none came/);
  });

  test("a recipe for JSON is not saved on a page, where every call would answer ok with no data", async () => {
    const capture = await captureOf(fx, "/stores?city=Sydney", "/api/stores?city=Sydney");
    capture.exchanges.pop();
    await assert.rejects(
      addOperation({
        site: "page-only",
        op: "near",
        examples: [{ city: "Sydney" }],
        from: { capture },
        response: { extract: "stores" },
      }),
      /was not saved: --extract and --pick read JSON, and request 1 \(GET \/stores\) answered with a page/,
    );
    assert.equal(loadSite("page-only"), undefined);
  });

  test("a page picked by its id is refused naming the request that went unread, as learn_site picks it", async () => {
    const capture = await captureOf(fx, "/stores?city=Sydney", "/api/stores?city=Sydney");
    capture.exchanges[1] = { ...capture.exchanges[1]!, response: undefined };
    await assert.rejects(
      addOperation({
        site: "page-picked",
        op: "near",
        examples: [{ city: "Sydney" }],
        from: { capture, id: 1 },
        response: { extract: "stores" },
      }),
      /read JSON, and request 1 .*The page sent GET \/api\/stores, but its answer was not read \(none came/,
    );
  });

  test("a JSON recipe on a challenge or a throttled page still says what to do about that", async () => {
    const add = async (status: number, headers: Record<string, string>, body: string) => {
      const capture = await captureOf(fx, "/stores?city=Sydney", "/api/stores?city=Sydney");
      const response = { status, headers: { "content-type": "text/html", ...headers }, body, contentType: "text/html" };
      capture.exchanges = [{ ...capture.exchanges[0]!, response }];
      return addOperation({
        site: "walled-json",
        op: "near",
        examples: [{ city: "Sydney" }],
        from: { capture },
        response: { extract: "stores" },
      });
    };
    const wall = "<html><head><title>Just a moment...</title></head></html>";
    await assert.rejects(add(403, { "cf-mitigated": "challenge" }, wall), /is blocked.*api-anything login .*--window/);
    await assert.rejects(add(429, {}, "<html><body>Too many requests</body></html>"), /is rate.*Wait a few minutes/);
  });

  test("a write is learned from the request that was stopped, whatever a recipe reads in a read beside it", async () => {
    const capture = await captureOf(fx, "/chat?to=alice99", "/api/stores?city=alice99");
    const body = JSON.stringify({ id: "77881234", name: "alice99" });
    const response = { status: 200, headers: {}, body, contentType: "application/json" };
    const headers = { "content-type": "application/json" };
    const sent = JSON.stringify({ to: "alice99", text: "hello there" });
    capture.write = true;
    capture.exchanges[1] = { ...capture.exchanges[1]!, response };
    capture.exchanges.push({
      id: 3,
      resourceType: "fetch",
      request: { method: "POST", url: `${fx.url}/api/send`, headers, body: sent },
      aborted: true,
    });
    const r = await addOperation({
      site: "picked-write",
      op: "send",
      write: true,
      examples: [{ to: "alice99", text: "hello there" }],
      from: { capture },
      response: { pick: ["id"] },
    });
    assert.equal(new URL(r.operation.request.url).pathname, "/api/send");
    assert.equal(r.operation.readOnly, false);
  });

  test("a sign-in or challenge hint names the page as typed, never a captured request's signed address", async () => {
    const SIG = "X-Amz-Signature=5ec7e75ec7e7";
    // the op's request carries a signed query string; the page typed carries none
    await assert.rejects(
      addOperation({
        site: "walled-signed",
        op: "secret",
        examples: [{ q: "kittens" }],
        from: { capture: await captureOf(fx, "/stores?city=x", `/private?q=kittens&${SIG}`), id: 2 },
        response: { html: { items: "li", fields: { name: "" } } },
      }),
      (e: Error) => {
        assert.doesNotMatch(e.message, /5ec7e75ec7e7/, e.message);
        assert.match(e.message, /api-anything login '[^']+\/stores\?city=x' --site walled-signed, then add again/);
        return true;
      },
    );
    // a challenge the page's own document answered with, at a signed address of the site
    const capture = await captureOf(fx, "/stores?city=york", "/api/stores?city=york");
    capture.exchanges[0] = {
      ...capture.exchanges[0]!,
      request: { method: "GET", url: `${fx.url}/stores?city=york&${SIG}`, headers: {} },
      response: {
        status: 403,
        headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
        body: "<html><head><title>Just a moment...</title></head></html>",
        contentType: "text/html",
      },
    };
    capture.exchanges.pop();
    await assert.rejects(
      addOperation({ site: "walled-signed", op: "near", examples: [{ city: "york" }], from: { capture, id: 3 } }),
      (e: Error) => {
        assert.doesNotMatch(e.message, /5ec7e75ec7e7/, e.message);
        assert.match(
          e.message,
          /challenge.*api-anything login '[^']+\/stores\?city=york' --site walled-signed --window/,
        );
        return true;
      },
    );
  });

  test("re-learning an op keeps optional params optional and preserves omit marks inside derived slot lookups", async () => {
    const seen: string[] = [];
    const srv = await serve((req, res) => {
      seen.push(req.url ?? "");
      const u = new URL(req.url!, "http://127.0.0.1");
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/api/resolve") {
        const id = u.searchParams.get("slug") === "bravo" ? "rid-222222" : "rid-111111";
        res.end(JSON.stringify({ resolvedId: id, region: u.searchParams.get("region") }));
        return;
      }
      if (u.pathname === "/api/items") {
        res.end(
          JSON.stringify({
            items: [{ id: u.searchParams.get("id"), filter: u.searchParams.get("filter") }],
          }),
        );
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end("<html><body>ok</body></html>");
    });
    const makeCapture = async (slug: string, region: string, filter: string): Promise<CaptureFile> => {
      const get = async (id: number, resourceType: string, path: string): Promise<Exchange> => {
        const res = await fetch(`${srv.base}${path}`);
        const body = await res.text();
        const contentType = res.headers.get("content-type") ?? "";
        return {
          id,
          resourceType,
          request: { method: "GET", url: `${srv.base}${path}`, headers: {} },
          response: { status: res.status, headers: { "content-type": contentType }, body, contentType },
        };
      };
      const lookup = await get(2, "fetch", `/api/resolve?slug=${slug}&region=${region}`);
      const resolvedId = (JSON.parse(lookup.response!.body!) as { resolvedId: string }).resolvedId;
      const page = `/p/${slug}?region=${region}&filter=${filter}`;
      return {
        id: `c-relearn-${captureCount++}`,
        at: new Date().toISOString(),
        url: `${srv.base}${page}`,
        finalUrl: `${srv.base}${page}`,
        cookies: [],
        exchanges: [
          await get(1, "document", page),
          lookup,
          await get(3, "fetch", `/api/items?id=${resolvedId}&filter=${filter}`),
        ],
      };
    };
    try {
      const cap1 = await makeCapture("alpha", "emea", "active");
      const cap2 = await makeCapture("bravo", "apac", "draft");
      const baseInput = {
        site: "relearn-omits",
        op: "items",
        examples: [
          { slug: "alpha", region: "emea", filter: "active" },
          { slug: "bravo", region: "apac", filter: "draft" },
        ] as [Record<string, string>, Record<string, string>],
        from: { capture: cap1, id: 3 },
        from2: cap2,
        response: { extract: "items" },
      };
      await addOperation(baseInput);
      const site = loadSite("relearn-omits")!.site;
      const op = site.operations[0]!;
      op.params = op.params.map((p) => (p.name === "region" || p.name === "filter" ? { ...p, required: false } : p));
      op.slots = op.slots.map((s) => {
        if (s.param === "filter" && s.at[0] === "query:filter") return { ...s, omit: true };
        if (s.from) {
          return {
            ...s,
            from: {
              ...s.from,
              slots: s.from.slots.map((l) => (l.param === "region" ? { ...l, omit: true } : l)),
            },
          };
        }
        return s;
      });
      saveSite(site);

      // Re-learning must keep required: false on both optional params and omit: true on both top-level and lookup slots.
      const again = await addOperation(baseInput);
      assert.equal(again.operation.params.find((p) => p.name === "slug")?.required, true);
      assert.equal(again.operation.params.find((p) => p.name === "region")?.required, false);
      assert.equal(again.operation.params.find((p) => p.name === "filter")?.required, false);
      assert.equal(again.operation.slots.find((s) => s.param === "filter")?.omit, true);
      const derived = again.operation.slots.find((s) => s.from);
      assert.ok(derived?.from, "expected a derived slot");
      assert.equal(derived.from.slots.find((l) => l.param === "region")?.omit, true);

      seen.length = 0;
      const out = await call("relearn-omits", "items", { slug: "alpha" }, fast);
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.deepEqual(seen, ["/api/resolve?slug=alpha", "/api/items?id=rid-111111"]);
      assert.deepEqual(out.data, [{ id: "rid-111111", filter: null }]);
    } finally {
      srv.server.close();
    }
  });
});

describe("refPart: the text a templated ref holds in a leaf the page sent", () => {
  /** What refPart was: one lazy wildcard per hole, which backtracks through every split of a leaf that does not fit. */
  const byRegex = (template: string, ref: string, leaf: string): string | undefined => {
    const re = template
      .split(/(\{\{|\}\}|\{[^{}]+\})/)
      .map((p) =>
        p === "{{"
          ? "\\{"
          : p === "}}"
            ? "\\}"
            : p === `{${ref}}`
              ? "(.*?)"
              : /^\{[^{}]+\}$/.test(p)
                ? ".*?"
                : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("");
    return new RegExp(`^${re}$`, "s").exec(leaf)?.[1];
  };

  test("a leaf that does not fit is read in time linear in its length, whatever the holes", () => {
    const timed = (template: string, leaf: string) => {
      const t0 = performance.now();
      assert.equal(refPart(template, "session:t", leaf), undefined);
      return performance.now() - t0;
    };
    const dots = timed("{session:t}.{a}.{b}!", ".".repeat(5000));
    assert.ok(dots < 250, `3 holes on 5000 dots: ${Math.round(dots)} ms`);
    const letters = timed("{session:t}{q}{q}{q}{q}{q}{q}!", "a".repeat(48));
    assert.ok(letters < 50, `7 holes on 48 letters: ${Math.round(letters)} ms`);
    const long = timed("{session:t}.{a}.{b}.{c}.{d}.{e}.{f}!", ".".repeat(1_000_000));
    assert.ok(long < 250, `7 holes on a million dots: ${Math.round(long)} ms`);
  });

  test("the answers are the lazy pattern's", () => {
    assert.equal(refPart("v1:{session:t}", "session:t", "v1:abc"), "abc");
    assert.equal(refPart("{session:t}.{a}.{b}!", "session:t", "x.y.z!"), "x");
    assert.equal(refPart("{session:t}.{a}.{b}!", "a", "x.y.z!"), "y");
    assert.equal(refPart("{session:t}.{a}.{b}!", "b", "x.y.z.w!"), "z.w");
    assert.equal(refPart("{a}{session:t}", "a", "xy"), "");
    assert.equal(refPart("{a}{session:t}", "session:t", "xy"), "xy");
    assert.equal(refPart("{{{session:t}}}", "session:t", "{k}"), "k");
    assert.equal(refPart("{session:t}", "session:t", "line1\nline2"), "line1\nline2");
    assert.equal(refPart("a{session:t}a", "session:t", "a"), undefined, "the ends may not overlap");
    assert.equal(refPart("v1:{session:t}", "session:t", "v2:abc"), undefined);
    assert.equal(refPart("{session:t}.{a}!", "session:t", "x.y"), undefined);
    assert.equal(refPart("v1:{a}", "session:t", "v1:abc"), undefined, "a ref the template does not hold");
    assert.equal(refPart("q={session:t}", "session:t", "q=a%20b", "url"), "a b");
    assert.equal(refPart("q={session:t}", "session:t", "q=%E0%A4%A", "url"), "%E0%A4%A", "a bad escape stays raw");
    assert.equal(refPart('"{session:t}"', "session:t", '"a\\"b"', "json"), 'a"b');
  });

  test("the scan and the lazy pattern agree on random templates and leaves", () => {
    // a small alphabet, so that literals recur inside the holes' text and every split is in play
    let seed = 0x2f6e2b1;
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % n;
    };
    const text = (max: number) => Array.from({ length: rand(max + 1) }, () => "ab.{}"[rand(5)]!).join("");
    const piece = () => [() => "{h}", () => "{o}", () => "{{", () => "}}", () => "ab."[rand(3)]!][rand(5)]!();
    let fit = 0;
    for (let i = 0; i < 100_000; i++) {
      const template = Array.from({ length: 1 + rand(7) }, piece).join("");
      const leaf = text(8);
      const want = byRegex(template, "h", leaf);
      assert.equal(refPart(template, "h", leaf), want, JSON.stringify({ template, leaf }));
      if (want !== undefined) fit++;
    }
    assert.ok(fit > 5000, `only ${fit} leaves fit a template`);
  });
});

// each test has a site and a server of its own, and most of its time is a page's waits: they run side by side
describe("heal", { skip: !browserAvailable() && "no Chromium browser installed", concurrency: 5 }, () => {
  before(shareBrowser);
  const servers: Server[] = [];
  const fixtures: Fixture[] = [];
  after(async () => {
    await closeBrowser();
    for (const f of fixtures) await f.close();
    for (const s of servers) {
      s.closeAllConnections();
      s.close();
    }
    rmSync(HOME, { recursive: true, force: true, maxRetries: 5 });
  });

  // A search API that renames q -> term after a deploy; the page JS follows along.
  const search = async (version = "v1") => {
    const site = { version, pageLoads: 0, base: "" };
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      const key = site.version === "v1" ? "q" : site.version === "v2" ? "term" : "gone";
      if (u.pathname.startsWith("/api/")) {
        if (!u.searchParams.has(key))
          return void res.writeHead(400, { "content-type": "application/json" }).end('{"error":"unknown argument"}');
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(
          JSON.stringify({ results: [{ q: u.searchParams.get(key), page: u.searchParams.get("page") }, { q: "x" }] }),
        );
      }
      site.pageLoads++;
      res.writeHead(200, { "content-type": "text/html" });
      if (site.version === "v3") return void res.end("<html><body>search is down</body></html>");
      res.end(`<html><body><script>const p=new URLSearchParams(location.search);
fetch("/api/search?${key}="+encodeURIComponent(p.get("q"))+"&page="+encodeURIComponent(p.get("page")||"1"))</script></body></html>`);
    });
    servers.push(server);
    return Object.assign(site, { base });
  };

  test("recapture with an omitted optional arg keeps every param's slot (defaults filled)", async () => {
    const fx = await search();
    await addOperation({
      site: "s1",
      op: "search",
      trigger: { url: `${fx.base}/s?q={q}&page={page}` },
      examples: [
        { q: "hello", page: "100" },
        { q: "world", page: "200" },
      ],
      response: { extract: "results" },
    });
    const site = loadSite("s1")!.site;
    site.operations[0]!.params[1] = { ...site.operations[0]!.params[1]!, required: false, default: "100" };
    site.operations[0]!.links = [{ from: "q", to: { op: "search", arg: "q" } }];
    saveSite(site);
    fx.version = "v2";
    const r = await call("s1", "search", { q: "cats" }, fast);
    assert.equal(r.healed, true, JSON.stringify(r));
    const op = loadSite("s1")!.site.operations[0]!;
    assert.deepEqual(op.links, site.operations[0]!.links);
    assert.deepEqual([...new Set(op.slots.flatMap((s) => (s.param ? [s.param] : [])))].sort(), ["page", "q"]);
    const later = await call("s1", "search", { q: "dogs", page: "250" }, fast);
    assert.deepEqual((later.data as unknown[])[0], { q: "dogs", page: "250" });
  });

  test("a healed op still leaves out the key its spec says to omit, renamed or not, at tier 2 too", async () => {
    const fx = await search();
    await addOperation({
      site: "omits",
      op: "search",
      trigger: { url: `${fx.base}/s?q={q}&page={page}` },
      examples: [
        { q: "hello", page: "100" },
        { q: "world", page: "200" },
      ],
      response: { extract: "results" },
    });
    const site = loadSite("omits")!.site;
    const was = site.operations[0]!;
    was.params[1] = { ...was.params[1]!, required: false };
    was.slots = was.slots.map((s) => (s.param === "page" && s.at[0]!.startsWith("query:") ? { ...s, omit: true } : s));
    saveSite(site);
    const first = await call("omits", "search", { q: "cats" }, fast);
    assert.deepEqual((first.data as unknown[])[0], { q: "cats", page: null }, JSON.stringify(first));
    fx.version = "v2";
    const r = await call("omits", "search", { q: "dogs" }, fast);
    assert.equal(r.healed, true, JSON.stringify(r));
    const healed = loadSite("omits")!.site;
    assert.deepEqual(
      healed.operations[0]!.slots.filter((s) => s.omit).map((s) => [s.param, s.at]),
      [["page", ["query:page"]]],
    );
    healed.operations[0]!.minTier = 2;
    saveSite(healed);
    const inPage = await call("omits", "search", { q: "birds" }, fast);
    assert.deepEqual([inPage.tier, (inPage.data as unknown[])[0]], [2, { q: "birds", page: null }]);
  });

  test("recapture with a short arg (page=2) learns from the op's examples instead", async () => {
    const fx = await search();
    await addOperation({
      site: "s2",
      op: "search",
      trigger: { url: `${fx.base}/s?q={q}&page={page}` },
      examples: [
        { q: "hello", page: "100" },
        { q: "world", page: "200" },
      ],
      response: { extract: "results" },
    });
    fx.version = "v2";
    const r = await call("s2", "search", { q: "cats", page: "2" }, fast);
    assert.equal(r.healed, true, JSON.stringify(r));
    assert.deepEqual((r.data as unknown[])[0], { q: "cats", page: "2" });
  });

  test("a recapture whose answer lost a picked field is not saved: the call is drift naming it", async () => {
    let v2 = false;
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      const key = v2 ? "term" : "q";
      if (u.pathname.startsWith("/api/")) {
        if (!u.searchParams.has(key))
          return void res.writeHead(400, { "content-type": "application/json" }).end('{"error":"unknown argument"}');
        const q = u.searchParams.get(key);
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ results: [v2 ? { q, cost: 3 } : { q, price: 3 }] }));
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<html><body><script>fetch("/api/search?${key}="+encodeURIComponent(new URLSearchParams(location.search).get("q")))</script></body></html>`,
      );
    });
    servers.push(server);
    await addOperation({
      site: "p1",
      op: "search",
      trigger: { url: `${base}/s?q={q}` },
      examples: [{ q: "hello" }, { q: "world" }],
      response: { extract: "results", pick: ["q", "price"] },
    });
    v2 = true;
    const r = await call("p1", "search", { q: "cats" }, fast);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.class, "drift");
    assert.match(r.reason ?? "", /picked field price disappeared/);
    assert.match(loadSite("p1")!.site.operations[0]!.request.url, /[?&]q=/, "the candidate was not saved");
  });

  test("a failed heal marks the op stale, so the next call skips the browser", async () => {
    const fx = await search("v2");
    await addOperation({
      site: "s3",
      op: "search",
      trigger: { url: `${fx.base}/s?q={q}&page={page}` },
      examples: [
        { q: "hello", page: "100" },
        { q: "world", page: "200" },
      ],
      response: { extract: "results" },
    });
    fx.version = "v3"; // the page no longer fires the request: nothing can heal
    const loads = fx.pageLoads;
    const failed = await call("s3", "search", { q: "cats", page: "3" }, fast);
    assert.equal(failed.ok, false);
    assert.match(failed.reason ?? "", /heal failed/);
    assert.ok(staleMark("s3", "search"), "a failed heal leaves a stale mark");
    const between = fx.pageLoads;
    const again = await call("s3", "search", { q: "cats", page: "4" }, fast);
    assert.equal(again.ok, false);
    assert.match(again.reason ?? "", /stale/);
    assert.ok(between > loads);
    assert.equal(fx.pageLoads, between, "no browser run while stale (the trigger never answered either)");
  });

  // Longer than a run waits for a page whose requests it knows nothing about (a request open for 3 s is
  // taken for a long poll), and well inside the run's budget.
  const SLOW_MS = 8000;

  test("the page's request is learned though its answer comes late, not the page", async () => {
    let first = true;
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (!u.pathname.startsWith("/api/")) {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.end(
          '<script>fetch("/api/search?q="+new URLSearchParams(location.search).get("q")).then((r) => r.json())</script>',
        );
      }
      const answer = () =>
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ results: [{ q: u.searchParams.get("q") }] }));
      setTimeout(answer, first ? SLOW_MS : 0);
      first = false;
    });
    servers.push(server);
    const { operation } = await addOperation({
      site: "late",
      op: "search",
      trigger: { url: `${base}/s?q={q}` },
      examples: [{ q: "hello" }, { q: "world" }],
      response: { extract: "results" },
    });
    assert.equal(new URL(operation.request.url).pathname, "/api/search");
    assert.deepEqual((await call("late", "search", { q: "cats" }, fast)).data, [{ q: "cats" }]);
  });

  /** Learn a page whose script is `script` (`q`: its search); `late` answers `SLOW_MS` late the first time, `hung` never. */
  const learnPage = async (
    site: string,
    script: string,
    answers: Record<string, (u: URL) => unknown>,
    response: { extract?: string; pick?: string[] },
    { late = [], hung = "" }: { late?: string[]; hung?: string },
  ) => {
    const slow = new Set(late);
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname === hung) return;
      const body = answers[u.pathname];
      if (!body) {
        res.writeHead(200, { "content-type": "text/html" });
        return void res.end(
          `<script>const q = new URLSearchParams(location.search).get("q");
const get = (path) => fetch(path).then((r) => r.json());
${script}</script>`,
        );
      }
      const answer = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body(u)));
      setTimeout(answer, slow.delete(u.pathname) ? SLOW_MS : 0);
    });
    servers.push(server);
    const r = await addOperation({
      site,
      op: "search",
      trigger: { url: `${base}/page?q={q}` },
      examples: [{ q: "hello" }, { q: "world" }],
      response,
    });
    return { ...r, learned: new URL(r.operation.request.url).pathname };
  };
  // without a few words an answer this small is taken for an acknowledgement
  const ABOUT = "one of the things this search is for";
  const found = (u: URL) => ({ data: [{ name: u.searchParams.get("q"), about: ABOUT }] });

  test("an answer that is not the op's does not end the wait for the one that is, whatever the recipe reads in it", async () => {
    const both = 'get("/api/session"); get("/api/search?q=" + q);';
    const extract = await learnPage(
      "beside-extract",
      both,
      { "/api/session": () => ({ data: { user: null } }), "/api/search": found },
      { extract: "data" },
      { late: ["/api/search"] },
    );
    assert.equal(extract.learned, "/api/search");
    assert.deepEqual((await call("beside-extract", "search", { q: "cats" }, fast)).data, [
      { name: "cats", about: ABOUT },
    ]);
  });

  test("an answer without the picked field does not end the wait for the one that has it", async () => {
    const pick = await learnPage(
      "beside-pick",
      'get("/api/session"); get("/api/search?q=" + q);',
      { "/api/session": () => ({ user: null }), "/api/search": (u) => ({ name: u.searchParams.get("q") }) },
      { pick: ["name"] },
      { late: ["/api/search"] },
    );
    assert.equal(pick.learned, "/api/search");
    assert.deepEqual((await call("beside-pick", "search", { q: "cats" }, fast)).data, { name: "cats" });
  });

  // The data request carries no example value, only an id that another answer looked up.
  for (const [site, late, what] of [
    ["led-to", "/api/lookup", "the request that a late answer leads to is learned, not the late one"],
    ["led-to-late", "/api/items", "a data request reached by a looked-up id is waited for too"],
  ] as const)
    test(what, async () => {
      const ids: Record<string, string> = { hello: "48213377", world: "90512264", cats: "73350918" };
      const r = await learnPage(
        site,
        // it shows what it looked up first
        'get("/api/lookup?q=" + q).then((r) => setTimeout(() => get("/api/items?id=" + r.id), 200));',
        {
          "/api/lookup": (u) => ({ id: ids[u.searchParams.get("q")!] }),
          "/api/items": (u) => ({ items: [{ of: u.searchParams.get("id"), about: ABOUT }] }),
        },
        { extract: "items" },
        { late: [late] },
      );
      assert.equal(r.learned, "/api/items");
      assert.deepEqual((await call(site, "search", { q: "cats" }, fast)).data, [{ of: "73350918", about: ABOUT }]);
    });

  test("a data request the page sends while the run reads the last of it is waited for", async () => {
    // A busy machine sends it that late by chance; here the run's own look at the page's storage sets it off, and
    // is held until another request has been answered, so that the data request is on its way by then.
    const r = await learnPage(
      "last-moment",
      `get("/api/session"); localStorage.setItem("seen", "1");
const read = Storage.prototype.getItem;
Storage.prototype.getItem = function (k) { Storage.prototype.getItem = read; get("/api/search?q=" + q); const x = new XMLHttpRequest(); x.open("GET", "/api/session", false); x.send(); return read.call(this, k); };`,
      { "/api/session": () => ({ user: null }), "/api/search": found },
      { extract: "data" },
      { late: ["/api/search"] },
    );
    assert.equal(r.learned, "/api/search");
  });

  test("an empty list is the answer: a run does not wait for a long poll beside it", async () => {
    const r = await learnPage(
      "empty",
      'get("/api/search?q=" + q); get("/api/poll?q=" + q);',
      { "/api/search": () => ({ data: [], message: "nothing here is what this search is for" }) },
      { extract: "data" },
      { hung: "/api/poll" },
    );
    assert.equal(r.learned, "/api/search");
    assert.deepEqual(
      r.captures.map((id) => loadCapture(id).wait?.ended),
      ["quiet", "quiet"],
    );
    // it may as well be a sign of the wrong request, so the add names the other
    assert.ok(
      r.warnings.some((w) => /GET \/api\/poll, but its answer was not read/.test(w)),
      r.warnings.join(" | "),
    );
  });

  test("a request the page cancelled does not hide that the recipe is wrong", async () => {
    const r = await learnPage(
      "cancelled",
      'get("/api/search?q=" + q); const c = new AbortController(); fetch("/api/hint?q=" + q, { signal: c.signal }).catch(() => {}); setTimeout(() => c.abort(), 200);',
      { "/api/search": found },
      { extract: "dat" },
      { hung: "/api/hint" },
    );
    assert.equal(r.learned, "/api/search");
    assert.ok(
      r.warnings.some((w) => /extract path "dat" missing/.test(w)),
      r.warnings.join(" | "),
    );
    assert.ok(
      r.warnings.some((w) =>
        /GET \/api\/hint, but its answer was not read \(it failed or the page cancelled it/.test(w),
      ),
      r.warnings.join(" | "),
    );
  });

  test("a tier-3 call waits for its own request's late answer", async () => {
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname.startsWith("/api/"))
        return void setTimeout(
          () =>
            res
              .writeHead(200, { "content-type": "application/json" })
              .end(JSON.stringify({ data: [{ q: u.searchParams.get("q") }] })),
          SLOW_MS,
        );
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        '<script>fetch("/api/slow?q="+new URLSearchParams(location.search).get("q")).then((r) => r.json())</script>',
      );
    });
    servers.push(server);
    saveSite(
      parseSite({
        name: "slow",
        baseUrl: base,
        operations: [
          {
            name: "op",
            readOnly: true,
            minTier: 3,
            request: { method: "GET", url: `${base}/api/slow?q=alice`, headers: {} },
            slots: [{ param: "q", at: ["query:q"] }],
            params: [{ name: "q", example: "alice" }],
            match: { method: "GET", path: "/api/slow" },
            trigger: { url: `${base}/page?q={q}` },
            response: { extract: "data" },
          },
        ],
      }),
    );
    const r = await call("slow", "op", { q: "bob" }, fast);
    assert.deepEqual([r.ok, r.tier, r.data], [true, 3, [{ q: "bob" }]], JSON.stringify(r));
  });

  test("a tier-3 op's heal candidate is validated by replaying it, not by rerunning the site's trigger", async () => {
    const QID = "Aa1Bb2Cc3Dd4Ee5Ff6Gg7H";
    const DECOY = "Qq1Rr2Ss3Tt4Uu5Vv6Ww7X";
    const apiPaths: string[] = [];
    let n = 0;
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname.startsWith("/api/")) {
        apiPaths.push(u.pathname);
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify(n++ === 0 ? { hiccup: true } : { user: { name: "bob" } }));
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><body><script>var unrelated={id:"${DECOY}",operationName:"User"};
fetch("/api/"+"${QID.slice(0, 11)}"+"${QID.slice(11)}"+"/User?name="+location.pathname.split("/")[2]);</script></body></html>`);
    });
    servers.push(server);
    saveSite(
      parseSite({
        name: "m",
        baseUrl: base,
        operations: [
          {
            name: "user",
            readOnly: true,
            minTier: 3,
            request: { method: "GET", url: `${base}/api/${QID}/User?name=alice`, headers: {} },
            slots: [{ param: "name", at: ["query:name"] }],
            volatile: [{ at: ["path:1"], shape: { charset: "base64url", length: 22 }, anchor: "User" }],
            trigger: { url: `${base}/u/{name}` },
            match: { method: "GET", path: "/api/*/User" },
            params: [{ name: "name" }],
            response: { extract: "user" },
          },
        ],
      }),
    );
    await call("m", "user", { name: "bob" }, fast);
    assert.ok(apiPaths.includes(`/api/${DECOY}/User`), `the candidate itself was sent: ${JSON.stringify(apiPaths)}`);
  });

  test("a trigger page that answers 500 learned nothing about the op: the heal stops, and nothing is stale", async () => {
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname.startsWith("/api/")) {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end("{}"); // the data is gone
      }
      // the page redirects to where it fails; the final address keeps a #fragment the request never carries
      if (u.pathname === "/page") return void res.writeHead(302, { location: "/down#retry" }).end();
      res.writeHead(500, { "content-type": "text/html" });
      res.end("<html><body>Internal Server Error</body></html>");
    });
    servers.push(server);
    saveSite(
      parseSite({
        name: "down",
        baseUrl: base,
        operations: [
          {
            name: "get",
            readOnly: true,
            request: { method: "GET", url: `${base}/api/thing?q=abc`, headers: {} },
            slots: [{ param: "q", at: ["query:q"] }],
            trigger: { url: `${base}/page?q={q}` },
            match: { method: "GET", path: "/api/thing" },
            params: [{ name: "q", example: "abc" }],
            response: { extract: "items" },
          },
        ],
      }),
    );
    const r = await call("down", "get", { q: "xyz" }, fast);
    assert.equal(r.ok, false);
    assert.match(r.reason ?? "", /heal stopped: the trigger page answered HTTP 500/);
    assert.equal(staleMark("down", "get"), undefined);
  });

  test("a trigger page's Retry-After during automatic healing cools the site", async () => {
    let apiHits = 0;
    let pageLoads = 0;
    const { server, base } = await serve((req, res) => {
      if (req.url === "/api") {
        apiHits++;
        return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
      }
      if (req.url === "/page") {
        pageLoads++;
        return void res.writeHead(503, { "content-type": "text/html", "retry-after": "60" }).end("<p>Maintenance</p>");
      }
      res.writeHead(404).end();
    });
    servers.push(server);
    saveSite(
      parseSite({
        name: "healwait",
        baseUrl: base,
        operations: [
          {
            name: "get",
            readOnly: true,
            request: { method: "GET", url: `${base}/api` },
            trigger: { url: `${base}/page` },
            match: { method: "GET", path: "/api" },
            response: { extract: "items" },
          },
        ],
      }),
    );
    const first = await call("healwait", "get", {}, fast);
    assert.equal(first.class, "rate", JSON.stringify(first));
    assert.match(first.reason ?? "", /heal stopped: the trigger page answered HTTP 503/);
    assert.equal(first.retryAfterMs, 60_000);
    assert.equal(pageLoads, 1);
    const sent = apiHits;
    const second = await call("healwait", "get", {}, fast);
    assert.equal(second.cooling, true, JSON.stringify(second));
    assert.equal(apiHits, sent, "the cooldown prevents even a tier-1 request");
    assert.equal(pageLoads, 1);
  });

  test("a failed heal page cools the site without making a rejected write look sent again", async () => {
    let writes = 0;
    let recovered = false;
    const { server, base } = await serve((req, res) => {
      if (req.method === "POST" && req.url === "/api") {
        writes++;
        return void res.writeHead(recovered ? 204 : 404).end();
      }
      if (req.url === "/page")
        return void res.writeHead(503, { "content-type": "text/html", "retry-after": "60" }).end("<p>Maintenance</p>");
      res.writeHead(404).end();
    });
    servers.push(server);
    saveSite(
      parseSite({
        name: "healwritewait",
        baseUrl: base,
        operations: [
          {
            name: "save",
            readOnly: false,
            request: { method: "POST", url: `${base}/api` },
            trigger: { url: `${base}/page` },
            match: { method: "POST", path: "/api" },
          },
        ],
      }),
    );
    const options = { ...fast, allowWrites: true };
    const first = await call("healwritewait", "save", {}, options);
    assert.equal(first.class, "rate", JSON.stringify(first));
    assert.match(first.reason ?? "", /heal stopped: the trigger page answered HTTP 503/);
    assert.equal(first.write, "not_applied");
    assert.equal(writes, 1);
    assert.equal((await call("healwritewait", "save", {}, options)).cooling, true);
    assert.equal(writes, 1);
    recovered = true;
    const next = await call("healwritewait", "save", {}, { ...options, ignoreCoolDown: true });
    assert.equal(next.write, "accepted", JSON.stringify(next));
    assert.equal(writes, 2, "the known rejection did not reserve the write as possibly applied");
  });

  test("a candidate whose replay gets no answer still returns the site's own answer for these args, and nothing is stale", async () => {
    const { server, base } = await serve((req, res) => {
      const u = new URL(req.url!, "http://x");
      if (u.pathname === "/api/old") return void res.writeHead(404).end();
      if (u.pathname === "/api/new") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ data: [{ q: u.searchParams.get("q") }] }));
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<script>fetch("/api/new?q="+new URLSearchParams(location.search).get("q"))</script>');
    });
    servers.push(server);
    saveSite(
      parseSite({
        name: "reset",
        baseUrl: base,
        operations: [
          {
            name: "op",
            readOnly: true,
            request: { method: "GET", url: `${base}/api/old?q=alice`, headers: {} },
            slots: [{ param: "q", at: ["query:q"] }],
            params: [{ name: "q", example: "alice" }],
            match: { method: "GET", path: "/api/*" },
            trigger: { url: `${base}/page?q={q}` },
            response: { extract: "data" },
          },
        ],
      }),
    );
    // the candidate's replay from Node meets a reset; the page's own request answered
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).pathname === "/api/new") throw new TypeError("fetch failed: connection reset");
      return fetch(input, init);
    }) as typeof fetch;
    const r = await call("reset", "op", { q: "bob" }, { ...fast, fetchImpl });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data, [{ q: "bob" }]);
    assert.match(r.reason ?? "", /answered by the site's own request/);
    assert.equal(staleMark("reset", "op"), undefined);
  });

  test("call() never throws when the heal's browser run fails", async () => {
    saveSite(
      parseSite({
        name: "d",
        baseUrl: "http://127.0.0.1:9",
        operations: [
          {
            name: "get",
            readOnly: true,
            request: { method: "GET", url: "http://api.d.test/v1/thing?q=abc", headers: {} },
            slots: [{ param: "q", at: ["query:q"] }],
            trigger: { url: "http://127.0.0.1:9/page?q={q}" },
            params: [{ name: "q" }],
          },
        ],
      }),
    );
    const fetchImpl = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const r = await call("d", "get", { q: "abc" }, { ...fast, fetchImpl });
    assert.equal(r.ok, false);
    // the trigger page never loaded: nothing was learned about the op, so it is not stale
    assert.equal(r.class, "error");
    assert.match(r.reason ?? "", /heal stopped: the browser run failed/);
    assert.equal(staleMark("d", "get"), undefined);
  });

  // The trigger page is a bot challenge that never solves (about 15 s per run while it waits).
  const challenged = async (name: string, over: Record<string, unknown> = {}) => {
    const fx = await startFixture();
    fixtures.push(fx);
    saveSite(
      parseSite({
        name,
        baseUrl: fx.url,
        operations: [
          {
            name: "get",
            readOnly: true,
            request: { method: "GET", url: `${fx.url}/api/scoped?q=abc`, headers: {} },
            slots: [{ param: "q", at: ["query:q"] }],
            trigger: { url: `${fx.url}/challenged?q={q}` },
            match: { method: "GET", path: "/api/scoped" },
            params: [{ name: "q", example: "abc" }],
            response: { extract: "data.items" }, // gone from the answer: drift
            ...over,
          },
        ],
      }),
    );
  };
  const walled = (r: Awaited<ReturnType<typeof call>>) => {
    assert.equal(r.class, "blocked", JSON.stringify(r));
    assert.match(r.reason ?? "", /bot challenge \(Cloudflare challenge page \(HTTP 403\)\)/);
    assert.match(r.next ?? "", /clear the challenge/);
    assert.deepEqual([r.nextCall?.action, r.nextCall?.mode, r.retry], ["login", "window", "after_fix"]);
  };

  test("a recapture that meets a challenge that never solves is blocked: the heal stops, and nothing is stale", async () => {
    await challenged("cha");
    const r = await call("cha", "get", { q: "xyz" }, fast);
    walled(r);
    assert.match(r.reason ?? "", /heal stopped/);
    assert.equal(staleMark("cha", "get"), undefined);
    // the next call sends the stored template, and does not wait on the challenge again
    const again = await call("cha", "get", { q: "xyz" }, fast);
    assert.ok(again.ms < 5000, `${again.ms} ms: the page waits about 15 s for its challenge`);
    assert.equal(again.class, "blocked", JSON.stringify(again));
    assert.match(again.reason ?? "", /browser was not opened/);
    assert.deepEqual([again.next, again.nextCall, again.cooling], [r.next, r.nextCall, undefined]);
    assert.equal(staleMark("cha", "get"), undefined);
  });

  test("a bare 403 at every tier says the site refuses this machine; the site is then left alone for a while", async () => {
    const fx = await startFixture();
    fixtures.push(fx);
    saveSite(
      parseSite({
        name: "refusing",
        baseUrl: fx.url,
        operations: [
          {
            name: "get",
            readOnly: true,
            request: { method: "GET", url: `${fx.url}/api/shut-out?q=abc`, headers: {} },
            slots: [{ param: "q", at: ["query:q"] }],
            trigger: { url: `${fx.url}/shut-out?q={q}` },
            match: { method: "GET", path: "/api/shut-out" },
            params: [{ name: "q", example: "abc" }],
            response: { extract: "items" },
          },
        ],
      }),
    );
    const refused = () => fx.calls.filter((c) => c.path.startsWith("/api/shut-out")).length;
    const r = await call("refusing", "get", { q: "xyz" }, fast);
    assert.deepEqual([r.class, r.tier], ["blocked", 3], JSON.stringify(r));
    assert.match(r.next ?? "", /refuses requests from this machine or network/);
    assert.match(r.next ?? "", /api-anything login refusing --window/);
    assert.doesNotMatch(r.next ?? "", /challenging/);
    assert.deepEqual([r.nextCall?.action, r.nextCall?.mode], ["login", "window"]);
    const sent = refused();
    assert.ok(sent >= 3, `every tier was tried (${sent} requests)`);

    const again = await call("refusing", "get", { q: "xyz" }, fast);
    assert.equal(refused(), sent, "nothing sent, and no browser run, while the site cools down");
    assert.equal(again.class, "blocked");
    assert.ok(again.retryAfterMs! > 9 * 60_000, String(again.retryAfterMs));
    assert.match(again.next ?? "", /login refusing --window \(a login ends the wait\)/);
    assert.ok(again.ms < 1000, `answered at once (${again.ms} ms)`);
  });

  test("a tier-3 run that meets a challenge that never solves is blocked", async () => {
    await challenged("chb", { minTier: 3, response: { extract: "data.results" } });
    walled(await call("chb", "get", { q: "xyz" }, fast));
    assert.equal(staleMark("chb", "get"), undefined);
  });

  test("a stale op whose page meets a challenge keeps its tier-3 try", async () => {
    await challenged("chc");
    markStale("chc", "get", "heal failed earlier");
    const r = await call("chc", "get", { q: "xyz" }, fast);
    assert.equal(r.ok, false);
    assert.notEqual(staleMark("chc", "get")?.tier3, false, "a challenge is no proof the trigger does not answer");
  });
});
