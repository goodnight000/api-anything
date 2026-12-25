/**
 * `run_program`: a short program an agent writes, which reads operations, joins and filters what they
 * answer, and returns only the result. One program takes the place of many calls whose answers the agent
 * would each read. It runs in a thread of its own, in a JavaScript engine that can reach nothing here
 * (`program-worker.ts`); this side answers its reads, holds its limits and ends it.
 */
import { Worker } from "node:worker_threads";
import { type CallResult, readsTogether } from "./execute.js";
import type { FromProgram, ProgramStart, ToProgram } from "./program-worker.js";

export const PROGRAM_READS = 200;
export const PROGRAM_CODE_CHARS = 100_000;
const LIMITS = { totalMs: 5 * 60_000, cpuMs: 20_000, memoryBytes: 512 * 1024 * 1024 };
/** The most one read hands a program, as JSON text. */
const ANSWER_CHARS = 64 * 1024 * 1024;
const LOG_LINES = 200;
const LOG_CHARS = 20_000;

/** What a read gives a program: the op's whole data, and what its list says of further pages. */
export interface Answer {
  data: unknown;
  nextPage?: unknown;
  hasMore?: boolean;
  total?: number;
  /** the param that takes `nextPage` */
  pageParam?: string;
}
/** Answers one read, or throws why not, in words for the program's author. */
export type Read = (site: string, op: string, args: Record<string, unknown>) => Promise<Answer>;

export type ProgramResult = { log: string[]; reads: number } & (
  | { ok: true; value: unknown }
  | { ok: false; error: string }
);

const HERE = import.meta.url;
/** Beside this file: TypeScript when run from source, else the built entry. */
const WORKER = new URL(HERE.endsWith(".ts") ? "./program-worker.ts" : "./program-worker.js", HERE);

export function runProgram(
  code: string,
  read: Read,
  limits: Partial<typeof LIMITS> = {},
  input: Record<string, unknown> = {},
): Promise<ProgramResult> {
  const { totalMs, cpuMs, memoryBytes } = { ...LIMITS, ...limits };
  const log: string[] = [];
  let logged = 0;
  let reads = 0;
  return new Promise((resolve) => {
    const worker = new Worker(WORKER, {
      workerData: { code, input: JSON.stringify(input), cpuMs, memoryBytes } satisfies ProgramStart,
      // nothing of this process is the program's to see, even if it left its engine
      env: {},
      stdout: true,
      stderr: true,
    });
    let over = false;
    const finish = (r: { ok: true; value: unknown } | { ok: false; error: string }) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve({ log, reads, ...r });
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: `the program took more than ${Math.round(totalMs / 1000)} s and was stopped` }),
      totalMs,
    );
    const answer = (m: ToProgram) => {
      if (!over) worker.postMessage(m);
    };
    worker.on("message", (m: FromProgram) => {
      if (over) return;
      if ("log" in m) {
        if (log.length < LOG_LINES && logged < LOG_CHARS) log.push(m.log.slice(0, LOG_CHARS - logged));
        logged += m.log.length;
      } else if ("done" in m) {
        if ("error" in m) return finish({ ok: false, error: m.error });
        try {
          finish({ ok: true, value: m.value === undefined ? undefined : (JSON.parse(m.value) as unknown) });
        } catch {
          finish({ ok: false, error: "what the program returned is not JSON" });
        }
      } else if (++reads > PROGRAM_READS)
        answer({ read: m.read, error: `a program makes at most ${PROGRAM_READS} reads` });
      else
        void (async () => {
          try {
            const text = JSON.stringify(await read(m.site, m.op, JSON.parse(m.args) as Record<string, unknown>));
            if (text.length > ANSWER_CHARS)
              throw new Error(`${m.site}.${m.op}: the answer is ${text.length} characters, too much for a program`);
            answer({ read: m.read, answer: text });
          } catch (e) {
            answer({ read: m.read, error: String((e as Error)?.message ?? e) });
          }
        })();
    });
    worker.on("error", (e: Error) => finish({ ok: false, error: `the program stopped: ${e.message}` }));
    worker.on("exit", () => finish({ ok: false, error: "the program stopped before it answered" }));
  });
}

/**
 * Which of a program's reads run at once: up to `width` of a site's that may overlap (`readsTogether`),
 * else one at a time, in the order asked. Once a site refuses one or needs a browser, one at a time.
 */
export class Turns {
  private readonly sites = new Map<
    string,
    {
      running: number;
      together: boolean;
      queue: { op: string; start: () => void; stop: () => void }[];
      single: boolean;
    }
  >();
  private over = false;
  constructor(private readonly width: number) {}

  /** The program ended: reads still queued are not sent. */
  close(): void {
    this.over = true;
    for (const s of this.sites.values()) for (const waiting of s.queue.splice(0)) waiting.stop();
  }

  async take(site: string, op: string, work: () => Promise<CallResult>): Promise<CallResult> {
    const key = site.toLowerCase();
    let s = this.sites.get(key);
    if (!s) {
      s = { running: 0, together: true, queue: [], single: false };
      this.sites.set(key, s);
    }
    const mine = s;
    await new Promise<void>((start, reject) => {
      const stop = () => reject(new Error("the program had ended: this read was not sent"));
      if (this.over) return stop();
      mine.queue.push({ op, start, stop });
      this.next(site, mine);
    });
    let r: CallResult | undefined;
    try {
      r = await work();
      return r;
    } finally {
      mine.running--;
      if (r?.class === "rate" || r?.class === "blocked" || (r?.tier ?? 1) > 1) mine.single = true;
      this.next(site, mine);
    }
  }

  private next(site: string, s: NonNullable<ReturnType<typeof this.sites.get>>): void {
    while (s.queue.length) {
      const together = !s.single && this.width > 1 && readsTogether(site, s.queue[0]!.op);
      if (s.running && !(together && s.together && s.running < this.width)) return;
      s.together = together;
      s.running++;
      s.queue.shift()!.start();
    }
  }
}
