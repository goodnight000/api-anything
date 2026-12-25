/**
 * Site specs (user dir, then pulled, then bundled), heal log, stale marks, remembered tiers, cool-downs,
 * the per-site send slots, the write ledger, and the call log.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BudgetSpent, HOUR_MS, limited, overBudget, type Pace, type SendBudget } from "./budget.js";
import { MAX_RETRY_AFTER_MS, pickedShape, shapeKey } from "./classify.js";
import { fillSlotTemplate, type Leaf, setAt, type WalkNotes, walk } from "./codec.js";
import { outputOf } from "./describe.js";
import { LockBusy } from "./lock.js";
import {
  besideHoles,
  besideOrigins,
  borderlineCredentials,
  credentialsOf,
  ipIn,
  isCredential,
  leafName,
  literalCredentials,
  opaqueToken,
  opPages,
  opUrls,
  redact,
  scanSecrets,
  signInFills,
} from "./secrets.js";
import { corruptFile, ensureDir, home, loadSession, readJson, safeName, withLock, writePrivate } from "./session.js";
import { MAX_PER_HOUR, type Operation, parseSite, type Site } from "./spec.js";
import { vetShared } from "./vet.js";

let bundledOverride: string | undefined;
/** Resolve lazily: a compiled host supplies its extracted specs before the first load. */
export const bundledDir = () => bundledOverride ?? fileURLToPath(new URL("../sites", import.meta.url));
/** Override the bundled directory for every default spec and notes lookup in this process. */
export function setBundledDir(dir: string): void {
  bundledOverride = dir;
}
export const userSitesDir = () => join(home(), "sites");
/** Specs `pull` fetched from the registry: someone else's, so checked again on every load. */
export const registryDir = () => join(home(), "registry");

export interface Resolved {
  site: Site;
  source: "user" | "registry" | "bundled";
  path: string;
}

type SpecDir = readonly [string, Resolved["source"]];
const specDirs = (bundled: string): SpecDir[] => [
  [userSitesDir(), "user"],
  [registryDir(), "registry"],
  [bundled, "bundled"],
];

/** A file's stat, undefined when it is missing or cannot be stat'ed. */
function statOf(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}
/** What identifies one version of a file: a rename into place gives a new inode, an edit a new size or time. */
const statKey = (st: Stats) => `${st.size}:${st.mtimeMs}:${st.ino}`;
type Seen = { size: number; mtimeMs: number; ino: number };
const seen = (st: Stats): Seen => ({ size: st.size, mtimeMs: st.mtimeMs, ino: st.ino });
const same = (st: Stats, was: Seen) => st.size === was.size && st.mtimeMs === was.mtimeMs && st.ino === was.ino;
/**
 * A file changed this recently is read again on every use: a rewrite in place within one tick of the
 * file system's clock can keep its size, time and inode.
 */
const RACY_MS = 2000;
const settled = (st: Stats) => Date.now() - st.mtimeMs >= RACY_MS;

/**
 * A spec file's validated contents at the stat it was read at. A long-lived server lists and loads
 * every spec per discovery call; an unchanged file costs one stat instead of a read, a JSON parse
 * and the shared-spec checks. A save or pull renames a new file into place (a new inode), and an edit
 * changes the size or modification time, so the next call reads it again. `notes`: a vetted spec's
 * checks read its notes file too, so that file's stat (or "missing") is part of what was read.
 */
const specCache = new Map<string, { stat: Seen; notes?: string; resolved: Resolved }>();
const notesKey = (path: string) => {
  const st = statOf(path);
  return st ? statKey(st) : "missing";
};

export function loadSite(name: string, directory = bundledDir()): Resolved | undefined {
  name = safeName(name);
  return resolveIn(name, specDirs(directory));
}

/** The spec of `name` (already a safe name) from the first of `dirs` that has its file. */
function resolveIn(name: string, dirs: readonly SpecDir[]): Resolved | undefined {
  const file = `${name}.json`;
  for (const [dir, source] of dirs) {
    const path = join(dir, file);
    // stat, not existsSync: an unreadable path is skipped as before, and an unchanged file is reused
    const st = statOf(path);
    if (!st) continue;
    const hit = specCache.get(path);
    if (hit && same(st, hit.stat) && (hit.notes === undefined || hit.notes === notesKey(join(dir, `${name}.md`))))
      return hit.resolved;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      if (e instanceof SyntaxError) throw corruptFile(path);
      throw new Error(`${path}: ${(e as Error).message}`);
    }
    try {
      // The file name is the site's address; saving under a different inner name would overwrite another site.
      const site = { ...parseSite(raw), name };
      // someone else's spec, pulled or a heal's copy of one, meets the rules of today, not of its pull
      // pull writes the record with every spec, so one without it is no spec pull wrote
      if (source === "registry" && !site.shared) throw new Error("a pulled spec without its record; pull it again");
      let notes: string | undefined;
      if (source === "registry" || site.shared) {
        // stat'ed before it is read: a change after that is seen on the next load
        const notesPath = join(dir, `${name}.md`);
        notes = notesKey(notesPath);
        const { errors } = vetShared(site, notesAt(notesPath));
        if (errors.length) throw new Error(`a pulled spec that fails the shared rules: ${errors.join("; ")}`);
      } else refuseLocalCredentials(site);
      const resolved: Resolved = { site, source, path };
      specCache.set(path, { stat: seen(st), ...(notes !== undefined ? { notes } : {}), resolved });
      return resolved;
    } catch (e) {
      throw new Error(`${path}: ${(e as Error).message}`);
    }
  }
  return undefined;
}

