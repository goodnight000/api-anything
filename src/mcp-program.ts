/** The MCP tool `run_program`: what a program (`program.ts`) may read, and where its result goes. */
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as z from "zod";
import { type CallOptions, type CallResult, call, signedOutRead } from "./execute.js";
import { capOutput } from "./extract.js";
import { ExportError, planExport, render, writeExport } from "./format.js";
import { type Answer, PROGRAM_CODE_CHARS, PROGRAM_READS, type Read, runProgram, Turns } from "./program.js";
import { siteSignatures } from "./signature.js";
import { loadSite } from "./store.js";

/** The most JSON characters of a result an agent is handed; a longer one belongs in a file. */
const RESULT_CHARS = 60_000;
/** A program is often the second look at what the first one read: a signed-out answer this fresh is used again. */
const REUSE_MS = 5 * 60_000;
/** Kept answers together, in JSON characters: one job's boards must outlast the hundred details it reads next. */
const KEPT_CHARS = 100_000_000;
const KEPT_ANSWERS = 500;

export const PROGRAM_INPUT = {
  code: z.string().min(1).max(PROGRAM_CODE_CHARS),
  save: z.string().min(1).max(120).optional().describe("jobs.csv, .tsv, .json or .jsonl"),
  fresh: z.boolean().optional().describe("do not reuse reads of the last 5 minutes"),
};
export type ProgramInput = { code: string; save?: string; fresh?: boolean };

export const PROGRAM_DESCRIPTION = `Do a job of more than one read as one JavaScript program, an async function body:
await api["site"].op({args}) -> its whole answer, as list_operations shows it, or throws
await each(values, fn) -> [{value, data} or {value, error}], side by side
await all(api["site"].op, {args}, maxPages?) -> every page's items
console.log; no fetch, files or imports.
Loop, join, filter and check in code, then return the finished rows, small, and any errors. save writes what you return to a new file in the user's folder and answers with the row count and first rows: use it when the user wants a file. Reads only, at most ${PROGRAM_READS}.`;

/** Where a program's file goes: the server's files directory, else the project folder a stdio server was started in. */
export function projectFolder(cwd = process.cwd()): string | undefined {
  const dir = resolve(cwd);
  return dir === dirname(dir) || dir === resolve(homedir()) ? undefined : dir;
}

export interface ProgramDeps {
  /** pulls a site that is not installed; why it cannot, else nothing */
  install: (site: string) => Promise<string | undefined>;
  callOp?: typeof call;
  filesDir?: string;
  saveDir?: string;
  /** how many signed-out reads of one site run at once */
  width: number;
}

