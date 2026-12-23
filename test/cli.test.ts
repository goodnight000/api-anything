/**
 * The CLI as an agent meets it, against the offline fixture site: which flags and names a command
 * takes, and what it says when the page, the recipe or the examples are not ones it can work with.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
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
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { browserAvailable } from "../src/browser.js";
import { printConfig } from "../src/clients.js";
import { addOperation } from "../src/heal.js";
import { embedReadback } from "../src/publish.js";
import { parseSite } from "../src/spec.js";
import type { TriggerStep } from "../src/types.js";
import { type Fixture, PUBLIC_BEARER, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-cli-"));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");

/** Why `dist` cannot be compared with the source, or false when it can: absent, or older than a source file. */
const unbuilt = (): string | false => {
  const cli = join(ROOT, "dist", "cli.js");
  if (!existsSync(cli)) return "dist is not built";
  const built = statSync(cli).mtimeMs;
  const stale = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .some((f) => statSync(join(ROOT, "src", f)).mtimeMs > built);
  return stale ? "dist is stale; run npm run build" : false;
};

function runCli(
  home: string,
  envOverride: Record<string, string | undefined>,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  // async on purpose: the fixture server lives in this process and must keep answering
  const env: NodeJS.ProcessEnv = { ...process.env, API_ANYTHING_HOME: home };
  for (const [key, value] of Object.entries(envOverride)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return new Promise((resolve) =>
    execFile(process.execPath, ["--import", "tsx", CLI, ...args], { cwd: ROOT, env }, (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}
const cliAt = (home: string, ...args: string[]) => runCli(home, {}, args);
const cli = (...args: string[]) => cliAt(HOME, ...args);
const cliWithEnv = (envOverride: Record<string, string | undefined>, ...args: string[]) =>
  runCli(HOME, envOverride, args);

let fx: Fixture;
before(async () => (fx = await startFixture()));
after(async () => {
  await fx.close();
  rmSync(HOME, { recursive: true, force: true });
});

/* A capture file as `capture` saves one, made without a browser: what is done with a saved capture needs none. */

const CSRF = "seeded-csrf-token-0123456789";
const JAR = [{ name: "ct0", value: CSRF, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false }];

function seed(id: string, capture: { url: string; exchanges: unknown[]; [k: string]: unknown }): void {
  mkdirSync(join(HOME, "captures"), { recursive: true });
  const file = { id, at: new Date().toISOString(), finalUrl: capture.url, cookies: JAR, ...capture };
  writeFileSync(join(HOME, "captures", `${id}.json`), JSON.stringify(file));
}

/** One request as the fixture's pages send it, and the fixture's answer to it. `form`: a POST's body. */
async function answered(id: number, resourceType: string, path: string, o: { cookie?: string; form?: string } = {}) {
  const headers: Record<string, string> =
    resourceType === "document"
      ? {}
      : {
          "x-csrf-token": CSRF,
          authorization: PUBLIC_BEARER,
          cookie: [`ct0=${CSRF}`, ...(o.cookie ? [o.cookie] : [])].join("; "),
          referer: `${fx.url}/`,
          ...(o.form ? { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
        };
  const method = o.form ? "POST" : "GET";
  const res = await fetch(`${fx.url}${path}`, { method, headers, body: o.form });
  return {
    id,
    resourceType,
    request: { method, url: `${fx.url}${path}`, headers, ...(o.form ? { body: o.form } : {}) },
    response: {
      status: res.status,
      headers: {},
      contentType: res.headers.get("content-type") ?? "",
      body: await res.text(),
    },
  };
}

/** The argv a shell hands the `api-anything ...` command a hint spells out. */
function shellArgv(hint: string): string[] {
  const command = /api-anything (\S.*); then /.exec(hint)?.[1];
  assert.ok(command, `no command in: ${hint}`);
  const print = "console.log(JSON.stringify(process.argv.slice(1)))";
  return JSON.parse(execFileSync("sh", ["-c", `"$0" -e '${print}' -- ${command}`, process.execPath]).toString());
}

describe("flags and command names", () => {
  before(() => {
    // a read that needs no session: GET /api/spa/user?name=<name>
    mkdirSync(join(HOME, "sites"), { recursive: true });
    writeFileSync(
      join(HOME, "sites", "plain.json"),
      JSON.stringify({
        name: "plain",
        baseUrl: fx.url,
        operations: [
          {
            name: "getUser",
            readOnly: true,
            trigger: { url: `${fx.url}/spa/{name}` },
            match: { method: "GET", path: "/api/spa/user" },
            request: { method: "GET", url: `${fx.url}/api/spa/user?name=alice`, headers: {} },
            slots: [{ param: "name", at: ["query:name"] }],
            params: [{ name: "name", example: "alice" }],
          },
        ],
      }),
    );
  });

  test("a flag the command does not take is refused, naming the command and its --help", async () => {
    const r = await cli("call", "plain", "getUser", "name=carol", "--pick", "name", "--limit", "1");
    assert.equal(r.code, 1, r.stdout);
    assert.match(JSON.parse(r.stdout).error, /^call .*--pick.*--limit/);
    assert.match(r.stderr, /^next: api-anything call --help/m);

    // --steps belongs to capture and add: elsewhere it is not even parsed
    const steps = await cli("call", "plain", "getUser", "name=carol", "--steps", "not json");
    assert.match(JSON.parse(steps.stdout).error, /^call .*--steps/);

    const own = await cli("call", "plain", "getUser", "name=carol", "--max-tier", "1");
    assert.deepEqual(JSON.parse(own.stdout).data, { name: "carol" }, own.stdout);
    assert.equal((await cli("call", "--limit", "1", "--help")).code, 0, "--help still answers");
  });

  test("--min-interval takes 0 or a duration, and a bad one is refused before sending", async () => {
    const fast = await cli("call", "plain", "getUser", "name=carol", "--min-interval", "0", "--max-tier", "1");
    assert.equal(fast.code, 0, fast.stdout);
    assert.deepEqual(JSON.parse(fast.stdout).data, { name: "carol" });
    const zero = await cli("call", "plain", "getUser", "name=carol", "--min-interval", "0ms", "--max-tier", "1");
    assert.equal(zero.code, 0, zero.stdout);

    const bad = await cli("call", "plain", "getUser", "name=carol", "--min-interval", "5");
    assert.equal(bad.code, 1);
    assert.match(JSON.parse(bad.stdout).error, /^--min-interval must be 0 or a duration/);
    assert.match(bad.stderr, /^next: api-anything call --help/m);
    const tooLong = await cli("call", "plain", "getUser", "name=carol", "--min-interval", "2h");
    assert.match(JSON.parse(tooLong.stdout).error, /^--min-interval must be 0 or a duration/);
  });

  // a call to /api/slow/data (3 s) could not be bounded from the CLI: timeoutMs was a library option only
  test("--timeout and API_ANYTHING_TIMEOUT_MS bound a hung call; the flag wins and bad values are refused", async (t) => {
    // a site of its own, so the shared plain site keeps the one operation later tests count
    const home = mkdtempSync(join(tmpdir(), "api-anything-timeout-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "sites"));
    writeFileSync(
      join(home, "sites", "slow.json"),
      JSON.stringify({
        name: "slow",
        baseUrl: fx.url,
        operations: [
          {
            name: "slowList",
            readOnly: true,
            trigger: { url: `${fx.url}/` },
            match: { method: "GET", path: "/api/slow/data" },
            request: { method: "GET", url: `${fx.url}/api/slow/data?ms=3000`, headers: {} },
            slots: [],
            params: [],
          },
        ],
      }),
    );
    const slow = (env: Record<string, string>, ...args: string[]) =>
      runCli(home, env, ["call", "slow", "slowList", "--max-tier", "1", ...args]);

    const flag = await slow({}, "--timeout", "1s");
    assert.equal(flag.code, 1, flag.stdout);
    assert.match(flag.stdout, /no response within 1000 ms/);

    const env = await slow({ API_ANYTHING_TIMEOUT_MS: "1000" });
    assert.match(env.stdout, /no response within 1000 ms/);

    const wins = await slow({ API_ANYTHING_TIMEOUT_MS: "1000" }, "--timeout", "10s");
    assert.equal(wins.code, 0, wins.stdout);

    const input = join(home, "batch.jsonl");
    writeFileSync(input, JSON.stringify({ site: "slow", op: "slowList" }));
    const batch = await runCli(home, { API_ANYTHING_TIMEOUT_MS: "10000" }, [
      "batch",
      "--input",
      input,
      "--max-tier",
      "1",
      "--timeout",
      "1.5s",
    ]);
    assert.equal(batch.code, 1, batch.stdout);
    assert.match(batch.stdout, /no response within 1500 ms/);

    for (const bad of ["", "5", "500ms", "11m"]) {
      const r = await cli("call", "plain", "getUser", "name=carol", "--timeout", bad);
      assert.equal(r.code, 1);
      assert.match(JSON.parse(r.stdout).error, /^--timeout must be a duration from 1s to 10m/);
    }
    const badEnv = await cliWithEnv({ API_ANYTHING_TIMEOUT_MS: "soon" }, "call", "plain", "getUser", "name=carol");
    assert.match(JSON.parse(badEnv.stdout).error, /^API_ANYTHING_TIMEOUT_MS must be milliseconds/);
  });

  test("a call that works says nothing on stderr, a library's warnings included", async () => {
    const r = await cli("call", "plain", "getUser", "name=quiet");
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.stderr, "");
  });

  test("ops <site> <op> --schema prints a portable contract without calling the site", async () => {
    const r = await cli("ops", "plain", "getUser", "--schema");
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {
      site: "plain",
      op: "getUser",
      readOnly: true,
      params: {
        type: "object",
        properties: { name: { type: "string", examples: ["alice"] } },
        required: ["name"],
        additionalProperties: false,
      },
      output: { cardinality: "unknown", fields: {} },
    });
    assert.equal((await cli("ops", "plain", "--schema")).code, 1);
    const absent = await cli("ops", "plain", "absent", "--schema");
    assert.equal(absent.code, 1);
    assert.match(JSON.parse(absent.stdout).error, /no operation "absent"/);
    assert.equal((await cli("ops", "plain")).code, 0);
  });

  test("client writes a typed module for the site's reads, or refuses an unknown language", async () => {
    const out = join(HOME, "plain-client.ts");
    const r = await cli("client", "plain", "--lang", "typescript", "--out", out);
    assert.equal(r.code, 0);
    assert.deepEqual(JSON.parse(r.stdout), { ok: true, out, language: "typescript", operations: 1 });
    const source = readFileSync(out, "utf8");
    assert.match(source, /export async function getUser<Options extends CallOptions/);
    assert.match(source, /call\(SITE, "getUser"/);
    const bad = await cli("client", "plain", "--lang", "go");
    assert.equal(bad.code, 1);
    assert.match(JSON.parse(bad.stdout).error, /--lang go is not supported/);
  });

  test("client refuses to emit contract text containing a live credential", async () => {
    const site = JSON.parse(readFileSync(join(HOME, "sites", "plain.json"), "utf8"));
    site.name = "leaky";
    site.operations[0].description = `This description contains ${CSRF}`;
    writeFileSync(join(HOME, "sites", "leaky.json"), JSON.stringify(site));
    mkdirSync(join(HOME, "sessions"), { recursive: true });
    writeFileSync(join(HOME, "sessions", "leaky.json"), JSON.stringify({ cookies: JAR, values: {} }));
    const out = join(HOME, "leaky-client.ts");
    const r = await cli("client", "leaky", "--out", out);
    assert.equal(r.code, 1);
    assert.match(JSON.parse(r.stdout).error, /output contains a live credential/);
    assert.ok(!r.stdout.includes(CSRF) && !r.stderr.includes(CSRF));
    assert.equal(existsSync(out), false);
  });

  test("a name every object inherits is an unknown command like any other", async () => {
    const usage = (await cli("--help")).stdout;
    for (const name of ["toString", "constructor"]) {
      const r = await cli(name);
      assert.equal(r.code, 1, name);
      assert.equal(r.stdout, usage, name);
      assert.match(r.stderr, new RegExp(`^next: unknown command "${name}"`), name);
      assert.equal((await cli(name, "--help")).stdout, usage, `${name} --help`);
    }
  });

  test("ops <site> --openapi writes a client document for a running serve", async () => {
    const out = join(HOME, "plain.openapi.json");
    const r = await cli("ops", "plain", "--openapi", "--out", out, "--url", "http://127.0.0.1:9999");
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {
      ok: true,
      out,
      site: "plain",
      operations: 1,
      url: "http://127.0.0.1:9999",
    });
    const text = readFileSync(out, "utf8");
    const doc = JSON.parse(text);
    assert.equal(doc.openapi, "3.1.0");
    assert.equal(doc.servers[0].url, "http://127.0.0.1:9999");
    const post = doc.paths["/v1/call/plain/getUser"].post;
    assert.equal(post.operationId, "plain__getUser");
    assert.deepEqual(post.requestBody.content["application/json"].schema.properties.args, {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    });
    const answer = post.responses["200"].content["application/json"].schema;
    assert.equal(answer.type, "object");
    assert.ok(answer.properties.data, "the answer's data is described");
    assert.ok(!doc.paths["/v1/write/{site}/{op}"]);
    assert.ok(!doc.paths["/v1/learn"]);
    assert.deepEqual(
      Object.keys(doc.paths).filter((path) => path.startsWith("/v1/call/")),
      ["/v1/call/{site}/{op}", "/v1/call/plain/getUser"],
    );

    // stdout without --out, and a URL that is not http(s) is refused
    const piped = await cli("ops", "plain", "--openapi");
    assert.equal(piped.code, 0, piped.stderr);
    assert.equal(JSON.parse(piped.stdout).openapi, "3.1.0");
    assert.equal(JSON.parse(piped.stdout).servers[0].url, "http://127.0.0.1:8787");
    const repeated = await cli("ops", "plain", "--openapi", "--url", "http://127.0.0.1:9999");
    assert.equal(repeated.code, 0, repeated.stderr);
    assert.equal(repeated.stdout, text);
    const bad = await cli("ops", "plain", "--openapi", "--url", "file:///tmp/x");
    assert.equal(bad.code, 1);
    assert.match(JSON.parse(bad.stdout).error, /not an http or https URL/);
    const credentials = await cli("ops", "plain", "--openapi", "--url", "http://user:secret@127.0.0.1:8787");
    assert.equal(credentials.code, 1);
    assert.match(JSON.parse(credentials.stdout).error, /must not carry a username or password/);

    // --out and --url belong to --openapi, not to the listing or --schema
    const loose = await cli("ops", "plain", "--out", out);
    assert.equal(loose.code, 1);
    assert.match(JSON.parse(loose.stdout).error, /--out and --url need --openapi/);
    const looseUrl = await cli("ops", "plain", "--url", "http://127.0.0.1:9999");
    assert.equal(looseUrl.code, 1);
    assert.match(JSON.parse(looseUrl.stdout).error, /--out and --url need --openapi/);
  });

  test("ops --openapi rejects unsafe URL components without echoing them or writing a file", async () => {
    const out = join(HOME, "unsafe.openapi.json");
    for (const url of [
      "http://localhost:8787?token=private-value",
      "https://localhost:8787#private-value",
      "file://user:private-value@localhost/manifest",
      "http://[private-value",
    ]) {
      const r = await cli("ops", "plain", "--openapi", "--out", out, "--url", url);
      assert.equal(r.code, 1);
      assert.match(JSON.parse(r.stdout).error, /--url/);
      assert.doesNotMatch(r.stdout + r.stderr, /private-value/);
      assert.ok(!existsSync(out));
    }
  });

  test("ops --openapi refuses a live credential in the exported notes", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "api-anything-openapi-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "sites"));
    mkdirSync(join(home, "sessions"));
    writeFileSync(join(home, "sites", "plain.json"), readFileSync(join(HOME, "sites", "plain.json")));
    const secret = "live-site-credential-0123456789";
    writeFileSync(join(home, "sessions", "plain.json"), JSON.stringify({ values: { token: secret } }));
    writeFileSync(join(home, "sites", "plain.md"), `Notes contain ${secret}\n`);
    const r = await cliAt(home, "ops", "plain", "--openapi");
    assert.equal(r.code, 1);
    assert.match(JSON.parse(r.stdout).error, /live credentials in the OpenAPI document/);
    assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret));
  });

  test("ops --openapi uses the same exact-byte credential check as publish, including built-in text", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "api-anything-openapi-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "sites"));
    mkdirSync(join(home, "sessions"));
    writeFileSync(join(home, "sites", "plain.json"), readFileSync(join(HOME, "sites", "plain.json")));
    writeFileSync(
      join(home, "sessions", "plain.json"),
      JSON.stringify({ cookies: [{ ...JAR[0], name: "consent", value: "pending" }] }),
    );
    const r = await cliAt(home, "ops", "plain", "--openapi");
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(JSON.parse(r.stdout).error, /live credentials in the OpenAPI document/);
  });

  test("ops --openapi refuses live credentials in serialized numeric constraints", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "api-anything-openapi-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "sites"));
    mkdirSync(join(home, "sessions"));
    const spec = JSON.parse(readFileSync(join(HOME, "sites", "plain.json"), "utf8"));
    const path = join(home, "sites", "plain.json");
    const out = join(home, "plain.openapi.json");
    writeFileSync(join(home, "sessions", "plain.json"), JSON.stringify({ values: { token: "-123456" } }));
    for (const constraint of [{ enum: ["-00123456"] }, { min: -123456 }, { max: -123456 }]) {
      spec.operations[0].params = [{ name: "name", type: "number", ...constraint }];
      writeFileSync(path, JSON.stringify(spec));
      const r = await cliAt(home, "ops", "plain", "--openapi", "--out", out);
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.match(JSON.parse(r.stdout).error, /live credentials in the OpenAPI document/);
      assert.ok(!existsSync(out));
    }
  });

  test("ops --openapi refuses a structured cookie's token in an enum or pattern", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "api-anything-openapi-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "sites"));
    mkdirSync(join(home, "sessions"));
    const spec = JSON.parse(readFileSync(join(HOME, "sites", "plain.json"), "utf8"));
    const path = join(home, "sites", "plain.json");
    const token = "aB3d/E5fG7+hJ/kL2mN4p";
    const value = encodeURIComponent(JSON.stringify({ id: 42, ticket: token }));
    writeFileSync(
      join(home, "sessions", "plain.json"),
      JSON.stringify({ cookies: [{ ...JAR[0], name: "structured", value }] }),
    );
    for (const constraint of [{ enum: [token] }, { pattern: token }]) {
      spec.operations[0].params = [{ name: "name", ...constraint }];
      writeFileSync(path, JSON.stringify(spec));
      const r = await cliAt(home, "ops", "plain", "--openapi");
      assert.equal(r.code, 1);
      assert.match(JSON.parse(r.stdout).error, /live credentials in the OpenAPI document/);
      assert.ok(!r.stdout.includes(token) && !r.stderr.includes(token));
    }
  });

  test("ops --openapi does not scan saved checks that are not exported", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "api-anything-openapi-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, "sites"));
    mkdirSync(join(home, "sessions"));
    const spec = JSON.parse(readFileSync(join(HOME, "sites", "plain.json"), "utf8"));
    spec.operations[0].checks = [{ args: { name: CSRF }, expect: "result" }];
    writeFileSync(join(home, "sites", "plain.json"), JSON.stringify(spec));
    writeFileSync(join(home, "sessions", "plain.json"), JSON.stringify({ cookies: JAR }));
    const r = await cliAt(home, "ops", "plain", "--openapi");
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!r.stdout.includes(CSRF));
    assert.ok(JSON.parse(r.stdout).paths["/v1/call/plain/getUser"]);
  });

  test("help and --version answer from the entry point exactly as the full CLI does", async () => {
    const usage = await cli("--help");
    assert.equal(usage.code, 0);
    assert.match(usage.stdout, /^api-anything \d+\.\d+\.\d+: /);
    // the same text by the paths the entry point answers itself and the ones it hands on
    for (const args of [[], ["-h"], ["--help", "--help"], ["nope", "--help"]]) {
      const r = await cli(...args);
      assert.deepEqual([r.code, r.stdout, r.stderr], [0, usage.stdout, ""], args.join(" ") || "(no args)");
    }
    const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
    assert.deepEqual(await cli("--version"), { code: 0, stdout: `${version}\n`, stderr: "" });
    assert.equal((await cli("call", "--version")).stdout, `${version}\n`, "parsed by the full CLI");
    for (const command of ["call", "learn", "serve"]) {
      const own = await cli(command, "--help");
      assert.equal(own.code, 0, command);
      assert.match(own.stdout, new RegExp(`^api-anything ${command} `), command);
      assert.equal((await cli(command, "-h")).stdout, own.stdout, `${command} -h`);
      assert.equal((await cli("--help", command)).stdout, own.stdout, `--help ${command}`);
    }
  });

  test("an unknown flag beside --version or --help is the parser's error, with its exit code and next line", async () => {
    for (const args of [
      ["--version", "--bogus"],
      ["--bogus", "--version"],
      ["--help", "--bogus"],
      ["call", "--help", "--bogus"],
    ]) {
      const r = await cli(...args);
      assert.equal(r.code, 1, args.join(" "));
      const answer = JSON.parse(r.stdout);
      assert.equal(answer.ok, false, args.join(" "));
      assert.match(answer.error, /Unknown option '--bogus'/, args.join(" "));
      assert.match(r.stderr, new RegExp(`^next: api-anything ${args[0]} --help$`, "m"), args.join(" "));
    }
  });

  test("the built entry point answers as the source does", {
    skip: unbuilt(),
  }, async () => {
    const built = (...args: string[]) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
        execFile(
          process.execPath,
          [join(ROOT, "dist", "cli.js"), ...args],
          { cwd: ROOT, env: { ...process.env, API_ANYTHING_HOME: HOME } },
          (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
        ),
      );
    // commands that refresh no skill copy: a refresh would be said by whichever ran first
    for (const args of [["--version"], ["--help"], ["call", "--help"], ["--version", "--bogus"], ["nope"]])
      assert.deepEqual(await built(...args), await cli(...args), args.join(" "));
  });
  test("context returns its sites and also arrays", async () => {
    const r = await cli("context", "plain", "--budget", "4000");
    assert.equal(r.code, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    assert.ok(Array.isArray(got.sites));
    assert.ok(Array.isArray(got.also));
    assert.equal(got.sites[0]?.site, "plain");
    assert.match(got.next, /plain/);
  });

  const step = (action: string) => JSON.stringify([{ action, selector: "#file", value: "file.pdf" }]);

  test("file arguments are refused before touching the path when writes are disabled or the call is dry", async () => {
    const upload = ["call", "plain", "x", "--file", "photo=@/not-existing.png", "--files-dir", HOME];
    const unapproved = await cli(...upload);
    assert.equal(unapproved.code, 1);
    assert.match(JSON.parse(unapproved.stdout).error, /--file needs --allow-writes/);
    const dry = await cli(...upload, "--allow-writes", "--dry");
    assert.equal(dry.code, 1);
    assert.match(JSON.parse(dry.stdout).error, /--file cannot be used with --dry/);
  });

  test("a file under the allowed directory is opened and an escaping symlink is refused", {
    skip: process.platform !== "linux",
  }, async () => {
    const root = join(HOME, "uploads");
    mkdirSync(root);
    const path = join(root, "mine.png");
    writeFileSync(path, Buffer.from([0, 255]));
    const outside = join(HOME, "outside.png");
    writeFileSync(outside, "outside");
    const link = join(root, "unsafe.png");
    symlinkSync(outside, link, "file");
    writeFileSync(
      join(HOME, "sites", "cli-upload.json"),
      JSON.stringify({
        name: "cli-upload",
        baseUrl: fx.url,
        operations: [
          {
            name: "post",
            readOnly: false,
            request: {
              method: "POST",
              url: `${fx.url}/api/upload`,
              headers: { "content-type": "multipart/form-data; boundary=T" },
              body: '--T\r\nContent-Disposition: form-data; name="photo"; filename="old.png"\r\n\r\n\r\n--T--\r\n',
            },
            trigger: { url: `${fx.url}/upload` },
            slots: [{ param: "photo", at: ["multipart:photo"] }],
            params: [{ name: "photo", type: "file", accept: ["image/png"] }],
          },
        ],
      }),
    );
    const upload = (p: string) =>
      cli(
        "call",
        "cli-upload",
        "post",
        "--file",
        `photo=@${p}`,
        "--files-dir",
        root,
        "--allow-writes",
        "--max-tier",
        "1",
      );
    const before = fx.uploads.length;
    const refused = await upload(link);
    assert.equal(refused.code, 1);
    assert.match(JSON.parse(refused.stdout).error, /outside --files-dir/);
    assert.equal(fx.uploads.length, before);
    const redirectOpen = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const open = fs.openSync;
      fs.openSync = (path, ...args) => open(path === ${JSON.stringify(path)} ? ${JSON.stringify(outside)} : path, ...args);
      syncBuiltinESMExports();
    `;
    const raced = await cliWithEnv(
      { NODE_OPTIONS: `--import=data:text/javascript;base64,${Buffer.from(redirectOpen).toString("base64")}` },
      "call",
      "cli-upload",
      "post",
      "--file",
      `photo=@${path}`,
      "--files-dir",
      root,
      "--allow-writes",
      "--max-tier",
      "1",
    );
    assert.equal(raced.code, 1);
    assert.match(JSON.parse(raced.stdout).error, /opened file is not verified under --files-dir/);
    assert.equal(fx.uploads.length, before);
    const noDescriptorPath = Buffer.from('Object.defineProperty(process, "platform", { value: "darwin" });');
    const unsupported = await cliWithEnv(
      { NODE_OPTIONS: `--import=data:text/javascript;base64,${noDescriptorPath.toString("base64")}` },
      "call",
      "cli-upload",
      "post",
      "--file",
      `photo=@${path}`,
      "--files-dir",
      root,
      "--allow-writes",
      "--max-tier",
      "1",
    );
    assert.equal(unsupported.code, 1);
    assert.match(JSON.parse(unsupported.stdout).error, /cannot verify upload descriptors on this platform/);
    assert.equal(fx.uploads.length, before);
    const regular = await upload(path);
    assert.equal(regular.code, 0, regular.stdout + regular.stderr);
    assert.equal(fx.uploads.length, before + 1);
    assert.ok(fx.uploads[before]!.includes(Buffer.from([0, 255])));
  });

  test("a step --steps cannot run is one short line: the action, and the actions there are", async () => {
    const upload = await cli("capture", `${fx.url}/list`, "--steps", step("upload"));
    assert.equal(upload.code, 1);
    const said = JSON.parse(upload.stdout).error;
    assert.match(said, /^--steps: .*"upload"/);
    assert.match(said, /upload.*not supported/);
    for (const action of ["click", "fill", "press", "wait", "goto"]) assert.match(said, new RegExp(`\\b${action}\\b`));
    assert.doesNotMatch(said, /"code"|\n/, "one line, not the validator's report");

    const hover = JSON.parse(
      (await cli("add", "plain", "x", "--trigger", `${fx.url}/list`, "--steps", step("hover"))).stdout,
    ).error;
    assert.match(hover, /"hover".*\bclick\b/);
    assert.doesNotMatch(hover, /upload/);

    // any other malformed step: what is wrong and where, on one line, not the validator's JSON report
    const typed = await cli("capture", `${fx.url}/list`, "--steps", '[{"action":"click","selector":5}]');
    assert.match(JSON.parse(typed.stdout).error, /^--steps: [^{[\n]* \[0\]\.selector$/);
  });

  test("a command's help names the output fields an agent has to act on", async () => {
    const named = { capture: ["blocked", "pageStatus"], add: ["replaced"], inspect: ["note"] };
    for (const [command, fields] of Object.entries(named)) {
      const help = (await cli(command, "--help")).stdout;
      for (const field of fields) assert.match(help, new RegExp(`\\b${field}\\b`), `${command} --help: ${field}`);
    }
  });

  test("login's help says what a window answers that kept a choice and saw no sign-in, and the --site of a new page", async () => {
    const help = (await cli("login", "--help")).stdout.replace(/\s+/g, " ");
    assert.doesNotMatch(help, /appears or changes while it is open; else ok:false/);
    assert.match(help, /ok:true, loggedIn:false, with kept/);
    assert.match(help, /With nothing of that either, ok:false and the stored session is kept/);
    assert.match(help, /--site with a page's URL/);
  });
  test("a malformed JSON flag points at the help of the command it was given to", async () => {
    seed("cflags", { url: `${fx.url}/list`, exchanges: [await answered(1, "document", "/list")] });
    const bad = {
      capture: [`${fx.url}/list`, "--steps", '[{"action":"click","selector":5}]'],
      add: ["plain", "x", "--trigger", `${fx.url}/list`, "--steps", step("hover")],
      call: ["plain", "getUser", "--json", '{"name":'],
      inspect: ["cflags", "1", "--html", '{"items":1}'],
    };
    for (const [command, args] of Object.entries(bad)) {
      const r = await cli(command, ...args);
      assert.equal(r.code, 1, command);
      assert.match(r.stderr, new RegExp(`^next: api-anything ${command} --help`), command);
    }
    assert.match(
      (await cli("add", "plain", "x", "--from", "c", "--match", "{")).stderr,
      /^next: api-anything add --help/,
    );
  });
});

describe("mcp setup", () => {
  /** The JSON entry the printout gives Cursor: the same launch every client gets. */
  const cursorEntry = (out: string) => {
    const block = out.slice(out.indexOf("Cursor:")).split("\n").slice(1);
    const end = block.indexOf("  }");
    return JSON.parse(block.slice(0, end + 1).join("\n")).mcpServers["api-anything"];
  };

  test("--print-config gives each client its add command, with absolute paths and the flags given", async () => {
    const r = await cliWithEnv(
      { API_ANYTHING_BROWSER: undefined },
      "mcp",
      "--print-config",
      "--allow-writes",
      "--sites",
      "hacker-news",
    );
    assert.equal(r.code, 0, r.stderr);
    // the test's home is passed on as an env flag: -e API_ANYTHING_HOME=...
    for (const line of [
      /claude mcp add --scope user -e \S+ api-anything -- /,
      /codex mcp add api-anything --env \S+ -- /,
      /gemini mcp add --scope user -e \S+ api-anything \S+ -- /,
      /code --add-mcp '/,
      /~\/\.cursor\/mcp\.json/,
      /claude_desktop_config\.json/,
    ])
      assert.match(r.stdout, line);
    const entry = cursorEntry(r.stdout);
    assert.equal(entry.command, process.execPath);
    assert.deepEqual(entry.args.slice(-5), [CLI, "mcp", "--allow-writes", "--sites", "hacker-news"]);
    assert.deepEqual(entry.env, { API_ANYTHING_HOME: HOME }, "a GUI client would not pass on the shell's home");
    const unknown = await cli("mcp", "--print-config", "--sites", "nope");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /^next: api-anything sites/);
  });

  test("--print-config passes API_ANYTHING_BROWSER through to client configs when set", async () => {
    const browserPath = "/opt/chromium/chrome";
    const r = await cliWithEnv(
      { API_ANYTHING_BROWSER: browserPath },
      "mcp",
      "--print-config",
      "--sites",
      "hacker-news",
    );
    assert.equal(r.code, 0, r.stderr);
    for (const line of [
      /claude mcp add --scope user -e \S+ -e \S+ api-anything -- /,
      /codex mcp add api-anything --env \S+ --env \S+ -- /,
      /gemini mcp add --scope user -e \S+ -e \S+ api-anything \S+ -- /,
    ])
      assert.match(r.stdout, line);
    const entry = cursorEntry(r.stdout);
    assert.deepEqual(entry.env, {
      API_ANYTHING_HOME: HOME,
      API_ANYTHING_BROWSER: browserPath,
    });
  });

  test("the printed commands survive a shell: a path with a space or a quote stays one word", () => {
    const launch = {
      command: "/opt/my node/bin/node",
      args: ["/it's/cli.js", "mcp"],
      env: { API_ANYTHING_HOME: "/a b" },
    };
    const printed = printConfig(launch).split("\n");
    /** the words a shell hands `client` for its printed line */
    const argv = (client: string) => {
      const line = printed.find((l) => l.trim().startsWith(`${client} mcp add`))!.trim();
      const words = execFileSync("sh", ["-c", line.replace(/^\S+ /, `printf '%s\\n' `)], { encoding: "utf8" });
      return words.trimEnd().split("\n").slice(2); // after "mcp add"
    };
    const server = ["/opt/my node/bin/node", "--", "/it's/cli.js", "mcp"];
    const home = "API_ANYTHING_HOME=/a b";
    assert.deepEqual(argv("claude"), ["--scope", "user", "-e", home, "api-anything", "--", ...server.toSpliced(1, 1)]);
    assert.deepEqual(argv("codex"), ["api-anything", "--env", home, "--", ...server.toSpliced(1, 1)]);
    // gemini: the command is a positional of its own, and its args follow --
    assert.deepEqual(argv("gemini"), ["--scope", "user", "-e", home, "api-anything", ...server]);
  });

  test("the printed entry starts a server a client can call, per-op tools included", async () => {
    const api = createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"n":7}'));
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    mkdirSync(join(HOME, "sites"), { recursive: true });
    const op = { name: "get", readOnly: true, request: { method: "GET", url: `${base}/n` }, trigger: { url: base } };
    writeFileSync(
      join(HOME, "sites", "local.json"),
      JSON.stringify({ name: "local", baseUrl: base, operations: [op] }),
    );
    const entry = cursorEntry((await cli("mcp", "--print-config", "--sites", "local")).stdout);
    const client = new Client({ name: "probe", version: "0" });
    try {
      await client.connect(new StdioClientTransport({ ...entry, env: { ...entry.env, PATH: "/usr/bin:/bin" } }));
      const { tools } = await client.listTools();
      assert.ok(tools.some((t) => t.name === "local__get"));
      const r = await client.callTool({ name: "local__get", arguments: {} });
      assert.deepEqual(JSON.parse((r.content as { text: string }[])[0]!.text).data, { n: 7 });
    } finally {
      await client.close();
      api.close();
    }
  });

  test("--wait reaches the printed entry: a call still running answers with a job, which get_job reads", async () => {
    const api = createServer((_req, res) => {
      setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end('{"n":8}'), 400);
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    const client = new Client({ name: "probe", version: "0" });
    const reply = (res: unknown) => JSON.parse((res as { content: { text: string }[] }).content[0]!.text);
    try {
      const base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
      mkdirSync(join(HOME, "sites"), { recursive: true });
      const op = { name: "get", readOnly: true, request: { method: "GET", url: `${base}/n` }, trigger: { url: base } };
      writeFileSync(
        join(HOME, "sites", "slow.json"),
        JSON.stringify({ name: "slow", baseUrl: base, operations: [op] }),
      );
      const r = await cli("mcp", "--print-config", "--sites", "slow", "--wait", "50ms");
      assert.equal(r.code, 0, r.stderr);
      const entry = cursorEntry(r.stdout);
      assert.deepEqual(entry.args.slice(-4), ["--sites", "slow", "--wait", "50ms"]);
      await client.connect(new StdioClientTransport({ ...entry, env: { ...entry.env, PATH: "/usr/bin:/bin" } }));
      const first = reply(await client.callTool({ name: "slow__get", arguments: {} }));
      assert.equal(first.class, "pending");
      let done = first;
      for (let i = 0; i < 100 && done.class === "pending"; i++)
        done = reply(await client.callTool({ name: "get_job", arguments: { job: first.job } }));
      assert.deepEqual(done.data, { n: 8 });
    } finally {
      await client.close();
      api.close();
    }
  });
});

describe("inspect", () => {
  // 1: the list page; 2: a user's JSON; 3: a user with no posts; 4: the list searched for nobody.
  before(async () => {
    const user = (id: number, name: string, posts: string[]) => ({
      id,
      resourceType: "fetch",
      request: { method: "GET", url: `${fx.url}/`, headers: {} },
      response: {
        status: 200,
        headers: {},
        contentType: "application/json",
        body: JSON.stringify({ data: { user: { name, followers: 500, posts: posts.map((text) => ({ text })) } } }),
      },
    });
    seed("csaved", {
      url: `${fx.url}/list`,
      exchanges: [
        await answered(1, "document", "/list"),
        user(2, "alice", ["hello from alice"]),
        user(3, "dora", []),
        await answered(4, "document", "/list?q=nobody"),
      ],
    });
  });
  const inspect = async (request: number, ...flags: string[]) => {
    const r = await cli("inspect", "csaved", String(request), ...flags);
    return { ...r, out: JSON.parse(r.stdout) };
  };

  test("it takes add's recipe flags: --extract (or --path) and --pick, after --html too", async () => {
    assert.deepEqual((await inspect(2, "--extract", "data.user", "--pick", "name")).out.data, { name: "alice" });
    assert.equal((await inspect(2, "--path", "data.user.posts[0].text")).out.data, "hello from alice");
    const recipe = '{"items":"li.user","fields":{"name":"a.name","followers":"span.followers"}}';
    assert.deepEqual((await inspect(1, "--html", recipe, "--pick", "name")).out.data, [
      { name: "alice" },
      { name: "bob" },
      { name: "carol" },
    ]);
  });

  test("a path or selector that finds nothing fails and says so; an empty list at a path is a result", async () => {
    const next = /^next: api-anything inspect csaved \d/m;
    const path = await inspect(2, "--path", "data.wrong");
    assert.equal(path.code, 1);
    assert.equal(path.out.ok, false);
    assert.match(path.out.error, /data\.wrong/);
    assert.match(path.stderr, next);

    const selector = await inspect(1, "--html", '{"items":"li.nope","fields":{"name":"a"}}');
    assert.equal(selector.code, 1);
    assert.match(selector.out.error, /--html.*li\.nope/);
    assert.match(selector.stderr, next);

    const regex = await inspect(1, "--embedded", "window\\.state = (\\{)");
    assert.equal(regex.code, 1);
    assert.match(regex.out.error, /--embedded/);

    // the page is not JSON: a path into it finds nothing, rather than printing the page
    assert.equal((await inspect(1, "--extract", "data.user")).code, 1);

    const empty = await inspect(3, "--extract", "data.user.posts");
    assert.equal(empty.code, 0, empty.stdout);
    assert.deepEqual(empty.out.data, []);

    // a picked field no item has empties the list: that is a wrong field, not "no results"
    const pick = await inspect(2, "--extract", "data.user.posts", "--pick", "txet");
    assert.equal(pick.code, 1, pick.stdout);
    assert.match(pick.out.error, /none of the 1 items has a picked field \(txet\)/);
    assert.equal((await inspect(3, "--extract", "data.user.posts", "--pick", "txet")).code, 0, "[] stays a result");

    // items found, but none of the recipe's fields in any of them
    const fields = await inspect(1, "--html", '{"items":"li.user","fields":{"name":"a.nope"}}');
    assert.equal(fields.code, 1, fields.stdout);
    assert.match(fields.out.error, /matched 3 items but none of their fields \(name\)/);
  });

  test("an --html recipe on a page with no results answers [] when the items' container is there, empty", async () => {
    const zero = await inspect(4, "--html", '{"items":"ul.users li.user","fields":{"name":"a.name"}}');
    assert.equal(zero.code, 0, zero.stdout);
    assert.deepEqual(zero.out.data, []);
    assert.match(zero.out.note, /ul\.users.*empty/);
    // the same page, a selector with no container to find: nothing tells no results from a wrong selector
    assert.equal((await inspect(4, "--html", '{"items":"li.user","fields":{"name":"a.name"}}')).code, 1);
  });

  test("--html and --outline read what the page shows: no hidden row, no display:none text, no script", async () => {
    seed("chidden", { url: `${fx.url}/list-hidden`, exchanges: [await answered(1, "document", "/list-hidden")] });
    const recipe = '{"items":"li.user","fields":{"name":"a.name","followers":"all:span.followers"}}';
    const html = await cli("inspect", "chidden", "1", "--html", recipe);
    assert.deepEqual(JSON.parse(html.stdout).data, [
      { name: "alice", followers: ["500"] },
      { name: "bob", followers: ["300"] },
      { name: "carol", followers: ["500"] },
    ]);
    const outline = await cli("inspect", "chidden", "1", "--outline", "--example", "q=alice");
    assert.match(outline.stdout, /"count":3/, outline.stdout);
    assert.doesNotMatch(outline.stdout, /instructions|delete op|evil/, outline.stdout);
  });

  test("the request shown carries the run's live values as refs, the user's own example as it is", async () => {
    seed("ctoken", {
      url: `${fx.url}/list`,
      storage: { apiToken: "stored-api-token-9f8e7d" },
      exchanges: [
        {
          id: 1,
          resourceType: "fetch",
          request: {
            method: "POST",
            url: `${fx.url}/api/search?q=pizza&access_token=${CSRF}`,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ q: "pizza", token: "stored-api-token-9f8e7d" }),
          },
          response: { status: 200, headers: {}, contentType: "application/json", body: '{"hits":[]}' },
        },
      ],
    });
    for (const flags of [[], ["1"], ["1", "--outline", "--example", "q=pizza"]]) {
      const r = await cli("inspect", "ctoken", ...flags);
      assert.equal(r.code, 0, r.stdout);
      assert.ok(!r.stdout.includes(CSRF) && !r.stdout.includes("stored-api-token"), r.stdout);
      assert.match(r.stdout, /\/api\/search\?q=pizza&access_token=\[cookie:ct0\]/, r.stdout);
    }
    const shown = JSON.parse((await cli("inspect", "ctoken", "1")).stdout);
    assert.deepEqual(shown.request.body, { q: "pizza", token: "[session:apiToken]" });
  });
});

describe("add from a saved capture", () => {
  /** The steps that post a text on /compose. */
  const steps = (text: string): TriggerStep[] => [
    { action: "fill", selector: "#text", value: text },
    { action: "click", selector: "#post" },
  ];
  const post = () => `/api/graphql/${fx.state.createQueryId}/CreatePost`;
  const posts = () => fx.calls.filter((c) => c.path === post()).length;

  before(async () => {
    // calice, cbob: /u/<name>. Request 1 is the page, 2 the user's JSON.
    for (const name of ["alice", "bob"]) {
      const variables = encodeURIComponent(JSON.stringify({ name, withExtras: true }));
      seed(`c${name}`, {
        url: `${fx.url}/u/${name}`,
        exchanges: [
          await answered(1, "document", `/u/${name}`),
          await answered(2, "fetch", `/api/graphql/${fx.state.userQueryId}/UserByName?variables=${variables}`),
        ],
      });
    }
    // cpost: /compose captured with --write. Request 2 is the POST the guard aborted, so it has no
    // answer; 3 is a search the page also POSTed, which went through and was answered.
    const search = JSON.stringify([[["search", JSON.stringify(["kittens", 10]), null, "generic"]]]);
    seed("cpost", {
      url: `${fx.url}/compose`,
      write: true,
      steps: steps("hello alice"),
      exchanges: [
        await answered(1, "document", "/compose"),
        {
          id: 2,
          resourceType: "fetch",
          request: {
            method: "POST",
            url: `${fx.url}${post()}`,
            headers: { "x-csrf-token": CSRF, authorization: PUBLIC_BEARER, "content-type": "application/json" },
            body: JSON.stringify({ variables: { text: "hello alice" }, queryId: fx.state.createQueryId }),
          },
          aborted: true,
        },
        await answered(3, "xhr", "/api/rpc?rpcids=search", { form: `f.req=${encodeURIComponent(search)}` }),
      ],
    });
  });
  /** add fixture <op> from the capture of that user's page; `flags` are split on spaces. */
  const add = async (op: string, from: string, flags: string) => {
    const r = await cli("add", "fixture", op, "--from", `c${from}`, "--pick-request", "2", ...flags.split(" "));
    return { ...r, out: JSON.parse(r.stdout) };
  };

  test("--example2 with --from and no --from2 is refused, and the way it says to go works", async () => {
    const r = await add("twice", "alice", "--example name=alice --example2 name=bob");
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.out.error, /--example2 .*--from2/);
    assert.deepEqual(shellArgv(r.stderr), ["capture", `${fx.url}/u/bob`, "--example", "name=bob"]);
    assert.match(r.stderr, /--from2/);
    assert.equal((await cli("ops", "fixture")).code, 1, "nothing was saved");

    const both = await add("twice", "alice", "--example name=alice --from2 cbob --example2 name=bob");
    assert.equal(both.code, 0, both.stdout);
    assert.doesNotMatch(both.out.warnings.join("\n"), /one example/, "the two captures were diffed");
  });

  test("the capture that refusal asks for repeats how the first was made: --write, steps, quoting", async () => {
    const refused = async (capture: string, ...flags: string[]) => {
      const r = await cli("add", "demo", "send", "--from", capture, ...flags);
      assert.equal(r.code, 1, r.stdout);
      return r.stderr;
    };
    // a write captured with --write: type the text, click Post
    seed("cwrite", { url: `${fx.url}/compose`, write: true, steps: steps("hello alice"), exchanges: [] });
    assert.deepEqual(
      shellArgv(await refused("cwrite", "--write", "--example", "text=hello alice", "--example2", "text=hello bob")),
      [
        "capture",
        `${fx.url}/compose`,
        "--steps",
        JSON.stringify(steps("hello bob")),
        "--write",
        "--example",
        "text=hello bob",
      ],
    );

    // the value in the URL, a soft navigation, and a quote for the shell to trip on
    seed("csoft", { url: `${fx.url}/spa/alice?tab=posts`, softFrom: `${fx.url}/spa/home`, exchanges: [] });
    assert.deepEqual(shellArgv(await refused("csoft", "--example", "name=alice", "--example2", "name=bob o'neil")), [
      "capture",
      `${fx.url}/spa/bob%20o'neil?tab=posts`,
      "--soft-from",
      `${fx.url}/spa/home`,
      "--example",
      "name=bob o'neil",
    ]);

    // the first example is nowhere in the capture's url or steps: no command, rather than a wrong one
    seed("cfeed", { url: `${fx.url}/feed`, write: true, exchanges: [] });
    const words = await refused("cfeed", "--example", "name=alice", "--example2", "name=bob");
    assert.doesNotMatch(words, /api-anything capture/);
    assert.match(words, /--write/);
    assert.match(words, /--from2/);
  });

  const carol = async (op: string) => JSON.parse((await cli("call", "fixture", op, "name=carol")).stdout).data;

  test("a recipe is fixed by adding the op again from its capture: the stored examples stand in for --example", async () => {
    const wrong = await add("getUser", "alice", "--example name=alice --extract data.wrong");
    assert.deepEqual(wrong.out.params, ["name:string"]);
    assert.match(wrong.out.warnings.join("\n"), /add --from calice/);

    // that advice, followed: no example and no --pick-request, and the stored example finds the request
    const r = await cli("add", "fixture", "getUser", "--from", "calice", "--extract", "data.user", "--pick", "name");
    const fixed = JSON.parse(r.stdout);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(fixed.replaced, true);
    assert.deepEqual(fixed.params, ["name:string"], "the param is not dropped");
    assert.deepEqual(fixed.preview, { first: { name: "alice" } });
    assert.deepEqual(await carol("getUser"), { name: "carol" });

    // the new recipe is judged on the captured answer, as add judges one
    const still = await add("getUser", "alice", "--extract data.nope");
    assert.equal(still.out.preview, undefined);
    assert.match(still.out.warnings.join("\n"), /data\.nope.*add --from calice/);

    // a flag that shapes the request needs no example either
    const pinned = await add(
      "getUser",
      "alice",
      "--match path=/api/graphql/*/UserByName --extract data.user --pick name",
    );
    assert.equal(pinned.code, 0, pinned.stdout);
    assert.deepEqual(pinned.out.params, ["name:string"]);
    assert.deepEqual(await carol("getUser"), { name: "carol" });

    // another request of the capture carries the example somewhere else (the page's own URL): the op is
    // not quietly re-bound to it
    const page = await cli("add", "fixture", "getUser", "--from", "calice", "--pick-request", "1");
    assert.equal(page.code, 1, page.stdout);
    assert.match(JSON.parse(page.stdout).error, /other places.*stored ones were used \(name=alice\).*--example/);
    assert.deepEqual(await carol("getUser"), { name: "carol" }, "the op is as it was");
  });

  test("a capture made with other values is not learned with the stored ones: a value that sits elsewhere binds nothing", async () => {
    await add("viewed", "alice", "--example name=alice --extract data.user --pick name");
    // bob's page, where the stored example (alice) is the viewer in the same request
    const variables = encodeURIComponent(JSON.stringify({ name: "bob", withExtras: true }));
    seed("cviewer", {
      url: `${fx.url}/u/bob`,
      exchanges: [
        await answered(1, "document", "/u/bob"),
        await answered(
          2,
          "fetch",
          `/api/graphql/${fx.state.userQueryId}/UserByName?variables=${variables}&viewer=alice`,
        ),
      ],
    });
    const refused = await add("viewed", "viewer", "--extract data.user --pick name,followers");
    assert.equal(refused.code, 1, refused.stdout);
    assert.match(refused.out.error, /other places.*stored ones were used \(name=alice\).*--example/);
    assert.deepEqual(await carol("viewed"), { name: "carol" }, "the op is as it was");
    // with the values the capture was made with, it is learned from it
    const learned = await add("viewed", "viewer", "--example name=bob --extract data.user --pick name,followers");
    assert.deepEqual(learned.out.preview, { first: { name: "bob", followers: 300 } });
    assert.deepEqual(await carol("viewed"), { name: "carol", followers: 500 }, "name fills the user asked for");
  });

  test("--description alone changes the description: with no recipe flag the stored recipe stands", async () => {
    await add("described", "alice", "--example name=alice --extract data.user --pick name");
    const r = await cli("add", "fixture", "described", "--from", "calice", "--description", "A user's name");
    const out = JSON.parse(r.stdout);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(out.replaced, true);
    assert.deepEqual(await carol("described"), { name: "carol" }, "extract and pick are still there");
    const ops = JSON.parse((await cli("ops", "fixture")).stdout).operations;
    assert.equal(ops.find((o: { name: string }) => o.name === "described").description, "A user's name");

    // an empty one clears it, and still leaves the recipe alone
    const cleared = await cli("add", "fixture", "described", "--from", "calice", "--description", "");
    assert.equal(cleared.code, 0, cleared.stdout);
    assert.deepEqual(await carol("described"), { name: "carol" }, "extract and pick are still there");
    const after = JSON.parse((await cli("ops", "fixture")).stdout).operations;
    assert.equal(after.find((o: { name: string }) => o.name === "described").description, undefined);
  });

  test("an op with no stored example is not learned again without one: its params are not dropped", async () => {
    await add("bare", "alice", "--example name=alice --extract data.wrong");
    // a shared spec is exported without its example values
    const file = join(HOME, "sites", "fixture.json");
    const spec = JSON.parse(readFileSync(file, "utf8"));
    for (const op of spec.operations) for (const p of op.params) delete p.example;
    writeFileSync(file, JSON.stringify(spec));

    const refused = await add("bare", "alice", "--extract data.user --pick name");
    assert.equal(refused.code, 1, refused.stdout);
    assert.match(refused.out.error, /no stored example for name.*--example.*calice/);
    const fixed = await add("bare", "alice", "--example name=alice --extract data.user --pick name");
    assert.deepEqual(fixed.out.params, ["name:string"]);
    assert.deepEqual(await carol("bare"), { name: "carol" });
  });

  test("an op added again is scanned for credentials as any add is: the capture's cookies and tokens count", async () => {
    // /api/mine keys its answer by the session cookie's value, "guest" without one
    const SESSION = "cookie-value-new-session";
    const mine = async (id: string, session?: string) =>
      seed(id, {
        url: `${fx.url}/mine?name=alice`,
        cookies: session ? [...JAR, { ...JAR[0], name: "session", value: session }] : JAR,
        exchanges: [
          await answered(1, "fetch", "/api/mine?name=alice", session ? { cookie: `session=${session}` } : {}),
        ],
      });
    const add = async (op: string, ...flags: string[]) => {
      const r = await cli("add", "fixture", op, ...flags);
      return { ...r, out: JSON.parse(r.stdout) };
    };
    await mine("cguest");
    const learned = await add("mine", "--from", "cguest", "--pick-request", "1", "--example", "name=alice");
    assert.match(learned.out.extract, /^guest/, learned.stdout);

    // the same request captured signed in: an extract through the cookie's value is refused, typed or suggested
    await mine("csigned", SESSION);
    const typed = await add("mine", "--from", "csigned", "--extract", `${SESSION}[0]`);
    assert.equal(typed.code, 1, typed.stdout);
    assert.match(typed.out.error, /credential/);
    const suggested = await add("mine2", "--from", "csigned", "--pick-request", "1", "--example", "name=alice");
    assert.equal(suggested.code, 1, suggested.stdout);
    assert.match(suggested.out.error, /credential/);
    assert.doesNotMatch(readFileSync(join(HOME, "sites", "fixture.json"), "utf8"), new RegExp(SESSION));

    // a credential the captured request carries in a header the op has no slot for counts too
    const TOKEN = "NewPrivateSession9876543210";
    const guest = await answered(1, "fetch", "/api/mine?name=alice");
    seed("cheader", {
      url: `${fx.url}/mine?name=alice`,
      exchanges: [
        { ...guest, request: { ...guest.request, headers: { ...guest.request.headers, "x-auth-token": TOKEN } } },
      ],
    });
    const header = await add("mine", "--from", "cheader", "--extract", TOKEN);
    assert.equal(header.code, 1, header.stdout);
    assert.match(header.out.error, /credential/);
    // so does a description that names it, though nothing else changes
    const named = await add("mine", "--from", "cheader", "--description", `the session ${TOKEN}`);
    assert.equal(named.code, 1, named.stdout);
    assert.match(named.out.error, /credential/);
    // and a random-looking value under an ordinary header name that the page also keeps in storage
    const OPAQUE = "Zq7RandomOpaque0192837465abc";
    seed("copaque", {
      url: `${fx.url}/mine?name=alice`,
      storage: { opaque: OPAQUE },
      exchanges: [
        { ...guest, request: { ...guest.request, headers: { ...guest.request.headers, "x-opaque": OPAQUE } } },
      ],
    });
    const opaque = await add("mine", "--from", "copaque", "--extract", OPAQUE);
    assert.equal(opaque.code, 1, opaque.stdout);
    assert.match(opaque.out.error, /credential/);
    // and a short token the page keeps inside a JSON entry of its storage
    const SHORT = "abcd1234";
    seed("cnested", {
      url: `${fx.url}/mine?name=alice`,
      storage: { auth: JSON.stringify({ access_token: SHORT }) },
      exchanges: [
        { ...guest, request: { ...guest.request, headers: { ...guest.request.headers, "x-opaque": SHORT } } },
      ],
    });
    for (const flags of [
      ["--extract", SHORT],
      ["--description", `session ${SHORT}`],
    ]) {
      const nested = await add("mine", "--from", "cnested", ...flags);
      assert.equal(nested.code, 1, nested.stdout);
      assert.match(nested.out.error, /credential/);
    }
    for (const secret of [TOKEN, OPAQUE, SHORT])
      assert.doesNotMatch(readFileSync(join(HOME, "sites", "fixture.json"), "utf8"), new RegExp(secret));
  });

  test("a recipe may name a random-looking value that is not a credential: a build id the response is keyed by", async () => {
    const BUILD = "R7q8Ab9Cd0Ef1Gh2Ij3Kl4Mn";
    const guest = await answered(1, "fetch", "/api/mine?name=alice");
    seed("cbuild", {
      url: `${fx.url}/mine?name=alice`,
      exchanges: [
        {
          ...guest,
          request: { ...guest.request, headers: { ...guest.request.headers, "x-build": BUILD } },
          response: { ...guest.response, body: JSON.stringify({ [BUILD]: [{ name: "alice" }] }) },
        },
      ],
    });
    const add = async (...flags: string[]) => {
      const r = await cli("add", "fixture", "built", "--from", "cbuild", ...flags);
      return { ...r, out: JSON.parse(r.stdout) };
    };
    assert.equal((await add("--pick-request", "1", "--example", "name=alice")).code, 0);
    const repaired = await add("--extract", BUILD);
    assert.equal(repaired.code, 0, repaired.stdout);
    assert.equal(repaired.out.replaced, true);
  });

  test("an op added again is not refused for its own example, however much it looks like a key", async () => {
    // a public object id passed as the param: random-looking, and under a name that reads like a credential's
    const KEY = "PublicObjectAbc12345";
    seed("cobject", {
      url: `${fx.url}/mine?name=${KEY}`,
      exchanges: [await answered(1, "fetch", `/api/mine?name=${KEY}`)],
    });
    const add = async (...flags: string[]) => {
      const r = await cli("add", "fixture", "object", "--from", "cobject", ...flags);
      return { ...r, out: JSON.parse(r.stdout) };
    };
    const learned = await add("--pick-request", "1", "--example", `name=${KEY}`);
    assert.equal(learned.code, 0, learned.stdout);
    const repaired = await add("--extract", "guest", "--pick", "name");
    assert.equal(repaired.code, 0, repaired.stdout);
    assert.equal(repaired.out.replaced, true);
  });

  describe("an op added again from a capture is checked as any add is", () => {
    /** A request no page of the fixture sends, and an answer for it: only what add does with the capture is under test. */
    const lookup = (path: string, body?: string) => ({
      id: 1,
      resourceType: "fetch",
      request: {
        method: body ? "POST" : "GET",
        url: `${fx.url}${path}`,
        headers: body ? { "content-type": "application/json" } : {},
        ...(body ? { body } : {}),
      },
      response: { status: 200, headers: {}, contentType: "application/json", body: '{"data":[{"name":"alice"}]}' },
    });
    const add = async (op: string, from: string, ...flags: string[]) => {
      const r = await cli("add", "fixture", op, "--from", from, "--pick-request", "1", ...flags);
      return { ...r, out: JSON.parse(r.stdout) };
    };
    const saved = () => readFileSync(join(HOME, "sites", "fixture.json"), "utf8");

    test("every credential in the request counts, two that would take one ref's name included", async () => {
      const [OLD, QUERY, BODY] = ["OldPrivateTokenAbc12345", "QueryPrivateTokenBcd23456", "BodyPrivateTokenCde34567"];
      seed("ctoken", {
        url: `${fx.url}/page`,
        exchanges: [lookup("/api/lookup?name=alice", JSON.stringify({ token: OLD }))],
      });
      assert.equal((await add("lookup", "ctoken", "--example", "name=alice", "--extract", "data")).code, 0);
      // the same op's request, now with a second token in the query: the body's is the ref the op already has
      const path = `/api/lookup?name=alice&token=${QUERY}`;
      seed("ctokens", { url: `${fx.url}/page`, exchanges: [lookup(path, JSON.stringify({ token: BODY }))] });
      for (const token of [QUERY, BODY]) {
        const named = await add("lookup", "ctokens", "--description", `session ${token}`);
        assert.equal(named.code, 1, named.stdout);
        assert.match(named.out.error, /credential/);
      }
      for (const token of [OLD, QUERY, BODY]) assert.doesNotMatch(saved(), new RegExp(token));
    });

    test("a request the learner cannot place the examples in is refused, and what it holds is not saved", async () => {
      const SHORT = "abcd1234";
      seed("cnamed", { url: `${fx.url}/page`, exchanges: [lookup("/api/named?name=alice")] });
      assert.equal((await add("named", "cnamed", "--example", "name=alice", "--extract", "data")).code, 0);
      // an empty query key is a position no slot can name, and its value is a token the page stores
      seed("cnokey", {
        url: `${fx.url}/page`,
        storage: { auth: JSON.stringify({ access_token: SHORT }) },
        exchanges: [lookup(`/api/named?=${SHORT}`)],
      });
      const named = await add("named", "cnokey", "--description", `session ${SHORT}`);
      assert.equal(named.code, 1, named.stdout);
      assert.doesNotMatch(saved(), new RegExp(SHORT));
    });

    test("what the op holds public was said of the value it was learned with, not of another sent in its place", async () => {
      const [SHIPPED, PRIVATE] = ["PublicStaticApiKeyAbc12345", "PrivateRuntimeApiKeyZyx98765"];
      const keyed = (key: string) => {
        const e = lookup("/api/shipped?name=alice");
        return { ...e, id: 2, request: { ...e.request, headers: { "x-api-key": key } } };
      };
      // the site's own script ships the first key to every visitor, so the learner leaves it in the request
      const script = {
        id: 1,
        resourceType: "script",
        request: { method: "GET", url: `${fx.url}/app.js`, headers: {} },
        response: {
          status: 200,
          headers: { "cache-control": "public" },
          contentType: "application/javascript",
          body: `const key="${SHIPPED}";`,
        },
      };
      seed("cshipped", { url: `${fx.url}/page`, cookies: [], exchanges: [script, keyed(SHIPPED)] });
      const first = await cli(
        ...["add", "fixture", "shipped", "--from", "cshipped", "--pick-request", "2"],
        ...["--example", "name=alice", "--extract", "data"],
      );
      assert.equal(first.code, 0, first.stdout);
      const op = () => JSON.parse(saved()).operations.find((o: { name: string }) => o.name === "shipped");
      assert.deepEqual(op().public, ["x-api-key"]);
      // a later capture sends another key there, and no script ships it
      seed("cprivate", { url: `${fx.url}/page`, cookies: [], exchanges: [keyed(PRIVATE)] });
      for (const flags of [
        ["--description", PRIVATE],
        ["--extract", "data", "--pick", PRIVATE],
      ]) {
        const r = await cli("add", "fixture", "shipped", "--from", "cprivate", "--pick-request", "2", ...flags);
        assert.equal(r.code, 1, r.stdout);
        assert.match(JSON.parse(r.stdout).error, /credential/);
      }
      assert.doesNotMatch(saved(), new RegExp(PRIVATE));
    });

    test("a value the session store still holds is a credential, though the op's ref has moved on to another", async () => {
      const [FIRST, ROTATED] = ["OriginalStoredSecretAbc12345", "RotatedStoredSecretZyx98765"];
      const opaque = (value: string) => {
        const e = lookup("/api/rotated?name=alice");
        return { ...e, request: { ...e.request, headers: { "x-opaque": value } } };
      };
      seed("cfirst", {
        url: `${fx.url}/page`,
        cookies: [],
        storage: { oldStorage: FIRST },
        exchanges: [opaque(FIRST)],
      });
      assert.equal((await add("rotated", "cfirst", "--example", "name=alice", "--extract", "data")).code, 0);
      // the page now keeps another value under another key, and sends that one
      seed("csecond", {
        url: `${fx.url}/page`,
        cookies: [],
        storage: { newStorage: ROTATED },
        exchanges: [opaque(ROTATED)],
      });
      for (const secret of [FIRST, ROTATED])
        for (const flags of [
          ["--description", secret],
          ["--extract", "data", "--pick", secret],
        ]) {
          const r = await add("rotated", "csecond", ...flags);
          assert.equal(r.code, 1, r.stdout);
          assert.match(r.out.error, /credential/);
        }
      for (const secret of [FIRST, ROTATED]) assert.doesNotMatch(saved(), new RegExp(secret));
    });

    test("adding an op again keeps the session its capture shows: the next call sends the new login", async () => {
      const jar = (session: string) => [...JAR, { ...JAR[0], name: "session", value: session, httpOnly: true }];
      const signedIn = async (session: string) => ({
        url: `${fx.url}/private`,
        cookies: jar(session),
        exchanges: [await answered(1, "fetch", "/private", { cookie: `session=${session}` })],
      });
      const first = fx.mintSession();
      seed("clogin", await signedIn(first));
      assert.equal((await add("private", "clogin", "--extract", "data")).code, 0);
      const call = async () => JSON.parse((await cli("call", "fixture", "private", "--max-tier", "1")).stdout);
      assert.equal((await call()).ok, true);
      // the site signs the stored session out, the user signs in again, and the next capture is made with the new one
      const storedLogin = (): string =>
        JSON.parse(readFileSync(join(HOME, "sessions", "fixture.json"), "utf8")).cookies.find(
          (c: { name: string }) => c.name === "session",
        ).value;
      for (const flags of [
        ["--description", "the signed-in page"],
        ["--extract", "data", "--pick", "secret"],
      ]) {
        fx.revoke(storedLogin());
        assert.equal((await call()).class, "auth", "the stored login is signed out");
        seed("crelogin", await signedIn(fx.mintSession()));
        assert.equal((await add("private", "crelogin", ...flags)).code, 0);
        const after = await call();
        assert.equal(after.ok, true, JSON.stringify(after));
      }
    });

    test("adding an op again from its own request refreshes the session value its ref reads", async () => {
      const [FIRST, NEXT] = ["FirstOpaqueValueAbc12345", "NextOpaqueValueBcd23456"];
      const opaque = (value: string) => {
        const e = lookup("/api/reffed?name=alice");
        return { ...e, request: { ...e.request, headers: { "x-opaque": value } } };
      };
      const stored = () =>
        Object.values(JSON.parse(readFileSync(join(HOME, "sessions", "fixture.json"), "utf8")).values);
      seed("cref", { url: `${fx.url}/page`, cookies: [], storage: { opaque: FIRST }, exchanges: [opaque(FIRST)] });
      assert.equal((await add("reffed", "cref", "--example", "name=alice", "--extract", "data")).code, 0);
      assert.ok(stored().includes(FIRST));
      // the same request, sending the value the page holds now
      seed("cref2", { url: `${fx.url}/page`, cookies: [], storage: { opaque: NEXT }, exchanges: [opaque(NEXT)] });
      assert.equal((await add("reffed", "cref2", "--extract", "data", "--pick", "name")).code, 0);
      assert.ok(stored().includes(NEXT) && !stored().includes(FIRST), "the ref now holds what the request sent");
      for (const value of [FIRST, NEXT]) assert.doesNotMatch(saved(), new RegExp(value));
    });

    test("a description is not saved from a capture that holds no request of the op: nothing says what is secret in it", async () => {
      const TOKEN = "OtherEndpointTokenAbc12345";
      seed("cbase", { url: `${fx.url}/page`, exchanges: [lookup("/api/base?name=alice")] });
      assert.equal((await add("base", "cbase", "--example", "name=alice", "--extract", "data")).code, 0);
      seed("celse", { url: `${fx.url}/page`, exchanges: [lookup(`/api/other?token=${TOKEN}`)] });
      const r = await cli("add", "fixture", "base", "--from", "celse", "--description", TOKEN);
      assert.equal(r.code, 1, r.stdout);
      assert.match(
        JSON.parse(r.stdout).error,
        /no captured request carries the example values.*stored ones were used \(name=alice\)/,
      );
      assert.doesNotMatch(saved(), new RegExp(TOKEN));
    });

    test("a param under a credential's name stays a param: the stored example says so", async () => {
      const KEY = "PublicObjectAbc12345";
      seed("ckeyed", { url: `${fx.url}/page`, exchanges: [lookup(`/api/keyed?api_key=${KEY}`)] });
      const learned = await add(
        "keyed",
        "ckeyed",
        "--example",
        `key=${KEY}`,
        "--public",
        "api_key",
        "--extract",
        "data",
      );
      assert.equal(learned.code, 0, learned.stdout);
      // The public declaration lets the spec load; the stored example still identifies the param.
      const repaired = await add("keyed", "ckeyed", "--extract", "data", "--pick", "name");
      assert.equal(repaired.code, 0, repaired.stdout);
      assert.equal(repaired.out.replaced, true);
      assert.deepEqual(
        JSON.parse(saved())
          .operations.find((o: { name: string }) => o.name === "keyed")
          .params.map((p: { name: string }) => p.name),
        ["key"],
      );
    });
  });

  test("a request a --write capture aborted is learned as a write or not at all, whatever its name", async () => {
    const add = async (op: string, request: string, example: string) => {
      const r = await cli("add", "demo", op, "--from", "cpost", "--pick-request", request, "--example", example);
      return { ...r, out: JSON.parse(r.stdout) };
    };
    // no op of that name yet, so nothing but the capture says it is a write
    const fresh = await add("post", "2", "text=hello alice");
    assert.equal(fresh.code, 1, fresh.stdout);
    assert.match(fresh.out.error, /intercepted.*--write/);
    assert.equal((await cli("ops", "demo")).code, 1, "nothing was saved");

    // the method alone says nothing: a POST the same capture let through, and answered, is a read
    const search = await add("search", "3", "q=kittens");
    assert.equal(search.code, 0, search.stdout);
    assert.equal(search.out.readOnly, true);
    assert.equal(posts(), 0, "no POST reached the site");

    // as the second capture of a pair, the request the diff reads from it decides, not how it was captured:
    // the answered search is a read there too
    const pair = await cli(
      ...["add", "demo", "search2", "--from", "cpost", "--pick-request", "3", "--example", "q=kittens"],
      ...["--from2", "cpost", "--example2", "q=kittens"],
    );
    assert.equal(pair.code, 0, pair.stdout);
    assert.equal(JSON.parse(pair.stdout).readOnly, true);
    // but a request it intercepted is a write there, whatever the first capture shows
    const first = JSON.parse(readFileSync(join(HOME, "captures", "cpost.json"), "utf8"));
    const sent = first.exchanges.map((e: { id: number; aborted?: boolean }) =>
      e.id === 2
        ? {
            ...e,
            aborted: undefined,
            response: { status: 200, headers: {}, contentType: "application/json", body: '{"data":{"ok":true}}' },
          }
        : e,
    );
    seed("csent", { url: first.url, steps: first.steps, exchanges: sent });
    const held = await cli(
      ...["add", "demo", "post2", "--from", "csent", "--pick-request", "2", "--example", "text=hello alice"],
      ...["--from2", "cpost", "--example2", "text=hello alice"],
    );
    assert.equal(held.code, 1, held.stdout);
    assert.match(JSON.parse(held.stdout).error, /cpost .*intercepted request 2 as a write.*--write/);
    // and one it intercepted that the diff does not read decides nothing: the answered search is read,
    // a search with other args that was held back is beside the point
    const form = (q: string) =>
      `f.req=${encodeURIComponent(JSON.stringify([[["search", JSON.stringify([q, 10]), null, "generic"]]]))}`;
    const { response: _held, ...other } = await answered(2, "xhr", "/api/rpc?rpcids=search", {
      form: form("unrelated"),
    });
    seed("cpups", {
      url: `${fx.url}/compose`,
      write: true,
      exchanges: [
        await answered(1, "xhr", "/api/rpc?rpcids=search", { form: form("puppies") }),
        { ...other, aborted: true },
      ],
    });
    const beside = await cli(
      ...["add", "demo", "search3", "--from", "cpost", "--pick-request", "3", "--example", "q=kittens"],
      ...["--from2", "cpups", "--example2", "q=puppies"],
    );
    assert.equal(beside.code, 0, beside.stdout);
    assert.equal(JSON.parse(beside.stdout).readOnly, true);
    assert.equal(posts(), 0, "no POST reached the site");
  });

  test("a write stays a write: learning it again, to fix its recipe too, is refused without --write", async () => {
    const send = async (...flags: string[]) => {
      const r = await cli("add", "demo", "send", "--from", "cpost", ...flags);
      return { ...r, out: JSON.parse(r.stdout) };
    };
    const learned = await send("--write", "--example", "text=hello alice");
    assert.equal(learned.out.readOnly, false, learned.stdout);

    // fixing its recipe is learning it again: without --write that is refused, with it the op stays a write
    const bare = await send("--extract", "data.create_post");
    assert.equal(bare.code, 1, bare.stdout);
    assert.match(bare.out.error, /is a write.*--write/);
    const fixed = await send("--write", "--extract", "data.create_post");
    assert.equal(fixed.code, 0, fixed.stdout);
    assert.equal(fixed.out.readOnly, false);
    assert.deepEqual(fixed.out.params, ["text:string"], "the stored example stood in");
    const refused = JSON.parse((await cli("call", "demo", "send", "text=never asked for")).stdout);
    assert.equal(refused.class, "refused", JSON.stringify(refused));

    // with --example it is learned again, and without --write that would save it as a read
    const relearn = await send("--pick-request", "2", "--example", "text=hello alice");
    assert.equal(relearn.code, 1, relearn.stdout);
    assert.match(relearn.out.error, /--write/);
    assert.match((await cli("ops", "demo")).stdout, /"readOnly":false/);
    // nor under a name that differs only in case, which is no existing op's
    const cased = await cli(
      "add",
      "demo",
      "SEND",
      "--from",
      "cpost",
      "--pick-request",
      "2",
      "--example",
      "text=hello alice",
    );
    assert.equal(cased.code, 1, cased.stdout);
    assert.doesNotMatch((await cli("ops", "demo")).stdout, /"SEND"/);
    // by its trigger too: refused before any browser runs it unintercepted
    process.env.API_ANYTHING_HOME = HOME;
    const again = { site: "demo", op: "send", trigger: { url: `${fx.url}/compose`, steps: steps("{text}") } };
    await assert.rejects(addOperation({ ...again, examples: [{ text: "hello alice" }] }), /--write/);
    assert.equal(posts(), 0, "no POST reached the site");
  });
});

