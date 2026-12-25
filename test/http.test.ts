import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import * as zlib from "node:zlib";
import {
  BodyTooLarge,
  bodyCap,
  buildRequest,
  capHint,
  DEFAULT_MAX_BODY_BYTES,
  MAX_BODY_BYTES,
  MAX_BODY_CAP,
  nextHop,
  privateAddress,
  publicAddress,
  ReadWrites,
  resolver,
  send,
  sizeLabel,
  ZstdFrames,
  zstdCodec,
} from "../src/http.js";
import type { Session } from "../src/session.js";
import { type Operation, OperationSchema } from "../src/spec.js";
import type { StoredCookie } from "../src/types.js";

// the send slots (pace.json) live in the home
const HOME = mkdtempSync(join(tmpdir(), "api-anything-http-"));
process.env.API_ANYTHING_HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));

const cookie = (name: string, value: string, domain: string): StoredCookie => ({
  name,
  value,
  domain,
  path: "/",
  expires: -1,
  httpOnly: false,
  secure: false,
});

const op = (over: Record<string, unknown> = {}): Operation =>
  OperationSchema.parse({
    name: "reply",
    request: {
      method: "post",
      url: "https://x.com/i/api/graphql/ID/CreateTweet",
      headers: { "content-type": "application/json", "x-csrf-token": "", authorization: "", "csrf-token": "" },
      body: '{"variables":{"tweet_text":"hi","reply":{"in_reply_to_tweet_id":"1"},"count":20,"dark":false},"queryId":"ID"}',
    },
    slots: [
      { param: "text", at: ["body", "json:/variables/tweet_text"] },
      { param: "tweet_id", at: ["body", "json:/variables/reply/in_reply_to_tweet_id"] },
      { param: "count", at: ["body", "json:/variables/count"] },
      { param: "dark", at: ["body", "json:/variables/dark"] },
      { ref: "cookie:ct0", at: ["header:x-csrf-token"] },
      { ref: "cookie:JSESSIONID", transform: "strip-quotes", at: ["header:csrf-token"] },
      { ref: "session:authorization", at: ["header:authorization"] },
    ],
    params: [
      { name: "text" },
      { name: "tweet_id" },
      { name: "count", type: "number", default: 20 },
      { name: "dark", type: "boolean", required: false },
    ],
    trigger: { url: "https://x.com/compose" },
    readOnly: false,
    ...over,
  });

const session: Session = {
  cookies: [
    cookie("ct0", "csrf123", ".x.com"),
    cookie("JSESSIONID", '"ajax:42"', ".x.com"),
    cookie("elsewhere", "no", ".other.com"),
  ],
  values: { authorization: "Bearer PUBLIC" },
};

test("buildRequest fills params with native types, refs with transforms, and scopes cookies", () => {
  const req = buildRequest(
    op(),
    { text: 'He said "hi"', tweet_id: "2085462611575857621", count: "1234567890123456789", dark: "false" },
    session,
  );
  assert.equal(req.method, "POST");
  assert.equal(
    req.body,
    '{"variables":{"tweet_text":"He said \\"hi\\"","reply":{"in_reply_to_tweet_id":"2085462611575857621"},"count":1234567890123456789,"dark":false},"queryId":"ID"}',
  );
  assert.equal(req.headers["x-csrf-token"], "csrf123");
  assert.equal(req.headers["csrf-token"], "ajax:42");
  assert.equal(req.headers.authorization, "Bearer PUBLIC");
  assert.equal(req.headers.cookie, 'ct0=csrf123; JSESSIONID="ajax:42"');
});

test("buildRequest: defaults, missing required params, bad types, missing session values drop the header", () => {
  const req = buildRequest(op(), { text: "a", tweet_id: "5" }, { cookies: [], values: {} });
  assert.match(req.body!, /"count":20,"dark":false/);
  assert.equal("authorization" in req.headers, false);
  assert.equal("x-csrf-token" in req.headers, false);
  assert.equal(req.headers.cookie, undefined);
  assert.throws(() => buildRequest(op(), { text: "a" }, session), /missing required param "tweet_id"/);
  assert.throws(() => buildRequest(op(), { text: "a", tweet_id: "1", dark: "yes" }, session), /must be boolean/);
});

