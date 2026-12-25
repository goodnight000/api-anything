/**
 * A view's `where`, `sort` and `limit`: which items of an answer's list go back to the caller. Pure.
 * The conditions can come from an agent acting on page text, so no pattern is ever made from one, and
 * the patterns here read only short cells.
 */
import { compile, type PathStep, parsePath, readPath, step } from "./extract.js";

export const FILTER_OPS = ["contains", "not_contains", "eq", "ne", "gt", "gte", "lt", "lte", "exists"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export type FilterValue = string | number | boolean;

export interface Condition {
  /** a pick path into the item; `[*]`, or a list there, is any of its values; a list of paths, any of theirs */
  field: string | string[];
  op: FilterOp;
  /** a list means any of them; `exists` takes none, or false for the items without the field */
  value?: FilterValue | FilterValue[];
}

export interface Filter {
  /** conditions an item must hold, all of them */
  where?: Condition[];
  /** a field to sort by, `-field` for descending; items with no value to sort by come last */
  sort?: string;
  /** the first n items after sorting; -n the last n, in order */
  limit?: number;
  /**
   * The answer is one value's of an `each` (each.ts): a record is then a row of the list the caller filters, kept
   * or left out whole. Set by the batch, never by a caller.
   */
  oneRow?: true;
}

/** What a filter did, so that what it left is never taken for the whole list. */
export interface Filtered {
  /** items that hold every condition */
  matched: number;
  /** items there were to choose from */
  read: number;
  /** items `limit` kept, when it left some out */
  shown?: number;
  /** the list's path, when the answer is an object with one list in it */
  list?: string;
  /** items left out only because a value was missing or could not be compared */
  notCompared?: number;
  /** items at the end because they have no value `sort` can order */
  unsorted?: number;
  /** alternatives of a condition's `field` list that no item has: the others were searched */
  noSuchField?: string[];
}

export const MAX_CONDITIONS = 20;
export const MAX_FIELDS = 10;
export const MAX_VALUES = 100;
export const MAX_VALUE_CHARS = 500;
export const MAX_FIELD_CHARS = 512;
export const MAX_LIMIT = 100_000;
/** All conditions together, as JSON: a cut answer's `more` repeats them, over REST in an address. */
const MAX_WHERE_BYTES = 4_000;

type Row = Record<string, unknown>;
const isRecord = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const isScalar = (v: unknown): v is FilterValue =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

// --- what a cell is read as ---

/** For matching. Composing takes the square of a run of combining marks, so text with a run no word has is left as it is. */
const fold = (v: FilterValue) => {
  const text = String(v);
  return (/\p{M}{32}/u.test(text) ? text : text.normalize("NFC")).toLowerCase();
};

let codes: Set<string> | undefined;
const isCurrency = (code: string): boolean => {
  codes ??= new Set(Intl.supportedValuesOf("currency"));
  return codes.has(code);
};

const MONEY = String.raw`(?:[A-Za-z]{0,3}\p{Sc}|[A-Z]{3})`;
const NUMBER = new RegExp(
  String.raw`^([+\-−])?\s?(${MONEY})?\s?([+\-−])?(\d+|\d{1,3}(?:,\d{2,3})*,\d{3})?(\.\d+)?\s?(%|${MONEY})?$`,
  "u",
);

/**
 * A number, or text that is one number: a sign, digits with commas between thousands (or lakhs), a point
 * before decimals, and a currency or `%` beside it. Undefined for anything else, a range, `1.2M` and `12,50`
 * included; and for money such as `€1.299`, which is 1299 where the point groups thousands.
 */
function numberOf(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string" || v.length > 64) return undefined;
  const m = NUMBER.exec(v.trim());
  if (!m) return undefined;
  const [, sign, before, inner, whole = "", fraction = "", after] = m;
  if ((!whole && !fraction) || (sign && inner)) return undefined;
  const money = [before, after].filter((x) => x && x !== "%") as string[];
  if (money.some((x) => /^[A-Z]{3}$/.test(x) && !isCurrency(x))) return undefined;
  if (money.length && fraction.length === 4 && /^[1-9]\d{0,2}$/.test(whole)) return undefined;
  const n = Number(`${whole.replaceAll(",", "")}${fraction}`);
  // two such integers can round to one number: an id's order is not known
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) return undefined;
  return sign === undefined && inner === undefined ? n : (sign ?? inner) === "+" ? n : -n;
}

interface IsoDate {
  /** the calendar date as written */
  day: string;
  /** milliseconds, when it has a time: of the instant, or of the clock it shows when it names no offset */
  at?: number;
  offset?: boolean;
}

