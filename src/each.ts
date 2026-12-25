/**
 * `call_batch`'s `each`: one read for many values of one param, written once and answered as one list.
 * An agent pays for every item it writes and every key it reads back, so thirty lookups cost one item
 * and one table instead of thirty of both. Pure: the calls are `callReads`'.
 */
import type { BatchItem, BatchResult } from "./batch.js";
import { filterAnswer } from "./filter.js";

/** The most calls one batch makes, its `each` values counted. */
export const EACH_MAX = 100;
/** The most JSON characters of rows an `each` item answers with; `view.maxChars` takes its place. */
const EACH_CHARS = 60_000;

export type EachItem = BatchItem & { each?: Record<string, readonly (string | number | boolean)[]> };
type Rows = Record<string, unknown>[];

/** One item's calls: the item itself, or one per different value of its `each`. */
export function expand(
  item: EachItem,
): { param?: string; values: unknown[]; calls: BatchItem[] } | { problem: string } {
  const { each, ...one } = item;
  if (!each) return { values: [undefined], calls: [one] };
  const [entry, ...more] = Object.entries(each);
  if (!entry || more.length) return { problem: "each takes one param and its values: {param: [value, ...]}" };
  const [param, listed] = entry;
  if (one.args && Object.hasOwn(one.args, param)) return { problem: `${param} is in both args and each` };
  const values = [...new Set(listed)];
  return { param, values, calls: values.map((v) => ({ ...one, args: { ...one.args, [param]: v } })) };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The rows one value's answer gives, before the value itself is put beside them. */
const rowsOf = (data: unknown): Rows =>
  Array.isArray(data) ? data.map((x) => (isRecord(x) ? x : { value: x })) : [isRecord(data) ? data : { value: data }];

/** What `view.where` chose, over every answer; a field that none of them has is said, since it may be misspelled. */
function filteredOf(results: BatchResult[]): Pick<BatchResult, "filtered"> {
  const notes = results.flatMap((r) => (r.ok && r.filtered ? [r.filtered] : []));
  if (!notes.length) return {};
  const sum = (k: "matched" | "read") => notes.reduce((n, f) => n + f[k], 0);
  const nobodys = (notes[0]!.noSuchField ?? []).filter((path) => notes.every((f) => f.noSuchField?.includes(path)));
  const pageOnly = notes.some((f) => f.pageOnly);
  const note = [
    `${sum("matched")} of the ${sum("read")} items read matched`,
    nobodys.length ? `no answer has ${nobodys.join(", ")}: check the name against the op's returns` : "",
    pageOnly ? "some lists have more pages, which were not searched (partial)" : "",
  ];
  return {
    filtered: {
      matched: sum("matched"),
      read: sum("read"),
      ...(nobodys.length ? { noSuchField: nobodys } : {}),
      ...(pageOnly ? { pageOnly: true as const } : {}),
      note: note.filter(Boolean).join("; "),
    },
  };
}

/**
 * The answers of an `each` item as one: `data` is every value's rows with the value under the param's name
 * (`<param>Arg` when the rows have a field of that name that says something else). What did not answer is
 * in `failed`, and a value whose own list was cut or has more pages is in `partial`, so nothing is left out
 * unsaid. `view.where` has chosen each answer's rows already; `sort` and `limit` are over all of them, so they
 * are applied again here, and only then is the list cut to size, with the values that lost rows in `omitted`.
 */
export function combine(
  id: string | number,
  item: EachItem,
  param: string,
  values: unknown[],
  results: BatchResult[],
): BatchResult & Record<string, unknown> {
  const answers = results.map((r, i) => ({ r, value: values[i], rows: r.ok ? rowsOf(r.data) : [] }));
  const clashes = answers.some(({ rows, value }) =>
    rows.some((row) => Object.hasOwn(row, param) && String(row[param]) !== String(value)),
  );
  const name = clashes ? `${param}Arg` : param;
  const data: Rows = [];
  const failed: Rows = [];
  const partial: Rows = [];
  for (const { r, value, rows } of answers) {
    if (!r.ok) {
      const { class: cls, reason, retry, retryAfterMs, next, nextCall } = r;
      failed.push({
        [name]: value,
        class: cls,
        ...(reason ? { reason } : {}),
        ...(retry ? { retry } : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        ...(next ? { next } : {}),
        ...(nextCall ? { nextCall } : {}),
      });
      continue;
    }
    data.push(...rows.map((row) => ({ [name]: value, ...row })));
    if (r.hasMore || r.truncated)
      partial.push({
        [name]: value,
        ...(r.nextPage !== undefined ? { nextPage: r.nextPage } : {}),
        ...(r.total !== undefined ? { total: r.total } : {}),
        ...(r.truncated ? { truncated: r.truncated } : {}),
        ...(r.resultId ? { resultId: r.resultId } : {}),
      });
  }
  const healed = results.find((r) => r.healed);
  const { sort, limit } = item.view ?? {};
  // a value's own first n hold the first n of all; the rows of an answer with no list had nothing to be cut from
  const all = data.length ? filterAnswer(data, { sort, limit }) : { value: data };
  if ("problem" in all)
    return {
      ...{ id, site: item.site, op: item.op, ok: false, class: "input" as const, ms: 0 },
      reason: `${all.problem}; sort orders every value's rows together, so fields must include its field`,
      retry: "after_fix",
      next: "add the sort field to view.fields, then send this item again",
      nextCall: { action: "fix_args" },
    };
  const cap = item.view?.maxChars ?? EACH_CHARS;
  const chosen = all.value as Rows;
  let size = 2;
  let fit = 0;
  while (fit < chosen.length) {
    size += JSON.stringify(chosen[fit]).length + 1;
    if (size > cap && fit) break;
    fit++;
  }
  const omitted = [...new Set(chosen.slice(fit).map((row) => row[name]))];
  const ok = !failed.length;
  return {
    id,
    site: item.site,
    op: item.op,
    ok,
    class: results.find((r) => !r.ok)?.class ?? "ok",
    data: chosen.slice(0, fit),
    ms: Math.max(0, ...results.map((r) => r.ms)),
    ...(healed ? { healed: true, heal: healed.heal } : {}),
    ...filteredOf(results),
    ...(failed.length ? { failed } : {}),
    ...(partial.length ? { partial } : {}),
    ...(omitted.length
      ? {
          omitted,
          truncated: `showing ${fit} of ${chosen.length} rows (cap ${cap} chars); omitted lists the values with rows left out`,
          next: "ask for fewer fields, narrow it with view.where or limit, or call again with each set to the omitted values",
        }
      : {}),
  };
}
