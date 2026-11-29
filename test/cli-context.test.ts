/** The CLI's context hint must stay site-only when a small budget leaves one operation visible. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "api-anything-cli-context-"));
const root = fileURLToPath(new URL("..", import.meta.url));
after(() => rmSync(home, { recursive: true, force: true }));

const shape = { averageRating: "number", publicationYear: "number", authorName: "string" };
mkdirSync(join(home, "sites"), { recursive: true });
writeFileSync(
  join(home, "sites", "library.json"),
  JSON.stringify({
    name: "library",
    baseUrl: "https://library.example",
    operations: [
      {
        name: "searchBooks",
        readOnly: true,
        request: { method: "GET", url: "https://library.example/books" },
        trigger: { url: "https://library.example/" },
        params: [{ name: "queryText", required: true }],
        response: { format: "json", shape },
      },
      {
        name: "getBook",
        readOnly: true,
        request: { method: "GET", url: "https://library.example/book" },
        trigger: { url: "https://library.example/" },
        response: { format: "json", shape },
      },
    ],
  }),
);

const run = (...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve) =>
    execFile(
      process.execPath,
      ["--import", "tsx", join(root, "src", "cli.ts"), ...args],
      { cwd: root, env: { ...process.env, API_ANYTHING_HOME: home } },
      (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );

test("context stays site-only when the budget trims its operations", async () => {
  const r = await run("context", "library", "--budget", "200");
  assert.equal(r.code, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.equal(got.sites[0]?.site, "library");
  assert.equal(got.sites[0]?.ops.length, 1, JSON.stringify(got.sites[0]));
  assert.ok((got.sites[0]?.opCount ?? 0) > 1, JSON.stringify(got.sites[0]));
  assert.equal(got.sites[0]?.namedOpCount, 0);
  assert.match(got.next, /api-anything ops library/);
  assert.doesNotMatch(got.next, /call_operation/);
});
