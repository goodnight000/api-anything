/**
 * Answers that arrive as server-sent events (text/event-stream): the decoding, the classifier, and
 * calling such an op over plain HTTP. Through the browser: test/stream-browser.test.ts.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserAvailable, closeBrowser, keepPiece, readTapped, type Streaming } from "../src/browser.js";
import { classify, judge } from "../src/classify.js";
import { call } from "../src/execute.js";
import { capOutput, extract, inferShape, parseBody, pick } from "../src/extract.js";
import { MAX_BODY_BYTES } from "../src/http.js";
import { learnOperation } from "../src/learn.js";
import { outline } from "../src/outline.js";
import { type Operation, OperationSchema } from "../src/spec.js";
import { looksLikeEventStream, parseEventStream, STREAM_IDLE_MS, STREAM_MAX_MS } from "../src/stream.js";
import { type Fixture, startFixture } from "./fixture/server.js";
import { items, recipe, whileItPasses, writeSite } from "./fixture/streams.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-stream-"));
process.env.API_ANYTHING_HOME = HOME;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const _CLI = join(ROOT, "src", "cli.ts");
const fast = { minIntervalMs: 0 };
const _noChrome = !browserAvailable() && "no Chromium browser installed";

describe("parseEventStream follows the WHATWG event-stream rules", () => {
  test("fields, comments, retry and unknown fields; the event name defaults to message", () => {
    const text = ': a comment\nretry: 3000\nfoo: bar\nevent: result\ndata: {"a":1}\n\ndata: plain text\n\n';
    assert.deepEqual(parseEventStream(text), [
      { event: "result", data: { a: 1 } },
      { event: "message", data: "plain text" },
    ]);
  });

  test("CRLF, LF and CR all end a line, and one leading space of a value is dropped", () => {
    assert.deepEqual(parseEventStream("data:  two spaces\r\n\r\ndata:none\r\rdata: x\n\n"), [
      { event: "message", data: " two spaces" },
      { event: "message", data: "none" },
      { event: "message", data: "x" },
    ]);
  });

  test("data lines join with a line feed, JSON across them included; a bare `data` line is an empty one", () => {
    assert.deepEqual(parseEventStream('data: {"items":\ndata: [1,2]}\n\ndata: a\ndata\ndata: b\n\n'), [
      { event: "message", data: { items: [1, 2] } },
      { event: "message", data: "a\n\nb" },
    ]);
  });

  test("an id carries over to later events; one holding a NUL is ignored, and an empty one clears it", () => {
    assert.deepEqual(parseEventStream("id: 7\ndata: a\n\ndata: b\n\nid: x\0y\ndata: c\n\nid\ndata: d\n\n"), [
      { event: "message", id: "7", data: "a" },
      { event: "message", id: "7", data: "b" },
      { event: "message", id: "7", data: "c" },
      { event: "message", data: "d" },
    ]);
  });

  test("an event with no data is not dispatched, and its name does not leak into the next", () => {
    assert.deepEqual(parseEventStream("event: ping\n\ndata: x\n\n"), [{ event: "message", data: "x" }]);
  });

  test("an event still arriving when the text ends is dropped; a BOM at the start is not a field", () => {
    assert.deepEqual(parseEventStream("\uFEFFdata: whole\n\ndata: half"), [{ event: "message", data: "whole" }]);
    assert.deepEqual(parseEventStream("data: no blank line yet\n"), []);
  });

  test("only an object or an array is parsed: other text keeps one type, numbers and [DONE] too", () => {
    assert.deepEqual(
      parseEventStream("data: 12\n\ndata: [DONE]\n\ndata: {not json\n\ndata: true\n\n").map((e) => e.data),
      ["12", "[DONE]", "{not json", "true"],
    );
  });

  test("big integers keep their digits, as in any JSON answer", () => {
    assert.deepEqual(parseEventStream('data: {"id":1850000000000000001}\n\n')[0]!.data, { id: "1850000000000000001" });
  });
});

const STREAM =
  ': hello\r\nretry: 1000\r\n\r\nevent: result\nid: 1\ndata: {"items":[{"name":"alpha one","rank":1},\ndata: {"name":"alpha two","rank":2}]}\n\nevent: done\nid: 2\ndata: [DONE]\n\n';
const EVENTS = [
  {
    event: "result",
    id: "1",
    data: {
      items: [
        { name: "alpha one", rank: 1 },
        { name: "alpha two", rank: 2 },
      ],
    },
  },
  { event: "done", id: "2", data: "[DONE]" },
];

describe("a stream read in the browser keeps to the size cap", () => {
  const stream = (over: Partial<Streaming> = {}): Streaming => ({
    url: "https://s.test/live",
    method: "GET",
    chunks: [],
    bytes: 0,
    start: Date.now(),
    last: Date.now(),
    ended: false,
    ready: true,
    ...over,
  });
  const never = new Promise<void>(() => {});

  test("a stream that passed the cap and then ended is cut, not complete", async () => {
    const first = Buffer.from("data: one\n\n");
    const s = stream({ chunks: [first], bytes: MAX_BODY_BYTES - 4 });
    // the piece that crosses the cap keeps what came before it
    const kept = keepPiece(s, Buffer.from("data: two\n\n"));
    assert.equal(kept.toString(), "data");
    assert.equal(s.bytes, Number.POSITIVE_INFINITY);
    assert.equal(keepPiece(s, Buffer.from("event: error\ndata: late\n\n")).byteLength, 0, "nothing after the cap");
    // the stream ends before the reader looks again
    s.ended = true;
    const read = await readTapped(s, Date.now() + 5000, never);
    assert.match(read?.truncated ?? "", /passed the cap on a response's size/);
    assert.equal(read?.body, "data: one\n\ndata");
  });

  test("a stream that ended under the cap is complete, and one still open at the cap is cut", async () => {
    const whole = stream({ chunks: [Buffer.from("data: one\n\n")], bytes: 11, ended: true });
    assert.deepEqual(await readTapped(whole, Date.now() + 5000, never), { body: "data: one\n\n" });
    const open = stream({ chunks: [Buffer.from("data: one\n\n")], bytes: Number.POSITIVE_INFINITY });
    assert.match((await readTapped(open, Date.now() + 5000, never))?.truncated ?? "", /passed the cap/);
    // exactly at the cap is not past it
    const full = stream({ bytes: MAX_BODY_BYTES - 3 });
    assert.equal(keepPiece(full, Buffer.from("abc")).toString(), "abc");
    assert.equal(full.bytes, MAX_BODY_BYTES);
  });
});

describe("an event stream is read like any JSON answer", () => {
  test("parseBody decodes it; extract, pick, the output cap, the shape and the outline need nothing of their own", () => {
    assert.deepEqual(parseBody(STREAM), EVENTS);
    const recipe = { format: "json" as const, extract: "[*].data.items", pick: ["name"] };
    assert.deepEqual(extract(recipe, STREAM), [{ name: "alpha one" }, { name: "alpha two" }]);
    assert.deepEqual(pick(parseBody(STREAM), ["event"]), [{ event: "result" }, { event: "done" }]);
    const capped = capOutput(parseBody(STREAM), 60);
    assert.match(capped.truncated ?? "", /showing 0 of 2 items|showing 1 of 2 items/);
    assert.equal(inferShape(parseBody(STREAM))["[].data.items[].name"], "string");
    const o = outline("text/event-stream", STREAM, ["alpha one"]);
    assert.ok(JSON.stringify(o).includes("items"), JSON.stringify(o));
  });

  test("a line of text that only opens like a stream field is not one", () => {
    // no line break: a data: URL, a one-line error
    for (const body of ["data:image/png;base64,iVBORw0KGgo=", "id: 5 not found", ":(", "retry", "event"])
      assert.equal(looksLikeEventStream(body), false, body);
    for (const body of [": ping\n\n", 'data: {"a":1}\n\n', "event: tick\r\ndata: 1\r\n\r\n", "data\n\n"])
      assert.equal(looksLikeEventStream(body), true, JSON.stringify(body));
    // a read that expects JSON and gets such a line is what it was before streams were read: not an empty list
    const o = OperationSchema.parse({
      name: "list",
      request: { method: "GET", url: "https://s.test/api/list", headers: {} },
      slots: [],
      params: [],
      trigger: { url: "https://s.test/list" },
      response: { format: "json", extract: "[*]" },
      readOnly: true,
    });
    const answered = (body: string) =>
      classify(o, { status: 200, headers: { "content-type": "text/plain" }, body }).class;
    assert.equal(answered("id: 5 not found"), "drift");
    assert.equal(answered("data:text/plain;base64,aGk="), "drift");
  });

  test("a JSON body is never taken for a stream", () => {
    assert.deepEqual(parseBody('{"data":"x"}'), { data: "x" });
    assert.deepEqual(parseBody('["event: x"]'), ["event: x"]);
  });
});

describe("the content type decides whether a body is a stream, wherever there is one", () => {
  const read = (response: Record<string, unknown>) =>
    OperationSchema.parse({
      name: "list",
      request: { method: "GET", url: "https://s.test/api/list", headers: {} },
      slots: [],
      params: [],
      trigger: { url: "https://s.test/list" },
      response: { format: "json", ...response },
      readOnly: true,
    });

  test("text/event-stream is a stream whatever its first line, and one that ended with no bytes is an empty list", () => {
    const body = "extension: v\ndata: hello\n\n";
    assert.equal(looksLikeEventStream(body), false, "the syntax alone would not say so");
    assert.deepEqual(parseBody(body, undefined, "text/event-stream"), [{ event: "message", data: "hello" }]);
    const j = judge(read({}), { status: 200, headers: sse, body });
    assert.equal(j.class, "ok", j.reason);
    assert.deepEqual(j.data, [{ event: "message", data: "hello" }]);
    assert.deepEqual(parseBody("", undefined, "text/event-stream; charset=utf-8"), []);
    const ended = judge(op(), answer(""));
    assert.deepEqual([ended.class, ended.reason], ["ok", "no results"]);
    // a capture's exchange: its outline reads the events too
    assert.ok(JSON.stringify(outline("text/event-stream", body, [])).includes("data"));
  });

  test("any other content type is never a stream: plain text that opens like a field is not JSON", () => {
    for (const body of ["data: temporarily unavailable\n", ": maintenance\n", "id: 5 not found\n"]) {
      assert.throws(() => parseBody(body, undefined, "text/plain"), body);
      for (const o of [read({}), read({ extract: "[*]" })]) {
        const c = classify(o, { status: 200, headers: { "content-type": "text/plain" }, body });
        assert.equal(c.class, "drift", `${JSON.stringify(body)}: ${c.reason}`);
        assert.match(c.reason, /not JSON/);
      }
      assert.equal(outline("text/plain", body, []), undefined, body);
    }
  });

  test("only a body that comes with no content type at all is judged by its syntax", () => {
    assert.deepEqual(parseBody(STREAM), EVENTS);
    assert.deepEqual(parseBody(STREAM, undefined, ""), EVENTS);
    assert.equal(classify(read({ extract: "[*]" }), { status: 200, headers: {}, body: STREAM }).class, "ok");
  });

  test("an empty body is a stream when its content type says so, in learning as in a call", () => {
    const exchange = (contentType: string) => ({
      id: 1,
      resourceType: "fetch",
      request: { method: "GET", url: "https://s.test/api/live?q=alpha", headers: {} },
      response: { status: 200, headers: { "content-type": contentType }, contentType, body: "" },
    });
    const learned = (contentType: string) =>
      learnOperation({
        name: "live",
        readOnly: true,
        trigger: { url: "https://s.test/live?q={q}" },
        match: { path: "/api/live" },
        examples: [{ q: "alpha" }],
        cookies: [],
        exchanges: [exchange(contentType)],
      }).operation;
    // a completed stream with no bytes: its next call's events are read as events, not as raw text
    for (const type of ["text/event-stream", "text/event-stream; charset=utf-8"]) {
      const o = learned(type);
      assert.equal(o.response.format, "json", type);
      const j = judge(o, { status: 200, headers: { "content-type": type }, body: "data: hello\n\n" });
      assert.deepEqual([j.class, j.data], ["ok", [{ event: "message", data: "hello" }]], `${type}: ${j.reason}`);
    }
    // any other type of empty answer is no stream: kept as the text it is
    const plain = learned("text/plain");
    assert.equal(plain.response.format, "html");
    // and an outline of an empty stream is the empty list it is; of empty text, nothing
    assert.ok(outline("text/event-stream", "", []), "an empty stream has an outline");
    assert.equal(outline("text/plain", "", []), undefined);
  });
});

const op = (over: Record<string, unknown> = {}): Operation =>
  OperationSchema.parse({
    name: "search",
    readOnly: true,
    trigger: { url: "http://127.0.0.1:1/live/fetch?q={q}" },
    request: { method: "GET", url: "http://127.0.0.1:1/api/live/stream?q=alpha", headers: {} },
    slots: [{ param: "q", at: ["query:q"] }],
    params: [{ name: "q", example: "alpha" }],
    response: {
      format: "json",
      contentType: "text/event-stream",
      extract: "[*].data.items",
      pick: ["name", "rank"],
      shape: inferShape(EVENTS, 200, true),
    },
    ...over,
  });
const sse = { "content-type": "text/event-stream" };
const answer = (body: string, extra: Record<string, unknown> = {}) => ({ status: 200, headers: sse, body, ...extra });

describe("the classifier judges the decoded events", () => {
  test("the finite stream is ok, with the recipe's data", () => {
    const j = judge(op(), answer(STREAM));
    assert.equal(j.class, "ok", j.reason);
    assert.deepEqual(j.data, [
      { name: "alpha one", rank: 1 },
      { name: "alpha two", rank: 2 },
    ]);
  });

  test("a renamed field is drift, as in a JSON answer", () => {
    const renamed = STREAM.replaceAll('"items"', '"results"');
    assert.equal(classify(op(), answer(renamed)).class, "drift");
    const json = JSON.stringify(parseBody(renamed));
    assert.equal(classify(op(), { status: 200, headers: {}, body: json }).class, "drift");
  });

  test("an empty stream is what an empty JSON list is", () => {
    const empty = classify(op(), answer(": nothing to say\n\n"));
    assert.deepEqual(
      [empty.class, empty.reason],
      [classify(op(), { status: 200, headers: {}, body: "[]" }).class, "no results"],
    );
  });

  test("an error event is error, never drift; its words can make it rate or auth", () => {
    const failed = classify(op(), answer(`event: error\ndata: {"message":"the answer could not be made"}\n\n`));
    assert.equal(failed.class, "error", failed.reason);
    assert.match(failed.reason, /error event.*could not be made/);
    // next to data, it is still the stream's failure
    assert.equal(classify(op(), answer(`${STREAM}event: error\ndata: boom\n\n`)).class, "error");
    assert.equal(classify(op(), answer("event: error\ndata: rate limit exceeded\n\n")).class, "rate");
    assert.equal(classify(op(), answer("event: error\ndata: please log in to continue\n\n")).class, "auth");
  });

  test("a rate limit or a challenge answered instead of the stream gets its class", () => {
    assert.equal(classify(op(), { status: 429, headers: {}, body: '{"message":"Too many requests"}' }).class, "rate");
    const wall =
      '<!doctype html><html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget"></div></body></html>';
    assert.equal(
      classify(op(), { status: 403, headers: { "content-type": "text/html" }, body: wall }).class,
      "blocked",
    );
  });

  test("a cut stream with data is ok and says it was cut; one cut before any event, or before the data, is error", () => {
    const truncated = "the event stream was still open after 10 s, so it was read no further";
    const j = judge(op(), answer(`${STREAM}data: {"tick":`, { truncated }));
    assert.equal(j.class, "ok", j.reason);
    assert.equal(j.truncated, truncated);
    const none = classify(op(), answer(": ping\n\n", { truncated }));
    assert.equal(none.class, "error", none.reason);
    assert.match(none.reason, /no event/);
    const later = classify(op(), answer('data: {"progress":1}\n\n', { truncated }));
    assert.equal(later.class, "error", later.reason);
    assert.match(later.reason, /may come later/);
  });
});

describe("against the fixture", () => {
  let fx: Fixture;
  before(async () => {
    fx = await startFixture();
  });
  after(async () => {
    await closeBrowser();
    await fx.close();
    rmSync(HOME, { recursive: true, force: true, maxRetries: 10 });
  });

  describe("tier 1, no browser", () => {
    const SITE = "plainlive";
    const plain = (name: string, mode: string, response: Record<string, unknown> = { format: "json", ...recipe }) =>
      OperationSchema.parse({
        name,
        readOnly: true,
        trigger: { url: `${fx.url}/live/fetch?q={q}` },
        match: { method: "GET", path: "/api/live/plain" },
        request: { method: "GET", url: `${fx.url}/api/live/plain?mode=${mode}&q=alpha`, headers: {} },
        slots: [{ param: "q", at: ["query:q"] }],
        params: [{ name: "q", example: "alpha" }],
        response,
      });
    before(() =>
      writeSite({
        name: SITE,
        baseUrl: fx.url,
        operations: [
          plain("finite", "stream"),
          plain("forever", "forever", { format: "json", extract: "[*].data" }),
          plain("idle", "idle"),
          plain("failing", "error"),
          plain("empty", "empty"),
          plain("limited", "rate"),
          plain("walled", "challenge"),
        ],
      }),
    );
    const one = { ...fast, maxTier: 1 as const };

    test("a finite stream is read to its end", async () => {
      const r = await call(SITE, "finite", { q: "delta" }, one);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.data, items("delta"));
      assert.equal(r.truncated, undefined);
    });

    test("a stream that never ends answers within its bound, marked cut, with what arrived", async () => {
      const t0 = Date.now();
      const r = await whileItPasses(fx, call(SITE, "forever", { q: "echo" }, one), "/api/live/plain", 1000);
      const took = Date.now() - t0;
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.ok((r.data as unknown[]).length > 10, JSON.stringify(r.data).slice(0, 200));
      assert.deepEqual((r.data as unknown[])[0], { tick: 0, q: "echo" });
      assert.match(r.truncated ?? "", /still open after \d+(\.\d)? s/);
      assert.ok(took >= STREAM_MAX_MS - 1000 && took < STREAM_MAX_MS + 5000, `took ${took} ms`);
    });

    test("a stream that goes idle after two events ends at the idle bound; heartbeats do not hold it", async () => {
      const t0 = Date.now();
      const r = await call(SITE, "idle", { q: "fox" }, one);
      const took = Date.now() - t0;
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.data, items("fox"));
      assert.match(r.truncated ?? "", /no event for 3 s/);
      assert.ok(took < STREAM_IDLE_MS + 4000, `took ${took} ms`);
    });

    test("a cached answer of a cut stream says it was cut, and so does a comparison with one", async () => {
      const keep = { ...one, ignoreCoolDown: true, maxAgeMs: 60_000, changes: true };
      const first = await whileItPasses(fx, call(SITE, "idle", { q: "lima" }, keep), "/api/live/plain", 1000);
      assert.match(first.truncated ?? "", /no event for 3 s/, JSON.stringify(first));
      const hit = await call(SITE, "idle", { q: "lima" }, { ...one, maxAgeMs: 60_000 });
      assert.equal(hit.cached, true, JSON.stringify(hit));
      assert.deepEqual(hit.data, first.data);
      assert.equal(hit.truncated, first.truncated, "the cache entry says what its answer said");
      const again = call(SITE, "idle", { q: "lima" }, { ...one, ignoreCoolDown: true, changes: true });
      const next = await whileItPasses(fx, again, "/api/live/plain", 1000);
      const changes = next.changes as { sinceTruncated?: string } | undefined;
      assert.equal(changes?.sinceTruncated, first.truncated, JSON.stringify(next.changes));
    });

    test("an error event, a rate limit, a challenge and an empty stream each get their class", async () => {
      // each call past the cool-down the one before it starts
      const past = { ...one, ignoreCoolDown: true };
      const failed = await call(SITE, "failing", { q: "golf" }, past);
      assert.equal(failed.class, "error", JSON.stringify(failed));
      assert.equal(failed.healed, undefined);
      assert.equal((await call(SITE, "limited", { q: "golf" }, past)).class, "rate");
      assert.equal((await call(SITE, "walled", { q: "golf" }, past)).class, "blocked");
      const empty = await call(SITE, "empty", { q: "golf" }, past);
      assert.equal(empty.ok, true, JSON.stringify(empty));
      assert.deepEqual(empty.data, []);
    });
  });
});
