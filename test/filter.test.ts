/** A view's where, sort and limit on their own: what each condition reads, and what is refused. */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type Condition, type Filter, filterAnswer, filterProblem, whereOf } from "../src/filter.js";

type Row = Record<string, unknown>;

/** The items a filter leaves of a list, which must be an answer and not a refusal. */
function left(items: unknown[], f: Filter): unknown[] {
  assert.equal(filterProblem(f), undefined, JSON.stringify(f));
  const r = filterAnswer(items, f);
  assert.ok(!("problem" in r), JSON.stringify(r));
  return r.value as unknown[];
}
const ids = (items: Row[], f: Filter) => left(items, f).map((x) => (x as Row).id);
/** Whether a cell holds one condition. */
const holds = (cell: unknown, op: Condition["op"], value?: Condition["value"]) =>
  // the second item has the field with text and nothing else, so no cell here is a field nobody has
  ids(
    [
      { id: "cell", x: cell },
      { id: "other", x: "~" },
    ],
    { where: [{ field: "x", op, ...(value !== undefined ? { value } : {}) }] },
  ).includes("cell");
const problem = (data: unknown, f: Filter): string => {
  const r = filterAnswer(data, f);
  assert.ok("problem" in r, `not refused: ${JSON.stringify(r)}`);
  return r.problem;
};

