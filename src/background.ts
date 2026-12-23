/**
 * Background verification (docs/REGISTRY.md "Verification by the crowd"): an idle MCP server asks the
 * registry for candidates this install has not reported, calls each with its published args over plain
 * HTTP with no cookies and no session values (clean.ts), only to public addresses, and reports the
 * outcome. Only with `verify` on in settings.json (its own answer, after a yes to sharing). At most 20 a
 * day, and after a round with nothing to run no server of the home asks for 15 minutes. A candidate that needs the browser (minTier above 1) is skipped: plain HTTP
 * would fail it whether it works or not.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { cleanCall } from "./clean.js";
import { loadSettings, localOnly } from "./identity.js";
import { siteFetch } from "./proxy.js";
import { registryRequest } from "./registry.js";
import { type ServedSite, type VerifyJob, versionHashText } from "./registry-api.js";
import { flushReports, outcomeOf, queueReport, withSignal } from "./report.js";
import { home, readJson, safeName, withLock, writePrivate } from "./session.js";
import { type Operation, parseSite } from "./spec.js";
import { cooling } from "./store.js";
import { vetShared } from "./vet.js";

export const DAILY_JOBS = 20;
/** How long this home's servers leave the registry alone after an answer with nothing to run, or none. */
const ASK_EVERY_MS = 15 * 60_000;
const capFile = () => join(home(), "verify-jobs.json");

/** Today's count of jobs run, and when this home's servers may ask for more (ms since the epoch). */
interface Cap {
  day?: string;
  count?: number;
  nextAsk?: number;
}

/** Read and rewrite the cap under its lock; `fn` gets today's count, and answers what to write, if anything. */
function updateCap(now: Date, fn: (c: { count: number; nextAsk: number }) => Partial<Cap> | undefined): boolean {
  const day = now.toISOString().slice(0, 10);
  return withLock(capFile(), () => {
    let c: Cap;
    try {
      c = readJson<Cap>(capFile(), {});
    } catch {
      c = {};
    }
    const today = { count: c.day === day ? (c.count ?? 0) : 0, nextAsk: c.nextAsk ?? 0 };
    const next = fn(today);
    if (next) writePrivate(capFile(), JSON.stringify({ day, ...today, ...next }));
    return !!next;
  });
}

/** Count one job against today's cap; false when today's are spent. */
const spend = (now: Date) => updateCap(now, ({ count }) => (count < DAILY_JOBS ? { count: count + 1 } : undefined));

/**
 * Whether to ask the registry for jobs now: some of today's cap is left, and no server of this home asked
 * within `everyMs`. The next ask is put off before this one goes, so servers idle together ask once.
 */
const mayAsk = (now: Date, everyMs: number) =>
  updateCap(now, ({ count, nextAsk }) => {
    const wait = nextAsk - now.getTime();
    // a wait longer than the interval was set by a clock that has since moved back
    if (count >= DAILY_JOBS || (wait > 0 && wait <= everyMs)) return undefined;
    return { nextAsk: now.getTime() + everyMs };
  });

/**
 * The candidate a job names: the job's own copy when it hashes to the job's hash, else the version the
 * registry serves for its site, which is only each op's best (a registry that sends no copy). Not
 * installed, and held to the shared rules.
 */
async function candidate(
  job: VerifyJob,
  sites: Map<string, Promise<ServedSite>>,
  signal?: AbortSignal,
): Promise<{ site: string; op: Operation } | undefined> {
  const name = safeName(job.site);
  let found: { baseUrl: string; operation: Operation } | undefined;
  const sent = job.operation;
  if (sent && job.baseUrl && createHash("sha256").update(versionHashText(name, sent)).digest("hex") === job.hash)
    found = { baseUrl: job.baseUrl, operation: sent };
  else {
    if (!sites.has(name)) sites.set(name, registryRequest<ServedSite>(`/v1/sites/${name}`, { signal }));
    const served = await sites.get(name)!;
    const op = served.operations?.find((o) => o.hash === job.hash && o.operation?.name === job.op);
    if (op) found = { baseUrl: served.baseUrl, operation: op.operation };
  }
  if (!found || found.operation.name !== job.op) return undefined;
  const site = parseSite({ name, baseUrl: found.baseUrl, operations: [found.operation] });
  if (vetShared(site).errors.length) return undefined;
  return { site: name, op: site.operations[0]! };
}

