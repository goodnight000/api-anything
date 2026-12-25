/** Short-lived private answers shared by CLI processes and MCP; never part of a spec or report. */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { capOutput, pick, pickEntry, splitRegex, type Truncation } from "./extract.js";
import { type Filter, type Filtered, filterAnswer, filterProblem } from "./filter.js";
import { isSealedText, MAGIC, RESULT_FILE, readSealed, sealing, writeSealed } from "./seal.js";
import { home, withLock, writePrivate } from "./session.js";

export type { Truncation };

/** The items `where`, `sort` and `limit` leave of a list, then each item's `fields`, then the cap. */
export interface ResultView extends Filter {
  fields?: string[];
  maxChars?: number;
}

export interface ResultCursor extends ResultView {
  resultId: string;
  /** Item index, or a character offset when format is json. */
  offset: number;
  format?: "json";
}

export interface FilterNote extends Filtered {
  /** the op pages, and the items read were one page of its list */
  pageOnly?: true;
  /** all of it in a sentence */
  note: string;
}

export interface ResultSlice {
  data: unknown;
  truncated?: string;
  /** the same cut as counts: what the cap kept, and whether the full answer is kept locally */
  truncation?: Truncation;
  resultId?: string;
  /** with where, sort or limit: how many items matched out of how many were read */
  filtered?: FilterNote;
  more?: ResultCursor;
  /** data is a fragment of serialized JSON; concatenate fragments, then JSON.parse. */
  encoding?: "json";
}

export interface GetResultOptions extends ResultView {
  offset?: number;
  format?: "json";
  /** @internal the CLI's exports: the whole projected answer, with what the call said of its limits */
  whole?: boolean;
}

/** What a call said of an answer the site or a bound cut short: kept with it, for an export to repeat. */
export interface AnswerLimits {
  truncated?: string;
  nextPage?: string | number;
  hasMore?: boolean;
  total?: number;
  /** the op pages, whether or not this answer says there is more */
  paged?: true;
  /** a write's answer: no view chooses from it */
  ofWrite?: true;
}

export const RESULT_TTL_MS = 15 * 60_000;
export const RESULT_LIMIT = 20;
export const MIN_RESULT_CHARS = 256;
export const MAX_RESULT_CHARS = 200_000;

interface Kept {
  expiresAt: number;
  data: unknown;
  limits?: AnswerLimits;
}

/**
 * What the kept answers may take on disk together: a new one evicts the oldest to fit, and one over it
 * alone is not kept. Sealed, a file is the JSON in base64 inside an envelope (seal.ts): the JSON gets
 * three quarters, less a margin for the envelope's own fields.
 */
export const RESULT_BYTES = 16 * 1024 * 1024;
const jsonBudget = (sealed: boolean) => (sealed ? Math.floor((RESULT_BYTES - 4096) / 4) * 3 : RESULT_BYTES);

/** One file per answer, so keeping or reading one opens no other. The store's lock is beside this folder. */
const dir = () => join(home(), "results");
const file = (id: string) => join(dir(), `${id}.json`);
/** The one file versions up to 0.8.1 kept every answer in. */
const oldStore = () => join(home(), "results.json");
// A kept answer can be the user's signed-in data, so each is sealed like a snapshot (seal.ts) in a home
// that seals. A key that cannot be had throws (`seals`, or the write), and both callers turn a throw
// into an answer that is not kept, never one kept in plaintext.
const label = (id: string) => `result:${id}`;
/**
 * Whether this home seals, asked before the store's lock is taken: the first answer makes the key,
 * which can wait on the key store for longer than a lock is waited for. It also seals the answers kept
 * before the home had a key.
 */
const seals = () => sealing().sealed;

/**
 * The answer kept under `id`, or undefined when there is none, it expired, or it cannot be opened (sealed
 * with another key, damaged): it is a 15-minute cache, so that is an answer gone, never a failure.
 */
function read(id: string, now: number): Kept | undefined {
  try {
    const r = readSealed<Kept | undefined>(file(id), undefined, label(id), "");
    return r && typeof r === "object" && typeof r.expiresAt === "number" && r.expiresAt > now ? r : undefined;
  } catch {
    return undefined;
  }
}

interface KeptFile {
  path: string;
  /** when its answer was kept: the file's mtime, set as it is written */
  at: number;
  bytes: number;
}