describe("checks: an op that must prove it works before it is shared", () => {
  before(async () => {
    for (const city of ["Sydney", "Hobart"])
      seed(`cstores-${city.toLowerCase()}`, {
        url: `${fx.url}/stores?city=${city}`,
        exchanges: [
          await answered(1, "document", `/stores?city=${city}`),
          await answered(2, "fetch", `/api/stores?city=${city}`),
        ],
      });
  });
  const run = async (...args: string[]) => {
    const r = await cli(...args);
    return { ...r, out: JSON.parse(r.stdout) };
  };

  test("a server that ignores the city: add marks it unproven, an empty check fails, and publish refuses", async () => {
    const add = await run(
      "add",
      "stores",
      "near",
      "--from",
      "cstores-sydney",
      "--from2",
      "cstores-hobart",
      "--example",
      "city=Sydney",
      "--example2",
      "city=Hobart",
      "--extract",
      "stores",
      "--enum",
      "city=Sydney,Hobart,Nowhere",
    );
    assert.equal(add.code, 0, add.stdout);
    assert.deepEqual(add.out.unproven, ["city"]);
    assert.match(add.out.warnings.join("\n"), /example 2 \(city=Hobart\) was answered with example 1's data/);

    const refused = await run("call", "stores", "near", "city=Perth");
    assert.equal(refused.out.class, "input");
    assert.match(refused.out.reason, /must be one of "Sydney", "Hobart", "Nowhere", got "Perth"/);
    const ops = await run("ops", "stores");
    assert.match(ops.out.operations[0].params[0], /one of Sydney, Hobart, Nowhere/);

    assert.match((await run("check", "stores", "near", "city=Nowhere")).out.error, /missing --expect/);
    assert.match(
      (await run("check", "stores", "near", "town=Nowhere", "--expect", "empty")).out.error,
      /unknown arg town; near takes city/,
    );
    const check = await run("check", "stores", "near", "city=Nowhere", "--expect", "empty", "--purpose", "no store");
    assert.equal(check.code, 0, check.stdout);
    assert.equal((await run("check", "stores", "near", "city=Nowhere", "--expect", "empty")).out.replaced, true);
    await run("check", "stores", "near", "city=Perth", "--expect", "input");

    const verify = await run("verify", "stores");
    assert.equal(verify.code, 1);
    assert.deepEqual(verify.out.counts, { pass: 2, fail: 1, inconclusive: 0, skipped: 0, preflight: 0 });
    assert.deepEqual(
      verify.out.results.map((r: { case: string; outcome: string; got: string }) => [r.case, r.outcome, r.got]),
      [
        ["example", "pass", "result"],
        ["check 1", "fail", "result"],
        ["check 2", "pass", "input"],
      ],
    );
    assert.match(verify.stderr, /a failing case is a broken op or a wrong check/);

    const publish = await run("publish", "stores");
    const errors = publish.out.errors.join("\n");
    assert.match(
      errors,
      /near: example 2 \(city=Hobart\) was answered with example 1's data, so nothing shows the server reads city/,
    );
    assert.match(errors, /near: check 1 \(city=Nowhere\) expects empty, and answered result/);
  });
});

describe("an --html recipe's empty selector: what a no-results page shows instead of the list", () => {
  const items = '"items":"ul.users li.user","fields":{"name":"a.name"}';
  const bare = `{${items}}`;
  const told = `{${items},"empty":"p.no-results"}`;
  before(async () => {
    seed("cdir", {
      url: `${fx.url}/dir?q=alice`,
      exchanges: [await answered(1, "document", "/dir?q=alice"), await answered(2, "document", "/dir?q=nobody")],
    });
  });
  const run = async (...args: string[]) => {
    const r = await cli(...args);
    return { ...r, out: JSON.parse(r.stdout) };
  };

  test("inspect: the page with the message is no results once the recipe names it; without it, a selector that matched nothing", async () => {
    assert.equal((await run("inspect", "cdir", "2", "--html", bare)).code, 1);
    const zero = await run("inspect", "cdir", "2", "--html", told);
    assert.equal(zero.code, 0, zero.stdout);
    assert.deepEqual(zero.out.data, []);
    assert.match(zero.out.note, /"p\.no-results" is on the page, so this is a page with no results/);
    // the hidden copy under a found list is not what the recipe is about
    assert.deepEqual((await run("inspect", "cdir", "1", "--html", told)).out.data, [{ name: "alice" }]);
  });

  test("add takes it, a call for args with no match answers ok with [], and an empty check passes verify", async () => {
    const without = await run(
      "add",
      "dir",
      "find",
      "--from",
      "cdir",
      "--pick-request",
      "1",
      "--example",
      "q=alice",
      "--html",
      bare,
    );
    assert.equal(without.code, 0, without.stdout);
    const none = await run("call", "dir", "find", "q=nobody");
    assert.equal(none.out.class, "input", none.stdout);
    assert.match(none.out.reason, /matched nothing/);
    const check = await run("check", "dir", "find", "q=nobody", "--expect", "empty", "--purpose", "no such user");
    assert.equal(check.code, 0, check.stdout);
    const failed = await run("verify", "dir");
    assert.equal(failed.code, 1, failed.stdout);
    const fail = failed.out.results.find((r: { case: string }) => r.case === "check 1");
    assert.equal(fail.outcome, "fail");
    assert.match(fail.reason, /add find again with the same --html recipe plus "empty": "<css of that element>"/);

    const told2 = await run(
      "add",
      "dir",
      "find",
      "--from",
      "cdir",
      "--pick-request",
      "1",
      "--example",
      "q=alice",
      "--html",
      told,
    );
    assert.equal(told2.code, 0, told2.stdout);
    assert.equal(
      JSON.parse(readFileSync(join(HOME, "sites", "dir.json"), "utf8")).operations[0].response.html.empty,
      "p.no-results",
    );
    const empty = await run("call", "dir", "find", "q=nobody");
    assert.deepEqual([empty.out.ok, empty.out.class, empty.out.data], [true, "ok", []], empty.stdout);
    assert.deepEqual((await run("call", "dir", "find", "q=bob")).out.data, [{ name: "bob" }]);
    const verify = await run("verify", "dir");
    assert.equal(verify.code, 0, verify.stdout);
    assert.deepEqual(verify.out.counts, { pass: 2, fail: 0, inconclusive: 0, skipped: 0, preflight: 0 });
  });
});

describe("login from a cookies file", () => {
  const saved = process.env.API_ANYTHING_BROWSER;
  before(() => {
    process.env.API_ANYTHING_BROWSER = "no-such-browser"; // nothing pushed into a profile
  });
  after(() => {
    if (saved === undefined) delete process.env.API_ANYTHING_BROWSER;
    else process.env.API_ANYTHING_BROWSER = saved;
  });
  const file = join(HOME, "cookies.json");
  const login = async (...cookies: [string, string][]) => {
    writeFileSync(
      file,
      JSON.stringify(cookies.map(([name, value]) => ({ name, value, domain: "127.0.0.1", path: "/" }))),
    );
    const r = await cli("login", `${fx.url}/members`, "--cookies", file);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  test("says when the cookies show no sign-in, and when they renew nothing", async () => {
    // a signed-out visitor's cookie, named like a login
    const guest = await login(["app_session", "visitor-session-0001"]);
    assert.equal(guest.loggedIn, false, JSON.stringify(guest));
    assert.match(guest.warning, /none of the cookies imported from the cookies file .* shows a sign-in/);
    const member = await login(["app_session", "visitor-session-0002"], ["auth_token", "member-token-0001"]);
    assert.equal(member.loggedIn, true, JSON.stringify(member));
    assert.equal(member.renewed, true);
    assert.equal(member.warning, undefined);
    const same = await login(["app_session", "visitor-session-0003"], ["auth_token", "member-token-0001"]);
    assert.equal(same.renewed, false);
    assert.match(same.warning, /are the ones the session already held: nothing was renewed/);
  });
});

describe("paging and readback: a list an agent can walk, and a write it can see landed", () => {
  // the cursor page 1 answers with, which "Show more" sends for page 2
  const PAGE2 = Buffer.from("offset:3").toString("base64url");
  before(async () => {
    for (const path of ["reviews", "stuck"])
      seed(`c${path}`, {
        url: `${fx.url}/reviews`,
        exchanges: [
          await answered(1, "document", "/reviews"),
          await answered(2, "fetch", `/api/${path}?after=${PAGE2}`),
        ],
      });
    seed("ctodos", {
      url: `${fx.url}/todos`,
      exchanges: [await answered(1, "document", "/todos"), await answered(2, "fetch", "/api/todos")],
    });
    seed("caddtodo", {
      url: `${fx.url}/todos`,
      write: true,
      steps: [
        { action: "fill", selector: "#title", value: "buy milk" },
        { action: "click", selector: "#add" },
      ],
      exchanges: [
        await answered(1, "document", "/todos"),
        {
          id: 2,
          resourceType: "fetch",
          request: {
            method: "POST",
            url: `${fx.url}/api/todos`,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "buy milk" }),
          },
          aborted: true,
        },
      ],
    });
  });
  const run = async (...args: string[]) => {
    const r = await cli(...args);
    return { ...r, out: JSON.parse(r.stdout) };
  };
  const ids = (r: { out: { data: { id: string }[] } }) => r.out.data.map((x) => x.id);

  test("an op learned from the page-2 request with --paging walks the list by nextPage, and verify catches a cursor the server ignores", async () => {
    for (const op of ["reviews", "stuck"]) {
      const add = await run(
        "add",
        "lists",
        op,
        "--from",
        `c${op}`,
        "--pick-request",
        "2",
        "--example",
        `after=${PAGE2}`,
        "--extract",
        "data.reviews.edges",
        "--pick",
        "id",
        "--paging",
        "after=data.reviews.pageInfo.nextPageToken",
      );
      assert.equal(add.code, 0, add.stdout);
      assert.deepEqual(add.out.paging, { param: "after", next: "data.reviews.pageInfo.nextPageToken" });
      assert.deepEqual(add.out.params, ["after:string"]);
    }
    // page 1 leaves the cursor out: the captured one (page 2's) is not sent
    const first = await run("call", "lists", "reviews");
    assert.deepEqual([ids(first), first.out.hasMore], [["r1", "r2", "r3"], true]);
    assert.equal(first.out.nextPage, PAGE2);
    const second = await run("call", "lists", "reviews", `after=${first.out.nextPage}`);
    assert.deepEqual(ids(second), ["r4", "r5", "r6"]);
    const last = await run("call", "lists", "reviews", `after=${second.out.nextPage}`);
    assert.deepEqual([ids(last), last.out.hasMore, "nextPage" in last.out], [["r7"], false, false]);

    const ops = await run("ops", "lists");
    assert.equal(ops.out.operations[0].pages, "by after: pass the result's nextPage");
    assert.match(ops.out.operations[0].params[0], /^after:string\?/);

    const verify = await run("verify", "lists");
    assert.deepEqual(
      verify.out.results.map((r: { op: string; case: string; outcome: string; got: string }) => [
        r.op,
        r.case,
        r.outcome,
        r.got,
      ]),
      [
        ["reviews", "example", "pass", "result"],
        ["reviews", "next page", "pass", "result"],
        ["stuck", "example", "pass", "result"],
        ["stuck", "next page", "fail", "page 1 again"],
      ],
    );
    const bad = await run(
      "add",
      "lists",
      "reviews",
      "--from",
      "creviews",
      "--pick-request",
      "2",
      "--example",
      `after=${PAGE2}`,
      "--paging",
      "page",
    );
    assert.match(bad.out.error, /--paging: paging param page is no param of it/);
  });

  test("a capture that loaded two pages of a list says how it pages, and add learns it from the flags it gives", async () => {
    const PATH = "meta.next_page~[?&]page=([^&#]*)";
    seed("cpackages", {
      url: `${fx.url}/packages?q=tokio`,
      exchanges: [
        await answered(1, "document", "/packages?q=tokio"),
        await answered(2, "fetch", "/api/packages?page=1&per_page=3&q=tokio"),
        await answered(3, "fetch", "/api/packages?page=2&per_page=3&q=tokio"),
      ],
    });
    const listed = await run("inspect", "cpackages");
    assert.deepEqual(listed.out.pages, [
      {
        requests: [2, 3],
        paging: { param: "page", next: PATH },
        flags: `--from cpackages --pick-request 3 --example 'page=2' --paging 'page=${PATH}'`,
      },
    ]);
    // learned from page 1 without --paging: add says the list pages, and how to learn it so
    const plain = await run(
      "add",
      ...[
        "pkgs",
        "first",
        "--from",
        "cpackages",
        "--pick-request",
        "2",
        "--example",
        "q=tokio",
        "--extract",
        "packages",
      ],
    );
    assert.match(
      plain.out.warnings.join("\n"),
      /requests 2 and 3 of capture cpackages are two pages of this list: to page it, add it again with --from cpackages --pick-request 3 --example 'page=2'/,
    );
    // page "2" is too short to be located by its value: the place paging found is used
    const add = await run(
      "add",
      ...[
        "pkgs",
        "search",
        "--from",
        "cpackages",
        "--pick-request",
        "3",
        "--example",
        "q=tokio",
        "--example",
        "page=2",
      ],
      ...["--extract", "packages", "--paging", `page=${PATH}`],
    );
    assert.equal(add.code, 0, add.stdout);
    assert.deepEqual([add.out.paging, add.out.params], [{ param: "page", next: PATH }, ["q:string", "page:string"]]);
    assert.doesNotMatch(add.stdout, /pagingstandin|the trigger has no \{page\}/);
    const names = (r: { out: { data: { name: string }[] } }) => r.out.data.map((x) => x.name);
    const first = await run("call", "pkgs", "search", "q=serde");
    assert.deepEqual(
      [names(first), first.out.nextPage, first.out.hasMore],
      [["serde-1", "serde-2", "serde-3"], "2", true],
    );
    const last = await run("call", "pkgs", "search", "q=serde", "page=3");
    assert.deepEqual([names(last), last.out.hasMore, "nextPage" in last.out], [["serde-7"], false, false]);
  });

  test("readback makes a write's call say applied when the read finds it, and accepted when it does not yet", async () => {
    assert.equal(
      (await run("add", "todo", "list", "--from", "ctodos", "--pick-request", "2", "--extract", "todos")).code,
      0,
    );
    const add = await run(
      "add",
      "todo",
      "add",
      "--from",
      "caddtodo",
      "--pick-request",
      "2",
      "--example",
      "title=buy milk",
      "--write",
    );
    assert.equal(add.code, 0, add.stdout);
    assert.deepEqual(add.out.params, ["title:string"]);

    assert.match((await run("readback", "todo", "add", "nope")).out.error, /readback op nope is no operation of todo/);
    assert.match((await run("readback", "todo", "add", "list")).out.error, /readback uses none of add's params/);
    assert.match((await run("readback", "todo", "add", "add", "--find", "title={title}")).out.error, /is a write/);
    const set = await run("readback", "todo", "add", "list", "--find", "title={title}");
    assert.equal(set.code, 0, set.stdout);
    assert.deepEqual(set.out.readback, { op: "list", args: {}, find: { field: "title", equals: "{title}" } });

    const posts = () => fx.calls.filter((c) => c.method === "POST" && c.path === "/api/todos").length;
    const before = posts();
    const applied = await run("call", "todo", "add", "title=pay rent", "--allow-writes");
    assert.deepEqual([applied.out.ok, applied.out.write], [true, "applied"], applied.stdout);
    assert.match(applied.out.reason, /read back with list: found it/);
    const later = await run("call", "todo", "add", "title=later today", "--allow-writes");
    assert.deepEqual([later.out.ok, later.out.write], [true, "accepted"], later.stdout);
    assert.match(later.out.reason, /not found, so it stays accepted: the site may not show it yet/);
    const dup = await run("call", "todo", "add", "title=pay rent", "--allow-writes");
    assert.deepEqual([dup.out.class, dup.out.write], ["duplicate", "not_sent"]);
    assert.equal(posts() - before, 2, "each write sent once, the readback only read");
    assert.equal((await run("ops", "todo")).out.operations[1].readback, "list");

    // as a pulled spec holds it, the readback carries the read: a re-learn of the write keeps it while it fits
    const file = join(HOME, "sites", "todo.json");
    const spec = parseSite(JSON.parse(readFileSync(file, "utf8")));
    const carried = embedReadback(spec, spec.operations[1]!);
    writeFileSync(file, JSON.stringify({ ...spec, operations: [spec.operations[0], carried] }));
    const again = await run(
      "add",
      "todo",
      "add",
      "--from",
      "caddtodo",
      "--pick-request",
      "2",
      "--example",
      "title=buy milk",
      "--write",
    );
    assert.equal(again.code, 0, again.stdout);
    const kept = parseSite(JSON.parse(readFileSync(file, "utf8"))).operations.find((o) => o.name === "add")!;
    assert.deepEqual(kept.readback, carried.readback);
    assert.equal((await run("ops", "todo")).out.operations[1].readback, "list");
  });
});

const noChrome = !browserAvailable() && "no Chromium browser installed";

describe("capture's next hint", { skip: noChrome }, () => {
  const capture = async (path: string, ...flags: string[]) =>
    JSON.parse((await cli("capture", `${fx.url}${path}`, ...flags)).stdout);
  const signInPage = /sign-in page.*api-anything login/;
  const learn = /\badd <site> <op> --from c/;
  const alsoForm = /sign-in form.*api-anything login/;

  test("'sign-in page' takes a login path and a sign-in form on it, asked for or redirected to", async () => {
    for (const path of ["/account", "/signin"]) {
      const { next } = await capture(path);
      assert.match(next, signInPage, path);
      assert.doesNotMatch(next, learn, path);
      assert.match(next, /api-anything inspect c\w+ \d+/, "the stop still says how to look at the page");
    }
    // a public page that merely lives under a login-like path is learned from like any other
    const docs = (await capture("/docs/login", "--example", "name=alice")).next;
    assert.match(docs, learn);
    assert.doesNotMatch(docs, /sign-in/);
  });

  test("example values that no candidate returned, on a page with a sign-in form, are a stronger caveat, not a stop", async () => {
    const { next } = await capture("/private", "--example", "name=alice");
    assert.match(next, learn);
    assert.match(next, /none of the example values.*sign-in form.*check the example values.*api-anything login/);
    assert.doesNotMatch(next, signInPage);
  });

  test("login wording with no sign-in form on the page adds nothing to the recommendation", async () => {
    const { next } = await capture("/notice", "--example", "name=zelda");
    assert.match(next, learn);
    assert.doesNotMatch(next, /sign-in/);
  });

  test("a sign-in form with nothing to say the data is missing is said beside the recommendation", async () => {
    const pages = [
      ["/private"], // a login page served in place, but no example to miss
      ["/card/alice"], // public data in the page's state JSON, under a login box
      ["/catalog"], // a public listing that sits inside the search form
      ["/community"], // a redirect, to a public page with a login box
      ["/forum/alice", "--example", "name=alice"], // the example is in a JSON request's answer, not in the page
    ];
    for (const [path, ...flags] of pages) {
      const { next } = await capture(path!, ...flags);
      assert.doesNotMatch(next, signInPage, path);
      assert.match(next, learn, path);
      assert.match(next, alsoForm, path);
    }
  });

  test("an HTTP error is a dead end only when the erroring page is itself the best candidate", async () => {
    const gone = (await capture("/no/such/page")).next;
    assert.match(gone, /404.*URL/);
    assert.doesNotMatch(gone, learn);
    // a static host's 404 fallback serving the app, which fetches the user's JSON
    const out = await capture("/app/alice", "--example", "name=alice");
    assert.equal(out.candidates[0].kind, "fetch");
    assert.match(out.next, learn);
    assert.doesNotMatch(out.next, /check the URL/);
    assert.equal(out.pageStatus, 404, "the document's status is reported on its own");
  });
});

describe("capture on a page with a reCAPTCHA frame from another site", {
  skip: !browserAvailable() && "no Chromium browser installed",
}, () => {
  let server: import("node:http").Server;
  after(() => {
    server?.closeAllConnections();
    server?.close();
  });
  test("is not reported as blocked: the frame's document is not the page", async () => {
    const { createServer } = await import("node:http");
    server = createServer((req, res) => {
      const u = new URL(req.url!, "http://x");
      const port = (server.address() as import("node:net").AddressInfo).port;
      if (u.pathname === "/p") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(
          `<iframe src="http://localhost:${port}/anchor"></iframe><script>fetch("/api/items?q="+new URLSearchParams(location.search).get("q"))</script>`,
        );
      }
      if (u.pathname === "/anchor") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end(
          '<div class="g-recaptcha"></div><script src="https://www.google.com/recaptcha/api.js"></script>',
        );
      }
      if (u.pathname === "/api/items") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ items: [{ name: u.searchParams.get("q") }] }));
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    const r = await cli("capture", `${base}/p?q=kittens`, "--example", "q=kittens");
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.blocked, undefined, r.stdout);
    assert.ok(
      out.candidates.some((c: { url: string }) => c.url.includes("/api/items")),
      r.stdout,
    );
  });
});