/**
 * One round: the jobs the registry has for this install, today's cap allowing. `askEveryMs`: how long
 * every server of this home waits after a round that ran none (default: no wait). Never throws.
 */
export async function verifyCandidates(
  o: { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: Date; minIntervalMs?: number; askEveryMs?: number } = {},
): Promise<number> {
  // its own setting: sharing alone never sends this install's network to call other people's ops
  const s = loadSettings();
  if (!s.share || !s.verify || localOnly()) return 0;
  let ran = 0;
  try {
    if (!mayAsk(o.now ?? new Date(), o.askEveryMs ?? 0)) return 0;
    const { jobs } = await registryRequest<{ jobs?: VerifyJob[] }>(`/v1/verify-jobs?limit=${DAILY_JOBS}`, {
      signed: true,
      signal: o.signal,
    });
    // one fetch of a site per round, however many of its candidates there are
    const sites = new Map<string, Promise<ServedSite>>();
    for (const job of jobs ?? []) {
      if (o.signal?.aborted) break;
      const c = await candidate(job, sites, o.signal).catch(() => undefined);
      // a site that said stop (a limit, a block) is left alone here too
      if (!c?.op.readOnly || c.op.minTier > 1 || cooling(c.site, c.op.name)) continue;
      if (!spend(o.now ?? new Date())) break;
      const fetchImpl = o.fetchImpl ?? siteFetch;
      const r = await cleanCall(c.op, job.args ?? {}, {
        site: c.site,
        fetchImpl: o.signal ? withSignal(fetchImpl, o.signal) : fetchImpl,
        minIntervalMs: o.minIntervalMs,
        publicOnly: true,
      });
      ran++;
      // the site's consent step answered, not the candidate: nothing to report about the version
      const outcome = r.wall ? undefined : outcomeOf(r.class);
      if (outcome) queueReport({ hash: job.hash, outcome, tier: 1, ms: r.ms });
    }
  } catch {
    // the registry could not be reached, or the home cannot be written: a later round asks again
  }
  try {
    // there may be more where these came from, and a round cut short says nothing: no wait
    if (o.askEveryMs && (ran || o.signal?.aborted)) updateCap(o.now ?? new Date(), () => ({ nextAsk: 0 }));
  } catch {
    // the wait stands
  }
  await flushReports(o.signal).catch(() => undefined);
  return ran;
}

const CLAIMS_EVERY_MS = 6 * 60 * 60_000;
let claimsAt = 0;

/** Whether an idle round asks the registry about this install's claims: at most every 6 hours. */
function claimsDue(now = Date.now()): boolean {
  if (now - claimsAt < CLAIMS_EVERY_MS) return false;
  claimsAt = now;
  return true;
}

/**
 * Runs `verifyCandidates` once the server has been idle for `idleMs`, then answers any claim the
 * registry asks for (`answerClaims`, at most every 6 hours), and flushes reports every
 * `everyMs`. `touch` marks activity; `stop` ends it and the round in flight.
 */
export function idleWork(o: { idleMs?: number; everyMs?: number } = {}): { touch: () => void; stop: () => void } {
  const idleMs = o.idleMs ?? 60_000;
  const stopper = new AbortController();
  let last = Date.now();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    if (Date.now() - last < idleMs) return void flushReports(stopper.signal).catch(() => undefined);
    busy = true;
    void verifyCandidates({ signal: stopper.signal, askEveryMs: ASK_EVERY_MS })
      .then(async () => {
        if (claimsDue()) await (await import("./share.js")).answerClaims(undefined, stopper.signal);
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false;
        last = Date.now();
      });
  }, o.everyMs ?? 5_000);
  timer.unref();
  return {
    touch: () => {
      last = Date.now();
    },
    stop: () => {
      clearInterval(timer);
      stopper.abort();
    },
  };
}