/** Every file of the store's own, newest first: what a crashed write left too, which ages out like the rest. */
function files(): KeptFile[] {
  let names: string[];
  try {
    names = readdirSync(dir());
  } catch {
    return []; // no store
  }
  return names
    .filter((name) => RESULT_FILE.test(name))
    .flatMap((name): KeptFile[] => {
      const path = join(dir(), name);
      try {
        const s = statSync(path);
        return [{ path, at: Math.round(s.mtimeMs), bytes: s.size }];
      } catch {
        return []; // removed meanwhile
      }
    })
    .sort((a, b) => b.at - a.at);
}

// a time ahead of now by as much was set by a clock that has since moved back
const expired = (f: KeptFile, now: number) => Math.abs(now - f.at) >= RESULT_TTL_MS;

/**
 * Under the store's lock: removes the old store, what expired and the oldest past RESULT_BYTES, and
 * answers what is left, newest first. Answers kept in plaintext are a third larger once they are sealed
 * (`seals`), so the limit holds after that too; one that alone is over it goes, and makes no other go.
 */
function alive(now: number): KeptFile[] {
  rmSync(oldStore(), { force: true });
  let bytes = 0;
  return files().filter((f) => {
    const fits = !expired(f, now) && f.bytes <= RESULT_BYTES;
    if (fits) bytes += f.bytes;
    const stays = fits && bytes <= RESULT_BYTES;
    if (!stays) rmSync(f.path, { force: true });
    return stays;
  });
}

/** Under the store's lock: keeps one answer's JSON, then evicts the oldest past RESULT_LIMIT and RESULT_BYTES. */
function keep(id: string, json: string, sealed: boolean, now: number): void {
  const kept = alive(now);
  // A home with no key keeps 0600 plaintext, as its sessions do; `writeSealed` would also give the
  // once-per-process warning, which is about sessions and captures.
  if (sealed) writeSealed(file(id), json, label(id));
  else writePrivate(file(id), json);
  // always after the newest, so answers kept in the same millisecond still leave in order
  const at = new Date(Math.max(now, (kept[0]?.at ?? 0) + 1));
  utimesSync(file(id), at, at);
  let bytes = statSync(file(id)).size;
  kept.forEach((f, i) => {
    bytes += f.bytes;
    if (i + 1 >= RESULT_LIMIT || bytes > RESULT_BYTES) rmSync(f.path, { force: true });
  });
}

/** Whether a file is plaintext: one from a home that had no key when it was written. */
function plain(path: string): boolean {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return false;
  }
  try {
    const b = Buffer.alloc(MAGIC.length);
    return !isSealedText(b.toString("utf8", 0, readSync(fd, b, 0, b.length, 0)));
  } finally {
    closeSync(fd);
  }
}
export function viewProblem(view: ResultView | undefined): string | undefined {
  if (view === undefined) return undefined;
  if (!view || typeof view !== "object" || Array.isArray(view)) return "view must be an object";
  if (
    view.maxChars !== undefined &&
    (!Number.isInteger(view.maxChars) || view.maxChars < MIN_RESULT_CHARS || view.maxChars > MAX_RESULT_CHARS)
  )
    return `view.maxChars must be an integer from ${MIN_RESULT_CHARS} to ${MAX_RESULT_CHARS}`;
  if (view.fields !== undefined) {
    if (
      !Array.isArray(view.fields) ||
      !view.fields.length ||
      view.fields.length > 100 ||
      view.fields.some((p) => typeof p !== "string" || !p.trim() || p.length > 512)
    )
      return "view.fields must contain 1 to 100 non-empty pick paths (at most 512 characters each)";
    // a view's fields come from the agent, which may be acting on page text: a regex there could hang the
    // server on a kept answer (catastrophic backtracking), and no time limit interrupts a running match
    if (view.fields.some((p) => splitRegex(p).regex !== undefined))
      return "view.fields takes pick paths and renames (name=path), not path~regex";
    try {
      for (const p of view.fields) {
        const { path } = pickEntry(p);
        for (const m of path.matchAll(/\["((?:[^"\\]|\\.)*)"\]/g)) JSON.parse(`"${m[1]}"`);
      }
    } catch {
      return "view.fields contains an invalid pick expression";
    }
  }
  return filterProblem(view);
}

// `fields` must not drop items whose selected fields are absent: offsets name the original items.
const project = (value: unknown, fields?: string[]): unknown => (fields ? pick(value, fields, true) : value);
/** What a view's fields leave of an answer, before any cap: for a list, one entry per item. */
export const projectView = (value: unknown, view?: ResultView): unknown => project(value, view?.fields);

