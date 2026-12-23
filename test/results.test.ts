import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { call } from "../src/execute.js";
import { createServer } from "../src/mcp.js";
import {
  getResult,
  MAX_RESULT_CHARS,
  RESULT_BYTES,
  RESULT_LIMIT,
  RESULT_TTL_MS,
  type ResultCursor,
  resultView,
} from "../src/results.js";
import { isSealedText, type KeyStore, onPlaintext, sealing, setKeyStore } from "../src/seal.js";
import { parseSite } from "../src/spec.js";
import { saveSite } from "../src/store.js";
import { type Fixture, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "aa-results-"));
process.env.API_ANYTHING_HOME = HOME;
// these tests read the store as the home with no key writes it, and set a key where they seal
delete process.env.API_ANYTHING_KEY;
let fx: Fixture;
const opts = { maxTier: 1 as const, minIntervalMs: 0 };
before(async () => {
  fx = await startFixture();
  saveSite(
    parseSite({
      name: "result-fixture",
      baseUrl: fx.url,
      operations: [
        {
          name: "list",
          readOnly: true,
          request: { method: "GET", url: `${fx.url}/api/result-list?after=` },
          slots: [{ param: "after", at: ["query:after"] }],
          params: [{ name: "after", required: false }],
          trigger: { url: `${fx.url}/` },
          response: { format: "json", extract: "items" },
          paging: { param: "after", next: "next" },
        },
      ],
    }),
  );
});
const keptFile = (home: string, id: string) => join(home, "results", `${id}.json`);
/** The names of the store's files. */
const keptIn = (home: string) => (existsSync(join(home, "results")) ? readdirSync(join(home, "results")).sort() : []);
const storeSize = (home: string) =>
  keptIn(home).reduce((sum, name) => sum + statSync(join(home, "results", name)).size, 0);
const memoryStore = (): KeyStore => {
  let held: Buffer | undefined;
  return {
    name: "memory",
    get: () => held,
    put: (k) => {
      held ??= k;
    },
  };
};
beforeEach(() => {
  fx.calls.length = 0;
  rmSync(join(HOME, "results"), { recursive: true, force: true });
});
after(async () => {
  await fx.close();
  rmSync(HOME, { recursive: true, force: true });
});

test("a cut fixture page is fully retrievable in order without another request; site cursor stays unchanged", async () => {
  const r = await call("result-fixture", "list", {}, opts);
  assert.equal(r.ok, true);
  assert.equal(r.nextPage, "page2");
  assert.equal(r.hasMore, true);
  assert.ok(r.resultId);
  assert.ok(r.more);
  assert.match(r.truncated!, /get_result/);
  // the cut as counts names the kept answer, so no caller needs the sentence
  assert.equal(r.truncation?.resultId, r.resultId);
  assert.ok(r.truncation!.shownItems! > 0 && r.truncation!.shownItems! < r.truncation!.totalItems!);
  assert.equal(r.truncation!.shownChars, JSON.stringify(r.data).length);
  assert.equal(r.truncation!.capChars, 20_000);
  const items = [...(r.data as { id: number }[])];
  let more: ResultCursor | undefined = r.more;
  while (more) {
    const next = getResult(more.resultId, more);
    assert.equal(next.ok, true);
    if (!next.ok) return;
    items.push(...(next.data as { id: number }[]));
    more = next.more;
  }
  assert.deepEqual(
    items.map((item) => item.id),
    Array.from({ length: 30 }, (_, i) => i + 1),
  );
  assert.equal(fx.calls.length, 1);
  const last = await call(
    "result-fixture",
    "list",
    { after: r.nextPage },
    {
      ...opts,
      view: { fields: ["id"], maxChars: 2000 },
    },
  );
  assert.equal(last.hasMore, false);
  assert.equal(last.nextPage, undefined);
  assert.equal((last.data as { id: number }[])[0]!.id, 31);
  assert.equal(fx.calls.length, 2);
});