function refuseLocalCredentials(site: Site): void {
  for (const [i, op] of site.operations.entries()) {
    const pub = new Set((op.public ?? []).map((h) => h.toLowerCase()));
    const scan = (request: Operation["request"], path: string, params = false) => {
      const notes: WalkNotes = {};
      const leaf = literalCredentials(request, pub, notes).find((l) => {
        if (!params) return true;
        const name = leafName(l.at);
        if (!/^cache[-_]?key$/i.test(name) || isCredential("", l.value)) return true;
        const slot = op.slots.find((s) => s.param && s.template && JSON.stringify(s.at) === JSON.stringify(l.at));
        const example = op.params.find((p) => p.name === slot?.param)?.example;
        if (!slot?.template || !slot.param || typeof example !== "string") return true;
        if (fillSlotTemplate(slot.template, { [slot.param]: example }, slot.escape) !== l.value) return true;
        return [example, ...besideHoles(slot.template)].some(
          (piece) =>
            piece.split(/[^A-Za-z0-9_-]+/).some(opaqueToken) ||
            scanSecrets(piece, { cookies: [], values: {} }).warnings.length > 0,
        );
      });
      if (leaf) {
        const name = leafName(leaf.at);
        throw new Error(
          `${path} ${leaf.at.join(" > ")} holds a literal credential (${name}); use a session: ref, or list ${name} in the op's public names if the site ships it to everyone`,
        );
      }
      if (notes.stopped)
        throw new Error(
          `${path} is nested past what a walk reads (${notes.stopped}), so a credential in it cannot be ruled out`,
        );
    };
    scan(op.request, `$.operations[${i}].request`, true);
    for (const [j, slot] of op.slots.entries())
      if (slot.from) scan(slot.from.request, `$.operations[${i}].slots[${j}].from.request`);
  }
}

/**
 * A site's notes for whoever calls it (caveats, arg formats, login advice): `<site>.md` beside its spec, the
 * user's copy first. Every caller pays for them in tokens, so a `## Maintainer notes` heading ends them:
 * from there on the file is for people working on the spec.
 */
export function siteNotes(
  name: string,
  o: { bundledDir?: string; from?: Resolved["source"] } = {},
): string | undefined {
  for (const [dir, source] of specDirs(o.bundledDir ?? bundledDir())) {
    if (o.from && source !== o.from) continue;
    const text = notesAt(join(dir, `${safeName(name)}.md`));
    if (text === undefined) continue;
    const [forCallers] = text.split(/^## Maintainer notes\s*$/im);
    return forCallers!.trim();
  }
  return undefined;
}

const notesAt = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

export function listSites(directory = bundledDir()): string[] {
  const names = new Set<string>();
  for (const [dir] of specDirs(directory)) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (f.endsWith(".json")) names.add(f.slice(0, -5));
  }
  return [...names].sort();
}

export type ListedSite = { name: string; resolved: Resolved } | { name: string; error: Error };

/**
 * Every site `listSites` names, loaded as `loadSite` loads it (a spec that does not load is its
 * error), in the same order. Each spec is looked for from the first directory that listed it, so a
 * bundled site costs no stat in the user and registry directories.
 */
export function listResolved(directory = bundledDir()): ListedSite[] {
  const dirs = specDirs(directory);
  // each name, with the first directory that lists it: the same names listSites gives
  const first = new Map<string, number>();
  dirs.forEach(([dir], i) => {
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      const name = f.slice(0, -5);
      if (!first.has(name)) first.set(name, i);
    }
  });
  return [...first.keys()].sort().flatMap((name): ListedSite[] => {
    try {
      // a file name loadSite would rewrite (upper case) or refuse goes through loadSite itself
      const resolved = isSafe(name) ? resolveIn(name, dirs.slice(first.get(name))) : loadSite(name, directory);
      return resolved ? [{ name, resolved }] : [];
    } catch (e) {
      return [{ name, error: e as Error }];
    }
  });
}

const isSafe = (name: string) => {
  try {
    return safeName(name) === name;
  } catch {
    return false;
  }
};

/** Writes the user copy; a healed bundled spec becomes a user spec this way. */
export function saveSite(site: Site): string {
  const path = join(userSitesDir(), `${safeName(site.name)}.json`);
  writePrivate(path, `${JSON.stringify(parseSite(site), null, 2)}\n`);
  // a filesystem that reuses an inode and a modification time must not serve the spec that was there
  specCache.delete(path);
  return path;
}

/**
 * Read-modify-write one site's user spec under its lock, so concurrent adds and heals (other
 * processes, or other calls in this one) never drop each other's operations. fn gets the current
 * spec (user copy, else bundled), undefined for a new site.
 */
export function updateSite(name: string, fn: (site: Site | undefined) => Site): string {
  return withLock(join(userSitesDir(), `${safeName(name)}.json`), () => saveSite(fn(loadSite(name)?.site)));
}

/* ------------------------------------------------------------------ state */

export interface StaleMark {
  until: number;
  reason: string;
  /** false when the site's own frontend did not answer either, so a tier-3 read is pointless */
  tier3?: boolean;
  /** true when re-learning gave the same request, so only a new response recipe helps, never a heal */
  recipe?: boolean;
}

/** A rate limit or block: the affected calls are answered without sending until `until`. */
export interface CoolDown {
  class: "rate" | "blocked";
  at: number;
  until: number;
  reason: string;
  /** the answer's HTTP status (451: refused to this network or region) */
  status?: number;
  /** A rate limit's scope, or the op that met a site-wide block (whose calls inform the wall step). */
  op?: string;
}

/**
 * Signing in again failed for an op, its browser steps included: while `session` (its `sessionPrint`) is
 * still the one stored, a call does not repeat those steps before `until`.
 */
