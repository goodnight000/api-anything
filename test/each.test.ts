/** One read for many values: written once, sent side by side, answered as one list (`each`, `readsTogether`). */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { type BatchOptions, type BatchResult, callReads } from "../src/batch.js";
import { combine, EACH_MAX, expand } from "../src/each.js";
import { readsTogether } from "../src/execute.js";
import { createToolset } from "../src/mcp.js";
import { saveSession } from "../src/session.js";
import { type Operation, parseSite } from "../src/spec.js";
import { BURST, rememberTier, saveSite } from "../src/store.js";
import { startFixture } from "./fixture/server.js";

const root = mkdtempSync(join(tmpdir(), "api-anything-each-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
beforeEach(() => {
  process.env.API_ANYTHING_HOME = mkdtempSync(join(root, "home-"));
  process.env.API_ANYTHING_LOCAL_ONLY = "1";
  delete process.env.API_ANYTHING_PACE;
});

const ok = (data: unknown, extra: Partial<BatchResult> = {}): BatchResult => ({
  id: 1,
  site: "s",
  op: "get",
  ok: true,
  class: "ok",
  data,
  ms: 5,
  ...extra,
});

describe("expand", () => {
  test("one call per different value, beside the args they share", () => {
    assert.deepEqual(expand({ site: "s", op: "get", args: { lang: "en" }, each: { id: ["a", "b", "a"] } }), {
      param: "id",
      values: ["a", "b"],
      calls: [
        { site: "s", op: "get", args: { lang: "en", id: "a" } },
        { site: "s", op: "get", args: { lang: "en", id: "b" } },
      ],
    });
  });

  test("an item without it is itself; two params, or one also in args, are refused", () => {
    const one = { site: "s", op: "get", args: { id: "a" } };
    assert.deepEqual(expand(one), { values: [undefined], calls: [one] });
    assert.ok("problem" in expand({ ...one, each: { a: [1], b: [2] } }));
    assert.ok("problem" in expand({ ...one, each: { id: ["b"] } }));
  });
});

describe("combine", () => {
  const item = { site: "s", op: "get" };

  test("each row carries its value, once; a field of that name that says something else is kept", () => {
    const same = combine(1, item, "name", ["a", "b"], [ok({ name: "a", n: 1 }), ok([{ n: 2 }, { n: 3 }])]);
    assert.deepEqual(same.data, [
      { name: "a", n: 1 },
      { name: "b", n: 2 },
      { name: "b", n: 3 },
    ]);
    const other = combine(1, item, "name", ["a"], [ok({ name: "Alpha" })]);
    assert.deepEqual(other.data, [{ nameArg: "a", name: "Alpha" }]);
    assert.deepEqual(combine(1, item, "id", [7], [ok(42)]).data, [{ id: 7, value: 42 }]);
  });

  test("what failed, was cut or has more pages is said by value", () => {
    const failed: BatchResult = { ...ok(undefined), ok: false, class: "rate", reason: "HTTP 429", retryAfterMs: 9 };
    const r = combine(
      "x",
      item,
      "id",
      ["a", "b", "c"],
      [ok([{ n: 1 }], { hasMore: true, nextPage: "2", total: 80 }), failed, ok([])],
    );
    assert.equal(r.ok, false);
    assert.equal(r.class, "rate");
    assert.deepEqual(r.data, [{ id: "a", n: 1 }]);
    assert.deepEqual(r.failed, [{ id: "b", class: "rate", reason: "HTTP 429", retryAfterMs: 9 }]);
    assert.deepEqual(r.partial, [{ id: "a", nextPage: "2", total: 80 }]);
  });

  test("the list is cut to size after sorting, and the values that lost rows are named", () => {
    const text = "x".repeat(300);
    const view = { maxChars: 700 };
    const r = combine(
      1,
      { ...item, view },
      "id",
      ["a", "b", "c"],
      ["a", "b", "c"].map(() => ok({ text })),
    );
    assert.deepEqual(
      (r.data as { id: string }[]).map((x) => x.id),
      ["a", "b"],
    );
    assert.deepEqual(r.omitted, ["c"]);
    assert.match(r.truncated!, /2 of 3 rows/);
    const best = combine(
      1,
      { ...item, view: { ...view, sort: "-score", limit: 1 } },
      "id",
      [1, 2, 3],
      [1, 5, 100].map((score) => ok({ score, text })),
    );
    assert.deepEqual([(best.data as { score: number }[])[0]!.score, best.omitted], [100, undefined]);
    // the value is put on every row, so one value's rows can outgrow the cap that its own answer kept to
    const long = "v".repeat(200);
    const wide = combine(1, { ...item, view }, "id", [long], [ok(Array.from({ length: 25 }, (_, n) => ({ n })))]);
    assert.ok(JSON.stringify(wide.data).length <= 700);
    assert.deepEqual(wide.omitted, [long]);
  });
});

/** A site whose reads are told apart by who may overlap. */
function site(name: string, base: string, pace?: object) {
  const op = (opName: string, more: Partial<Operation> = {}) => ({
    name: opName,
    readOnly: true,
    request: { method: "GET", url: `${base}/api/spa/user?name=alice` },
    slots: [{ param: "name", at: ["query:name"] }],
    params: [{ name: "name" }],
    trigger: { url: `${base}/spa/{name}` },
    ...more,
  });
  saveSite(
    parseSite({
      name,
      baseUrl: base,
      loginCookies: ["sid"],
      ...(pace ? { pace } : {}),
      operations: [op("user"), op("mine", { learnedLoggedIn: true }), op("page", { minTier: 2 })],
    }),
  );
}

describe("a site's reads side by side", () => {
  const base = "https://together.example";

  /** The most calls of `items` that were out at once, and when each was sent. */
  async function run(op: string, n: number, opts: BatchOptions = {}, answer?: (i: number) => Response) {
    let now = 0;
    let peak = 0;
    let sent = 0;
    const results: BatchResult[] = [];
    const items = Array.from({ length: n }, (_, i) => ({ site: "together", op, args: { name: `u${i}` } }));
    for await (const r of callReads(items, {
      maxTier: 1,
      siteWidth: 6,
      ...opts,
      fetchImpl: (async () => {
        const i = sent++;
        peak = Math.max(peak, ++now);
        await new Promise((r) => setTimeout(r, 40));
        now--;
        return answer?.(i) ?? Response.json({ name: "x" });
      }) as typeof fetch,
    }))
      results.push(r);
    return { peak, sent, results };
  }

  test("signed-out reads overlap, at most six, and answer in order", async () => {
    site("together", base);
    const { peak, results } = await run("user", 12);
    assert.equal(peak, 6);
    assert.deepEqual(
      results.map((r) => [r.id, r.ok]),
      Array.from({ length: 12 }, (_, i) => [i + 1, true]),
    );
  });

  test("one at a time unless it is asked for", async () => {
    site("together", base);
    assert.equal((await run("user", 3, { siteWidth: undefined })).peak, 1);
  });

  for (const [why, op, pace, opts] of [
    ["a read learned signed in", "mine", undefined, {}],
    ["a caller's own interval", "user", undefined, { minIntervalMs: 0 }],
    ["a site with a budget", "user", { perHour: 100 }, {}],
  ] as const)
    test(`${why} keeps one at a time`, async () => {
      site("together", base, pace);
      assert.equal((await run(op, 2, opts)).peak, 1);
    });

  test("a sign-in cookie keeps one at a time", async () => {
    site("together", base);
    const cookie = { name: "sid", value: "abcdefgh12345678", domain: "together.example", path: "/", expires: -1 };
    saveSession("together", { cookies: [{ ...cookie, secure: true, httpOnly: true }], values: {} });
    assert.equal((await run("user", 2)).peak, 1);
  });

  test("a limit stops the rest: only what was already out was sent", async () => {
    site("together", base);
    const { sent, results } = await run("user", 20, {}, () => new Response("slow down", { status: 429 }));
    assert.ok(sent <= 6, `${sent} were sent`);
    assert.ok(results.every((r) => r.class === "rate"));
  });

  test("one waiting for its slot when the site says stop is not sent", async () => {
    site("together", base);
    const { sent, results } = await run("user", BURST + 6, {}, (i) =>
      i === BURST - 1
        ? new Response("slow down", { status: 429, headers: { "retry-after": "120" } })
        : Response.json({ name: "x" }),
    );
    assert.ok(sent <= BURST + 1, `${sent} were sent`);
    assert.equal(results.at(-1)!.cooling, true);
  });

  test("an answer that signs the session in ends the overlap", async () => {
    site("together", base);
    const at: number[] = [];
    let out = 0;
    let signedIn = 0;
    const items = Array.from({ length: 4 }, (_, i) => ({ site: "together", op: "user", args: { name: `u${i}` } }));
    for await (const _ of callReads(items, {
      maxTier: 1,
      siteWidth: 2,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const cookie = new Headers(init.headers).has("cookie");
        out++;
        if (cookie) signedIn = Math.max(signedIn, out);
        at.push(out);
        await new Promise((r) => setTimeout(r, cookie ? 1_600 : 20));
        out--;
        return Response.json({ name: "x" }, { headers: { "set-cookie": "sid=abcdefgh12345678; Path=/; Secure" } });
      }) as unknown as typeof fetch,
    }));
    assert.equal(at.length, 4);
    assert.equal(signedIn, 1);
  });

  test("a read whose calls now start in a browser keeps one at a time", () => {
    site("together", base);
    assert.equal(readsTogether("together", "user"), true);
    assert.equal(readsTogether("together", "page"), false);
    rememberTier("together", "user", 2);
    assert.equal(readsTogether("together", "user"), false);
  });

  test("a spec's burst is how many go at once; under a gap or a cap none do", async () => {
    site("together", base, { burst: BURST + 10 });
    const began = Date.now();
    const { peak, results } = await run("user", BURST + 10);
    assert.ok(results.every((r) => r.ok));
    assert.equal(peak, 6);
    assert.ok(Date.now() - began < 5_000, "none waited for a slot");
    for (const pace of [
      { burst: 30, minIntervalMs: 1000 },
      { burst: 30, perHour: 100 },
    ]) {
      site("together", base, pace);
      assert.equal(readsTogether("together", "user"), false);
    }
  });
});