// A call-only host offers no get_result or maxChars, so its note names only what a caller can change.
const HOST_HINT = "pass fields to keep fewer fields per item, or narrow the arguments";
const WHERE_HINT = "use where to keep only the items you need, ";

function slice(
  value: unknown,
  opts: GetResultOptions,
  hint = "fields/maxChars to shape output",
  choose = true,
): ResultSlice & { next?: number; format?: "json" } {
  const max = opts.maxChars ?? 20_000;
  const offset = opts.offset ?? 0;
  if (opts.format === "json") {
    const text = JSON.stringify(value) ?? "null";
    // a fragment is at most max chars, so the rest of a long answer never needs measuring
    const data = capOutput(text.slice(offset, offset + max), max).data as string;
    const next = offset + data.length;
    return {
      data,
      encoding: "json",
      ...(next < text.length ? { next, format: "json", truncated: "more local JSON fragments remain" } : {}),
    };
  }
  const rest = Array.isArray(value) ? value.slice(offset) : value;
  const capped = capOutput(rest, max, `${!Array.isArray(value) ? "" : choose ? WHERE_HINT : "use "}${hint}`);
  if (!capped.truncated) return capped;
  if (Array.isArray(rest) && Array.isArray(capped.data)) {
    const n = capped.data.length;
    if (n && capped.data[n - 1] === rest[n - 1]) return { ...capped, next: offset + n };
  }
  // A shortened item/object cannot be skipped without losing its tail. Read its serialized JSON.
  return { ...capped, next: 0, format: "json" };
}

function cursor(id: string, r: ReturnType<typeof slice>, view: ResultView, choose = true): ResultSlice {
  const { next, format, ...out } = r;
  return {
    ...out,
    ...(out.truncation ? { truncation: { ...out.truncation, resultId: id } } : {}),
    resultId: id,
    ...(next !== undefined
      ? {
          more: {
            resultId: id,
            offset: next,
            ...(format ? { format } : {}),
            ...(view.where ? { where: view.where } : {}),
            ...(view.sort !== undefined ? { sort: view.sort } : {}),
            ...(view.limit !== undefined ? { limit: view.limit } : {}),
            ...(view.fields ? { fields: view.fields } : {}),
            ...(view.maxChars !== undefined ? { maxChars: view.maxChars } : {}),
          },
          truncated: `${out.truncated}; use get_result with more (CLI: api-anything result ${id}), or ${choose ? "where/" : ""}fields/maxChars to reshape the kept answer; no site request`,
        }
      : {}),
  };
}

/**
 * A call that keeps nothing still clears the store of what expired, and has plaintext answers sealed once
 * the home has a key (which any command that asks for it does too, so the size is looked at each time).
 * It opens no answer, and asks for the key only for a plaintext one: that question can
 * wait on the key store. No plaintext is written once a home has sealed, so the oldest file tells.
 */
function tidy(now: number): void {
  const all = files();
  try {
    const over = all.reduce((sum, f) => sum + f.bytes, 0) > RESULT_BYTES;
    if (over || existsSync(oldStore()) || all.some((f) => expired(f, now))) withLock(dir(), () => alive(now));
    const oldest = all.findLast((f) => !expired(f, now));
    if (oldest && plain(oldest.path) && seals()) withLock(dir(), () => alive(now));
  } catch {
    // the next call tries again
  }
}
/** Keeps an answer for `get_result`, under the id answered; undefined when it could not be kept. */
export function keepResult(value: unknown, limits?: AnswerLimits, now = Date.now()): string | undefined {
  try {
    const sealed = seals();
    const id = randomUUID();
    const json = JSON.stringify({ expiresAt: now + RESULT_TTL_MS, data: value, limits } satisfies Kept);
    if (Buffer.byteLength(json) > jsonBudget(sealed)) return undefined;
    withLock(dir(), () => keep(id, json, sealed, now));
    return id;
  } catch {
    return undefined;
  }
}