export interface RecoveryHold {
  /** a heal's own browser run ended there: only then is a heal held too, as one arg's sign-in page says nothing about drift */
  heal?: true;
  at: number;
  until: number;
  session: string;
  /** what it ended with: the op's own `auth`, or the sign-in page or challenge a heal's browser run met */
  class: "auth" | "blocked";
  reason: string;
  status?: number;
  /** a bare 403, with no challenge to clear */
  missing?: boolean;
}

interface State {
  stale: Record<string, StaleMark>;
  tier: Record<string, 1 | 2 | 3>;
  healedAt: Record<string, number>;
  cool: Record<string, CoolDown>;
  /** per op; apart from `cool`, which stops a call before it sends and which every import clears */
  recovery: Record<string, RecoveryHold>;
  /** per site: when a login or logout last ended its holds, so a call that began before it sets none after */
  ended: Record<string, number>;
  /** per site: the cookies an import last put into api-anything's own Chrome profile, as an HMAC */
  pushed: Record<string, { print: string; until: number }>;
}

const stateFile = () => join(home(), "state.json");
const key = (site: string, op: string) => `${site}/${op}`;

/** A file's JSON, or `fallback` when it is missing, unreadable or corrupt: a hint's file, never an answer's. */
function readHint<T>(file: string, fallback: T): T {
  try {
    return readJson<T>(file, fallback);
  } catch {
    return fallback;
  }
}

/** state.json read now; a corrupt file is started over, never a failed call (its marks and tiers are hints). */
function readState(): State {
  const s = readHint<Partial<State>>(stateFile(), {}) ?? {};
  return {
    stale: s.stale ?? {},
    tier: s.tier ?? {},
    healedAt: s.healedAt ?? {},
    cool: s.cool ?? {},
    recovery: s.recovery ?? {},
    ended: s.ended ?? {},
    pushed: s.pushed ?? {},
  };
}

/**
 * state.json as last read at its stat: every call asks it for stale marks, tiers and cool-downs, and
 * an unchanged file costs a stat. Read-only: `updateState` reads its own copy.
 */
let stateCache: { path: string; stat: Seen; state: State } | undefined;

function loadState(): State {
  const path = stateFile();
  const st = statOf(path);
  if (st && stateCache?.path === path && same(st, stateCache.stat)) return stateCache.state;
  const state = readState();
  stateCache = st && settled(st) ? { path, stat: seen(st), state } : undefined;
  return state;
}

/** Marks and cool-downs that ran out this long ago are dropped on the next update: no reader can see them. */
const PRUNE_AFTER_MS = HOUR_MS;

function updateState(fn: (s: State) => void): void {
  try {
    withLock(stateFile(), () => {
      const s = readState();
      const before = Date.now() - PRUNE_AFTER_MS;
      for (const marks of [s.stale, s.cool, s.recovery, s.pushed])
        for (const [k, m] of Object.entries(marks)) if (m.until < before) delete marks[k];
      fn(s);
      writePrivate(stateFile(), JSON.stringify(s, null, 1));
    });
  } catch {
    // ponytail: a read-only home loses tier memory and stale marks (hints), never the call's answer
  }
}

export interface HealEntry {
  site: string;
  op: string;
  /** `revert`: `api-anything revert` took back the last heal not taken back yet */
  strategy: "rescan" | "recapture" | "revert";
  /** short human summary of what changed */
  diff: string;
  /** what changed in the template, one line each, with `{param}` and refs in place of values */
  changes?: string[];
  /** the op as it was before: what a revert puts back. It holds refs, never a credential; redacted anyway */
  previous?: Operation;
  /** templateHash of the op saved, so a revert never undoes a later re-learn or edit */
  saved?: string;
}
export type HealRecord = HealEntry & { at: string };

/** The template's identity: its request, slots and volatile ids. */
export const templateHash = (op: Operation) =>
  createHash("sha256")
    .update(JSON.stringify([op.request, op.slots, op.volatile]))
    .digest("hex")
    .slice(0, 16);

/** `text` without the site's live session values: what is kept on disk is read by agents too. */
function hidden(site: string, text: string): string {
  try {
    return redact(text, loadSession(site));
  } catch {
    return text; // an unreadable session file: no live value to look for
  }
}

/** Every string in `v` without the site's live session values. */
const hiddenAll = (site: string, v: unknown): unknown =>
  typeof v === "string"
    ? hidden(site, v)
    : Array.isArray(v)
      ? v.map((x) => hiddenAll(site, x))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hiddenAll(site, x)]))
        : v;

const healsFile = () => join(home(), "heals.jsonl");

/** Append to heals.jsonl and remember when the op was last healed (for the heal-loop guard; a revert is no heal). */
export function appendHeal(entry: HealEntry, now = Date.now()): void {
  ensureDir(home());
  const file = healsFile();
  const line = { at: new Date(now).toISOString(), ...(hiddenAll(entry.site, entry) as HealEntry) };
  withLock(file, () => {
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  });
  if (entry.strategy !== "revert")
    updateState((s) => {
      s.healedAt[key(entry.site, entry.op)] = now;
    });
}

/** heals.jsonl, oldest first, one site's or all; a line that does not parse is skipped. */
export function loadHeals(site?: string): HealRecord[] {
  if (!existsSync(healsFile())) return [];
  return readFileSync(healsFile(), "utf8")
    .split("\n")
    .flatMap((l) => {
      try {
        const h = JSON.parse(l) as HealRecord;
        return h && typeof h === "object" && (!site || h.site === site) ? [h] : [];
      } catch {
        return [];
      }
    });
}

export function lastHealAt(site: string, op: string): number | undefined {
  return loadState().healedAt[key(site, op)];
}

