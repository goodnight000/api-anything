/**
 * More than one process on api-anything's Chrome profile, and what is left of Chrome when a process
 * ends, is interrupted or is killed. Each test is a regression for a bug that was fixed.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { browserAvailable, closeBrowser } from "../../src/browser.js";
import { call } from "../../src/execute.js";
import { processesNaming } from "../fixture/processes.js";
import { type EdgeFixture, startEdgeFixture } from "./browser-surface.fixture.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");
const TMP = mkdtempSync(join(tmpdir(), "api-anything-edge-processes-"));
const fast = { minIntervalMs: 0 };
const noChrome = !browserAvailable() && "no Chromium browser installed";
const noSignals =
  process.platform === "win32" &&
  "Windows has no signals: process.kill ends the process at once, as the SIGKILL test does";
let homes = 0;
/** A fresh home. Tests run side by side, so none is made current but by the one test that calls in this process. */
function newHome(): string {
  const h = join(TMP, `home${++homes}`);
  mkdirSync(join(h, "sites"), { recursive: true });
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

interface Run {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  ms: number;
}
function cli(
  home: string,
  args: string[],
  o: { onSpawn?: (pid: number) => void; killAfterMs?: number } = {},
): Promise<Run> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const c = spawn(process.execPath, ["--import", "tsx", CLI, ...args], {
      cwd: ROOT,
      env: { ...process.env, API_ANYTHING_HOME: home },
    });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    o.onSpawn?.(c.pid!);
    const hard = o.killAfterMs ? setTimeout(() => c.kill("SIGKILL"), o.killAfterMs) : undefined;
    c.on("exit", (code, signal) => {
      clearTimeout(hard);
      resolve({ code, signal, stdout, stderr, ms: Date.now() - t0 });
    });
  });
}

/** A step that keeps a capture running, so a signal lands mid-capture. */
const BUSY = JSON.stringify([{ action: "wait", ms: 20_000 }]);
/**
 * How long a capture may take to ask for its page. It only ends a wait for something that never comes: beside
 * other files that start their first Chrome, a capture took 23 to 33 s on Windows, and over 15 s on Linux.
 */
const STARTED_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (fn()) return true;
  return fn();
}
/** Waits for a capture to ask for `path`, which proves it is under way; one that ends before that says why. */
async function started(fx: EdgeFixture, path: string, running: Promise<Run>): Promise<void> {
  let ended: Run | undefined;
  void running.then((r) => (ended = r));
  await until(() => !!ended || fx.calls.includes(path), STARTED_MS);
  assert.ok(fx.calls.includes(path), `capture never started: ${JSON.stringify(ended ?? "still running")}`);
}
/** Chrome processes launched on this home's profile. */
const chromes = (home: string) => processesNaming(join(home, "profile")).length;
/** No Chrome is left on the profile, within `ms` (listing Windows' processes takes a second or more by itself). */
const noChromes = (home: string, ms: number) =>
  until(() => chromes(home) === 0, process.platform === "win32" ? ms + 10_000 : ms);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

after(() => {
  for (const { pid } of processesNaming(TMP))
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* it ended meanwhile */
    }
  rmSync(TMP, { recursive: true, force: true, maxRetries: 10 });
});
/* ------------------------------------------------------------ two processes, one profile */

