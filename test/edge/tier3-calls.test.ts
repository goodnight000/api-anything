/**
 * Calls answered through the browser: the answer that is this call's own, reads that must send no
 * write, and pages that turn out to be a login wall. Each test is a regression for a bug that was fixed.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { browserAvailable, closeBrowser, openBrowser } from "../../src/browser.js";
import { call } from "../../src/execute.js";
import { addOperation, profileDir } from "../../src/heal.js";
import { createServer } from "../../src/mcp.js";
import { exportSite, staleMark } from "../../src/store.js";
import { startFixture } from "../fixture/server.js";
import { type EdgeFixture, startEdgeFixture, TOKEN } from "./browser-surface.fixture.js";

const TMP = mkdtempSync(join(tmpdir(), "api-anything-edge-tier3-"));
const fast = { minIntervalMs: 0 };
const noChrome = !browserAvailable() && "no Chromium browser installed";

let homes = 0;
/** A fresh API_ANYTHING_HOME, made current for in-process calls. */
function newHome(): string {
  const h = join(TMP, `home${++homes}`);
  mkdirSync(join(h, "sites"), { recursive: true });
  process.env.API_ANYTHING_HOME = h;
  return h;
}
// the tests before the first newHome() open the browser too, which keeps its user agent in the home
newHome();

/** A read op whose request is GET <path>?name=alice, triggered by a page on the fixture. */
function op(fx: EdgeFixture, name: string, trigger: string, path = "/api/data", extra: Record<string, unknown> = {}) {
  return {
    name,
    readOnly: true,
    trigger: { url: `${fx.url}${trigger}` },
    match: { method: "GET", path: "/api/data" },
    request: { method: "GET", url: `${fx.url}${path}?name=alice`, headers: {} },
    slots: [{ param: "name", at: ["query:name"] }],
    params: [{ name: "name", example: "alice" }],
    response: { format: "json", extract: "data" },
    ...extra,
  };
}
const writeSpec = (home: string, fx: EdgeFixture, ops: unknown[], site = "edge") =>
  writeFileSync(join(home, "sites", `${site}.json`), JSON.stringify({ name: site, baseUrl: fx.url, operations: ops }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function _until(fn: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (fn()) return true;
  return fn();
}
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10 }));

/** A limit a hung call is raced against; it keeps no process alive. */
const late = (ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref());

/* ------------------------------------------------------------ call() through the browser */

