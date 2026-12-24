/**
 * call(): the execution ladder (DESIGN.md "Execution ladder"), the classifier-driven actions,
 * the heal-loop guards, and the write rules. Always sends the stored template first; healing is
 * reactive only.
 */
import { createHash, randomBytes } from "node:crypto";
import { AttachError, attached, browseEnv, browseMode, browseName, sessionsRefusal, userSessions } from "./attach.js";
import {
  browserAvailable,
  PAGE_FETCH_TIMEOUT_MS,
  type PageFetchResult,
  PageUnreachable,
  ProfileInUse,
  pageFetch,
  profileCookies,
} from "./browser.js";
import { BudgetSpent, burstOf, limited, PaceConfigError, type SendBudget, StoppedWaiting, sitePace } from "./budget.js";
import { type Changes, capChanges, changesOf } from "./changes.js";
import { type Class, judge, signedInRead } from "./classify.js";
import { asText, fillTemplate, holdsRef, slotRefs } from "./codec.js";
import { DEADLINE, DeadlineExceeded, within, withinArgs } from "./deadline.js";
import { getPath, isEmpty, MAX_PAGE_ELEMENTS, withinRange } from "./extract.js";
import { answersFile, type FileData, fileCap, hideName, isFileRead, tierTwoOnly } from "./files.js";
import { filterAnswer } from "./filter.js";
import {
  type Attempt,
  challengePage,
  consentAttempt,
  cutShort,
  fillTrigger,
  firedNothing,
  type HealResult,
  healOperation,
  judgeExchange,
  learnedNothing,
  PROFILE_HINT,
  pageDown,
  profileDir,
  runOpTrigger,
  type TriggerRun,
  templateChanges,
  triggerRefusal,
} from "./heal.js";
import {
  AddressRefused,
  BadHeader,
  BodyTooLarge,
  BrokenCompression,
  buildRequest,
  carriesSessionRefs,
  exampleArgs,
  MAX_BODY_BYTES,
  nextHop,
  pace,
  ReadWrites,
  RedirectRefused,
  refuseCleartextHop,
  refusePrivate,
  refusePrivateHop,
  requestArgs,
  type Sent,
  unknownArgs,
  withDefaults,
} from "./http.js";
import { loadSettings, localOnly, localOnlyOff } from "./identity.js";
import { LockBusy } from "./lock.js";
import { derive, LookupFailed, sendDerived } from "./lookup.js";
import { profileHolds } from "./profile-state.js";
import { CleartextRefused, refuseCleartext } from "./proxy.js";
import {
  type AnswerLimits,
  type FilterNote,
  filterNote,
  keepResult,
  projectView,
  type ResultCursor,
  type ResultSlice,
  type ResultView,
  resultView,
  type Truncation,
  viewProblem,
} from "./results.js";
import { type Delivery, deliver, filesDirectory } from "./savefile.js";
import { SealError } from "./seal.js";
import { credentialArgs, isCredential, redact } from "./secrets.js";
import {
  boundSession,
  dropUnbound,
  loadSession,
  loggedIn,
  mergeCapture,
  type Session,
  saveSession,
  sessionFile,
  sessionOrNone,
  siteOf,
  withLock,
} from "./session.js";
import {
  cacheKey,
  clock,
  DEFAULT_WATCH,
  type Identity,
  KEEP_SNAPSHOT_MS,
  loadSnapshot,
  opPrint,
  recipeOf,
  type Snapshot,
  saveSnapshot,
  sessionPrint,
  swapSnapshot,
  watchKey,
} from "./snapshots.js";
import { type Operation, readbackName, type Site } from "./spec.js";
import {
  appendCall,
  BLOCKED_COOL_MS,
  BURST,
  beginWrite,
  budgetCheck,
  type CoolDown,
  clearCoolDown,
  clearRecoveryHold,
  coolDown,
  cooling,
  holdRecovery,
  lastHealAt,
  loadSite,
  markStale,
  moveRecoveryHold,
  RATE_COOL_MS,
  type RecoveryHold,
  type Resolved,
  recoveryHold,
  rememberedTier,
  rememberTier,
  SendSlotBusy,
  settleWrite,
  specOf,
  staleMark,
  type WriteGate,
  type WriteStatus,
} from "./store.js";
import { type TraceEntry, type TraceStep, traceEntry, traceOf } from "./trace.js";
import type { FileArg, StoredCookie } from "./types.js";
import { badAddress, proofOp } from "./vet.js";
import { bareCall, coolStep, type Wall, wallSaid, wallStep } from "./wall.js";

export type Tier = 1 | 2 | 3;

export interface CallOptions {
  /**
   * Call installed operations only: no learning/healing, registry traffic, reports, background work,
   * or everyday-browser cookie import. Specs stay unchanged; auth and drift point to CLI commands.
   * Keeps the transport ladder, own-profile sessions, ledger/readback and local call state.
   * Pacing cannot be lowered below one second, including jitter.
   */
  callOnly?: boolean;
  /** Shape the classified, extracted answer, never the site's arguments or stored recipe. */
  view?: ResultView;
  /**
   * reads: answer from the last ok answer of the same site, op and args (defaults filled) when it is
   * at most this old, sending nothing (`cached`, `ageMs`); a call that sends keeps its ok answer for the next
   */
  maxAgeMs?: number;
  /** reads: compare the answer with this watcher's previous ok one of the same site, op, args and session (`changes`) */
  changes?: boolean;
  /** reads: `changes` without `data`, for cheap polling; implies `changes` */
  changesOnly?: boolean;
  /**
   * reads: the watcher whose baseline `changes` compares with and moves on (default "default"), so two
   * watchers of one query each see every change; implies `changes`
   */
  watch?: string;
  /** required for any readOnly:false op, at every entry point */
  allowWrites?: boolean;
  /**
   * a write's file params, by name. Bytes stay in memory; a spec names only the param, never a path.
   * A file op is sent at tier 1 or 2; tier 3 is refused before anything is sent.
   */
  files?: Record<string, FileArg>;
  /**
   * a read that answers a file (`response.format: "file"`): the directory to save it in, which must
   * exist. Without it, or `fileBytes`, an ok answer is the file's metadata alone, and `next` says so.
   */
  filesDir?: string;
  /** a read that answers a file: hand its bytes back as the result's `fileBytes` */
  fileBytes?: boolean;
  /**
   * send a write even though the same one (same args) was sent within the last 10 minutes and may
   * have gone through; only when the user checked the site and wants it sent again
   */
  again?: boolean;
  /**
   * a write's caller-chosen key: a repeat with the same key, while the first may have gone through,
   * returns that call's record instead of sending. It replaces the args check: calls with different
   * keys are different writes
   */
  idempotencyKey?: string;
  fetchImpl?: typeof fetch;
  /** highest transport tier to use (default 3); 1 also means no browser at all, so no recapture or cookie refresh */
  maxTier?: Tier;
  /** per-site gap between requests, ±30%, at every tier (default 1000) */
  minIntervalMs?: number;
  timeoutMs?: number;
  /**
   * @internal `verify`'s, no option of the CLI or MCP: told of the op the call's answer comes from, the
   * one it resolved (before its args are checked) and then a heal's or a registry version that answered
   * in its place, so a record names only the version that answered
   */
  onAnswered?: (op: Operation) => void;
  /** @internal a write's readback: its sends count against the site's budget and are never refused by it */
  budgetExempt?: boolean;
  /** send even while the site cools down after a rate limit or a block (CLI --force); only when the user asks. Succeeding ends it */
  ignoreCoolDown?: boolean;
  /**
   * @internal `verify`'s: heal a read that drifted even while it is marked stale or healed minutes ago,
   * as `api-anything heal` does. The stored template is still sent first; only the guard is skipped
   */
  ignoreStale?: boolean;
  /** add `trace` to the result: each attempt the call made. Changes nothing the call does, and is logged nowhere */
  trace?: boolean;
  /** @internal the CLI's exports (`--format`, `--out`): the projected answer with no cap, so nothing is kept for later */
  whole?: boolean;
}

export type { WriteStatus };

/**
 * Whether to send the same call again. `safe`: now, once. `after_wait`: after `retryAfterMs`, or a
 * few minutes without it. `after_fix`: once the `nextCall` step is done. `no`: not as it is: a write
 * that went through or may have (check the site first), or a call that would meet the same answer.
 */
export type Retry = "no" | "safe" | "after_wait" | "after_fix";

export type NextAction =
  | "retry"
  | "login"
  | "sign_in_browser"
  | "heal"
  | "relearn"
  | "fix_args"
  | "list_sites"
  | "check_site"
  | "allow_writes"
  | "raise_tier"
  | "install_browser"
  | "report";

/** The one step `next` describes, for a program: the CLI and MCP each name it in their own terms. */
export interface NextCall {
  action: NextAction;
  site?: string;
  op?: string;
  /** login: a visible window, for a challenge or a sign-in the user clears by hand */
  mode?: "window";
  /** login: the page to open, for a site not learned yet; its session is kept under `site` */
  url?: string;
  /** raise_tier: the tier the call needs */
  tier?: Tier;
  /**
   * sign_in_browser: the everyday browser profile the session is imported from ("Chrome/Profile 1"),
   * where the user signs in again by hand. A re-import from it brought back the same login cookies, so
   * `login` would only import them once more; the call re-imports by itself on the retry.
   */
  profile?: string;
}

export interface CallResult {
  ok: boolean;
  /** `duplicate`: a write refused because the same one may already have gone through */
  class: Class | "refused" | "duplicate";
  /** extracted, picked, capped; for a read that answers a file, `{name, type, bytes, sha256, path?}` */
  data?: unknown;
  /** the file's bytes, only with the `fileBytes` option: they are in no other field, store or log */
  fileBytes?: Uint8Array;
  truncated?: string;
  /** the same cut as counts, so a program need not read the sentence: shown against total and cap */
  truncation?: Truncation;
  resultId?: string;
  /** with the view's where, sort or limit: how many items matched out of how many were read, and whether that was one page */
  filtered?: FilterNote;
  /** Local continuation of this answer, not the site's nextPage. */
  more?: ResultCursor;
  /**
   * reads with `paging.next` only: the value to pass as the op's paging param for the next page,
   * as the site's answer gave it
   */
  nextPage?: string | number;
  /** true with nextPage; false when the site's answer says this is the last page; absent when it says neither */
  hasMore?: boolean;
  /** reads with `paging.total`: how many the whole list holds by the site's own count, not how many are in `data` */
  total?: number;
  tier?: Tier;
  healed?: boolean;
  /**
   * with healed: how, and what changed in the request template, one line each, with `{param}` and
   * cookie:/session: refs in place of values. `registry`: the registry's newer version of the op.
   * A rescan or recapture is undone with `api-anything revert <site> <op>`
   */
  heal?: { strategy: "rescan" | "recapture" | "registry"; changes: string[] };
  ms: number;
  reason?: string;
  /** what to do about a failure; follow it at most once */
  next?: string;
  /**
   * what the caller should know whatever the outcome: the session the site set during a write's tier-3
   * run could not be saved, so later calls send the stored one it may have replaced
   */
  warning?: string;
  /**
   * writes only, ok or not: `not_sent` nothing left; `not_applied` the site answered that it did not
   * run it; `accepted` a 2xx judged ok (proof the site took it, not that it took effect);
   * `may_have_applied` anything else that may have reached the site; `applied` the op's readback
   * found it after it was sent (always ok)
   */
  write?: WriteStatus;
  /** failures only; never `safe` or `after_wait` for a write that is accepted or may_have_applied */
  retry?: Retry;
  /** the wait the site asked for (Retry-After) */
  retryAfterMs?: number;
  /** failures only: `next` as data */
  nextCall?: NextCall;
  /**
   * `error` only: the site redirected the read to its cookie-consent page instead of the data. The
   * operation is fine; the visitor has a question to answer (`next`)
   */
  wall?: "consent";
  /** the server failed or could not be reached: the answer says nothing about the request or the args */
  server?: true;
  /** the site cools down after a rate limit or block: nothing was sent, so no version of the op answered */
  cooling?: true;
  /** answered through the OpenCode Browse bridge (API_ANYTHING_BROWSE) */
  bridge?: true;
  /** the site's request budget (its spec's pace, or API_ANYTHING_PACE) is spent: nothing was sent */
  budget?: true;
  /** answered from the last ok answer kept for these args (maxAgeMs): nothing was sent */
  cached?: true;
  /** with cached: how old that answer is */
  ageMs?: number;
  /** with the changes option: this answer against the previous ok one of the same site, op and args */
  changes?: Changes;
  /** with the trace option: the attempts this call made, in order, at most 20; empty when it sent nothing */
  trace?: TraceEntry[];
}

type Result = Omit<CallResult, "ms">;

const HEAL_GUARD_MS = 10 * 60_000;
/**
 * A call-only call's least interval: its shortest jittered gap between two sends is still a second
 * (`minIntervalMs` can raise it, never lower it; call-only is the one place that floor holds).
 */
const CALL_ONLY_MIN_INTERVAL_MS = 1000;
// A write is retried only when the server certainly did not run it; timeouts and 5xx are ambiguous.
const NOT_EXECUTED = new Set([400, 401, 403, 404]);
/**
 * A 502, 503 or 504 classified as error can be retried for a read. Never 500 (it may be
 * deterministic) or a rate limit.
 */
const SERVER_TRANSIENT = new Set([502, 503, 504]);
const SERVER_TRANSIENT_RETRIES = 2;
/** A session value (a bearer, a page-issued token) goes into the request, whole or inside a template. */
const holdsSessionValue = (op: Operation) => op.slots.flatMap(slotRefs).some((r) => r.startsWith("session:"));

/**
 * Certainly not run: a 400/401/403/404 answered to the request itself. After a redirect
 * (Post/Redirect/Get) it ran. At tier 3 the page sent it and the answer judged may be a redirect's
 * follow-up, with nothing to tell the two apart: never proof.
 */
const notRun = (a?: Attempt) => a?.status !== undefined && NOT_EXECUTED.has(a.status) && !a.redirected && a.tier !== 3;

interface Ctx {
  site: string;
  args: Record<string, unknown>;
  opts: CallOptions;
  maxTier: Tier;
  /** every attempt this call made, in order: what a write did is read from them */
  log: Attempt[];
  onHealPageDown?: (attempt: Attempt) => void;
  /** the site's `shared` record: someone else wrote this spec (pulled, or a bundled one upgraded from the registry) */
  shared?: Site["shared"];
  /** `unconfirmed`: no browser run in the user's profile for it (tier 3, a recapture, a cookie refresh) */
  unconfirmed?: boolean;
  /**
   * every cookie a tier-1 redirect chain set (one sent on the next hop can be rotated out before the call
   * ends) or a tier-3 run captured, saved or not. Appended in place, so a copy of the ctx with other
   * args adds to the call's own list.
   */
  seen: StoredCookie[];
  /** the session values each tier-3 run captured, saved or not; appended in place, as `seen` */
  seenValues: Record<string, string>[];
  /** the seed of the op's gen slots: one per call, so the call's own retries send the same values */
  gen: string;
  /** the site's budget, held to at each send (`pace`) */
  budget?: SendBudget;
  /** how many sends of a read with nobody's account behind it may go at once; 0: the caller or a budget set a pace */
  burst: number;
  /** `SendOptions.afterWait` of this call's sends */
  afterWait?: () => void;
  /** the site's `loginCookies`: which cookies of its jar show a sign-in */
  loginCookies?: string[];
  /** signing in again failed minutes ago with this same session: no browser step of it, and no heal, is repeated */
  hold?: RecoveryHold;
  /** records such a failure: the op's auth, or the sign-in page or challenge a browser run ended on */
  setHold?: (a: Attempt, heal?: true) => void;
}

/**
 * An unreviewed candidate in a copy no human pulled (an agent's pull, or the background upgrade of a
 * bundled site): nobody but its uploader has seen it work, and page text may have steered the agent to
 * it. It runs at tiers 1 and 2 only, never as a trigger run in the user's browser profile, whose steps
 * click what the spec says with the user's sessions aboard. A human's pull (no `by`) is the consent that
 * lifts it, as for an agent pull's writes.
 */
