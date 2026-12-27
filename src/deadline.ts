/**
 * A time limit on synchronous work: reading a site's answer with a spec's regexes and selectors, and
 * testing a call's args against a spec's patterns. A backtracking regex or a slow selector holds the
 * one thread, so no timer fires while it runs; Node's vm timeout ends it from outside. Node only.
 */
import { createContext, Script } from "node:vm";
import { hold, loadHtml } from "./html.cjs";

/**
 * The limits, in ms; a test shortens them.
 * `read`: one answer, classified and extracted. Measured over the bundled html recipes, on a page
 * that is not of the recipe's own shape: under 1 s for 1.2 MiB of 40,000 elements, under 4 s for 6 MiB
 * at the element budget. On a page of its own shape the slowest are Wikiquote's (a `~` inside `:not()`:
 * 1.8 s on 3,600 quote lists) and Hacker News's (a sibling search per item: 0.3 s on 200 stories, where
 * a page has 30). A page built to be slow, or a spec's regex or selector that is, takes minutes with no limit.
 * `args`: one request built from a call's args, each tested against its param's pattern: half a
 * millisecond at most over the bundled specs. The same test runs again wherever the request is
 * rebuilt, so its limit is small.
 */
export const DEADLINE = { read: 5000, args: 500 };

/** Work that ran past its limit and was stopped. The same work takes as long again: no retry, tier or heal helps. */
export class DeadlineExceeded extends Error {}

const sandbox: { work?: () => unknown } = {};
const context = createContext(sandbox);
const script = new Script("work()");

/**
 * `work()`, stopped with `DeadlineExceeded` when it runs past `ms`. What it throws passes through as
 * it is. A stop skips the `finally` blocks of the work it ends, so only work that leaves nothing half
 * done belongs here; the work may itself call `within`.
 */
export function within<T>(work: () => T, ms: number): T {
  return withinOnce(work, ms);
}

function withinOnce<T>(work: () => T, ms: number, onStart?: () => void): T {
  // inside another limit, that one's caller loads the parser
  if (hold.on) return limited(work, ms);
  Object.assign(hold, { on: true, wanted: false });
  try {
    const done = limited(work, ms);
    if (!hold.wanted) return done;
  } catch (e) {
    if (!hold.wanted) throw e;
  } finally {
    hold.on = false;
  }
  // the work met a page first (it may have caught that): load the parser with no limit on it, and begin again
  loadHtml();
  onStart?.();
  return limited(work, ms);
}

function limited<T>(work: () => T, ms: number): T {
  const outer = sandbox.work;
  sandbox.work = work;
  try {
    return script.runInContext(context, { timeout: ms, displayErrors: false }) as T;
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT")
      throw new DeadlineExceeded(`it took over ${ms} ms and was stopped`);
    throw e;
  } finally {
    sandbox.work = outer;
  }
}

/** What one try may take, in lots of its limit: 7.5 s at worst for args (15 lots), 30 s for a read (6 lots). */
const ARGS_TRIES = [1, 4, 10];
const READ_TRIES = [1, 2, 3];
/** This thread's CPU time so far, in ms; the whole process's where Node has no count per thread (22.13), which is never less. */
const cpuMs = (): number => {
  const { user, system } = (process.threadCpuUsage ?? process.cpuUsage).call(process);
  return (user + system) / 1000;
};

/**
 * `work()`, held to `limit` ms of work. The vm limit is wall-clock time, and on a machine with far more
 * work than cores the thread can wait all of it for its turn: a try that got less than half of `limit` in
 * CPU time says nothing of the work, and it runs again from its start with longer to wait. Work that is
 * slow uses its CPU and is stopped on the first try that lets it, reporting the base limit.
 */
function withinCpu<T>(work: () => T, limit: number, tries: readonly number[]): T {
  let stop: DeadlineExceeded | undefined;
  for (const lots of tries) {
    let before = cpuMs();
    try {
      return withinOnce(work, limit * lots, () => {
        before = cpuMs();
      });
    } catch (e) {
      if (!(e instanceof DeadlineExceeded)) throw e;
      stop ??= e;
      if (cpuMs() - before >= limit / 2) break;
    }
  }
  throw stop;
}

/** `work()`, which tests a call's args against a spec's patterns, held to `DEADLINE.args` of CPU time. */
export const withinArgs = <T>(work: () => T): T => withinCpu(work, DEADLINE.args, ARGS_TRIES);

/** `work()`, which reads a site's answer against a spec's regexes and selectors, held to `DEADLINE.read` of CPU time. */
export const withinRead = <T>(work: () => T): T => withinCpu(work, DEADLINE.read, READ_TRIES);
