/**
 * `call` and `result` as csv, tsv, jsonl or json (`--format`, `--out`): which rows an answer holds,
 * how they are written, and the file they go to.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, linkSync, lstatSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { pickName } from "./extract.js";

const FORMATS = ["csv", "tsv", "jsonl", "json"] as const;
export type Format = (typeof FORMATS)[number];

/** An export that cannot be made as asked, with the step to take. */
export class ExportError extends Error {
  constructor(
    message: string,
    readonly next: string,
  ) {
    super(message);
  }
}

export interface ExportPlan {
  format: Format;
  /** absolute path of the file; without one the rows go to stdout */
  out?: string;
  overwrite: boolean;
}

/**
 * What `--format`, `--out` and `--overwrite` ask for, checked before anything is sent; undefined when the
 * answer is printed as usual. A plain `--format json` is not an export: `result` reads fragments with it.
 */
export function planExport(
  o: { format?: string; out?: string; overwrite?: boolean },
  command: "call" | "result",
): ExportPlan | undefined {
  const help = `api-anything ${command} --help`;
  const named = o.format as Format | undefined;
  if (named !== undefined && !FORMATS.includes(named))
    throw new ExportError(`--format must be ${FORMATS.slice(0, -1).join(", ")} or json, got "${named}"`, help);
  if (o.out === undefined) {
    if (named === "json" && command === "call")
      throw new ExportError(
        "--format json goes with --out: call prints its result as JSON already",
        "leave --format off, or add --out <file> to write the answer's data to a file",
      );
    if (o.overwrite) throw new ExportError("--overwrite replaces the file --out names", help);
    return named === undefined || named === "json" ? undefined : { format: named, overwrite: false };
  }
  const ending = extname(o.out).slice(1).toLowerCase() as Format;
  const format = named ?? (FORMATS.includes(ending) ? ending : undefined);
  if (!format)
    throw new ExportError(
      `--out ${o.out} does not say the format`,
      "end the name in .csv, .tsv, .jsonl or .json, or pass --format csv, tsv, jsonl or json",
    );
  const plan = { format, out: resolve(o.out), overwrite: !!o.overwrite };
  checkTarget(plan.out, plan.overwrite);
  return plan;
}

const taken = (path: string) =>
  new ExportError(`${path} exists already`, "name another file, or pass --overwrite to replace it");

function checkTarget(path: string, overwrite: boolean): void {
  const at = lstatSync(path, { throwIfNoEntry: false });
  if (at && !at.isFile() && !at.isSymbolicLink())
    throw new ExportError(`${path} is not a file`, "name a file for --out; without --out the rows go to stdout");
  if (at && !overwrite) throw taken(path);
  const dir = dirname(path);
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw new ExportError(`there is no folder ${dir}`, "make the folder first, or name a file in one that exists");
  try {
    accessSync(dir, constants.W_OK);
  } catch {
    throw new ExportError(`the folder ${dir} cannot be written to`, "name a file in a folder you can write to");
  }
}

