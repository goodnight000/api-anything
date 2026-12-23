/**
 * This process's clock, moved on without waiting: a lock's 15 s, a stream's 10 s, a run's 30 s budget and
 * an idle browser's 3 s pass at once, at the length the product gives them. Import it before the wait
 * starts. Only what `src/` waits for is moved: Playwright, Node, Chrome and the fixture keep real time.
 */
import assert from "node:assert/strict";

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realNow = Date.now;

interface Waiting {
  since: number;
  due: number;
  ms: number;
  run: () => void;
}
const waiting = new Map<NodeJS.Timeout, Waiting>();
let ahead = 0;

/** Whether the code that called setTimeout is the product's own. */
function fromSource(): boolean {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 3;
  const caller = new Error().stack?.split("\n")[3] ?? "";
  Error.stackTraceLimit = limit;
  return /[\\/]src[\\/][\w-]+\.ts/.test(caller) && !caller.includes("node_modules");
}

function patchedSetTimeout(fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]): NodeJS.Timeout {
  if (!fromSource()) return realSetTimeout(fn, ms, ...args);
  const timer = realSetTimeout(() => {
    waiting.delete(timer);
    fn(...args);
  }, ms);
  waiting.set(timer, { since: realNow(), due: Date.now() + ms, ms, run: () => fn(...args) });
  return timer;
}
Object.defineProperties(patchedSetTimeout, Object.getOwnPropertyDescriptors(realSetTimeout));
globalThis.setTimeout = patchedSetTimeout as unknown as typeof setTimeout;
globalThis.clearTimeout = ((timer?: NodeJS.Timeout) => {
  if (timer) waiting.delete(timer);
  realClearTimeout(timer);
}) as typeof clearTimeout;
Date.now = () => realNow() + ahead;

const fire = (timer: NodeJS.Timeout) => {
  const w = waiting.get(timer);
  if (!w) return; // cleared by one that fired before it
  waiting.delete(timer);
  realClearTimeout(timer);
  w.run();
};

/** Let `ms` pass: every timer of the product's that is due by then fires now, in order. */
export function pass(ms: number): void {
  ahead += ms;
  const now = Date.now();
  const due = [...waiting].filter(([, w]) => w.due <= now).sort((a, b) => a[1].due - b[1].due);
  for (const [timer] of due) fire(timer);
}

/**
 * `p`, with each of the product's limits of exactly `ms` cut to `after`: for a call into a page that a test
 * made hang, whose 5 s would otherwise be waited out one after the other. The limits are still what ends it.
 */
export async function hurry<T>(p: Promise<T>, ms = 5000, after = 700): Promise<T> {
  const timer = setInterval(() => {
    for (const [t, w] of [...waiting]) if (w.ms === ms && realNow() - w.since >= after) fire(t);
  }, 50);
  try {
    return await p;
  } finally {
    clearInterval(timer);
  }
}

/** Whether the product is waiting on a timer of exactly `ms`: how a poll it is in is told. */
const waitsFor = (ms: number): boolean => [...waiting.values()].some((w) => w.ms === ms);

/**
 * `p`, a call that meets a bot challenge nobody solves: the 15 s its page is given to solve itself pass as
 * soon as a run starts to wait for that, which is the browser layer's only poll every 100 ms.
 */
export async function unsolved<T>(p: Promise<T>): Promise<T> {
  const timer = setInterval(() => waitsFor(100) && pass(15_000), 50);
  try {
    return await p;
  } finally {
    clearInterval(timer);
  }
}

/** `p`, a call that waits 15 s for a lock someone else holds: not settled a second before that, and soon after. */
export async function outwaitsLock<T>(p: Promise<T>): Promise<T> {
  let settled = false;
  const watched = p.finally(() => {
    settled = true;
  });
  watched.catch(() => {});
  const nap = (ms: number) => new Promise((r) => realSetTimeout(r, ms));
  // a lock is asked for again every 250 ms
  for (const end = performance.now() + 20_000; !waitsFor(250) && !settled; await nap(20))
    assert.ok(performance.now() < end, "the call never waited for the lock");
  pass(14_000);
  await nap(400);
  assert.equal(settled, false, "it waits for the other process first");
  pass(1000);
  return watched;
}

/**
 * `p`, a run whose request never comes: the 3 s it gives a quiet page to send it pass once `loaded` says the
 * page is up and its steps have had a moment. Too early costs only time: whatever the page sends starts the 3 s anew.
 */
export async function unmatched<T>(p: Promise<T>, loaded: () => boolean = () => true): Promise<T> {
  let since: number | undefined;
  const timer = setInterval(() => {
    if (since === undefined && loaded()) since = performance.now();
    if (since === undefined || performance.now() - since < 900) return;
    clearInterval(timer);
    pass(3500);
  }, 50);
  try {
    return await p;
  } finally {
    clearInterval(timer);
  }
}
