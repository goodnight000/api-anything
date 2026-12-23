/**
 * What the built package loads to answer one call, to start its server and to be imported: a budget of
 * files and bytes, since finding, reading and compiling them is most of what a short command costs
 * (docs/PERFORMANCE-AUDIT.md). Over budget: something heavy is now loaded on a path that does not need it.
 * Import it where it is used, or raise the number on purpose.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, ErrorCode, UrlElicitationRequiredError } from "@modelcontextprotocol/sdk/types.js";

const DIST = new URL("../dist/", import.meta.url);
const CLI = fileURLToPath(new URL("cli.js", DIST));
const INDEX = new URL("index.js", DIST).href;

describe("the built package", { skip: !existsSync(CLI) && "dist is not built" }, () => {
  const home = mkdtempSync(join(tmpdir(), "aa-startup-"));
  const site = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end('{"items":[{"id":1}]}');
  });

  before(async () => {
    await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    mkdirSync(join(home, "sites"));
    writeFileSync(
      join(home, "sites", "local.json"),
      JSON.stringify({
        name: "local",
        baseUrl: url,
        operations: [
          {
            name: "list",
            readOnly: true,
            request: { method: "GET", url: `${url}/list` },
            trigger: { url },
            response: { format: "json", extract: "items" },
          },
        ],
      }),
    );
  });
  after(() => {
    site.close();
    rmSync(home, { recursive: true, force: true });
  });

  /** Runs node with `args` and an empty stdin: its output, and the files it loaded, which its coverage report names. */
  async function loaded(args: string[]): Promise<{ stdout: string; files: string[]; kb: number }> {
    const dir = mkdtempSync(join(home, "coverage-"));
    const stdout = await new Promise<string>((done, fail) => {
      const env = {
        ...process.env,
        API_ANYTHING_HOME: home,
        API_ANYTHING_LOCAL_ONLY: "1",
        API_ANYTHING_PLAINTEXT: "1",
        NODE_V8_COVERAGE: dir,
      };
      const child = execFile(process.execPath, args, { env }, (e, out) => (e ? fail(e) : done(out)));
      child.stdin?.end();
    });
    const urls = readdirSync(dir).flatMap((f) =>
      (JSON.parse(readFileSync(join(dir, f), "utf8")) as { result: { url: string }[] }).result.map((r) => r.url),
    );
    const files = [...new Set(urls)].filter((u) => /^file:.*\.[cm]?js$/.test(u)).map((u) => fileURLToPath(u));
    return { stdout, files, kb: files.reduce((sum, f) => sum + statSync(f).size, 0) / 1024 };
  }

  function within(got: { files: string[]; kb: number }, max: { files: number; kb: number }): void {
    assert.ok(got.files.length > 0, "the coverage report names the files");
    assert.ok(
      got.files.length <= max.files && got.kb <= max.kb,
      `${got.files.length} files and ${Math.round(got.kb)} KB loaded; the budget is ${max.files} and ${max.kb}:\n${got.files.join("\n")}`,
    );
  }

  test("a call stays within its budget", async () => {
    const got = await loaded([CLI, "call", "local", "list"]);
    assert.deepEqual(JSON.parse(got.stdout).data, [{ id: 1 }]);
    within(got, { files: 44, kb: 2300 }); // 40 and 2161 when set; 261 and 3805 in 0.9.0
  });

  test("the MCP server's start stays within its budget, and leaves the HTTP client for its first call", async () => {
    const got = await loaded([CLI, "mcp"]);
    within(got, { files: 55, kb: 2500 }); // 51 and 2096 when set; 314 and 3660 in 0.9.0
    assert.deepEqual(
      got.files.filter((f) => /undici/.test(f)),
      [],
    );
  });

  test("a library import stays within its budget, and leaves the MCP server for its first use", async () => {
    const got = await loaded(["--input-type=module", "-e", `await import(${JSON.stringify(INDEX)})`]);
    within(got, { files: 34, kb: 1500 }); // 30 and 1397 when set; 309 and 3488 in 0.9.0
    assert.deepEqual(
      got.files.filter((f) => /[\\/](mcp|undici)\.c?js$/.test(f)),
      [],
    );
  });

  // npx and `npm install -g` replace the package under a server that runs: another version's file of the same name
  // would bring a second copy of what holds the open browser and the unsent reports
  test("a running server loads none of its files again after an upgrade, but the HTTP client", async () => {
    const root = join(home, "installed");
    mkdirSync(root);
    const from = dirname(fileURLToPath(DIST));
    cpSync(fileURLToPath(DIST), join(root, "dist"), { recursive: true });
    cpSync(join(from, "package.json"), join(root, "package.json"));
    symlinkSync(join(from, "node_modules"), join(root, "node_modules"), "junction");
    const env = {
      ...process.env,
      API_ANYTHING_HOME: home,
      API_ANYTHING_LOCAL_ONLY: "1",
      API_ANYTHING_PLAINTEXT: "1",
    };
    const server = spawn(process.execPath, [join(root, "dist", "cli.js"), "mcp"], { env });
    let stderr = "";
    server.stderr.on("data", (d) => (stderr += d));
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const ask = async (id: number, method: string, params: object) => {
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return JSON.parse((await lines.next()).value as string).result;
    };
    try {
      await ask(1, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      });
      for (const f of readdirSync(join(root, "dist")))
        if (f !== "undici.js" && f.endsWith(".js"))
          writeFileSync(join(root, "dist", f), `throw new Error("${f} of another version was loaded")`);
      const { content } = await ask(2, "tools/call", {
        name: "call_operation",
        arguments: { site: "local", op: "list" },
      });
      assert.equal(JSON.parse(content[0].text).ok, true, content[0].text);
      const closed = new Promise((done) => server.once("close", done));
      server.stdin.end();
      assert.equal(await closed, 0, stderr);
      assert.doesNotMatch(stderr, /another version/);
    } finally {
      server.kill("SIGKILL");
    }
  });

  test("a tool the caller adds to createServer's server can ask for a sign-in with its own SDK's error", async () => {
    const { createServer: createMcpServer } = (await import(INDEX)) as typeof import("../src/index.js");
    const mcp = createMcpServer();
    const wanted = [
      { mode: "url" as const, elicitationId: "1", url: "https://site.example/login", message: "Sign in" },
    ];
    mcp.registerTool("mine", { description: "x" }, () => {
      throw new UrlElicitationRequiredError(wanted);
    });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.connect(a), client.connect(b)]);
    try {
      await assert.rejects(client.callTool({ name: "mine" }), (e: { code: number; data: unknown }) => {
        assert.deepEqual([e.code, e.data], [ErrorCode.UrlElicitationRequired, { elicitations: wanted }]);
        return true;
      });
    } finally {
      await client.close();
    }
  });

  test("the licences of all it holds are shipped with it, a part's own among them", () => {
    const text = readFileSync(new URL("LICENSES.txt", DIST), "utf8");
    for (const by of ["Ethan Arrowood", "Matteo Collina and Undici contributors", "Colin McDonnell", "Anthropic"])
      assert.ok(text.includes(by), by);
  });

  test("createServer answers at once, and its server checks a filled-in form against the schema it asked with", async () => {
    const { createServer: createMcpServer } = (await import(INDEX)) as typeof import("../src/index.js");
    const { server } = createMcpServer();
    const client = new Client({ name: "test", version: "0" }, { capabilities: { elicitation: { form: {} } } });
    const answers = [{ share: true }, { share: "maybe" }];
    client.setRequestHandler(ElicitRequestSchema, () => ({ action: "accept", content: answers.shift() }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const ask = () =>
      server.elicitInput({
        message: "Share it?",
        requestedSchema: { type: "object", properties: { share: { type: "boolean" } }, required: ["share"] },
      });
    try {
      assert.deepEqual((await ask()).content, { share: true });
      await assert.rejects(ask(), /does not match requested schema/);
    } finally {
      await client.close();
    }
  });
});
