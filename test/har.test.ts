import assert from "node:assert/strict";
import { test } from "node:test";
import { HarError, parseHar } from "../src/har.js";
import { cookieHeaderFor } from "../src/session.js";

const at = Date.parse("2026-01-02T03:04:05Z");

function har(entries: unknown[]) {
  return { log: { version: "1.2", entries } };
}

function page(url: string, contentType = "text/html", body = "<html></html>") {
  return {
    _resourceType: "document",
    request: { method: "GET", url, headers: [{ name: "Accept", value: contentType }] },
    response: {
      status: 200,
      headers: [{ name: "Content-Type", value: contentType }],
      content: { mimeType: contentType, text: body },
    },
  };
}

test("a HAR becomes one run: exchanges, page and cookies", () => {
  const capture = parseHar(
    har([
      page("https://har.example/search?q=alice"),
      {
        _resourceType: "xhr",
        request: {
          method: "POST",
          url: "https://har.example/api/search",
          headers: [
            { name: "Cookie", value: "sid=old; theme=dark" },
            { name: "X-Requested-With", value: "XMLHttpRequest" },
          ],
          postData: { mimeType: "application/json", text: '{"q":"alice"}' },
        },
        response: {
          status: 200,
          headers: [{ name: "Set-Cookie", value: "sid=new; Path=/; HttpOnly; SameSite=Lax" }],
          content: {
            mimeType: "application/json",
            text: Buffer.from('{"users":[{"name":"alice"}]}').toString("base64"),
            encoding: "base64",
          },
        },
      },
    ]),
    { id: "har-test", now: at },
  );

  assert.equal(capture.id, "har-test");
  assert.equal(capture.at, new Date(at).toISOString());
  assert.equal(capture.url, "https://har.example/search?q=alice");
  assert.equal(capture.finalUrl, capture.url);
  assert.deepEqual(capture.locations, [capture.url]);
  assert.deepEqual(
    capture.exchanges.map((e) => [e.id, e.resourceType, e.request.method, e.request.url]),
    [
      [1, "document", "GET", "https://har.example/search?q=alice"],
      [2, "xhr", "POST", "https://har.example/api/search"],
    ],
  );
  assert.equal(capture.exchanges[0]?.request.headers.accept, "text/html");
  assert.equal(capture.exchanges[1]?.request.headers["x-requested-with"], "XMLHttpRequest");
  assert.equal(capture.exchanges[1]?.request.body, '{"q":"alice"}');
  assert.equal(capture.exchanges[1]?.response?.status, 200);
  assert.equal(capture.exchanges[1]?.response?.contentType, "application/json");
  assert.equal(capture.exchanges[1]?.response?.body, '{"users":[{"name":"alice"}]}');
  assert.deepEqual(
    capture.cookies.map(({ name, value, domain, path, expires, httpOnly, sameSite }) => [
      name,
      value,
      domain,
      path,
      expires,
      httpOnly,
      sameSite,
    ]),
    [
      ["sid", "new", "har.example", "/", -1, true, "Lax"],
      ["theme", "dark", "har.example", "/", -1, false, undefined],
    ],
  );
});

test("HAR cookies are scoped to the entry's origin, including structured response cookies", () => {
  const entry = page("https://har.example.com/api/resource");
  const capture = parseHar(
    har([
      {
        ...entry,
        request: { ...entry.request, cookies: [{ name: "wrong-request", value: "1", domain: "other.test" }] },
        response: {
          ...entry.response,
          cookies: [
            { name: "session", value: "1", domain: ".example.com", httpOnly: true },
            { name: "wrong-response", value: "1", domain: "other.test" },
          ],
          headers: [
            ...entry.response.headers,
            { name: "Set-Cookie", value: "wrong-header=1; Domain=other.test" },
            { name: "Set-Cookie", value: "suffix=1; Domain=com" },
            { name: "Set-Cookie", value: "path-cookie=1" },
          ],
        },
      },
    ]),
  );
  assert.deepEqual(
    capture.cookies.map(({ name, domain, path, httpOnly }) => [name, domain, path, httpOnly]),
    [
      ["session", ".example.com", "/api", true],
      ["path-cookie", "har.example.com", "/api", false],
    ],
  );
});

