/**
 * The MCP server's and the CLI's answers to odd input, the store's files, and the scan that keeps a
 * live credential out of an export: no browser. Each test is a regression for a bug that was fixed.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { call } from "../../src/execute.js";
import { createServer } from "../../src/mcp.js";
import { scanSecrets } from "../../src/secrets.js";
import { clearStale, loadSite, markStale, staleMark } from "../../src/store.js";
import { type EdgeFixture, startEdgeFixture, TOKEN } from "./browser-surface.fixture.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");
const TMP = mkdtempSync(join(tmpdir(), "api-anything-edge-cli-"));
const fast = { minIntervalMs: 0 };
after(() => rmSync(TMP, { recursive: true, force: true, maxRetries: 10 }));
let homes = 0;
/** A fresh API_ANYTHING_HOME, made current for in-process calls. */
function newHome(): string {
  const h = join(TMP, `home${++homes}`);
  mkdirSync(join(h, "sites"), { recursive: true });
  process.env.API_ANYTHING_HOME = h;
  return h;
}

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

function cli(home: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["--import", "tsx", CLI, ...args], {
      cwd: ROOT,
      env: { ...process.env, API_ANYTHING_HOME: home },
    });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/* ------------------------------------------------------------ MCP */

describe("MCP server edge cases (in-memory)", () => {
  let fx: EdgeFixture;
  let client: Client;
  before(async () => {
    fx = await startEdgeFixture();
    const home = newHome();
    writeSpec(home, fx, [
      op(fx, "get", "/data-page?name={name}"),
      op(fx, "huge", "/huge-page?name={name}", "/api/huge-items"),
    ]);
    writeFileSync(join(home, "sites", "broken.json"), "{ not json");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    client = new Client({ name: "edge", version: "0" });
    await client.connect(b);
  });
  after(async () => {
    await client.close();
    await fx.close();
  });
  const text = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { text: string }[])[0]!.text;

  test("unknown site, unknown op, missing param: isError with a next hint", async () => {
    for (const args of [
      { site: "nope", op: "x" },
      { site: "edge", op: "nope" },
      { site: "edge", op: "get" },
    ]) {
      const r = await client.callTool({ name: "call_operation", arguments: args });
      assert.equal(r.isError, true);
      assert.ok(JSON.parse(text(r)).next, text(r));
    }
    const ops = await client.callTool({ name: "list_operations", arguments: { site: "nope" } });
    assert.equal(ops.isError, true);
  });

  test("wrongly typed tool args are rejected as isError", async () => {
    const r = await client.callTool({
      name: "call_operation",
      arguments: { site: "edge", op: "get", args: "name=bob" },
    });
    assert.equal(r.isError, true);
  });

  test("list_sites reports a corrupt spec per site and still lists the rest", async () => {
    const r = JSON.parse(text(await client.callTool({ name: "list_sites", arguments: {} })));
    assert.ok(r.find((s: { name: string; error?: string }) => s.name === "broken")?.error);
    assert.ok(r.some((s: { name: string }) => s.name === "edge"));
  });

  test("concurrent tier-1 calls all answer with their own data", async () => {
    const names = ["ann", "ben", "cat"];
    const rs = await Promise.all(
      names.map((name) =>
        client.callTool({ name: "call_operation", arguments: { site: "edge", op: "get", args: { name } } }),
      ),
    );
    assert.deepEqual(
      rs.map((r) => JSON.parse(text(r)).data.name),
      names,
    );
  });

  test("a corrupt spec or an invalid site name comes back as JSON with a next hint, like every other failure", async () => {
    for (const site of ["broken", "../../etc/passwd"]) {
      const r = await client.callTool({ name: "call_operation", arguments: { site, op: "x" } });
      assert.equal(r.isError, true);
      let body: { next?: string };
      try {
        body = JSON.parse(text(r));
      } catch {
        assert.fail(`not JSON: ${text(r).slice(0, 160)}`);
      }
      assert.ok(body.next, text(r));
    }
  });

  test("huge results: items bigger than the output cap are cut, not dropped to an empty list", async () => {
    const r = JSON.parse(
      text(
        await client.callTool({
          name: "call_operation",
          arguments: { site: "edge", op: "huge", args: { name: "bob" } },
        }),
      ),
    );
    assert.equal(r.ok, true);
    const items = Array.isArray(r.data) ? r.data : r.data?.rows;
    assert.ok(Array.isArray(items) && items.length > 0, `data=${JSON.stringify(r.data)} truncated=${r.truncated}`);
  });
});

/* ------------------------------------------------------------ CLI args and store files */

