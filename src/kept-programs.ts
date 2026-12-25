/**
 * Programs kept to run again (`run_program {keep}`, `api-anything run <name>`): an agent works a job out once,
 * and after that it runs with no agent, from a schedule too. One JSON file each in `<home>/programs`, and
 * beside it what its last `--new` run held, as hashes. A kept program is held to all a program is (program.ts).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as z from "zod";
import { canonical } from "./changes.js";
import { PROGRAM_CODE_CHARS } from "./program.js";
import { home, withLock, writePrivate } from "./session.js";

export const PROGRAM_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const INPUT_CHARS = 64 * 1024;

const Kept = z.object({
  name: z.string().regex(PROGRAM_NAME),
  about: z.string().max(300).optional(),
  code: z.string().min(1).max(PROGRAM_CODE_CHARS),
  /** what the program reads as `input`; a run's own values go over these */
  input: z.record(z.string(), z.unknown()).optional(),
  keptAt: z.string(),
});
export type KeptProgram = z.infer<typeof Kept>;

const dir = () => join(home(), "programs");
const fileOf = (name: string, ending = "json") => {
  if (!PROGRAM_NAME.test(name))
    throw new Error(`a program's name is lowercase letters, digits, - and _ (64 at most), not ${JSON.stringify(name)}`);
  return join(dir(), `${name}.${ending}`);
};
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/** The program of this name; undefined when there is none. */
export function keptProgram(name: string): KeptProgram | undefined {
  let text: string;
  try {
    text = readFileSync(fileOf(name), "utf8");
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
  return Kept.parse(JSON.parse(text));
}

/** Every program that can be read, by name. */
export function keptPrograms(): KeptProgram[] {
  let files: string[];
  try {
    files = readdirSync(dir());
  } catch (e) {
    if (missing(e)) return [];
    throw e;
  }
  return files
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => {
      try {
        return keptProgram(f.slice(0, -5)) ?? [];
      } catch {
        return [];
      }
    });
}

/** Keeps a program; whether another of its name was replaced. What was new to the old one starts again. */
export function keepProgram(p: Omit<KeptProgram, "keptAt">, now = new Date()): { replaced: boolean } {
  const file = fileOf(p.name);
  const before = keptProgram(p.name);
  writePrivate(file, `${JSON.stringify(Kept.parse({ ...p, keptAt: now.toISOString() }), null, 2)}\n`);
  if (before && before.code !== p.code) rmSync(fileOf(p.name, "seen"), { force: true });
  return { replaced: !!before };
}

export function removeProgram(name: string): boolean {
  const there = keptProgramExists(name);
  for (const ending of ["json", "seen"]) rmSync(fileOf(name, ending), { force: true });
  return there;
}

function keptProgramExists(name: string): boolean {
  try {
    readFileSync(fileOf(name));
    return true;
  } catch {
    return false;
  }
}

/**
 * The rows no earlier `--new` run of this program with this input had. `seen` records them, once they are where
 * the user asked for them: a run that could not write its file must not make its rows old.
 * `first`: there was no earlier run, so every row is new. A row is told by all it holds, or by `key`'s value.
 */
export function newRows(
  name: string,
  input: unknown,
  rows: unknown[],
  key?: string,
): { fresh: unknown[]; first: boolean; seen: () => void } {
  // by what it holds, whatever order its fields come in
  const hash = (v: unknown) =>
    createHash("sha256")
      .update(canonical(v) ?? "null")
      .digest("base64url")
      .slice(0, 16);
  const file = fileOf(name, "seen");
  // one record for each input: this week's roles in London are not last week's in Paris
  const run = hash([input, key ?? null]);
  const read = (): Record<string, string[]> => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, string[]>;
    } catch (e) {
      if (missing(e) || e instanceof SyntaxError) return {};
      throw e;
    }
  };
  const before = read()[run];
  const known = new Set(before);
  const id = (row: unknown) =>
    hash(key !== undefined && row && typeof row === "object" ? (row as Record<string, unknown>)[key] : row);
  return {
    fresh: rows.filter((row) => !known.has(id(row))),
    first: before === undefined,
    // read again under the lock: another run of the program may have ended since
    seen: () =>
      withLock(file, () => {
        const all = read();
        // what an earlier run had stays known, so a row that leaves and comes back is not new again
        all[run] = [...new Set([...(all[run] ?? []), ...rows.map(id)])];
        writePrivate(file, JSON.stringify(all));
      }),
  };
}