test("HAR Set-Cookie from HTTPS is not replayed to HTTP even without a Secure attribute", () => {
  const entry = page("https://har.example/api/resource");
  const capture = parseHar(
    har([
      {
        ...entry,
        response: { ...entry.response, headers: [{ name: "Set-Cookie", value: "sid=from-har" }] },
      },
    ]),
  );
  assert.equal(cookieHeaderFor(capture.cookies, "https://har.example/api/next"), "sid=from-har");
  assert.equal(cookieHeaderFor(capture.cookies, "http://har.example/api/next"), "");
});

test("a structured HAR response cookie without a path is replaced by a header rotation in the same directory", () => {
  const entry = page("https://har.example/api/resource");
  const capture = parseHar(
    har([
      {
        ...entry,
        response: {
          ...entry.response,
          cookies: [
            { name: "sid", value: "old" },
            { name: "theme", value: "dark", path: "/" },
          ],
          headers: [{ name: "Set-Cookie", value: "sid=old" }],
        },
      },
      {
        ...entry,
        response: { ...entry.response, headers: [{ name: "Set-Cookie", value: "sid=new" }] },
      },
    ]),
  );
  assert.equal(cookieHeaderFor(capture.cookies, "https://har.example/api/next"), "sid=new; theme=dark");
  assert.equal(cookieHeaderFor(capture.cookies, "https://har.example/other"), "theme=dark");
});

test("a HAR without _resourceType infers it, and a form body from postData.params", () => {
  const capture = parseHar(
    har([
      page("https://har.example/", "text/html"),
      {
        request: {
          method: "POST",
          url: "https://har.example/api/search",
          headers: [{ name: "Content-Type", value: "application/x-www-form-urlencoded" }],
          postData: { params: [{ name: "q", value: "a b" }] },
        },
        response: { status: 200, headers: [], content: { mimeType: "application/json", text: "{}" } },
      },
    ]),
  );

  assert.equal(capture.exchanges[1]?.resourceType, "xhr");
  assert.equal(capture.exchanges[1]?.request.body, "q=a%20b");
  assert.equal(capture.exchanges[1]?.response?.body, "{}");
});

test("a WebSocket's entry is left out, and the requests after it keep their ids", () => {
  const capture = parseHar(
    har([
      page("https://har.example/"),
      {
        _resourceType: "websocket",
        _webSocketMessages: [{ type: "receive", time: 1767323045, opcode: 1, data: "hi" }],
        request: { method: "GET", url: "wss://live.har.example/socket", headers: [] },
        response: { status: 101, headers: [], content: { size: 0, mimeType: "x-unknown" } },
      },
      { ...page("https://har.example/api/users?q=alice", "application/json", "[]"), _resourceType: "fetch" },
    ]),
  );
  assert.deepEqual(
    capture.exchanges.map((e) => [e.id, e.request.url]),
    [
      [1, "https://har.example/"],
      [3, "https://har.example/api/users?q=alice"],
    ],
  );
});

test("a HAR that is not one says what is wrong", () => {
  assert.throws(() => parseHar({}), HarError);
  assert.throws(() => parseHar({ log: { entries: [] } }), /no requests/);
  assert.throws(() => parseHar(har([{ request: { method: "GET" } }])), /entry 1 has no request method or URL/);
  assert.throws(
    () => parseHar(har([{ request: { method: "GET", url: "ftp://har.example/x" } }])),
    /entry 1's request URL is not http or https/,
  );
  assert.throws(() => parseHar(har(["not an entry"])), /entry 1 is not an object/);
});