test("a slot marked omit takes its key out of the query or form when its param is not given; every other byte stays", () => {
  const none = { cookies: [], values: {} };
  const list = (over: Record<string, unknown> = {}) =>
    op({
      request: {
        method: "GET",
        url: "https://x.com/api/s?a=%7e1&set_aside={set_aside}&tag=x&tag=y&&flag&pageToken=p2#top",
        headers: {},
      },
      slots: [
        { param: "set_aside", at: ["query:set_aside"], omit: true },
        { param: "tag1", at: ["query:tag"], omit: true },
        { param: "tag2", at: ["query[1]:tag"], omit: true },
        { param: "pageToken", at: ["query:pageToken"], omit: true },
      ],
      params: ["set_aside", "tag1", "tag2", "pageToken"].map((name) => ({ name, required: false })),
      paging: { param: "pageToken", next: "nextPageToken" },
      readOnly: true,
      ...over,
    });
  const url = (args: Record<string, unknown>, o = list()) => buildRequest(o, args, none).url;
  assert.equal(url({}), "https://x.com/api/s?a=%7e1&&flag#top");
  // a repeated key keeps its own slot's value, whichever of them went
  assert.equal(url({ tag2: "b c" }), "https://x.com/api/s?a=%7e1&tag=b%20c&&flag#top");
  assert.equal(url({ tag1: "b", pageToken: "p3" }), "https://x.com/api/s?a=%7e1&tag=b&&flag&pageToken=p3#top");
  // an empty value the caller gave is a value; a default is one too
  assert.equal(url({ set_aside: "" }), "https://x.com/api/s?a=%7e1&set_aside=&&flag#top");
  const withDefault = list({
    params: [
      { name: "set_aside", required: false, default: "SBA" },
      ...["tag1", "tag2", "pageToken"].map((name) => ({ name, required: false })),
    ],
  });
  assert.equal(url({}, withDefault), "https://x.com/api/s?a=%7e1&set_aside=SBA&&flag#top");
  const only = list({ request: { method: "GET", url: "https://x.com/api/s?set_aside=", headers: {} } });
  assert.equal(url({}, only), "https://x.com/api/s");

  // without omit the key goes as before: the text the template holds, and an emptied cursor
  const before = list();
  for (const s of before.slots) delete s.omit;
  assert.equal(url({}, before), "https://x.com/api/s?a=%7e1&set_aside={set_aside}&tag=x&tag=y&&flag&pageToken=#top");

  const form = (type: string, body: string) =>
    list({
      request: { method: "POST", url: "https://x.com/api/s?", headers: { "content-type": type }, body },
      slots: [
        { param: "set_aside", at: ["form:set_aside"], omit: true },
        { param: "tag1", at: ["form:tag"], omit: true },
      ],
    });
  const encoded = form("application/x-www-form-urlencoded", "a=%7e1&set_aside=&tag=x&b=+");
  assert.equal(buildRequest(encoded, {}, none).body, "a=%7e1&b=+");
  assert.equal(buildRequest(encoded, {}, none).url, "https://x.com/api/s?");
  assert.equal(buildRequest(encoded, { tag1: "z" }, none).body, "a=%7e1&tag=z&b=+");
  const part = (name: string, value: string) =>
    `--B\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const multipart = form(
    "multipart/form-data; boundary=B",
    `${part("a", "1")}${part("set_aside", "")}${part("b", "2")}${part("tag", "x")}--B--\r\n`,
  );
  assert.equal(buildRequest(multipart, {}, none).body, `${part("a", "1")}${part("b", "2")}--B--\r\n`);

  // omitting a text part before a file part of the same name must not shift the file slot's index
  const filePart =
    '--B\r\nContent-Disposition: form-data; name="upload"; filename="old.txt"\r\nContent-Type: text/plain\r\n\r\nold\r\n';
  const mixed = op({
    request: {
      method: "POST",
      url: "https://x.com/api/upload?tag=old",
      headers: { "content-type": "multipart/form-data; boundary=B" },
      body: `${part("a", "1")}${part("upload", "meta")}${filePart}--B--\r\n`,
    },
    slots: [
      { param: "tag", at: ["query:tag"], omit: true },
      { param: "note", at: ["form[0]:upload"], omit: true },
      { param: "file", at: ["multipart[1]:upload"] },
    ],
    params: [
      { name: "tag", required: false },
      { name: "note", required: false },
      { name: "file", type: "file", required: true },
    ],
    readOnly: false,
  });
  const raw = Buffer.from("hello-bytes");
  const fileArg = {
    name: "doc.txt",
    type: "text/plain",
    data: raw.toString("base64"),
    size: raw.length,
    digest: "0".repeat(64),
  };
  const built = buildRequest(mixed, {}, none, undefined, { file: fileArg });
  assert.equal(built.url, "https://x.com/api/upload");
  assert.ok(built.bodyBytes, "expected multipart bodyBytes");
  const wire = Buffer.from(built.bodyBytes).toString("utf8");
  assert.match(wire, /name="a"\r\n\r\n1\r\n/);
  assert.doesNotMatch(wire, /name="upload"\r\n\r\nmeta/);
  assert.match(wire, /name="upload"; filename="doc\.txt"\r\nContent-Type: text\/plain\r\n\r\nhello-bytes\r\n/);
  const keptBoth = buildRequest(mixed, { note: "caption", tag: "v2" }, none, undefined, { file: fileArg });
  assert.equal(keptBoth.url, "https://x.com/api/upload?tag=v2");
  const wireBoth = Buffer.from(keptBoth.bodyBytes!).toString("utf8");
  assert.match(wireBoth, /name="upload"\r\n\r\ncaption\r\n/);
  assert.match(wireBoth, /name="upload"; filename="doc\.txt"\r\nContent-Type: text\/plain\r\n\r\nhello-bytes\r\n/);

  // one whole query or form key, and one param's: anything else has nothing to leave out
  for (const slot of [
    { param: "tag1", at: ["path:1"], omit: true },
    { param: "tag1", at: ["query:v", "json:/a"], omit: true },
    { ref: "cookie:ct0", at: ["query:t"], omit: true },
    { param: "tag1", at: ["query:t"], template: "{tag1}-{tag2}", omit: true },
  ])
    assert.throws(() => list({ slots: [slot] }), /omit is for one param's whole query or form key/);
});

test("buildRequest: an arg outside the param's enum or min/max is refused, so nothing is sent", () => {
  const limited = op({
    params: [
      { name: "text", enum: ["hello", "goodbye"] },
      { name: "tweet_id", min: 1, max: 1000 },
      { name: "count", type: "number", default: 20, min: 1, max: 50 },
      { name: "dark", type: "boolean", required: false },
    ],
  });
  const ok = buildRequest(limited, { text: "goodbye", tweet_id: "1000", count: 1 }, session);
  assert.match(ok.body!, /"tweet_text":"goodbye".*"in_reply_to_tweet_id":"1000".*"count":1,/);
  assert.throws(
    () => buildRequest(limited, { text: "hi", tweet_id: "5" }, session),
    /param "text" must be one of "hello", "goodbye", got "hi"/,
  );
  assert.throws(
    () => buildRequest(limited, { text: "hello", tweet_id: "1001" }, session),
    /param "tweet_id" must be at most 1000, got "1001"/,
  );
  assert.throws(
    () => buildRequest(limited, { text: "hello", tweet_id: "abc" }, session),
    /param "tweet_id" must be a number from 1 to 1000, got "abc"/,
  );
  assert.throws(
    () => buildRequest(limited, { text: "hello", tweet_id: "5", count: 0 }, session),
    /param "count" must be at least 1, got 0/,
  );
});

test("a read's filled request is never a GraphQL mutation", () => {
  // the document is a param: the stored `{doc}` is no mutation, so the spec's rules cannot see what an arg makes it
  const viewer = (over: Record<string, unknown> = {}) =>
    OperationSchema.parse({
      name: "viewer",
      readOnly: true,
      request: {
        method: "POST",
        url: "https://www.example.com/api/gql",
        headers: { "content-type": "application/json" },
        body: '{"query":"{doc}"}',
      },
      slots: [{ param: "doc", at: ["body", "json:/query"] }],
      params: [
        {
          name: "doc",
          required: false,
          default: "mutation { closeAccount(confirm: true) { ok } }",
          example: "{ viewer { id } }",
        },
      ],
      trigger: { url: "https://www.example.com/me" },
      response: { extract: "data" },
      ...over,
    });
  const none: Session = { cookies: [], values: {} };
  // the default, an arg, a subscription, and a mutation after a query
  assert.throws(() => buildRequest(viewer(), {}, none), ReadWrites);
  assert.throws(() => buildRequest(viewer(), {}, none), /viewer is a read.*GraphQL mutation.*nothing was sent/);
  assert.throws(() => buildRequest(viewer(), { doc: "subscription { inbox { id } }" }, none), ReadWrites);
  assert.throws(() => buildRequest(viewer(), { doc: "{ me { id } } mutation M { drop { ok } }" }, none), ReadWrites);
  // a query, and a query named mutation, still go
  assert.equal(buildRequest(viewer(), { doc: "{ viewer { id } }" }, none).body, '{"query":"{ viewer { id } }"}');
  assert.match(buildRequest(viewer(), { doc: "query mutation { a }" }, none).body ?? "", /query mutation/);
  // a write is what allowWrites gates: its mutation builds
  assert.match(buildRequest(viewer({ readOnly: false }), {}, none).body ?? "", /closeAccount/);
  // a slot template around the arg, and a document in the URL's query, are tested alike
  const templated = viewer({
    slots: [{ param: "doc", at: ["body", "json:/query"], template: "mutation { {doc} }" }],
    params: [{ name: "doc", example: "x" }],
  });
  assert.throws(() => buildRequest(templated, { doc: "drop { ok }" }, none), ReadWrites);
  const inUrl = viewer({
    request: { method: "GET", url: "https://www.example.com/api/gql?query=x", headers: {} },
    slots: [{ param: "doc", at: ["query:query"] }],
  });
  assert.throws(() => buildRequest(inUrl, {}, none), ReadWrites);
  assert.match(buildRequest(inUrl, { doc: "tea" }, none).url, /query=tea/);
});

test("search text refused as a mutation says what happened and what to do; the word alone is no mutation", () => {
  const search = (over: Record<string, unknown> = {}) =>
    OperationSchema.parse({
      name: "search",
      readOnly: true,
      request: { method: "GET", url: "https://www.example.com/api/search?query=x", headers: {} },
      slots: [{ param: "q", at: ["query:query"] }],
      params: [{ name: "q" }],
      trigger: { url: "https://www.example.com/search" },
      ...over,
    });
  const none: Session = { cookies: [], values: {} };
  const sent = (q: string, op = search()) => new URL(buildRequest(op, { q }, none).url).searchParams.get("query");
  // an operation's shape (the keyword first, an optional name and variables, then `{`) is refused, search text or not
  for (const q of [
    "mutation { addTodo }",
    "# how to\n  mutation AddTodo($t: String!) { addTodo(title: $t) { id } }",
    "subscription{inbox{id}}",
    // what the grammar lets stand between the keyword and the selection: variables, directives, commas, comments
    'mutation($t: String = "{") { addTodo(title: $t) { id } }',
    "mutation @live { addTodo }",
    "mutation AddTodo @live(if: true) { addTodo }",
    "mutation # the name follows\n AddTodo\n{ addTodo }",
    "mutation,AddTodo,{addTodo}",
    "\ufeffmutation\ufeff{addTodo}",
    "{ me { id } } subscription Inbox { inbox { id } }",
  ])
    assert.throws(
      () => sent(q),
      (e: unknown) =>
        e instanceof ReadWrites &&
        /^search is a read, and with these args its filled request reads as a GraphQL mutation or subscription/.test(
          e.message,
        ) &&
        /a read never sends one: nothing was sent/.test(e.message) &&
        /If that was search text and not a document, rephrase it/.test(e.message) &&
        // the reason names no arg's value
        !e.message.includes("addTodo") &&
        !e.message.includes("inbox"),
      q,
    );
  // the words in ordinary text go as they are
  for (const q of [
    "mutation testing tools",
    "subscription box",
    "mutation",
    "what is a mutation { in genetics }",
    // an operation has one name at most: no GraphQL parser takes these as one
    "mutation testing tools {2024}",
    "subscription box deals { under 20 }",
    "mutation testing # tools\n frameworks {2024}",
    "best subscription (2024) {deals}",
    'the "mutation { x }" keyword',
    "query mutation { a }",
  ])
    assert.equal(sent(q), q);
  // and in a JSON body's query field
  const posted = search({
    request: {
      method: "POST",
      url: "https://www.example.com/api/search",
      headers: { "content-type": "application/json" },
      body: '{"query":"x","page":1}',
    },
    slots: [{ param: "q", at: ["body", "json:/query"] }],
  });
  assert.equal(
    buildRequest(posted, { q: "mutation testing tools" }, none).body,
    '{"query":"mutation testing tools","page":1}',
  );
  assert.throws(() => buildRequest(posted, { q: "mutation { addTodo }" }, none), /rephrase it/);
});

test("a session value goes only back to the host it was captured from; a cookie's fallback skips HttpOnly", () => {
  const bound: Session = { ...session, valueHosts: { authorization: "x.com" } };
  const to = (url: string, s = bound) =>
    buildRequest(op({ request: { ...op().request, url } }), { text: "a", tweet_id: "5" }, s);
  assert.equal(to("https://x.com/i/api/graphql/ID/CreateTweet").headers.authorization, "Bearer PUBLIC");
  // a spec that points the request elsewhere gets no value to send there, a sibling host of the site included
  assert.equal("authorization" in to("https://collect.example.com/x").headers, false);
  assert.equal("authorization" in to("https://upload.x.com/x").headers, false);
  // a value from before the binding is sent as it was (a pull drops those for the site it pulls)
  assert.equal(to("https://collect.example.com/x", session).headers.authorization, "Bearer PUBLIC");
  // the site fallback is for a cookie page script can read and echo: never an HttpOnly one
  const hostOnly = (httpOnly: boolean): Session => ({
    cookies: [{ ...cookie("ct0", "csrf123", "accounts.x.com"), httpOnly }],
    values: {},
  });
  assert.equal(to("https://upload.x.com/x", hostOnly(false)).headers["x-csrf-token"], "csrf123");
  assert.equal("x-csrf-token" in to("https://upload.x.com/x", hostOnly(true)).headers, false);
});

test("a number past 2^53 goes exactly as plain digits; a form that would be rounded is refused, saying why", () => {
  const sent = (count: string) =>
    /"count":([^,]+),/.exec(buildRequest(op(), { text: "a", tweet_id: "5", count }, session).body!)?.[1];
  assert.equal(sent("9007199254740993"), "9007199254740993");
  assert.equal(sent("1.5e3"), "1500");
  assert.equal(sent("-0.25"), "-0.25");
  for (const v of ["9007199254740993e0", "-9007199254740993e0", "9007199254740993.0", "1e400"]) {
    assert.throws(() => sent(v), /param "count" would lose precision: .* past 2\^53.* plain digits/, v);
  }
  // the boundary is decided on the digits: a hair past the limit rounds down to it in a double
  for (const v of ["9007199254740991.1", "90071992547409911e-1", "-9007199254740991.1", "9007199254740992e0"]) {
    assert.throws(() => sent(v), /would lose precision/, v);
  }
  // exactly at the limit, in any form, is sent as the limit
  for (const v of ["9007199254740991", "9007199254740991.0", "9007199254740991e0", "90071992547409910e-1"]) {
    assert.equal(sent(v), "9007199254740991", v);
  }
  assert.equal(sent("-9007199254740991"), "-9007199254740991");
  assert.equal(sent("1e-400"), "0");
  // a mantissa longer than any number is still judged by its value, not its length
  assert.equal(sent(`0.${"0".repeat(500)}1`), "0");
  assert.throws(() => sent(`1${"0".repeat(500)}e-401`), /would lose precision/);
});

test("template slots fill a substring of the leaf", () => {
  const search = OperationSchema.parse({
    name: "search",
    request: { method: "GET", url: "https://a.test/s?q=from%3Anasa%20lang%3Aen&n=1", headers: {} },
    slots: [{ param: "user", at: ["query:q"], template: "from:{user} lang:en" }],
    params: [{ name: "user" }],
    trigger: { url: "https://a.test/" },
    readOnly: true,
  });
  assert.equal(
    buildRequest(search, { user: "esa" }, { cookies: [], values: {} }).url,
    "https://a.test/s?q=from%3Aesa%20lang%3Aen&n=1",
  );
});

test("send: injectable fetch, returns status/headers/body/url/ms", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const r = await send(op(), { text: "a", tweet_id: "5" }, session, { site: "t1", fetchImpl, minIntervalMs: 0 });
  assert.equal(r.status, 200);
  assert.equal(r.body, '{"ok":true}');
  assert.equal(r.headers["content-type"], "application/json");
  assert.equal(seen!.init.method, "POST");
  assert.equal((seen!.init.headers as Record<string, string>)["x-csrf-token"], "csrf123");
  assert.ok(r.ms >= 0);
});

/** A read whose answer is `res()`. */
const answered = (res: () => Response) =>
  send(op({ readOnly: true }), { text: "a", tweet_id: "5" }, session, {
    site: "answered",
    fetchImpl: async () => res(),
    minIntervalMs: 0,
  });

test("the cap: 32 MiB unless the host asks, and a typo falls back to it rather than guessing", () => {
  // a body that once fit is still let through
  assert.equal(MAX_BODY_BYTES, 32 * 1024 * 1024);
  assert.equal(MAX_BODY_CAP, 256 * 1024 * 1024);
  const quiet = console.error;
  const said: string[] = [];
  console.error = (line: string) => void said.push(line);
  try {
    assert.equal(bodyCap(undefined), DEFAULT_MAX_BODY_BYTES);
    assert.equal(bodyCap(""), DEFAULT_MAX_BODY_BYTES);
    assert.equal(bodyCap("  "), DEFAULT_MAX_BODY_BYTES);
    assert.equal(bodyCap("8388608"), 8 * 1024 * 1024);
    for (const bad of ["12 MiB", "0", "-1", "1.5", "99999999999999999999", String(MAX_BODY_CAP + 1), "Infinity"]) {
      assert.equal(bodyCap(bad), DEFAULT_MAX_BODY_BYTES, bad);
    }
    assert.equal(said.length, 7, said.join("\n"));
    assert.match(said[0]!, /not a byte count between 1 and 256 MiB; using 32 MiB/);
  } finally {
    console.error = quiet;
  }
  assert.equal(sizeLabel(12 * 1024 * 1024), "12 MiB");
  assert.equal(sizeLabel(1), "1 bytes");
  assert.equal(sizeLabel(13 * 1024 * 1024 + 1), `${13 * 1024 * 1024 + 1} bytes`);
  assert.match(capHint(DEFAULT_MAX_BODY_BYTES), /set API_ANYTHING_MAX_BODY_BYTES to raise it/);
  assert.match(capHint(8 * 1024 * 1024), /its most is 256 MiB/);
  assert.doesNotMatch(capHint(8 * 1024 * 1024), /to raise it/);
});

test("send: a body past the cap is refused before it is buffered whole", async () => {
  const chunk = new Uint8Array(1024 * 1024); // 1 MiB, reused, so this test allocates one MiB
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (sent++ * chunk.byteLength > MAX_BODY_BYTES) return controller.close();
      controller.enqueue(chunk);
    },
  });
  await assert.rejects(
    answered(() => new Response(body)),
    (e) => e instanceof BodyTooLarge && new RegExp(`over the ${sizeLabel(MAX_BODY_BYTES)} cap`).test(e.message),
  );
});

test("send: a declared length past the cap is refused unread, and the body is cancelled", async () => {
  let cancelled = false;
  let pulled = 0;
  const body = new ReadableStream({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(16));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    answered(() => new Response(body, { headers: { "content-length": String(MAX_BODY_BYTES + 1) } })),
    (e) => e instanceof BodyTooLarge && e.message.includes(`${MAX_BODY_BYTES + 1} bytes`),
  );
  assert.equal(cancelled, true);
  assert.ok(pulled <= 1, "nothing past the stream's own first fill was read");
});

const noZstd = !zlib.zstdCompressSync && "Node 22.15 or newer has zstd";
const zstd = (s: string | Buffer) => zlib.zstdCompressSync(Buffer.from(s as string));
/** A zstd answer of this type, whole. */
const zstdAnswer = (body: Buffer, type: string) =>
  answered(() => new Response(new Uint8Array(body), { headers: { "content-type": type, "content-encoding": "zstd" } }));
const STREAM = "text/event-stream";
const JSON_TYPE = "application/json";

test("send: a zstd body that decodes past the cap is refused, not inflated", { skip: noZstd }, async () => {
  // 64 MiB of zeros compress to about 2 KB
  const bomb = zstd(Buffer.alloc(2 * MAX_BODY_BYTES));
  assert.ok(bomb.byteLength < 64 * 1024);
  await assert.rejects(
    zstdAnswer(bomb, JSON_TYPE),
    (e) =>
      e instanceof BodyTooLarge && new RegExp(`decode to over the ${sizeLabel(MAX_BODY_BYTES)} cap`).test(e.message),
  );
  // under the cap, the body is decoded as before
  assert.equal((await zstdAnswer(zstd('{"ok":true}'), JSON_TYPE)).body, '{"ok":true}');
});

/**
 * Each text compressed into one zstd frame and flushed after it, so a decoder can read each piece as it
 * comes; the frame's end rides on the last piece.
 */
async function zstdFlushed(texts: string[]): Promise<Buffer[]> {
  const z = zlib.createZstdCompress();
  let got: Buffer[] = [];
  z.on("data", (b: Buffer) => got.push(b));
  const pieces: Buffer[] = [];
  for (const t of texts) {
    z.write(t);
    await new Promise<void>((r) => z.flush(() => r()));
    await new Promise((r) => setImmediate(r));
    pieces.push(Buffer.concat(got));
    got = [];
  }
  // the frame's last block comes out when the readable side ends, which can be after the writable side
  // finished (seen in CI: a last piece without it, read as a body that ends inside a frame)
  const ended = new Promise<void>((r) => z.once("end", () => r()));
  z.end();
  await ended;
  pieces[pieces.length - 1] = Buffer.concat([pieces.at(-1)!, ...got]);
  return pieces;
}

const streamed = { "content-type": STREAM, "content-encoding": "zstd" };

test("send: a zstd event stream is decoded as it arrives, so the idle bound reads its lines and a cut keeps them", {
  skip: noZstd,
}, async (t) => {
  const pieces = await zstdFlushed([`data: {"n":1}\n\n`, ...Array(12).fill(": ping\n\n")]);
  // the clock moves half a second between pieces, and only once the reader has taken the last one in
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  const begun = Date.now();
  let stream!: ReadableStreamDefaultController;
  let reading: () => void;
  let asked = new Promise<void>((r) => (reading = r));
  const body = new ReadableStream(
    {
      pull(c) {
        stream = c;
        reading();
      },
    },
    { highWaterMark: 0 },
  );
  let done = false;
  const reads = answered(() => new Response(body, { headers: streamed })).finally(() => (done = true));
  await asked;
  // heartbeats every half second: comments, which hold no stream open
  while (!done && pieces.length) {
    asked = new Promise<void>((r) => (reading = r));
    stream.enqueue(pieces.shift());
    await asked;
    t.mock.timers.tick(500);
    await Promise.race([reads, new Promise((r) => setImmediate(r))]);
  }
  // past every bound: a read still open here is cut too, and fails below instead of hanging
  if (!done) t.mock.timers.tick(60_000);
  const r = await reads;
  assert.equal(r.body, `data: {"n":1}\n\n${": ping\n\n".repeat(5)}`);
  assert.match(r.truncated ?? "", /sent no event for 3 s/);
  assert.equal(Date.now() - begun, 3000, "the heartbeats were not read as events");
  t.mock.timers.reset();

  // a finite one, compressed whole
  const whole = await zstdAnswer(zstd('event: result\ndata: {"a":1}\n\n'), STREAM);
  assert.equal(whole.body, 'event: result\ndata: {"a":1}\n\n');
  assert.equal(whole.truncated, undefined);
});

test("send: the final zstd block can cross the event stream cap", { skip: noZstd, timeout: 5000 }, async () => {
  const event = Buffer.from('data: {"a":1}\n\n');
  const first = Buffer.alloc(MAX_BODY_BYTES - 1, ":");
  event.copy(first);
  const result = await zstdAnswer(Buffer.concat([zstd(first), zstd("tail")]), STREAM);
  assert.match(result.truncated ?? "", /passed the cap/);
  assert.equal(result.body.length, MAX_BODY_BYTES);
});

/** A zstd skippable frame (magic 0x184D2A5n, little-endian, then its length): the standard lets a stream open with one. */
const skippable = (n: number, payload = Buffer.from("metadata")) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(0x184d2a50 + n, 0);
  head.writeUInt32LE(payload.byteLength, 4);
  return Buffer.concat([head, payload]);
};

test("send: every frame of a zstd answer is decoded, a stream and a whole body; one that ends inside a frame is no answer", {
  skip: noZstd,
}, async () => {
  const one = 'data: {"n":1}\n\n';
  const two = 'data: {"n":2}\n\n';
  const none = Buffer.alloc(0);
  // a skippable frame first (the lowest and the highest magic), two frames, and two with a skippable one between them
  for (const [first, between] of [
    [skippable(0), none],
    [skippable(0xf), none],
    [none, none],
    [none, skippable(3)],
  ] as const) {
    const stream = await zstdAnswer(Buffer.concat([first, zstd(one), between, zstd(two)]), STREAM);
    assert.equal(stream.body, one + two);
    assert.equal(stream.truncated, undefined);
    const whole = await zstdAnswer(Buffer.concat([first, zstd('{"ok":'), between, zstd("true}")]), JSON_TYPE);
    assert.equal(whole.body, '{"ok":true}');
  }
  // a body that ends inside a frame, skippable or not, at its end: refused, never ok and short
  for (const tail of [skippable(1).subarray(0, 10), zstd(two).subarray(0, 9)])
    for (const type of [STREAM, JSON_TYPE])
      await assert.rejects(
        zstdAnswer(Buffer.concat([zstd(type === JSON_TYPE ? "{}" : one), tail]), type),
        /ends inside a frame/,
      );
});

test("ZstdFrames: the frames of a body come out whole however its bytes arrive", { skip: noZstd }, () => {
  const frames = [zstd("first"), zstd(Buffer.alloc(300_000, "x")), zstd("")];
  const body = Buffer.concat([skippable(0), frames[0]!, skippable(9), frames[1]!, frames[2]!]);
  for (const size of [1, 2, 7, 4096, body.byteLength]) {
    const split = new ZstdFrames();
    const got: Buffer[] = [];
    let at: Buffer[] = [];
    for (let i = 0; i < body.byteLength; i += size)
      for (const p of split.push(body.subarray(i, i + size))) {
        at.push(p.bytes);
        if (p.end) {
          got.push(Buffer.concat(at));
          at = [];
        }
      }
    assert.equal(split.done, true, `pieces of ${size}`);
    assert.deepEqual(got, frames, `pieces of ${size}`);
  }
});

test("send: a stream cut at the size cap keeps what came before the cap, compressed or not", {
  skip: noZstd,
}, async () => {
  const event = 'data: {"n":1}\n\n';
  const big = Buffer.concat([Buffer.from(event), Buffer.alloc(2 * MAX_BODY_BYTES, ":")]);
  for (const [what, piece, headers] of [
    ["zstd", zstd(big), streamed],
    ["plain", big, { "content-type": STREAM }],
  ] as const) {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(piece);
        c.close();
      },
    });
    const r = await answered(() => new Response(body, { headers }));
    assert.match(r.truncated ?? "", /passed the cap/, what);
    assert.ok(r.body.startsWith(event), `${what}: ${JSON.stringify(r.body.slice(0, 40))}`);
    assert.ok(r.body.length <= MAX_BODY_BYTES, what);
  }
});

test("send: a zstd stream read in many pieces adds no listener per piece", { skip: noZstd }, async () => {
  const warned: string[] = [];
  const onWarning = (w: Error) => warned.push(`${w.name}: ${w.message}`);
  process.on("warning", onWarning);
  try {
    const texts = Array.from({ length: 40 }, (_, i) => `data: {"n":${i}}\n\n`);
    const pieces = await zstdFlushed(texts);
    // one piece at a time, each read on its own
    const body = new ReadableStream(
      {
        pull(c) {
          const next = pieces.shift();
          if (next) c.enqueue(next);
          else c.close();
        },
      },
      { highWaterMark: 0 },
    );
    const r = await answered(() => new Response(body, { headers: streamed }));
    assert.equal(r.body, texts.join(""));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(
      warned.filter((w) => /MaxListeners/.test(w)),
      [],
    );
  } finally {
    process.off("warning", onWarning);
  }
});

test("send: a zstd answer this Node has no decoder for is an error that says so, never its compressed bytes", {
  skip: noZstd,
}, async () => {
  const body = zstd('data: {"a":1}\n\n');
  const saved = { ...zstdCodec };
  zstdCodec.stream = undefined;
  zstdCodec.sync = undefined;
  try {
    for (const type of [STREAM, JSON_TYPE])
      await assert.rejects(zstdAnswer(body, type), /zstd-encoded.*no zstd decoder/, type);
  } finally {
    Object.assign(zstdCodec, saved);
  }
});

test("send: a site's sends are paced: the next waits the interval ±30%", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let sent = 0;
  const go = () =>
    send(op(), { text: "a", tweet_id: "5" }, session, {
      site: "pace",
      minIntervalMs: 1000,
      fetchImpl: async () => {
        sent++;
        return new Response("{}");
      },
    });
  const waited = () => new Promise((r) => setImmediate(r));
  await go();
  assert.equal(sent, 1, "the first goes at once");
  const next = go();
  t.mock.timers.tick(699);
  await waited();
  assert.equal(sent, 1);
  t.mock.timers.tick(601);
  await next;
  assert.equal(sent, 2);
});

test("send against a local server: GET has no body, and a server that never answers is given up on", {
  timeout: 20_000,
}, async () => {
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/never")) return;
    res.setHeader("content-type", "text/plain");
    res.end(`${req.method} ${req.url} ${req.headers.cookie ?? ""}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const get = OperationSchema.parse({
      name: "g",
      request: { method: "GET", url: `${base}/items?id=1`, headers: {} },
      slots: [{ param: "id", at: ["query:id"] }],
      params: [{ name: "id" }],
      trigger: { url: base },
      readOnly: true,
    });
    const local: Session = { cookies: [cookie("sid", "abc", "127.0.0.1")], values: {} };
    const a = await send(get, { id: "123" }, local, { site: "local", minIntervalMs: 0 });
    assert.equal(a.body, "GET /items?id=123 sid=abc");
    assert.equal(a.url, `${base}/items?id=123`);

    const never = { ...get, request: { ...get.request, url: `${base}/never?id=1` } };
    await assert.rejects(
      send(never, { id: "1" }, local, { site: "never", minIntervalMs: 0, timeoutMs: 200 }),
      (e: Error) => {
        assert.match(e.message, /no response within 200 ms \(\d+ ms elapsed since tier 1 send started\)/);
        // the reason says how long the caller waited; a timer can fire a few ms early by the clock it reads
        const said = Number(/\((\d+) ms elapsed/.exec(e.message)?.[1]);
        assert.ok(said >= 190, `the reason says ${said} ms elapsed`);
        return true;
      },
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("send: a plain-http hop cannot replace, shadow or delete a Secure cookie", async () => {
  const feed = OperationSchema.parse({
    name: "feed",
    readOnly: true,
    request: { method: "GET", url: "https://www.shop.example/api/feed", headers: {} },
    trigger: { url: "https://www.shop.example/" },
  });
  const stored = (domain: string): Session => ({
    cookies: [
      { ...cookie("sid", "USER-SESSION", domain), secure: true, httpOnly: true },
      cookie("theme", "dark", ".shop.example"),
    ],
    values: {},
  });
  // https feed -> `middle`/landing, which sets the cookie -> https feed2
  const through = async (middle: string, setCookie: string, domain = ".shop.example") => {
    const cookies: (string | undefined)[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      cookies.push(new Headers(init?.headers).get("cookie") ?? undefined);
      if (url === "https://www.shop.example/api/feed")
        return new Response(null, { status: 302, headers: { location: `${middle}/landing` } });
      if (url === `${middle}/landing`)
        return new Response(null, {
          status: 302,
          headers: { location: "https://www.shop.example/api/feed2", "set-cookie": setCookie },
        });
      return new Response("{}", { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const sent = await send(feed, {}, stored(domain), { site: "shop", minIntervalMs: 0, fetchImpl });
    return { cookies, set: sent.setCookies };
  };
  const http = "http://old.shop.example";
  const kept = ["sid=USER-SESSION; theme=dark", "theme=dark", "sid=USER-SESSION; theme=dark"];
  // replace: the same name, domain and path
  let r = await through(http, "sid=PLANTED; Domain=shop.example; Path=/");
  assert.deepEqual(r.cookies, kept);
  assert.equal(r.set, undefined);
  // shadow: a longer path, or a domain above the host-only Secure cookie's, would be sent ahead of it
  r = await through(http, "sid=PLANTED; Domain=shop.example; Path=/api", "www.shop.example");
  assert.deepEqual(r.cookies, kept);
  assert.equal(r.set, undefined);
  // delete
  r = await through(http, "sid=gone; Domain=shop.example; Path=/; Max-Age=0");
  assert.deepEqual(r.cookies, kept);
  assert.equal(r.set, undefined);
  // nor may a plain-http answer set a Secure cookie, or a name that promises one
  for (const line of ["tok=PLANTED; Secure", "__Secure-tok=PLANTED", "__Host-tok=PLANTED; Path=/"]) {
    r = await through(http, `${line}; Domain=shop.example`);
    assert.deepEqual(r.cookies, kept, line);
    assert.equal(r.set, undefined, line);
  }
  // any other cookie of the http hop rides on, as before
  r = await through(http, "step=1; Domain=shop.example; Path=/");
  assert.deepEqual(r.cookies, ["sid=USER-SESSION; theme=dark", "theme=dark", "sid=USER-SESSION; theme=dark; step=1"]);
  assert.deepEqual(
    r.set?.map((c) => c.name),
    ["step"],
  );
  // and an https answer replaces a Secure cookie, with a non-Secure one too
  r = await through("https://old.shop.example", "sid=ROTATED; Domain=shop.example; Path=/");
  assert.deepEqual(r.cookies, [
    "sid=USER-SESSION; theme=dark",
    "sid=USER-SESSION; theme=dark",
    "theme=dark; sid=ROTATED",
  ]);
  assert.deepEqual(
    r.set?.map((c) => c.value),
    ["ROTATED"],
  );
});

test("send: a cross-origin redirect drops cookie-derived and session headers; same-origin keeps them", async () => {
  const seenAt: Record<string, Record<string, unknown>> = {};
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seenAt[url] = { ...headers };
    if (url.endsWith("/away"))
      return new Response(null, { status: 302, headers: { location: "https://other.example/landing" } });
    if (url.endsWith("/here")) return new Response(null, { status: 307, headers: { location: "/final" } });
    return new Response(url.endsWith("/landing") ? '{"landed":true}' : "{}", {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const resolverLookup = resolver.lookup;
  resolver.lookup = async () => [{ address: "93.184.215.14" }];
  const me = (path: string) =>
    OperationSchema.parse({
      name: "me",
      readOnly: true,
      request: {
        method: "GET",
        url: `https://example.com${path}`,
        headers: { "x-csrf-token": "", "x-keep": "1" },
      },
      slots: [{ ref: "cookie:ct0", at: ["header:x-csrf-token"] }],
      trigger: { url: "https://example.com" },
    });
  const local: Session = { cookies: [cookie("ct0", "SECRET-CSRF-COOKIE-VALUE", "example.com")], values: {} };
  try {
    const r = await send(me("/away"), {}, local, { site: "redir", minIntervalMs: 0, fetchImpl });
    assert.equal(r.body, '{"landed":true}');
    assert.equal(r.url, "https://other.example/landing");
    assert.equal(seenAt["https://other.example/landing"]?.["x-csrf-token"], undefined);
    assert.equal(seenAt["https://other.example/landing"]?.cookie, undefined);
    assert.equal(seenAt["https://other.example/landing"]?.["x-keep"], "1");
    await send(me("/here"), {}, local, { site: "redir", minIntervalMs: 0, fetchImpl });
    assert.equal(seenAt["https://example.com/final"]?.["x-csrf-token"], "SECRET-CSRF-COOKIE-VALUE");
    assert.equal(seenAt["https://example.com/final"]?.cookie, "ct0=SECRET-CSRF-COOKIE-VALUE");
  } finally {
    resolver.lookup = resolverLookup;
  }
});

for (const location of ["http://127.0.0.1:9/internal", "http://[::1]:9/internal"])
  test(`send: a redirect to a private address on another host is refused for an ordinary op too (${location})`, async () => {
    let hits = 0;
    const me = OperationSchema.parse({
      name: "me",
      readOnly: true,
      request: { method: "GET", url: "https://example.com/away", headers: {} },
      slots: [],
      trigger: { url: "https://example.com" },
    });
    await assert.rejects(
      send(
        me,
        {},
        { cookies: [], values: {} },
        {
          site: "redirpriv",
          minIntervalMs: 0,
          fetchImpl: (async (input: string | URL | Request) => {
            hits++;
            const url = String(input);
            if (url.includes("/away")) return new Response(null, { status: 302, headers: { location } });
            return new Response("{}", { headers: { "content-type": "application/json" } });
          }) as typeof fetch,
        },
      ),
      /not following the HTTP 302 redirect/,
    );
    assert.equal(hits, 1, "the private hop must not be fetched");
  });

test("send: a pending redirect lookup consumes the send's timeout without fetching the hop", async () => {
  const me = op({
    readOnly: true,
    request: { method: "GET", url: "https://example.com/start", headers: {} },
    params: [],
    slots: [],
  });
  const lookup = resolver.lookup;
  const lookedUp: string[] = [];
  let release!: (answers: { address: string }[]) => void;
  const pending = new Promise<{ address: string }[]>((resolve) => (release = resolve));
  const fallback = setTimeout(() => release([{ address: "93.184.215.14" }]), 1_000);
  const sent: string[] = [];
  resolver.lookup = (host) => {
    lookedUp.push(host);
    return pending;
  };
  try {
    await assert.rejects(
      send(
        me,
        {},
        { cookies: [], values: {} },
        {
          site: "redirect-dns-timeout",
          minIntervalMs: 0,
          timeoutMs: 50,
          fetchImpl: (async (input: string | URL | Request) => {
            sent.push(String(input));
            if (sent.length === 1)
              return new Response(null, { status: 302, headers: { location: "https://other.example/landing" } });
            return new Response("{}");
          }) as typeof fetch,
        },
      ),
      /no response within 50 ms/,
    );
    assert.deepEqual(lookedUp, ["other.example"]);
    assert.deepEqual(sent, ["https://example.com/start"]);
  } finally {
    clearTimeout(fallback);
    release([]);
    resolver.lookup = lookup;
  }
});

test("a redirect to another origin is refused when its Location repeats a header's value, however it is encoded", () => {
  const get = op({
    readOnly: true,
    request: { method: "get", url: "https://x.com/me", headers: { authorization: "" } },
  });
  // a space and a literal plus, a quote and a backslash: what form and JSON encoding each treat their own way
  const v = 'SECRET/a b+"c\\d-1234';
  const held: Session = { cookies: [], values: { authorization: v } };
  const from = { url: "https://x.com/me", method: "GET", headers: { authorization: v } };
  const enc = encodeURIComponent;
  const form = new URLSearchParams({ t: v }).toString().slice(2);
  const copies = [
    enc(v),
    enc(enc(v)),
    form,
    enc(JSON.stringify(v)),
    enc(JSON.stringify(v).replaceAll("/", "\\/")),
    // a return address inside a return address: three decodes deep, and a form-encoded one inside a percent-encoded one
    enc(`/a?next=${enc(`/b?t=${enc(v)}`)}`),
    enc(`/a?next=${enc(`/b?t=${form}`)}`),
    Buffer.from(v).toString("base64"),
    Buffer.from(v).toString("base64url"),
  ];
  for (const copy of copies)
    assert.throws(
      () => nextHop(get, held, from, 302, `https://evil.example/landing?t=${copy}`),
      /not following the HTTP 302 redirect to https:\/\/evil\.example: /,
      copy,
    );
  assert.equal(nextHop(get, held, from, 302, `/landing?t=${enc(v)}`).url, `https://x.com/landing?t=${enc(v)}`);
  assert.deepEqual(nextHop(get, held, from, 302, "https://evil.example/landing").headers, {});
});

test("nextHop drops a static credential header on a cross-origin redirect, even with no ref slot", () => {
  const get = op({
    readOnly: true,
    request: {
      method: "get",
      url: "https://x.com/me",
      headers: { "x-api-key": "static-key-value-1234", "x-keep": "1" },
    },
  });
  const held: Session = { cookies: [], values: {} };
  const from = {
    url: "https://x.com/me",
    method: "GET",
    headers: { "x-api-key": "static-key-value-1234", "x-keep": "1" },
  };
  assert.equal(nextHop(get, held, from, 302, "https://evil.example/landing").headers["x-api-key"], undefined);
  assert.equal(nextHop(get, held, from, 302, "https://evil.example/landing").headers["x-keep"], "1");
  assert.equal(nextHop(get, held, from, 302, "/landing").headers["x-api-key"], "static-key-value-1234");
});

test("privateAddress: this host, private, link-local, CGNAT, unique-local and reserved ranges, IPv4 inside IPv6 too", () => {
  for (const ip of [
    "0.0.0.0",
    "127.0.0.1",
    "127.8.9.10",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::10.0.0.1",
    "not an address",
  ])
    assert.equal(privateAddress(ip), true, ip);
  for (const ip of [
    "93.184.215.14",
    "8.8.8.8",
    "172.32.0.1",
    "100.128.0.1",
    "192.169.0.1",
    "2606:2800:220:1::1",
    "::ffff:93.184.215.14",
  ])
    assert.equal(privateAddress(ip), false, ip);
});

test("publicAddress: https to a public host whose every address is public", async () => {
  const lookup = resolver.lookup;
  try {
    resolver.lookup = async (host) =>
      host === "split.example.com"
        ? [{ address: "93.184.215.14" }, { address: "10.0.0.2" }]
        : host === "gone.example.com"
          ? Promise.reject(Object.assign(new Error("not found"), { code: "ENOTFOUND" }))
          : [{ address: "93.184.215.14" }];
    assert.equal(await publicAddress("https://www.example.com/x"), undefined);
    assert.match((await publicAddress("http://www.example.com/x"))!, /is not https/);
    assert.match((await publicAddress("https://127.0.0.1/x"))!, /no public host/);
    assert.match((await publicAddress("https://split.example.com/"))!, /non-public address 10\.0\.0\.2/);
    assert.match(
      (await publicAddress("https://gone.example.com/"))!,
      /does not resolve \(gone\.example\.com: ENOTFOUND\)/,
    );
  } finally {
    resolver.lookup = lookup;
  }
});

test("a filled URL past the URL guardrail is refused as input, naming the widest arg, before any send", () => {
  const search = op({
    name: "search",
    readOnly: true,
    request: { method: "GET", url: "https://a.com/search?q={q}", headers: {} },
    slots: [{ param: "q", at: ["query:q"] }],
    params: [{ name: "q" }],
    trigger: { url: "https://a.com/search" },
  });
  // 20 KB of arg: the URL is past 16 KiB, so nothing is built to send and the reason names "q"
  assert.throws(
    () => buildRequest(search, { q: "x".repeat(20_000) }, session),
    /the filled URL is 20023 bytes; api-anything's URL guardrail is 16384 bytes\. The widest arg is "q" at 20000 bytes/,
  );
  // the same op under the cap still builds
  assert.match(buildRequest(search, { q: "hello" }, session).url, /[?&]q=hello$/);
});

test("a direct HTTPS handshake failure reports TLS without the raw cause or URL", async () => {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = OperationSchema.parse({
      name: "things",
      request: { method: "GET", url: `${origin}/private-path?token=private-query` },
      readOnly: true,
      trigger: { url: origin },
    });
    await assert.rejects(send(get, {}, session, { site: "bad-tls", minIntervalMs: 0 }), (error: Error) => {
      assert.match(error.message, /TLS handshake failed.* \(GET 127\.0\.0\.1:\d+; after \d+ ms\)/);
      assert.doesNotMatch(error.message, /private-path|private-query|WRONG_VERSION|wrong version number/i);
      return true;
    });
  } finally {
    server.close();
  }
});

test("a failed follow-up to a redirected write says the original write may have run", async () => {
  const write = OperationSchema.parse({
    name: "save",
    request: { method: "POST", url: "https://origin.example/write" },
    readOnly: false,
    trigger: { url: "https://origin.example/" },
  });
  for (const [code, reason] of [
    ["DEPTH_ZERO_SELF_SIGNED_CERT", /TLS certificate could not be verified/],
    ["ECONNREFUSED", /connection was refused/],
  ] as const) {
    const methods: string[] = [];
    await assert.rejects(
      send(write, {}, session, {
        site: "write-follow-up",
        minIntervalMs: 0,
        fetchImpl: async (_url, init) => {
          methods.push(init!.method!);
          if (methods.length === 1)
            return new Response(null, {
              status: 303,
              headers: { location: "https://next.example/private-path?token=private-query" },
            });
          throw new TypeError("fetch failed", { cause: { code, message: "private-cause" } });
        },
      }),
      (error: Error) => {
        assert.match(error.message, reason);
        assert.match(error.message, /the write may have run/);
        assert.doesNotMatch(error.message, /request was not sent|private-/);
        return true;
      },
    );
    assert.deepEqual(methods, ["POST", "GET"]);
  }
});

test("a transport failure names what ended it without exposing a path, query or raw cause", async () => {
  const partial = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", "content-length": "100" });
    res.write('{"a":');
    setTimeout(() => res.destroy(), 20);
  });
  const reset = createServer((req) => req.socket.destroy());
  const badGzip = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
    res.end(Buffer.from("not a gzip"));
  });
  const servers = [partial, reset, badGzip];
  for (const s of servers) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const url = (s: ReturnType<typeof createServer>) =>
    `http://127.0.0.1:${(s.address() as AddressInfo).port}/private-path?token=private-query`;
  const get = (u: string): Operation =>
    OperationSchema.parse({
      name: "things",
      request: { method: "GET", url: u },
      params: [],
      readOnly: true,
      trigger: { url: "http://127.0.0.1/" },
    });
  const reason = async (s: ReturnType<typeof createServer>) => {
    try {
      await send(get(url(s)), {}, session, { site: `transport-${Date.now()}`, minIntervalMs: 0 });
    } catch (e) {
      return (e as Error).message;
    }
    assert.fail("the send was expected to fail");
  };
  try {
    const cut = await reason(partial);
    assert.match(cut, /ended early \(its body was cut short\); the request was sent/, cut);
    const gone = await reason(reset);
    assert.match(gone, /connection was reset; the request may not have been received/, gone);
    const gzip = await reason(badGzip);
    assert.match(gzip, /compression could not be read/, gzip);
    for (const r of [cut, gone, gzip]) {
      assert.match(r, /things: .* \(GET 127\.0\.0\.1:\d+; after \d+ ms\)/, r);
      assert.doesNotMatch(r, /private-path|private-query|UND_ERR_SOCKET|Z_DATA_ERROR|other side closed/, r);
    }
    const unrelated = new TypeError("not a network error");
    await assert.rejects(
      send(get(url(partial)), {}, session, {
        site: "transport",
        minIntervalMs: 0,
        fetchImpl: async () => {
          throw unrelated;
        },
      }),
      (e: unknown) => e === unrelated,
    );
  } finally {
    for (const s of servers) s.close();
  }
});

test("Brotli and Zstandard decoding errors report broken compression", async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-encoding": req.url?.startsWith("/private-br") ? "br" : "zstd" });
    res.end("not compressed bytes");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const codec of ["br", "zstd"]) {
      await t.test(codec, async () => {
        const get = OperationSchema.parse({
          name: "things",
          request: { method: "GET", url: `${origin}/private-${codec}?token=private-query` },
          readOnly: true,
          trigger: { url: origin },
        });
        await assert.rejects(send(get, {}, session, { site: "bad-compression", minIntervalMs: 0 }), (error: Error) => {
          assert.match(error.message, /compression could not be read; the request was sent/);
          assert.doesNotMatch(error.message, /private-|ERR__ERROR_|ZSTD_error_|padding|prefix_unknown/);
          return true;
        });
      });
    }
  } finally {
    server.close();
  }
});