/** What a filter did, as an answer says it: the counts, and a sentence for a reader. */
export function filterNote(f: Filtered, view: ResultView = {}, limits: AnswerLimits = {}): FilterNote {
  const { matched, read, shown } = f;
  const more = limits.hasMore || limits.nextPage !== undefined;
  const pageOnly = more || (limits.paged && limits.hasMore === undefined) || (limits.total ?? 0) > read;
  const note = [
    view.where ? `${matched} of the ${read} items read matched` : `${read} items were read`,
    shown !== undefined ? `these are the ${view.limit! < 0 ? "last" : "first"} ${shown}` : "",
    f.notCompared ? `${f.notCompared} left out had no value that could be compared` : "",
    f.unsorted ? `${f.unsorted} with no value to sort by come last` : "",
    f.noSuchField ? `no item has ${f.noSuchField.join(", ")}, so only the other fields were searched` : "",
    limits.truncated ? `the answer itself is not whole: ${limits.truncated}` : "",
    pageOnly ? `only this page was searched: the list ${more ? "has" : "may have"} more pages` : "",
  ];
  return { ...f, ...(pageOnly ? { pageOnly } : {}), note: note.filter(Boolean).join("; ") };
}

/**
 * Call only after classification, extraction, and any write readback have finished. `chosen`: what the
 * view's where, sort and limit left of `value` (`filterAnswer`), which is still kept whole.
 */
export function resultView(
  value: unknown,
  view: ResultView = {},
  now = Date.now(),
  callOnly = false,
  limits?: AnswerLimits,
  chosen: { value: unknown; filtered?: Filtered } = { value },
): ResultSlice {
  const r = slice(project(chosen.value, view.fields), view, callOnly ? HOST_HINT : undefined, !limits?.ofWrite);
  const { next: _next, format: _format, ...cut } = r;
  const f = chosen.filtered;
  const out = { ...cut, ...(f ? { filtered: filterNote(f, view, limits) } : {}) };
  // Nothing continues a call-only answer, so none is kept for it.
  if (callOnly) return out;
  // a filter that left items out is often the first of several asked of the same answer
  const partly = !!f && (f.shown ?? f.matched) < f.read;
  if (!r.truncated && !partly) {
    tidy(now);
    return out;
  }
  const id = keepResult(value, limits, now);
  if (id !== undefined) return { ...out, ...cursor(id, r, view, !limits?.ofWrite) };
  return r.truncated
    ? { ...out, truncated: `${r.truncated}; local retention failed; the full answer is not available` }
    : out;
}

/** No network, no spec lookup, and no TTL extension on retrieval. */
export function getResult(
  id: string,
  opts: GetResultOptions = {},
  now = Date.now(),
): ({ ok: true; class: "ok" } & ResultSlice & AnswerLimits) | { ok: false; class: "input" | "error"; reason: string } {
  const problem = viewProblem(opts);
  if (problem) return { ok: false, class: "input", reason: problem };
  if (!Number.isSafeInteger(opts.offset ?? 0) || (opts.offset ?? 0) < 0)
    return { ok: false, class: "input", reason: "offset must be a non-negative safe integer" };
  if (opts.format !== undefined && opts.format !== "json")
    return { ok: false, class: "input", reason: "format must be json when supplied" };
  if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, class: "input", reason: "invalid resultId" };
  try {
    seals();
    return withLock(dir(), () => {
      alive(now);
      const found = read(id, now);
      if (!found) return { ok: false, class: "input", reason: "result not found, expired, or evicted" };
      const { paged: _paged, ofWrite: write, ...limits } = found.limits ?? {};
      if (write && (opts.where || opts.sort !== undefined || opts.limit !== undefined))
        return { ok: false, class: "input", reason: "where, sort and limit are for reads: this is a write's answer" };
      const chosen = filterAnswer(found.data, opts);
      if ("problem" in chosen) return { ok: false, class: "input", reason: chosen.problem };
      const value = project(chosen.value, opts.fields);
      const filtered = chosen.filtered ? { filtered: filterNote(chosen.filtered, opts, found.limits) } : {};
      if (opts.whole) return { ok: true, class: "ok", data: value, ...limits, ...filtered };
      if (!Array.isArray(value) && opts.format !== "json" && (opts.offset ?? 0) !== 0)
        return {
          ok: false,
          class: "input",
          reason: "an item offset requires a list; use format json for character offsets",
        };
      // the site's own next page is not a slice's to give: it would skip what is still kept here
      const total = found.limits?.total;
      return {
        ok: true,
        class: "ok",
        ...cursor(id, slice(value, opts, undefined, !write), opts, !write),
        ...filtered,
        ...(total !== undefined ? { total } : {}),
      };
    });
  } catch {
    return { ok: false, class: "error", reason: "could not read the local result store" };
  }
}