describe("where", () => {
  test("text compares without letter case; every condition must hold; a list of values means any", () => {
    const jobs = [
      { id: 1, title: "Senior ENGINEER", team: "Data" },
      { id: 2, title: "Engineering Manager", team: "Web" },
      { id: 3, title: "Designer", team: "Web" },
    ];
    assert.deepEqual(ids(jobs, { where: [{ field: "title", op: "contains", value: "engineer" }] }), [1, 2]);
    assert.deepEqual(
      ids(jobs, {
        where: [
          { field: "title", op: "contains", value: "engineer" },
          { field: "team", op: "eq", value: " web " },
        ],
      }),
      [2],
    );
    assert.deepEqual(ids(jobs, { where: [{ field: "title", op: "contains", value: ["DESIGN", "manager"] }] }), [2, 3]);
    assert.deepEqual(ids(jobs, { where: [{ field: "title", op: "not_contains", value: ["design", "manager"] }] }), [1]);
    assert.deepEqual(ids(jobs, { where: [{ field: "team", op: "ne", value: "WEB" }] }), [1]);
    assert.equal(holds("Cafe\u0301", "contains", "café"), true, "one letter written two ways is one letter");
    assert.equal(holds("a.c", "contains", "a.c"), true);
    assert.equal(holds("abc", "contains", "a.c"), false, "a value is text, never a pattern");
  });

  test("numbers compare as numbers, whatever text they are written in", () => {
    for (const [cell, n] of [
      ["$1,299.00", 1299],
      ["£415,000", 415_000],
      ["4.8", 4.8],
      ["US$ 12.50", 12.5],
      ["1,299.00 USD", 1299],
      ["EUR 20", 20],
      ["20 €", 20],
      ["₹1,29,999", 129_999],
      ["-$5.25", -5.25],
      ["\u221212.5%", -12.5],
      ["\u00a37\u00a0", 7],
      [".300", 0.3],
      [7, 7],
    ] as const) {
      assert.equal(holds(cell, "eq", n), true, `${cell} is ${n}`);
      assert.equal(holds(cell, "gte", n), true, `${cell} >= ${n}`);
      assert.equal(holds(cell, "gt", n), false, `${cell} > ${n}`);
      assert.equal(holds(cell, "lt", n + 1), true, `${cell} < ${n + 1}`);
    }
    assert.equal(holds("$1,299.00", "lt", "$1,300"), true, "a value is read as a cell is");
    assert.equal(holds("900", "lt", 1000), true, "not as text, where 9 comes after 1");
    assert.equal(holds(1299, "eq", "1299"), true);
  });

  test("text that is not plainly one number is not guessed at: it matches no comparison", () => {
    for (const cell of [
      "Call for price",
      "$100 - $200",
      "From $99",
      "1.2M",
      "500+",
      "4.8 out of 5",
      "1.299,00 €",
      "€1.299",
      "12,50",
      "CSC 101",
      "1 299",
      "",
      "9".repeat(500),
      true,
      null,
      undefined,
      { amount: 5 },
    ])
      for (const op of ["eq", "ne", "gt", "gte", "lt", "lte"] as const)
        assert.equal(holds(cell, op, 5), false, `${JSON.stringify(cell)} ${op} 5`);
  });

  test("two texts are the same text or not: an id or a version is no number", () => {
    assert.equal(holds("007", "eq", "7"), false);
    assert.equal(holds("1.10", "eq", "1.1"), false);
    assert.equal(holds("12345678901234567890", "eq", "12345678901234567891"), false);
    assert.equal(holds(true, "eq", "true"), true);
    assert.equal(holds(true, "eq", true), true);
    assert.equal(holds(5, "ne", "none"), true);
  });

  test("ISO dates compare as dates; one with no time compares days, and a missing offset is not guessed", () => {
    assert.equal(holds("2026-12-24T10:00:00Z", "gt", "2026-12-23"), true);
    assert.equal(holds("2026-12-24T10:00:00Z", "gt", "2026-12-24"), false, "the same day");
    assert.equal(holds("2026-12-24T10:00:00Z", "lte", "2026-12-24"), true);
    assert.equal(holds("2026-12-24T10:00:00Z", "eq", "2026-12-24"), true);
    assert.equal(holds("2026-12-24", "gte", "2026-12-24"), true);
    assert.equal(holds("2026-12-24T10:00:00+02:00", "lt", "2026-12-24T09:00:00Z"), true, "08:00Z");
    assert.equal(holds("2026-12-24 10:00:00.250+0000", "gt", "2026-12-24T10:00:00Z"), true);
    assert.equal(holds("2026-12-24T10:00", "lt", "2026-12-24T11:00"), true, "neither says its offset");
    assert.equal(holds("2026-12-24T10:00", "lt", "2026-12-24T23:00Z"), false, "only one does");
    for (const cell of ["2026-02-30", "24/12/2026", "Dec 24, 2026", "2 days ago", 1_787_000_000_000])
      assert.equal(holds(cell, "gt", "2020-01-01"), false, String(cell));
  });

  test("a path reaches into an item; [*], or a list, is any of its values", () => {
    const items = [
      { id: 1, place: { city: "London" }, tags: ["a", "b"], teams: [{ name: "Core" }, { name: "Web" }] },
      { id: 2, place: { city: "Paris" }, tags: ["b"], teams: [] },
      { id: 3, place: null, tags: [], teams: [{ name: "Data" }] },
    ];
    const where = (field: string, op: Condition["op"], value?: Condition["value"]) =>
      ids(items, { where: [{ field, op, ...(value !== undefined ? { value } : {}) }] });
    assert.deepEqual(where("place.city", "eq", "london"), [1]);
    assert.deepEqual(where("teams[*].name", "eq", "web"), [1]);
    assert.deepEqual(where("teams[0].name", "eq", "web"), []);
    assert.deepEqual(where("tags", "eq", "a"), [1]);
    assert.deepEqual(where("tags[*]", "ne", "a"), [2, 3], "none of them is it, and an empty list has none");
    assert.deepEqual(where("place.city", "ne", "london"), [2], "an item without the field matches no comparison");
  });

  test("exists: a value there that is not null, empty text or an empty list; false asks for the others", () => {
    const items = [
      { id: 1, x: "a" },
      { id: 2, x: "" },
      { id: 3, x: null },
      { id: 4 },
      { id: 5, x: [] },
      { id: 6, x: 0 },
    ];
    assert.deepEqual(ids(items, { where: [{ field: "x", op: "exists" }] }), [1, 6]);
    assert.deepEqual(ids(items, { where: [{ field: "x", op: "exists", value: false }] }), [2, 3, 4, 5]);
  });

  test("the counts: matched of read, and the items left out only because a value could not be compared", () => {
    const r = filterAnswer([{ price: "$5" }, { price: "$50" }, { price: "ask" }, { name: "x" }], {
      where: [{ field: "price", op: "lt", value: 10 }],
    });
    assert.deepEqual(r, { value: [{ price: "$5" }], filtered: { matched: 1, read: 4, notCompared: 2 } });
    // an item another condition refuses anyway is no question
    const both = filterAnswer(
      [
        { n: "ask", t: "b" },
        { n: 1, t: "a" },
      ],
      {
        where: [
          { field: "n", op: "lt", value: 10 },
          { field: "t", op: "eq", value: "a" },
        ],
      },
    );
    assert.deepEqual(!("problem" in both) && both.filtered, { matched: 1, read: 2 });
  });
});

