/** A kept connection the site has closed: a read asks once more, a write never does. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { call } from "../src/execute.js";
import { parseSite } from "../src/spec.js";
import { saveSite } from "../src/store.js";

const home = mkdtempSync(join(tmpdir(), "aa-stale-"));
process.env.API_ANYTHING_HOME = home;
process.env.API_ANYTHING_LOCAL_ONLY = "1";
let server: Server;
/** what came, as "<connection>:<method>" */
let got: string[] = [];
/** how many requests a connection answers before the next one on it is met with a reset */
let answers = 1;
const opts = { maxTier: 1 as const, minIntervalMs: 0 };

before(async () => {
  let connections = 0;
  server = createServer((socket) => {
    const id = ++connections;
    let n = 0;
    socket.on("error", () => {});
    socket.on("data", (d) => {
      got.push(`${id}:${String(d).split(" ")[0]}`);
      if (++n > answers) return void socket.resetAndDestroy();
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 14\r\n\r\n{"items":[{}]}');
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const op = (name: string, method: string) => ({
    name,
    readOnly: method === "GET",
    request: { method, url: `${base}/${name}`, ...(method === "POST" ? { body: "x=1" } : {}) },
    trigger: { url: base },
    response: { format: "json", extract: "items" },
  });
  saveSite(parseSite({ name: "stale", baseUrl: base, operations: [op("list", "GET"), op("save", "POST")] }));
});
after(() => {
  server.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  got = [];
});

test("a read on a connection the site has closed is asked again on a new one, and answers", async () => {
  answers = 1;
  assert.equal((await call("stale", "list", {}, opts)).ok, true);
  await new Promise((done) => setTimeout(done, 100)); // the connection is free for the next request a moment later
  const r = await call("stale", "list", {}, opts);
  assert.equal(r.ok, true, JSON.stringify(r));
  const [first] = got[0]!.split(":");
  assert.deepEqual([got.length, got[1]], [3, `${first}:GET`], "the second went over the kept connection first");
  assert.notEqual(got[2]!.split(":")[0], first);
});

test("not on another kept connection, which may be as dead", async () => {
  answers = 1;
  // two kept connections, both with their one answer behind them
  await Promise.all([call("stale", "list", {}, opts), call("stale", "list", {}, opts)]);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(new Set(got.map((g) => g.split(":")[0])).size, 2);
  const r = await call("stale", "list", {}, opts);
  assert.equal(r.ok, true, JSON.stringify(r));
});

test("a read that a redirect turned into a write is not", async () => {
  answers = 0;
  let sent: string[] = [];
  const fetchImpl = (async (url: string) => {
    sent.push(new URL(url).pathname + new URL(url).search);
    if (sent.length === 1) return new Response(null, { status: 302, headers: { location: "/save?_method=PATCH" } });
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  }) as typeof fetch;
  assert.equal((await call("stale", "list", {}, { ...opts, fetchImpl })).ok, false);
  assert.deepEqual(sent, ["/list", "/save?_method=PATCH"]);
  // and the same redirect to a read is
  sent = [];
  const toRead = (async (url: string) => {
    sent.push(new URL(url).pathname);
    if (sent.length === 1) return new Response(null, { status: 302, headers: { location: "/list2" } });
    if (sent.length === 2) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    return new Response('{"items":[{}]}', { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  assert.equal((await call("stale", "list", {}, { ...opts, fetchImpl: toRead })).ok, true);
  assert.deepEqual(sent, ["/list", "/list2", "/list2"]);
});

test("the second ask waits for no slot and spends no more of a budget", async () => {
  let n = 0;
  const fetchImpl = (async () => {
    if (n++ === 0) throw new TypeError("fetch failed", { cause: { code: "UND_ERR_SOCKET" } });
    return new Response('{"items":[{}]}', { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  process.env.API_ANYTHING_PACE = "stale:perHour=1,stale:interval=1h";
  try {
    const r = await call("stale", "list", {}, { maxTier: 1, fetchImpl });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(n, 2);
    assert.equal((await call("stale", "list", {}, { maxTier: 1, fetchImpl })).budget, true);
    assert.equal(n, 2);
  } finally {
    delete process.env.API_ANYTHING_PACE;
  }
});

test("a read through a proxy is asked again too", async () => {
  let n = 0;
  const proxy = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", () => {
      if (++n === 1) return void socket.resetAndDestroy();
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 14\r\n\r\n{"items":[{}]}');
    });
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  process.env.API_ANYTHING_PROXY = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  process.env.API_ANYTHING_NO_PROXY = "<-loopback>";
  try {
    const r = await call("stale", "list", {}, opts);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(n, 2);
    assert.deepEqual(got, [], "nothing went around the proxy");
  } finally {
    delete process.env.API_ANYTHING_PROXY;
    delete process.env.API_ANYTHING_NO_PROXY;
    proxy.close();
  }
});

test("once more, not on and on: a site that resets every connection is told so", async () => {
  answers = 0;
  const r = await call("stale", "list", {}, opts);
  assert.equal(r.class, "error");
  assert.match(r.reason ?? "", /the connection was reset/);
  assert.equal(got.length, 2);
});

test("a write is not", async () => {
  answers = 0;
  const r = await call("stale", "save", {}, { ...opts, allowWrites: true });
  assert.equal(r.ok, false);
  assert.equal(r.write, "may_have_applied");
  assert.deepEqual(
    got.map((g) => g.split(":")[1]),
    ["POST"],
  );
});