const unconfirmed = (site: Site, op: Operation) => !!site.shared?.by && op.version?.status === "candidate";

/**
 * A call's starting tier and its cap. A remembered escalation is a speed hint, not a requirement:
 * under a lower cap, the call starts at the op's own tier.
 */
export function callTiers(site: Site, op: Operation, maxTier: Tier = 3, remembered?: Tier) {
  const cap = unconfirmed(site, op) || tierTwoOnly(op) ? (Math.min(maxTier, 2) as Tier) : maxTier;
  const tier = Math.max(op.minTier, remembered !== undefined && remembered <= cap ? remembered : 1) as Tier;
  return { tier, maxTier: cap };
}

/** The tier a wall can take a call of `op` up to: a trigger run sends a write, and gives no file's bytes. */
const topTier = (op: Operation): Tier => (op.readOnly && !isFileRead(op) ? 3 : 2);

/** The answer to a call of an `unconfirmed` op that needs tier 3. */
const needsHuman = (site: Site, notes: string[]): Result => ({
  ok: false,
  class: "blocked",
  tier: 3,
  reason: [
    ...notes,
    `needs tier 3 (the site's own page in the browser), and this is an unconfirmed operation ${site.shared?.by === "upgrade" ? "of the registry's copy of a bundled site, which nobody pulled" : "an agent pulled"}: it never runs in the user's browser profile`,
  ].join("; "),
  next: `the operation is unconfirmed and needs the browser: do not retry. A human can allow it: ask the user to look at the site's operations and, if they trust them, run in a terminal: api-anything pull ${site.name}`,
  nextCall: { action: "report" },
  retry: "after_fix",
});

/** The answer to a call that needs a tier above its cap; an `unconfirmed` op's tier 3 needs a human, not a cap. */
export function tierBlocked(
  site: Site,
  op: Operation,
  tiers: ReturnType<typeof callTiers>,
  requestedMaxTier: Tier = 3,
  notes: string[] = [],
): Result {
  const { tier, maxTier } = tiers;
  const what = tierTwoOnly(op);
  if (tier === 3 && what)
    return {
      ok: false,
      class: "blocked",
      tier,
      reason: [...notes, `${what} can only run at tiers 1 and 2`].join("; "),
      next: `re-learn the operation so it can ${isFileRead(op) ? "get" : "send"} the file without running the site's trigger`,
      nextCall: { action: "relearn" },
    };
  if (unconfirmed(site, op) && tier === 3 && requestedMaxTier >= 3) return needsHuman(site, notes);
  return {
    ok: false,
    class: "blocked",
    tier,
    reason: [...notes, `needs tier ${tier}, capped at ${maxTier}`].join("; "),
    next: `allow a higher tier (--max-tier ${tier})`,
    nextCall: { action: "raise_tier", tier },
  };
}

/** Old write specs can send unbounded side effects at tier 3; call-only approval cannot cover those. */
export function callOnlyWriteRefusal(site: string, op: Operation, tier: Tier): Result | undefined {
  if (op.readOnly || tier !== 3) return undefined;
  const missing = [
    ...(op.trigger.companions === undefined ? ["no recorded companions list"] : []),
    ...(!Object.keys(op.match).length ? ["an empty match"] : []),
  ];
  if (!missing.length) return undefined;
  return {
    ok: false,
    class: "refused",
    tier,
    reason: `tier-3 write has ${missing.join(" and ")}; nothing was sent`,
    next: `ask the user to re-learn the write with the CLI: api-anything add ${site} ${op.name} ... --write`,
    nextCall: { action: "relearn" },
  };
}

const NO_SESSION: Session = { cookies: [], values: {} };

/** The answer when the site's session file cannot be read: nothing is sent. */
export const badSession = (site: string, e: unknown): Result => ({
  ok: false,
  class: "error",
  reason: (e as Error).message,
  next:
    e instanceof SealError
      ? e.next
      : `delete ${sessionFile(site)}, then ask the user to run api-anything login ${site} if the site needs an account`,
  nextCall: { action: "report" },
  retry: "after_fix",
});

/** The answer when the args, or a session value, cannot go into the request: nothing is sent. */
export function unsendable(site: string, op: Operation, e: unknown): Result {
  if (e instanceof DeadlineExceeded) {
    const slow = slowArgs(op, e);
    return { ok: false, class: "error", reason: slow.reason, next: slow.hint, nextCall: { action: "report" } };
  }
  // allowWrites does not lift it: a read is retried, healed and kept, and a write is sent once. `input`,
  // not `refused`: the front ends read that as a write called without allowWrites, and point at the write tool.
  if (e instanceof ReadWrites)
    return {
      ok: false,
      class: "input",
      reason: e.message,
      next: `if an arg is search text, rephrase it without braces; else pass a query document. A read never sends a mutation, with --allow-writes either: if the user wants it sent, ask them to learn it as a write: api-anything add ${site} ${op.name} ... --write`,
    };
  const next =
    e instanceof BadHeader
      ? `nothing was sent. Check the args; if the value is the session's, ask the user to run: api-anything login ${site}`
      : nextFor("input", site, op);
  return { ok: false, class: "input", reason: (e as Error).message, next };
}

/** The session a call of `op` may send (none when `bareCall`), filtered in memory: no file is written. */
export function callSession(site: Pick<Site, "shared">, op: Operation, session: Session, theirs = false): Session {
  if (bareCall(site, op)) return NO_SESSION;
  return theirs ? boundSession(session) : session;
}

/** Whether a read has nobody's account behind it: no login on record, no sign-in cookie, no stored value it sends. */
const nobodys = (op: Operation, session: Session, loginCookies?: string[]): boolean =>
  op.readOnly &&
  !op.learnedLoggedIn &&
  !op.slots.some(holdsRef) &&
  !session.source &&
  !loggedIn(session.cookies, loginCookies, session.guestCookies);

/** Whether a read of the site as it is now has nobody's account behind it (`nobodys`). */
export function signedOutRead(siteName: string, opName: string): boolean {
  try {
    const site = loadSite(siteName)?.site;
    const op = site?.operations.find((o) => o.name === opName);
    return !!site && !!op && nobodys(op, callSession(site, op, loadSession(site.name)), site.loginCookies);
  } catch {
    return false;
  }
}

/**
 * Whether calls of a read may run beside each other: tier 1, nobody's account behind them, and no budget
 * spacing them (`burstOf`). A session's calls stay one at a time, since each may rotate its cookies.
 */
export function readsTogether(siteName: string, opName: string): boolean {
  try {
    const site = loadSite(siteName)?.site;
    const op = site?.operations.find((o) => o.name === opName);
    return (
      !!site &&
      !!op &&
      Math.max(op.minTier ?? 1, rememberedTier(site.name, op.name) ?? 1) <= 1 &&
      burstOf(sitePace(site), BURST) > 1 &&
      signedOutRead(site.name, op.name)
    );
  } catch {
    return false; // the call itself says what is wrong
  }
}

/** Headers a browser computes per request about itself: Node's fetch carrying them is not Chrome's TLS. */
const IDENTITY = /^(user-agent|sec-ch-ua.*|sec-fetch-.*)$/;

/**
 * The op without the browser's identity headers, when its request carries one that no slot or volatile
 * fills; else undefined. Some walls (Hacker News's "Sorry") refuse a client that claims Chrome but is not
 * it, and which combination trips one differs by site, so all of them go.
 */
function withoutIdentity(op: Operation): Operation | undefined {
  const names = Object.keys(op.request.headers).filter((h) => IDENTITY.test(h));
  const filled = [...op.slots, ...op.volatile].some((s) => {
    const at = s.at[0]!.toLowerCase();
    return at.startsWith("header:") && IDENTITY.test(at.slice(7));
  });
  if (!names.length || filled) return undefined;
  const headers = Object.fromEntries(Object.entries(op.request.headers).filter(([h]) => !IDENTITY.test(h)));
  return { ...op, request: { ...op.request, headers } };
}

/** What one attempt did to a write. */
const statusOf = (a: Attempt): WriteStatus =>
  a.unsent ? "not_sent" : a.class === "ok" ? "accepted" : a.rejected || notRun(a) ? "not_applied" : "may_have_applied";

/** What a call's attempts did to a write: the most that any of them may have done. */
function writeStatus(log: Attempt[]): WriteStatus {
  const seen = new Set(log.map(statusOf));
  for (const s of ["accepted", "may_have_applied", "not_applied"] as const) if (seen.has(s)) return s;
  return "not_sent";
}

/**
 * The step an attempt's own facts ask for, before the class's usual one. `op`: whose read it was, for
 * a page the site wants finished first (a public read's consent step is answered in a window).
 * `args`: the call's, so a window's step can name the op's own page (`wallPage`).
 */
export function stepOf(a: Attempt, op?: Operation, site?: string, args?: Record<string, unknown>): Partial<Result> {
  const wait = a.retryAfterMs !== undefined ? { retryAfterMs: a.retryAfterMs } : {};
  // a wall's step is what can reach this call (wall.ts), the same one `next` says
  const w = op && wallOf(a, op);
  const spec = site ? specOf(site) : undefined;
  const walled = site && op && w ? wallStep(site, op, spec?.shared, w, wallPage(spec, op, args)) : undefined;
  if (walled) return { ...wait, ...(a.wall ? { wall: a.wall } : {}), nextCall: walled.nextCall, retry: walled.retry };
  if (a.unfinished) return { ...(a.wall ? { wall: a.wall } : {}), nextCall: { action: "login" } };
  if (a.hint === PROFILE_HINT) return { ...wait, nextCall: { action: "retry" }, retry: "after_wait" };
  // refused to this network or region: no tier, login or wait changes that
  if (a.class === "blocked" && a.status === 451) return { nextCall: { action: "report" }, retry: "no" };
  if (a.step) return { ...wait, nextCall: { action: a.step } };
  if (a.failureCondition) return { nextCall: { action: "report" }, retry: "no" };
  // refused for its args; a refusal that says the session is gone or names a limit keeps its class's step
  if (a.rejected && a.class === "error") return { ...wait, nextCall: { action: "fix_args" } };
  if (a.class === "error" && a.status === 408) return { ...wait, nextCall: { action: "retry" }, retry: "after_wait" };
  if (a.class === "error" && isNonRetryable4xx(a.status))
    return { ...wait, nextCall: { action: "fix_args" }, retry: "no" };
  return wait;
}

/** A 4xx client error that repeating unchanged will not fix (unlike 401/403/408/429). */
const isNonRetryable4xx = (status: number | undefined): boolean =>
  status !== undefined &&
  status >= 400 &&
  status < 500 &&
  status !== 401 &&
  status !== 403 &&
  status !== 408 &&
  status !== 429;

const DEFAULT_STEP: Record<CallResult["class"], NextCall | undefined> = {
  ok: undefined,
  refused: { action: "allow_writes" },
  duplicate: { action: "check_site" },
  input: { action: "fix_args" },
  auth: { action: "login" },
  rate: { action: "retry" },
  blocked: { action: "login", mode: "window" },
  drift: { action: "heal" },
  error: { action: "retry" },
};

/**
 * The structured fields every result carries, filled from its class and what was sent where the
 * code that built it did not say: one place keeps them consistent (test/execute.test.ts's table).
 * A write that went through or may have gets retry "no" and check_site, whatever else was said.
 */
export function finish(r: Result, op: Operation | undefined, site: string | undefined, log: Attempt[]): Result {
  const out: Result = { ...r };
  if (op && !op.readOnly) out.write = r.write ?? writeStatus(log);
  if (r.ok) {
    delete out.retry;
    delete out.nextCall;
    return out;
  }
  // a duplicate is held back because the first one may have run: the same answer
  const ran = out.write === "accepted" || out.write === "may_have_applied" || r.class === "duplicate";
  const lastStatus = log.at(-1)?.status;
  const nonRetryable4xx = r.class === "error" && isNonRetryable4xx(lastStatus);
  let step: NextCall | undefined = ran
    ? { action: "check_site" }
    : (r.nextCall ?? (nonRetryable4xx ? { action: "fix_args" } : DEFAULT_STEP[r.class]));
  if (step?.action === "heal" && op && !op.readOnly) step = { action: "relearn" };
  if (step)
    out.nextCall = {
      ...step,
      ...(site && step.action !== "list_sites" ? { site, ...(op ? { op: op.name } : {}) } : {}),
    };
  const a = out.nextCall?.action;
  out.retry = ran
    ? "no"
    : (r.retry ??
      (nonRetryable4xx
        ? "no"
        : a === "retry"
          ? r.class === "rate" || lastStatus === 408
            ? "after_wait"
            : "safe"
          : a === "check_site" || a === "report" || a === undefined
            ? "no"
            : "after_fix"));
  return out;
}

const REGION =
  "the site says this is not available from this network or region (HTTP 451): do not retry; tell the user";

/**
 * The wall `a` met, when it is one: a page the site wants finished first (a public read's consent
 * step among them), a bot challenge, or a refusal of this network. A 451 and a block with its own hint
 * are no wall a window or a step of the user's clears.
 */
function wallOf(a: Attempt, op: Operation): Wall | undefined {
  if (a.unfinished)
    return { kind: a.wall === "consent" && !signedInRead(op) ? "consent" : "page", at: shownAddress(a.unfinished) };
  if (a.class === "blocked" && a.status !== 451 && !a.hint) return { kind: a.missing ? "refused" : "challenge" };
  return undefined;
}

/**
 * The page a window should open for a read of `op` that met a wall: the op's own trigger with the
 * call's args, when it is another page of this site that a login may keep a session from (https on a
 * public host, the same registrable domain). A write's page is never opened: its UI may send the
 * write. Undefined keeps the site's baseUrl, as before.
 */
function wallPage(spec: Site | undefined, op: Operation, args?: Record<string, unknown>): string | undefined {
  if (!args || !op.readOnly || !spec) return undefined;
  let base: URL;
  let page: URL;
  try {
    base = new URL(spec.baseUrl);
    const filled = fillTrigger(op.trigger, args).url;
    if (/\{[^{}]+\}/.test(filled)) return undefined; // an arg the call did not give
    page = new URL(filled, base);
  } catch {
    return undefined;
  }
  if (page.href === base.href) return undefined;
  if (badAddress(page.href)) return undefined;
  return siteOf(page.hostname) === siteOf(base.hostname) ? page.href : undefined;
}

/** A hint that already says the write may have run, and asks for no send (tryTier's). */
const SAYS_RAN = /\bmay have (run|gone through)\b/;

/**
 * What to do after a write the server may have run, whatever else the answer met: check the site.
 * Nothing in it invites a second send; a wall the write met is named, not offered as a step.
 */
function ranNext(c: CallResult["class"], site: string, op: Operation, a: Attempt, signIn: string): string {
  if (a.hint && SAYS_RAN.test(a.hint)) return a.hint;
  if (c === "drift")
    return `the write may have run: check the site first, then re-learn it with api-anything add ${site} ${op.name} ... --write`;
  if (c === "auth") return `ask the user to ${signIn}; then check the site, and retry only if the write is not there`;
  const check = "the write may have gone through: check the site before any retry";
  const w = wallOf(a, op);
  return w
    ? `${check}. The site answered it with a wall (${wallSaid(w)}), which may stand in front of the write's own answer; clearing it does not tell whether the write ran`
    : check;
}