describe("two processes sharing the Chrome profile; signals and zombies", {
  skip: noChrome,
  concurrency: 2,
}, () => {
  let fx: EdgeFixture;
  before(async () => (fx = await startEdgeFixture()));
  /** A home of the test's own, with its own profile: what is left on that is this test's. */
  const ownHome = () => {
    const home = newHome();
    writeSpec(home, fx, [
      op(fx, "page", "/data-page?name={name}", "/api/data", { minTier: 3 }),
      // stored template points at a path that now 404s: drift, healable by recapture from /data-page
      op(fx, "gone", "/data-page?name={name}", "/api/gone"),
    ]);
    return home;
  };
  after(async () => {
    await closeBrowser();
    await fx.close();
  });

  async function mcpHoldingChrome(home: string) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", CLI, "mcp"],
      cwd: ROOT,
      env: { ...process.env, API_ANYTHING_HOME: home } as Record<string, string>,
    });
    const client = new Client({ name: "edge", version: "0" });
    await client.connect(transport);
    const r = await client.callTool({
      name: "call_operation",
      arguments: { site: "edge", op: "page", args: { name: "mcp" } },
    });
    assert.ok(!r.isError, JSON.stringify(r));
    return { client, pid: transport.pid! };
  }

  test("a CLI capture exits cleanly and leaves no Chrome behind", async () => {
    const home = ownHome();
    const r = await cli(home, ["capture", `${fx.url}/data-page?name=cli`]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(await noChromes(home, 3000), "Chrome processes left on the profile");
  });

  test("Ctrl-C mid-capture exits 130 and kills Chrome", { skip: noSignals }, async () => {
    const home = ownHome();
    let pid = 0;
    // a wait step keeps the capture busy (the SSE page alone no longer holds a capture open)
    const running = cli(home, ["capture", `${fx.url}/sse-page?name=sigint`, "--steps", BUSY], {
      onSpawn: (p) => (pid = p),
      killAfterMs: STARTED_MS + 15_000,
    });
    // Chrome can appear before Playwright installs its signal handlers; the page request proves capture started.
    await started(fx, "/sse-page?name=sigint", running);
    process.kill(pid, "SIGINT");
    const r = await running;
    assert.equal(r.code, 130, `signal: ${r.signal}; stderr: ${r.stderr}`);
    assert.ok(await noChromes(home, 3000), "Chrome processes left on the profile");
  });

  test("SIGKILL mid-capture leaves no Chrome behind, and the next run can launch on the profile", async () => {
    const home = ownHome();
    let pid = 0;
    // a wait step keeps the capture busy (the SSE page alone no longer holds a capture open)
    const running = cli(home, ["capture", `${fx.url}/sse-page?name=sigkill`, "--steps", BUSY], {
      onSpawn: (p) => (pid = p),
      killAfterMs: STARTED_MS + 15_000,
    });
    await started(fx, "/sse-page?name=sigkill", running);
    process.kill(pid, "SIGKILL");
    await running;
    assert.ok(await noChromes(home, 5000), "orphaned Chrome processes on the profile");
    const next = await cli(home, ["capture", `${fx.url}/data-page?name=after`]);
    assert.equal(next.code, 0, next.stdout.slice(0, 300));
  });

  test("closing the MCP server's stdin exits it and its Chrome", async () => {
    const home = ownHome();
    const { client, pid } = await mcpHoldingChrome(home);
    await client.close();
    assert.ok(await until(() => !alive(pid), 5000), "server still running");
    assert.ok(await noChromes(home, 5000), "Chrome left running");
  });

  test("SIGTERM mid-capture exits promptly", { skip: noSignals }, async () => {
    const home = ownHome();
    let pid = 0;
    // a wait step keeps the capture busy (the SSE page alone no longer holds a capture open)
    const running = cli(home, ["capture", `${fx.url}/sse-page?name=sigterm`, "--steps", BUSY], {
      onSpawn: (p) => (pid = p),
      killAfterMs: STARTED_MS + 15_000,
    });
    await started(fx, "/sse-page?name=sigterm", running);
    const t0 = Date.now();
    process.kill(pid, "SIGTERM");
    const r = await running;
    assert.ok(Date.now() - t0 < 5000, `exited ${Date.now() - t0} ms after SIGTERM: ${r.stdout.slice(0, 160)}`);
    assert.ok(await noChromes(home, 3000), "Chrome processes left on the profile");
  });

  test("while an MCP server holds the profile, a CLI capture fails fast with a hint naming the lock", async () => {
    const home = ownHome();
    const { client } = await mcpHoldingChrome(home);
    try {
      const r = await cli(home, ["capture", `${fx.url}/data-page?name=second`], { killAfterMs: 60_000 });
      if (r.code === 0) return; // sharing the browser would be a fine fix too
      assert.ok(r.ms < 15_000, `took ${r.ms} ms`);
      assert.match(
        r.stderr,
        /^next: .*(in use|another|already running|mcp)/im,
        `stderr: ${r.stderr}; stdout starts: ${r.stdout.slice(0, 200)}`,
      );
    } finally {
      await client.close();
    }
  });

  test("a heal that could not launch Chrome (profile locked) does not mark the op stale for 30 min", async () => {
    const home = ownHome();
    const { client } = await mcpHoldingChrome(home);
    process.env.API_ANYTHING_HOME = home;
    let first: Awaited<ReturnType<typeof call>>;
    try {
      first = await call("edge", "gone", { name: "zed" }, fast); // same profile, other process: launch fails
    } finally {
      await client.close();
    }
    assert.ok(await noChromes(home, 5000));
    const again = await call("edge", "gone", { name: "zed" }, fast);
    assert.equal(again.ok, true, `first: ${first.reason?.slice(0, 160)}\nthen: ${JSON.stringify(again).slice(0, 400)}`);
  });

  test("the MCP server exits on SIGTERM once it has launched Chrome", { skip: noSignals }, async () => {
    const home = ownHome();
    const { client, pid } = await mcpHoldingChrome(home);
    try {
      process.kill(pid, "SIGTERM");
      assert.ok(await until(() => !alive(pid), 5000), "server still running 5 s after SIGTERM");
    } finally {
      await client.close().catch(() => {});
    }
  });
});