describe("sort and limit", () => {
  const items = [
    { id: 1, price: "$1,000", at: "2026-01-02", t: "b" },
    { id: 2, price: "$90", at: "2026-01-10T00:00:00Z", t: "A" },
    { id: 3, at: "2025-12-31", t: "a" },
    { id: 4, price: "ask", t: "C" },
    { id: 5, price: "$90", at: "2026-01-01", t: "b" },
  ];

  test("by number, date or text; - for descending; stable; items without a value last either way", () => {
    assert.deepEqual(ids(items, { sort: "price" }), [2, 5, 1, 3, 4]);
    assert.deepEqual(ids(items, { sort: "-price" }), [1, 2, 5, 3, 4]);
    assert.deepEqual(ids(items, { sort: "at" }), [3, 5, 1, 2, 4]);
    assert.deepEqual(ids(items, { sort: "-at" }), [2, 1, 5, 3, 4]);
    assert.deepEqual(ids(items, { sort: "t" }), [2, 3, 1, 5, 4]);
    assert.deepEqual(ids(items, { sort: "-t" }), [4, 1, 5, 2, 3]);
    const r = filterAnswer(items, { sort: "price" });
    assert.deepEqual(!("problem" in r) && r.filtered, { matched: 5, read: 5, unsorted: 2 });
  });

  test("text that is a number now and then is still text", () => {
    const films = [
      { id: 1, t: "Up" },
      { id: 2, t: "2012" },
      { id: 3, t: "Alien" },
    ];
    assert.deepEqual(ids(films, { sort: "t" }), [2, 3, 1]);
  });

  test("limit takes the first n after sorting, and -n the last n in order", () => {
    assert.deepEqual(ids(items, { limit: 2 }), [1, 2]);
    assert.deepEqual(ids(items, { limit: -2 }), [4, 5]);
    assert.deepEqual(ids(items, { sort: "-price", limit: 1 }), [1]);
    assert.deepEqual(ids(items, { limit: 50 }), [1, 2, 3, 4, 5]);
    const r = filterAnswer(items, { where: [{ field: "price", op: "eq", value: 90 }], limit: 1 });
    assert.deepEqual(!("problem" in r) && r.filtered, { matched: 2, read: 5, shown: 1, notCompared: 2 });
    assert.deepEqual(left(["a", "b", "c"], { limit: -1 }), ["c"], "a list of plain values has a first and a last too");
  });

  test("the answer it was given is left as it was", () => {
    const before = structuredClone(items);
    filterAnswer(items, { sort: "-price", limit: 1 });
    assert.deepEqual(items, before);
  });
});