/** `signIn`: how the user signs in again, when it is not `api-anything login` (`reimportIfBrowser`) */
function nextFor(
  c: CallResult["class"],
  site: string,
  op: Operation,
  a?: Attempt,
  signIn = `run: api-anything login ${site}`,
  args?: Record<string, unknown>,
): string | undefined {
  if (c === "ok") return undefined;
  if (c === "refused")
    return "only if the user asked for this write: rerun with --allow-writes (MCP: start the server with --allow-writes)";
  // Asked before any other hint: a write the server may have run is never invited to a second send.
  if (a && !op.readOnly && statusOf(a) === "may_have_applied") return ranNext(c, site, op, a, signIn);
  const w = a && wallOf(a, op);
  const spec = specOf(site);
  const walled = w && wallStep(site, op, spec?.shared, w, wallPage(spec, op, args));
  if (walled) return walled.next;
  if (a?.unfinished) return unfinishedNext(site, a.unfinished, a.wall);
  if (a?.hint) return a.hint;
  if (a?.failureCondition) return "check the call's args and the matched response.failureWhen rule before retrying";
  if (a?.rejected && c === "error")
    return `the site refused the write, so it did not run: read reason, check the args against: api-anything ops ${site}; do not send it again unchanged`;
  switch (c) {
    case "auth":
      return `ask the user to ${signIn}; then retry once`;
    case "rate":
      return a?.retryAfterMs !== undefined
        ? "rate limited: do not retry before retryAfterMs (the time in reason)"
        : "rate limited: do not retry now; wait a few minutes";
    case "blocked":
      // every other block is a wall or has a hint of its own, answered above: this is the 451
      return REGION;
    case "drift":
      if (!op.readOnly) return `re-learn it with api-anything add ${site} ${op.name} ... --write`;
      return `api-anything heal ${site} ${op.name}; if that fails, re-learn it with api-anything add ${site} ${op.name} ...`;
    case "input":
      return `check the args against: api-anything ops ${site}`;
    default:
      if (a?.status === 408) return "request timed out (HTTP 408): wait a moment, then retry once";
      if (isNonRetryable4xx(a?.status))
        return `do not retry unchanged (HTTP ${a!.status}): check the args against: api-anything ops ${site}`;
      return "retry once; if it fails the same way, stop and report the reason";
  }
}

/**
 * What to do about a read sent to a page the site wants finished first, other than a public read's
 * consent step (wall.ts). The address is the site's own text (where its redirect led): shown as a
 * spec's address is. A signed-in read's session is the everyday browser's, and so is the page to finish.
 */
function unfinishedNext(site: string, at: string, wall?: "consent"): string {
  const shown = shownAddress(at);
  if (wall === "consent")
    return `the site asks for a cookie-consent choice first: ask the user to open ${shown} in their browser and finish it, then run api-anything login ${site}; then retry once`;
  return `the site wants a page finished first (consent, terms, or verify it's you): ask the user to open ${shown} in their browser and finish it, then run api-anything login ${site}; then retry once`;
}

function success(a: Attempt, extra: Partial<Result> = {}): Result {
  return {
    ok: true,
    class: "ok",
    tier: a.tier,
    data: a.data,
    ...(a.nextPage !== undefined ? { nextPage: a.nextPage } : {}),
    ...(a.hasMore !== undefined ? { hasMore: a.hasMore } : {}),
    ...(a.total !== undefined ? { total: a.total } : {}),
    ...(a.truncated ? { truncated: a.truncated } : {}),
    ...(a.bridge ? { bridge: true as const } : {}),
    ...extra,
  };
}

const sameArgs = (a: Record<string, unknown>, b: Record<string, unknown>, op: Operation) =>
  op.params.every((p) => asText(a[p.name] ?? p.default ?? "") === asText(b[p.name] ?? p.default ?? ""));

/** Never throws: a browser that fails to launch or a page that fails to load is a failed heal. */
const safeHeal = (p: Promise<HealResult>): Promise<HealResult> =>
  p.catch((e: Error) => ({ outcome: "failed" as const, reason: `heal crashed: ${e.message.split("\n")[0]}` }));

/** The other unsafe requests a write's tier-3 run sent or stopped, named whatever the outcome. */
function othersNote(op: Operation, o: TriggerRun["others"]): string | undefined {
  if (!o) return undefined;
  const them = (l: string[]) => l.join(", ");
  const out: string[] = [];
  if (o.stopped.length)
    out.push(
      `the page also tried to send ${them(o.stopped)}, which this write's learning did not see the trigger send: stopped in the browser, nothing of it was sent. If the page changed, look at it before you learn it again with add --write`,
    );
  if (o.left.length)
    out.push(
      op.trigger.companions
        ? `the page also sent ${them(o.left)}, as it did when this write was learned`
        : `the page also sent ${them(o.left)}: ${op.name} was learned before api-anything recorded what else a write's trigger sends, so nothing else was stopped; learn it again with add --write to stop any request it did not send then`,
    );
  return out.join("; ");
}

/** What to do about a write whose redirect was not followed, since that would have sent it again. */
const sentOnce = (site: string, op: Operation) =>
  `the write was sent once and may have run: check the site first. Do not retry: the site answered it with a redirect that would send it a second time, which was not followed; if the operation moved, learn it at its new address: api-anything add ${site} ${op.name} ... --write`;

const unsavedNext = (site: string) =>
  `if a later call of ${site} answers auth, ask the user to run: api-anything login ${site}`;

/** A write's tier-3 run captured a session it could not save: the answer stands, the session may not. */
const unsavedWarning = (site: string, why: string) =>
  `the session the site set during this call was not saved (${why}): later calls send the stored one, which the site may have replaced; ${unsavedNext(site)}`;

/**
 * `text` without the live values of any of `sessions`; see `redact`. One pass over their union: a
 * pass per session would check each only after its own replacements, and a later one can expose
 * an earlier one's value.
 */
const hide = (text: string, sessions: (Pick<Session, "cookies" | "values"> | undefined)[], cut = false) => {
  const all = sessions.filter((s) => s !== undefined);
  const union = {
    cookies: all.flatMap((s) => s.cookies),
    values: Object.fromEntries(all.flatMap((s, i) => Object.entries(s.values).map(([k, v]) => [`${i}:${k}`, v]))),
  };
  return redact(text, union, { cut });
};

/** What the call captured, saved or not, as sessions for `hide`: any text field can quote it. */
const captured = (c: Pick<Ctx, "seen" | "seenValues">) => [
  { cookies: c.seen, values: {} },
  ...c.seenValues.map((values) => ({ cookies: [], values })),
];

/**
 * One try at a tier, logged for the call's write status. A reason quotes the response, which can
 * echo a credential (a 401 naming the token it refused): redacted against the jar as it was before
 * the send and after it (a rotated cookie), and against every cookie a redirect set along the way (one
 * sent on the next hop, then rotated again), with the snippet's cut end treated as cut.
 */
async function attempt(ctx: Ctx, op: Operation, tier: Tier, step?: TraceStep): Promise<Attempt> {
  const t0 = Date.now();
  // A tier-1 or tier-2 call that sends the session reads the jar just before the send (`tryTier`): that
  // read is the jar as it was before it, so it is not read twice. Any other call reads it here.
  const own = tier < 3 && !bareCall(ctx, op);
  const held: { jar?: Session } = {};
  const before = own ? undefined : sessionOrNone(ctx.site);
  const tried = await tryTier(ctx, op, tier, held);
  // A response recipe may answer a wider window than the caller asked for (a page's own calendar).
  // Cut it once, here: every tier, retry, check and heal's validation goes through this.
  const a =
    tried.class === "ok" && tried.data !== undefined && op.response.range
      ? { ...tried, data: withinRange(tried.data, op.response.range, ctx.args) }
      : tried;
  ctx.log.push(a);
  // A success's reason never reaches the caller (`success` leaves it out) and it has no note: nothing to hide.
  if (a.class === "ok" && !a.note && !ctx.opts.trace) return a;
  const ms = Date.now() - t0;
  const sessions = [own ? held.jar : before, sessionOrNone(ctx.site), ...captured(ctx)];
  if (ctx.opts.trace) a.traced = traceEntry(a, step, ms, (text) => hide(text, sessions, true));
  return {
    ...a,
    reason: hide(a.reason, sessions, true),
    ...(a.note ? { note: hide(a.note, sessions) } : {}),
  };
}

/** What an answer that comes back the same at any tier asks for. `unsent`: the op's own request never left. */
const doNotRetry = (op: Operation, why: string, unsent = false): Pick<Attempt, "hint" | "step"> =>
  op.readOnly || unsent
    ? { hint: `do not retry: ${why}`, step: "report" }
    : { hint: `the write may have run: check the site first. Do not retry: ${why}`, step: "check_site" };

/** A request refused before it was sent, which no tier sends. */
const refusedUnsent = (tier: Tier, e: Error, hint: string): Attempt => ({
  tier,
  class: "error",
  reason: e.message,
  unsent: true,
  hint,
  step: "report",
});

/**
 * `judge`'s answer to a page with more elements than are parsed (extract.ts `PageTooLarge`, which it
 * catches), with the hint an answer too large to read gets: the same page comes back at any tier.
 */
function pageTooLarge(op: Operation, a: Attempt): Attempt {
  // elements, or closing tags, comments and CDATA sections
  if (a.class !== "error" || !a.reason.startsWith(`the page holds more than ${MAX_PAGE_ELEMENTS} `)) return a;
  return { ...a, ...doNotRetry(op, "the site's page is larger than api-anything parses; tell the user") };
}

/**
 * What a call is told when testing its args against the op's patterns ran past the deadline
 * (deadline.ts): nothing is sent, and the same args take as long again.
 */
const slowArgs = (op: Operation, e: DeadlineExceeded) => ({
  class: "error" as const,
  reason: `the args were not tested against ${op.name}'s patterns: ${e.message}`,
  hint: "do not retry: one of the operation's patterns takes too long on these args, and nothing was sent; tell the user",
  step: "report" as const,
});

/**
 * `work`, which tests the call's args against the op's params, held to DEADLINE.args when a param has a
 * pattern: the spec's own regex is the only part of it whose time the args can stretch. The rest is
 * linear in the args, so it runs without the cost of the deadline.
 */
export const checkingArgs = <T>(op: Pick<Operation, "params">, work: () => T): T =>
  op.params.some((p) => p.pattern !== undefined) ? withinArgs(work) : work();