export function markStale(
  site: string,
  op: string,
  reason: string,
  ttlMs = 30 * 60_000,
  now = Date.now(),
  extra: Pick<StaleMark, "tier3" | "recipe"> = {},
): void {
  const why = hidden(site, reason);
  updateState((s) => {
    s.stale[key(site, op)] = { until: now + ttlMs, reason: why, ...extra };
  });
}

export function clearStale(site: string, op: string): void {
  updateState((s) => void delete s.stale[key(site, op)]);
}

/** Current stale mark for an op, if it has not expired. */
export function staleMark(site: string, op: string, now = Date.now()): StaleMark | undefined {
  const m = loadState().stale[key(site, op)];
  return m && m.until > now ? m : undefined;
}

const unkey = (k: string) => {
  const i = k.indexOf("/");
  return { site: k.slice(0, i), op: k.slice(i + 1) };
};

export function staleList(now = Date.now()): { site: string; op: string; until: number; reason: string }[] {
  return Object.entries(loadState().stale)
    .filter(([, m]) => m.until > now)
    .map(([k, m]) => ({ ...unkey(k), ...m }));
}

/** Every remembered escalation. */
export function tierList(): { site: string; op: string; tier: 1 | 2 | 3 }[] {
  return Object.entries(loadState().tier).map(([k, tier]) => ({ ...unkey(k), tier }));
}

/** Every cool-down that has not run out. */
export function coolList(now = Date.now()): (CoolDown & { site: string; operation?: string })[] {
  return Object.entries(loadState().cool)
    .filter(([, c]) => c.until > now)
    .map(([k, c]) => {
      if (!k.includes("/")) return { ...c, site: k };
      const { site, op } = unkey(k);
      return { ...c, site, operation: op };
    });
}

/** The tier an op escalated to; undefined forgets it (the op's own minTier applies again). */
export function rememberTier(site: string, op: string, tier: 1 | 2 | 3 | undefined): void {
  updateState((s) => {
    if (tier === undefined) delete s.tier[key(site, op)];
    else s.tier[key(site, op)] = tier;
  });
}

export function rememberedTier(site: string, op: string): 1 | 2 | 3 | undefined {
  return loadState().tier[key(site, op)];
}

/** A rate limit's default wait, and the cap for a wait without a confirmed quota reset. */
export const RATE_COOL_MS = 3 * 60_000;
export const MAX_COOL_MS = MAX_RETRY_AFTER_MS;
/** A block on every tier a call could use: each further call would only meet the wall again. */
export const BLOCKED_COOL_MS = 10 * 60_000;

export function coolDown(
  site: string,
  c: Pick<CoolDown, "class" | "reason" | "status" | "op"> & { rateLimitResetAt?: number },
  ms: number,
  now = Date.now(),
): void {
  const { rateLimitResetAt, ...entry } = c;
  const reason = hidden(site, entry.reason);
  updateState((s) => {
    const name = safeName(site);
    const scope = entry.class === "rate" && entry.op ? key(name, entry.op) : name;
    s.cool[scope] = { ...entry, reason, at: now, until: rateLimitResetAt ?? now + Math.min(ms, MAX_COOL_MS) };
  });
}

/** An active site-wide block takes precedence; otherwise wait for the last applicable rate limit. */
export function cooling(site: string, op?: string, now = Date.now(), scope?: "op"): CoolDown | undefined {
  const name = safeName(site);
  const { cool } = loadState();
  const wide = scope === "op" ? undefined : cool[name];
  const scoped = op === undefined ? undefined : cool[key(name, op)];
  if (wide && wide.until > now && (wide.class === "blocked" || !scoped || wide.until >= scoped.until)) return wide;
  return scoped && scoped.until > now ? scoped : undefined;
}

/** Login clears all of a site's holds; a successful forced call clears only the holds it bypassed. */
export function clearCoolDown(site: string, scope?: { op?: string }): void {
  const name = safeName(site);
  const operation = scope?.op === undefined ? undefined : key(name, scope.op);
  const applies = (k: string) => k === name || (scope === undefined ? k.startsWith(`${name}/`) : k === operation);
  if (!Object.keys(loadState().cool).some(applies)) return;
  updateState((s) => {
    for (const k of Object.keys(s.cool).filter(applies)) delete s.cool[k];
  });
}

/* ------------------------------------------------- failed sign-in recovery */

/** How long a failed recovery is not repeated in the browser, and Chrome is not given the same cookies again. */
export const RECOVERY_HOLD_MS = 10 * 60_000;

/** The op's hold, while it lasts. It counts only for the session it names (execute.ts). */
export function recoveryHold(site: string, op: string, now = Date.now()): RecoveryHold | undefined {
  const h = loadState().recovery[key(safeName(site), op)];
  return h && h.until > now ? h : undefined;
}

/** `began`: when the call that failed did. A login since then has a session the failure says nothing about: none is set. */
export function holdRecovery(
  site: string,
  op: string,
  h: Omit<RecoveryHold, "at" | "until">,
  began: number,
  now = Date.now(),
): RecoveryHold | undefined {
  const held = { ...h, reason: hidden(site, h.reason), at: now, until: now + RECOVERY_HOLD_MS };
  let set = false;
  updateState((s) => {
    set = (s.ended[safeName(site)] ?? 0) < began;
    if (!set) return;
    s.recovery[key(safeName(site), op)] = held;
    // A re-import of the same cookies is told as `unchanged` for as long as the hold lasts, or it would end
    // it: the call's own re-import went by this record, which may have run out while the recovery ran.
    const pushed = s.pushed[safeName(site)];
    if (pushed && pushed.until > began) pushed.until = held.until;
  });
  return set ? held : undefined;
}

/** The same session under a new print (the site rotated a cookie as it refused): the hold goes on, unless it was ended or replaced. */
export function moveRecoveryHold(site: string, op: string, held: RecoveryHold, session: string): void {
  if (held.session === session) return;
  updateState((s) => {
    const h = s.recovery[key(safeName(site), op)];
    if (h?.at === held.at) h.session = session;
  });
}