export function programRunner(deps: ProgramDeps) {
  const kept = new Map<string, { at: number; answer: Promise<Answer>; chars: number }>();
  /** files this server wrote, as it left them: only such a file may be written over */
  const written = new Map<string, string>();
  /** Which file is at a path, and in what state; undefined when there is none. */
  const stateOf = (path: string): string | undefined => {
    const s = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    return s && `${s.dev} ${s.ino} ${s.size} ${s.mtimeNs}`;
  };
  const ours = (path: string): boolean => written.has(path) && written.get(path) === stateOf(path);
  const callOp = deps.callOp ?? call;

  /** `keeps`: asked once there is an answer, whether another program may have it. */
  function reuse(key: string, make: () => Promise<Answer>, keeps: () => boolean, fresh: boolean): Promise<Answer> {
    const now = Date.now();
    for (const [k, v] of kept) if (now - v.at > REUSE_MS) kept.delete(k);
    const held = kept.get(key);
    if (held && !fresh) return held.answer;
    const answer = make();
    const entry = { at: now, answer, chars: 0 };
    kept.delete(key);
    kept.set(key, entry);
    answer.then(
      (a) => {
        if (!keeps()) {
          if (kept.get(key) === entry) kept.delete(key);
          return;
        }
        entry.chars = JSON.stringify(a.data).length;
        let chars = [...kept.values()].reduce((n, e) => n + e.chars, 0);
        for (const [k, e] of kept) {
          if (chars <= KEPT_CHARS && kept.size <= KEPT_ANSWERS) break;
          kept.delete(k);
          chars -= e.chars;
        }
      },
      // a failure is no answer to use again
      () => kept.get(key) === entry && kept.delete(key),
    );
    return answer;
  }

  function target(save: string): { path: string; plan: NonNullable<ReturnType<typeof planExport>> } {
    const dir = deps.filesDir ?? deps.saveDir;
    if (dir === undefined)
      throw new ExportError(
        "this server has no folder to save in",
        "return the rows instead, or have the user start it with --files-dir <folder>",
      );
    if (save !== basename(save) || /[\\/:]/.test(save) || save.startsWith("."))
      throw new ExportError(`save takes a plain file name, not ${JSON.stringify(save)}`, 'such as "jobs.csv"');
    const path = join(dir, save);
    return { path, plan: planExport({ out: path, overwrite: ours(path) }, "call")! };
  }

  return async ({ code, save, fresh = false }: ProgramInput): Promise<Record<string, unknown> & { ok: boolean }> => {
    const to = save === undefined ? undefined : target(save);
    const turns = new Turns(deps.width);
    const installed = new Map<string, Promise<string | undefined>>();
    const healed: Record<string, unknown>[] = [];
    const again = new Set<string>();
    const read: Read = async (site, op, args) => {
      if (!installed.has(site)) installed.set(site, deps.install(site));
      const missing = await installed.get(site);
      if (missing) throw new Error(missing);
      const spec = loadSite(site)!.site;
      const found = spec.operations.find((o) => o.name === op);
      // the names it could have used, so the next program is right without another look
      if (!found)
        throw new Error(
          `${site} has no operation ${op}. It has:\n${siteSignatures(
            spec,
            spec.operations.filter((o) => o.readOnly),
          )}`,
        );
      if (!found.readOnly) throw new Error(`${site}.${op} is a write: a program only reads`);
      // a browser's own profile may be signed in where the session here is not
      let plain = false;
      const ask = async (): Promise<Answer> => {
        const opts: CallOptions = {
          whole: true,
          allowWrites: false,
          ...(deps.filesDir !== undefined ? { filesDir: deps.filesDir } : {}),
        };
        const r: CallResult = await turns.take(site, op, () => callOp(site, op, args, opts));
        plain = (r.tier ?? 1) === 1;
        if (r.healed) healed.push({ site, op, ...r.heal });
        if (!r.ok)
          throw new Error([`${site}.${op}: ${r.class}: ${r.reason ?? "failed"}`, r.next].filter(Boolean).join(". "));
        return {
          data: r.data ?? null,
          ...(r.nextPage !== undefined ? { nextPage: r.nextPage } : {}),
          ...(r.hasMore !== undefined ? { hasMore: r.hasMore } : {}),
          ...(r.total !== undefined ? { total: r.total } : {}),
          ...(found.paging ? { pageParam: found.paging.param } : {}),
        };
      };
      if (!signedOutRead(site, op)) return ask();
      const key = JSON.stringify([spec.name, op, Object.entries(args).sort(([a], [b]) => (a < b ? -1 : 1))]);
      // a program asked for fresh answers still reads each thing once
      const first = fresh && !again.has(key);
      again.add(key);
      return reuse(key, ask, () => plain && signedOutRead(site, op), first);
    };
    const r = await runProgram(code, read).finally(() => turns.close());
    const about = {
      ...(r.log.length ? { log: r.log } : {}),
      ...(healed.length ? { healed } : {}),
    };
    if (!r.ok)
      return { ok: false, class: "error", reason: r.error, ...about, next: "fix the program and run it again" };
    if (!to) {
      const { data, truncated } = capOutput(r.value, RESULT_CHARS, "return fewer fields or rows, or pass save");
      return { ok: true, data: data ?? null, ...(truncated ? { truncated } : {}), ...about };
    }
    const { text, rows } = render(r.value, to.plan.format);
    // asked again: the program may have run for minutes
    writeExport(to.path, text, ours(to.path));
    written.set(to.path, stateOf(to.path)!);
    const first = Array.isArray(r.value) ? r.value.slice(0, 3) : r.value;
    return { ok: true, saved: to.path, rows, first: capOutput(first, 2_000).data, ...about };
  };
}