async function tryTier(ctx: Ctx, op: Operation, tier: Tier, held: { jar?: Session } = {}): Promise<Attempt> {
  /** this tier-2 answer came back through the OpenCode Browse bridge */
  let bridgeAnswer = false;
  try {
    if (tier === 3) {
      // An arg that would make the page another address: the caller's to fix, before any pacing, budget or browser.
      const refused = triggerRefusal(op.trigger, ctx.args);
      if (refused) return { tier, class: "input", reason: `not opening ${op.name}'s page: ${refused}`, unsent: true };
      // Every address the trigger opens: the profile's cookies for the site are the session file's
      // (exported after every run). Where Chrome goes from there (a redirect, a link) is its own.
      if (!bareCall(ctx, op)) {
        const t = fillTrigger(op.trigger, ctx.args);
        const held = loadSession(ctx.site).cookies.length > 0;
        for (const u of [
          t.url,
          t.softFrom,
          ...(t.steps ?? []).map((s) => (s.action === "goto" ? (s.value ?? s.selector) : "")),
        ])
          if (u) refuseCleartext(new URL(u, t.url).href, held);
      }
      // For a write this is the UI sending it: the one attempt.
      await pace(ctx.site, ctx.opts.minIntervalMs, ctx.budget);
      const run = await runOpTrigger(ctx.site, op, ctx.args);
      // The page's answer can quote what the run captured: kept for redaction whether or not it was saved.
      ctx.seen.push(...run.capture.cookies);
      if (run.values && Object.keys(run.values).length) ctx.seenValues.push(run.values);
      // held to DEADLINE.read (judgeExchange): the catch below answers a stop
      const answer = run.matched && judgeExchange(op, run.matched);
      // the op's request was redirected and the run ended on a sign-in page: that page is the answer
      const judged = answer && answer.class === "error" && run.loginWall ? undefined : answer;
      // the trigger page itself was sent to the site's consent step, so the op's own request never fired
      const consent = run.consent && judged?.class !== "ok" ? consentAttempt(tier, run.consent) : undefined;
      // The page is told nothing of a redirect that was stopped, its status included: this is the answer.
      const resent: Attempt | undefined = run.resends
        ? {
            tier,
            class: "error",
            reason: "the site answered this write with a redirect that would send it again: stopped in the browser",
            hint: sentOnce(ctx.site, op),
          }
        : undefined;
      const a: Attempt =
        consent ||
        judged ||
        resent ||
        challengePage(run.capture) ||
        (run.loginWall
          ? { tier, class: "auth", reason: `the trigger landed on a sign-in page (${run.loginWall})` }
          : (pageDown(run.capture) ??
            // steps the run's time cut short sent nothing: not the op's drift, and nothing to heal from
            cutShort(op, run.capture) ?? {
              tier,
              class: "drift",
              reason: firedNothing(op, run.capture),
              // a write's confirm told no: the page's handler stopped there, and its request never left
              ...(!op.readOnly && run.capture.dialogs?.some((d) => d.type === "confirm" && !d.accepted)
                ? { unsent: true }
                : {}),
            }));
      const notes = [
        run.repeats &&
          `the page sent this write ${run.repeats + 1} times: ${run.repeats === 1 ? "the repeat was" : `${run.repeats} repeats were`} stopped in the browser`,
        othersNote(op, run.others),
      ].filter(Boolean);
      return {
        ...pageTooLarge(op, a),
        contentType: run.matched?.response?.contentType,
        page: run.capture.finalUrl,
        ...(notes.length ? { note: notes.join("; ") } : {}),
        ...(run.unsaved ? { unsaved: run.unsaved } : {}),
      };
    }
    // Someone else's spec, and an op an agent learned over MCP (`publicOnly`: page text may have chosen
    // its page), send only to public addresses. Asked of the op tried, so a heal's candidate keeps it.
    const guarded = !!ctx.shared || !!op.publicOnly;
    // `run` tested the call's own op and args; a heal's candidate and the example args come here untested
    try {
      checkingArgs(op, () => requestArgs(op, ctx.args, ctx.opts.files));
    } catch (e) {
      // any other fault of the args is the request's to report where it is built
      if (e instanceof DeadlineExceeded) return { tier, ...slowArgs(op, e), unsent: true };
    }
    const none = bareCall(ctx, op);
    // a logout while this request is out wins over the cookies its answer sets (mergeCapture's `since`)
    const loaded = Date.now();
    const session = none ? NO_SESSION : loadSession(ctx.site);
    if (!none) held.jar = session;
    let r: Sent | PageFetchResult;
    if (tier === 1) {
      const sent = await sendDerived(op, ctx.args, session, {
        site: ctx.site,
        fetchImpl: ctx.opts.fetchImpl,
        timeoutMs: ctx.opts.timeoutMs,
        minIntervalMs: ctx.opts.minIntervalMs,
        burst: nobodys(op, session, ctx.loginCookies) ? ctx.burst : 0,
        afterWait: ctx.afterWait,
        // tier 2 asks the same below; at tier 3 the page sends, out of this guard's reach
        publicOnly: guarded,
        gen: ctx.gen,
        budget: ctx.budget,
        files: ctx.opts.files,
      });
      // A rotating cookie (a rolling session, __cf_bm) must ride on the next call. A bare call sent no
      // session, so what it was given is a guest's: it is hidden from messages, never put in the user's jar.
      if (sent.setCookies) ctx.seen.push(...sent.setCookies);
      if (sent.setCookies && !none) {
        try {
          mergeCapture(ctx.site, sent.setCookies, undefined, undefined, undefined, { since: loaded });
        } catch {
          /* a read-only home still answers this call */
        }
      }
      r = sent;
    } else {
      const viaPage = async (o: Operation) => {
        const bridgeOwn = browseMode() && !ctx.shared && !o.publicOnly && o.readOnly;
        if (browseMode() && !bridgeOwn && !attached()) {
          const name = browseName();
          const setting = browseEnv();
          if (ctx.shared)
            throw new AttachError(
              `${name} (${setting}) does not run specs someone else wrote: they send none of the stored session there, and the bridge has no guards`,
              `unset ${setting} to use api-anything's own browser for this spec, or learn the page yourself for it`,
            );
          if (o.publicOnly)
            throw new AttachError(
              `${name} (${setting}) does not run ${o.name}: it was learned by an agent over MCP, so it sends none of the user's cookies and is refused there`,
              `unset ${setting} to use api-anything's own browser for it, or learn the page yourself with api-anything add <name> ${o.name} ...`,
            );
          if (!o.readOnly)
            throw new AttachError(
              `${name} (${setting}) does not send writes (${o.name}): it cannot guard or undo a request in the user's own Chrome`,
              `do the action yourself in Chrome, or unset ${setting} to use api-anything's own browser, where write rules and guards apply`,
            );
        }
        const req = buildRequest(o, ctx.args, session, ctx.gen, ctx.opts.files);
        // the page's fetch goes only to public addresses, as tier 1 does (tier 3 is not covered)
        if (guarded) await refusePrivate(o, req.url);
        const carries = !none && (session.cookies.length > 0 || carriesSessionRefs(o, session));
        refuseCleartext(req.url, carries);
        const { cookie: _jar, ...headers } = req.headers; // the page sends the profile's own cookies
        const upload = req.bodyBytes !== undefined;
        bridgeAnswer ||= bridgeOwn;
        return pageFetch({
          origin: new URL(req.url).origin,
          url: req.url,
          method: req.method,
          headers,
          body: req.body,
          ...(req.bodyBytes ? { bodyBase64: Buffer.from(req.bodyBytes).toString("base64") } : {}),
          profileDir: profileDir(),
          ...(bridgeOwn ? { bridge: true } : {}),
          timeoutMs: ctx.opts.timeoutMs,
          retryOnNavigation: o.readOnly,
          ...(isFileRead(o)
            ? {
                file: (status: number, type: string) =>
                  answersFile(o.response, status, type) ? fileCap(o.response, MAX_BODY_BYTES) : undefined,
              }
            : {}),
          // the page's own cookies, unless they may not go (`bare`)
          ...(none ? { credentials: "omit" as const } : {}),
          pace: async () => {
            await pace(ctx.site, ctx.opts.minIntervalMs, ctx.budget);
          },
          // attached: what tier 1 may send of the user's own spec; someone else's spec gets none put in.
          // Neither it nor an op an agent learned over MCP runs in the user's own context of the browser.
          ...(ctx.shared ? {} : { jar: session.cookies, own: !o.publicOnly }),
          // a file body is sent once: a redirect is the answer, not a new request to follow
          ...(upload
            ? {}
            : {
                // tier 1's policy, one hop at a time: a page's own fetch() would follow with everything aboard
                redirect: async (from, status, location, taken) => {
                  const next = nextHop(o, session, from, status, location, taken);
                  if (guarded) await refusePrivateHop(next, status);
                  refuseCleartextHop(next.url, carries, status);
                  return next;
                },
              }),
        });
      };
      r = await viaPage(await derive(op, viaPage));
    }
    const j = within(() => judge(op, r), DEADLINE.read);
    return pageTooLarge(op, {
      tier,
      status: r.status,
      contentType: r.headers["content-type"],
      ...(r.redirected ? { redirected: true } : {}),
      ...(bridgeAnswer ? { bridge: true as const } : {}),
      ...j,
    });
  } catch (thrown) {
    // nothing was sent: the call ends with the budget's answer (`run`)
    if (thrown instanceof BudgetSpent || thrown instanceof StoppedWaiting) throw thrown;
    const e = thrown instanceof LookupFailed && thrown.cause instanceof ProfileInUse ? thrown.cause : thrown;
    // A body we cannot read says nothing about the recipe. A lookup failure
    // also means the operation's own request never left.
    const bodyError = e instanceof LookupFailed ? e.cause : e;
    if (bodyError instanceof BodyTooLarge || bodyError instanceof BrokenCompression) {
      const unsent = e instanceof LookupFailed;
      const why =
        bodyError instanceof BrokenCompression
          ? "the site's compressed answer could not be decoded; tell the user"
          : "the site's answer is larger than api-anything reads; tell the user";
      return {
        tier,
        class: "error",
        reason: e instanceof Error ? e.message : bodyError.message,
        ...(unsent ? { unsent: true } : {}),
        ...doNotRetry(op, why, unsent),
      };
    }
    // Reading the answer ran past the deadline (deadline.ts): the same answer takes as long again at any
    // tier, and a drift would start a heal that reads it too. The request it answered was sent.
    if (e instanceof DeadlineExceeded)
      return {
        tier,
        class: "error",
        reason: `the answer was not read: ${e.message}`,
        ...doNotRetry(op, "reading the site's answer takes longer than api-anything allows; tell the user"),
      };
    // a derived slot's lookup did not give its value: the op's own request never left
    if (e instanceof LookupFailed) return { tier, ...e.judged, unsent: true };
    // nothing was sent when the browser could not start
    if (e instanceof ProfileInUse) return { tier, class: "error", reason: e.message, hint: PROFILE_HINT, unsent: true };
    // the attached browser (API_ANYTHING_CDP) was refused or did not answer: nothing was sent
    if (e instanceof AttachError) return { tier, class: "error", reason: e.message, hint: e.next, unsent: true };
    // the send slot's lock stayed busy (reserveSend): nothing was sent, and a retry may get it
    if (e instanceof SendSlotBusy) return { tier, class: "error", reason: e.message, hint: e.next, unsent: true };
    // any other busy lock may be one taken after the send (saving what it answered): a write may have run
    if (e instanceof LockBusy)
      return op.readOnly
        ? { tier, class: "error", reason: e.message, hint: e.next }
        : {
            tier,
            class: "error",
            reason: e.message,
            hint: "the write may have run: check the site first. Do not retry it unchecked",
            step: "check_site",
          };
    // a template the call's first check did not see (a heal's candidate, the registry's newer version, a
    // lookup) makes this read a mutation: nothing was sent, and no tier sends it
    if (e instanceof ReadWrites)
      return refusedUnsent(tier, e, "do not retry: a read never sends a GraphQL mutation; tell the user");
    // plain http through API_ANYTHING_PROXY would show the proxy this session: nothing was sent
    if (e instanceof CleartextRefused)
      return refusedUnsent(
        tier,
        e,
        "do not retry: tell the user the site is plain http and API_ANYTHING_PROXY is set, so its cookies would cross the proxy readable; they can add the host to API_ANYTHING_NO_PROXY",
      );
    // a public-only op names an address on this machine or the local network: nothing was sent, and no tier sends it
    if (e instanceof AddressRefused)
      return refusedUnsent(
        tier,
        e,
        ctx.shared
          ? "do not retry: the spec someone else wrote sends to an address that is not public; tell the user, and learn the site again with learn_site"
          : `do not retry: an agent learned this operation with learn_site, so it goes only to https addresses on public hosts, and this one is not; tell the user. One on this machine or the local network is learned by the user: api-anything add ${ctx.site} ${op.name} ...`,
      );
    if (e instanceof RedirectRefused) {
      // The redirect is the site's answer, so a retry meets it again; the request it answered was sent.
      const add = `api-anything add ${ctx.site} ${op.name} ...${op.readOnly ? "" : " --write"}`;
      if (e.kind === "again")
        return {
          tier,
          class: "error",
          reason: e.message,
          hint: sentOnce(ctx.site, op),
          step: "check_site",
        };
      const why = e.kind
        ? `the site's redirects for this request do not end (a loop, or a chain past the limit); learn the operation again from the page that uses it, at the address the site now answers from: ${add}`
        : op.readOnly
          ? `the site sends this request on to another origin, which was not followed; re-learn it with ${add} if the site moved there`
          : `re-learn it with ${add} if the site moved there`;
      const hint = op.readOnly
        ? `do not retry: ${why}`
        : `the write may have run: check the site first. Do not retry: ${why}`;
      return { tier, class: "error", reason: e.message, hint, step: "relearn" };
    }
    const reason = (e as Error).message.split("\n")[0]!;
    // The site answered with more header bytes than Node's fetch reads (16 KB; YouTube sends ~19 KB):
    // a browser reads them, so a read climbs as from a block. A write did reach the site: never resent.
    if (tier === 1 && op.readOnly && /UND_ERR_HEADERS_OVERFLOW/.test(reason))
      return { tier, class: "blocked", reason: `the answer's headers are too large for plain HTTP (${reason})` };
    // No answer (a timeout, a reset, a page that did not load) teaches nothing about the request; a
    // trigger step that failed (its button is gone) does.
    return {
      tier,
      class: "error",
      reason,
      ...(tier < 3 || e instanceof PageUnreachable ? { server: true } : {}),
      // tier 2 fetches from the site's origin page: when that did not load, the request never left
      ...(tier === 2 && e instanceof PageUnreachable ? { unsent: true } : {}),
    };
  }
}

/**
 * The browser's cookies for the op's site, or undefined when they cannot be read: api-anything's own
 * profile's; with API_ANYTHING_CDP_SESSIONS=user, for the user's own spec, the attached browser's own,
 * asked for the site's addresses only. Any other spec's read of an attached browser is refused.
 */
async function browserCookies(
  site: string,
  shared: Site["shared"],
  op: Operation,
): Promise<StoredCookie[] | undefined> {
  if (!browserAvailable()) return undefined;
  try {
    const spec = shared ? undefined : specOf(site);
    const pages = spec ? [spec.baseUrl, ...spec.operations.flatMap((o) => [o.trigger.url, o.request.url])] : [];
    return await profileCookies({
      url: op.request.url,
      profileDir: profileDir(),
      own: !shared && !op.publicOnly,
      pages,
    });
  } catch {
    return undefined;
  }
}

/**
 * Replace the jar with the profile's cookies. `changed`: that changes the request this tier sends (a
 * tier-2 page sends the profile's own cookies, so there the jar only fills `cookie:` refs). `browser`:
 * Chrome was asked for them; it is not started for a profile whose files hold none of the site's.
 */
async function refreshCookies(ctx: Ctx, op: Operation, tier: Tier): Promise<{ changed: boolean; browser?: boolean }> {
  if (!browserAvailable()) return { changed: false };
  const browser = attached() || !!sessionsRefusal() || profileHolds(op.request.url);
  const fresh = browser ? await browserCookies(ctx.site, ctx.shared, op) : [];
  if (!fresh) return { changed: false };
  const swap = () => {
    const s = loadSession(ctx.site);
    const sent = (cookies: StoredCookie[]) => {
      try {
        const { bodyBytes: _bytes, ...req } = buildRequest(op, ctx.args, { ...s, cookies }, ctx.gen, ctx.opts.files);
        if (_bytes)
          req.headers["content-type"] = req.headers["content-type"]!.replace(/boundary=[0-9a-f]{32}/i, "boundary=");
        if (tier > 1) delete req.headers.cookie;
        return JSON.stringify(req);
      } catch {
        return undefined; // a cookie: ref with nowhere to go; the retry reports it like any failed attempt
      }
    };
    const before = sent(s.cookies);
    saveSession(ctx.site, { ...s, cookies: fresh });
    return sent(fresh) !== before;
  };
  try {
    return { changed: withLock(sessionFile(ctx.site), swap), browser };
  } catch {
    return { changed: false }; // a full disk, an unreadable session file: nothing refreshed, and the call keeps its own answer
  }
}

/** Why a call left the browser alone: what signing in again came to minutes ago, and what ends the hold. */
const heldNote = (h: RecoveryHold) =>
  `the browser was not opened to sign in again or heal: at ${new Date(h.at).toISOString()} that ended with ${h.class} (${h.reason}), and the session is the same; it is tried again after a login, or from ${new Date(h.until).toISOString()}`;

/** What a held call answers in place of a browser run: what the last one ended with, so its step is the same. */
const heldAnswer = (h: RecoveryHold, tier: Tier): Attempt => ({
  tier,
  class: h.class,
  reason: h.reason,
  ...(h.status ? { status: h.status } : {}),
  ...(h.missing ? { missing: true } : {}),
});

/** The version that answered in place of a drifted one worked: its report, beside the old one's failure. */
async function queueOk(hash: string, a: Attempt): Promise<void> {
  try {
    if (loadSettings().share) {
      const { queueReport } = await import("./report.js");
      queueReport({ hash, outcome: "ok", tier: a.tier });
    }
  } catch {
    // a lost report, never a lost answer
  }
}