/** An op's ok answer ends its hold; a login or logout (no `op`) ends all of the site's, and what Chrome got counts for nothing. */
export function clearRecoveryHold(site: string, op?: string): void {
  const name = safeName(site);
  const applies = (k: string) => (op === undefined ? k.startsWith(`${name}/`) : k === key(name, op));
  if (op !== undefined && !Object.keys(loadState().recovery).some(applies)) return;
  updateState((s) => {
    for (const k of Object.keys(s.recovery).filter(applies)) delete s.recovery[k];
    if (op !== undefined) return;
    delete s.pushed[name];
    s.ended[name] = Date.now();
  });
}

/** Whether these cookies (`cookiesPrint`) are the ones an import last put into Chrome for the site, minutes ago. */
export function alreadyPushed(site: string, print: string, now = Date.now()): boolean {
  const p = loadState().pushed[safeName(site)];
  return !!p && p.until > now && p.print === print;
}

export function recordPushed(site: string, print: string, now = Date.now()): void {
  updateState((s) => {
    s.pushed[safeName(site)] = { print, until: now + RECOVERY_HOLD_MS };
  });
}

/* ----------------------------------------------------------------- pacing */

const paceFile = () => join(home(), "pace.json");
const ownSlots = new Map<string, number>();
/** A gap between two sends is the interval ± this share of it: an exact period is a robot's. */
export const PACE_JITTER = 0.3;

/**
 * How many signed-out reads of a site may go at once before the interval spaces them (`pace`'s `burst`): fewer
 * than one page of most sites sends. A spec's `pace.burst` takes its place.
 */
export const BURST = 20;

const sendsFile = () => join(home(), "sends.json");
const ownSends = new Map<string, number[]>();

const lastHour = (times: unknown, now: number): number[] =>
  Array.isArray(times)
    ? times.filter((t): t is number => typeof t === "number" && t > now - HOUR_MS).sort((a, b) => a - b)
    : [];

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * The send slot's lock stayed busy (`reserveSend`): thrown before the request it would pace, so nothing
 * was sent. Any other `LockBusy` during a call may come after a send.
 */
export class SendSlotBusy extends LockBusy {}

/**
 * Reserve the next moment a request may go to `site`, and move the site's slot on by the interval
 * ±`PACE_JITTER`. Under a `budget` the same step checks it (throwing `BudgetSpent`, reserving
 * nothing) and counts the send when the budget caps the hour, so two callers can never both take the
 * last request of an hour. The slots are kept in pace.json and the counts in sends.json, both under
 * pace.json's lock, so separate processes (a CLI loop, agents in parallel) queue up too; a home that
 * cannot be written paces and counts this process only. A lock another process kept for the whole
 * wait throws `SendSlotBusy`, reserving nothing: counting this process alone there would let both send.
 *
 * With `burst`, that many sends in a row wait for nothing. `<site> burst` is when the site's sends so far
 * would have ended at one per interval, and a burst may run ahead of that by the rest of its size, so
 * the rate over time stays one per interval. Every send moves both on. One without `burst` waits for the
 * slot alone, never for the burst's debt, and a burst never moves a slot another send reserved back.
 */
export function reserveSend(
  site: string,
  intervalMs: number,
  now = Date.now(),
  budget?: SendBudget,
  burst = 0,
): number {
  const gap = Math.round(intervalMs * (1 - PACE_JITTER + Math.random() * 2 * PACE_JITTER));
  const debt = `${site} burst`; // no site's name holds a space (`safeName`)
  const t = (slots: Record<string, unknown>, k: string) => (typeof slots[k] === "number" ? slots[k] : 0);
  const free = (slots: Record<string, unknown>) => (burst ? t(slots, debt) - (burst - 1) * intervalMs : t(slots, site));
  const move = (slots: Record<string, unknown>, at: number) => {
    const from = Math.max(at, t(slots, debt));
    // the interval as it is while a burst lasts, so jitter never makes it a send longer or shorter
    slots[debt] = from + (burst && from - at <= (burst - 2) * intervalMs ? intervalMs : gap);
    slots[site] = Math.max(at + gap, t(slots, site));
  };
  const take = (slotOf: number, sent: number[]) => {
    const at = Math.max(now, Math.round(slotOf));
    if (budget && !budget.exempt) {
      const over = overBudget(site, budget.pace, sent, at, now);
      if (over) throw over;
    }
    return at;
  };
  const counts = !!budget?.pace.perHour;
  try {
    return withLock(paceFile(), () => {
      const slots = record(readHint<unknown>(paceFile(), {}));
      // a slot in the past holds nothing back
      for (const [k, t] of Object.entries(slots)) if (!(typeof t === "number" && t > now)) delete slots[k];
      const sends = budget ? record(readHint<unknown>(sendsFile(), {})) : {};
      const at = take(free(slots), lastHour(sends[site], now));
      move(slots, at);
      writePrivate(paceFile(), JSON.stringify(slots));
      if (counts) {
        for (const k of Object.keys(sends)) if (!lastHour(sends[k], now).length) delete sends[k];
        sends[site] = [...lastHour(sends[site], now), at].slice(-MAX_PER_HOUR);
        writePrivate(sendsFile(), JSON.stringify(sends));
      }
      return at;
    });
  } catch (e) {
    if (e instanceof BudgetSpent) throw e;
    if (e instanceof LockBusy) throw new SendSlotBusy(e.file, e.waitMs);
    const own = Object.fromEntries(ownSlots);
    const at = take(free(own), lastHour(ownSends.get(site), now));
    move(own, at);
    for (const k of [site, debt]) ownSlots.set(k, own[k]!);
    if (counts) ownSends.set(site, [...lastHour(ownSends.get(site), now), at].slice(-MAX_PER_HOUR));
    return at;
  }
}