const ISO =
  /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:[.,](\d{1,9}))?)?\s?(?:(Z)|([+-])(\d\d)(?::?(\d\d))?)?)?$/i;

function dateOf(v: unknown): IsoDate | undefined {
  if (typeof v !== "string" || v.length > 64) return undefined;
  const m = ISO.exec(v.trim());
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s = "0", ms = "0", z, sign, oh, om = "0"] = m;
  const day = `${y}-${mo}-${d}`;
  const midnight = Date.parse(`${day}T00:00:00Z`);
  // Date.parse refuses month 13, and rolls 30 February over
  if (Number.isNaN(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return undefined;
  if (h === undefined) return { day };
  if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 60) return undefined;
  const ahead = sign ? (sign === "-" ? -1 : 1) * (Number(oh) * 60 + Number(om)) : 0;
  const at = midnight + ((Number(h) * 60 + Number(mi) - ahead) * 60 + Number(s) + Number(`0.${ms}`)) * 1000;
  return { day, at, offset: !!(z || sign) };
}

/** Negative, 0 or positive as `a` is before, the same as or after `b`; undefined when that is not known. */
function compareDates(a: IsoDate, b: IsoDate): number | undefined {
  if (a.at === undefined || b.at === undefined) return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
  return a.offset === b.offset ? a.at - b.at : undefined;
}

// --- conditions ---

/** Yes, no, or undefined for a cell that cannot be compared, which never matches. */
type Verdict = boolean | undefined;
const any = (verdicts: Verdict[]): Verdict =>
  verdicts.includes(true) ? true : verdicts.includes(undefined) ? undefined : false;

/** `cell` against `value` in order: as dates when the value is one, else as numbers. */
function compare(cell: FilterValue, value: FilterValue): number | undefined {
  const date = dateOf(value);
  if (date) {
    const got = dateOf(cell);
    return got && compareDates(got, date);
  }
  const [got, want] = [numberOf(cell), numberOf(value)];
  return got === undefined || want === undefined ? undefined : got - want;
}

/** Reads a cell once, then answers for each value asked for. */
type Test = (cell: FilterValue) => (value: FilterValue) => Verdict;
const ordered =
  (holds: (order: number) => boolean): Test =>
  (cell) =>
  (value) => {
    const order = compare(cell, value);
    return order === undefined ? undefined : holds(order);
  };
const contains: Test = (cell) => {
  const text = fold(cell);
  return (value) => text.includes(fold(value));
};
const same: Test = (cell) => {
  const text = fold(cell).trim();
  return (value) => {
    const want = numberOf(value);
    // two texts are never made numbers: "007" and "7" are two ids, "1.10" and "1.1" two versions
    if (want !== undefined && (typeof cell === "number" || typeof value === "number")) {
      const got = numberOf(cell);
      return got === undefined ? undefined : got === want;
    }
    const [a, b] = [dateOf(cell), dateOf(value)];
    if (a && b) {
      const order = compareDates(a, b);
      return order === undefined ? undefined : order === 0;
    }
    return text === fold(value).trim();
  };
};

const TESTS: Record<Exclude<FilterOp, "exists">, { test: Test; not?: true }> = {
  contains: { test: contains },
  not_contains: { test: contains, not: true },
  eq: { test: same },
  ne: { test: same, not: true },
  gt: { test: ordered((o) => o > 0) },
  gte: { test: ordered((o) => o >= 0) },
  lt: { test: ordered((o) => o < 0) },
  lte: { test: ordered((o) => o <= 0) },
};

const isThere = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length);
const listed = <T>(v: T | T[]): T[] => (Array.isArray(v) ? v : [v]);

function verdict(found: unknown, c: Condition): Verdict {
  if (c.op === "exists") return isThere(found) === (c.value !== false);
  if (found === undefined || found === null) return undefined;
  const { test, not } = TESTS[c.op];
  const values = listed(c.value!);
  const held = any(listed(found).map((cell) => (isScalar(cell) ? any(values.map(test(cell))) : undefined)));
  return not && held !== undefined ? !held : held;
}

// --- the check before anything is sent ---

const steps = (path: unknown): PathStep[] | undefined =>
  typeof path === "string" && path.length <= MAX_FIELD_CHARS ? parsePath(path) : undefined;