async function onDrift(ctx: Ctx, site: Site, op: Operation, a: Attempt): Promise<Result> {
  const fail = (b: Attempt, extra: Partial<Result> = {}): Result => ({
    ok: false,
    class: b.class,
    tier: b.tier,
    reason: b.reason,
    next: nextFor(b.class, ctx.site, op, b, undefined, ctx.args),
    ...stepOf(b, op, ctx.site, ctx.args),
    ...(b.server ? { server: true as const } : {}),
    ...extra,
  });

  // An op learned signed in, called with no login cookie: the site hides the data from guests; it did not move.
  if (a.missing && op.learnedLoggedIn && !loggedIn(loadSession(ctx.site).cookies, site.loginCookies)) {
    return fail(
      { ...a, class: "auth" },
      { reason: `${a.reason}; the op was learned signed in and the session has no login cookie` },
    );
  }

  /** The op's stored example args, with defaults: a call-only 404 is read against them, and the check below sends them. */
  const examples = exampleArgs(op);

  // Everything below sends again or heals, and a call-only call does neither: it sends no example probe
  // (docs/HOST.md). A 404 whose args are not the op's own example args may name an entity the site does
  // not have, so the step says to read the args rather than assert that the request moved.
  if (ctx.opts.callOnly)
    return fail(
      a,
      op.readOnly
        ? {
            next:
              a.missing && examples && !sameArgs(examples, ctx.args, op)
                ? `check the args against: api-anything ops ${ctx.site}; these args may name something the site does not have, not a request that moved, and call-only mode tries no example args, so run api-anything heal ${ctx.site} ${op.name} only if the example args stopped working`
                : `ask the user to run: api-anything heal ${ctx.site} ${op.name}`,
            nextCall: { action: "heal" },
          }
        : {},
    );

  // A server that sometimes answers without the data (Google's fallback page, issue #21) answers a second
  // try: before the args are blamed or a browser heals, the same request goes once more.
  if (a.missing && op.readOnly && a.tier < 3) {
    const again = await attempt(ctx, op, a.tier, "retry");
    if (again.class === "ok")
      return success(again, { reason: `the first answer had no data (${a.reason}); a second try did` });
    if (learnedNothing(again)) return fail(again);
  }

  // The items still match, but only in markup the page hides (a template or hidden container: SSR a
  // script reveals). Every tier sends the same request and a re-learn reads the same answer, so a
  // browser heal would only learn the hidden copy again: say what it is instead.
  if (a.hidden)
    return fail(a, {
      reason: `${a.reason}; every tier sends the same request and a re-learn would read the same hidden copy, so it was not healed`,
      next: `re-learn ${ctx.site} ${op.name} from what the page shows, not the hidden copy: api-anything add ${ctx.site} ${op.name} ...`,
      nextCall: { action: "relearn" },
    });

  // "No such user" and "no results" look exactly like a moved extract path. If the example args
  // still return data through the same template, nothing drifted: the args are the problem.
  /** the op's own example args got no data either: the args are not the problem */
  let examplesFail = false;
  const lost = a.lost?.join(", ");
  // no example args to tell a field the site dropped from one these args have no value for: fail loudly
  if (lost && op.readOnly && !examples) examplesFail = true;
  if (a.missing && op.readOnly && examples) {
    if (sameArgs(examples, ctx.args, op)) examplesFail = true;
    else {
      const b = await attempt({ ...ctx, args: examples }, op, a.tier, "example");
      const provesRecipe = b.class === "ok" && b.status !== 204 && b.status !== 205;
      if (provesRecipe && lost)
        return success(a, {
          reason: `the answer for these args has no ${lost} (${a.reason}); the example args' answer does, so the operation works`,
        });
      if (provesRecipe) {
        return fail(
          { ...a, class: "input" },
          {
            reason: `no results for these args (${a.reason}); the example args still return data, so the operation works`,
            next: `check the args against: api-anything ops ${ctx.site}; do not heal or re-add`,
          },
        );
      }
      if (b.failureCondition) return fail(a, { reason: `${a.reason}; example args: ${b.reason}` });
      // throttled, challenged or a server failure while checking: stop, don't spend a heal (a browser run) against it
      if (learnedNothing(b)) return fail(b);
      examplesFail = true;
    }
  }
  // The site no longer sends a picked field, for any args: the call fails, naming it, rather than answer
  // without it. The name is the spec author's text (a pick entry is held to no pattern), so `reason`
  // carries it and `next`, the tool's own step, only points there.
  const dropped = (b: Attempt): Partial<Result> => {
    if (!b.lost || !examplesFail) return {};
    const [fields, they, them] = b.lost.length > 1 ? ["fields", "they are", "them"] : ["field", "it is", "it"];
    return {
      next: `if the site still shows the picked ${fields} named in reason, re-learn the response recipe with a new --pick (or --extract): api-anything add ${ctx.site} ${op.name} ... --pick <fields> (api-anything capture <trigger url> shows the response); if ${they} gone for good, drop ${them} from the pick`,
      nextCall: { action: "relearn" },
    };
  };

  // Another install may have repaired this version already, or it degraded and the registry serves the next
  // best: that version is one request, a heal is a browser run.
  if (op.readOnly && op.version) {
    const { adopt, servedNow } = await import("./registry.js");
    const next = await servedNow(ctx.site, op).catch(() => undefined);
    // at the tier the replacement asks for, if the caller allows it: attempt() itself climbs no tier
    const tier = Math.max(a.tier, next?.minTier ?? 1) as Tier;
    if (next?.version && tier <= ctx.maxTier && (tier === 1 || browserAvailable())) {
      const b = await attempt(ctx, next, tier, "heal");
      if (b.class === "ok") {
        adopt(ctx.site, op, next);
        ctx.opts.onAnswered?.(next);
        await queueOk(next.version.hash, b);
        return success(b, {
          healed: true,
          heal: { strategy: "registry", changes: templateChanges(op, next) },
          reason: `${a.reason}; the registry now serves another version of ${op.name}, and it answered`,
        });
      }
    }
  }

  /** Re-learning gives the same request, and even the examples get no data: the response recipe is what moved. */
  const relearnRecipe = (): Partial<Result> => ({
    next: `if the site works in a browser, re-learn the response recipe: api-anything add ${ctx.site} ${op.name} ... --extract <path> (api-anything capture <trigger url> shows the response); otherwise report it`,
    nextCall: { action: "relearn" },
    ...dropped(a),
  });

  // A heal's browser run met a sign-in page or a challenge minutes ago, and would meet it again: its answer stands.
  if (ctx.hold?.heal) return fail(heldAnswer(ctx.hold, a.tier), { reason: `${a.reason}; ${heldNote(ctx.hold)}` });

  let guard: string | undefined;
  // verify is the explicit check: its drift heals (and a heal that saves clears the mark)
  const stale = ctx.opts.ignoreStale ? undefined : staleMark(ctx.site, op.name);
  const healedAt = ctx.opts.ignoreStale ? undefined : lastHealAt(ctx.site, op.name);
  if (stale) guard = `stale until ${new Date(stale.until).toISOString()}: ${stale.reason}`;
  else if (healedAt !== undefined && Date.now() - healedAt < HEAL_GUARD_MS) {
    const reason = `drifted again within 10 min of a heal (${a.reason})`;
    markStale(ctx.site, op.name, reason);
    guard = `marked stale: ${reason}`;
  }
  if (guard) {
    // Not re-healed. A read can still get its answer from the site's own frontend.
    if (op.readOnly && a.tier < 3 && ctx.maxTier >= 3 && stale?.tier3 !== false && browserAvailable()) {
      const b = await attempt(ctx, op, 3, "recovery");
      if (b.class === "ok") return success(b, { reason: guard });
      if (b.failureCondition) return fail(b);
      ctx.setHold?.(b, true);
      // the site's own request doesn't answer either: stop paying a browser run per call (a challenge,
      // a limit or a sign-in page says nothing about that)
      if (!b.hint && !learnedNothing(b))
        markStale(ctx.site, op.name, stale?.reason ?? guard, undefined, undefined, { tier3: false });
    }
    // `heal` refuses writes: a stale write is re-learned
    const next = op.readOnly
      ? `wait for the stale mark to expire, or force it: api-anything heal ${ctx.site} ${op.name}`
      : `wait for the stale mark to expire, or re-learn it: api-anything add ${ctx.site} ${op.name} ... --write`;
    return fail(a, { reason: `${a.reason}; ${guard}`, next, ...(stale?.recipe ? relearnRecipe() : {}) });
  }

  // A candidate is validated by replaying it; at tier 3 the site's own request would answer instead, validating nothing.
  const h = await safeHeal(
    healOperation(ctx.site, op, ctx.args, {
      validate: (candidate) => attempt(ctx, candidate, Math.min(a.tier, 2) as Tier, "heal"),
      onPageDown: ctx.onHealPageDown,
      fetchImpl: ctx.opts.fetchImpl,
      loginCookies: site.loginCookies,
      // a recapture runs the trigger in the user's profile
      browser: ctx.maxTier > 1 && !ctx.unconfirmed,
    }),
  );
  if (h.outcome === "healed") {
    ctx.opts.onAnswered?.(h.operation);
    return success(h.attempt, { healed: true, heal: { strategy: h.strategy, changes: h.changes } });
  }
  // Throttled, challenged, logged out, or no browser: nothing was learned about the op, so it is not stale.
  if (h.outcome === "failed" && h.transient) {
    if (h.attempt?.failureCondition) return fail(h.attempt);
    // the replay that would have saved a candidate got no answer, but the site's own request did: that is the tier-3 read
    if (h.fallback?.class === "ok" && ctx.maxTier >= 3)
      return success(h.fallback, { reason: `heal stopped (${h.reason}); answered by the site's own request` });
    const b = h.attempt ?? a;
    // tier 3: the browser run itself ended there, not a replay over plain HTTP
    if (b.tier === 3) ctx.setHold?.(b, true);
    return fail(b, { reason: `${a.reason}; heal stopped: ${h.reason}` });
  }
  // A heal that tried everything and failed would fail the same way on the next call: don't rerun the browser each time.
  if (h.outcome === "failed" && ctx.maxTier > 1)
    markStale(ctx.site, op.name, `heal failed: ${h.reason}`, undefined, undefined, {
      tier3: h.fallback?.class === "ok",
    });
  // The template can't be replayed, but the site's own request answered: that is the tier-3 read.
  if (h.fallback?.class === "ok" && ctx.maxTier >= 3)
    return success(h.fallback, { reason: `heal failed (${h.reason}); answered by the site's own request` });
  if (h.outcome === "identical") {
    if (examplesFail) {
      // The response recipe drifted (a renamed field), or the site is down: another browser run learns the same.
      const reason = `the site takes the same request but its response lacks the data (${a.reason}), for the op's example args too`;
      markStale(ctx.site, op.name, reason, undefined, undefined, { tier3: false, recipe: true });
      return fail({ ...a, class: "drift" }, { reason, ...relearnRecipe() });
    }
    return fail(
      { ...a, class: "input" },
      {
        reason: `not drift: re-learning gave a byte-identical template (${a.reason})`,
        next: `check the args against api-anything ops ${ctx.site}; if the site needs an account, ask the user to run api-anything login ${ctx.site}`,
      },
    );
  }
  const b = h.attempt ?? h.fallback ?? a;
  return fail(b, { reason: `${b.reason}; heal failed: ${h.reason}`, ...dropped(b) });
}

/** The site and op a call names, from local files only, or the failure a call answers without sending. */
export function resolveCall(
  siteName: string,
  opName: string,
): { site: Site; op: Operation; theirs: boolean; source: Resolved["source"] } | Result {
  let r: ReturnType<typeof loadSite>;
  try {
    r = loadSite(siteName);
  } catch (e) {
    const bad = /invalid site name/.test((e as Error).message);
    return {
      ok: false,
      class: bad ? "input" : "error",
      reason: (e as Error).message.split("\n")[0],
      next: bad ? "api-anything sites lists what exists" : "fix or delete that spec file, then retry once",
      // a broken file on this machine: the user fixes it, then the call works
      ...(bad ? { nextCall: { action: "list_sites" } } : { nextCall: { action: "report" }, retry: "after_fix" }),
    };
  }
  if (!r)
    return {
      ok: false,
      class: "input",
      reason: `no site "${siteName}"${localOnly() ? " on this machine, and this install is local-only, so the shared catalog was not asked" : ""}`,
      next: localOnly()
        ? `api-anything sites lists what exists here; ${localOnlyOff()}`
        : `api-anything sites lists what exists; api-anything pull ${siteName} fetches it if someone shared it`,
      nextCall: { action: "list_sites" },
    };
  const op = r.site.operations.find((o) => o.name === opName);
  if (!op)
    return {
      ok: false,
      class: "input",
      reason: `no operation "${opName}" on ${r.site.name}`,
      next: `api-anything ops ${r.site.name}`,
      // the site is known though the op is not: the step lists its ops
      nextCall: { action: "fix_args", site: r.site.name },
    };
  // someone else's: pulled, bundled, or a heal's copy of a pulled one
  return { site: r.site, op, theirs: r.source !== "user" || !!r.site.shared, source: r.source };
}

/**
 * A write's readback: the op's read, run once after the write was sent. It is a read, never a
 * resend. Finding the write makes the result `applied` (and ok, whatever its own answer was); not
 * finding it, or a read that fails, changes nothing but `reason`: the site may show it later.
 * A read the op carries (a shared write's) runs as a proof: under the write's own version, so with
 * the trust its spec has, and leaving nothing behind (no remembered tier, heal or report) but the
 * cool-down a rate limit or block sets.
 */
async function readBack(
  site: Site,
  theirs: boolean,
  op: Operation,
  args: Record<string, unknown>,
  r: Result,
  opts: CallOptions,
): Promise<Result> {
  const rb = op.readback!;
  const name = readbackName(rb);
  const readArgs = Object.fromEntries(Object.entries(rb.args).map(([k, v]) => [k, fillTemplate(v, args)]));
  // the read is no version of the write
  const o: CallOptions = {
    ...opts,
    allowWrites: false,
    files: undefined,
    again: undefined,
    idempotencyKey: undefined,
    filesDir: undefined,
    fileBytes: undefined,
    onAnswered: undefined,
    view: undefined,
    trace: undefined,
    maxAgeMs: undefined,
    changes: undefined,
    changesOnly: undefined,
    watch: undefined,
    budgetExempt: true,
  };
  const read =
    "op" in rb
      ? await callOperation(site.name, rb.op, readArgs, o, true)
      : await run(site, { ...proofOp(rb.read), ...(op.version ? { version: op.version } : {}) }, readArgs, o, {
          theirs,
          proof: true,
        });
  const noted = (note: string): Result => ({ ...r, reason: r.reason ? `${r.reason}; ${note}` : note });
  if (!read.ok)
    return noted(
      `could not read it back with ${name} (${read.class}: ${read.reason ?? "no reason"}), so it stays ${r.write}`,
    );
  const items = Array.isArray(read.data) ? read.data : read.data == null ? [] : [read.data];
  const want = rb.find && fillTemplate(rb.find.equals, args).trim();
  const found = rb.find
    ? items.some((item) => {
        const v = getPath(item, rb.find!.field);
        return v != null && typeof v !== "object" && asText(v).trim() === want;
      })
    : !isEmpty(read.data);
  if (!found)
    return noted(
      `read back with ${name}: not found${read.truncated ? " in the part of its answer that fitted" : ""}, so it stays ${r.write}: the site may not show it yet; check the site before any retry`,
    );
  const { retry: _retry, nextCall: _next, next: _hint, server: _server, ...kept } = r;
  const note = `read back with ${name}: found it`;
  return { ...kept, ok: true, class: "ok", write: "applied", reason: r.reason ? `${r.reason}; ${note}` : note };
}

/**
 * An address a spec holds, as `next` may show it. `next` is the tool's own step and the address is
 * text the spec's author chose (a default's too), so it is shown only as far as no words are spelled
 * in it. `URL` leaves no bare space, so a space is an escape or a `+`: the path is cut at the first
 * segment that holds one, a query pair that holds one is left out, and so is such a fragment. Over 200
 * characters, the origin alone. ponytail: words joined by `-` or `_` still pass, within that length.
 */
function shownAddress(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "the site";
  }
  if (!/^https?:$/.test(u.protocol)) return "the site";
  const words = (part: string) => {
    try {
      // still an escape once decoded: one escaped twice
      return /[\s+]|%[0-9a-f]{2}/i.test(decodeURIComponent(part));
    } catch {
      return true;
    }
  };
  const segments = u.pathname.split("/");
  const cut = segments.findIndex(words);
  const query = u.search
    .slice(1)
    .split("&")
    .filter((pair) => pair && !words(pair))
    .join("&");
  const out =
    cut >= 0
      ? `${u.origin}${segments.slice(0, cut).join("/")}/`
      : `${u.origin}${u.pathname}${query ? `?${query}` : ""}${words(u.hash) ? "" : u.hash}`;
  return out.length > 200 ? u.origin : out;
}

/**
 * Where to check a write that may have gone through: the page it is made on, with the call's args, and
 * its readback. `given`: the args the caller itself passed, before the spec's defaults.
 */
function whereToLook(op: Operation, args: Record<string, unknown>, given: Record<string, unknown>): string {
  const rb = op.readback;
  const readArgs = rb && Object.fromEntries(Object.entries(rb.args).map(([k, v]) => [k, fillTemplate(v, args)]));
  // a readback's arg is its template's text around the write's args: repeated only when all of it is a value the caller passed
  const passed = new Set(Object.values(given).map(asText));
  const own = readArgs && Object.values(readArgs).every((v) => passed.has(v));
  // a read the write carries is no op of the site to call: its page is where to look
  const read = !rb
    ? ""
    : "op" in rb
      ? `, or with its readback: the read ${rb.op}${own ? ` with args ${JSON.stringify(readArgs)}` : ""}`
      : `, or where its readback ${rb.read.name} reads: ${shownAddress(fillTrigger(rb.read.trigger, readArgs!).url)}`;
  return `. Look on ${shownAddress(fillTrigger(op.trigger, args).url)}${read}`;
}

/** A cool-down answers without sending; the calling op's reach decides the next step. */
function cooled(c: CoolDown, site: Site, op: Operation, now = Date.now()): Result {
  const name = site.name;
  const scope = c.class === "rate" && c.op ? `${name}/${c.op}` : name;
  const reason = `not sent: ${scope} answered ${c.class} at ${new Date(c.at).toISOString()} (${c.reason}), so nothing goes to it until ${new Date(c.until).toISOString()}`;
  const wait = { ok: false, class: c.class, reason, retryAfterMs: Math.max(0, c.until - now), cooling: true as const };
  if (c.class === "rate") return { ...wait, next: "rate limited: do not retry before retryAfterMs; nothing was sent" };
  if (c.status === 451) return { ...wait, next: REGION, nextCall: { action: "report" }, retry: "no" };
  return { ...wait, ...coolStep(name, op, site.shared) };
}

/**
 * Respect a rate limit or block before sending the next call. A 429 from a named op's own request
 * holds that op; a shared quota, a trigger page's failure, or a block can affect the whole site.
 */
function coolAfter(site: string, op: Operation, r: Result, last: Attempt | undefined, proof: boolean): void {
  if (r.ok || !last || last.class !== r.class) return;
  if (r.class === "rate") {
    const ms = r.retryAfterMs ?? RATE_COOL_MS;
    if (ms > 0)
      coolDown(
        site,
        {
          class: "rate",
          reason: r.reason ?? last.reason,
          rateLimitResetAt: last.rateLimitResetAt,
          ...(!proof && !last.unsent && last.operationRateLimit ? { op: op.name } : {}),
        },
        ms,
      );
  } else if (r.class === "blocked" && (last.status === 451 || last.tier === topTier(op)))
    coolDown(
      site,
      {
        class: "blocked",
        reason: r.reason ?? last.reason,
        op: op.name,
        ...(last.status ? { status: last.status } : {}),
      },
      BLOCKED_COOL_MS,
    );
}