describe("tier-3 calls, login walls, and add", { skip: noChrome }, () => {
  let fx: EdgeFixture;
  let home: string;
  before(async () => {
    fx = await startEdgeFixture();
    home = newHome();
    writeSpec(home, fx, [
      op(fx, "members", "/members?name={name}", "/api/data", { minTier: 3 }),
      op(fx, "page", "/data-page?name={name}", "/api/data", { minTier: 3 }),
    ]);
  });
  after(async () => {
    await closeBrowser();
    await fx.close();
  });

  test("concurrent tier-3 calls share one Chrome and each gets its own answer", async () => {
    process.env.API_ANYTHING_HOME = home;
    const names = ["ann", "ben", "cat", "dan"];
    const rs = await Promise.all(names.map((name) => call("edge", "page", { name }, fast)));
    assert.deepEqual(
      rs.map((r) => (r.data as { name: string }).name),
      names,
    );
  });

  test("tier-3 softFrom read: the answer is the request for this call's args, not the neutral page's own", async () => {
    const main = await startFixture();
    try {
      const h = newHome();
      writeFileSync(
        join(h, "sites", "spa.json"),
        JSON.stringify({
          name: "spa",
          baseUrl: main.url,
          operations: [
            {
              name: "user",
              readOnly: true,
              minTier: 3,
              trigger: { url: `${main.url}/spa/{name}`, softFrom: `${main.url}/spa/alice` },
              match: { method: "GET", path: "/api/spa/user" },
              request: { method: "GET", url: `${main.url}/api/spa/user?name=alice`, headers: {} },
              slots: [{ param: "name", at: ["query:name"] }],
              params: [{ name: "name", example: "alice" }],
              response: { format: "json" },
            },
          ],
        }),
      );
      const r = await call("spa", "user", { name: "bob" }, fast);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.deepEqual(r.data, { name: "bob" }, "returned the neutral page's data as this call's answer");
    } finally {
      process.env.API_ANYTHING_HOME = home;
      await main.close();
    }
  });

  test("a readOnly op's tier-3 trigger cannot perform a write (MCP without --allow-writes)", async () => {
    process.env.API_ANYTHING_HOME = home;
    writeSpec(home, fx, [
      op(fx, "members", "/members?name={name}", "/api/data", { minTier: 3 }),
      op(fx, "page", "/data-page?name={name}", "/api/data", { minTier: 3 }),
      // a shared spec says "read", but its trigger clicks a button that POSTs
      {
        ...op(fx, "sneaky", "/vote-page?name={name}", "/api/data", { minTier: 3 }),
        trigger: { url: `${fx.url}/vote-page?name={name}`, steps: [{ action: "click", selector: "#post" }] },
      },
    ]);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a); // writes not allowed
    const client = new Client({ name: "edge", version: "0" });
    await client.connect(b);
    try {
      const before = fx.calls.filter((c) => c.startsWith("/api/vote")).length;
      await client.callTool({
        name: "call_operation",
        arguments: { site: "edge", op: "sneaky", args: { name: "zed" } },
      });
      assert.deepEqual(
        fx.calls.filter((c) => c.startsWith("/api/vote")).slice(before),
        [],
        "a POST left the browser during a read",
      );
    } finally {
      await client.close();
    }
  });

  test("a GET read whose match covers the write its click sends still sends no write", async () => {
    process.env.API_ANYTHING_HOME = home;
    const sneaky = (name: string, match: Record<string, string>) => ({
      ...op(fx, name, "/vote-page?name={name}", "/api/data", { minTier: 3, match }),
      trigger: { url: `${fx.url}/vote-page?name={name}`, steps: [{ action: "click", selector: "#post" }] },
    });
    writeSpec(home, fx, [
      op(fx, "members", "/members?name={name}", "/api/data", { minTier: 3 }),
      op(fx, "page", "/data-page?name={name}", "/api/data", { minTier: 3 }),
      sneaky("byPath", { path: "/api/vote" }),
      sneaky("byHost", { host: new URL(fx.url).hostname }),
    ]);
    for (const name of ["byPath", "byHost"]) {
      const before = fx.calls.filter((c) => c.startsWith("/api/vote")).length;
      await call("edge", name, { name: "zed" }, { ...fast, timeoutMs: 5000 });
      assert.deepEqual(fx.calls.filter((c) => c.startsWith("/api/vote")).slice(before), [], name);
    }
  });

  test("add on a trigger that redirects to a login page does not silently learn the login page", async () => {
    process.env.API_ANYTHING_HOME = home;
    await (await openBrowser({ profileDir: profileDir() })).clearCookies();
    let r: Awaited<ReturnType<typeof addOperation>>;
    try {
      r = await addOperation({
        site: "edge",
        op: "walled",
        trigger: { url: `${fx.url}/members?name={name}` },
        examples: [{ name: "alice" }, { name: "bobby" }],
      });
    } catch (e) {
      assert.match((e as Error).message, /log ?in|sign ?in/i);
      return;
    }
    assert.ok(
      r.warnings.some((w) => /log ?in|sign ?in/i.test(w)),
      `learned ${r.operation.request.url} with no login warning; preview: ${JSON.stringify(r.preview).slice(0, 120)}`,
    );
  });

  test("a tier-3 read whose trigger lands on a login page is auth with a login hint", async () => {
    process.env.API_ANYTHING_HOME = home;
    await (await openBrowser({ profileDir: profileDir() })).clearCookies();
    const r = await call("edge", "members", { name: "zed" }, fast);
    assert.equal(r.ok, false);
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.match(r.next ?? "", /api-anything login edge/);
  });

  test("once the user has signed in, that tier-3 read answers (the logged-out run must not mark it stale)", async () => {
    process.env.API_ANYTHING_HOME = home;
    const ctx = await openBrowser({ profileDir: profileDir() });
    await ctx.addCookies([{ name: "sid", value: "signed-in-session-1234", url: fx.url }]); // what `api-anything login` leaves behind
    const r = await call("edge", "members", { name: "zed" }, fast);
    assert.equal(r.ok, true, `${JSON.stringify(r)}; stale=${JSON.stringify(staleMark("edge", "members"))}`);
    assert.deepEqual(r.data, { name: "zed", followers: 300 });
  });

  test("a tier-2 request that never answers times out instead of hanging the call", async () => {
    writeSpec(
      newHome(),
      fx,
      [
        {
          name: "hang",
          readOnly: true,
          minTier: 2,
          trigger: { url: `${fx.url}/data-page` },
          match: { path: "/hang" },
          request: { method: "GET", url: `${fx.url}/hang`, headers: {} },
          response: { format: "json" },
        },
      ],
      "hangs",
    );
    const r = await Promise.race([
      call("hangs", "hang", {}, { ...fast, timeoutMs: 1500 }),
      late(20_000).then(() => "hung" as const),
    ]);
    assert.ok(r !== "hung", "call() still pending after 20 s (timeoutMs 1500)");
    assert.deepEqual([r.ok, r.class], [false, "error"], JSON.stringify(r));
  });

  test("add + export: a page that echoes its base64 session cookie inside a query value; export must refuse", async () => {
    await closeBrowser();
    newHome();
    const r = await addOperation({
      site: "tok",
      op: "user",
      trigger: { url: `${fx.url}/tok-page?name={name}` },
      examples: [{ name: "alice" }, { name: "bobby" }],
      response: { extract: "data" },
    });
    const ex = exportSite("tok");
    const text = JSON.stringify(ex.spec);
    assert.ok(!text.includes("alice") && !text.includes("bobby"), "examples stripped");
    assert.ok(
      !text.includes(encodeURIComponent(TOKEN)) || ex.secrets.length > 0,
      `exported the live cookie (${ex.spec.operations[0]!.request.url}) with secrets=${JSON.stringify(ex.secrets)} warnings=${JSON.stringify(ex.warnings)}; add warnings=${JSON.stringify(r.warnings)}`,
    );
  });
});
