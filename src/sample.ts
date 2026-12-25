/**
 * What an operation's answer looks like, for the author of a program (`response.sample`): the shape of its
 * first records and how its numbers and dates are written, which field names do not say ("1,529,353 ratings",
 * "4.22", a list where one record was expected). A word is cut out unless it is a unit or a month, so no one's
 * text goes into a spec, and a stranger's spec has no sentence for an agent to read.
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
/** Words that say how a number is meant. */
const UNITS =
  /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|mon|tue|wed|thu|fri|sat|sun|am|pm|utc|gmt|usd|eur|gbp|inr|jpy|cad|aud|us|sec|secs|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|months?|years?|yrs?|ago|km|mi|miles?|meters?|ft|sq|sqft|mph|kg|lbs?|oz|kb|mb|gb|tb|px|k|m|b|t|bn|ratings?|reviews?|votes?|views?|pages?|points?|results?|items?|stars?|likes?|comments?|followers|downloads|of|out|st|nd|rd|th|x)$/i;
/** `v` with every other word as "…"; undefined when it has no digit or is too long to be a value. */
function digits(v: string): string | undefined {
  if (v.length > 40 || !/\d/.test(v) || /:\/\/|@/.test(v)) return undefined;
  // letters inside a code (NCT03777852, v3b) are a word too, but one between digits is its form (09:00Z, 2T5)
  const shown = v.replace(/[\p{L}\p{M}]+/gu, (word) => (word.length === 1 || UNITS.test(word) ? word : "…"));
  return shown.replace(/…(?:[\s,;:.'’"()&/-]*…)+/g, "…").trim();
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function text(v: string, field: string): string {
  return (NAMES.test(field) ? undefined : digits(v)) ?? "text";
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