function conditionProblem(c: Condition | undefined): string | undefined {
  if (!isRecord(c)) return "must be an object {field, op, value}";
  const fields = listed(c.field);
  if (!fields.length || fields.length > MAX_FIELDS || !fields.every(steps))
    return `needs a field: a pick path into the item, at most ${MAX_FIELD_CHARS} characters, or a list of 1 to ${MAX_FIELDS} of them`;
  if (!FILTER_OPS.includes(c.op)) return `needs an op: ${FILTER_OPS.join(", ")}`;
  if (c.op === "exists")
    return c.value === undefined || typeof c.value === "boolean" ? undefined : "exists takes no value, or false";
  const values = listed(c.value);
  if (!values.length || values.length > MAX_VALUES) return `needs a value, or a list of 1 to ${MAX_VALUES} of them`;
  for (const v of values) {
    if (!isScalar(v) || (typeof v === "string" && (!v.trim() || v.length > MAX_VALUE_CHARS)))
      return `needs a value: text of 1 to ${MAX_VALUE_CHARS} characters, a number, or true or false`;
    if (typeof v === "number" && !(Number.isFinite(v) && (Number.isSafeInteger(v) || !Number.isInteger(v))))
      return "has a number too large to be exact: pass it as text";
    if (/^[gl]te?$/.test(c.op) && numberOf(v) === undefined && !dateOf(v))
      return `compares with ${c.op}, so its value must be a number or an ISO date (2026-12-24, 2026-12-24T09:00:00Z)`;
  }
  return undefined;
}

const sortOf = (sort: string) => (sort.startsWith("-") ? { path: sort.slice(1), down: true } : { path: sort });

export function filterProblem({ where, sort, limit }: Filter): string | undefined {
  if (where !== undefined) {
    if (!Array.isArray(where) || !where.length || where.length > MAX_CONDITIONS)
      return `view.where must be a list of 1 to ${MAX_CONDITIONS} conditions {field, op, value}`;
    for (const [i, c] of where.entries()) {
      const why = conditionProblem(c);
      if (why) return `view.where: condition ${i + 1} ${why}`;
    }
    if (new TextEncoder().encode(JSON.stringify(where)).length > MAX_WHERE_BYTES)
      return `view.where must be at most ${MAX_WHERE_BYTES} bytes of JSON`;
  }
  if (sort !== undefined && !(typeof sort === "string" && steps(sortOf(sort).path)))
    return "view.sort must be one field, a pick path into the item, or -field for descending";
  if (limit !== undefined && !(Number.isInteger(limit) && limit !== 0 && Math.abs(limit) <= MAX_LIMIT))
    return `view.limit must be a whole number from 1 to ${MAX_LIMIT}, or negative for the last items`;
  return undefined;
}

// --- the answer's list ---

/** The lists inside an object, each by its path, reached through objects only; stops at `max`. */
export function listsIn(data: Row, max = 6): { path: string; keys: string[]; list: unknown[] }[] {
  const out: { path: string; keys: string[]; list: unknown[] }[] = [];
  const queue: { keys: string[]; value: Row }[] = [{ keys: [], value: data }];
  for (let i = 0; i < queue.length && out.length < max; i++) {
    const { keys, value } = queue[i]!;
    for (const [k, v] of Object.entries(value)) {
      if (out.length >= max) break;
      const at = [...keys, k];
      if (Array.isArray(v)) out.push({ path: at.join("."), keys: at, list: v });
      else if (isRecord(v)) queue.push({ keys: at, value: v });
    }
  }
  return out;
}

const replaced = (v: Row, [key, ...rest]: string[], list: unknown[]): Row => ({
  ...v,
  [key!]: rest.length ? replaced(v[key!] as Row, rest, list) : list,
});

const MAX_NAMES = 40;
/** The paths of the items' values, as a condition's field takes them. */
function namesIn(items: unknown[]): string {
  const names = new Set<string>();
  const add = (v: unknown, path: string, depth: number): void => {
    if (names.size > MAX_NAMES) return;
    const inner = Array.isArray(v) ? v.find(isRecord) : v;
    if (isRecord(inner) && depth < 4)
      for (const [k, x] of Object.entries(inner)) add(x, step(Array.isArray(v) ? `${path}[*]` : path, k), depth + 1);
    else if (path && path.length <= 80) names.add(path);
  };
  for (const item of items.slice(0, 50)) add(item, "", 0);
  const shown = [...names].slice(0, MAX_NAMES).join(", ");
  return shown
    ? `the fields are: ${shown}${names.size > MAX_NAMES ? ", and more" : ""}`
    : "its items are plain values or lists, with no named fields";
}

