/**
 * One runner's part of the suite: `node --import tsx test/shard.ts 2/3 --concurrency 6 [--reserve S] [--list]`.
 *
 * `node --test --test-shard` deals the files out by name, which gave one runner the five longest. Here the
 * longest go first, each to the part with the least so far, and a part starts its longest files first.
 * test/durations.json holds the seconds of the long ones, on Linux or Windows, whichever is slower; any other file, a new one included, counts as `SHORT`.
 * A number that is wrong costs time, never a test: every file is in one part and only one.
 *
 * `--reserve`: test seconds the first part gives up for other work of its runner; the same for every part.
 * `--list` prints the part's files and runs nothing.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** What a file durations.json leaves out takes on average, in seconds, its process's start included. */
const SHORT = 3;

export const durations = (): Record<string, number> =>
  JSON.parse(readFileSync(join(ROOT, "test", "durations.json"), "utf8"));

/** Every test file, as `npm test` finds them, from the repository's root. */
export const testFiles = (): string[] =>
  ["test", "test/edge", "registry/test"].flatMap((dir) =>
    readdirSync(join(ROOT, dir))
      .filter((f) => f.endsWith(".test.ts"))
      .map((f) => `${dir}/${f}`),
  );

/** The files of each of `n` parts, longest first. */
export function parts(files: string[], n: number, reserve = 0, took = durations()): string[][] {
  const all = Array.from({ length: n }, (_, i) => ({ seconds: i ? 0 : reserve, files: [] as string[] }));
  const seconds = (f: string) => took[f] ?? SHORT;
  // by name where two take as long: every runner has to come to the same parts
  for (const f of [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))) {
    const least = all.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.seconds += seconds(f);
    least.files.push(f);
  }
  return all.map((p) => p.files);
}

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { concurrency: { type: "string" }, reserve: { type: "string" }, list: { type: "boolean" } },
  });
  const [, i, n] = (/^(\d+)\/(\d+)$/.exec(positionals[0] ?? "") ?? []).map(Number);
  const concurrency = Number(values.concurrency ?? 1);
  const reserve = Number(values.reserve ?? 0);
  if (!i || !n || i > n || !(concurrency >= 1) || !(reserve >= 0))
    throw new Error("usage: test/shard.ts <part>/<parts> [--concurrency N] [--reserve SECONDS] [--list]");
  const files = parts(testFiles(), n, reserve)[i - 1]!;
  if (values.list) {
    console.log(files.join("\n"));
    return;
  }
  process.exitCode = 1; // until the whole part is known to have passed
  let failed = false;
  run({ files: files.map((f) => join(ROOT, f)), concurrency })
    .on("test:fail", (t) => {
      failed ||= t.todo === undefined;
    })
    .on("test:summary", (s) => {
      // Each file has a summary too; the one of no file is the run's. Node 22 calls a run whose suite hook failed a success.
      if (s.file === undefined) process.exitCode = s.success && !failed ? 0 : 1;
    })
    .compose(spec)
    .pipe(process.stdout);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