describe("what is not a filter of this answer", () => {
  test("several fields in a condition: any of them, a field an item lacks counting for nothing", () => {
    const roles = [
      { id: 1, at: "London", also: [] },
      { id: 2, at: "Paris", also: [{ city: "Rome" }, { city: "London" }] },
      { id: 3, at: "Paris", also: [] },
      { id: 4, at: null, also: [{ city: "Oslo" }] },
      { id: 5, at: null, also: [] },
    ];
    const field = ["at", "also[*].city"];
    assert.deepEqual(ids(roles, { where: [{ field, op: "contains", value: "london" }] }), [1, 2]);
    assert.deepEqual(ids(roles, { where: [{ field, op: "not_contains", value: "london" }] }), [3, 4]);
    assert.deepEqual(ids(roles, { where: [{ field, op: "exists", value: false }] }), [5]);
    // one alternative nobody has is said beside what the others found; none of them there is a mistake
    const some = filterAnswer(roles, { where: [{ field: ["at", "als"], op: "eq", value: "london" }] });
    assert.ok("filtered" in some);
    assert.deepEqual([some.filtered!.matched, some.filtered!.noSuchField], [1, ["als"]]);
    assert.match(problem(roles, { where: [{ field: ["att", "als"], op: "eq", value: "x" }] }), /no item has "att"/);
    // a list that is empty on every item is a field with no value, not a wrong name
    const none = roles.map((r) => ({ ...r, also: [] }));
    assert.deepEqual(ids(none, { where: [{ field, op: "contains", value: "london" }] }), [1]);
    assert.deepEqual(ids(none, { where: [{ field: "also[*].city", op: "contains", value: "london" }] }), []);
    for (const bad of [[], [""], Array(11).fill("at")])
      assert.match(filterProblem({ where: [{ field: bad, op: "exists" }] }) ?? "", /needs a field/);
    assert.deepEqual(whereOf("at|also[*].city~london|leeds"), { field, op: "contains", value: ["london", "leeds"] });
    assert.deepEqual(whereOf("!at|also"), { field: ["at", "also"], op: "exists", value: false });
  });

  test("page text cannot make a condition slow, or an error long", () => {
    const marks = `a${"\u0315".repeat(60_000)}${"\u0300".repeat(60_000)}`;
    const t0 = process.cpuUsage();
    assert.deepEqual(ids([{ id: 1, x: marks }], { where: [{ field: "x", op: "contains", value: "b" }] }), []);
    const { user } = process.cpuUsage(t0);
    assert.ok(user < 1_000_000, `${user / 1000} ms of CPU`);
    // composed and decomposed text is still one text
    assert.deepEqual(ids([{ id: 1, x: "Cafe\u0301" }], { where: [{ field: "x", op: "eq", value: "CAFÉ" }] }), [1]);
    const many = { ["k".repeat(2000)]: Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`a${i}`, []])) };
    const r = filterAnswer(many, { limit: 1 });
    assert.ok(
      "problem" in r && /more than one list/.test(r.problem) && r.problem.length < 1000,
      JSON.stringify(r).slice(0, 80),
    );
  });

  test("a wrong name inside a list is refused though another item's list is empty", () => {
    const items = [{ jobs: [] }, { jobs: [{ title: "text" }] }];
    for (const op of ["ne", "eq"] as const)
      assert.match(problem(items, { where: [{ field: "jobs[*].titel", op, value: "foo" }] }), /jobs\[\*\]\.title/);
  });

  test("integers too large to be exact are not put in order", () => {
    const [low, high] = ["9007199254740992", "9007199254740993"];
    const r = filterAnswer([{ x: high }], { where: [{ field: "x", op: "gt", value: 5 }] });
    assert.deepEqual("filtered" in r && r.filtered, { matched: 0, read: 1, notCompared: 1 });
    assert.match(filterProblem({ where: [{ field: "x", op: "gt", value: low! }] }) ?? "", /must be a number/);
    assert.deepEqual(left([{ x: high }, { x: low }], { sort: "x", limit: 1 }), [{ x: low }]);
    assert.deepEqual(left([{ x: high }, { x: low }], { where: [{ field: "x", op: "eq", value: high! }] }), [
      { x: high },
    ]);
  });

  test("one value's answer of an each: a field its rows lack is said, and conditions still hold", () => {
    const one = (data: unknown, where: Condition[]) => {
      const r = filterAnswer(data, { where, oneRow: true });
      assert.ok("filtered" in r, JSON.stringify(r));
      return [r.value, r.filtered!.noSuchField];
    };
    const none: Condition[] = [{ field: "promotion", op: "exists", value: false }];
    assert.deepEqual(one([{ price: 3 }], none), [[{ price: 3 }], ["promotion"]]);
    assert.deepEqual(one({ price: 3 }, none), [{ price: 3 }, ["promotion"]]);
    assert.deepEqual(one({ price: 3 }, [{ field: "price", op: "gt", value: 5 }]), [[], undefined]);
  });

  test("a field no item has names the fields there are; an empty list has no fields to know", () => {
    const items = [{ id: 1, place: { city: "x" }, teams: [{ name: "y" }], "a.b": 1 }];
    for (const f of [{ where: [{ field: "titel", op: "exists" as const, value: false }] }, { sort: "-titel" }]) {
      const why = problem(items, f);
      assert.match(why, /no item has "titel"/);
      for (const name of ["id", "place.city", "teams[*].name", '["a.b"]']) assert.ok(why.includes(name), why);
    }
    assert.deepEqual(filterAnswer([], { where: [{ field: "titel", op: "eq", value: 1 }] }), {
      value: [],
      filtered: { matched: 0, read: 0 },
    });
    // a field that is there and empty is a field
    assert.deepEqual(ids([{ id: 1, x: null }], { where: [{ field: "x", op: "eq", value: 1 }] }), []);
    const wide = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`field_${i}`, i]));
    assert.ok(problem([wide], { sort: "titel" }).length < 1500, "the names are bounded");
  });

  test("a field that holds objects is refused with the fields inside it, and a list cannot be sorted by", () => {
    const items = [{ place: { city: "London" }, tags: ["a"] }];
    assert.match(problem(items, { where: [{ field: "place", op: "contains", value: "london" }] }), /place\.city/);
    assert.deepEqual(left(items, { where: [{ field: "place", op: "exists" }] }), items);
    assert.match(problem(items, { sort: "tags" }), /"tags".*sort/);
  });

  test("an object with exactly one list is filtered there; none or several is refused", () => {
    const board = { company: "Acme", page: { jobs: [{ t: "a" }, { t: "b" }] } };
    assert.deepEqual(filterAnswer(board, { where: [{ field: "t", op: "eq", value: "b" }] }), {
      value: { company: "Acme", page: { jobs: [{ t: "b" }] } },
      filtered: { matched: 1, read: 2, list: "page.jobs" },
    });
    assert.equal(board.page.jobs.length, 2, "the answer itself is not changed");
    assert.match(problem({ a: [{ x: 1 }], b: [{ x: 1 }] }, { limit: 1 }), /more than one list \(a, b\)/);
    for (const data of [{ id: 1 }, "text", 5, null]) assert.match(problem(data, { limit: 1 }), /not a list/);
    assert.match(problem(["a", "b"], { sort: "x" }), /plain values/);
  });

  test("what is asked is checked and bounded before anything is sent", () => {
    const one = (c: unknown) => filterProblem({ where: [c] } as Filter);
    for (const bad of [
      {},
      "title~x",
      { field: "", op: "eq", value: 1 },
      { field: "a..b", op: "eq", value: 1 },
      { field: "x".repeat(513), op: "eq", value: 1 },
      { field: "a", op: "matches", value: "x" },
      { field: "a", op: "toString", value: "x" },
      { field: "a", op: "eq" },
      { field: "a", op: "eq", value: null },
      { field: "a", op: "eq", value: " " },
      { field: "a", op: "eq", value: {} },
      { field: "a", op: "eq", value: [] },
      { field: "a", op: "eq", value: Number.NaN },
      { field: "a", op: "eq", value: 2 ** 60 },
      { field: "a", op: "eq", value: "x".repeat(501) },
      { field: "a", op: "eq", value: Array.from({ length: 101 }, () => 1) },
      { field: "a", op: "gt", value: "abc" },
      { field: "a", op: "lt", value: true },
      { field: "a", op: "exists", value: "yes" },
    ])
      assert.equal(typeof one(bad), "string", JSON.stringify(bad));
    assert.equal(typeof filterProblem({ where: [] }), "string");
    assert.equal(typeof filterProblem({ where: { field: "a" } } as never), "string");
    assert.equal(
      typeof filterProblem({ where: Array.from({ length: 21 }, () => ({ field: "a", op: "exists" as const })) }),
      "string",
    );
    assert.match(
      filterProblem({
        where: Array.from({ length: 10 }, () => ({ field: "a", op: "eq" as const, value: "x".repeat(450) })),
      })!,
      /4,?000/,
    );
    for (const sort of ["", "-", "a..b", 5, "x".repeat(600)])
      assert.equal(typeof filterProblem({ sort } as Filter), "string", String(sort));
    for (const limit of [0, 1.5, "5", Number.NaN, 1e9])
      assert.equal(typeof filterProblem({ limit } as Filter), "string", String(limit));
    assert.equal(filterProblem({}), undefined);
  });

  test("no value or cell makes it slow", () => {
    const items = Array.from({ length: 2000 }, () => ({ x: `${"1,".repeat(2000)}!`, y: `${"a".repeat(3000)}b` }));
    const started = process.cpuUsage();
    left(items, {
      where: [
        { field: "x", op: "lt", value: 5 },
        { field: "y", op: "contains", value: "(a+)+$" },
      ],
    });
    assert.ok(process.cpuUsage(started).user < 2_000_000, "linear in the answer");
  });
});