/** `offices[*].city` where every item's `offices` is there and holds nothing: a field, with no value on this page. */
function emptyList(path: string, items: unknown[]): boolean {
  const list = path.split("[*]")[0]!;
  if (!list || list === path || !parsePath(list)) return false;
  const compiled = compile(list);
  const held = items.map((item) => readPath(item, compiled)).filter((v) => v !== undefined);
  return held.length > 0 && held.every((v) => !isThere(v));
}

/** What the items have at a path; through `[*]`, an empty list says nothing about the names inside it. */
const valuesThere = (path: string, found: unknown[]) =>
  found.filter((v) => v !== undefined && !(path.includes("[*]") && Array.isArray(v) && !v.length));

/** Whether there are items and none has the path. */
const nobodyHas = (path: string, found: unknown[], items: unknown[]) =>
  items.length > 0 && !valuesThere(path, found).length && !emptyList(path, items);

/** Why no item can answer for this field, given what each has there. */
function fieldProblem(path: string, found: unknown[], items: unknown[], use: "compare" | "sort" | "exists") {
  if (!items.length) return undefined;
  const there = valuesThere(path, found);
  if (!there.length && emptyList(path, items)) return undefined;
  if (!there.length) return `no item has ${JSON.stringify(path)}; ${namesIn(items)}`;
  if (use === "exists") return undefined;
  const cells = (use === "compare" ? there.flat() : there).filter((v) => v !== null);
  if (!cells.length || cells.some(isScalar)) return undefined;
  return `${JSON.stringify(path)} holds ${cells.some(isRecord) ? "objects" : "lists"}, with no one value to ${use}${use === "sort" ? " by" : ""}; ${namesIn(items)}`;
}

/** Each item's place in the order, undefined for one with no value of the kind most of them have. */
function sortKeys(found: unknown[]): (number | string | undefined)[] {
  const cells = found.map((v) => (isScalar(v) && v !== "" ? v : undefined));
  const present = cells.filter((v) => v !== undefined).length;
  const kinds = [
    cells.map(numberOf),
    // for an order alone, a date is its midnight and a time that names no offset is UTC
    cells.map((v) => {
      const d = dateOf(v);
      return d && (d.at ?? Date.parse(d.day));
    }),
  ];
  return (
    kinds.find((keys) => keys.filter((k) => k !== undefined).length * 2 > present) ??
    cells.map((v) => (v === undefined ? undefined : String(v)))
  );
}

/**
 * What `f` leaves of an answer, with the counts; an object with exactly one list in it keeps the rest of
 * itself. A problem when the answer cannot be filtered as asked. `lenient`: for an earlier answer that is
 * only compared with, where a field nobody has matches nothing.
 */