/**
 * Whether a send now would go over the budget, read without the lock and reserving nothing: a call's
 * early answer, before a write's ledger. `reserveSend` is what holds every send to it, and `burst` is as there.
 */
export function budgetCheck(site: string, pace: Pace, now = Date.now(), burst = 0): BudgetSpent | undefined {
  if (!limited(pace)) return undefined;
  const key = burst ? `${site} burst` : site;
  let slot = ownSlots.get(key) ?? 0;
  let sent = lastHour(ownSends.get(site), now);
  try {
    const t = record(readJson<unknown>(paceFile(), {}))[key];
    if (typeof t === "number") slot = Math.max(slot, t);
    sent = [...sent, ...lastHour(record(readJson<unknown>(sendsFile(), {}))[site], now)].sort((a, b) => a - b);
  } catch {
    /* unreadable: this process's own */
  }
  if (burst) slot -= (burst - 1) * (pace.minIntervalMs ?? 1000);
  return overBudget(site, pace, sent, Math.max(now, slot), now);
}

/* ------------------------------------------------------------ write ledger */

/** What a write did, as far as the caller can know; see CallResult.write. */
export type WriteStatus = "not_sent" | "not_applied" | "accepted" | "may_have_applied" | "applied";

/** One write call, kept in writes.json. Never the args or a credential: an HMAC digest of the args. */
export interface WriteRecord {
  id: string;
  site: string;
  op: string;
  /** HMAC-SHA256 of [site, op, args] under this machine's random key */
  digest: string;
  /** HMAC of the caller's idempotency key, when it gave one */
  key?: string;
  at: number;
  /** "sending" until the call settles it; a process that died mid-send leaves it so, and it counts as may_have_applied */
  status: WriteStatus | "sending";
  ok?: boolean;
  class?: string;
}

/**
 * A repeat of a write that may have gone through is refused for this long. Long enough for an agent
 * that re-sends after an unclear answer (seconds to minutes later, often after a login or a heal) and
 * for the user to look at the site; short enough that the same comment or order placed again later
 * on purpose goes through without the override.
 */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;
// An idempotency key is answered from its record this long; older records are dropped.
const KEEP_WRITES_MS = 24 * 60 * 60_000;

const writesFile = () => join(home(), "writes.json");
const unsettled = (r: WriteRecord) =>
  r.status === "accepted" || r.status === "applied" || r.status === "may_have_applied" || r.status === "sending";

/** The HMAC key as last read, at the key file's stat: every write call needs it. */
let ledgerCache: { path: string; stat: Seen; value: Buffer } | undefined;

/** This machine's HMAC key, made on first use: a digest of short args (a comment, a vote) cannot be guessed back without it. */
function ledgerKey(): Buffer {
  const file = join(home(), "write.key");
  let st = statOf(file);
  if (st && ledgerCache?.path === file && same(st, ledgerCache.stat)) return ledgerCache.value;
  if (!st) {
    ensureDir(home());
    // written whole, then linked into place: a concurrent first use reads one key or the other, never half of one
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, randomBytes(32).toString("hex"), { mode: 0o600 });
    try {
      linkSync(tmp, file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
    st = statOf(file);
  }
  const value = Buffer.from(readFileSync(file, "utf8").trim(), "hex");
  ledgerCache = st && settled(st) ? { path: file, stat: seen(st), value } : undefined;
  return value;
}

/** The same value whatever the order of its object keys. */
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
        )
      : v;

const hmac = (key: Buffer, value: unknown) =>
  createHmac("sha256", key).update(JSON.stringify(value)).digest("hex").slice(0, 32);

export type WriteGate =
  /** `seed`: the call's gen slots are drawn from it: the key's HMAC, else the record's id */
  | { send: true; id: string; seed: string }
  /** an unsettled write with the same args within the window */
  | { send: false; why: "duplicate"; earlier: WriteRecord }
  /** the idempotency key's write may have gone through: its record answers */
  | { send: false; why: "replay"; earlier: WriteRecord }
  /** the idempotency key was used for other args */
  | { send: false; why: "key_reused"; earlier: WriteRecord };

/**
 * Record a write before it is sent, under the ledger's lock so two processes cannot both pass, or
 * say why it must not be sent. `again` skips both checks (the user saw the site and wants it sent).
 * With an idempotency key the key decides, not the args' digest: the caller says which calls are one.
 * A key with no live record of its own still meets a keyless call with the same args: an agent that
 * adds a key only to its retry of an unclear answer is repeating that call.
 * Throws when the record cannot be written (a read-only home).
 */
export function beginWrite(
  site: string,
  op: string,
  args: Record<string, unknown>,
  o: {
    again?: boolean;
    idempotencyKey?: string;
    /** a write's files, by param: only digest, size and type enter the record's digest, never bytes */
    files?: Record<string, { digest: string; size: number; type: string }>;
  } = {},
  now = Date.now(),
): WriteGate {
  const secret = ledgerKey();
  const digest = hmac(secret, [
    site,
    op,
    canonical(args),
    ...(o.files && Object.keys(o.files).length ? [canonical(o.files)] : []),
  ]);
  const key = o.idempotencyKey !== undefined ? hmac(secret, ["key", site, op, o.idempotencyKey]) : undefined;
  return withLock(writesFile(), () => {
    // a corrupt ledger is started over, like state.json, rather than refusing every write
    let all = readHint<WriteRecord[]>(writesFile(), []);
    if (!Array.isArray(all)) all = [];
    all = all.filter((r) => now - r.at < KEEP_WRITES_MS);
    const mine = all.filter((r) => r.site === site && r.op === op);
    if (!o.again) {
      if (key) {
        const used = mine.findLast((r) => r.key === key);
        if (used && used.digest !== digest) return { send: false, why: "key_reused", earlier: used };
        if (used && unsettled(used)) return { send: false, why: "replay", earlier: used };
      }
      // with a key, only keyless calls: another key is another write, as the caller said
      const earlier = mine.findLast(
        (r) => (!key || !r.key) && r.digest === digest && now - r.at < DUPLICATE_WINDOW_MS && unsettled(r),
      );
      if (earlier) return { send: false, why: "duplicate", earlier };
    }
    const id = randomBytes(8).toString("hex");
    all.push({ id, site, op, digest, ...(key ? { key } : {}), at: now, status: "sending" });
    writePrivate(writesFile(), JSON.stringify(all, null, 1));
    return { send: true, id, seed: key ?? id };
  });
}

