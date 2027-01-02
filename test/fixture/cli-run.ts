/**
 * The CLI for a test, two ways. `cliProcess` starts it as a user does: a second or so of start-up each
 * time, and the only way to see the entry point, signals and what Node itself prints. `cli` runs the same
 * `main` in this process, a few milliseconds, for tests of what a command answers.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli-main.js";
import { homeEnv } from "./home.js";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const CLI = join(ROOT, "src", "cli.ts");

export interface Answer {
  code: number;
  stdout: string;
  stderr: string;
}
/** Variables to set for the run; undefined: one to leave out. */
export type Env = Record<string, string | undefined>;

/** Both runs take api-anything's home, and keep the user's own out of reach. */
const envOf = (home: string, env: Env): Env => ({ ...homeEnv(home), API_ANYTHING_HOME: home, ...env });

/** Runs the CLI as a process of its own. Async on purpose: a fixture server in this one must keep answering. */
export function cliProcess(home: string, args: string[], env: Env = {}, stdin = ""): Promise<Answer> {
  const all: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries(envOf(home, env))) {
    if (value === undefined) delete all[name];
    else all[name] = value;
  }
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--import", "tsx", CLI, ...args],
      { cwd: ROOT, env: all, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    );
    child.stdin!.on("error", () => {}); // it may exit before it reads
    child.stdin!.end(stdin);
  });
}

/** What the run in progress wrote. The test runner reports over the same stdout, outside any run. */
const writing = new AsyncLocalStorage<{ stdout: string; stderr: string }>();
for (const name of ["stdout", "stderr"] as const) {
  const stream = process[name];
  const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const run = writing.getStore();
    if (!run) return write(chunk, ...rest);
    run[name] += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    const done = rest.at(-1);
    if (typeof done === "function") done();
    return true;
  }) as typeof stream.write;
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Runs the CLI in this process, one run at a time: the environment and the exit code are the process's.
 * `stdin` as a stream: one that stays open, for a sign-in window, which any input ends as Enter does.
 */
export function cli(home: string, args: string[], env: Env = {}, stdin: string | Readable = ""): Promise<Answer> {
  const run = last.then(async () => {
    const said = { stdout: "", stderr: "" };
    const vars = envOf(home, env);
    const was = Object.keys(vars).map((name) => [name, process.env[name]] as const);
    const set = (values: Iterable<readonly [string, string | undefined]>) => {
      for (const [name, value] of values) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    };
    const exitCode = process.exitCode;
    process.exitCode = undefined;
    set(Object.entries(vars));
    const input = Object.getOwnPropertyDescriptor(process, "stdin")!;
    Object.defineProperty(process, "stdin", { ...input, get: () => piped });
    const piped = typeof stdin === "string" ? Readable.from([Buffer.from(stdin)]) : stdin;
    try {
      await writing.run(said, () => main(args, CLI));
      return { code: Number(process.exitCode ?? 0), ...said };
    } finally {
      Object.defineProperty(process, "stdin", input);
      set(was);
      process.exitCode = exitCode;
    }
  });
  last = run.catch(() => {});
  return run;
}

/** Each command line answers in a process of its own as it does in this one, exit code and stderr included. */
export async function sameAsStarted(home: string, lines: string[][]): Promise<void> {
  for (let i = 0; i < lines.length; i += 4)
    await Promise.all(
      lines.slice(i, i + 4).map(async (args) => {
        assert.deepEqual(await cliProcess(home, args), await cli(home, args), args.join(" ") || "(no args)");
      }),
    );
}
