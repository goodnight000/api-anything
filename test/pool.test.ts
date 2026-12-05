import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { BodyTooLarge, MAX_BODY_BYTES, send } from "../src/http.js";
import { armSitePool, siteFetch } from "../src/proxy.js";
import type { Session } from "../src/session.js";
import { OperationSchema } from "../src/spec.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const saved = { proxy: process.env.API_ANYTHING_PROXY, noProxy: process.env.API_ANYTHING_NO_PROXY };
const none: Session = { cookies: [], values: {} };

/**
 * A server arms the pool (`serveStdio`, `serve`) so its site connections outlive Node's own 4 s idle
 * timeout; a one-shot process never does. These run in order: the first send is the unarmed one, and
 * every test after `armSitePool` sees the armed transport.
 */
describe("a server's armed direct pool", () => {
  let base = "";
  const server = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/landed", "set-cookie": ["sid=1; Path=/", "visitor=2; Path=/"] });
      res.end();
      return;
    }
    if (req.url === "/slow") return; // holds the socket until the request's own timeout aborts it
    if (req.url === "/big") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": MAX_BODY_BYTES + 1 });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  // a client's 4 s idle timeout is the default this server must not undercut
  server.keepAliveTimeout = 60_000;

  before(async () => {
    delete process.env.API_ANYTHING_PROXY;
    delete process.env.API_ANYTHING_NO_PROXY;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    if (saved.proxy === undefined) delete process.env.API_ANYTHING_PROXY;
    else process.env.API_ANYTHING_PROXY = saved.proxy;
    if (saved.noProxy === undefined) delete process.env.API_ANYTHING_NO_PROXY;
    else process.env.API_ANYTHING_NO_PROXY = saved.noProxy;
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const op = (path = "/redirect", url = `${base}${path}`) =>
    OperationSchema.parse({
      name: "items",
      readOnly: true,
      request: { method: "GET", url, headers: {} },
      slots: [],
      trigger: { url: `${base}/` },
      params: [],
    });

  test("a call answers the same armed as over Node's own fetch: redirect taken, cookies kept, body parsed", async () => {
    const plain = await send(op(), {}, none, { site: "pool-plain", minIntervalMs: 0 });
    await armSitePool();
    const armed = await send(op(), {}, none, { site: "pool-armed", minIntervalMs: 0 });
    assert.equal(plain.status, 200);
    assert.equal(armed.status, plain.status);
    assert.equal(armed.url, plain.url);
    assert.deepEqual(JSON.parse(armed.body), JSON.parse(plain.body));
    assert.deepEqual(
      armed.setCookies?.map((c) => c.name),
      plain.setCookies?.map((c) => c.name),
    );
  });

  test("a pooled direct connection survives an idle gap longer than Node's own 4 s default", async () => {
    // its own server, so the socket count is only this test's
    let opened = 0;
    const warm = createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    warm.keepAliveTimeout = 60_000;
    warm.on("connection", () => opened++);
    await new Promise<void>((r) => warm.listen(0, "127.0.0.1", r));
    const at = `http://127.0.0.1:${(warm.address() as AddressInfo).port}`;
    await armSitePool();
    opened = 0;
    try {
      assert.equal(await (await siteFetch(`${at}/a`)).text(), "ok");
      await sleep(4_500);
      assert.equal(await (await siteFetch(`${at}/b`)).text(), "ok");
      assert.equal(opened, 1, "the same socket answers both");
    } finally {
      warm.closeAllConnections();
      await new Promise<void>((r) => warm.close(() => r()));
    }
  });

  test("a declared body over the cap is still refused before it is read", async () => {
    await assert.rejects(send(op("/big"), {}, none, { site: "pool-big", minIntervalMs: 0 }), BodyTooLarge);
  });

  test("a request with no answer still ends at its own timeout", async () => {
    await assert.rejects(
      send(op("/slow"), {}, none, { site: "pool-slow", minIntervalMs: 0, timeoutMs: 300 }),
      /no response within 300 ms/,
    );
  });

  test("a proxied host still goes through the proxy, not the direct pool", async () => {
    process.env.API_ANYTHING_PROXY = "http://127.0.0.1:9";
    await assert.rejects(siteFetch("http://example.com/"), /through the proxy 127.0.0.1:9/);
  });
});