/** What the write did, once its call returns. */
export function settleWrite(id: string, status: WriteStatus, outcome: { ok: boolean; class: string }): void {
  try {
    withLock(writesFile(), () => {
      const all = readJson<WriteRecord[]>(writesFile(), []);
      const r = all.find((x) => x.id === id);
      if (!r) return;
      Object.assign(r, { status, ok: outcome.ok, class: outcome.class });
      writePrivate(writesFile(), JSON.stringify(all, null, 1));
    });
  } catch {
    // ponytail: the record stays "sending", which a repeat treats as may_have_applied: the safe side
  }
}

/** The ledger's records, oldest first: of a site (and op) when named, since `since`; a corrupt ledger reads as empty. */
export function loadWrites(o: { site?: string; op?: string; since?: number } = {}): WriteRecord[] {
  const all = readHint<WriteRecord[]>(writesFile(), []);
  if (!Array.isArray(all)) return [];
  return all.filter(
    (r) =>
      (o.site === undefined || r.site === o.site) &&
      (o.op === undefined || r.op === o.op) &&
      (o.since === undefined || r.at >= o.since),
  );
}

/* --------------------------------------------------------------- call log */

/**
 * One finished call, in calls.jsonl, for `status` and `stats`. Names, enums and numbers only: no args, data,
 * reason or next, so nothing a site answered and nothing the caller typed is kept.
 */
export interface CallEntry {
  site: string;
  op: string;
  class: string;
  /** absent when nothing was sent (a cool-down's answer, refused input) */
  tier?: 1 | 2 | 3;
  ms: number;
  healed?: true;
  write?: WriteStatus;
}
export type CallRecord = CallEntry & { at: string };

/** how long the log keeps a call: `stats` reports up to this far back */
export const KEEP_CALLS_DAYS = 30;
const KEEP_CALLS_MS = KEEP_CALLS_DAYS * 24 * 60 * 60_000;
/** what `loadCalls` returns unless asked for more: `status` reads a week */
const WEEK_MS = 7 * 24 * 60 * 60_000;
// ~100 bytes a line: some 10,000 calls, a few an hour for 30 days or a few a minute for a week
const MAX_CALLS_BYTES = 1_000_000;
const callsFile = () => join(home(), "calls.jsonl");

const parseCalls = (text: string): CallRecord[] =>
  text.split("\n").flatMap((l) => {
    try {
      const c = JSON.parse(l) as CallRecord;
      return c && typeof c === "object" && typeof c.at === "string" ? [c] : [];
    } catch {
      return [];
    }
  });

/** When the log's first line was written: a few bytes read, so each append can afford to ask. */
function oldestCall(file: string): number | undefined {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(80);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const at = /"at":"([^"]+)"/.exec(buf.toString("utf8", 0, n))?.[1];
    return at ? Date.parse(at) : undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Append one call. The file is rewritten only when it outgrows its cap or its first line is a day past
 * the week kept, so a call pays for one short append. Never throws: the log is a hint, never the answer.
 */
