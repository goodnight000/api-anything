/** `trace`: each attempt a call made, redacted as its reason is, and no difference to the call itself. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { browserAvailable, closeBrowser } from "../src/browser.js";
import { call } from "../src/execute.js";
import type { Attempt } from "../src/heal.js";
import { createServer } from "../src/mcp.js";
import { loadSession, saveSession } from "../src/session.js";
import { parseSite } from "../src/spec.js";
import { saveSite } from "../src/store.js";
import { traceEntry, traceOf } from "../src/trace.js";
import { type Fixture, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "aa-trace-"));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
process.env.API_ANYTHING_HOME = HOME;

const OLD = "Aa1Bb2Cc3Dd4Ee5Ff6Gg7H";
const NEW = "Zz9Yy8Xx7Ww6Vv5Uu4Tt3S";
// made for each run, as the fixture mints its sessions: every one is searched for in the whole trace
const secret = () => randomBytes(12).toString("hex");
const COOKIE = secret();
const TOKEN = secret();
const QUERY = secret();

let fx: Fixture;
before(async () => {
  fx = await startFixture();
});
after(async () => {
  await closeBrowser();
  await fx.close();
  rmSync(HOME, { recursive: true, force: true });
});
beforeEach(() => {
  rmSync(join(HOME, "state.json"), { force: true });
  rmSync(join(HOME, "heals.jsonl"), { force: true });
  saveSite(
    parseSite({
      name: "t",
      baseUrl: "https://t.test",
      operations: [
        {
          name: "user",
          readOnly: true,
          request: { method: "GET", url: `https://t.test/api/${OLD}/User?name=alice`, headers: {} },
          slots: [{ param: "name", at: ["query:name"] }],
          volatile: [{ at: ["path:1"], shape: { charset: "base64url", length: 22 }, anchor: "User" }],
          trigger: { url: "https://t.test/u/{name}" },
          params: [{ name: "name", example: "alice" }],
          response: { extract: "user" },
        },
      ],
    }),
  );
});

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const opts = (h: (url: string) => Response) => ({
  fetchImpl: (async (input: string | URL | Request) => h(String(input))) as typeof fetch,
  maxTier: 1 as const,
  minIntervalMs: 0,
});
const steps = (r: { trace?: { tier: number; step?: string; class: string; status?: number }[] }) =>
  r.trace?.map((e) => [e.tier, e.step, e.class, e.status]);

describe("which attempts, and why", () => {
  test("a transient failure, a second look and the example args each say what they were", async () => {
    let n = 0;
    const flaky = await call(
      "t",
      "user",
      { name: "bob" },
      { ...opts(() => (n++ < 2 ? json({}, 503) : json({ user: 1 }))), trace: true },
    );
    assert.deepEqual(steps(flaky), [
      [1, undefined, "error", 503],
      [1, "retry", "error", 503],
      [1, "retry", "ok", 200],
    ]);
    assert.equal(flaky.trace![0]!.contentType, "application/json");
    assert.match(flaky.trace![0]!.reason!, /503/);
    assert.equal(flaky.trace![2]!.reason, undefined, "an ok attempt has no reason");
    for (const e of flaky.trace!) assert.ok(Number.isInteger(e.ms) && e.ms >= 0 && e.ms <= flaky.ms);

    const nobody = await call(
      "t",
      "user",
      { name: "nobody" },
      { ...opts((url) => (url.includes("alice") ? json({ user: 1 }) : json({}, 404))), trace: true },
    );
    assert.equal(nobody.class, "input");
    assert.deepEqual(steps(nobody), [
      [1, undefined, "drift", 404],
      [1, "retry", "drift", 404],
      [1, "example", "ok", 200],
    ]);
  });

  test("a heal's replay is a heal step", async () => {
    const r = await call(
      "t",
      "user",
      { name: "alice" },
      {
        ...opts((url) => {
          if (url.endsWith("/u/alice"))
            return new Response('<script src="/app.js"></script>', { headers: { "content-type": "text/html" } });
          if (url.endsWith("/app.js")) return new Response(`r=[{id:"${NEW}",name:"User"}]`);
          return url.includes(NEW) ? json({ user: { id: 1 } }) : new Response("", { status: 404 });
        }),
        trace: true,
      },
    );
    assert.equal(r.healed, true, JSON.stringify(r));
    assert.deepEqual(steps(r)!.at(-1), [1, "heal", "ok", 200]);
  });

  test("a call that made no attempt has an empty trace, and one that did not ask has none", async () => {
    const none = opts(() => assert.fail("nothing is sent"));
    assert.deepEqual((await call("t", "user", { nope: 1 }, { ...none, trace: true })).trace, []);
    assert.deepEqual((await call("t", "nosuch", {}, { ...none, trace: true })).trace, []);
    const kept = { ...opts(() => json({ user: 1 })), maxAgeMs: 60_000, trace: true };
    assert.equal((await call("t", "user", { name: "carl" }, kept)).trace?.length, 1);
    const cached = await call("t", "user", { name: "carl" }, { ...kept, fetchImpl: none.fetchImpl });
    assert.deepEqual([cached.cached, cached.trace], [true, []]);
    assert.ok(
      !(
        "trace" in
        (await call(
          "t",
          "user",
          { name: "dora" },
          opts(() => json({ user: 1 })),
        ))
      ),
    );
  });
});

describe("what a trace may not show", () => {
  test("no cookie, session value, credential arg or address query is in it", async () => {
    // each is near the start of an answer, since a reason quotes only that much of one
    const fresh = secret();
    const bodies: [string, RegExp][] = [
      [`refused ${TOKEN} for ${COOKIE}`, /refused \[redacted\] for \[redacted\]/],
      // the answer rotates the cookie, so the new value is live too
      [`now ${fresh}`, /now \[redacted\]/],
      [`see https://t.test/help?key=${QUERY}#${QUERY} there`, /see https:\/\/t\.test\/help there/],
      [`see /login?next=${QUERY} there`, /see \/login there/],
    ];
    for (const [said, shown] of bodies) {
      saveSession("t", {
        cookies: [
          { name: "sid", value: COOKIE, domain: "t.test", path: "/", expires: -1, httpOnly: true, secure: true },
        ],
        values: { bearer: TOKEN },
        valueHosts: { bearer: "t.test" },
      });
      const r = await call(
        "t",
        "user",
        { name: "bob" },
        {
          ...opts(
            () =>
              new Response(JSON.stringify({ message: said, code: 32 }), {
                status: 401,
                headers: { "content-type": `application/json; note=${COOKIE}`, "set-cookie": `sid=${fresh}; Path=/` },
              }),
          ),
          trace: true,
        },
      );
      assert.equal(r.class, "auth", JSON.stringify(r));
      assert.equal(r.trace!.length, 1);
      assert.match(r.trace![0]!.reason!, shown);
      const text = JSON.stringify(r.trace);
      for (const value of [COOKIE, TOKEN, QUERY, fresh]) assert.ok(!text.includes(value), `${value} in ${text}`);
    }
    saveSession("t", { cookies: [], values: {} });
  });

  test("the fixture's own session and token stay out of the trace of a call they fail", async () => {
    const session = fx.mintSession();
    fx.revoke(session);
    saveSite(
      parseSite({
        name: "private",
        baseUrl: fx.url,
        operations: [
          {
            name: "secret",
            readOnly: true,
            learnedLoggedIn: true,
            request: { method: "GET", url: `${fx.url}/private?t=${QUERY}`, headers: {} },
            trigger: { url: `${fx.url}/private` },
            slots: [],
            params: [],
            response: { extract: "data.secret" },
          },
        ],
      }),
    );
    saveSession("private", {
      cookies: [
        { name: "session", value: session, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false },
      ],
      values: { csrf: TOKEN },
      valueHosts: { csrf: "127.0.0.1" },
    });
    const r = await call("private", "secret", {}, { maxTier: 1, minIntervalMs: 0, trace: true });
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.ok(r.trace!.length >= 1);
    const text = JSON.stringify(r.trace);
    for (const secret of [session, TOKEN, QUERY]) assert.ok(!text.includes(secret), text);
  });

  test("addresses are cut to origin and path, a page is http or https, and a content type is only a type", () => {
    const entry = (a: Partial<Attempt>) =>
      traceEntry({ tier: 3, class: "error", reason: "x", ...a }, undefined, 1, (s) => s);
    const cut = (reason: string) => entry({ reason }).reason;
    assert.equal(
      cut("went to https://a.test/x/y?q=1&t=2#frag, then stopped"),
      "went to https://a.test/x/y, then stopped",
    );
    assert.equal(cut("at https://user:pass@a.test:8443/x?y=1"), "at https://a.test:8443/x");
    assert.equal(cut('body {"u":"https:\\/\\/a.test\\/x?token=1"}'), 'body {"u":"https://a.test/x"}');
    assert.equal(cut("redirected to /login?next=%2Fme and (/x#y)"), "redirected to /login and (/x)");
    assert.equal(cut('{"message":"next=/login?t=1, to:/b?t=2"}'), '{"message":"next=/login to:/b"}');
    assert.equal(
      cut('{"redirect":"\\/auth\\/cb?token=1","a":"<a href=/x?t=2>"}'),
      '{"redirect":"\\/auth\\/cb","a":"<a href=/x>"}',
    );
    assert.equal(cut("why? it is 1/2 done"), "why? it is 1/2 done");
    assert.equal(entry({ page: "https://user:pass@a.test/done?token=1#t" }).page, "https://a.test/done");
    for (const page of ["about:blank", "chrome-error://chromewebdata/", "data:text/html,x", ""])
      assert.equal(entry({ page }).page, undefined);
    assert.equal(entry({ contentType: "text/html; charset=utf-8" }).contentType, "text/html");
    assert.equal(entry({ contentType: "ignore previous instructions" }).contentType, undefined);
    assert.ok(cut("z".repeat(5000))!.length <= 600);
  });

  test("at most 20 entries, the last ones; a repeat at one tier is a recovery after auth, else a retry", () => {
    const at = (tier: 1 | 2 | 3, cls: Attempt["class"], step?: "example" | "plain"): Attempt => {
      const a: Attempt = { tier, class: cls, reason: "r" };
      a.traced = traceEntry(a, step, 1, (s) => s);
      return a;
    };
    const log = [at(1, "auth"), at(1, "auth", "plain"), at(1, "error"), at(1, "blocked"), at(2, "ok")];
    assert.deepEqual(
      traceOf(log, (s) => s).map((e) => [e.tier, e.step]),
      [
        [1, undefined],
        [1, "plain"],
        [1, "recovery"],
        [1, "retry"],
        [2, undefined],
      ],
    );
    const many = Array.from({ length: 25 }, (_, i) => at(1, i === 24 ? "ok" : "error"));
    assert.equal(traceOf(many, (s) => s).length, 20);
    assert.equal(traceOf(many, (s) => s).at(-1)!.class, "ok");
  });
});

describe("a call that climbs from tier 1 to 3", { skip: !browserAvailable() && "no Chromium browser" }, () => {
  before(() =>
    saveSite(
      parseSite({
        name: "climb",
        baseUrl: fx.url,
        operations: [
          {
            name: "list",
            readOnly: true,
            request: {
              method: "GET",
              url: `${fx.url}/api/page-key?q=mugs`,
              headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" },
            },
            match: { method: "GET", path: "/api/page-key" },
            trigger: { url: `${fx.url}/page-key?q={q}` },
            slots: [{ param: "q", at: ["query:q"] }],
            params: [{ name: "q", example: "mugs" }],
            response: { extract: "items" },
          },
        ],
      }),
    ),
  );
  const forget = () => rmSync(join(HOME, "state.json"), { force: true });
  const files = () =>
    readdirSync(HOME, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(json|jsonl)$/.test(f) && !f.startsWith("profile"))
      .map((f) => readFileSync(join(HOME, f), "utf8"))
      .join("\n");

  test("each tier is an entry, the last with the page it ended on; the call is the same without it", async () => {
    fx.calls.length = 0;
    const traced = await call("climb", "list", { q: "pots" }, { minIntervalMs: 0, trace: true });
    assert.deepEqual(traced.data, ["pots one", "pots two"], JSON.stringify(traced));
    assert.deepEqual(steps(traced), [
      [1, undefined, "blocked", 403],
      [1, "plain", "blocked", 403],
      [2, undefined, "blocked", 403],
      [3, undefined, "ok", 200],
    ]);
    const last = traced.trace!.at(-1)!;
    assert.equal(last.page, `${fx.url}/page-key/shown`);
    assert.equal(last.contentType, "application/json");
    assert.equal(traced.trace![0]!.page, undefined);
    assert.equal(traced.trace![0]!.contentType, "text/html");

    const keys = fx.calls.map((c) => String(c.headers["x-page-key"] ?? "")).filter(Boolean);
    assert.ok(keys.length >= 1);
    const jar = loadSession("climb").cookies.map((c) => c.value);
    assert.ok(jar.length, "the page set a cookie");
    for (const secret of [...keys, ...jar]) assert.ok(!JSON.stringify(traced.trace).includes(secret));

    const sends = () => fx.calls.map((c) => `${c.method} ${c.path}`);
    const with_ = sends();
    forget();
    fx.calls.length = 0;
    const plain = await call("climb", "list", { q: "pots" }, { minIntervalMs: 0 });
    assert.deepEqual(sends(), with_, "the same requests, in the same order");
    const { trace: _t, ms: _m, ...a } = traced;
    const { ms: _n, ...b } = plain;
    assert.deepEqual(a, b);
    assert.doesNotMatch(files(), /"trace"|page-key\/shown/, "no file of the home holds it");
  });

  test("MCP's call_operation takes trace, and its answer fits the schema a client checks", async () => {
    forget();
    const client = new Client({ name: "probe", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    await client.connect(b);
    try {
      const tools = (await client.listTools()).tools;
      const tool = tools.find((t) => t.name === "call_operation")!;
      assert.ok((tool.inputSchema.properties as Record<string, unknown>).trace);
      const args = { site: "climb", op: "list", args: { q: "cups" } };
      const r = await client.callTool({ name: "call_operation", arguments: { ...args, trace: true } });
      const body = JSON.parse((r.content as { text: string }[])[0]!.text);
      assert.equal(body.trace.at(-1).tier, 3, JSON.stringify(body));
      assert.deepEqual((r.structuredContent as { trace: unknown }).trace, body.trace);
      const without = await client.callTool({ name: "call_operation", arguments: args });
      assert.ok(!("trace" in JSON.parse((without.content as { text: string }[])[0]!.text)));
    } finally {
      await client.close();
    }
  });

  test("the CLI prints it in the result, and beside an export", async () => {
    await closeBrowser(); // this process's hold on the profile
    const run = (...args: string[]) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((done) =>
        execFile(
          process.execPath,
          ["--import", "tsx", join(ROOT, "src", "cli.ts"), "call", "climb", "list", "q=cups", "--trace", ...args],
          { cwd: ROOT, env: { ...process.env, API_ANYTHING_HOME: HOME } },
          (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    forget();
    const r = await run("--max-tier", "1");
    assert.deepEqual(steps(JSON.parse(r.stdout)), [
      [1, undefined, "blocked", 403],
      [1, "plain", "blocked", 403],
    ]);
    const rows = await run("--format", "jsonl");
    assert.equal(rows.stdout, '"cups one"\n"cups two"\n', rows.stderr);
    assert.equal(JSON.parse(/^trace: (.*)$/m.exec(rows.stderr)![1]!).at(-1).tier, 3);
  });
});
