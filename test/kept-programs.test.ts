/** A program an agent keeps, and what runs it again: another agent, and the user's own command line. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { keepProgram, keptProgram, keptPrograms, newRows, removeProgram } from "../src/kept-programs.js";
import { createServer, createToolset } from "../src/mcp.js";
import { CLI, cli, ROOT } from "./fixture/cli-run.js";

const root = mkdtempSync(join(tmpdir(), "api-anything-kept-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(root, "home-"));
  process.env.API_ANYTHING_HOME = home;
  process.env.API_ANYTHING_LOCAL_ONLY = "1";
});

const COUNT = "return Array.from({ length: input.n ?? 2 }, (_, i) => ({ id: i, who: input.who ?? 'x' }))";

describe("over MCP", () => {
  const server = () => {
    const tools = createToolset();
    return async (args: object) => {
      const input = tools.input("run_program", args);
      assert.ok(input && "value" in input, JSON.stringify(input));
      return JSON.parse((await tools.run("run_program", input.value)).content[0]!.text);
    };
  };

  test("kept once it has run, and run again by its name with other input", async () => {
    const run = server();
    const r = await run({ code: COUNT, input: { n: 1, who: "a" }, keep: "count" });
    assert.deepEqual(
      [r.data, r.kept],
      [[{ id: 0, who: "a" }], { name: "count", replaced: false, run: "api-anything run count" }],
    );
    assert.deepEqual((await run({ name: "count" })).data, [{ id: 0, who: "a" }]);
    assert.equal((await run({ name: "count", input: { n: 3 } })).data.rows.length, 3);
    assert.deepEqual(keptProgram("count")!.input, { n: 1, who: "a" }, "a run's input is not kept");
    // another program under the name takes its place, and says so
    assert.equal((await run({ code: "return 1", keep: "count" })).kept.replaced, true);
  });

  test("one that fails is not kept; a bad name, none at all, and both are refused before anything runs", async () => {
    const run = server();
    assert.equal((await run({ code: "throw new Error('no')", keep: "bad" })).ok, false);
    assert.deepEqual(keptPrograms(), []);
    for (const args of [
      { code: "return 1", keep: "../x" },
      { code: "return 1", keep: "Up" },
      { code: "return 1", name: "count" },
      {},
      { name: "../../etc/passwd" },
    ])
      assert.equal((await run(args)).class, "input", JSON.stringify(args));
    assert.match((await run({ name: "gone" })).next, /none yet/);
  });

  test("a server says which programs are kept", async () => {
    keepProgram({ name: "london-jobs", code: "return 1" });
    const client = new Client({ name: "probe", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer().connect(a);
    await client.connect(b);
    assert.match(client.getInstructions()!, /Kept programs.*london-jobs/);
    await client.close();
  });
});

describe("api-anything run", () => {
  const run = async (...args: string[]) => {
    const r = await cli(home, args, {});
    return {
      code: r.code,
      out: r.stdout.startsWith("{") || r.stdout.startsWith("[") ? JSON.parse(r.stdout) : r.stdout,
      err: r.stderr,
    };
  };

  test("runs it with its input, k=v and --json over it, to JSON or a file", async () => {
    keepProgram({ name: "count", code: COUNT, input: { n: 2, who: "a" } });
    assert.deepEqual((await run("run", "count")).out, {
      ok: true,
      data: [
        { id: 0, who: "a" },
        { id: 1, who: "a" },
      ],
    });
    assert.deepEqual((await run("run", "count", "n=1", "who=007")).out.data, [{ id: 0, who: "007" }]);
    assert.equal((await run("run", "count", "--json", '{"n":3}')).out.data.length, 3);
    const file = join(home, "rows.csv");
    const saved = await run("run", "count", "--out", file);
    assert.deepEqual([saved.code, saved.out.rows], [0, 2]);
    assert.equal(readFileSync(file, "utf8"), "id,who\r\n0,a\r\n1,a\r\n");
    assert.equal((await run("run", "count", "--out", file)).code, 1, "a file that is there is kept");
    assert.equal((await run("run", "count", "--format", "csv")).out, "id,who\r\n0,a\r\n1,a\r\n");
  });

  test("--new: what no earlier run had, for each input apart, and nothing written when there is nothing", async () => {
    keepProgram({ name: "count", code: COUNT });
    const first = (await run("run", "count", "--new")).out;
    assert.deepEqual([first.new, first.of, first.first, first.data.length], [2, 2, true, 2]);
    const file = join(home, "new.csv");
    const none = await run("run", "count", "--new", "--out", file);
    assert.deepEqual([none.code, none.out.rows, existsSync(file)], [0, 0, false]);
    assert.equal(
      (await run("run", "count", "--new", "--format", "jsonl")).out,
      "",
      "no rows, and no line that looks like one",
    );
    // a run that could not write its file leaves its rows new
    writeFileSync(file, "mine");
    assert.equal((await run("run", "count", "n=4", "--new")).out.first, true, "another input is another list");
    keepProgram({ name: "count", code: COUNT, input: { n: 2 } });
    assert.equal((await run("run", "count", "--new", "--out", file)).code, 1);
    assert.equal(readFileSync(file, "utf8"), "mine");
    assert.equal((await run("run", "count", "--new")).out.new, 2);
  });

  test("rows a reader never took are still new", async () => {
    keepProgram({
      name: "big",
      code: "return Array.from({ length: 40000 }, (_, i) => ({ i, text: 'some words to fill a pipe' }))",
    });
    const child = spawn(process.execPath, ["--import", "tsx", CLI, "run", "big", "--new", "--format", "jsonl"], {
      cwd: ROOT,
      env: { ...process.env, API_ANYTHING_HOME: home },
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.stdout.once("data", () => child.stdout.destroy());
    await new Promise((resolve) => child.once("close", resolve));
    assert.equal((await run("run", "big", "--new")).out.first, true);
  });

  test("the input is held to one size, however it comes", async () => {
    keepProgram({ name: "count", code: COUNT });
    const r = await run("run", "count", "--json", JSON.stringify({ x: "y".repeat(65_537) }));
    assert.deepEqual([r.code, /input is over/.test(JSON.stringify(r))], [1, true]);
  });

  test("a program that fails, and one that is not there, exit 1 and say what to do", async () => {
    keepProgram({ name: "broken", code: "await api.nowhere.x()" });
    const r = await run("run", "broken");
    assert.equal(r.code, 1);
    assert.match(JSON.stringify(r.out), /nowhere.*api-anything pull nowhere/);
    assert.match(JSON.stringify(await run("run", "gone")), /no program is kept as.*gone/);
  });

  test("programs lists, shows and removes", async () => {
    keepProgram({ name: "count", code: COUNT, input: { n: 1 } });
    const [listed] = (await run("programs")).out;
    assert.deepEqual([listed.name, listed.input, "code" in listed], ["count", { n: 1 }, false]);
    assert.equal((await run("programs", "count")).out.code, COUNT);
    assert.equal((await run("programs", "count", "--remove")).code, 0);
    assert.equal(keptProgram("count"), undefined);
    assert.equal((await run("programs", "count", "--remove")).code, 1);
  });
});

test("new rows: told apart by all they hold, or by one field; one that comes back is not new", () => {
  const go = (rows: unknown[], key?: string) => {
    const r = newRows("p", {}, rows, key);
    r.seen();
    return r.fresh;
  };
  assert.deepEqual(go([{ id: 1, n: 1 }]), [{ id: 1, n: 1 }]);
  assert.deepEqual(go([{ id: 1, n: 2 }]), [{ id: 1, n: 2 }]);
  assert.deepEqual(go([{ id: 1, n: 1 }]), []);
  assert.deepEqual(go([{ n: 1, id: 1 }]), [], "the order of its fields says nothing");
  assert.deepEqual(go([{ id: 1, n: 1 }], "id"), [{ id: 1, n: 1 }]);
  assert.deepEqual(go([{ id: 1, n: 9 }, { id: 2 }], "id"), [{ id: 2 }]);
});

test("runs that overlap keep each other's record, and a long history is kept whole", () => {
  const london = newRows("p", { city: "London" }, [{ id: 1 }]);
  const paris = newRows("p", { city: "Paris" }, [{ id: 2 }]);
  london.seen();
  paris.seen();
  assert.deepEqual(newRows("p", { city: "London" }, [{ id: 1 }]).fresh, []);
  assert.deepEqual(newRows("p", { city: "Paris" }, [{ id: 2 }]).fresh, []);
  const many = Array.from({ length: 50_001 }, (_, id) => ({ id }));
  newRows("p", {}, many).seen();
  assert.equal(newRows("p", {}, many).fresh.length, 0);
});

test("a kept file that cannot be read is no program, and other names stay out of reach", () => {
  mkdirSync(join(home, "programs"));
  writeFileSync(join(home, "programs", "bad.json"), "{");
  assert.deepEqual(keptPrograms(), []);
  for (const name of ["../x", "a/b", "", ".x", "X"]) assert.throws(() => keptProgram(name), /lowercase/);
  assert.equal(removeProgram("bad"), true);
});