describe("CLI args and store files", () => {
  let fx: EdgeFixture;
  let home: string;
  before(async () => {
    fx = await startEdgeFixture();
    home = newHome();
    writeSpec(home, fx, [
      {
        ...op(fx, "get", "/data-page?name={name}"),
        request: { method: "GET", url: `${fx.url}/api/data?name=alice&n=5`, headers: {} },
        slots: [
          { param: "name", at: ["query:name"] },
          { param: "n", at: ["query:n"] },
        ],
        params: [
          { name: "name", example: "alice" },
          { name: "n", type: "number", required: false },
        ],
      },
    ]);
  });
  after(() => fx.close());
  const dry = async (...args: string[]) => {
    const r = await cli(home, ["call", "edge", "get", ...args, "--dry"]);
    return { ...r, out: JSON.parse(r.stdout) };
  };

  test("k=v splits on the first '=', --json merges under k=v, empty values are kept", async () => {
    assert.match((await dry("name=a=b=c")).out.request.url, /name=a%3Db%3Dc&n=5$/);
    assert.match((await dry("--json", '{"name":"x","n":3}', "name=y")).out.request.url, /name=y&n=3$/);
    assert.match((await dry("name=")).out.request.url, /name=&n=5$/);
    assert.match(
      (await dry("name=x", "n=12345678901234567890")).out.request.url,
      /n=12345678901234567890$/,
      "no rounding past 2^53",
    );
  });

  test("malformed input fails with exit 1, a JSON error, and a next line", async () => {
    for (const args of [
      ["name=x", "--nope"],
      ["name=x", "--json"],
      ["=x"],
      ["--json", '{"name":'],
      ["name=x", "n=abc"],
    ]) {
      const r = await cli(home, ["call", "edge", "get", ...args, "--dry"]);
      assert.equal(r.code, 1, args.join(" "));
      assert.equal(JSON.parse(r.stdout).ok, false);
      assert.match(r.stderr, /^next: /m);
    }
    const bad = await cli(home, ["inspect", "../../etc/passwd"]);
    assert.equal(bad.code, 1);
  });

  test("a read-only home still serves tier-1 reads", async () => {
    process.env.API_ANYTHING_HOME = home;
    chmodSync(join(home, "sites"), 0o500);
    chmodSync(home, 0o500);
    try {
      const r = await call("edge", "get", { name: "rosa" }, fast);
      assert.equal(r.ok, true, JSON.stringify(r));
    } finally {
      chmodSync(home, 0o700);
      chmodSync(join(home, "sites"), 0o700);
    }
  });

  test("--max-tier with a non-number is rejected instead of silently meaning 'no cap, no browser'", async () => {
    const r = await cli(home, ["call", "edge", "get", "name=x", "--max-tier", "abc"]);
    assert.equal(r.code, 1);
    assert.match(JSON.parse(r.stdout).error ?? JSON.parse(r.stdout).reason ?? "", /max-tier/);
  });

  test("a corrupt session file is reported as such (file named), not as bad args", async () => {
    mkdirSync(join(home, "sessions"), { recursive: true });
    writeFileSync(join(home, "sessions", "edge.json"), '{"cookies": [');
    try {
      const r = await cli(home, ["call", "edge", "get", "name=x"]);
      const out = JSON.parse(r.stdout);
      assert.notEqual(out.class, "input", `class input with next "${out.next}"`);
      assert.match(out.reason ?? out.error ?? "", /sessions[/\\]edge\.json/);
    } finally {
      rmSync(join(home, "sessions", "edge.json"));
    }
  });

  test("site names differ only by case: one spec file must not get two sets of state", () => {
    process.env.API_ANYTHING_HOME = home;
    const upper = loadSite("EDGE");
    if (!upper) return; // case-sensitive file system: EDGE is simply unknown
    markStale("edge", "get", "probe");
    try {
      assert.ok(
        staleMark(upper.site.name, "get"),
        `loadSite("EDGE") resolves edge.json as site "${upper.site.name}", whose state is separate`,
      );
    } finally {
      clearStale("edge", "get");
    }
  });
});

/* ------------------------------------------------------------ export secret scan */

describe("export secret scan", () => {
  test("exact live values are refused raw; JWT and bearer shapes warn", () => {
    const session = {
      cookies: [
        { name: "sid", value: TOKEN, domain: "example.com", path: "/", expires: -1, httpOnly: true, secure: true },
      ],
      values: {},
    };
    const hit = scanSecrets({ url: `https://example.com/?s=${TOKEN}` }, session);
    assert.deepEqual(hit.secrets, ["$.url holds the live cookie sid"]);
    const w = scanSecrets(
      { h: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlXzEyMw" },
      { cookies: [], values: {} },
    );
    assert.match(w.warnings.join(), /JWT/);
  });

  test("a live cookie that sits percent-encoded or JSON-escaped in the spec is still refused", () => {
    const session = {
      cookies: [
        { name: "sid", value: TOKEN, domain: "example.com", path: "/", expires: -1, httpOnly: true, secure: true },
      ],
      values: {},
    };
    for (const spec of [
      { url: `https://example.com/api?s=${encodeURIComponent(TOKEN)}` },
      { body: `f.req=${encodeURIComponent(JSON.stringify({ t: TOKEN }))}` },
      { body: JSON.stringify({ t: TOKEN }).replaceAll("/", "\\/") },
    ]) {
      assert.ok(scanSecrets(spec, session).secrets.length > 0, `missed in ${JSON.stringify(spec)}`);
    }
  });
});