/** Write the file whole under a temporary name beside it, mode 0600, then put it in place. */
export function writeExport(path: string, text: string, overwrite: boolean): void {
  const tmp = join(dirname(path), `.api-anything-${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    if (overwrite) renameSync(tmp, path);
    else
      try {
        // unlike a rename, a link fails when another process made the file meanwhile
        linkSync(tmp, path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") throw taken(path);
        // a file system without hard links
        checkTarget(path, false);
        renameSync(tmp, path);
      }
  } finally {
    rmSync(tmp, { force: true });
  }
}

type Row = Record<string, unknown>;
const isRecord = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** The lists inside an object, each by its path, reached through objects only; stops at `max`. */
function listsIn(data: Row, max = 6): { path: string; list: unknown[] }[] {
  const out: { path: string; list: unknown[] }[] = [];
  const queue: { path: string; value: Row }[] = [{ path: "", value: data }];
  for (let i = 0; i < queue.length && out.length < max; i++) {
    const { path, value } = queue[i]!;
    for (const [k, v] of Object.entries(value)) {
      const at = path ? `${path}.${k}` : k;
      if (Array.isArray(v)) out.push({ path: at, list: v });
      else if (isRecord(v)) queue.push({ path: at, value: v });
    }
  }
  return out;
}

/**
 * The answer's records: a list of objects, the one list of objects inside it (`list` is its path), or an
 * object with no list in it, which is one record. Else why there are none.
 */
function rowsOf(data: unknown): { rows: Row[]; list?: string } | { why: string } {
  if (Array.isArray(data))
    return data.every(isRecord) ? { rows: data } : { why: "the answer is a list whose items are not all objects" };
  if (!isRecord(data))
    return { why: `the answer is ${data == null ? "empty" : `a single ${typeof data}`}, not a list of objects` };
  const lists = listsIn(data);
  if (!lists.length) return { rows: [data] };
  const names = lists
    .slice(0, 5)
    .map((l) => l.path)
    .join(", ");
  if (lists.length > 1) return { why: `the answer holds more than one list (${names}), so its rows are not clear` };
  const { path, list } = lists[0]!;
  return list.every(isRecord)
    ? { rows: list, list: path }
    : { why: `the items of the answer's one list (${path}) are not all objects` };
}

/** Text a spreadsheet reads as a number, sign and grouping included. */
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+|\d{1,3}(,\d{3})+(\.\d+)?)(e[+-]?\d+)?$/i;
/** Text a spreadsheet may run as a formula, the full-width signs some locales accept included. */
const FORMULA = /^\s*[=+\-@＝＋－＠]/;
const guarded = (text: string) => (FORMULA.test(text) && !NUMBER.test(text.trim()) ? `'${text}` : text);

const cellText = (v: unknown): string =>
  v === undefined || v === null ? "" : typeof v === "string" ? guarded(v) : JSON.stringify(v);

/** RFC 4180 quoting; tsv uses the same quoting around its own separator, which spreadsheets and csv readers take. */
function table(rows: Row[], columns: string[], tabs: boolean): string {
  const [separator, end, special] = tabs ? ["\t", "\n", /["\t\r\n]/] : [",", "\r\n", /[",\r\n]/];
  const quoted = (text: string) => (special.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  const line = (cells: string[]) =>
    // a lone empty cell would be a blank line, which readers skip
    `${cells.length === 1 && cells[0] === "" ? '""' : cells.map(quoted).join(separator)}${end}`;
  return [
    line(columns.map(guarded)),
    ...rows.map((row) => line(columns.map((c) => cellText(Object.hasOwn(row, c) ? row[c] : undefined)))),
  ].join("");
}

export interface Rendered {
  text: string;
  rows: number;
  /** the path of the list the rows are, when it is inside the answer */
  list?: string;
}

/** `data` in `format`. `fields`: the view it was projected with, whose order the columns take. */
export function render(data: unknown, format: Format, fields?: string[]): Rendered {
  const found = rowsOf(data);
  if (format === "json")
    return { text: `${JSON.stringify(data ?? null)}\n`, rows: "rows" in found ? found.rows.length : 1 };
  if (format === "jsonl") {
    const items = "rows" in found ? found.rows : Array.isArray(data) ? data : [data ?? null];
    return {
      text: items.map((x) => `${JSON.stringify(x)}\n`).join(""),
      rows: items.length,
      ...("list" in found ? { list: found.list } : {}),
    };
  }
  const projected = fields && !("list" in found);
  const columns = [
    ...new Set(projected ? fields.map(pickName) : "rows" in found ? found.rows.flatMap((r) => Object.keys(r)) : []),
  ];
  const why = "why" in found ? found.why : found.rows.length && !columns.length ? "the answer's objects are empty" : "";
  if ("why" in found || why)
    throw new ExportError(
      `${why}: no ${format} was written`,
      "name the one list or the plain fields to keep with --fields, or use --format jsonl, which takes any answer",
    );
  return {
    text: columns.length ? table(found.rows, columns, format === "tsv") : "",
    rows: found.rows.length,
    ...(found.list !== undefined ? { list: found.list } : {}),
  };
}