describe("call_batch", () => {
  test("each: one item in, one table out, a failure named beside it", async () => {
    const fx = await startFixture();
    try {
      site("each", fx.url);
      const tools = createToolset();
      const run = async (items: unknown[], rest: object = {}) => {
        const input = tools.input("call_batch", { items, ...rest });
        assert.ok(input && "value" in input, JSON.stringify(input));
        const r = await tools.run("call_batch", input.value);
        return JSON.parse(r.content[0]!.text);
      };
      const names = Array.from({ length: BURST - 2 }, (_, i) => `user-${i}`);
      const [r, plain] = (
        await run([
          { site: "each", op: "user", each: { name: names }, id: "all" },
          { site: "each", op: "user", args: { name: "bob" } },
        ])
      ).results;
      assert.equal(r.id, "all");
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.data, { columns: ["name"], rows: names.map((n) => [n]) });
      assert.deepEqual([plain.id, plain.data], [2, { name: "bob" }]);

      const wrong = await run([
        { site: "each", op: "user", args: { name: "a" }, each: { name: ["b"] } },
        { site: "each", op: "missing", each: { name: ["b"] } },
      ]);
      assert.equal(wrong.ok, false);
      assert.equal(wrong.results[0].class, "input");
      assert.equal(wrong.results[1].failed[0].class, "input");

      const before = fx.calls.length;
      const many = Array.from({ length: 60 }, (_, i) => `m${i}`);
      const over = await run([1, 2].map(() => ({ site: "each", op: "user", each: { name: many } })));
      assert.match(over.reason, new RegExp(`at most ${EACH_MAX}`));
      const watched = await run([{ site: "each", op: "user", each: { name: ["a"] } }], { changes: true });
      assert.equal(watched.results[0].class, "input");
      assert.equal(fx.calls.length, before, "neither sent anything");
    } finally {
      await fx.close();
    }
  });

  test("each: where, sort and limit choose from all the rows, a record being one of them", async () => {
    const fx = await startFixture();
    try {
      site("each", fx.url);
      const tools = createToolset();
      const run = async (view: object) => {
        const items = [{ site: "each", op: "user", each: { name: ["ann", "bob", "cat", "anton"] }, view }];
        const r = await tools.run("call_batch", { items });
        return JSON.parse(r.content[0]!.text).results[0];
      };
      const an = await run({ where: [{ field: "name", op: "contains", value: "an" }] });
      assert.deepEqual([an.ok, an.data.map((x: { name: string }) => x.name)], [true, ["ann", "anton"]]);
      assert.deepEqual([an.filtered.matched, an.filtered.read], [2, 4]);
      const last = await run({ sort: "-name", limit: 2 });
      assert.deepEqual(
        last.data.map((x: { name: string }) => x.name),
        ["cat", "bob"],
      );
      const typo = await run({ where: [{ field: "nmae", op: "eq", value: "ann" }] });
      assert.deepEqual([typo.data, typo.filtered.noSuchField], [[], ["nmae"]]);
      assert.match(typo.filtered.note, /no answer has nmae/);
    } finally {
      await fx.close();
    }
  });

  test("list_operations says a field's type when it is known, and nothing when it is not", async () => {
    site("each", "https://each.example");
    const r = JSON.parse((await createToolset().run("list_operations", { site: "each" })).content[0]!.text);
    assert.equal(JSON.stringify(r).includes('"unknown"'), false);
    assert.equal("output" in r.operations[0], false);
  });
});
