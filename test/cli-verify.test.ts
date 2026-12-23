/**
 * `check`, `verify`, `publish` and `readback`: an op that proves it works, a list walked page by page, and a
 * write that can be seen to have landed. Most of the time here is verify's: it keeps a second between two
 * requests to a site.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { embedReadback } from "../src/publish.js";
import { parseSite } from "../src/spec.js";
import { answeredBy, seedCapture } from "./fixture/captures.js";
import { cliProcess, cli as runCli, sameAsStarted } from "./fixture/cli-run.js";
import { removeDir } from "./fixture/home.js";
import { type Fixture, startFixture } from "./fixture/server.js";

const HOME = mkdtempSync(join(tmpdir(), "aa-cli-verify-"));
const cliAt = (home: string, ...args: string[]) => {
  // each command starts with no wait owed to the one before
  rmSync(join(home, "pace.json"), { force: true });
  return runCli(home, args);
};
const cli = (...args: string[]) => cliAt(HOME, ...args);

let fx: Fixture;
before(async () => (fx = await startFixture()));
after(async () => {
  await fx.close();
  removeDir(HOME);
});
const seed = (id: string, capture: Parameters<typeof seedCapture>[2]) => seedCapture(HOME, id, capture);
const answered = (id: number, resourceType: string, path: string) => answeredBy(fx, id, resourceType, path);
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
    // from another process, as an agent's shell sends it
    const repeat = await cliProcess(HOME, ["call", "todo", "add", "title=pay rent", "--allow-writes"]);
    const dup = { out: JSON.parse(repeat.stdout) };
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
    const strict = await cliProcess(home, ["verify", "green", "limited", "--strict"]);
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

    const next = await cliProcess(home, ["verify", "green"]);
    const again = { ...next, out: JSON.parse(next.stdout) };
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

test("each of these commands answers as a process of its own as it does in this one", () =>
  // on what the tests above learned
  sameAsStarted(HOME, [
    ["add", "lists", "again", "--from", "creviews", "--pick-request", "2", "--example", "nothing=here"],
    ["check", "stores", "near", "city=Nowhere"],
    ["check", "stores", "near", "city=Nowhere", "--expect", "empty"],
    ["readback", "todo", "add", "nope"],
    ["verify", "--user", "nope"],
    ["publish", "stores"],
  ]));
