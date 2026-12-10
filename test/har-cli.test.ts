import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "src", "cli.ts");
const HOME = mkdtempSync(join(tmpdir(), "api-anything-har-cli-"));

after(() => rmSync(HOME, { recursive: true, force: true }));

function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, API_ANYTHING_HOME: HOME };
  return new Promise((resolve) =>
    execFile(process.execPath, ["--import", "tsx", CLI, ...args], { cwd: ROOT, env }, (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

const request = (method: string, url: string, extra: Record<string, unknown> = {}) => ({
  method,
  url,
  headers: [],
  ...extra,
});

const answer = (contentType: string, text: string) => ({
  status: 200,
  headers: [{ name: "Content-Type", value: contentType }],
  content: { mimeType: contentType, text },
});

function writeHar(name: string, entries: unknown[]): string {
  const file = join(HOME, name);
  writeFileSync(file, JSON.stringify({ log: { version: "1.2", entries } }));
  return file;
}

test("add --har learns a read from saved traffic, with no browser", async () => {
  const file = writeHar("search.har", [
    {
      _resourceType: "document",
      request: request("GET", "https://har.example/search?q=alice"),
      response: answer("text/html", "<html>search</html>"),
    },
    {
      _resourceType: "xhr",
      request: request("GET", "https://har.example/api/users?q=alice"),
      response: answer("application/json", JSON.stringify({ users: [{ name: "alice" }, { name: "bob" }] })),
    },
  ]);

  const r = await cli(
    "add",
    "har-site",
    "search",
    "--har",
    file,
    "--example",
    "q=alice",
    "--pick-request",
    "2",
    "--extract",
    "users",
    "--pick",
    "name",
  );
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.site, "har-site");
  assert.equal(out.op, "search");
  assert.deepEqual(out.params, ["q:string"]);
  assert.equal(out.readOnly, true);
  assert.deepEqual(out.preview, { count: 2, first: { name: "alice" } });

  const saved = JSON.parse(readFileSync(join(HOME, "sites", "har-site.json"), "utf8"));
  assert.equal(saved.baseUrl, "https://har.example");
  const op = saved.operations.find((o: { name: string }) => o.name === "search");
  assert.ok(op);
  assert.equal(op.request.url, "https://har.example/api/users?q=alice");
  assert.deepEqual(op.slots, [{ param: "q", at: ["query:q"] }]);
  assert.deepEqual(
    op.params.map((p: { name: string; example: string }) => [p.name, p.example]),
    [["q", "alice"]],
  );
});

test("add --har cannot save a mutating request as a read", async () => {
  const file = writeHar("write.har", [
    {
      _resourceType: "xhr",
      request: request("DELETE", "https://har.example/api/users?id=alice"),
      response: answer("application/json", '{"ok":true}'),
    },
  ]);
  const r = await cli(
    "add",
    "har-write",
    "remove",
    "--har",
    file,
    "--trigger",
    "https://har.example/",
    "--example",
    "id=alice",
    "--pick-request",
    "1",
  );
  assert.equal(r.code, 1);
  assert.match(JSON.parse(r.stdout).error, /is not a read: a DELETE that is not a GraphQL query may change something/);
  assert.equal(existsSync(join(HOME, "sites", "har-write.json")), false);
});

test("add --har save errors and warnings do not quote captured response bodies", async () => {
  const secret = "body-detail-for-redaction-check";
  for (const [status, body, kind] of [
    [503, secret, "error"],
    [200, JSON.stringify({ errors: [{ message: secret }] }), "error"],
  ] as const) {
    const file = writeHar(`privacy-${status}.har`, [
      {
        _resourceType: "xhr",
        request: request("GET", "https://har.example/api/users?id=alice"),
        response: { ...answer("application/json", body), status },
      },
    ]);
    const r = await cli(
      "add",
      `har-privacy-${status}`,
      "lookup",
      "--har",
      file,
      "--trigger",
      "https://har.example/",
      "--example",
      "id=alice",
      "--pick-request",
      "1",
    );
    assert.equal(r.code, status === 503 ? 1 : 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`captured response (?:is|this op says) ${kind}`));
    assert.ok(!(r.stdout + r.stderr).includes(secret));
  }
});

test("add --har refuses a file that is not a HAR, naming the file", async () => {
  const file = join(HOME, "broken.har");
  writeFileSync(file, "not json");
  const r = await cli("add", "har-site", "search", "--har", file, "--example", "q=alice");
  assert.equal(r.code, 1);
  assert.match(JSON.parse(r.stdout).error, /broken\.har is not JSON: a HAR file is the JSON a browser exports/);
  assert.match(r.stderr, /^next: export it as HAR, then retry/m);
});

test("add --har explains that request ids follow HAR entry order", async () => {
  const file = writeHar("ids.har", [
    {
      _resourceType: "document",
      request: request("GET", "https://har.example/search?q=alice"),
      response: answer("text/html", "<html>search</html>"),
    },
    {
      _resourceType: "xhr",
      request: request("GET", "https://har.example/api/users?q=alice"),
      response: answer("application/json", JSON.stringify({ users: [{ name: "alice" }] })),
    },
  ]);
  const r = await cli("add", "ids-site", "search", "--har", file, "--example", "q=alice", "--pick-request", "1.5");
  assert.equal(r.code, 1);
  assert.match(JSON.parse(r.stdout).error, /--pick-request 1\.5: not a request id/);
  assert.match(r.stderr, /^next: --pick-request counts HAR entries from 1, in file order/m);
});
