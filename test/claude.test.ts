/**
 * The Claude in Chrome extension bridge: native-host install/remove, launcher quoting, stdio
 * frames, loopback RPC and the interactive driver. No real Chrome or network: only 127.0.0.1 and
 * a child process.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { AttachError } from "../src/attach.js";
import { ClaudeDriver, type ClaudeDriverRpc, parseClaudeToolResult } from "../src/claude-driver.js";
import {
  CLAUDE_EXTENSION_ID,
  CLAUDE_HOST_NAME,
  CLAUDE_REGISTRY_KEY,
  claudeHostPaths,
  claudeLauncherScript,
  claudeRpc,
  installClaudeHost,
  removeClaudeHost,
} from "../src/claude-host.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-claude-"));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const envelope = (value: unknown) => ({
  content: [{ type: "text", text: JSON.stringify({ ok: true, value }) }],
});

test("claude host paths resolve from OS and environment overrides", async () => {
  await withTempDir(async (dir) => {
    const env = { API_ANYTHING_HOME: dir };
    const win = claudeHostPaths({ env, platform: "win32" });
    assert.equal(win.stateDir, join(dir, "claude"));
    assert.equal(win.launcherPath, join(dir, "claude", "claude-host.cmd"));
    assert.equal(win.manifestPath, join(dir, "claude", `${CLAUDE_HOST_NAME}.json`));

    const overridden = claudeHostPaths({
      env: { API_ANYTHING_HOME: dir, API_ANYTHING_CLAUDE_MANIFEST_DIR: join(dir, "manifests") },
      platform: "win32",
    });
    assert.equal(overridden.manifestPath, join(dir, "manifests", `${CLAUDE_HOST_NAME}.json`));

    const linux = claudeHostPaths({
      env: { API_ANYTHING_HOME: dir, HOME: join(dir, "home"), XDG_CONFIG_HOME: join(dir, "config") },
      platform: "linux",
    });
    assert.equal(linux.launcherPath, join(dir, "claude", "claude-host.sh"));
    assert.equal(
      linux.manifestPath,
      join(dir, "config", "google-chrome", "NativeMessagingHosts", `${CLAUDE_HOST_NAME}.json`),
    );

    const mac = claudeHostPaths({
      env: { API_ANYTHING_HOME: dir, HOME: join(dir, "home") },
      platform: "darwin",
    });
    assert.equal(
      mac.manifestPath,
      join(
        dir,
        "home",
        "Library",
        "Application Support",
        "Google",
        "Chrome",
        "NativeMessagingHosts",
        `${CLAUDE_HOST_NAME}.json`,
      ),
    );
  });
});

test("claude launchers quote paths and pass the dynamic home", () => {
  const win = claudeLauncherScript(
    "win32",
    "C:\\Program Files\\nodejs\\node.exe",
    "C:\\Users\\a b\\api-anything\\dist\\cli.js",
    "C:\\Users\\a b\\.api-anything",
  );
  assert.match(win, /^@echo off\r\n/);
  assert.match(win, /set "API_ANYTHING_HOME=C:\\Users\\a b\\.api-anything"/);
  assert.match(win, /"C:\\Program Files\\nodejs\\node\.exe" "C:\\Users\\a b\\api-anything\\dist\\cli\.js" claude-host/);
  assert.doesNotMatch(win, /--import/);

  const devWin = claudeLauncherScript(
    "win32",
    "C:\\node.exe",
    "C:\\repo\\src\\cli.ts",
    "C:\\home",
    "file:///C:/repo/node_modules/tsx/dist/loader.mjs",
  );
  assert.match(devWin, /"--import" "file:\/\/\/C:\/repo\/node_modules\/tsx\/dist\/loader\.mjs"/);

  const posix = claudeLauncherScript(
    "linux",
    "/usr/bin/node",
    "/home/a b/api-anything/dist/cli.js",
    "/home/a b/.api-anything",
  );
  assert.match(posix, /^#!\/bin\/sh\n/);
  assert.match(posix, /API_ANYTHING_HOME='\/home\/a b\/\.api-anything'/);
  assert.match(posix, /exec '\/usr\/bin\/node' '\/home\/a b\/api-anything\/dist\/cli\.js' claude-host/);

  const quoted = claudeLauncherScript(
    "darwin",
    "/usr/bin/node",
    "/Users/o'brien/app/cli.js",
    "/Users/o'brien/.api-anything",
  );
  assert.ok(quoted.includes("'/Users/o'\\''brien/app/cli.js'"));
});

test("claude install writes the launcher and manifest, registers on Windows, and remove deletes them", async () => {
  await withTempDir(async (dir) => {
    const env = { API_ANYTHING_HOME: dir };
    const paths = claudeHostPaths({ env, platform: "win32" });
    const registered: Array<[string, string]> = [];
    const res = installClaudeHost({
      env,
      platform: "win32",
      execPath: "C:\\node\\node.exe",
      entry: "C:\\app\\dist\\cli.js",
      registerRegistry: (key, manifestPath) => registered.push([key, manifestPath]),
    });
    assert.equal(res.ok, true);
    assert.equal(res.host, CLAUDE_HOST_NAME);
    assert.equal(res.extensionId, CLAUDE_EXTENSION_ID);
    assert.equal(res.manifestPath, paths.manifestPath);
    assert.equal(res.launcherPath, paths.launcherPath);
    assert.match(res.next, /clau\.de\/chrome\/reconnect/);

    const manifest = JSON.parse(readFileSync(paths.manifestPath, "utf8")) as {
      name: string;
      path: string;
      type: string;
      allowed_origins: string[];
    };
    assert.equal(manifest.name, CLAUDE_HOST_NAME);
    assert.equal(manifest.type, "stdio");
    assert.equal(manifest.path, paths.launcherPath);
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${CLAUDE_EXTENSION_ID}/`]);
    assert.equal(
      readFileSync(paths.launcherPath, "utf8"),
      claudeLauncherScript("win32", "C:\\node\\node.exe", "C:\\app\\dist\\cli.js", dir),
    );
    assert.deepEqual(registered, [[CLAUDE_REGISTRY_KEY, paths.manifestPath]]);
    assert.match(
      CLAUDE_REGISTRY_KEY,
      /^HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com\.anthropic\.claude_code_browser_extension$/,
    );

    const removed: string[] = [];
    const gone = removeClaudeHost({
      env,
      platform: "win32",
      unregisterRegistry: (key) => removed.push(key),
    });
    assert.equal(gone.ok, true);
    assert.equal(gone.removed, true);
    assert.deepEqual(removed, [CLAUDE_REGISTRY_KEY]);
    assert.equal(existsSync(paths.manifestPath), false);
    assert.equal(existsSync(paths.launcherPath), false);
    assert.equal(existsSync(paths.stateDir), false);

    const linuxEnv = {
      API_ANYTHING_HOME: join(dir, "home"),
      HOME: join(dir, "user"),
      XDG_CONFIG_HOME: join(dir, "xdg"),
    };
    const linuxPaths = claudeHostPaths({ env: linuxEnv, platform: "linux" });
    const lres = installClaudeHost({
      env: linuxEnv,
      platform: "linux",
      execPath: "/usr/bin/node",
      entry: "/opt/api-anything/dist/cli.js",
    });
    assert.equal(lres.manifestPath, linuxPaths.manifestPath);
    assert.equal(existsSync(linuxPaths.manifestPath), true);
    const lgone = removeClaudeHost({ env: linuxEnv, platform: "linux" });
    assert.equal(lgone.removed, true);
    assert.equal(existsSync(linuxPaths.launcherPath), false);
  });
});

test("claudeRpc authenticates to the host record, returns results, and reports host errors", async () => {
  await withTempDir(async (dir) => {
    const token = "test-token";
    const seen: { auth?: string; tool?: string; args?: unknown }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          tool: string;
          args: unknown;
        };
        seen.push({ auth: req.headers.authorization, tool: body.tool, args: body.args });
        if (req.headers.authorization !== `Bearer ${token}`) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "unauthorized" } }));
          return;
        }
        if (body.tool === "bad-json") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("not json");
          return;
        }
        if (body.tool === "http-503") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "extension offline" } }));
          return;
        }
        if (body.tool === "fail") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: -1, message: "boom" } }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ result: { content: [{ type: "text", text: "ok" }] } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    try {
      const env = { API_ANYTHING_HOME: dir };
      const record = join(dir, "claude-host.json");
      writeFileSync(record, JSON.stringify({ pid: 1, port: address.port, token }));
      assert.deepEqual(await claudeRpc("navigate", { url: "https://example.org" }, 1000, env), {
        content: [{ type: "text", text: "ok" }],
      });
      assert.equal(seen[0]!.auth, `Bearer ${token}`);
      assert.equal(seen[0]!.tool, "navigate");
      assert.deepEqual(seen[0]!.args, { url: "https://example.org" });
      await assert.rejects(claudeRpc("fail", {}, 1000, env), /Claude extension error: boom/);
      await assert.rejects(claudeRpc("bad-json", {}, 1000, env), /answered 200 with invalid JSON/);
      await assert.rejects(claudeRpc("http-503", {}, 1000, env), /answered 503: extension offline/);

      writeFileSync(record, JSON.stringify({ pid: 1, port: address.port, token: "wrong" }));
      await assert.rejects(claudeRpc("ok", {}, 1000, env), /answered 401/);
      writeFileSync(record, JSON.stringify({ pid: 1, port: address.port }));
      await assert.rejects(
        claudeRpc("ok", {}, 1000, env),
        (e: unknown) => e instanceof AttachError && /incomplete/.test(e.message) && /claude install/.test(e.next),
      );
      writeFileSync(record, "{not json");
      await assert.rejects(
        claudeRpc("ok", {}, 1000, env),
        (e: unknown) => e instanceof AttachError && /not valid JSON/.test(e.message),
      );
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", () => resolve()));
      const closedAddress = closed.address();
      assert.ok(closedAddress && typeof closedAddress === "object");
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      writeFileSync(record, JSON.stringify({ pid: 1, port: closedAddress.port, token }));
      await assert.rejects(
        claudeRpc("ok", {}, 1000, env),
        (e: unknown) =>
          e instanceof AttachError &&
          e.message.includes(`127.0.0.1:${closedAddress.port}`) &&
          /did not answer/.test(e.message) &&
          e.message.includes("ECONNREFUSED"),
      );
      rmSync(record, { force: true });
      await assert.rejects(
        claudeRpc("ok", {}, 1000, env),
        (e: unknown) => e instanceof AttachError && /not running/.test(e.message) && /claude install/.test(e.next),
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test("the claude host speaks native-messaging frames and loopback RPC, then cleans up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-claude-host-"));
  const child = spawn(process.execPath, ["--import", "tsx", CLI, "claude-host"], {
    cwd: ROOT,
    env: { ...process.env, API_ANYTHING_HOME: dir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  const queued: Record<string, unknown>[] = [];
  const waiters: Array<(frame: Record<string, unknown>) => void> = [];
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const len = buffer.readUInt32LE(0);
      if (buffer.length < 4 + len) break;
      const frame = JSON.parse(buffer.subarray(4, 4 + len).toString("utf8")) as Record<string, unknown>;
      buffer = buffer.subarray(4 + len);
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else queued.push(frame);
    }
  });
  const nextFrame = (ms = 8000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const frame = queued.shift();
      if (frame) {
        resolve(frame);
        return;
      }
      const waiter = (f: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(f);
      };
      const timer = setTimeout(() => {
        const at = waiters.indexOf(waiter);
        if (at >= 0) waiters.splice(at, 1);
        reject(new Error(`no frame from the claude host${stderr ? `: ${stderr.trim()}` : ""}`));
      }, ms);
      waiters.push(waiter);
    });
  const sendFrame = (obj: unknown) => {
    const json = Buffer.from(JSON.stringify(obj), "utf8");
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(json.length, 0);
    child.stdin.write(Buffer.concat([hdr, json]));
  };
  try {
    const recordFile = join(dir, "claude-host.json");
    const deadline = Date.now() + 20_000;
    while (!existsSync(recordFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(recordFile), `host record should appear${stderr ? `: ${stderr.trim()}` : ""}`);
    const env = { API_ANYTHING_HOME: dir };

    sendFrame({ type: "ping" });
    assert.deepEqual(await nextFrame(), { type: "pong" });
    assert.equal((await nextFrame()).type, "status_response");
    assert.equal((await nextFrame()).type, "mcp_connected");

    const pending = claudeRpc("navigate", { url: "https://example.org", tabId: 5 }, 5000, env);
    const request = await nextFrame();
    assert.equal(request.type, "tool_request");
    assert.equal(request.method, "execute_tool");
    const params = request.params as Record<string, unknown>;
    assert.equal(params.tool, "navigate");
    assert.deepEqual(params.args, { url: "https://example.org", tabId: 5 });
    assert.equal(params.supports_tool_result_error_code, true);
    const id = String(params.tool_use_id);
    sendFrame({
      type: "tool_response",
      tool_use_id: id,
      result: { content: [{ type: "text", text: "navigated" }] },
    });
    assert.deepEqual(await pending, { content: [{ type: "text", text: "navigated" }] });

    const failed = claudeRpc("read_page", { tabId: 5 }, 5000, env);
    const request2 = await nextFrame();
    const params2 = request2.params as Record<string, unknown>;
    sendFrame({
      type: "tool_response",
      tool_use_id: String(params2.tool_use_id),
      error: { content: "site not permitted" },
    });
    await assert.rejects(failed, /Claude extension error: site not permitted/);

    await assert.rejects(claudeRpc("slow", {}, 50, env), /answered 504.*did not answer "slow" within 50 ms/);
    const slow = await nextFrame();
    assert.equal((slow.params as Record<string, unknown>).tool, "slow");

    const dropping = claudeRpc("read_page", { tabId: 5 }, 5000, env);
    const request3 = await nextFrame();
    assert.equal((request3.params as Record<string, unknown>).tool, "read_page");
    const started = Date.now();
    sendFrame({ type: "mcp_disconnected" });
    await assert.rejects(dropping, /Claude extension disconnected/);
    assert.ok(Date.now() - started < 2000, "pending RPC should fail fast on mcp_disconnected");
    await assert.rejects(claudeRpc("after_drop", {}, 1000, env), /answered 503.*not connected/);
    sendFrame({ type: "ping" });
    assert.equal((await nextFrame()).type, "pong");
    assert.equal((await nextFrame()).type, "status_response");
    assert.equal((await nextFrame()).type, "mcp_connected");
    const again = claudeRpc("navigate", { url: "https://example.org" }, 2000, env);
    const request4 = await nextFrame();
    const params4 = request4.params as Record<string, unknown>;
    sendFrame({
      type: "tool_response",
      tool_use_id: String(params4.tool_use_id),
      result: { content: [{ type: "text", text: "reconnected" }] },
    });
    assert.deepEqual(await again, { content: [{ type: "text", text: "reconnected" }] });

    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    child.stdin.end();
    assert.equal(await exited, 0, stderr);
    assert.equal(existsSync(recordFile), false);
  } finally {
    if (child.exitCode === null) child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ClaudeDriver wraps the extension tools with state-based waits and parsed results", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let selectorChecks = 0;
  let waitChecks = 0;
  const rpc: ClaudeDriverRpc = async (tool, args) => {
    calls.push({ tool, args });
    if (tool === "tabs_context_mcp") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ availableTabs: [], tabGroupId: 980 }),
          },
        ],
      };
    }
    if (tool === "tabs_create_mcp") {
      return { content: [{ type: "text", text: "Created new tab. Tab ID: 42" }] };
    }
    if (tool === "javascript_tool") {
      const text = String(args.text ?? "");
      if (text.includes("document.readyState")) return envelope(true);
      if (text.includes("location.href")) return envelope("https://example.com/");
      if (text.includes("navigator.platform")) return envelope(false);
      if (text.includes("document.activeElement")) return envelope(true);
      if (text.includes("querySelectorAll")) {
        selectorChecks += 1;
        return envelope(selectorChecks === 1 ? null : { x: 50, y: 60, width: 100, height: 20 });
      }
      if (text.includes("readyFlag")) {
        waitChecks += 1;
        return envelope(waitChecks === 1 ? null : "ready");
      }
      if (text.includes("window[")) return envelope(true);
      return envelope(7);
    }
    if (tool === "computer" && args.action === "screenshot") {
      return {
        content: [
          { type: "text", text: "Successfully captured screenshot (891x749, jpeg)" },
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "abc123" } },
        ],
      };
    }
    if (tool === "tabs_close_mcp") return { content: [{ type: "text", text: "Closed tab" }] };
    if (tool === "form_input") return { content: [{ type: "text", text: "Set value" }] };
    return { content: [{ type: "text", text: "ok" }] };
  };

  const driver = new ClaudeDriver({ rpc });
  assert.equal(await driver.open("https://example.com/"), 42);
  assert.equal(driver.tabId, 42);
  assert.ok(calls.some((c) => c.tool === "tabs_context_mcp" && c.args.createIfEmpty === undefined));
  assert.ok(calls.some((c) => c.tool === "tabs_create_mcp"));
  assert.ok(calls.some((c) => c.tool === "navigate" && c.args.tabId === 42 && c.args.url === "https://example.com/"));
  const firstJs = calls.find((c) => c.tool === "javascript_tool");
  assert.ok(
    firstJs && !String(firstJs.args.text).includes("__apiAnythingNav_"),
    "skips nav marker JS on a fresh blank tab",
  );

  assert.deepEqual(await driver.waitForSelector("#search"), { x: 50, y: 60, width: 100, height: 20 });
  assert.equal(selectorChecks, 2, "checked immediately and returned once the element appeared");
  assert.equal(await driver.waitFor("readyFlag"), "ready");
  assert.equal(waitChecks, 2);
  assert.equal(await driver.evaluate("1 + 6"), 7);

  const rect = await driver.clickSelector("#search");
  assert.deepEqual(rect, { x: 50, y: 60, width: 100, height: 20 });
  assert.deepEqual(calls.filter((c) => c.tool === "computer").at(-1)?.args, {
    action: "left_click",
    coordinate: [50, 60],
    tabId: 42,
  });
  await driver.click(10, 20, { clickCount: 2 });
  assert.equal(calls.filter((c) => c.tool === "computer").at(-1)?.args.action, "double_click");
  await driver.scroll(5, 6, -250);
  assert.equal(calls.filter((c) => c.tool === "computer").at(-1)?.args.scroll_direction, "up");
  assert.equal((await driver.screenshotResult()).mediaType, "image/jpeg");
  assert.equal(await driver.screenshot(), "abc123");
  await driver.typeInto("#search", "mango");
  const actions = calls.filter((c) => c.tool === "computer").map((c) => c.args.action);
  assert.ok(actions.includes("type"));
  assert.ok(
    calls.some((c) => c.tool === "javascript_tool" && String(c.args.text).includes("el.select()")),
    "clears the field with a DOM selection before typing",
  );
  assert.ok(
    calls.some(
      (c) =>
        c.tool === "javascript_tool" &&
        String(c.args.text).includes("isVisible") &&
        String(c.args.text).includes("document.activeElement") &&
        String(c.args.text).includes("document.querySelectorAll"),
    ),
    "focus wait targets the visible active match",
  );
  assert.equal(await driver.fill("ref_5", "yes"), "Set value");
  assert.equal(await driver.close(), "Closed tab");
  assert.equal(driver.tabId, undefined);

  const parsed = parseClaudeToolResult({
    content: [
      { type: "text", text: "line one" },
      { type: "text", text: "Tab Context" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "zzz" } },
    ],
  });
  assert.equal(parsed.text, "line one");
  assert.equal(parsed.allText, "line one\nTab Context");
  assert.deepEqual(parsed.images, [{ mediaType: "image/png", data: "zzz" }]);
});

test("ClaudeDriver reuses the blank tab created for an empty MCP group and avoids chrome:// marker JS", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let contextCalls = 0;
  const rpc: ClaudeDriverRpc = async (tool, args) => {
    calls.push({ tool, args });
    if (tool === "tabs_context_mcp") {
      contextCalls += 1;
      if (args.createIfEmpty === true) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                availableTabs: [{ tabId: 77, title: "New Tab", url: "chrome://newtab/" }],
                selectedTabId: 77,
                tabGroupId: 5,
              }),
            },
          ],
        };
      }
      return { content: [{ type: "text", text: "No MCP tab groups found. Any tabs opened earlier..." }] };
    }
    if (tool === "tabs_create_mcp") throw new Error("should not create a second tab");
    if (tool === "navigate") return { content: [{ type: "text", text: "Navigated" }] };
    if (tool === "javascript_tool") return envelope(true);
    if (tool === "tabs_close_mcp") return { content: [{ type: "text", text: "Closed tab" }] };
    return { content: [{ type: "text", text: "ok" }] };
  };
  const driver = new ClaudeDriver({ rpc });
  assert.equal(await driver.open("https://example.com/"), 77);
  assert.equal(driver.tabId, 77);
  assert.equal(contextCalls, 2);
  assert.deepEqual(calls[0], { tool: "tabs_context_mcp", args: {} });
  assert.deepEqual(calls[1], { tool: "tabs_context_mcp", args: { createIfEmpty: true } });
  assert.equal(calls.filter((c) => c.tool === "tabs_create_mcp").length, 0);
  assert.ok(calls.some((c) => c.tool === "navigate" && c.args.tabId === 77 && c.args.url === "https://example.com/"));
  const jsCalls = calls.filter((c) => c.tool === "javascript_tool");
  assert.ok(jsCalls.length > 0);
  assert.ok(jsCalls.every((c) => !String(c.args.text).includes("__apiAnythingNav_")));
  assert.equal(await driver.close(), "Closed tab");
  assert.deepEqual(calls.at(-1), { tool: "tabs_close_mcp", args: { tabId: 77 } });
  assert.equal(driver.tabId, undefined);
});

test("ClaudeDriver refuses log tools on non-http(s) tabs and hashes URLs in navigate probes", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  let logCalls = 0;
  const rpc: ClaudeDriverRpc = async (tool, args) => {
    calls.push({ tool, args });
    if (tool === "tabs_context_mcp") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              availableTabs: [
                { tabId: 11, title: "New Tab", url: "chrome://new-tab-page/" },
                { tabId: 12, title: "Doc", url: "http://127.0.0.1/doc?delay=1&nonce=abc" },
              ],
              selectedTabId: 11,
              tabGroupId: 5,
            }),
          },
        ],
      };
    }
    if (tool === "navigate") return { content: [{ type: "text", text: "Navigated" }] };
    if (tool === "read_console_messages" || tool === "read_network_requests") {
      logCalls += 1;
      return { content: [{ type: "text", text: "[]" }] };
    }
    if (tool === "javascript_tool") {
      const text = String(args.text ?? "");
      if (text.includes("hrefHash")) return envelope({ marked: true, hashOnly: false, hrefHash: 123 });
      return envelope(true);
    }
    return { content: [{ type: "text", text: "ok" }] };
  };
  const driver = new ClaudeDriver({ rpc });
  await driver.useTab(11);
  await assert.rejects(driver.readConsole(), /blank new tab/);
  await assert.rejects(driver.readNetwork(), /blank new tab/);
  assert.equal(logCalls, 0);
  await driver.useTab(12);
  await driver.readConsole();
  assert.equal(logCalls, 1);
  await driver.navigate("http://127.0.0.1/doc?delay=2&nonce=xyz");
  const probe = calls.find((c) => c.tool === "javascript_tool" && String(c.args.text).includes("hrefHash"));
  assert.ok(probe, "navigate probe computes a URL hash");
  const probeText = String(probe.args.text);
  assert.ok(probeText.includes("location.href"), "hash is computed in the page");
  assert.ok(!probeText.includes("href: location.href"), "probe output omits the raw URL");
});