export function filterAnswer(
  data: unknown,
  { where, sort, limit, oneRow }: Filter = {},
  lenient = false,
): { value: unknown; filtered?: Filtered } | { problem: string } {
  if (!where && sort === undefined && limit === undefined) return { value: data };
  const inside = isRecord(data) ? listsIn(data) : [];
  if (oneRow && isRecord(data)) {
    const holds = (path: string) => readPath(data, compile(path)) !== undefined;
    const named = (where ?? []).flatMap((c) => listed(c.field)).filter((path) => !holds(path));
    // its own field answers a condition, or it has no list the condition could be about
    if (inside.length !== 1 || named.length < (where ?? []).flatMap((c) => listed(c.field)).length || !where) {
      const one = filterAnswer([data], { where, oneRow });
      if ("problem" in one) return one;
      const filtered = { matched: 1, read: 1, ...one.filtered };
      return { value: filtered.matched ? data : [], filtered };
    }
  }
  const items = Array.isArray(data) ? data : inside.length === 1 ? inside[0]!.list : undefined;
  if (!items)
    return {
      problem:
        inside.length > 1
          ? `view.where, sort and limit need one list, and the answer holds more than one list (${inside.map((l) => (l.path.length > 80 ? `${l.path.slice(0, 80)}…` : l.path)).join(", ")})`
          : "view.where, sort and limit choose from a list, and the answer is not a list",
    };

  const read = (path: string) => {
    const compiled = compile(path);
    return items.map((item) => readPath(item, compiled));
  };
  const checks = (where ?? []).map((c) => {
    const each = listed(c.field).map((path) => ({ path, found: read(path) }));
    // what several fields hold is one list of values; a field an item lacks adds none
    const together = (i: number) => {
      const cells = each.flatMap(({ found }) => found[i]).filter(isThere);
      return cells.length ? cells : undefined;
    };
    return { c, each, found: each.length === 1 ? each[0]!.found : items.map((_, i) => together(i)) };
  });
  const by = sort === undefined ? undefined : { ...sortOf(sort), found: read(sortOf(sort).path) };
  const noSuchField = new Set<string>();
  if (!lenient) {
    for (const { c, each } of checks) {
      const wrong = each.filter(({ path, found }) => nobodyHas(path, found, items));
      // one value's answer cannot tell a misspelled field from one its rows lack: the batch sees every answer
      const known = oneRow || wrong.length < each.length ? each.filter((x) => !wrong.includes(x)) : each;
      if (known !== each) for (const { path } of wrong) noSuchField.add(path);
      for (const { path, found } of known) {
        const why = fieldProblem(path, found, items, c.op === "exists" ? "exists" : "compare");
        if (why) return { problem: `view.where: ${why}` };
      }
    }
    const why =
      by && !(oneRow && nobodyHas(by.path, by.found, items)) && fieldProblem(by.path, by.found, items, "sort");
    if (why) return { problem: `view.sort: ${why}` };
  }

  let notCompared = 0;
  let chosen = items.flatMap((_, i) => {
    const verdicts = checks.map(({ c, found }) => verdict(found[i], c));
    if (verdicts.every((v) => v === true)) return [i];
    if (!verdicts.includes(false)) notCompared++;
    return [];
  });
  const matched = chosen.length;
  let unsorted = 0;
  if (by) {
    const keys = sortKeys(chosen.map((i) => by.found[i]));
    const text = new Intl.Collator("en", { sensitivity: "accent" }).compare;
    const order = (a: number | string, b: number | string) =>
      typeof a === "string" ? text(a, b as string) : a - (b as number);
    const keyed = chosen.map((i, n) => ({ i, key: keys[n] }));
    const last = keyed.filter((x) => x.key === undefined);
    unsorted = last.length;
    chosen = [
      ...keyed.filter((x) => x.key !== undefined).sort((a, b) => order(a.key!, b.key!) * (by.down ? -1 : 1)),
      ...last,
    ].map((x) => x.i);
  }
  if (limit !== undefined) chosen = limit > 0 ? chosen.slice(0, limit) : chosen.slice(limit);

  const left = chosen.map((i) => items[i]);
  const list = Array.isArray(data) ? undefined : inside[0]!;
  return {
    value: list ? replaced(data as Row, list.keys, left) : left,
    filtered: {
      matched,
      read: items.length,
      ...(left.length < matched ? { shown: left.length } : {}),
      ...(list ? { list: list.path } : {}),
      ...(notCompared ? { notCompared } : {}),
      ...(unsorted ? { unsorted } : {}),
      ...(noSuchField.size ? { noSuchField: [...noSuchField] } : {}),
    },
  };
}

// --- the CLI's short form ---

const SHORT: [string, FilterOp][] = [
  ["!~", "not_contains"],
  ["!=", "ne"],
  ["<=", "lte"],
  [">=", "gte"],
  ["==", "eq"],
  ["~", "contains"],
  ["=", "eq"],
  ["<", "lt"],
  [">", "gt"],
];

/** A plain number means the number, so `price=1299` finds "$1,299.00"; "007" and "1.10" stay text. */
const typed = (op: FilterOp, text: string): FilterValue =>
  (op === "eq" || op === "ne") && String(Number(text)) === text && Number.isFinite(Number(text)) ? Number(text) : text;

/**
 * `field~text` as a condition: the first operator outside a quoted key (`["a=b"]`) ends the field, `|`
 * between values, or between fields, means any of them (`\|` is a bar), and a field alone (`!field`) asks whether it is there.
 * What is not one is left for `filterProblem` to refuse.
 */
export function whereOf(text: string): Condition {
  let at = 0;
  let found: [string, FilterOp] | undefined;
  for (; at < text.length; at++) {
    if (text.startsWith('["', at)) {
      const close = text.indexOf('"]', at + 2);
      if (close > 0) at = close + 1;
      continue;
    }
    found = SHORT.find(([sign]) => text.startsWith(sign, at));
    if (found) break;
  }
  const either = (s: string) => s.split(/(?<!\\)\|/).map((v) => v.replaceAll("\\|", "|").trim());
  const fields = (s: string) => {
    const all = s.includes('["') ? [s.trim()] : either(s);
    return all.length === 1 ? all[0]! : all;
  };
  if (!found) {
    const field = text.trim();
    return field.startsWith("!")
      ? { field: fields(field.slice(1)), op: "exists", value: false }
      : { field: fields(field), op: "exists" };
  }
  const [sign, op] = found;
  const values = either(text.slice(at + sign.length)).map((v) => typed(op, v));
  return { field: fields(text.slice(0, at)), op, value: values.length === 1 ? values[0]! : values };
}