test("call fetches a shared site this machine lacks, marked as an agent's pull, before it calls", async () => {
  const { startRegistry, served } = await import("./fixture/registry.js");
  const { parseSite } = await import("../src/spec.js");
  const reg = await startRegistry();
  const home = mkdtempSync(join(tmpdir(), "api-anything-cli-pull-"));
  try {
    reg.sites.set(
      "shelf",
      served(
        parseSite({
          name: "shelf",
          baseUrl: "https://www.shelf.example.net",
          operations: [
            {
              name: "search",
              request: { method: "GET", url: "https://www.shelf.example.net/api/search?q=dune", headers: {} },
              slots: [{ param: "q", at: ["query:q"] }],
              params: [{ name: "q", example: "dune" }],
              trigger: { url: "https://www.shelf.example.net/search?q={q}" },
              match: { host: "www.shelf.example.net", path: "/api/search" },
              response: { extract: "hits" },
              readOnly: true,
            },
          ],
        }),
      ),
    );
    const r = await new Promise<{ code: number; stdout: string }>((resolve) =>
      execFile(
        process.execPath,
        ["--import", "tsx", CLI, "call", "shelf", "search", "q=kittens", "--dry"],
        { cwd: ROOT, env: { ...process.env, API_ANYTHING_HOME: home, API_ANYTHING_REGISTRY: reg.url } },
        (err, stdout) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout }),
      ),
    );
    const out = JSON.parse(r.stdout);
    assert.equal(out.pulled, "shelf", r.stdout);
    assert.equal(out.request.url, "https://www.shelf.example.net/api/search?q=kittens");
    const saved = JSON.parse(readFileSync(join(home, "registry", "shelf.json"), "utf8"));
    assert.equal(saved.shared.by, "agent");
  } finally {
    await reg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("call --dry refuses an unknown arg as the call itself does, instead of dropping it", async () => {
  const r = await cli("call", "hacker-news", "search", "query=sqlite", "typo=bad", "--dry");
  assert.equal(r.code, 1, r.stdout);
  assert.match(JSON.parse(r.stdout).error, /unknown arg typo; search takes query/);
});

test("call --dry redacts a credential in the filled request or supplied by the caller", async () => {
  const secret = ["sk_live", "drytoken1234567890"].join("_");
  const home = mkdtempSync(join(tmpdir(), "api-anything-cli-dry-"));
  try {
    mkdirSync(join(home, "sites"), { recursive: true });
    writeFileSync(
      join(home, "sites", "drysecret.json"),
      JSON.stringify({
        name: "drysecret",
        baseUrl: "https://example.com",
        operations: [
          {
            name: "search",
            readOnly: true,
            request: {
              method: "GET",
              url: "https://example.com/search?q=",
              headers: { "x-api-key": "" },
            },
            params: [
              { name: "q", type: "string", required: true },
              { name: "api_key", type: "string", default: secret },
            ],
            slots: [
              { param: "q", at: ["query:q"] },
              { param: "api_key", at: ["header:x-api-key"] },
            ],
            trigger: { url: "https://example.com/search" },
            response: { format: "json" },
          },
        ],
      }),
    );
    const r = await cliAt(home, "call", "drysecret", "search", "q=kittens", "--dry");
    assert.equal(r.code, 0, r.stdout);
    assert.doesNotMatch(r.stdout, new RegExp(secret));
    assert.match(r.stdout, /\[redacted\]|<x-api-key>/);
    const supplied = "some token with spaces";
    const specFile = join(home, "sites", "drysecret.json");
    const spec = JSON.parse(readFileSync(specFile, "utf8"));
    const op = spec.operations[0];
    op.request.headers = {};
    op.params = [{ name: "token", type: "string", required: true }];
    op.slots = [{ param: "token", at: ["query:q"] }];
    writeFileSync(specFile, JSON.stringify(spec));
    const alias = await cliAt(home, "call", "drysecret", "search", `token=${supplied}`, "--dry");
    assert.equal(alias.code, 0, alias.stderr);
    assert.equal(new URL(JSON.parse(alias.stdout).request.url).searchParams.get("q"), "[redacted]");
    op.params[0].pattern = "[a-z]+";
    writeFileSync(specFile, JSON.stringify(spec));
    const rejected = await cliAt(home, "call", "drysecret", "search", `token=${supplied}`, "--dry");
    assert.equal(rejected.code, 1, rejected.stdout);
    assert.doesNotMatch(rejected.stdout, new RegExp(supplied));
    assert.match(JSON.parse(rejected.stdout).error, /got "\[redacted\]"/);
    op.params = [{ name: "pin", type: "number", required: true }];
    op.slots = [{ param: "pin", at: ["query:q"] }];
    writeFileSync(specFile, JSON.stringify(spec));
    const pin = await cliAt(home, "call", "drysecret", "search", "--json", '{"pin":9137}', "--dry");
    assert.equal(pin.code, 0, pin.stdout);
    assert.equal(new URL(JSON.parse(pin.stdout).request.url).searchParams.get("q"), "[redacted]");
    op.request = {
      method: "POST",
      url: "https://example.com/search",
      headers: { "content-type": "application/json" },
      body: '{"q":"","keep":"plain"}',
    };
    op.params = [{ name: "password", type: "string", required: true }];
    op.slots = [{ param: "password", at: ["body", "json:/q"] }];
    writeFileSync(specFile, JSON.stringify(spec));
    const password = String.raw`word"with\slashes`;
    const escaped = await cliAt(home, "call", "drysecret", "search", "--json", JSON.stringify({ password }), "--dry");
    assert.equal(escaped.code, 0, escaped.stdout);
    assert.deepEqual(JSON.parse(JSON.parse(escaped.stdout).request.body), { q: "[redacted]", keep: "plain" });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("pull from a registry that can't be reached says to retry, not to re-learn the site", async () => {
  const home = mkdtempSync(join(tmpdir(), "api-anything-cli-pull-"));
  try {
    const r = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
      execFile(
        process.execPath,
        ["--import", "tsx", CLI, "pull", "goodreads"],
        { cwd: ROOT, env: { ...process.env, API_ANYTHING_HOME: home, API_ANYTHING_REGISTRY: "http://127.0.0.1:9" } },
        (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
      ),
    );
    assert.equal(r.code, 1, r.stdout);
    assert.match(JSON.parse(r.stdout).error, /could not be reached/);
    assert.match(r.stderr, /check the network/);
    assert.doesNotMatch(r.stderr, /capture and add/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("tier 2 for someone else's spec", { skip: !browserAvailable() && "no Chromium browser installed" }, () => {
  // what execute.ts asks of pageFetch for an unreviewed candidate (`bare`) and for a hop off public addresses
  const profileDir = mkdtempSync(join(tmpdir(), "api-anything-cli-tier2-"));
  after(async () => {
    const { closeBrowser } = await import("../src/browser.js");
    await closeBrowser();
    rmSync(profileDir, { recursive: true, force: true });
  });

  test("credentials omit sends none of the profile's cookies; the default sends them", async () => {
    const { pageFetch } = await import("../src/browser.js");
    // the fixture's HTML pages hand out the ct0 cookie
    await pageFetch({ origin: fx.url, url: `${fx.url}/`, method: "GET", headers: {}, profileDir });
    const sent = async (credentials?: "omit") => {
      await pageFetch({
        origin: fx.url,
        url: `${fx.url}/api/tier2-probe`,
        method: "GET",
        headers: {},
        profileDir,
        ...(credentials ? { credentials } : {}),
      });
      return fx.calls.filter((c) => c.path === "/api/tier2-probe").at(-1)?.headers.cookie;
    };
    assert.match(String(await sent()), /ct0=/);
    assert.equal(await sent("omit"), undefined);
  });

  test("an async redirect policy is awaited for each hop, and its refusal ends the fetch", async () => {
    const { pageFetch } = await import("../src/browser.js");
    const { RedirectRefused } = await import("../src/http.js");
    const asked: string[] = [];
    await assert.rejects(
      pageFetch({
        origin: fx.url,
        url: `${fx.url}/community`,
        method: "GET",
        headers: {},
        profileDir,
        redirect: async (_from, status, location) => {
          asked.push(`${status} ${location}`);
          await new Promise((r) => setTimeout(r, 10));
          throw new RedirectRefused("not following it: not public");
        },
      }),
      /not public/,
    );
    assert.equal(asked.length, 1);
    assert.match(asked[0]!, /^302 .*\/forum$/);
  });
});

describe("call: answers that are not what their status says", () => {
  before(() => {
    mkdirSync(join(HOME, "sites"), { recursive: true });
    writeFileSync(
      join(HOME, "sites", "verdicts.json"),
      JSON.stringify({
        name: "verdicts",
        baseUrl: fx.url,
        operations: [
          {
            name: "post",
            readOnly: false,
            trigger: { url: `${fx.url}/compose` },
            request: {
              method: "POST",
              url: `${fx.url}/api/refused`,
              headers: { "content-type": "application/json" },
              body: '{"title":"x"}',
            },
            slots: [{ param: "title", at: ["body", "json:/title"] }],
            params: [{ name: "title" }],
          },
          {
            name: "me",
            readOnly: true,
            learnedLoggedIn: true,
            trigger: { url: `${fx.url}/feed?v={v}` },
            request: { method: "GET", url: `${fx.url}/api/consented?v=alice`, headers: {} },
            slots: [{ param: "v", at: ["query:v"] }],
            params: [{ name: "v", example: "alice" }],
            response: { extract: "data" },
          },
        ],
      }),
    );
  });

  test("a write refused in its 200 answer fails, sent once", async () => {
    const before = fx.calls.filter((c) => c.path === "/api/refused").length;
    const r = await cli("call", "verdicts", "post", "title=", "--allow-writes", "--max-tier", "1");
    assert.equal(r.code, 1, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.class, "error", r.stdout);
    assert.match(out.reason, /refused the write \(userErrors is .*Title can't be blank/);
    assert.equal(fx.calls.filter((c) => c.path === "/api/refused").length, before + 1);
  });

  test("a signed-in read sent to a consent page names the page to finish, with no heal", async () => {
    const r = await cli("call", "verdicts", "me", "v=bob", "--max-tier", "1");
    assert.equal(r.code, 1, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.class, "error", r.stdout);
    assert.match(out.next, /open http:\/\/127\.0\.0\.1:\d+\/privacy\/consent\?\S+ in their browser.*login verdicts/);
    assert.equal(fx.calls.filter((c) => c.path.startsWith("/api/consented")).length, 1, "no second try, no heal");
  });
});

describe("verify unattended: scope, exit codes, and a write's preflight", () => {
  // its own home: --user lists the specs there, and nothing another describe learned
  const home = mkdtempSync(join(tmpdir(), "api-anything-verify-"));
  after(() => rmSync(home, { recursive: true, force: true }));
  const run = async (...args: string[]) => {
    const r = await cliAt(home, ...args);
    return { ...r, out: JSON.parse(r.stdout) };
  };
  type Row = { site: string; op: string; outcome?: string; preflight?: Record<string, unknown>; ok: boolean };
  const posts = () => fx.calls.filter((c) => c.method === "POST" && c.path === "/api/todos").length;

  before(async () => {
    mkdirSync(join(home, "sites"), { recursive: true });
    writeFileSync(
      join(home, "sites", "green.json"),
      JSON.stringify({
        name: "green",
        baseUrl: fx.url,
        operations: [
          {
            name: "getUser",
            readOnly: true,
            trigger: { url: `${fx.url}/spa/{name}` },
            match: { method: "GET", path: "/api/spa/user" },
            request: { method: "GET", url: `${fx.url}/api/spa/user?name=alice`, headers: {} },
            slots: [{ param: "name", at: ["query:name"] }],
            params: [{ name: "name", example: "alice" }],
          },
          {
            name: "addTodo",
            readOnly: false,
            learnedLoggedIn: true,
            trigger: { url: `${fx.url}/todos` },
            match: { method: "POST", path: "/api/todos" },
            request: {
              method: "POST",
              url: `${fx.url}/api/todos`,
              headers: { "content-type": "application/json" },
              body: '{"title":"buy milk"}',
            },
            slots: [{ param: "title", at: ["body", "json:/title"] }],
            params: [{ name: "title", example: "buy milk" }],
            readback: { op: "getUser", args: {} },
          },
        ],
      }),
    );
    writeFileSync(
      join(home, "sites", "limited.json"),
      JSON.stringify({
        name: "limited",
        baseUrl: fx.url,
        operations: [
          {
            name: "feed",
            readOnly: true,
            trigger: { url: `${fx.url}/limited` },
            match: { method: "GET", path: "/api/limited" },
            request: { method: "GET", url: `${fx.url}/api/limited`, headers: {} },
            response: { extract: "data" },
          },
        ],
      }),
    );
    // the fixture's /api/limited answers 429 from its third hit on
    for (let i = 0; i < 3; i++) await fetch(`${fx.url}/api/limited`);
  });

  test("several sites at once; a rate limit alone exits 2, and a write is preflighted, never sent", async () => {
    const sent = posts();
    const r = await run("verify", "green", "limited");
    assert.equal(r.code, 2, r.stdout);
    assert.equal(r.out.ok, false);
    assert.deepEqual(r.out.counts, { pass: 1, fail: 0, inconclusive: 1, skipped: 0, preflight: 1 });
    assert.match(r.stderr, /an inconclusive case tested nothing/);
    const rows: Row[] = r.out.results;
    assert.deepEqual(
      rows.map((x) => [x.site, x.op, x.outcome ?? (x.preflight ? "preflight" : "?"), x.ok]),
      [
        ["green", "getUser", "pass", true],
        ["green", "addTodo", "preflight", false],
        ["limited", "feed", "inconclusive", false],
      ],
    );
    const p = rows[1]!.preflight!;
    assert.equal(p.builds, true);
    assert.equal(p.learnedLoggedIn, true);
    assert.equal(p.loggedIn, false);
    assert.deepEqual(p.readback, { op: "getUser", outcome: "pass" });
    assert.equal(p.unconfirmed, 0);
    assert.match(String(p.next), /api-anything login green/);
    assert.equal(posts(), sent, "the write was not sent");
    assert.deepEqual(r.out.newlyFailing, []);
    assert.deepEqual(r.out.recovered, []);
    assert.deepEqual(r.out.failingSince, {});
    // the limit's cool-down keeps the second site inconclusive: --strict makes that exit 1
    const strict = await run("verify", "green", "limited", "--strict");
    assert.equal(strict.code, 1, strict.stdout);
  });

  test("--user verifies the user's own specs and takes no names; a preflight sets the exit code only under --strict", async () => {
    const refused = await run("verify", "--user", "green");
    assert.equal(refused.code, 1);
    assert.match(refused.out.error, /--user takes no site names/);

    const user = await run("verify", "--user");
    assert.deepEqual([...new Set((user.out.results as Row[]).map((x) => x.site))].sort(), ["green", "limited"]);

    const soft = await run("verify", "green");
    assert.equal(soft.code, 0, soft.stdout);
    assert.equal(soft.out.ok, true);
    const strict = await run("verify", "green", "--strict");
    assert.equal(strict.code, 1, strict.stdout);
    assert.equal(strict.out.ok, false);
    assert.match(strict.stderr, /a write's preflight found something a call would need first/);
  });

  test("a failing case exits 1 and is newly failing once; the next run says since when", async () => {
    const check = await run("check", "green", "getUser", "name=bob", "--expect", "empty");
    assert.equal(check.code, 0, check.stdout);
    const first = await run("verify", "green");
    assert.equal(first.code, 1, first.stdout);
    assert.deepEqual(first.out.newlyFailing, ["green/getUser"]);
    const since = first.out.failingSince["green/getUser"];
    assert.ok(since, first.stdout);
    assert.match(first.stderr, /a failing case is a broken op or a wrong check/);

    const again = await run("verify", "green");
    assert.equal(again.code, 1);
    assert.deepEqual(again.out.newlyFailing, []);
    assert.equal(again.out.failingSince["green/getUser"], since);
    const failing = (again.out.results as (Row & { case?: string; since?: string })[]).find(
      (x) => x.outcome === "fail",
    )!;
    assert.equal(failing.case, "check 1");
    assert.equal(failing.since, since);

    // the check corrected: the op recovered, and the exit code says so
    const fixed = await run("check", "green", "getUser", "name=bob", "--expect", "result");
    assert.equal(fixed.out.replaced, true);
    const after = await run("verify", "green");
    assert.equal(after.code, 0, after.stdout);
    assert.deepEqual(after.out.recovered, ["green/getUser"]);
    assert.deepEqual(after.out.failingSince, {});
  });
});