/** The answer to a write the ledger held back: nothing is sent. */
function heldBack(g: Exclude<WriteGate, { send: true }>, op: Operation): Result {
  const when = new Date(g.earlier.at).toISOString();
  const was: WriteStatus = g.earlier.status === "sending" ? "may_have_applied" : g.earlier.status;
  const did =
    was === "applied"
      ? "a read back found it"
      : was === "accepted"
        ? "the site accepted it"
        : "it may have gone through";
  const again = "repeat the call with again (CLI --again, MCP again: true)";
  if (g.why === "key_reused")
    return {
      ok: false,
      class: "input",
      write: "not_sent",
      reason: `not sent: this idempotency key was used at ${when} for ${op.name} with other args`,
      next: "give each different write its own idempotency key",
    };
  if (g.why === "replay") {
    const ok = g.earlier.ok === true && (was === "accepted" || was === "applied");
    return {
      ok,
      class: ok ? "ok" : ((g.earlier.class as CallResult["class"] | undefined) ?? "error"),
      write: was,
      reason: `not sent again: this idempotency key was sent at ${when}, and this is that call's record (${did})`,
      ...(ok ? {} : { next: "the write may have gone through: check the site before any retry" }),
    };
  }
  return {
    ok: false,
    class: "duplicate",
    write: "not_sent",
    reason: `not sent: the same write (same args) was sent at ${when} and ${did}`,
    next: `check the site: the write is probably there. Only if it is not, and the user wants it sent again, ${again}`,
  };
}

/** Where a read's answers are kept: its cache entry, and the baseline of the watcher a `changes` call compares for. */
interface Keep {
  cache: string;
  watch?: string;
  /** `opPrint`: what a cache entry must have been answered by */
  op: string;
  /** `recipeOf`: what a baseline must have been shaped by */
  recipe: string;
}

/**
 * A read that answered, and a view that names what the answer does not hold. The site's answer is kept, so
 * the corrected view costs no request; the call log and the registry have it as the ok answer it was.
 */
function unanswerable(out: CallResult, reason: string, opts: CallOptions, limits: AnswerLimits): CallResult {
  const { data, ...rest } = out;
  const resultId = opts.callOnly ? undefined : keepResult(data, limits);
  return {
    ...rest,
    ok: false,
    class: "input",
    reason,
    next: resultId
      ? `correct the view and pass it to get_result with this resultId (CLI: api-anything result ${resultId}): the answer is kept, so no site request is needed`
      : "correct the view and call again",
    retry: "after_fix",
    ...(resultId ? { resultId } : {}),
  };
}

/**
 * An ok answer as the caller asked for it: kept as the cache entry, compared with its watcher's
 * baseline and kept in its place, then shaped by its view. `hit`: the cache entry this answer is,
 * served from it (not kept again). Only a `changes` call moves a baseline. `unkept`: why this answer
 * is not the looked-up session's, so it is neither kept nor compared with that session's baseline.
 */
function shape(
  out: CallResult,
  op: Operation,
  opts: CallOptions,
  keep?: Keep,
  hit?: Snapshot,
  unkept?: string,
): CallResult {
  let changes: Changes | undefined;
  const limits: AnswerLimits = {
    // the stream's own cut (the view's is added below)
    ...(out.truncated ? { truncated: out.truncated } : {}),
    ...(out.nextPage !== undefined ? { nextPage: out.nextPage } : {}),
    ...(out.hasMore !== undefined ? { hasMore: out.hasMore } : {}),
    ...(out.total !== undefined ? { total: out.total } : {}),
  };
  const at = hit?.at ?? clock.now();
  if (keep && !unkept && !hit)
    saveSnapshot(keep.cache, { at, op: keep.op, ...(out.tier ? { tier: out.tier } : {}), data: out.data, ...limits });
  if (op.paging) limits.paged = true;
  // what a write answered is the record of what it did: nothing in a view hides it
  if (!op.readOnly) limits.ofWrite = true;
  const { where, sort, limit, ...rest } = opts.view ?? {};
  const unfiltered = !op.readOnly && (where || sort !== undefined || limit !== undefined);
  const view: ResultView | undefined = op.readOnly ? opts.view : rest;
  if (unfiltered) {
    const note = "view.where, sort and limit are for reads: this write's answer is not filtered";
    out = { ...out, warning: out.warning ? `${out.warning}; ${note}` : note };
  }
  const chosen = filterAnswer(out.data, view);
  // before the baseline moves: a caller who saw no changes must still be told of them
  if ("problem" in chosen) return unanswerable(out, chosen.problem, opts, limits);
  const filtered = chosen.filtered ? { filtered: filterNote(chosen.filtered, view, limits) } : {};
  if (keep && unkept) {
    if (keep.watch) changes = { first: true, retained: false, reason: unkept };
  } else if (keep?.watch) {
    const { paged: _paged, ofWrite: _write, ...kept } = limits;
    const now = { full: chosen.value, shown: projectView(chosen.value, view) };
    const swapped = swapSnapshot(keep.watch, (prev) => {
      // a baseline of another recipe answers another shape: no comparison, a new start
      const base = prev && prev.op === keep.recipe ? prev : undefined;
      const before = base && asAnswer(base, view);
      // a cache entry older than the baseline would move it back
      const compared = before && {
        ...changesOf(before, now, base.at, op.response.key),
        // what a cut baseline lacked shows as added: the comparison says it was cut
        ...(base.truncated ? { sinceTruncated: base.truncated } : {}),
      };
      if (compared && base.at > at) return { out: compared };
      return { out: compared || { first: true as const }, next: { at, op: keep.recipe, data: out.data, ...kept } };
    });
    changes = swapped.out;
    if (swapped.saved && !swapped.saved.kept)
      changes = {
        ...changes,
        retained: false,
        reason: `this answer was not kept as the baseline: ${swapped.saved.reason}; the next call compares with the one before it`,
      };
    changes = capChanges(changes, view?.maxChars);
  }
  // a write keeps its data: changesOnly is a read's
  if (opts.changesOnly && op.readOnly) {
    const { data: _data, ...rest } = out;
    return { ...rest, ...filtered, ...(changes ? { changes } : {}) };
  }
  const viewed: ResultSlice = opts.whole
    ? { data: projectView(chosen.value, view), ...filtered }
    : resultView(out.data, view, undefined, opts.callOnly, limits, chosen);
  if (viewed.truncated && out.total !== undefined) viewed.truncated += `; the site counts ${out.total} in all`;
  if (viewed.truncated && out.nextPage !== undefined)
    viewed.truncated += `; nextPage starts after the last item of this page, cut or not${opts.callOnly ? "" : "; more stays on this page"}`;
  // a stream read to a bound (out.truncated) and the view's cap each say what they cut
  const truncated = [out.truncated, viewed.truncated].filter(Boolean).join("; ");
  return { ...out, ...viewed, ...(truncated ? { truncated } : {}), ...(changes ? { changes } : {}) };
}

/**
 * A file read's answer with where its file went: after `shape`, so nothing kept or compared holds a path. A view
 * keeps it whatever its fields, since a taken name was saved under another.
 */
function withFile(out: CallResult, file: Delivery | undefined): CallResult {
  if (!file) return out;
  const { path, ...rest } = file;
  return { ...out, ...rest, ...(path !== undefined ? { data: { ...(out.data as object), path } } : {}) };
}

/** The answer when a file read's file has nowhere to go: the caller's directory, not the site's fault. */
const notWritable = (why: string, sent: string): Result => ({
  ok: false,
  class: "error",
  reason: `${why}; ${sent}`,
  next: "ask the user for a files directory that exists and can be written (--files-dir or API_ANYTHING_FILES_DIR), then call again",
  nextCall: { action: "report" },
  retry: "after_fix",
});

/** A baseline as the view reads it; undefined when it held no list to filter as this one is. */
function asAnswer(s: Snapshot, view?: ResultView) {
  const chosen = filterAnswer(s.data, view, true);
  return "problem" in chosen ? undefined : { full: chosen.value, shown: projectView(chosen.value, view) };
}

/** Call one operation. Never throws for site-side failures; the result carries class, reason and next. */
export async function call(
  siteName: string,
  opName: string,
  args: Record<string, unknown> = {},
  opts: CallOptions = {},
): Promise<CallResult> {
  const r = await callOperation(siteName, opName, args, opts);
  // refused before it ran, or answered from a kept answer: no attempt was made
  return opts.trace && !r.trace ? { ...r, trace: [] } : r;
}

async function callOperation(
  siteName: string,
  opName: string,
  args: Record<string, unknown>,
  opts: CallOptions,
  namedReadback = false,
): Promise<CallResult> {
  const t0 = Date.now();
  const problem = viewProblem(opts.view);
  if (problem)
    return {
      ok: false,
      class: "input",
      reason: problem,
      next: "check view.where, sort, limit, fields and maxChars; do not put them in the site's args",
      retry: "after_fix",
      ms: Date.now() - t0,
    };
  const age = opts.maxAgeMs;
  if (age !== undefined && !(Number.isSafeInteger(age) && age >= 0 && age <= KEEP_SNAPSHOT_MS))
    return {
      ok: false,
      class: "input",
      reason: `maxAgeMs must be a whole number of milliseconds from 0 to ${KEEP_SNAPSHOT_MS} (30 days)`,
      next: "pass maxAgeMs as milliseconds (CLI --max-age 30s, 10m, 2h or 1d); do not put it in the site's args",
      retry: "after_fix",
      ms: Date.now() - t0,
    };
  if (opts.watch !== undefined && !(typeof opts.watch === "string" && /^[\w.:-]{1,64}$/.test(opts.watch)))
    return {
      ok: false,
      class: "input",
      reason: "watch must be a name of 1 to 64 letters, digits, _ . : or -",
      next: "pass watch as a short name for this watcher (CLI --watch <name>); do not put it in the site's args",
      retry: "after_fix",
      ms: Date.now() - t0,
    };
  const found = resolveCall(siteName, opName);
  if ("ok" in found) return { ...finish(found, undefined, undefined, []), ms: Date.now() - t0 };
  opts.onAnswered?.(found.op);
  return run(found.site, found.op, args, opts, { theirs: found.theirs, source: found.source, namedReadback }, t0);
}

/**
 * A resolved op's call. `proof`: a write's readback running the read it carries (`readBack`), which
 * answers and changes nothing: no tier remembered, no heal, adopt or stale mark, no report. Its rate
 * limit or block still cools the site down, as a named readback's does.
 */
