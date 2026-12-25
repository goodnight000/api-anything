/**
 * What an operation's answer looks like, for the author of a program (`response.sample`): the shape of its
 * first records and how its numbers and dates are written, which field names do not say ("1,529,353 ratings",
 * "4.22", a list where one record was expected). Words are cut out, so no one's text goes into a spec.
 */
const MAX_FIELDS = 40;
const MAX_DEPTH = 3;
/** Records looked at: a field the first one lacks is often in the next. */
const LOOK = 8;
/** Fields that name someone or something, or reach them: always words here, whatever the value looks like. */
const NAMES =
  /name|title|label|handle|login|user|seller|author|person|owner|contact|company|player|artist|channel|member|creator|designer|phone|mobile|mail|fax|address|street/i;
/** Names written by the site as keys (a table's rows) are its words too. */
const KEY = /^[\w$-]{1,40}$/;
/** A number, a date or a code, with at most three short words around it: "$1,299.00", "393 pages", "2026-12-24". */
const FORMATTED = /^(?=.*\d)[^A-Za-z\u00c0-\uffff]*(?:[A-Za-z]{1,12}[^A-Za-z\u00c0-\uffff]*){0,3}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function text(v: string, field: string): string {
  if (v.length <= 32 && !NAMES.test(field) && !/:\/\/|@/.test(v) && FORMATTED.test(v)) return v;
  return "text";
}

/** One value standing for all of `values`, found at the same place of several records. */
function merged(values: unknown[], field: string, depth: number): unknown {
  const there = values.filter((v) => v !== null && v !== undefined && v !== "");
  if (!there.length) return null;
  const records = there.filter(isRecord);
  if (records.length) {
    if (depth >= MAX_DEPTH) return {};
    const keys = [...new Set(records.flatMap(Object.keys))].filter((k) => KEY.test(k));
    // records keyed by an id or a name of their own: one shows them all
    const map = keys.length > MAX_FIELDS;
    return Object.fromEntries(
      (map ? keys.slice(0, 1) : keys).map((k) => [
        k,
        merged(
          records.map((r) => r[k]),
          k,
          depth + 1,
        ),
      ]),
    );
  }
  const lists = there.filter(Array.isArray) as unknown[][];
  if (lists.length) {
    const items = lists.flat().slice(0, LOOK);
    return items.length ? [merged(items, field, depth + 1)] : [];
  }
  const first = there.find((v) => typeof v !== "string") ?? there[0];
  // a formatted value says more than a plain one beside it
  if (typeof first === "number") return Number(first.toPrecision(6));
  return typeof first === "string"
    ? (there.map((v) => text(String(v), field)).find((v) => v !== "text") ?? "text")
    : first;
}

/** The most JSON characters a sample may have. */
export const SAMPLE_CHARS = 1_500;

/** Whether `sample` is one `sampleOf` makes: a shared spec's is read by agents, so it may hold no sentence. */
export const isSample = (sample: unknown): boolean =>
  JSON.stringify(sample ?? null).length <= SAMPLE_CHARS && JSON.stringify(sampleOf(sample)) === JSON.stringify(sample);

/** The sample of an answer; undefined when it holds nothing to show. */
export function sampleOf(data: unknown): unknown {
  if (Array.isArray(data)) return data.length ? [merged(data.slice(0, LOOK), "", 1)] : undefined;
  return data === null || data === undefined ? undefined : merged([data], "", 1);
}