export function appendCall(entry: CallEntry, now = Date.now()): void {
  const file = callsFile();
  try {
    withLock(file, () => {
      appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), ...entry })}\n`, { mode: 0o600 });
      const oldest = oldestCall(file);
      const old = oldest !== undefined && now - oldest > KEEP_CALLS_MS + 24 * 60 * 60_000;
      if (!old && statSync(file).size <= MAX_CALLS_BYTES) return;
      let kept = parseCalls(readFileSync(file, "utf8"))
        .filter((c) => now - Date.parse(c.at) < KEEP_CALLS_MS)
        .map((c) => `${JSON.stringify(c)}\n`);
      // still over the cap within the week: the newest half stays, so the next rewrite is far off
      if (kept.join("").length > MAX_CALLS_BYTES) kept = kept.slice(-Math.floor(kept.length / 2));
      writePrivate(file, kept.join(""));
    });
  } catch {
    // a read-only home keeps no call log
  }
}

/** The call log's last week (or `withinMs`, up to the 30 days kept), oldest first; one site's or all. */
export function loadCalls(site?: string, now = Date.now(), withinMs = WEEK_MS): CallRecord[] {
  let text: string;
  try {
    text = readFileSync(callsFile(), "utf8");
  } catch {
    return [];
  }
  const within = Math.min(withinMs, KEEP_CALLS_MS);
  return parseCalls(text).filter((c) => (!site || c.site === site) && now - Date.parse(c.at) < within);
}

/**
 * A write that was sent and whose landing nothing confirmed: accepted (its readback did not find it,
 * or it has none), may_have_applied, or still "sending" (the process died mid-call).
 */
export const unconfirmedWrite = (r: WriteRecord) =>
  r.status === "accepted" || r.status === "may_have_applied" || r.status === "sending";

/* ----------------------------------------------------------------- export */

/**
 * A shareable copy: example values stripped from the stored request (param slots become `{name}`,
 * or null in a typed JSON leaf) and from params (unless `keepExamples`: a human confirmed they
 * are public), response shapes stripped of keys that can be user data, then scanned against this
 * machine's live session. `strict` adds what `borderlineCredentials` reports to the warnings. `spec`: the
 * site as the caller already read it.
 */
export function exportSite(
  name: string,
  o: { keepExamples?: boolean; strict?: boolean; spec?: Site } = {},
): { spec: Site; secrets: string[]; warnings: string[] } {
  const r = o.spec ? { site: o.spec } : loadSite(name);
  if (!r) throw new Error(`no site "${name}"`);
  const spec = structuredClone(r.site);
  // where this copy was pulled from, when an op was learned and its registry version are this machine's history
  delete spec.shared;
  for (const op of spec.operations) {
    delete op.learnedAt;
    delete op.version;
    // how this machine learned it; whoever pulls the op runs it under the shared rules anyway
    delete op.publicOnly;
  }
  const allowed = new Set<string>();
  const named: [string, string][] = [];
  const ips: string[] = [];
  spec.operations.forEach((op, i) => {
    const strip = (request: Operation["request"], slots: Operation["slots"]) => {
      const types = new Map(walk(request).map((l) => [JSON.stringify(l.at), l.type]));
      for (const slot of slots) {
        const p = slot.param !== undefined ? op.params.find((x) => x.name === slot.param) : undefined;
        // a derived leaf holds what the example's lookup answered; every call looks it up again. It keeps
        // its JSON type, which the value a call looks up is sent as.
        const derived = () =>
          types.get(JSON.stringify(slot.at)) === "number" ? 0 : slot.at[0]!.startsWith("path:") ? "0" : "";
        if (!p && !slot.from) continue;
        const typed = !!p && p.type !== "string" && slot.template === undefined && slot.at.at(-1)!.startsWith("json:");
        try {
          request = setAt(request, slot.at, p ? (typed ? null : (slot.template ?? `{${p.name}}`)) : derived());
        } catch {
          /* position gone; leave it */
        }
      }
      return request;
    };
    op.request = strip(op.request, op.slots);
    for (const slot of op.slots) if (slot.from) slot.from.request = strip(slot.from.request, slot.from.slots);
    if (!o.keepExamples) for (const p of op.params) delete p.example;
    // a shape's keys can be user data; the picked fields' are in the pick already, and their types let
    // every caller of the copy tell a picked field that went
    const picked = pickedShape(op.response);
    const shape = op.response.shape;
    const learnedList =
      op.readOnly &&
      !!shape &&
      outputOf(op.response).cardinality === "list" &&
      outputOf({ ...op.response, shape: picked }).cardinality !== "list";
    // The extract path is already in the spec; do not keep any captured item keys to describe the list.
    if (learnedList) op.response.shape = { ...picked, [shapeKey(op.response.extract ?? "")]: "array" };
    else if (picked) op.response.shape = picked;
    else delete op.response.shape;
    const pub = new Set((op.public ?? []).map((h) => h.toLowerCase()));
    const scanRequest = (request: Operation["request"], where: string) => {
      const notes: WalkNotes = {};
      const leaves = literalCredentials(request, pub, notes);
      if (notes.stopped)
        throw new Error(`refusing to export: ${where} exceeds the credential scan's ${notes.stopped} limit`);
      return leaves;
    };
    for (const h of pub) allowed.add(`$.operations[${i}].request.headers.${h}`);
    const where = (leaf: Leaf) => `$.operations[${i}].request ${leaf.at.join(" > ")}`;
    for (const leaf of scanRequest(op.request, `${op.name}'s request`)) {
      const root = leaf.at[0]!;
      const n = leafName(leaf.at);
      named.push([
        `$.operations[${i}].request.${root.startsWith("header:") ? `headers.${root.slice(7)}` : /^(path|query)/.test(root) ? "url" : "body"}`,
        `${where(leaf)} holds a literal credential (${n}); make it a session: ref, or list ${n} in the op's public names if the site ships it to everyone`,
      ]);
    }
    op.slots.forEach((slot, j) => {
      if (!slot.from) return;
      for (const leaf of scanRequest(slot.from.request, `${op.name}'s lookup request`))
        named.push([
          `$.operations[${i}].slots[${j}].from.request`,
          `$.operations[${i}].slots[${j}].from.request ${leaf.at.join(" > ")} holds a literal credential (${leafName(leaf.at)})`,
        ]);
    });
    for (const fill of signInFills(op.trigger.steps))
      named.push([`$.operations[${i}].trigger.steps`, `$.operations[${i}].trigger ${fill}`]);
    for (const leaf of walk(op.request)) {
      const ip = leaf.type === "string" && !leaf.container ? ipIn(leaf.value) : undefined;
      if (ip)
        ips.push(
          `${where(leaf)} holds the IP address ${ip} (likely yours, as the page reported it); blank it if the site does not need it`,
        );
    }
  });
  const own = [spec.baseUrl, ...spec.operations.flatMap(opUrls)];
  const session = loadSession(name);
  const pages = [...r.site.operations.flatMap((op) => opPages(op)), ...(session.pages ?? [])];
  const live = credentialsOf(besideOrigins(session, own, pages));
  const scan = scanSecrets(spec, live, allowed);
  const borderline = o.strict ? borderlineCredentials(spec, live) : [];
  // one finding per place: the exact live hit already names it
  const more = named.filter(([p]) => !scan.secrets.some((s) => s.startsWith(`${p} `))).map(([, why]) => why);
  return { spec, secrets: [...scan.secrets, ...more], warnings: [...scan.warnings, ...ips, ...borderline] };
}