async function run(
  site: Site,
  op: Operation,
  args: Record<string, unknown>,
  opts: CallOptions,
  how: { theirs: boolean; source?: Resolved["source"]; proof?: boolean; namedReadback?: boolean },
  t0 = Date.now(),
): Promise<CallResult> {
  if (opts.callOnly) {
    const asked = opts.minIntervalMs ?? 0;
    opts = { ...opts, minIntervalMs: Math.max(CALL_ONLY_MIN_INTERVAL_MS, Number.isFinite(asked) ? asked : 0) };
  }
  const log: Attempt[] = [];
  let healPageDown: Attempt | undefined;
  const siteName = site.name;
  const { theirs, proof, namedReadback } = how;
  /** the args the caller passed: `args` takes the spec's defaults below, which are its author's text */
  const given = args;
  /** the jar as the call found it: a value it rotated out can still be quoted in a reason */
  let jar: Session | undefined;
  /** this write's ledger record, settled with what the call did */
  let ledger: string | undefined;
  /** what the call's sends captured (the ctx's, made later): any text field of the result can quote it */
  const seen: Pick<Ctx, "seen" | "seenValues"> = { seen: [], seenValues: [] };
  /** the site's cool-down this call was answered from, sending nothing: no news for the registry */
  let held: CoolDown | undefined;
  /** the site's budget was spent, or API_ANYTHING_PACE is wrong, so nothing was sent: no news for the registry either */
  let spent = false;
  /** where this read's answers are kept, when the call asked for maxAgeMs or changes */
  let keep: Keep | undefined;
  /** `sessionPrint` of the session `keep` was looked up for */
  let keptFor: string | undefined;
  /**
   * Why this call's answer is not kept: the call changed who is answering (a re-imported login, the
   * profile's cookies, a cookie the answer set), so it is not the answer of the session `keep` names.
   * Not filed under the new identity either: an answer that signs the session out, or another
   * process's login or logout meanwhile, would leave it under a session that did not make it.
   */
  const moved = (): string | undefined =>
    printNow() === keptFor
      ? undefined
      : "the session changed during the call (a sign-in was renewed, or the site set a new cookie), so this answer was not kept; the next call keeps its own";
  /** `sessionPrint` of the session as stored now; none for one that cannot be read, which is not the one looked up */
  const printNow = (): string | undefined => {
    try {
      return sessionPrint(op, callSession(site, op, loadSession(siteName), theirs), site.loginCookies);
    } catch {
      return undefined;
    }
  };
  /** the op's recovery hold, when it was set with the session this call found */
  let hold: RecoveryHold | undefined;
  /** the one this call set: for the next calls, not this one */
  let nextHold: RecoveryHold | undefined;
  const done = async (r: Result): Promise<CallResult> => {
    let file: Delivery | undefined;
    if (r.ok && isFileRead(op)) {
      const sessions = [jar, sessionOrNone(siteName), ...captured(seen), credentialArgs(given)];
      const secret = (name: string) =>
        hide(name, sessions, true) !== name || isCredential("", name.replace(/\.[^.]*$/, ""));
      hideName(r.data as FileData, op, secret);
    }
    if (r.ok && isFileRead(op) && !opts.changesOnly)
      try {
        file = deliver(r.data, opts);
      } catch (e) {
        r = { ...notWritable(`the file was not saved: ${(e as Error).message}`, "the site answered"), tier: r.tier };
      }
    let f = finish(r, op, siteName, log);
    // A forced call the site answered ends the cool-down: before its readback, which may start another.
    if (f.ok && opts.ignoreCoolDown && log.length)
      clearCoolDown(siteName, { op: proof || namedReadback ? undefined : op.name });
    if (f.ok && !proof) clearRecoveryHold(siteName, op.name);
    // a cookie this call's refusals set makes no new session
    const kept = f.ok ? undefined : (nextHold ?? hold);
    const print = kept && printNow();
    if (kept && print) moveRecoveryHold(siteName, op.name, kept, print);
    // log: something was sent this call (a ledger hold-back sends nothing, and reads nothing back)
    if (op.readback && log.length && (f.write === "accepted" || f.write === "may_have_applied"))
      f = await readBack(site, theirs, op, args, f, opts);
    if (!op.readOnly && f.nextCall?.action === "check_site")
      f.next = `${f.next ?? "check the site before any retry"}${whereToLook(op, args, given)}`;
    const unsaved = log.find((a) => a.unsaved)?.unsaved;
    if (unsaved) {
      f.warning = unsavedWarning(siteName, unsaved);
      f.next ??= `the write was sent: do not send it again. The session the site set during it was not saved; ${unsavedNext(siteName)}`;
    }
    // the jar is read again only when there is text to hide its values from (a plain success has none)
    if (f.reason || f.next || f.warning || f.heal) {
      const sessions = [jar, sessionOrNone(siteName), ...captured(seen), credentialArgs(given)];
      if (f.reason) f.reason = hide(f.reason, sessions, true);
      if (f.next) f.next = hide(f.next, sessions);
      if (f.warning) f.warning = hide(f.warning, sessions);
      if (f.heal) f.heal = { ...f.heal, changes: f.heal.changes.map((c) => hide(c, sessions)) };
    }
    if (ledger) settleWrite(ledger, f.write ?? "may_have_applied", f);
    // A spent budget is no answer from the site.
    if (!spent) coolAfter(siteName, op, f, healPageDown ?? log.at(-1), !!proof);
    const out = { ...f, ms: Date.now() - t0 };
    if (!proof)
      appendCall({
        site: siteName,
        op: op.name,
        class: out.class,
        ...(log.length && out.tier ? { tier: out.tier } : {}),
        ms: out.ms,
        ...(out.healed ? { healed: true as const } : {}),
        ...(out.write ? { write: out.write } : {}),
      });
    if (how.source && !proof && !held && !spent && !opts.callOnly) {
      const { afterCall } = await import("./report.js");
      afterCall(siteName, op, how.source, out, {
        fetchImpl: opts.fetchImpl,
        minIntervalMs: opts.minIntervalMs,
        // the caller's own values: a heal learned from a run made with them, and its heal-back shares no copy
        args: given,
      });
    }
    const answer =
      out.ok && !proof && out.data !== undefined
        ? withFile(shape(out, op, opts, keep, undefined, keep ? moved() : undefined), file)
        : out;
    if (!opts.trace) return answer;
    // last, so the trace is in no log, ledger, report or kept answer
    const sessions = [jar, sessionOrNone(siteName), ...captured(seen), credentialArgs(given)];
    return { ...answer, trace: traceOf(log, (text) => hide(text, sessions, true)) };
  };
  const write = !op.readOnly;
  let budget: ReturnType<typeof sitePace>;
  try {
    budget = sitePace(site);
  } catch (e) {
    if (!(e instanceof PaceConfigError)) throw e;
    // the user's own setting: nothing about the site or its spec, so nothing for the registry
    spent = true;
    return done({
      ok: false,
      class: "error",
      reason: e.message,
      next: "ask the user to fix API_ANYTHING_PACE (for example interval=2s,perHour=60,<site>:perHour=30)",
      nextCall: { action: "report" },
      retry: "after_fix",
    });
  }
  const burst = opts.minIntervalMs === undefined ? burstOf(budget, BURST) : 0;
  if (budget.minIntervalMs !== undefined)
    opts = { ...opts, minIntervalMs: Math.max(opts.minIntervalMs ?? 1000, budget.minIntervalMs) };
  // A write's readback is part of the write the user asked for: its sends are counted, never refused.
  const sendBudget: SendBudget | undefined = limited(budget)
    ? { site: siteName, pace: budget, ...(proof || opts.budgetExempt ? { exempt: true } : {}) }
    : undefined;
  const overBudget = (over: BudgetSpent): Promise<CallResult> => {
    spent = true;
    return done({
      ok: false,
      class: "rate",
      reason: over.message,
      retryAfterMs: over.retryAfterMs,
      budget: true,
      next: "the site's request budget is spent: do not retry before retryAfterMs; nothing more was sent (the budget is the spec's pace, or API_ANYTHING_PACE)",
    });
  };
  if (write && !proof && !opts.callOnly) {
    // counted, of no site or op: whether agents ask for actions at all
    const { countEvent } = await import("./report.js");
    countEvent(opts.allowWrites ? "write-called" : "write-refused");
  }
  if (write && !opts.allowWrites) {
    return done({
      ok: false,
      class: "refused",
      reason: `${op.name} is a write and writes are not allowed`,
      next: nextFor("refused", siteName, op),
    });
  }
  const unknown = unknownArgs(op, args);
  if (unknown) return done({ ok: false, class: "input", reason: unknown, next: nextFor("input", siteName, op) });
  const unexpectedFile = Object.keys(opts.files ?? {}).find(
    (name) => !op.params.some((p) => p.type === "file" && p.name === name),
  );
  if (unexpectedFile !== undefined)
    return done({
      ok: false,
      class: "input",
      reason: `unknown file param ${JSON.stringify(unexpectedFile)}`,
      next: nextFor("input", siteName, op),
    });
  // Resolved once: the tier-3 trigger and its answer's match take a default just as the request does.
  args = withDefaults(op, args);
  // The session before any kept answer: one is only ever served to the session it was for, and an
  // answer is kept only while the session is still that one when the call ends (`moved`).
  let session: Session;
  try {
    if (theirs) dropUnbound(siteName);
    jar = loadSession(siteName);
    session = callSession(site, op, jar, theirs);
  } catch (e) {
    return done(badSession(siteName, e));
  }
  // the args as the request takes them: one that cannot go is refused before any kept answer is looked up
  try {
    checkingArgs(op, () => buildRequest(op, args, session, undefined, opts.files));
  } catch (e) {
    return done(unsendable(siteName, op, e));
  }
  if (isFileRead(op) && (opts.view?.where || opts.view?.sort !== undefined || opts.view?.limit !== undefined))
    return done({
      ok: false,
      class: "input",
      reason: `view.where, sort and limit choose from a list, and ${op.name} answers a file`,
      next: "leave them off; nothing was sent",
    });
  if (isFileRead(op) && opts.filesDir !== undefined)
    try {
      filesDirectory(opts.filesDir);
    } catch (e) {
      return done(notWritable((e as Error).message, "nothing was sent"));
    }
  const watching = opts.changes || opts.changesOnly || opts.watch !== undefined;
  // A write is never kept or answered from a kept answer: each call is the user's action.
  if (!write && !proof && (opts.maxAgeMs !== undefined || watching)) {
    const id: Identity = { site: siteName, op, args, session: sessionPrint(op, session, site.loginCookies) };
    keptFor = id.session;
    keep = {
      cache: cacheKey(id),
      ...(watching ? { watch: watchKey(id, opts.watch ?? DEFAULT_WATCH) } : {}),
      op: opPrint(site, op),
      recipe: recipeOf(op),
    };
    // a kept answer holds a file's metadata, never its bytes: a caller with somewhere to put them needs the site's
    const wantsFile = isFileRead(op) && (opts.filesDir !== undefined || opts.fileBytes);
    const hit = opts.maxAgeMs !== undefined && !wantsFile ? loadSnapshot(keep.cache) : undefined;
    const ageMs = hit ? clock.now() - hit.at : -1;
    const cap = callTiers(site, op, opts.maxTier).maxTier;
    // nothing was sent: no call log line, no report, no budget spent
    if (hit && hit.op === keep.op && (hit.tier ?? 1) <= cap && ageMs >= 0 && ageMs <= opts.maxAgeMs!)
      return withFile(
        shape(
          {
            ok: true,
            class: "ok",
            data: hit.data,
            ...(hit.nextPage !== undefined ? { nextPage: hit.nextPage } : {}),
            ...(hit.hasMore !== undefined ? { hasMore: hit.hasMore } : {}),
            ...(hit.total !== undefined ? { total: hit.total } : {}),
            ...(hit.truncated ? { truncated: hit.truncated } : {}),
            cached: true,
            ageMs,
            ms: Date.now() - t0,
          },
          op,
          opts,
          keep,
          hit,
        ),
        isFileRead(op) && !opts.changesOnly ? deliver(hit.data, opts) : undefined,
      );
  }
  const capped = unconfirmed(site, op);
  // API_ANYTHING_CDP_SESSIONS=user: the user's own spec is signed in where the attached browser is, and
  // nowhere else is there a sign-in to renew
  const bridgeOwn = browseMode() && !site.shared && !op.publicOnly && op.readOnly;
  const theirBrowser: { text: string; step: NextCall } | undefined = bridgeOwn
    ? {
        text: `sign in to the site in the Chrome the user is signed into (${browseEnv()} runs there)`,
        step: { action: "sign_in_browser" },
      }
    : userSessions() && !site.shared && !op.publicOnly
      ? {
          text: "sign in to the site in the browser api-anything is attached to, in a tab of their own (API_ANYTHING_CDP_SESSIONS=user: calls of their own specs use that browser's sign-ins)",
          step: { action: "sign_in_browser" },
        }
      : undefined;
  // A sign-in in the user's attached browser shows nowhere here, `verify` is the explicit check, and a proof
  // leaves nothing behind: none of them is held.
  const holds = !theirBrowser && !opts.ignoreStale && !proof;
  const failedBefore = holds ? recoveryHold(siteName, op.name) : undefined;
  if (failedBefore && failedBefore.session === sessionPrint(op, session, site.loginCookies)) hold = failedBefore;
  // a proof's op is named by a label, not one the site holds
  const remembered = proof ? undefined : rememberedTier(siteName, op.name);
  // Held, a read starts at the op's own tier: the remembered one failed too. A write keeps to the one it was
  // remembered (and a host's plan was approved) with: another would be one more attempt.
  const tiers = callTiers(site, op, opts.maxTier, hold && op.readOnly ? undefined : remembered);
  let tier = tiers.tier;
  if (tier === 3 && tier > tiers.maxTier && tierTwoOnly(op)) return done(tierBlocked(site, op, tiers, opts.maxTier));
  const unsafeWrite = opts.callOnly && callOnlyWriteRefusal(siteName, op, tier);
  if (unsafeWrite) return done(unsafeWrite);
  // Check a hold before the write's ledger, since nothing has been sent.
  held = opts.ignoreCoolDown
    ? namedReadback
      ? cooling(siteName, op.name, undefined, "op")
      : undefined
    : cooling(siteName, proof ? undefined : op.name);
  if (held) return done(cooled(held, site, op));
  // calls that run beside each other reserve their slots ahead: one told to stop meanwhile holds the rest
  let stop: CoolDown | undefined;
  const stopped = () => {
    stop = cooling(siteName, op.name);
    if (stop) throw new StoppedWaiting();
  };
  // An early answer, before a write's ledger; each send is held to the budget again as it goes (`reserveSend`).
  const over = sendBudget && !sendBudget.exempt ? budgetCheck(siteName, budget) : undefined;
  if (over) return overBudget(over);
  // auth recovery steps taken this call: 1 re-import, 2 the profile's cookies, 3 a trigger run
  let authStep = 0;
  /** where the user signs in again when a re-import brought back no new login (`reimportIfBrowser`) */
  let signIn = theirBrowser;
  const reimport = async () => {
    authStep = 1;
    if (opts.callOnly) return false;
    const { reimportIfBrowser } = await import("./login.js");
    const r = await reimportIfBrowser(siteName, op.request.url, site.loginCookies);
    signIn =
      theirBrowser ??
      (r.signIn && r.profile ? { text: r.signIn, step: { action: "sign_in_browser", profile: r.profile } } : undefined);
    // other cookies than the last import's: maybe a new sign-in (with no `signIn`, nothing was imported)
    if (r.signIn && !r.unchanged) hold = undefined;
    return r.renewed;
  };
  // A write learned signed in, with no live login cookie in the jar (expired, or never there), would be
  // refused, or run as a guest: re-import first, and send nothing while none is back. Before the
  // duplicate guard records it, since it is not sent. The check leaves `guestCookies` out: a spec
  // learned before they were recorded, or on someone else's machine, may have counted a guest name as
  // its login, and a signed-in write must not be refused for that. A guest's write the server answers
  // 401 or 403 is still retried as below.
  if (write && op.learnedLoggedIn && !loggedIn(session.cookies, site.loginCookies)) {
    await reimport();
    // API_ANYTHING_CDP_SESSIONS=user: the sign-in was never imported, it is the attached browser's own
    if (theirBrowser && tiers.maxTier > 1 && !loggedIn(loadSession(siteName).cookies, site.loginCookies)) {
      const fresh = await browserCookies(siteName, site.shared, op);
      if (fresh && loggedIn(fresh, site.loginCookies))
        withLock(sessionFile(siteName), () => saveSession(siteName, { ...loadSession(siteName), cookies: fresh }));
    }
    if (!loggedIn(loadSession(siteName).cookies, site.loginCookies))
      return done({
        ok: false,
        class: "auth",
        reason: `${op.name} is a write learned signed in, and the session holds no live login cookie (expired or missing)${signIn ? `, nor does a re-import bring one back` : ""}: nothing was sent`,
        next: nextFor("auth", siteName, op, undefined, signIn?.text),
        write: "not_sent",
        ...(signIn ? { nextCall: signIn.step } : {}),
      });
  }
  /** the gen slots' seed; a write's is its ledger record's, so one idempotency key sends the same values each time */
  let gen = randomBytes(8).toString("hex");
  if (write) {
    let gate: WriteGate | undefined;
    try {
      gate = beginWrite(siteName, op.name, args, {
        again: opts.again,
        idempotencyKey: opts.idempotencyKey,
        ...(opts.files
          ? {
              files: Object.fromEntries(
                Object.entries(opts.files).map(([k, f]) => [
                  k,
                  { digest: createHash("sha256").update(f.data, "base64").digest("hex"), size: f.size, type: f.type },
                ]),
              ),
            }
          : {}),
      });
    } catch (e) {
      // Another process holds the ledger, maybe recording this same write: never sent past it, even with again.
      if (e instanceof LockBusy)
        return done({
          ok: false,
          class: "error",
          reason: `the write was not sent: ${e.message}`,
          next: e.next,
          nextCall: { action: "retry" },
          retry: "safe",
        });
      // Without a record a repeat cannot be caught: only a caller that already said "send it again" goes on.
      if (!opts.again)
        return done({
          ok: false,
          class: "error",
          reason: `the write was not sent: it could not be recorded first, so a repeat of it could not be caught (${(e as Error).message.split("\n")[0]})`,
          next: "ask the user to make the api-anything home directory writable; only if they want it sent without the duplicate guard, repeat the call with again (CLI --again)",
          nextCall: { action: "report" },
          retry: "after_fix",
        });
    }
    if (gate && !gate.send) return done(heldBack(gate, op));
    ledger = gate?.id;
    if (gate) gen = gate.seed;
  }

  // No login on record for this site: the session has no source (a login records one, logout clears it),
  // the jar has no live login cookie, and the op neither takes a credential nor was learned signed in.
  // Asked when it matters, not at the start: recovery may have put a login in the jar by then.
  const noLogin = () => {
    if (op.slots.some(holdsRef) || op.learnedLoggedIn) return false;
    try {
      const s = loadSession(siteName);
      return !s.source && !loggedIn(s.cookies, site.loginCookies, s.guestCookies);
    } catch {
      return false;
    }
  };
  const ctx: Ctx = {
    site: siteName,
    args,
    opts,
    maxTier: tiers.maxTier,
    log,
    onHealPageDown: (attempt) => {
      healPageDown = attempt;
    },
    shared: site.shared,
    unconfirmed: capped,
    gen,
    ...seen,
    ...(sendBudget ? { budget: sendBudget } : {}),
    burst,
    ...(!write && !proof && !opts.ignoreCoolDown ? { afterWait: stopped } : {}),
    ...(site.loginCookies ? { loginCookies: site.loginCookies } : {}),
    get hold() {
      return hold;
    },
    setHold: (a, heal) => {
      const session = holds && (a.class === "auth" || a.class === "blocked") ? printNow() : undefined;
      if (!session) return;
      nextHold = holdRecovery(
        siteName,
        op.name,
        {
          session,
          class: a.class as RecoveryHold["class"],
          // kept on disk and said to later calls, which cannot know what credentials this one's args held
          reason: hide(a.reason, [credentialArgs(given)], true),
          ...(a.status ? { status: a.status } : {}),
          ...(a.missing ? { missing: true } : {}),
          ...(heal ? { heal } : {}),
        },
        t0,
      );
    },
  };
  /**
   * Whether this call's browser steps toward an answer all heard from the site: false once one did not (a busy
   * profile, a page that did not load, a rate limit), undefined while none ran.
   */
  let heard: boolean | undefined;
  const stepped = (ok: boolean) => {
    heard = heard !== false && ok;
  };
  const spoke = (a: Attempt) => a.class !== "error" && a.class !== "rate";
  /**
   * Every step this op may take was tried and the site still says auth: the next calls do not start the
   * browser for the same answer. Not when this call's own tier cap left a step out.
   */
  const gaveUp = (a: Attempt) => {
    if (a.class === "auth" && heard && ctx.maxTier === callTiers(site, op).maxTier) ctx.setHold?.(a);
  };
  // Why a call ran above tier 1, so a slow call explains itself.
  const notes: string[] = tier > op.minTier ? [`started at tier ${tier}: an earlier call escalated there`] : [];
  const noted = (a: Attempt) => success(a, notes.length ? { reason: notes.join("; ") } : {});
  let examplesChecked = false;
  let plainTried = false;
  /** Transient 502/503/504 retries used by this call, across tiers. */
  let transientTries = 0;
  let tier2RetryDeadline: number | undefined;
  /**
   * A remembered escalation is a speed hint: when the tier it names fails a read, the call starts once
   * more at the op's own tier, where an answer forgets it. `hinted` is that tier until then; `fellFrom`
   * is its failure, which ends the call if the ladder climbs back to it, so it is not tried twice.
   */
  let hinted = !write && remembered !== undefined && tier > op.minTier ? tier : undefined;
  let fellFrom: { tier: Tier; a?: Attempt } | undefined;
  const fallBack = (why: string) => {
    notes.push(`tier ${tier}, remembered from an earlier call, ${why}; tried tier ${op.minTier} again`);
    tier = op.minTier as Tier;
    hinted = undefined;
  };
  const failed = (x: Attempt, at: Tier, reason: string): Promise<CallResult> =>
    done({
      ok: false,
      class: x.class,
      tier: at,
      reason,
      next: nextFor(x.class, siteName, op, x, signIn?.text, ctx.args),
      ...(x.class === "auth" && signIn ? { nextCall: signIn.step } : {}),
      ...stepOf(x, op, siteName, ctx.args),
      ...(x.server ? { server: true as const } : {}),
      ...(x.bridge ? { bridge: true as const } : {}),
    });
  // A send the budget refuses, at any tier or retry, ends the call: nothing more went.
  const ladder = async (): Promise<CallResult> => {
    for (;;) {
      if (fellFrom?.a && tier >= fellFrom.tier) {
        gaveUp(fellFrom.a);
        return failed(fellFrom.a, fellFrom.tier, notes.join("; "));
      }
      if (tier > ctx.maxTier) return done(tierBlocked(site, op, { tier, maxTier: ctx.maxTier }, opts.maxTier, notes));
      if (tier > 1 && !browserAvailable()) {
        if (hinted === tier) {
          fellFrom = { tier };
          fallBack("needs a Chromium browser, and none was found");
          continue;
        }
        return done({
          ok: false,
          class: "blocked",
          tier,
          reason: `tier ${tier} needs a Chromium browser (Google Chrome, Brave, Edge or Chromium)`,
          next: "install one, or set API_ANYTHING_BROWSER to its path, then retry once",
          nextCall: { action: "install_browser" },
        });
      }
      const tier2Budget = tier === 2 ? (ctx.opts.timeoutMs ?? PAGE_FETCH_TIMEOUT_MS) : undefined;
      const deadline = tier2Budget === undefined ? undefined : (tier2RetryDeadline ?? performance.now() + tier2Budget);
      const attemptCtx =
        deadline !== undefined && tier2RetryDeadline !== undefined
          ? { ...ctx, opts: { ...ctx.opts, timeoutMs: Math.max(1, Math.ceil(deadline - performance.now())) } }
          : ctx;
      tier2RetryDeadline = undefined;
      const a = await attempt(attemptCtx, op, tier);
      if (a.note) notes.push(a.note);
      if (a.class === "ok") {
        // Only an escalation is remembered; a tier the spec itself asks for is not, so editing minTier takes effect.
        const keep = tier > op.minTier ? tier : undefined;
        if (remembered !== keep && !proof) rememberTier(siteName, op.name, keep);
        return done(noted(a));
      }
      const fail = (x = a, reason = a.note ? `${a.reason}; ${a.note}` : a.reason): Promise<CallResult> =>
        failed(x, tier, reason);
      if (a.failureCondition) return fail();
      // Approval covers this transport and session, not a retry in another profile or with refreshed cookies.
      if (write && (opts.callOnly || !notRun(a))) return fail();
      // A rate limit or a 451 is the site's answer to this client and network, and `input` the args':
      // another tier meets the same. Anything else may be the remembered tier's own (a lapsed profile).
      if (hinted === tier && a.class !== "rate" && a.class !== "input" && a.status !== 451) {
        fellFrom = { tier, a };
        stepped(spoke(a));
        fallBack(`said ${a.class} (${a.reason})`);
        continue;
      }
      // A transient server error says nothing about the request; repeating a read cannot double
      // anything. A call-only call owns its own retry policy.
      if (!write && !opts.callOnly && a.class === "error" && SERVER_TRANSIENT.has(a.status ?? 0)) {
        if (transientTries < SERVER_TRANSIENT_RETRIES) {
          const delay = 250 * (transientTries + 1);
          if (deadline !== undefined && performance.now() + delay >= deadline)
            return fail(a, `${a.reason}; not retried within the tier 2 timeout budget`);
          await new Promise((r) => setTimeout(r, delay));
          if (deadline !== undefined && performance.now() >= deadline)
            return fail(a, `${a.reason}; not retried within the tier 2 timeout budget`);
          tier2RetryDeadline = deadline;
          transientTries++;
          notes.push(`tier ${tier} answered ${a.status} (${a.reason}); the read was sent again`);
          continue;
        }
        return fail(a, `${a.reason}; transient retry budget exhausted after ${transientTries} retries`);
      }
      // Plain HTTP refused a read from a site with no login on record. Some walls refuse a client that
      // claims to be Chrome without Chrome's TLS (Hacker News's 419 "Sorry"): the same request goes once
      // more without the browser's identity headers, before any recovery or browser. Nothing is kept, so
      // the next call sends the stored template first and pays this one fast request again.
      const plain =
        tier === 1 && !write && !plainTried && (a.class === "auth" || a.class === "blocked") && withoutIdentity(op);
      if (plain && noLogin()) {
        plainTried = true;
        const b = await attempt(ctx, plain, 1, "plain");
        const why = `tier 1 said ${a.class} (${a.reason})`;
        if (b.class === "ok") {
          if (remembered !== undefined) rememberTier(siteName, op.name, undefined);
          const reason = [...notes, `${why}; plain HTTP answered without the browser's identity headers`];
          return done(success(b, { reason: reason.join("; ") }));
        }
        // The site's answer applies at this tier too: a browser would only add load.
        if (b.class === "rate" || b.failureCondition)
          return fail(b, `${why}; without the browser's identity headers: ${b.reason}`);
      }
      // A bare 403 is a wall or a refusal of this one entity (a private profile): if the example args
      // answer through the same tier, the args are the problem, and a browser run would not help.
      if (a.class === "blocked" && a.missing && !write && !examplesChecked && !opts.callOnly) {
        examplesChecked = true;
        const examples = exampleArgs(op);
        const b =
          examples && !sameArgs(examples, args, op)
            ? await attempt({ ...ctx, args: examples }, op, tier, "example")
            : undefined;
        // a 429 is the site's answer to this client: a browser would only add load, and the wait is recorded
        if (b?.class === "rate")
          return fail(b, `tier ${tier} said blocked (${a.reason}); the example args: ${b.reason}`);
        if (b?.failureCondition) return fail(a, `${a.reason}; example args: ${b.reason}`);
        if (b?.class === "ok") {
          return done({
            ok: false,
            class: "input",
            tier,
            reason: `refused for these args (${a.reason}); the example args still return data, so the operation works`,
            next: `check the args (a private, restricted or missing entity is refused this way) against: api-anything ops ${siteName}; do not heal or re-add`,
          });
        }
      }
      // a 451 is the site's answer to this network: a browser on it gets the same
      if (a.class === "blocked" && tier < topTier(op) && a.status !== 451) {
        // held: the tiers above met the sign-in or the challenge with this session, unless a re-import brings another
        if (hold && !write && tier === 1) {
          if (authStep < 1 && (await reimport())) continue;
          if (hold) return failed(heldAnswer(hold, tier), tier, `${a.reason}; ${heldNote(hold)}`);
        }
        notes.push(`tier ${tier} was blocked (${a.reason})`);
        tier++;
        continue;
      }
      // Each step once per call, at any tier; a retry that still says auth goes on to the next step (a
      // changed analytics cookie is a changed request, not a renewed token). A write gets here only
      // when it certainly did not run.
      if (a.class === "auth" && authStep < 3) {
        // An imported session is a mirror of the everyday browser: silently re-import from the same
        // profile once (browserless), in case the human re-signed in there. It lands in the jar and
        // in the Chrome profile tiers 2 and 3 send from. Then retry.
        if (authStep < 1 && (await reimport())) continue;
        // tier 3 ran the site's own page: the profile's cookies and session values are what it just used
        if (tier === 3 || ctx.maxTier <= 1) return fail();
        if (authStep < 2 && !hold) {
          authStep = 2;
          // the profile's cookies into the jar: none of the user's session is touched for an unconfirmed op
          if (!ctx.unconfirmed) {
            const r = await refreshCookies(ctx, op, tier);
            if (r.browser !== false) stepped(!!r.browser);
            if (r.changed) continue;
          }
        }
        authStep = 3;
        // Session values (a bearer, a guest token) come from the site's own requests: a trigger run
        // refreshes them, and for a read its answer is this call's answer.
        const refreshable = !hold && ctx.maxTier >= 3 && browserAvailable() && holdsSessionValue(op);
        if (op.readOnly && refreshable && fellFrom?.tier !== 3) {
          const b = await attempt(ctx, op, 3, "recovery");
          stepped(spoke(b));
          if (b.class === "ok") {
            const why = [...notes, `tier ${tier} said ${a.class} (${a.reason})`].join("; ");
            return done(success(b, { reason: `${why}; refreshed the session through the site's own request` }));
          }
          // The run answered other args (a trigger fixed to one page), but it refreshed the session values: retry once.
          continue;
        }
        // A write's page-issued token (a CSRF field, fb_dtsg) went stale, and a login renews only cookies:
        // run the trigger as learning does, the write intercepted and never sent, to refresh it; retry once.
        if (!op.readOnly && refreshable) {
          try {
            await runOpTrigger(siteName, op, args, { intercept: true });
            stepped(true);
            continue;
          } catch {
            stepped(false);
            // no browser run: the call keeps its auth answer
          }
        }
      }
      // a proof that drifted is no answer: the write stays as it was, and its read is not healed here
      if (a.class === "drift" && !proof && !op.params.some((p) => p.type === "file"))
        return done(await onDrift(ctx, site, op, a));
      // Recovery is spent, plain HTTP still says auth, and the site has no login on record that could
      // have run out: a wall that answers 419 or 401 to what is not a browser looks the same. One tier-2
      // attempt tells them apart, for a read only: a page can send a request more than once (its own
      // scripts, a retry after a navigation or a reset), and a write is sent once. When the attempt does
      // not get the data, the call ends with tier 1's answer.
      if (
        a.class === "auth" &&
        tier === 1 &&
        !write &&
        ctx.maxTier >= 2 &&
        fellFrom?.tier !== 2 &&
        !hold &&
        browserAvailable() &&
        noLogin()
      ) {
        const b = await attempt(ctx, op, 2, "recovery");
        stepped(spoke(b));
        if (b.class === "ok") {
          if (!proof) rememberTier(siteName, op.name, 2);
          const why = `tier 1 said auth with no login on record for this site (${a.reason}); a real page got the answer`;
          return done(success(b, { reason: why }));
        }
        if (b.failureCondition) return failed(b, b.tier, b.reason);
      }
      gaveUp(a);
      // A credential marked public (a web app's shared bearer) answers auth when the site rotated it,
      // which no login fixes: re-learn it from the page, as for drift.
      if (a.class === "auth" && op.readOnly && op.public?.length && noLogin() && !proof && !opts.callOnly)
        return done(await onDrift(ctx, site, op, { ...a, class: "drift" }));
      if (hold && a.class === "auth" && ctx.maxTier > 1 && browserAvailable())
        return fail(a, `${a.reason}; ${heldNote(hold)}`);
      return fail();
    }
  };
  try {
    return await ladder();
  } catch (e) {
    if (e instanceof BudgetSpent) return overBudget(e);
    if (e instanceof StoppedWaiting && stop) return done(cooled(stop, site, op));
    throw e;
  }
}

