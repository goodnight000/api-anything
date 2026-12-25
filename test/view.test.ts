/** where, sort and limit through every way to call: the library, batches, kept answers, the CLI, MCP and changes. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { callReads } from "../src/batch.js";
import { call } from "../src/execute.js";
import type { Condition } from "../src/filter.js";
import { createServer } from "../src/mcp.js";
import { getResult, type ResultCursor, resultView } from "../src/results.js";
import { parseSite } from "../src/spec.js";
import { saveSite } from "../src/store.js";
import { cli as runCli } from "./fixture/cli-run.js";
import { type Fixture, JOBS, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "aa-view-"));
process.env.API_ANYTHING_HOME = HOME;
delete process.env.API_ANYTHING_KEY;
const opts = { maxTier: 1 as const, minIntervalMs: 0 };
let fx: Fixture;

type Job = (typeof JOBS)[number];
const has = (field: string, value: string): Condition => ({ field, op: "contains", value });
const LONDON_ENGINEERS = [has("title", "engineer"), has("location.name", "london")];
const wanted = JOBS.filter((j) => /engineer/i.test(j.title) && j.location.name === "London, UK");

before(async () => {
  fx = await startFixture();
  const read = (name: string, path: string, more: object = {}) => ({
    name,
    readOnly: true,
    request: { method: "GET", url: `${fx.url}${path}` },
    trigger: { url: `${fx.url}/` },
    ...more,
  });
  saveSite(
    parseSite({
      name: "jobs",
      baseUrl: fx.url,
      operations: [
        read("list", "/api/jobs", { response: { format: "json", extract: "jobs" } }),
        read("board", "/api/jobs"),
        read("page", "/api/jobs?page=1", {
          slots: [{ param: "page", at: ["query:page"] }],
          params: [{ name: "page", required: false, default: "1" }],
          response: { format: "json", extract: "jobs" },
          paging: { param: "page", next: "next", total: "total" },
        }),
        read("blind", "/api/jobs?page=1", {
          slots: [{ param: "page", at: ["query:page"] }],
          params: [{ name: "page", required: false, default: "1" }],
          response: { format: "json", extract: "jobs" },
          paging: { param: "page" },
        }),
        read("file", "/api/report.pdf", { response: { format: "file" } }),
        read("listings", "/api/listings", { response: { format: "json", extract: "listings" } }),
        {
          name: "add",
          readOnly: false,
          request: {
            method: "POST",
            url: `${fx.url}/api/listings`,
            headers: { "content-type": "application/json" },
            body: '{"title":"x","price":1}',
          },
          slots: [{ param: "title", at: ["body", "json:/title"] }],
          params: [{ name: "title" }],
          trigger: { url: `${fx.url}/` },
        },
      ],
    }),
  );
});
beforeEach(() => {
  fx.calls.length = 0;
  fx.resetListings();
  for (const dir of ["results", "snapshots"]) rmSync(join(HOME, dir), { recursive: true, force: true });
});
after(async () => {
  await fx.close();
  rmSync(HOME, { recursive: true, force: true });
});

const kept = () => (existsSync(join(HOME, "results")) ? readdirSync(join(HOME, "results")) : []);

async function mcp(allowWrites = false) {
  const client = new Client({ name: "probe", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const unpaced: typeof call = (site, op, args, o) => call(site, op, args, { ...o, minIntervalMs: 0 });
  await createServer({ allowWrites, run: { call: unpaced } }).connect(a);
  await client.connect(b);
  const { tools } = await client.listTools();
  return {
    tools,
    tool: async (name: string, args: Record<string, unknown>) => {
      const r = await client.callTool({ name, arguments: args });
      const text = (r.content as { text: string }[])[0]!.text;
      // biome-ignore lint/suspicious/noExplicitAny: a tool's answer, walked as untyped JSON
      return { text, body: JSON.parse(text) as any };
    },
    close: () => client.close(),
  };
}

test("the benchmark: 900 jobs become the few asked for, in one call and a few hundred characters", async () => {
  assert.equal(JOBS.length, 900);
  assert.ok(wanted.length > 3 && wanted.length < 20);
  const s = await mcp();
  try {
    // before: every row passes through the model, a piece at a time
    let whole = 0;
    let calls = 1;
    let r = await s.tool("call_operation", { site: "jobs", op: "list" });
    whole += r.text.length;
    while (r.body.more) {
      r = await s.tool("get_result", r.body.more);
      whole += r.text.length;
      calls++;
    }
    assert.ok(whole > 100_000 && calls >= 6, `${whole} characters in ${calls} calls`);

    fx.calls.length = 0;
    const one = await s.tool("call_operation", {
      site: "jobs",
      op: "list",
      view: { where: LONDON_ENGINEERS, fields: ["title", "url"] },
    });
    assert.equal(fx.calls.length, 1);
    assert.equal(one.body.truncated, undefined);
    assert.deepEqual(
      one.body.data.rows.map((row: string[]) => row[0]),
      wanted.map((j) => j.title),
    );
    assert.deepEqual([one.body.filtered.matched, one.body.filtered.read], [wanted.length, 900]);
    assert.ok(one.text.length < 2_000, `${one.text.length} characters`);
    assert.ok(one.text.length * 50 < whole, `${whole} characters became ${one.text.length}`);
  } finally {
    await s.close();
  }
});

test("where, sort and limit run before fields, so they read what fields leaves out", async () => {
  const r = await call(
    "jobs",
    "list",
    {},
    { ...opts, view: { where: LONDON_ENGINEERS, sort: "-salary", limit: 3, fields: ["n=id"] } },
  );
  const pounds = (j: Job) => Number(j.salary.replace(/\D/g, ""));
  const best = [...wanted].sort((a, b) => pounds(b) - pounds(a)).slice(0, 3);
  assert.deepEqual(
    r.data,
    best.map((j) => ({ n: j.id })),
  );
  const { note, ...counts } = r.filtered!;
  assert.deepEqual(counts, { matched: wanted.length, read: 900, shown: 3 });
  assert.match(note, new RegExp(`${wanted.length} of the 900 items`));
  assert.equal(r.more, undefined);
});

test("a call without them answers exactly as before, and keeps nothing it did not", async () => {
  const r = await call("jobs", "list", {}, { ...opts, view: { fields: ["id"], maxChars: 200_000 } });
  assert.equal((r.data as unknown[]).length, 900);
  assert.equal("filtered" in r, false);
  assert.equal(r.resultId, undefined);
  assert.deepEqual(kept(), []);
});

test("a cut filtered list continues where it stopped, and the kept answer is the whole one", async () => {
  const where = [has("title", "engineer")];
  const all = JOBS.filter((j) => /engineer/i.test(j.title));
  const r = await call("jobs", "list", {}, { ...opts, view: { where, sort: "-id", maxChars: 2000 } });
  assert.ok(r.more && r.resultId);
  assert.match(r.truncated!, new RegExp(`of ${all.length} items`));
  assert.match(r.truncated!, /where/);
  const got = [...(r.data as Job[])];
  for (let more: ResultCursor | undefined = r.more; more; ) {
    assert.deepEqual([more.where, more.sort], [where, "-id"]);
    const next = getResult(more.resultId, more);
    assert.ok(next.ok, JSON.stringify(next));
    assert.equal(next.filtered?.matched, all.length);
    got.push(...(next.data as Job[]));
    more = next.more;
  }
  assert.deepEqual(
    got.map((j) => j.id),
    all.map((j) => j.id).reverse(),
  );
  // the same answer, asked something else, and whole
  const other = getResult(r.resultId, { where: [has("title", "designer")], fields: ["id"] });
  assert.ok(other.ok);
  assert.equal((other.data as unknown[]).length, JOBS.filter((j) => /designer/i.test(j.title)).length);
  const whole = getResult(r.resultId, { whole: true });
  assert.deepEqual(whole.ok && whole.data, JOBS);
  assert.equal(fx.calls.length, 1, "no request but the first");
});

test("one item too large for the cap is read as JSON fragments of the filtered list", async () => {
  const view = { where: [{ field: "id", op: "eq" as const, value: [JOBS[3]!.id, JOBS[5]!.id] }], maxChars: 256 };
  const r = await call("jobs", "board", {}, { ...opts, view });
  assert.equal(r.more?.format, "json");
  let text = "";
  for (let more: ResultCursor | undefined = r.more; more; ) {
    const next = getResult(more.resultId, more);
    assert.ok(next.ok);
    text += next.data;
    more = next.more;
  }
  assert.deepEqual(JSON.parse(text).jobs, [JOBS[3], JOBS[5]]);
});

test("an answer whose items a filter left out is kept, so another filter needs no request", async () => {
  const none = await call("jobs", "list", {}, { ...opts, view: { where: [has("title", "astronaut")] } });
  assert.equal(none.ok, true);
  assert.deepEqual(none.data, []);
  assert.deepEqual([none.filtered?.matched, none.filtered?.read], [0, 900]);
  assert.ok(none.resultId);
  assert.equal(none.more, undefined, "nothing of this view is left to read");
  const again = getResult(none.resultId, { where: LONDON_ENGINEERS });
  assert.ok(again.ok);
  assert.deepEqual(again.data, wanted);
  // a host that keeps nothing keeps nothing here either
  rmSync(join(HOME, "results"), { recursive: true, force: true });
  const host = await call("jobs", "list", {}, { ...opts, callOnly: true, view: { where: LONDON_ENGINEERS } });
  assert.deepEqual([host.filtered?.matched, host.resultId], [wanted.length, undefined]);
  assert.deepEqual(kept(), []);
});

test("on one page of a longer list, the answer says only that page was searched", async () => {
  const view = { where: [has("title", "engineer")], limit: 1 };
  const first = await call("jobs", "page", {}, { ...opts, view });
  assert.equal(first.nextPage, 2);
  assert.equal(first.filtered?.pageOnly, true);
  assert.match(first.filtered!.note, /only this page was searched.*more pages/);
  const local = getResult(first.resultId!, { limit: 1 });
  assert.ok(local.ok);
  assert.equal(local.filtered?.pageOnly, true, "a kept page is still one page");
  // the last page of several, by the site's own count
  const last = await call("jobs", "page", { page: "2" }, { ...opts, view });
  assert.equal(last.hasMore, false);
  assert.equal(last.filtered?.pageOnly, true);
  // an op that pages and does not say whether there is more
  assert.equal((await call("jobs", "blind", {}, { ...opts, view })).filtered?.pageOnly, true);
  const all = await call("jobs", "list", {}, { ...opts, view });
  assert.equal(all.filtered?.pageOnly, undefined);
  assert.doesNotMatch(all.filtered!.note, /page/);
});

test("a field no item has is input, names the fields, and keeps the answer for the corrected view", async () => {
  const r = await call("jobs", "list", {}, { ...opts, view: { where: [has("titel", "engineer")] } });
  assert.deepEqual([r.ok, r.class, r.data], [false, "input", undefined]);
  assert.match(r.reason!, /no item has "titel".*title.*location\.name/);
  assert.equal(r.retry, "after_fix");
  assert.match(r.next!, /get_result/);
  const fixed = getResult(r.resultId!, { where: LONDON_ENGINEERS });
  assert.ok(fixed.ok);
  assert.deepEqual(fixed.data, wanted);
  assert.equal(fx.calls.length, 1);
  const still = getResult(r.resultId!, { sort: "nope" });
  assert.deepEqual([still.ok, still.class], [false, "input"]);
  // the site answered: the call log says so, and no cool-down or stale mark came of the caller's mistake
  const log = readFileSync(join(HOME, "calls.jsonl"), "utf8").trim().split("\n");
  assert.equal(JSON.parse(log.at(-1)!).class, "ok");
  assert.equal((await call("jobs", "list", {}, opts)).ok, true);
});

test("a bad condition is refused before anything is sent", async () => {
  for (const view of [
    { where: [{ field: "title", op: "matches", value: "^(a+)+$" }] },
    { where: [{ field: "price", op: "lt", value: "cheap" }] },
    { limit: 0 },
    { sort: "" },
  ]) {
    const r = await call("jobs", "list", {}, { ...opts, view: view as never });
    assert.equal(r.class, "input", JSON.stringify(view));
    assert.match(r.next!, /where/);
  }
  const file = await call("jobs", "file", {}, { ...opts, view: { limit: 1 } });
  assert.deepEqual([file.class, /answers a file/.test(file.reason!)], ["input", true], JSON.stringify(file));
  assert.equal(fx.calls.length, 0);
});

test("an object with one list is filtered there, and the rest of it stays", async () => {
  const r = await call("jobs", "board", {}, { ...opts, view: { where: LONDON_ENGINEERS } });
  const data = r.data as { company: string; jobs: Job[] };
  assert.equal(data.company, "Acme");
  assert.deepEqual(data.jobs, wanted);
  assert.equal(r.filtered?.list, "jobs");
});

test("a write is sent once whatever its view asks, and its answer is never filtered", async () => {
  const r = await call(
    "jobs",
    "add",
    { title: "a desk" },
    { ...opts, allowWrites: true, view: { where: [has("nothing", "x")], sort: "-nothing", limit: 1 } },
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.write, "accepted");
  assert.ok(JSON.stringify(r.data).includes("a desk"));
  assert.equal(r.filtered, undefined);
  assert.match(r.warning!, /where, sort and limit are for reads/);
  assert.equal(fx.calls.filter((c) => c.method === "POST").length, 1);
});

test("what is kept of an answer still says what it was: a write's, one page's, or a stream cut short", async () => {
  const rows = Array.from({ length: 40 }, (_, id) => ({ id, notes: "n".repeat(100) }));
  const written = resultView(rows, { maxChars: 256 }, undefined, false, { ofWrite: true });
  assert.doesNotMatch(written.truncated ?? "", /where/);
  const hidden = getResult(written.resultId!, { where: [{ field: "id", op: "eq", value: -1 }] });
  assert.match("reason" in hidden ? hidden.reason : "", /for reads/);
  assert.equal(getResult(written.resultId!).ok, true);

  const wrong = await call("jobs", "blind", {}, { ...opts, view: { sort: "nope" } });
  assert.equal(wrong.class, "input");
  const fixed = getResult(wrong.resultId!, { limit: 1 });
  assert.equal(fixed.ok && fixed.filtered?.pageOnly, true);

  const cut = "the event stream was still open after 10 s, so it was read no further";
  const kept = resultView(rows, { maxChars: 256 }, undefined, false, { truncated: cut });
  const part = getResult(kept.resultId!, { limit: 1 });
  assert.ok(part.ok && part.filtered?.note.includes(cut), JSON.stringify(part).slice(0, 300));
});

test("a batch filters each item by its own view, and a bad one fails that item alone", async () => {
  const items = [
    { site: "jobs", op: "list", view: { where: LONDON_ENGINEERS, fields: ["id"] } },
    { site: "jobs", op: "list", view: { where: [{ field: "title", op: "like", value: "x" }] } },
    { site: "jobs", op: "listings", view: { limit: -1 } },
  ];
  const got = [];
  for await (const r of callReads(items as never, opts)) got.push(r);
  assert.deepEqual(
    got[0]!.data,
    wanted.map((j) => ({ id: j.id })),
  );
  assert.equal(got[1]!.class, "input");
  assert.match(got[1]!.reason!, /contains, not_contains/);
  assert.deepEqual(got[2]!.data, fx.listings.slice(-1));
  assert.equal(fx.calls.length, 2);
});

test("changes compare what the filter leaves of both answers", async () => {
  const cheap = { where: [{ field: "price", op: "lt" as const, value: 100 }] };
  const watch = (view: object) => call("jobs", "listings", {}, { ...opts, changesOnly: true, view });
  const [a] = fx.listings;
  a!.price = 50;
  assert.deepEqual((await watch(cheap)).changes, { first: true });
  a!.price = 500;
  const out = await watch(cheap);
  // biome-ignore lint/suspicious/noExplicitAny: either kind of changes, read as JSON
  const left = out.changes as any;
  assert.deepEqual([left.added, left.changed], [[], []], "it left the filter: gone, not changed");
  assert.deepEqual(
    left.removed.map((l: { id: string }) => l.id),
    [a!.id],
  );
  assert.equal(out.data, undefined);
  assert.equal(out.filtered?.read, fx.listings.length);
  a!.price = 60;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  const back = (await watch(cheap)).changes as any;
  assert.deepEqual(
    back.added.map((l: { price: number }) => l.price),
    [60],
  );
  // a view that cannot be answered moves no baseline
  a!.price = 70;
  assert.equal((await watch({ where: [has("nope", "x")] })).class, "input");
  // biome-ignore lint/suspicious/noExplicitAny: as above
  const next = (await watch(cheap)).changes as any;
  assert.deepEqual(next.changed[0].was, { price: 60 });
});

test("an answer served from the cache is filtered like a fresh one", async () => {
  await call("jobs", "list", {}, { ...opts, maxAgeMs: 60_000 });
  const r = await call("jobs", "list", {}, { ...opts, maxAgeMs: 60_000, view: { where: LONDON_ENGINEERS } });
  assert.equal(r.cached, true);
  assert.deepEqual(r.data, wanted);
  assert.equal(fx.calls.length, 1);
});

test("MCP: call_batch and get_result take the same filter, and each tool says when to use it", async () => {
  const s = await mcp(true);
  try {
    const batch = await s.tool("call_batch", {
      items: [{ site: "jobs", op: "list", view: { where: LONDON_ENGINEERS, limit: 2, fields: ["id"] } }],
    });
    const [r] = batch.body.results;
    assert.deepEqual([r.filtered.matched, r.filtered.shown], [wanted.length, 2]);
    const more = await s.tool("get_result", { resultId: r.resultId, where: LONDON_ENGINEERS, sort: "-id", limit: 1 });
    assert.deepEqual(more.body.data, [wanted.at(-1)]);
    for (const name of ["call_operation", "call_batch", "get_result"]) {
      const t = s.tools.find((x) => x.name === name)!;
      assert.match(t.description!, /where/, name);
      assert.ok(t.description!.length < 3_600, `${name}: ${t.description!.length} characters in every session`);
    }
    const write = s.tools.find((t) => t.name === "call_write_operation")!;
    const view = write.inputSchema.properties!.view as { properties: object };
    assert.deepEqual(Object.keys(view.properties), ["fields", "maxChars"], "a write's answer has no filter to offer");
  } finally {
    await s.close();
  }
});

test("the CLI: --where, --sort and --limit on call, result, batch and exports", async () => {
  const cli = (args: string[], stdin?: string) => runCli(HOME, args, {}, stdin);
  const sent = ["--max-tier", "1", "--min-interval", "0"];
  const flags = ["--where", "title~engineer", "--where", "location.name~london"];
  const r = await cli(["call", "jobs", "list", ...sent, ...flags, "--sort", "-id", "--limit", "2", "--fields", "id"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const body = JSON.parse(r.stdout);
  assert.deepEqual(
    body.data,
    wanted
      .slice(-2)
      .reverse()
      .map((j) => ({ id: j.id })),
  );

  const last = await cli(["result", body.resultId, ...flags, "--limit", "-1"]);
  assert.deepEqual(JSON.parse(last.stdout).data, [wanted.at(-1)]);

  const csv = await cli(["call", "jobs", "list", ...sent, ...flags, "--fields", "id", "--format", "csv"]);
  assert.deepEqual(csv.stdout.trim().split(/\r\n/), ["id", ...wanted.map((j) => String(j.id))]);
  assert.match(csv.stderr, new RegExp(`note: ${wanted.length} of the 900 items`));
  const file = join(HOME, "jobs.csv");
  const out = await cli(["result", body.resultId, ...flags, "--out", file]);
  assert.deepEqual(
    [JSON.parse(out.stdout).rows, JSON.parse(out.stdout).filtered.read],
    [wanted.length, 900],
    out.stdout,
  );

  const lines = [
    { site: "jobs", op: "list" },
    { site: "jobs", op: "list", view: { where: [has("title", "designer")], limit: 1 } },
  ];
  const batch = await cli(
    ["batch", "--min-interval", "0", "--where", "location.name~london", "--sort", "-id"],
    lines.map((l) => JSON.stringify(l)).join("\n"),
  );
  assert.equal(batch.code, 0, batch.stdout.slice(0, 500) + batch.stderr);
  const [one, two] = batch.stdout
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(one.filtered.matched, JOBS.filter((j) => j.location.name === "London, UK").length);
  const designers = JOBS.filter((j) => /designer/i.test(j.title));
  assert.deepEqual(two.data, designers.slice(-1), "an item's own view wins over the flag, key by key");

  const bad = await cli(["call", "jobs", "list", "--where", "price<cheap"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stdout + bad.stderr, /number or an ISO date/);
});
