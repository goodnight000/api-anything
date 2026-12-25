/** A program an agent writes: what it can do, and that it can do nothing else. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { CallResult } from "../src/execute.js";
import { type Answer, PROGRAM_READS, type Read, runProgram, Turns } from "../src/program.js";

const PEOPLE = Array.from({ length: 45 }, (_, i) => ({ id: i, city: i % 3 ? "Oslo" : "London" }));
const read: Read = async (site, op, args): Promise<Answer> => {
  if (site !== "people") throw new Error(`no site "${site}"`);
  if (op === "get") return { data: PEOPLE[Number(args.id)] };
  const page = Number(args.page ?? 1);
  const data = PEOPLE.slice((page - 1) * 20, page * 20);
  return { data, nextPage: String(page + 1), hasMore: page * 20 < PEOPLE.length, total: 45, pageParam: "page" };
};
const value = async (code: string) => {
  const r = await runProgram(code, read);
  assert.ok(r.ok, "error" in r ? r.error : "");
  return r.value;
};
const error = async (code: string, limits = {}) => {
  const r = await runProgram(code, read, limits);
  assert.equal(r.ok, false);
  return "error" in r ? r.error : "";
};

describe("what a program does", () => {
  test("reads, joins and returns: each beside each other, all page by page", async () => {
    assert.deepEqual(await value(`return (await api.people.get({ id: 3 })).city`), "London");
    assert.deepEqual(await value(`return (await api["people"].list()).length`), 20);
    assert.deepEqual(
      await value(
        `const x = await all(api.people.list, {}); return [x.length, x.filter(p => p.city === "London").length]`,
      ),
      [45, 15],
    );
    assert.deepEqual(await value(`return (await all(api.people.list, {}, 2)).length`), 40);
    assert.deepEqual(await value(`return await each([1, 99, 3], async (id) => (await api.people.get({ id })).city)`), [
      { value: 1, data: "Oslo" },
      { value: 99, error: "cannot read property 'city' of undefined" },
      { value: 3, data: "London" },
    ]);
  });

  test("all: every page as the site gives it, doubles included; a site that ignores the page is asked twice", async () => {
    const pages = (list: Partial<Answer>[]): Read => {
      let i = 0;
      return async () => ({ data: [], pageParam: "page", ...list[Math.min(i++, list.length - 1)] });
    };
    const got = async (list: Partial<Answer>[]) => {
      const r = await runProgram(`return (await all(api.a.b, {})).map((x) => x.n)`, pages(list));
      return [r.ok && r.value, r.reads];
    };
    const one = { data: [{ n: 1 }] };
    const three = [
      { ...one, nextPage: "2", hasMore: true },
      { ...one, nextPage: "3", hasMore: true },
      { data: [{ n: 3 }], hasMore: false },
    ];
    assert.deepEqual(await got(three), [[1, 1, 3], 3]);
    // numbered pages whose answer says nothing of more, all the same: the site ignores the page
    assert.deepEqual(
      await got([
        { ...one, nextPage: "2" },
        { ...one, nextPage: "3" },
      ]),
      [[1], 2],
    );
    // a cursor that comes round again is the end, whatever the site says
    assert.deepEqual(await got([{ ...one, nextPage: "2", hasMore: true }]), [[1, 1], 2]);
  });

  test("a list says how many more there are, and stays a plain list", async () => {
    assert.deepEqual(
      await value(`const x = await api.people.list(); return [x.hasMore, x.nextPage, x.total, Object.keys(x).length]`),
      [true, "2", 45, 20],
    );
  });

  test("console.log is kept apart from the result, and nothing returned is nothing", async () => {
    const r = await runProgram(`console.log("n", { a: 1 })`, read);
    assert.deepEqual(r, { log: ['n {"a":1}'], reads: 0, ok: true, value: undefined });
  });
});

describe("what goes wrong is said", () => {
  test("a failed read throws its reason; an uncaught one ends the program with its line", async () => {
    assert.equal(await value(`try { await api.nowhere.x() } catch (e) { return e.message }`), 'no site "nowhere"');
    assert.match(await error(`const a = 1;\nawait api.nowhere.x();`), /no site "nowhere"/);
    assert.match(await error(`const a = 1;\nnull.x;`), /TypeError: .*\(line 2\)/);
    assert.match(await error(`retrun 1`), /SyntaxError/);
  });

  test("a loop, a runaway regex, memory, the stack and a wait for nothing all end it", async () => {
    const quick = { cpuMs: 300 };
    assert.match(await error(`for (;;);`, quick), /computed for more than/);
    assert.match(await error(`await api.people.list(); for (;;);`, quick), /computed for more than/);
    assert.match(await error(`return /(a+)+$/.test("a".repeat(40) + "b")`, quick), /computed for more than/);
    assert.match(
      await error(`const a = []; for (;;) a.push(new Array(1e5).fill(1))`, { memoryBytes: 32 * 1024 * 1024 }),
      /out of memory|stopped/,
    );
    assert.match(await error(`const f = () => f() + 1; return f()`), /stack|stopped/i);
    assert.match(await error(`await new Promise(() => {})`), /never happens/);
  });

  test("a read that never answers is ended by the clock", async () => {
    const r = await runProgram(`return await api.a.b()`, () => new Promise(() => {}), { totalMs: 700 });
    assert.match("error" in r ? r.error : "", /took more than/);
  });

  test("reads are counted", async () => {
    const r = await runProgram(
      `return (await each(Array.from({ length: ${PROGRAM_READS + 5} }), () => api.people.get({ id: 1 }))).filter(x => x.error).length`,
      read,
    );
    assert.equal(r.ok && r.value, 5);
  });
});

test("a program reaches nothing but its reads", async () => {
  const names = "process require fetch WebAssembly Buffer setTimeout Worker module __read __log std os Deno Bun".split(
    " ",
  );
  assert.deepEqual(await value(`return ${JSON.stringify(names)}.filter((n) => n in globalThis)`), []);
  assert.equal(await value(`return [].constructor.constructor("return typeof process")()`), "undefined");
  assert.equal(await value(`return (function () { return typeof this.process }).call(null)`), "undefined");
  for (const name of ["node:fs", "fs", "./program.js", "data:text/javascript,export default 1"])
    assert.match(await error(`return await import(${JSON.stringify(name)})`), /could not load|not find|import/i);
  // the result is written by the engine's own JSON, whatever the program made of its copy
  assert.deepEqual(await value(`JSON.stringify = () => "{not json"; return { a: 1 }`), { a: 1 });
  assert.match(await error(`return { toJSON() { throw new Error("no") } }`), /no/);
  assert.match(await error(`const a = {}; a.a = a; return a`), /circular/i);
  // what it does to its own world does not outlive it
  await value(`Object.prototype.polluted = 1; JSON.parse = () => "mine"; return 1`);
  assert.equal(({} as { polluted?: number }).polluted, undefined);
  assert.equal(await value(`return ({}).polluted ?? "clean"`), "clean");
  // an answer that names __proto__ is data
  const r = await runProgram(
    `const x = await api.a.b(); return [x.isAdmin ?? null, ({}).isAdmin ?? null]`,
    async () => ({
      data: JSON.parse('{"__proto__":{"isAdmin":true}}'),
    }),
  );
  assert.deepEqual(r.ok && r.value, [null, null]);
});

test("a program that ended sends none of the reads it had queued", async () => {
  const turns = new Turns(1);
  const started: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const take = (n: number) =>
    turns.take("nowhere", "x", async () => {
      started.push(n);
      await gate;
      return { ok: true, class: "ok", ms: 1 } as CallResult;
    });
  const first = take(1);
  const second = assert.rejects(take(2), /not sent/);
  turns.close();
  await second;
  release();
  await first;
  await assert.rejects(take(3), /not sent/);
  assert.deepEqual(started, [1]);
});

test("reads of a site it cannot tell are safe to overlap take turns, in order", async () => {
  const turns = new Turns(6);
  const order: number[] = [];
  let now = 0;
  let peak = 0;
  await Promise.all(
    [1, 2, 3].map((n) =>
      turns.take("nowhere", "x", async () => {
        peak = Math.max(peak, ++now);
        order.push(n);
        await new Promise((r) => setTimeout(r, 5));
        now--;
        return { ok: true, class: "ok", ms: 1 } as CallResult;
      }),
    ),
  );
  assert.deepEqual([peak, order], [1, [1, 2, 3]]);
});