test("the CLI's short form: field, operator, value", () => {
  for (const [text, want] of [
    ["title~engineer", { field: "title", op: "contains", value: "engineer" }],
    ["title!~senior", { field: "title", op: "not_contains", value: "senior" }],
    ["title~engineer|developer", { field: "title", op: "contains", value: ["engineer", "developer"] }],
    ["title~a\\|b", { field: "title", op: "contains", value: "a|b" }],
    ["price < 500", { field: "price", op: "lt", value: "500" }],
    ["price<=$1,299", { field: "price", op: "lte", value: "$1,299" }],
    ["posted>2026-12-01", { field: "posted", op: "gt", value: "2026-12-01" }],
    ["rating>=4.5", { field: "rating", op: "gte", value: "4.5" }],
    ["price=1299", { field: "price", op: "eq", value: 1299 }],
    ["price==1299", { field: "price", op: "eq", value: 1299 }],
    ["zip!=007", { field: "zip", op: "ne", value: "007" }],
    ["remote=true", { field: "remote", op: "eq", value: "true" }],
    ["url=https://x.test/?a=b", { field: "url", op: "eq", value: "https://x.test/?a=b" }],
    ['["a=b"].c=x', { field: '["a=b"].c', op: "eq", value: "x" }],
    ["salary", { field: "salary", op: "exists" }],
    ["!salary", { field: "salary", op: "exists", value: false }],
  ] as const)
    assert.deepEqual(whereOf(text), want, text);
});