/** Forced heal for `api-anything heal`: ignores the stale guard. Reads only; a write's check would perform it. */
export async function heal(
  siteName: string,
  opName: string,
  args: Record<string, unknown> = {},
  opts: CallOptions = {},
): Promise<CallResult & { strategy?: string }> {
  const t0 = Date.now();
  const log: Attempt[] = [];
  let resolved: Operation | undefined;
  const seen: Pick<Ctx, "seen" | "seenValues"> = { seen: [], seenValues: [] };
  const done = (r: Result, extra: { strategy?: string } = {}): CallResult & { strategy?: string } => {
    const f = finish(r, resolved, resolved ? siteName : undefined, log);
    const sessions = [resolved ? sessionOrNone(siteName) : undefined, ...captured(seen), credentialArgs(args)];
    if (f.reason) f.reason = hide(f.reason, sessions, true);
    if (f.next) f.next = hide(f.next, sessions);
    if (f.warning) f.warning = hide(f.warning, sessions);
    if (f.heal) f.heal = { ...f.heal, changes: f.heal.changes.map((c) => hide(c, sessions)) };
    return {
      ...f,
      ...(f.ok && f.data !== undefined ? resultView(f.data) : {}),
      ...extra,
      ms: Date.now() - t0,
    };
  };
  if (opts.callOnly)
    return done({
      ok: false,
      class: "refused",
      reason: "callOnly does not heal operations",
      next: `ask the user to run: api-anything heal ${siteName} ${opName}`,
      nextCall: { action: "heal" },
    });
  const found = resolveCall(siteName, opName);
  if ("ok" in found) return done(found);
  const { site, op, theirs } = found;
  resolved = op;
  siteName = site.name;
  if (theirs) dropUnbound(siteName);
  if (!op.readOnly) {
    return done({
      ok: false,
      class: "refused",
      reason: "healing a write is validated by performing it",
      next: `writes heal during a real call: api-anything call ${siteName} ${opName} ... --allow-writes`,
      nextCall: { action: "report" },
      retry: "no",
    });
  }
  const capped = unconfirmed(site, op);
  const ctx: Ctx = {
    site: siteName,
    args,
    opts,
    maxTier: callTiers(site, op, opts.maxTier).maxTier,
    log,
    shared: site.shared,
    unconfirmed: capped,
    gen: randomBytes(8).toString("hex"),
    burst: 0,
    ...seen,
  };
  const tier = Math.min(Math.max(op.minTier, rememberedTier(siteName, op.name) ?? 1), 2) as Tier;
  const h = await safeHeal(
    healOperation(siteName, op, args, {
      validate: (c) => attempt(ctx, c, tier),
      fetchImpl: opts.fetchImpl,
      loginCookies: site.loginCookies,
      browser: ctx.maxTier > 1 && !capped,
    }),
  );
  if (h.outcome === "healed")
    return done(success(h.attempt, { healed: true, heal: { strategy: h.strategy, changes: h.changes } }), {
      strategy: h.strategy,
    });
  if (h.outcome === "identical") {
    // The same template is no proof it works: its answer says whether the op does.
    const filled = withDefaults(op, args);
    const complete = op.params.every((p) => !p.required || filled[p.name] !== undefined);
    const b = await attempt({ ...ctx, args: complete ? filled : (exampleArgs(op) ?? filled) }, op, tier);
    const why = "the stored template is already current";
    if (b.class === "ok") return done(success(b, { healed: false, reason: why }));
    const recipe = b.class === "drift";
    return done({
      ok: false,
      class: b.class,
      tier: b.tier,
      reason: `${why}, and it answers: ${b.reason}`,
      next: recipe
        ? `if the site works in a browser, re-learn the response recipe: api-anything add ${siteName} ${op.name} ... --extract <path> (api-anything capture <trigger url> shows the response); otherwise report it`
        : nextFor(b.class, siteName, op, b, undefined, args),
      ...stepOf(b, op, siteName, args),
      ...(recipe ? { nextCall: { action: "relearn" } } : {}),
    });
  }
  const b = h.attempt ?? h.fallback;
  return done({
    ok: false,
    class: b?.class ?? "drift",
    tier: b?.tier,
    reason: h.reason,
    next: nextFor(b?.class ?? "drift", siteName, op, b, undefined, args),
    ...(b ? stepOf(b, op, siteName, args) : {}),
    // this was the heal: what is left is learning it again
    ...((b?.class ?? "drift") === "drift" ? { nextCall: { action: "relearn" } } : {}),
  });
}
