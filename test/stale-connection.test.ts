/** A kept connection the site has closed: a read asks once more, a write never does. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { call } from "../src/execute.js";
import { parseSite } from "../src/spec.js";
import { saveSite } from "../src/store.js";

const home = mkdtempSync(join(tmpdir(), "aa-stale-"));
process.env.API_ANYTHING_HOME = home;
process.env.API_ANYTHING_LOCAL_ONLY = "1";
let server: Server;
/** what came, as "<connection>:<method>" */
let got: string[] = [];
/** how many requests a connection answers before the next one on it is met with a reset */
let answers = 1;
const opts = { maxTier: 1 as const, minIntervalMs: 0 };

before(async () => {
  let connections = 0;
  server = createServer((socket) => {
    const id = ++connections;
    let n = 0;
    socket.on("error", () => {});
    socket.on("data", (d) => {
      got.push(`${id}:${String(d).split(" ")[0]}`);
      if (++n > answers) return void socket.resetAndDestroy();
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 14\r\n\r\n{"items":[{}]}');
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const op = (name: string, method: string) => ({
    name,
    readOnly: method === "GET",
    request: { method, url: `${base}/${name}`, ...(method === "POST" ? { body: "x=1" } : {}) },
    trigger: { url: base },
    response: { format: "json", extract: "items" },
  });
  saveSite(parseSite({ name: "stale", baseUrl: base, operations: [op("list", "GET"), op("save", "POST")] }));
});
after(() => {
  server.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  got = [];
});

test("a read on a connection the site has closed is asked again on a new one, and answers", async () => {
  answers = 1;
  assert.equal((await call("stale", "list", {}, opts)).ok, true);
  await new Promise((done) => setTimeout(done, 100)); // the connection is free for the next request a moment later
  const r = await call("stale", "list", {}, opts);
  assert.equal(r.ok, true, JSON.stringify(r));
  const [first] = got[0]!.split(":");
  assert.deepEqual([got.length, got[1]], [3, `${first}:GET`], "the second went over the kept connection first");
  assert.notEqual(got[2]!.split(":")[0], first);
});

test("once more, not on and on: a site that resets every connection is told so", async () => {
  answers = 0;
  const r = await call("stale", "list", {}, opts);
  assert.equal(r.class, "error");
  assert.match(r.reason ?? "", /the connection was reset/);
  assert.equal(got.length, 2);
});

test("a write is not", async () => {
  answers = 0;
  const r = await call("stale", "save", {}, { ...opts, allowWrites: true });
  assert.equal(r.ok, false);
  assert.equal(r.write, "may_have_applied");
  assert.deepEqual(
    got.map((g) => g.split(":")[1]),
    ["POST"],
  );
});