test("a call-only cut page keeps its nextPage warning but names no local continuation", async () => {
  const r = await call("result-fixture", "list", {}, { ...opts, callOnly: true });
  assert.equal(r.ok, true);
  assert.equal(r.nextPage, "page2");
  assert.equal(r.resultId, undefined);
  assert.equal(r.more, undefined);
  assert.match(r.truncated!, /nextPage starts after the last item of this page, cut or not$/);
  assert.doesNotMatch(r.truncated!, /get_result|maxChars|more stays/);
  assert.deepEqual(keptIn(HOME), []);
});

test("call views project extracted items with renamed paths, leave the spec untouched, and validate before sending", async () => {
  const spec = readFileSync(join(HOME, "sites", "result-fixture.json"), "utf8");
  const r = await call(
    "result-fixture",
    "list",
    {},
    {
      ...opts,
      view: { fields: ["id", "name=details.label"], maxChars: 2000 },
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.truncated, undefined);
  assert.deepEqual((r.data as unknown[])[0], { id: 1, name: "Label 1" });
  assert.equal(readFileSync(join(HOME, "sites", "result-fixture.json"), "utf8"), spec);
  for (const view of [
    { maxChars: 0 },
    { maxChars: MAX_RESULT_CHARS + 1 },
    { fields: [] },
    { fields: ["bad=x~["] },
    { fields: ["x~^(a+)+$"] },
    { fields: ["x~^(a|aa)+$"] },
    { fields: ['bad=details["\\q"]'] },
  ]) {
    const bad = await call("result-fixture", "list", {}, { ...opts, view });
    assert.equal(bad.class, "input");
  }
  assert.equal(fx.calls.length, 1);
});

test("a write's view never hides the field its readback checks or changes its send count", async () => {
  saveSite(
    parseSite({
      name: "write-result-fixture",
      baseUrl: fx.url,
      operations: [
        {
          name: "add",
          readOnly: false,
          request: {
            method: "POST",
            url: `${fx.url}/api/todos`,
            headers: { "content-type": "application/json" },
            body: '{"title":"fixture title"}',
          },
          slots: [{ param: "title", at: ["body", "json:/title"] }],
          params: [{ name: "title" }],
          trigger: { url: `${fx.url}/` },
          readback: { op: "list", find: { field: "title", equals: "{title}" } },
        },
        {
          name: "list",
          readOnly: true,
          request: { method: "GET", url: `${fx.url}/api/todos` },
          trigger: { url: `${fx.url}/` },
          response: { format: "json", extract: "todos" },
        },
      ],
    }),
  );
  const r = await call(
    "write-result-fixture",
    "add",
    { title: "readback title" },
    {
      ...opts,
      allowWrites: true,
      view: { fields: ["id"], maxChars: 256 },
    },
  );
  assert.equal(r.write, "applied", JSON.stringify(r));
  assert.match(r.reason!, /read back with list: found it/);
  assert.equal(fx.calls.filter((c) => c.method === "POST").length, 1);
});

test("views cannot turn a classified failure into success, and a broken result store cannot fail a successful call", async () => {
  const failed = await call(
    "result-fixture",
    "list",
    {},
    {
      ...opts,
      view: { fields: ["id"] },
      fetchImpl: async () =>
        new Response('{"error":"service unavailable"}', {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
    },
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.resultId, undefined);
  assert.equal(failed.more, undefined);
  assert.deepEqual(keptIn(HOME), []);
  // a store that is not a folder cannot be written: the call still answers, and says what it lost
  rmSync(join(HOME, "results"), { recursive: true, force: true });
  writeFileSync(join(HOME, "results"), "");
  try {
    const r = await call("result-fixture", "list", {}, opts);
    assert.equal(r.ok, true);
    assert.equal(r.resultId, undefined);
    assert.equal(r.more, undefined);
    assert.match(r.truncated!, /local retention failed/);
  } finally {
    rmSync(join(HOME, "results"));
  }
  const kept = await call("result-fixture", "list", {}, opts);
  assert.equal(kept.ok, true);
  assert.ok(kept.resultId);
  // a damaged answer is one gone, and none of its text is repeated
  writeFileSync(keptFile(HOME, kept.resultId), "corrupt private store", { mode: 0o600 });
  assert.deepEqual(getResult(kept.resultId), {
    ok: false,
    class: "input",
    reason: "result not found, expired, or evicted",
  });
});

test("retained answers can be reprojected, including fields omitted by the initial view", async () => {
  const r = await call(
    "result-fixture",
    "list",
    {},
    {
      ...opts,
      view: { fields: ["id", "body"], maxChars: 4000 },
    },
  );
  assert.ok(r.resultId);
  const next = getResult(r.resultId, { fields: ["id", "label=details.label"], maxChars: 2000 });
  assert.equal(next.ok, true);
  if (!next.ok) return;
  assert.deepEqual((next.data as unknown[])[29], { id: 30, label: "Label 30" });
  assert.equal(next.more, undefined);
  assert.equal(fx.calls.length, 1);
  const absent = getResult(r.resultId, { fields: ["missing"] });
  assert.equal(absent.ok, true);
  if (absent.ok)
    assert.deepEqual(
      absent.data,
      Array.from({ length: 30 }, () => ({})),
    );
  for (const name of ["heals.jsonl", "writes.json", "reports.json"]) {
    if (existsSync(join(HOME, name))) assert.doesNotMatch(readFileSync(join(HOME, name), "utf8"), /Long fixture text/);
  }
});

test("private retained answers expire without extending their TTL, and the oldest are evicted at the count bound", () => {
  const t = Date.now();
  const value = Array.from({ length: 20 }, (_, id) => ({ id, body: "private answer ".repeat(30) }));
  const first = resultView(value, { maxChars: 256 }, t);
  assert.ok(first.resultId);
  if (process.platform !== "win32") {
    assert.equal(statSync(HOME).mode & 0o777, 0o700);
    assert.equal(statSync(join(HOME, "results")).mode & 0o777, 0o700);
    assert.equal(statSync(keptFile(HOME, first.resultId)).mode & 0o777, 0o600);
  }
  assert.equal(getResult(first.resultId, {}, t + RESULT_TTL_MS - 1).ok, true);
  assert.equal(getResult(first.resultId, {}, t + RESULT_TTL_MS).ok, false);
  assert.deepEqual(keptIn(HOME), []);
  const ids = Array.from({ length: RESULT_LIMIT + 1 }, () => resultView(value, { maxChars: 256 }, t).resultId!);
  assert.equal(getResult(ids[0]!, {}, t).ok, false);
  assert.equal(getResult(ids[1]!, {}, t).ok, true);
  assert.deepEqual(
    keptIn(HOME),
    ids
      .slice(1)
      .map((id) => `${id}.json`)
      .sort(),
  );
  assert.equal(ids.length - 1, RESULT_LIMIT);
  assert.equal(getResult("../sites/result-fixture").ok, false);
  assert.equal(getResult(ids[1]!, { offset: -1 }).ok, false);
  assert.equal(getResult(ids[1]!, { offset: 0.5 }).ok, false);
});

test("a home that seals keeps cut answers sealed: ones kept before it had a key are sealed in place, and a key error keeps none", () => {
  const home = mkdtempSync(join(tmpdir(), "aa-results-sealed-"));
  const SECRET = "signed-in-answer-row-0123456789";
  const value = Array.from({ length: 20 }, (_, id) => ({ id, body: `${SECRET} `.repeat(30) }));
  const told: string[] = [];
  const raw = (id: string) => readFileSync(keptFile(home, id), "utf8");
  process.env.API_ANYTHING_HOME = home;
  try {
    // a home with no key store that never sealed: 0600 plaintext, as its sessions are, and no warning for it
    const t = Date.now();
    setKeyStore(null);
    onPlaintext((why) => told.push(why));
    const early = [resultView(value, { maxChars: 256 }, t), resultView(value, { maxChars: 256 }, t)].map(
      (r) => r.resultId!,
    );
    for (const id of early) {
      assert.deepEqual(JSON.parse(raw(id)).data, value);
      if (process.platform !== "win32") assert.equal(statSync(keptFile(home, id)).mode & 0o777, 0o600);
    }
    assert.deepEqual(told, []);

    // it gets a key: a call whose answer is not cut seals what is there, and it is still read
    const memory = memoryStore();
    setKeyStore(memory);
    assert.deepEqual(resultView([1], {}, t), { data: [1] });
    for (const id of early) {
      assert.ok(isSealedText(raw(id)) && !raw(id).includes(SECRET), "a plaintext answer is sealed in place");
      if (process.platform !== "win32") assert.equal(statSync(keptFile(home, id)).mode & 0o777, 0o600);
      assert.equal(getResult(id, {}, t).ok, true);
    }
    const first = resultView(value, { maxChars: 256 }, t).resultId!;
    assert.ok(isSealedText(raw(first)) && !raw(first).includes(SECRET));
    if (process.platform !== "win32") assert.equal(statSync(keptFile(home, first)).mode & 0o777, 0o600);
    assert.equal(getResult(first, { maxChars: 256 }, t).ok, true);
    // each file is bound to its id: one answer's file cannot be read as another's
    writeFileSync(keptFile(home, early[0]!), raw(first));
    assert.equal(getResult(early[0]!, {}, t).ok, false);

    // the key store fails: the answer is not kept, in plaintext or otherwise, and the call says so
    const before = keptIn(home);
    setKeyStore({
      name: "flaky",
      get() {
        throw new Error("locked keychain");
      },
      put() {},
    });
    const lost = resultView(value, { maxChars: 256 }, t);
    assert.equal(lost.resultId, undefined);
    assert.match(lost.truncated ?? "", /local retention failed; the full answer is not available/);
    assert.deepEqual(keptIn(home), before);
    assert.deepEqual(getResult(first, {}, t), {
      ok: false,
      class: "error",
      reason: "could not read the local result store",
    });
  } finally {
    process.env.API_ANYTHING_HOME = HOME;
    setKeyStore(undefined);
    onPlaintext(() => {});
    rmSync(home, { recursive: true, force: true });
  }
});

test("keeping or reading an answer opens and rewrites no other one", () => {
  const value = Array.from({ length: 20 }, (_, id) => ({ id, body: "row ".repeat(30) }));
  const t = Date.now();
  const other = resultView(value, { maxChars: 256 }, t).resultId!;
  // whatever is in it: another answer's file that could not even be parsed is left as it is
  writeFileSync(keptFile(HOME, other), "not an answer", { mode: 0o600 });
  const mine = resultView(value, { maxChars: 256 }, t).resultId!;
  assert.equal(getResult(mine, {}, t).ok, true);
  assert.equal(readFileSync(keptFile(HOME, other), "utf8"), "not an answer");
  assert.deepEqual(getResult(other, {}, t), {
    ok: false,
    class: "input",
    reason: "result not found, expired, or evicted",
  });
});

test("the one file earlier versions kept every answer in is removed, by a call that keeps nothing too", () => {
  const old = join(HOME, "results.json");
  writeFileSync(old, "[]", { mode: 0o600 });
  assert.deepEqual(resultView([1]), { data: [1] });
  assert.equal(existsSync(old), false);
});

test("a call that keeps nothing removes what expired, a crashed write's file too, and opens no fresh answer", () => {
  const value = Array.from({ length: 20 }, (_, id) => ({ id, body: "row ".repeat(30) }));
  const t = Date.now();
  const ids = [0, 1].map((i) => resultView(value, { maxChars: 256 }, t + i * 60_000).resultId!);
  const crashed = `${keptFile(HOME, ids[0]!)}.4242.tmp`;
  writeFileSync(crashed, "half an answer", { mode: 0o600 });
  utimesSync(crashed, new Date(t), new Date(t));
  assert.deepEqual(resultView([1], {}, t + RESULT_TTL_MS - 1), { data: [1] });
  assert.equal(keptIn(HOME).length, 3);
  assert.deepEqual(resultView([1], {}, t + RESULT_TTL_MS + 1), { data: [1] });
  assert.deepEqual(keptIn(HOME), [`${ids[1]}.json`]);
});

test("a file in the folder that is not the store's own is left alone, however old", () => {
  mkdirSync(join(HOME, "results"), { recursive: true });
  const mine = ["notes.txt", "export.json"].map((f) => join(HOME, "results", f));
  try {
    for (const f of mine) {
      writeFileSync(f, "[1]");
      utimesSync(f, new Date(0), new Date(0));
    }
    assert.deepEqual(resultView([1]), { data: [1] });
    const value = Array.from({ length: 20 }, (_, id) => ({ id, body: "row ".repeat(30) }));
    assert.ok(resultView(value, { maxChars: 256 }).resultId);
    assert.deepEqual(
      mine.map((f) => readFileSync(f, "utf8")),
      ["[1]", "[1]"],
    );
  } finally {
    for (const f of mine) rmSync(f, { force: true });
  }
});

test("a call that keeps nothing never asks the key store about sealed answers, expired ones included", () => {
  const home = mkdtempSync(join(tmpdir(), "aa-results-tidy-"));
  let asked = 0;
  process.env.API_ANYTHING_HOME = home;
  const value = Array.from({ length: 20 }, (_, id) => ({ id, body: "row ".repeat(30) }));
  try {
    setKeyStore(memoryStore());
    const t = Date.now();
    const id = resultView(value, { maxChars: 256 }, t).resultId!;
    assert.ok(isSealedText(readFileSync(keptFile(home, id), "utf8")));
    // a failure is never cached, so every question would reach this store
    setKeyStore({
      name: "refusing",
      get() {
        asked++;
        throw new Error("locked keychain");
      },
      put() {},
    });
    assert.deepEqual(resultView([1], {}, t), { data: [1] });
    assert.deepEqual(keptIn(home), [`${id}.json`]);
    assert.deepEqual(resultView([1], {}, t + RESULT_TTL_MS + 1), { data: [1] });
    assert.deepEqual(keptIn(home), []);
    assert.equal(asked, 0);
  } finally {
    process.env.API_ANYTHING_HOME = HOME;
    setKeyStore(undefined);
    rmSync(home, { recursive: true, force: true });
  }
});
test("a JSON fragment of a long answer is the same as one cut from all of it", () => {
  const value = Array.from({ length: 400 }, (_, id) => ({ id, text: `quote " and \\ backslash ${id}` }));
  const r = resultView(value, { maxChars: 256 });
  assert.ok(r.resultId);
  let json = "";
  let more: ResultCursor | undefined = { resultId: r.resultId!, offset: 0, format: "json", maxChars: 300 };
  let fragments = 0;
  while (more) {
    const next = getResult(more.resultId, more);
    assert.equal(next.ok, true);
    if (!next.ok) return;
    assert.ok(JSON.stringify(next.data).length <= 300);
    json += next.data as string;
    more = next.more;
    fragments++;
  }
  assert.ok(fragments > 10);
  assert.deepEqual(JSON.parse(json), value);
});

test("an answer that cannot be opened is gone, and stops no new one: another key's, a damaged one", () => {
  const home = mkdtempSync(join(tmpdir(), "aa-results-rekey-"));
  const SECRET = "signed-in-answer-row-0123456789";
  const value = Array.from({ length: 20 }, (_, id) => ({ id, body: `${SECRET} `.repeat(30) }));
  const gone = { ok: false, class: "input", reason: "result not found, expired, or evicted" };
  const passphrase = process.env.API_ANYTHING_KEY;
  process.env.API_ANYTHING_HOME = home;
  /** A cut answer is kept under the key in use, sealed, and read back. */
  const kept = (at: number) => {
    const r = resultView(value, { maxChars: 256 }, at);
    assert.ok(r.resultId, r.truncated);
    const raw = readFileSync(keptFile(home, r.resultId), "utf8");
    assert.ok(isSealedText(raw) && !raw.includes(SECRET), "sealed, never plaintext");
    assert.equal(getResult(r.resultId, {}, at).ok, true);
    return r.resultId;
  };
  try {
    const t = Date.now();
    // sealed with a passphrase, which is then unset: the OS store's key is the one in use
    process.env.API_ANYTHING_KEY = "the first passphrase";
    setKeyStore(null);
    const first = kept(t);
    delete process.env.API_ANYTHING_KEY;
    setKeyStore(memoryStore());
    assert.deepEqual(getResult(first, {}, t), gone);
    const second = kept(t);
    // another key of the same store (a new Keychain item)
    setKeyStore(memoryStore());
    assert.deepEqual(getResult(second, {}, t), gone);
    const third = kept(t);

    const whole = readFileSync(keptFile(home, third), "utf8");
    for (const broken of [
      whole.slice(0, -24),
      "corrupt private store",
      '{"id":"x"}',
      "null",
      '{"expiresAt":"never"}',
    ]) {
      writeFileSync(keptFile(home, third), broken, { mode: 0o600 });
      assert.deepEqual(getResult(third, {}, t), gone, JSON.stringify(broken.slice(0, 24)));
      kept(t);
    }

    // starting over with a new passphrase (the old salt deleted) needs nothing of the store first
    process.env.API_ANYTHING_KEY = "the first passphrase";
    setKeyStore(null);
    kept(t);
    rmSync(join(home, "key-salt.json"));
    process.env.API_ANYTHING_KEY = "another passphrase";
    setKeyStore(null);
    kept(t);

    // a key that cannot be had is still an answer not kept, and the store is left as it is
    const before = keptIn(home);
    process.env.API_ANYTHING_KEY = "not the passphrase";
    setKeyStore(null);
    const lost = resultView(value, { maxChars: 256 }, t);
    assert.equal(lost.resultId, undefined);
    assert.match(lost.truncated ?? "", /local retention failed; the full answer is not available/);
    assert.deepEqual(keptIn(home), before);
  } finally {
    if (passphrase === undefined) delete process.env.API_ANYTHING_KEY;
    else process.env.API_ANYTHING_KEY = passphrase;
    process.env.API_ANYTHING_HOME = HOME;
    setKeyStore(undefined);
    rmSync(home, { recursive: true, force: true });
  }
});
test("kept answers fit a byte budget: big ones evict the oldest, and one over it alone is not kept", () => {
  const t = Date.now();
  const big = (n: number) => [{ body: "x".repeat(n) }, { body: "y" }];
  const quarter = Math.floor(RESULT_BYTES / 4);
  const ids = Array.from({ length: 5 }, () => resultView(big(quarter), { maxChars: 256 }, t).resultId!);
  assert.ok(ids.every(Boolean));
  assert.equal(getResult(ids[0]!, {}, t).ok, false, "the oldest went to make room");
  assert.equal(getResult(ids[4]!, {}, t).ok, true);
  assert.ok(storeSize(HOME) <= RESULT_BYTES);
  const over = resultView(big(RESULT_BYTES), { maxChars: 256 }, t);
  assert.equal(over.resultId, undefined);
  assert.match(over.truncated ?? "", /full answer is not available/);
  assert.equal(getResult(ids[4]!, {}, t).ok, true, "an answer that is not kept evicts nothing");
});

test("in a home that seals, the sealed store on disk fits the byte budget too", () => {
  const home = mkdtempSync(join(tmpdir(), "aa-results-sealed-budget-"));
  const passphrase = process.env.API_ANYTHING_KEY;
  process.env.API_ANYTHING_HOME = home;
  process.env.API_ANYTHING_KEY = "a budget passphrase";
  setKeyStore(null);
  try {
    const t = Date.now();
    const big = (n: number) => [{ body: "x".repeat(n) }, { body: "y" }];
    const quarter = Math.floor(RESULT_BYTES / 4);
    const ids = Array.from({ length: 4 }, () => resultView(big(quarter), { maxChars: 256 }, t).resultId!);
    assert.ok(ids.every(Boolean));
    assert.ok(isSealedText(readFileSync(keptFile(home, ids[3]!), "utf8").slice(0, 64)));
    assert.ok(storeSize(home) <= RESULT_BYTES, `${storeSize(home)} bytes`);
    assert.equal(getResult(ids[3]!, {}, t).ok, true);
    // the largest JSON a sealed file can hold within the budget is kept, and one byte more is not
    const most = Math.floor((RESULT_BYTES - 4096) / 4) * 3;
    const frame = Buffer.byteLength(JSON.stringify({ expiresAt: t + RESULT_TTL_MS, data: big(0) }));
    const over = resultView(big(most - frame + 1), { maxChars: 256 }, t);
    assert.equal(over.resultId, undefined);
    assert.equal(getResult(ids[3]!, {}, t).ok, true, "and evicts nothing");
    const largest = resultView(big(most - frame), { maxChars: 256 }, t);
    assert.ok(largest.resultId);
    assert.deepEqual(keptIn(home), [`${largest.resultId}.json`]);
    assert.ok(storeSize(home) <= RESULT_BYTES, `${storeSize(home)} bytes`);
  } finally {
    if (passphrase === undefined) delete process.env.API_ANYTHING_KEY;
    else process.env.API_ANYTHING_KEY = passphrase;
    process.env.API_ANYTHING_HOME = HOME;
    setKeyStore(undefined);
    rmSync(home, { recursive: true, force: true });
  }
});

test("JSON fragments recover oversized single items, objects, and strings without losing shortened tails", () => {
  for (const value of [
    [{ id: 1, body: '"\\\n😀'.repeat(600) }, { id: 2 }],
    { large: "abcdef".repeat(600), tail: { important: true } },
    "abcdef".repeat(600),
    "\\".repeat(600),
    '"'.repeat(600),
  ]) {
    const first = resultView(value, { maxChars: 256 });
    assert.equal(first.more?.format, "json");
    let more: ResultCursor | undefined = first.more;
    let serialized = "";
    while (more) {
      const r = getResult(more.resultId, more);
      assert.equal(r.ok, true);
      if (!r.ok) return;
      assert.equal(r.encoding, "json");
      assert.ok(typeof r.data === "string" && r.data.length > 0);
      assert.ok(JSON.stringify(r.data).length <= 256);
      serialized += r.data;
      if (r.more) assert.equal(r.more.offset, more.offset + r.data.length);
      more = r.more;
    }
    assert.deepEqual(JSON.parse(serialized), value);
  }
});

test("projected continuations preserve item offsets and their selected view", () => {
  const value = Array.from({ length: 30 }, (_, i) => (i % 2 ? { id: i, name: "n".repeat(50) } : { other: true }));
  const first = resultView(value, { fields: ["id", "name"], maxChars: 256 });
  let more = first.more;
  const got = [...(first.data as unknown[])];
  assert.deepEqual(more?.fields, ["id", "name"]);
  while (more) {
    const r = getResult(more.resultId, more);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    got.push(...(r.data as unknown[]));
    more = r.more;
  }
  assert.deepEqual(
    got,
    value.map((x) => ("id" in x ? x : {})),
  );
});

test("MCP exposes call-level views and local get_result with table compression", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer({
    run: { call: (site, op, args, options) => call(site, op, args, { ...options, ...opts }) },
  });
  const client = new Client({ name: "results-test", version: "0" });
  try {
    await server.connect(a);
    await client.connect(b);
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.find((t) => t.name === "get_result")!.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    const tool = async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      return JSON.parse((r.content as { text: string }[])[0]!.text);
    };
    const first = await tool("call_operation", {
      site: "result-fixture",
      op: "list",
      view: { fields: ["id", "body"], maxChars: 4000 },
    });
    assert.ok(first.resultId);
    const next = await tool("get_result", {
      resultId: first.resultId,
      fields: ["id", "name=details.label"],
      maxChars: 2000,
    });
    assert.equal(next.ok, true);
    assert.deepEqual(next.data.columns, ["id", "name"]);
    assert.deepEqual(next.data.rows[29], [30, "Label 30"]);
    assert.equal(fx.calls.length, 1);
  } finally {
    await client.close();
    await server.close();
  }
});

test("CLI call views and result retrieval work across separate processes", async () => {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    new Promise<{ code: number; data: Record<string, unknown> }>((resolve) =>
      execFile(
        process.execPath,
        ["--import", "tsx", cli, ...args],
        { env: { ...process.env, API_ANYTHING_HOME: HOME }, timeout: 120_000 },
        (err, stdout) => resolve({ code: err ? 1 : 0, data: JSON.parse(stdout) }),
      ),
    );
  const first = await run(
    "call",
    "result-fixture",
    "list",
    "--max-tier",
    "1",
    "--fields",
    "id,body",
    "--max-chars",
    "4000",
  );
  assert.equal(first.code, 0);
  assert.ok(first.data.resultId);
  const next = await run(
    "result",
    String(first.data.resultId),
    "--offset",
    "1",
    "--fields",
    "id,name=details.label",
    "--max-chars",
    "2000",
  );
  assert.equal(next.code, 0);
  assert.deepEqual((next.data.data as unknown[])[0], { id: 2, name: "Label 2" });
  assert.equal(fx.calls.length, 1);
  const missing = await run("result", "not-an-id");
  assert.equal(missing.code, 1);
});

describe("answers kept in plaintext and sealed later (#399)", () => {
  const t = Date.now();
  const answer = (share: number) => [{ body: "x".repeat(Math.floor(RESULT_BYTES * share)) }, { body: "y" }];
  /** keeps answers of these shares of the budget in a home with no key, then gives it one */
  function sealedLater(shares: number[], check: (home: string, ids: string[]) => void) {
    const home = mkdtempSync(join(tmpdir(), "aa-results-migrated-budget-"));
    const passphrase = process.env.API_ANYTHING_KEY;
    process.env.API_ANYTHING_HOME = home;
    delete process.env.API_ANYTHING_KEY;
    setKeyStore(null);
    try {
      const ids = shares.map((s) => resultView(answer(s), { maxChars: 256 }, t).resultId!);
      assert.equal(keptIn(home).length, shares.length);
      process.env.API_ANYTHING_KEY = "a later passphrase";
      setKeyStore(null);
      check(home, ids);
    } finally {
      if (passphrase === undefined) delete process.env.API_ANYTHING_KEY;
      else process.env.API_ANYTHING_KEY = passphrase;
      process.env.API_ANYTHING_HOME = HOME;
      setKeyStore(undefined);
      rmSync(home, { recursive: true, force: true });
    }
  }
  const files = (ids: string[]) => ids.map((id) => `${id}.json`).sort();

  // four fifths of the budget in plaintext, and over all of it a third larger
  const four = [0.2, 0.2, 0.2, 0.2];
  test("still fit the byte budget: the oldest go", () =>
    sealedLater(four, (home, ids) => {
      assert.equal(getResult(ids[3]!, {}, t).ok, true);
      assert.ok(isSealedText(readFileSync(keptFile(home, ids[3]!), "utf8").slice(0, 64)));
      assert.deepEqual(keptIn(home).sort(), files(ids.slice(1)));
      assert.ok(storeSize(home) <= RESULT_BYTES, `${storeSize(home)} bytes`);
    }));
  test("fit it too when another command sealed them, from the next call on", () =>
    sealedLater(four, (home, ids) => {
      sealing();
      assert.ok(storeSize(home) > RESULT_BYTES);
      resultView([{ a: 1 }], {}, t);
      assert.deepEqual(keptIn(home).sort(), files(ids.slice(1)));
    }));
  test("one that alone is over it goes, and makes no other go", () =>
    sealedLater([0.06, 0.8], (home, ids) => {
      assert.equal(getResult(ids[0]!, {}, t).ok, true);
      assert.deepEqual(keptIn(home), files([ids[0]!]));
    }));
});
