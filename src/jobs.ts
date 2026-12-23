/**
 * Slow MCP tool calls as jobs. Many clients give up on a tool call after about a minute, and a call
 * that heals or runs the page in the browser, or a sign-in window the user is still using, can take
 * longer. A call still running at its deadline answers with a job id and keeps running; `wait`
 * reads its result later and never runs it again. Jobs live in this process's memory and end with it.
 * A call identical to one still running joins it: a second login opens no second window, and a
 * repeated write is not sent twice.
 */
import { randomBytes } from "node:crypto";

export interface Job<T> {
  id: string;
  /** what the pending answer says about it: what is running, and what not to do meanwhile */
  note: string;
  started: number;
  finished?: number;
  settled: Promise<T>;
}

/**
 * How many calls may run at once across every surface of one server (`serve`'s REST and MCP
 * sessions). Past `max` a new call is refused at once, never queued: a queue would hold a client's
 * request past its own timeout, and it would send the call again.
 */
export class Permits {
  private used = 0;
  constructor(readonly max: number) {}

  /** `n` permits, or undefined when fewer are free; the release returned is safe to call twice. */
  take(n = 1): (() => void) | undefined {
    if (this.used + n > this.max) return undefined;
    this.used += n;
    let held = true;
    return () => {
      if (held) this.used -= n;
      held = false;
    };
  }
}

/** A finished job's result stays readable this long. */
const KEEP_MS = 15 * 60_000;
/** ...and this many are kept: a caller asking for an id nobody named is not a reason to hold them all. */
const MAX_KEPT = 100;

export class Jobs<T> {
  private readonly byId = new Map<string, Job<T>>();
  private readonly running = new Map<string, Job<T>>();

  constructor(readonly waitMs: number) {}

  /**
   * Drops what no caller can still be asking for: entries finished past `KEEP_MS`, and the oldest
   * past `MAX_KEPT`. A server whose callers start distinct calls and never read their ids would
   * otherwise hold every result it ever produced (each one a whole answer) for the life of the process.
   */
  private sweep(): void {
    for (const [k, j] of this.byId)
      if (j.finished !== undefined && Date.now() - j.finished > KEEP_MS) this.byId.delete(k);
    // a Map keeps insertion order, so the first key is the oldest job
    while (this.byId.size > MAX_KEPT) {
      const oldest = this.byId.keys().next();
      if (oldest.done) break;
      this.byId.delete(oldest.value);
    }
  }

  /**
   * Runs `work` under `key`, or joins the job running under it; the result, or the job once `waitMs`
   * passes. A new job first asks `admit` for its permits, held until the work settles: none free is
   * `busy`, and nothing ran. Joining a running job needs none.
   */
  start(
    key: string,
    note: string,
    work: () => Promise<T>,
    admit?: () => (() => void) | undefined,
  ): Promise<{ result: T } | { job: Job<T> } | { busy: true }> {
    let job = this.running.get(key);
    if (!job) {
      this.sweep();
      const release = admit?.();
      if (admit && !release) return Promise.resolve({ busy: true });
      let id = randomBytes(16).toString("hex");
      while (this.byId.has(id)) id = randomBytes(16).toString("hex");
      const settled = work();
      const started: Job<T> = { id, note, started: Date.now(), settled };
      this.running.set(key, started);
      // a rejection is read by whoever waits; with no one waiting it must not crash the server
      settled
        .catch(() => {})
        .finally(() => {
          release?.();
          started.finished = Date.now();
          this.running.delete(key);
        });
      job = started;
    }
    return this.wait(job, this.waitMs);
  }

  /** Wait for the running jobs to settle, for at most `ms`: a server told to stop cuts off no write it can wait for. */
  async idle(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    });
    await Promise.race([Promise.allSettled([...this.running.values()].map((j) => j.settled)), late]);
    clearTimeout(timer);
  }

  /** A job a pending answer named, until 15 minutes after it finished (and the newest `MAX_KEPT`). */
  get(id: string): Job<T> | undefined {
    this.sweep();
    return this.byId.get(id);
  }

  /** The result, once the job finishes within `ms`; else the job, which is from then on found by its id. */
  async wait(job: Job<T>, ms: number): Promise<{ result: T } | { job: Job<T> }> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), ms);
    });
    try {
      const r = await Promise.race([job.settled.then((result) => ({ result })), late]);
      if (r !== "late") return r;
      this.byId.set(job.id, job);
      return { job };
    } finally {
      clearTimeout(timer);
    }
  }
}
