/** The registry's SQL over D1. Only the D1 surface below is used, so a test can stand in for it (test/d1.ts). */
import {
  type Evidence,
  type Outcome,
  requestSig,
  type SiteContext,
  type Status,
  triggerSig,
} from "../../src/registry-api.js";
import type { Operation } from "../../src/spec.js";
import { interfaceAddress } from "../../src/vet.js";
import { ABOUT_OP, type Archivable, type Facts, SERVED } from "./rules.js";
import type { SiteHeld } from "./upload.js";

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  /** D1's result of a statement run: `meta.changes` is the rows it changed */
  run(): Promise<{ meta: { changes: number } }>;
}
export interface D1Database {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<unknown[]>;
}

export interface SiteRow {
  name: string;
  domain: string;
  base_url: string;
  display_name: string | null;
  description: string | null;
  login_cookies: string | null;
  /** the site's budget as JSON (SiteContext.pace) */
  pace: string | null;
  notes: string | null;
  first_uploader: string;
}

export interface VersionRow {
  hash: string;
  site: string;
  op_name: string;
  sig: string;
  operation: string;
  status: Status;
  reasons: string | null;
  uploader: string;
  heal: number;
  created_at: string;
  last_ok_at: string | null;
  /** when it first became live: the incumbent of an op is the live version with the earliest */
  live_since: string | null;
  /** the uploader's network hash, as reports store it */
  uploader_network: string | null;
  /** what its recent reports said when last counted (`Stats`), so serving reads no reports */
  confirmations: number;
  oks: number;
  bad: number;
  reporters: number;
  stats_at: string | null;
  /** 1 while a report waits for a recount that was held back */
  pending: number;
  /** what its uploader's client proved (Evidence), as JSON */
  evidence: string;
  /** the claim (fingerprint) it answers */
  claim?: string | null;
  /** the registry's own clean replays of it (replay.ts): attempts made, the last one's time and outcome */
  replays?: number;
  replayed_at?: string | null;
  replay_outcome?: string | null;
}

/** A version's recent reports, counted: each install once, by its latest outcome. */
export interface Stats {
  /** installs other than the uploader whose outcome is ok */
  confirmations: number;
  oks: number;
  /** fail or wrong */
  bad: number;
  /** every install that reported it */
  reporters: number;
}

export const context = (r: SiteRow): SiteContext => ({
  name: r.name,
  domain: r.domain,
  baseUrl: r.base_url,
  ...(r.display_name ? { displayName: r.display_name } : {}),
  ...(r.description ? { description: r.description } : {}),
  ...(r.login_cookies ? { loginCookies: JSON.parse(r.login_cookies) as string[] } : {}),
  ...(r.pace ? { pace: JSON.parse(r.pace) as NonNullable<SiteContext["pace"]> } : {}),
  ...(r.notes ? { notes: r.notes } : {}),
});

export const getSite = (db: D1Database, name: string) =>
  db.prepare("SELECT * FROM sites WHERE name = ?").bind(name).first<SiteRow>();

export const allSites = async (db: D1Database) =>
  (await db.prepare("SELECT * FROM sites ORDER BY name").all<SiteRow>()).results;

const siteValues = (s: SiteContext, uploader: string, now: string) => [
  s.name,
  s.domain,
  s.baseUrl,
  s.displayName ?? null,
  s.description ?? null,
  s.loginCookies ? JSON.stringify(s.loginCookies) : null,
  s.pace && Object.keys(s.pace).length ? JSON.stringify(s.pace) : null,
  s.notes ?? null,
  uploader,
  now,
  now,
];
const SITE_COLUMNS =
  "(name, domain, base_url, display_name, description, login_cookies, pace, notes, first_uploader, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

/** The first upload binds the name to its domain and sets the site's context; later ones leave it. */
export const addSite = (db: D1Database, s: SiteContext, uploader: string, now: string) =>
  db
    .prepare(`INSERT INTO sites ${SITE_COLUMNS} ON CONFLICT (name) DO NOTHING`)
    .bind(...siteValues(s, uploader, now))
    .run();

/** A maintainer's seed replaces the context, the domain included. */
export const seedSite = (db: D1Database, s: SiteContext, now: string) =>
  db
    .prepare(
      `INSERT INTO sites ${SITE_COLUMNS} ON CONFLICT (name) DO UPDATE SET domain = excluded.domain, base_url = excluded.base_url, display_name = excluded.display_name, description = excluded.description, login_cookies = excluded.login_cookies, pace = excluded.pace, notes = excluded.notes, updated_at = excluded.updated_at`,
    )
    .bind(...siteValues(s, "seed", now))
    .run();

/**
 * D1 refuses a statement with more than 100 bound values, so a list bound into `IN (...)` is cut into
 * pieces of this many, which leaves room for the few other values a statement binds.
 */
export const IN_CHUNK = 80;

export function chunks<T>(list: readonly T[], size = IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/** The rows of `sql`, whose `($LIST)` takes `list`, for every piece of the list; `before` and `after` are bound around it. */
async function allIn<T>(
  db: D1Database,
  sql: string,
  list: readonly string[],
  before: unknown[] = [],
  after: unknown[] = [],
): Promise<T[]> {
  const pieces = await Promise.all(
    chunks(list).map(
      async (piece) =>
        (
          await db
            .prepare(sql.replace("($LIST)", `(${marks(piece.length)})`))
            .bind(...before, ...piece, ...after)
            .all<T>()
        ).results,
    ),
  );
  return pieces.flat();
}

export const getVersion = (db: D1Database, hash: string) =>
  db.prepare("SELECT * FROM versions WHERE hash = ?").bind(hash).first<VersionRow>();

/** What judging a version's reports reads of it: never its operation or evidence. */
export type JudgeRow = Pick<VersionRow, "hash" | "status" | "uploader" | "heal" | "reporters" | "stats_at" | "pending">;
const JUDGE_COLUMNS = "hash, status, uploader, heal, reporters, stats_at, pending";

export const versionsIn = (db: D1Database, hashes: string[]) =>
  allIn<JudgeRow>(db, `SELECT ${JUDGE_COLUMNS} FROM versions WHERE hash IN ($LIST)`, hashes);

export interface NewVersion {
  hash: string;
  site: string;
  operation: Operation;
  sig: string;
  parent?: string;
  heal: boolean;
  status: Status;
  reasons: string[];
  uploader: string;
  /** the uploader's network hash; a seed has none */
  uploaderNetwork?: string;
  evidence: Evidence;
  /** the claim (fingerprint) this version answers */
  claim?: string;
}

export const addVersion = (db: D1Database, v: NewVersion, now: string) =>
  db
    .prepare(
      "INSERT INTO versions (hash, site, op_name, sig, operation, parent, heal, status, reasons, uploader, evidence, created_at, updated_at, last_ok_at, live_since, uploader_network, claim) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      v.hash,
      v.site,
      v.operation.name,
      v.sig,
      JSON.stringify(v.operation),
      v.parent ?? null,
      v.heal ? 1 : 0,
      v.status,
      v.reasons.length ? JSON.stringify(v.reasons) : null,
      v.uploader,
      JSON.stringify(v.evidence),
      now,
      now,
      null,
      v.status === "live" ? now : null,
      v.uploaderNetwork ?? null,
      v.claim ?? null,
    )
    .run();

/** Sets a status; the first time a version goes live is kept, so an incumbent stays one through a dip. */
export const statusUpdate = (db: D1Database, hash: string, status: Status, now: string) =>
  db
    .prepare(
      "UPDATE versions SET status = ?, updated_at = ?, live_since = CASE WHEN ? = 'live' THEN COALESCE(live_since, ?) ELSE live_since END WHERE hash = ?",
    )
    .bind(status, now, status, now, hash);

export const setStatus = (db: D1Database, hash: string, status: Status, now: string) =>
  statusUpdate(db, hash, status, now).run();

export const statsUpdate = (db: D1Database, hash: string, s: Stats, at: string) =>
  db
    .prepare("UPDATE versions SET confirmations = ?, oks = ?, bad = ?, reporters = ?, stats_at = ? WHERE hash = ?")
    .bind(s.confirmations, s.oks, s.bad, s.reporters, at, hash);

/** Statements setting `pending` on the versions `hashes`. */
export const pendingUpdates = (db: D1Database, hashes: string[], pending: boolean) =>
  chunks(hashes).map((piece) =>
    db
      .prepare(`UPDATE versions SET pending = ? WHERE hash IN (${marks(piece.length)})`)
      .bind(pending ? 1 : 0, ...piece),
  );

export const pendingVersions = async (db: D1Database) =>
  (await db.prepare(`SELECT ${JUDGE_COLUMNS} FROM versions WHERE pending = 1`).all<JudgeRow>()).results;

/**
 * Recounts every version from its reports since `since`: the daily job, as reports age out. One pass over
 * the recent reports; a version none of them names counts zero, and only a version whose counts changed is
 * written.
 */
export const recountAll = (db: D1Database, since: string, at: string) =>
  db
    .prepare(
      `UPDATE versions SET confirmations = n.confirmations, oks = n.oks, bad = n.bad, reporters = n.reporters, stats_at = ?
      FROM (
        SELECT v.hash, COALESCE(s.confirmations, 0) AS confirmations, COALESCE(s.oks, 0) AS oks,
          COALESCE(s.bad, 0) AS bad, COALESCE(s.reporters, 0) AS reporters
        FROM versions v LEFT JOIN (
          SELECT r.hash, SUM(r.outcome = 'ok' AND r.key <> u.uploader) AS confirmations, SUM(r.outcome = 'ok') AS oks,
            SUM(r.outcome IN ('fail', 'wrong')) AS bad, COUNT(*) AS reporters
          FROM reports r JOIN versions u ON u.hash = r.hash
          WHERE r.at >= ?
          GROUP BY r.hash
        ) s ON s.hash = v.hash
      ) n
      WHERE versions.hash = n.hash
        AND (versions.confirmations <> n.confirmations OR versions.oks <> n.oks OR versions.bad <> n.bad
          OR versions.reporters <> n.reporters)`,
    )
    .bind(at, since)
    .run();

/** A seed's version is live from now; a blocked one stays blocked. */
export const reseed = (db: D1Database, hash: string, now: string) =>
  db
    .prepare(
      "UPDATE versions SET status = CASE WHEN status = 'blocked' THEN status ELSE 'live' END, live_since = CASE WHEN status = 'blocked' THEN live_since ELSE COALESCE(live_since, ?) END, updated_at = ? WHERE hash = ?",
    )
    .bind(now, now, hash)
    .run();

/** The seed's earlier versions of a site that this seed no longer has: replaced. */
export async function archiveOldSeeds(db: D1Database, site: string, keep: string[], now: string) {
  const rows = (
    await db
      .prepare(
        "SELECT hash FROM versions WHERE site = ? AND uploader = 'seed' AND status IN ('live', 'candidate', 'degraded')",
      )
      .bind(site)
      .all<{ hash: string }>()
  ).results;
  const old = rows.filter((r) => !keep.includes(r.hash));
  if (old.length)
    await db.batch(
      old.map((r) =>
        db.prepare("UPDATE versions SET status = 'archived', updated_at = ? WHERE hash = ?").bind(now, r.hash),
      ),
    );
}

export interface ReportRow {
  hash: string;
  key: string;
  network: string;
  outcome: Outcome;
  tier?: number;
  ms?: number;
  at: string;
}

/** An install counts once per version: its latest report replaces the one before. */
export const putReport = (db: D1Database, r: ReportRow) =>
  db
    .prepare(
      "INSERT INTO reports (hash, key, network, outcome, tier, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (hash, key) DO UPDATE SET network = excluded.network, outcome = excluded.outcome, tier = excluded.tier, ms = excluded.ms, at = excluded.at",
    )
    .bind(r.hash, r.key, r.network, r.outcome, r.tier ?? null, r.ms ?? null, r.at);

/** An ok from someone other than the uploader keeps a version from the archive. */
export const touchOk = (db: D1Database, hash: string, key: string, at: string) =>
  db.prepare("UPDATE versions SET last_ok_at = ? WHERE hash = ? AND uploader <> ?").bind(at, hash, key);

interface Counts {
  okKeys: number;
  okNetworks: number;
  wrongNetworks: number;
  weekOkNetworks: number;
  oks: number;
  bad: number;
  reporters: number;
}

/**
 * What the recent reports on each of `versions` say; `weekAgo` bounds the ok networks degradation weighs
 * failures against. Two reads for the lot, whatever their number: the counts, and each one's latest
 * `window` outcomes about the op (simultaneous ones in key order).
 */
export async function factsOf(
  db: D1Database,
  versions: readonly Pick<VersionRow, "hash" | "heal">[],
  since: string,
  window: number,
  weekAgo: string,
): Promise<Map<string, Facts & { stats: Stats }>> {
  const hashes = versions.map((v) => v.hash);
  const [counts, latest] = await Promise.all([
    allIn<Counts & { hash: string }>(
      db,
      `SELECT r.hash,
        COALESCE(SUM(r.outcome = 'ok' AND r.key <> v.uploader), 0) AS okKeys,
        COUNT(DISTINCT CASE WHEN r.outcome = 'ok' AND r.key <> v.uploader THEN r.network END) AS okNetworks,
        COUNT(DISTINCT CASE WHEN r.outcome = 'wrong' THEN r.network END) AS wrongNetworks,
        COUNT(DISTINCT CASE WHEN r.outcome = 'ok' AND r.at >= ? THEN r.network END) AS weekOkNetworks,
        COALESCE(SUM(r.outcome = 'ok'), 0) AS oks,
        COALESCE(SUM(r.outcome IN ('fail', 'wrong')), 0) AS bad,
        COUNT(*) AS reporters
      FROM reports r JOIN versions v ON v.hash = r.hash
      WHERE r.hash IN ($LIST) AND r.at >= ?
      GROUP BY r.hash`,
      hashes,
      [weekAgo],
      [since],
    ),
    allIn<{ hash: string; outcome: Outcome; network: string }>(
      db,
      `SELECT hash, outcome, network FROM (
        SELECT hash, outcome, network, ROW_NUMBER() OVER (PARTITION BY hash ORDER BY at DESC, key) AS n
        FROM reports WHERE hash IN ($LIST) AND at >= ? AND outcome IN (${marks(ABOUT_OP.length)})
      ) WHERE n <= ? ORDER BY hash, n`,
      hashes,
      [],
      [since, ...ABOUT_OP, window],
    ),
  ]);
  const countOf = new Map(counts.map((c) => [c.hash, c]));
  const latestOf = new Map<string, { outcome: Outcome; network: string }[]>();
  for (const r of latest) {
    const held = latestOf.get(r.hash);
    if (held) held.push(r);
    else latestOf.set(r.hash, [r]);
  }
  const out = new Map<string, Facts & { stats: Stats }>();
  for (const v of versions) {
    const c = countOf.get(v.hash);
    const recent = latestOf.get(v.hash) ?? [];
    const failed = recent.filter((r) => r.outcome === "fail" || r.outcome === "wrong");
    out.set(v.hash, {
      okKeys: c?.okKeys ?? 0,
      okNetworks: c?.okNetworks ?? 0,
      wrongNetworks: c?.wrongNetworks ?? 0,
      heal: v.heal === 1,
      latest: recent.map((r) => r.outcome),
      failedNetworks: new Set(failed.map((r) => r.network)).size,
      weekOkNetworks: c?.weekOkNetworks ?? 0,
      stats: { confirmations: c?.okKeys ?? 0, oks: c?.oks ?? 0, bad: c?.bad ?? 0, reporters: c?.reporters ?? 0 },
    });
  }
  return out;
}

/** What ranking a version reads (rules.ts `byRank`) and what serving it shows, without its operation. */
export type RankRow = Pick<
  VersionRow,
  "hash" | "site" | "op_name" | "status" | "confirmations" | "oks" | "bad" | "created_at" | "live_since" | "last_ok_at"
>;
const RANK_COLUMNS = "hash, site, op_name, status, confirmations, oks, bad, created_at, live_since, last_ok_at";

/** Every version served to anyone, with its counts as last recounted. It reads no reports, whatever their number. */
export const servedRows = async (db: D1Database) =>
  (
    await db
      .prepare(`SELECT ${RANK_COLUMNS} FROM versions WHERE status IN (${marks(SERVED.length)})`)
      .bind(...SERVED)
      .all<RankRow>()
  ).results;

/** `viewer`'s own versions in review, served to that viewer alone; `site` narrows to one site. */
export const ownReview = async (db: D1Database, viewer: string, site?: string) =>
  (
    await db
      .prepare(
        `SELECT ${RANK_COLUMNS} FROM versions WHERE status = 'review' AND uploader = ?${site ? " AND site = ?" : ""}`,
      )
      .bind(viewer, ...(site ? [site] : []))
      .all<RankRow>()
  ).results;

/** The stored operation of each of `hashes` still held. */
export const operationsIn = (db: D1Database, hashes: string[]) =>
  allIn<{ hash: string; operation: string }>(db, "SELECT hash, operation FROM versions WHERE hash IN ($LIST)", hashes);

/** Networks that may report anything but ok on a candidate before it stops being a background job. */
const UNCONFIRMED_MAX = 3;

/**
 * Candidates this key neither uploaded nor reported, oldest first: only those served (no live version of
 * the op shadows them), that plain HTTP can call (minTier 1), and that installs on fewer than 3 networks
 * reported anything but ok on (the uploader's host decides what a check sees, so every such outcome counts;
 * by network, or a stranger's three fresh keys would take anyone's candidate off the list). On a site with
 * no live op, only one that no install called wrong and that other networks vouch for: installs on 2
 * networks other than the uploader's already reported it ok (they found the site by themselves), or
 * `wantedBy` networks other than the uploader's searched for its domain while nothing covered it (`demand`).
 * A `wrong` holds a version at candidate while that count stays met, so the uploader's own keys could keep
 * every verifying install coming to a host it watches. Where a live op admits the job, a `wrong` is one
 * more network that did not confirm it.
 */
export async function unverified(db: D1Database, key: string, limit: number, wantedBy: number) {
  return (
    await db
      .prepare(
        `SELECT v.hash, v.site, v.op_name, v.operation, s.base_url FROM versions v
        JOIN sites s ON s.name = v.site
        WHERE v.status = 'candidate' AND v.uploader <> ?
          AND COALESCE(json_extract(v.operation, '$.minTier'), 1) = 1
          AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.hash = v.hash AND r.key = ?)
          AND (SELECT COUNT(DISTINCT r.network) FROM reports r WHERE r.hash = v.hash AND r.outcome <> 'ok') < ${UNCONFIRMED_MAX}
          AND NOT EXISTS (SELECT 1 FROM versions l WHERE l.site = v.site AND l.op_name = v.op_name AND l.status = 'live')
          AND (EXISTS (SELECT 1 FROM versions l WHERE l.site = v.site AND l.status = 'live')
            OR (NOT EXISTS (SELECT 1 FROM reports r WHERE r.hash = v.hash AND r.outcome = 'wrong')
              AND ((SELECT COUNT(DISTINCT r.network) FROM reports r WHERE r.hash = v.hash AND r.outcome = 'ok'
                AND r.key <> v.uploader AND r.network <> COALESCE(v.uploader_network, '')) >= 2
                OR (SELECT COUNT(*) FROM demand d WHERE d.domain = s.domain
                  AND d.network <> COALESCE(v.uploader_network, '')) >= ?)))
        ORDER BY v.created_at LIMIT ?`,
      )
      .bind(key, key, wantedBy, limit)
      .all<Pick<VersionRow, "hash" | "site" | "op_name" | "operation"> & { base_url: string }>()
  ).results;
}

/** What a maintainer reads of a version held for review: never its uploader's key or network. */
export interface ReviewRow {
  hash: string;
  site: string;
  domain: string;
  op_name: string;
  reasons: string | null;
  evidence: string | null;
  created_at: string;
  method: string | null;
  url: string | null;
  read_only: number | null;
  min_tier: number | null;
}

/** The versions installs uploaded that wait for a maintainer, newest first; `before`: only those created earlier. */
export async function reviewQueue(db: D1Database, limit: number, before?: string): Promise<ReviewRow[]> {
  return (
    await db
      .prepare(
        `SELECT v.hash, v.site, s.domain, v.op_name, v.reasons, v.evidence, v.created_at,
          json_extract(v.operation, '$.request.method') AS method, json_extract(v.operation, '$.request.url') AS url,
          json_extract(v.operation, '$.readOnly') AS read_only, json_extract(v.operation, '$.minTier') AS min_tier
        FROM versions v JOIN sites s ON s.name = v.site
        WHERE v.status = 'review' AND v.uploader <> 'seed'${before ? " AND v.created_at < ?" : ""}
        ORDER BY v.created_at DESC LIMIT ?`,
      )
      .bind(...(before ? [before] : []), limit)
      .all<ReviewRow>()
  ).results;
}

export const reviewCount = async (db: D1Database) =>
  (
    await db
      .prepare("SELECT COUNT(*) AS n FROM versions WHERE status = 'review' AND uploader <> 'seed'")
      .first<{ n: number }>()
  )?.n ?? 0;

/**
 * The op names the site has a live or degraded version of; whether any version was learned signed in; and
 * whether its domain is established: some site on it has a seeded op or a version that was ever live
 * (`live_since`), whatever its status now: degrading a crowd-made site's ops, or waiting for the daily job
 * to archive them, must not lift the review of what is uploaded next. By domain, so a second
 * name for x.com is no way around the review of new ops on x. A name only review, blocked, archived or
 * candidate versions hold is still new: an uploader's own held version must not make it an op the site has.
 */
export async function siteOps(
  db: D1Database,
  site: string,
  domain: string,
): Promise<{ opNames: string[]; loginOp: boolean; established: boolean }> {
  const [{ results: rows }, established] = await Promise.all([
    db
      .prepare(
        "SELECT op_name, MAX(COALESCE(json_extract(operation, '$.learnedLoggedIn'), 0)) AS login, MAX(status IN ('live', 'degraded')) AS held FROM versions WHERE site = ? GROUP BY op_name",
      )
      .bind(site)
      .all<{ op_name: string; login: number; held: number }>(),
    db
      .prepare(
        "SELECT 1 AS x FROM versions v JOIN sites s ON s.name = v.site WHERE s.domain = ? AND (v.status IN ('live', 'degraded') OR v.live_since IS NOT NULL OR v.uploader = 'seed') LIMIT 1",
      )
      .bind(domain)
      .first(),
  ]);
  return {
    opNames: rows.filter((r) => r.held === 1).map((r) => r.op_name),
    loginOp: rows.some((r) => r.login === 1),
    established: !!established,
  };
}

/**
 * What the registry holds of `site` for an upload of the op `opName`, as `reviewReasons` reads it.
 * `bound`: the site's row, when the name is taken.
 */
export async function siteHeld(
  db: D1Database,
  site: Pick<SiteContext, "name" | "domain">,
  bound: SiteRow | null,
  opName: string,
): Promise<SiteHeld> {
  const [ops, live] = await Promise.all([siteOps(db, site.name, site.domain), incumbent(db, site.name, opName)]);
  const loginCookies = bound?.login_cookies ? (JSON.parse(bound.login_cookies) as string[]).length > 0 : false;
  // what it sends and opens is read from its stored operation: a row's `sig` holds only what its uploader declared
  const liveOp = live ? (JSON.parse(live.operation) as Operation) : undefined;
  return {
    opNames: ops.opNames,
    login: loginCookies || ops.loginOp,
    established: ops.established,
    ...(live && liveOp
      ? { incumbent: { match: live.sig, request: requestSig(liveOp), trigger: triggerSig(liveOp) } }
      : {}),
  };
}

/**
 * An op's incumbent: of its live and degraded versions, the one live the longest, with its match signature
 * and its operation. Degraded counts, so degrading the incumbent first does not move the reference.
 */
export const incumbent = (db: D1Database, site: string, op: string) =>
  db
    .prepare(
      "SELECT sig, operation FROM versions WHERE site = ? AND op_name = ? AND status IN ('live', 'degraded') ORDER BY live_since IS NULL, live_since LIMIT 1",
    )
    .bind(site, op)
    .first<{ sig: string; operation: string }>();

/** Whether `key`'s latest report on `hash` is a fail made since `since`. */
export const failedOn = async (db: D1Database, hash: string, key: string, since: string) =>
  !!(await db
    .prepare("SELECT 1 AS x FROM reports WHERE hash = ? AND key = ? AND outcome = 'fail' AND at >= ?")
    .bind(hash, key, since)
    .first());

export const getKey = (db: D1Database, key: string) =>
  db
    .prepare("SELECT first_seen, uploads FROM keys WHERE key = ?")
    .bind(key)
    .first<{ first_seen: string; uploads: number }>();

/** Adds `n` to a subject's count for this hour and answers the new count. */
export async function count(db: D1Database, subject: string, kind: string, hour: number, n: number): Promise<number> {
  const row = await db
    .prepare(
      "INSERT INTO rates (subject, kind, hour, n) VALUES (?, ?, ?, ?) ON CONFLICT (subject, kind, hour) DO UPDATE SET n = n + excluded.n RETURNING n",
    )
    .bind(subject, kind, hour, n)
    .first<{ n: number }>();
  return row?.n ?? n;
}

/** Counts a key's uploads and reports; `ok`: an ok report of it was accepted, which sets `activated_at` once. */
export const keyTouch = (db: D1Database, key: string, now: string, uploads: number, reports: number, ok = false) =>
  db
    .prepare(
      "INSERT INTO keys (key, first_seen, uploads, reports, activated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET uploads = uploads + excluded.uploads, reports = reports + excluded.reports, activated_at = COALESCE(keys.activated_at, excluded.activated_at)",
    )
    .bind(key, now, uploads, reports, ok ? now : null);

export const touchKey = (db: D1Database, key: string, now: string, uploads: number, reports: number, ok = false) =>
  keyTouch(db, key, now, uploads, reports, ok).run();

/** Sets an existing key's `activated_at`, unless it is set already. */
export const activateKey = (db: D1Database, key: string, now: string) =>
  db.prepare("UPDATE keys SET activated_at = ? WHERE key = ? AND activated_at IS NULL").bind(now, key);

/** Every version that could still be served, with what the archive decision reads. */
export async function archiveCandidates(db: D1Database): Promise<(Archivable & { hash: string })[]> {
  const rows = (
    await db
      .prepare(
        `SELECT hash, site, op_name, status, created_at, last_ok_at, replayed_at, replay_outcome FROM versions WHERE status IN (${SERVED.map(() => "?").join(", ")})`,
      )
      .bind(...SERVED)
      .all<
        Pick<
          VersionRow,
          "hash" | "site" | "op_name" | "status" | "created_at" | "last_ok_at" | "replayed_at" | "replay_outcome"
        >
      >()
  ).results;
  return rows.map((r) => ({
    hash: r.hash,
    site: r.site,
    op: r.op_name,
    status: r.status,
    createdAt: r.created_at,
    ...(r.last_ok_at ? { lastOkAt: r.last_ok_at } : {}),
    // a served version whose replay was ok is one the replay promoted (replay.ts), then
    ...(r.replay_outcome === "ok" && r.replayed_at ? { promotedAt: r.replayed_at } : {}),
  }));
}

/**
 * Archives the given versions, deletes versions archived before `purgeBefore` with their reports, and drops
 * spent rate counters.
 */
export const archive = (db: D1Database, hashes: string[], now: string, hour: number, purgeBefore: string) =>
  db.batch([
    ...hashes.map((h) =>
      db.prepare("UPDATE versions SET status = 'archived', updated_at = ? WHERE hash = ?").bind(now, h),
    ),
    db
      .prepare(
        "DELETE FROM reports WHERE hash IN (SELECT hash FROM versions WHERE status = 'archived' AND updated_at < ?)",
      )
      .bind(purgeBefore),
    db.prepare("DELETE FROM versions WHERE status = 'archived' AND updated_at < ?").bind(purgeBefore),
    db.prepare("DELETE FROM rates WHERE hour < ?").bind(hour - 24),
  ]);

/* ------------------------------------------------------------------ claims */

export interface ClaimRow {
  fingerprint: string;
  site: string;
  key: string;
  network: string;
  name_hash: string;
}

export const putClaim = (db: D1Database, c: ClaimRow, now: string) =>
  db
    .prepare(
      `INSERT INTO claims (fingerprint, site, key, network, name_hash, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (fingerprint, key) DO UPDATE SET network = excluded.network, name_hash = excluded.name_hash, at = excluded.at`,
    )
    .bind(c.fingerprint, c.site, c.key, c.network, c.name_hash, now)
    .run();

export async function claimsOf(db: D1Database, fingerprint: string): Promise<ClaimRow[]> {
  const { results } = await db
    .prepare("SELECT fingerprint, site, key, network, name_hash FROM claims WHERE fingerprint = ?")
    .bind(fingerprint)
    .all<ClaimRow>();
  return results;
}

/** How many installs hold `rows`, counting each network once: a thousand keys on one machine are one voice. */
export const holders = (rows: { key: string; network: string }[]) =>
  Math.min(new Set(rows.map((r) => r.key)).size, new Set(rows.map((r) => r.network)).size);

/**
 * This key's claims that `k` installs hold and whose body the registry does not have yet, each with
 * whether `k` of them gave the op this key's name too; in the order the key made them. Held as `holders`
 * counts: the fewer of the distinct keys and the distinct networks among every claim of the fingerprint.
 */
export async function wantedClaims(
  db: D1Database,
  key: string,
  k: number,
): Promise<{ site: string; fingerprint: string; named: boolean }[]> {
  const { results } = await db
    .prepare(
      `SELECT c.fingerprint, c.site,
        MIN(COUNT(DISTINCT o.key), COUNT(DISTINCT o.network)) AS held,
        MIN(COUNT(DISTINCT CASE WHEN o.name_hash = c.name_hash THEN o.key END),
          COUNT(DISTINCT CASE WHEN o.name_hash = c.name_hash THEN o.network END)) AS named
      FROM claims c JOIN claims o ON o.fingerprint = c.fingerprint
      WHERE c.key = ? AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.claim = c.fingerprint)
      GROUP BY c.rowid
      HAVING held >= ?
      ORDER BY c.rowid`,
    )
    .bind(key, k)
    .all<{ fingerprint: string; site: string; held: number; named: number }>();
  return results.map((r) => ({ site: r.site, fingerprint: r.fingerprint, named: r.named >= k }));
}

/* ------------------------------------------------------------------ demand */

export const wantDomain = (db: D1Database, domain: string, network: string, now: string) =>
  db
    .prepare(
      "INSERT INTO demand (domain, network, at) VALUES (?, ?, ?) ON CONFLICT (domain, network) DO UPDATE SET at = excluded.at",
    )
    .bind(domain, network, now)
    .run();

/** A demand row no site covers: none is on its domain, and none is known by it (an alias). */
export const UNCOVERED =
  "NOT EXISTS (SELECT 1 FROM sites s WHERE s.domain = d.domain) AND NOT EXISTS (SELECT 1 FROM aliases a WHERE a.domain = d.domain)";

/** Domains asked for since `since` that no shared site answers yet, by how many networks asked. */
export async function demandList(
  db: D1Database,
  since: string,
  limit: number,
): Promise<{ domain: string; networks: number; lastAt: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT d.domain, COUNT(*) AS networks, MAX(d.at) AS lastAt FROM demand d
       WHERE d.at >= ? AND ${UNCOVERED}
       GROUP BY d.domain ORDER BY networks DESC, lastAt DESC LIMIT ?`,
    )
    .bind(since, limit)
    .all<{ domain: string; networks: number; lastAt: string }>();
  return results;
}

/** How many networks asked for `domain` since `since`; 0 once a site covers it. */
export const demandFor = async (db: D1Database, domain: string, since: string) =>
  (
    await db
      .prepare(`SELECT COUNT(*) AS networks FROM demand d WHERE d.domain = ? AND d.at >= ? AND ${UNCOVERED}`)
      .bind(domain, since)
      .first<{ networks: number }>()
  )?.networks ?? 0;

/** The names of the sites on `domain`, seeded ones first. */
export const sitesOn = async (db: D1Database, domain: string) =>
  (
    await db
      .prepare("SELECT name FROM sites WHERE domain = ? ORDER BY first_uploader <> 'seed', name")
      .bind(domain)
      .all<{ name: string }>()
  ).results.map((r) => r.name);

/* ------------------------------------------------------------------ aliases */

/** Every site's aliases, by site name, each list sorted. */
export async function aliasesBySite(db: D1Database, site?: string): Promise<Map<string, string[]>> {
  const { results } = await db
    .prepare(`SELECT domain, site FROM aliases${site ? " WHERE site = ?" : ""} ORDER BY domain`)
    .bind(...(site ? [site] : []))
    .all<{ domain: string; site: string }>();
  const out = new Map<string, string[]>();
  for (const r of results) out.set(r.site, [...(out.get(r.site) ?? []), r.domain]);
  return out;
}

/** The site known by `domain`, if any. */
export const aliasOwner = async (db: D1Database, domain: string) =>
  (await db.prepare("SELECT site FROM aliases WHERE domain = ?").bind(domain).first<{ site: string }>())?.site;

/** Replaces a site's aliases with `domains`. */
export const setAliases = (db: D1Database, site: string, domains: string[]) =>
  db.batch([
    db.prepare("DELETE FROM aliases WHERE site = ?").bind(site),
    ...domains.map((d) => db.prepare("INSERT INTO aliases (domain, site) VALUES (?, ?)").bind(d, site)),
  ]);

export const forgetDemand = (db: D1Database, before: string) =>
  db.prepare("DELETE FROM demand WHERE at < ?").bind(before).run();

/* -------------------------------------------------------------- interfaces */

export async function reportInterface(
  db: D1Database,
  i: { url: string; domain: string; kind: string; key: string; network: string },
  now: string,
): Promise<void> {
  await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO interfaces (url, domain, kind, created_at) VALUES (?, ?, ?, ?)")
      .bind(i.url, i.domain, i.kind, now),
    db
      .prepare(
        "INSERT INTO interface_reports (url, key, network, at) VALUES (?, ?, ?, ?) ON CONFLICT (url, key) DO UPDATE SET network = excluded.network, at = excluded.at",
      )
      .bind(i.url, i.key, i.network, now),
  ]);
}

/**
 * The interfaces of `domains` that at least `k` installs, one per network, reported. Each by its address
 * as `interfaceAddress` spells it, so a row stored before that rule is served as an address or not at all.
 */
export async function interfacesOf(
  db: D1Database,
  domains: string[],
  k: number,
): Promise<Map<string, { kind: "mcp" | "openapi"; url: string; confirmations: number }[]>> {
  const out = new Map<string, { kind: "mcp" | "openapi"; url: string; confirmations: number }[]>();
  if (!domains.length) return out;
  const { results } = await db
    .prepare(
      `SELECT i.url, i.domain, i.kind, r.key, r.network FROM interfaces i JOIN interface_reports r ON r.url = i.url
       WHERE i.domain IN (${domains.map(() => "?").join(",")})`,
    )
    .bind(...domains)
    .all<{ url: string; domain: string; kind: "mcp" | "openapi"; key: string; network: string }>();
  const byUrl = new Map<string, typeof results>();
  for (const r of results) {
    const url = interfaceAddress(r.url);
    if (url) byUrl.set(url, [...(byUrl.get(url) ?? []), r]);
  }
  for (const [url, rows] of byUrl) {
    const n = holders(rows);
    if (n < k) continue;
    const { domain, kind } = rows[0]!;
    out.set(domain, [...(out.get(domain) ?? []), { kind, url, confirmations: n }]);
  }
  // the best confirmed ten a domain has: what the client keeps
  for (const [d, list] of out) out.set(d, list.sort((a, b) => b.confirmations - a.confirmations).slice(0, 10));
  return out;
}

/* ------------------------------------------------------------------ replays */

/** A replay's outcome that keeps a version out of the queue for good, counted as no attempt. */
export const UNREPLAYABLE = "unreplayable";

/**
 * Review versions held for `reasons` (JSON, as stored) and nothing else, oldest first, with fewer than
 * `maxAttempts` replays, the last one before `dueBefore`, and none found unreplayable.
 */
export async function replayQueue(
  db: D1Database,
  reasons: string,
  maxAttempts: number,
  dueBefore: string,
  limit: number,
): Promise<VersionRow[]> {
  return (
    await db
      .prepare(
        `SELECT * FROM versions WHERE status = 'review' AND reasons = ? AND replays < ?
          AND (replay_outcome IS NULL OR replay_outcome <> '${UNREPLAYABLE}')
          AND (replayed_at IS NULL OR replayed_at <= ?)
        ORDER BY replays, created_at LIMIT ?`,
      )
      .bind(reasons, maxAttempts, dueBefore, limit)
      .all<VersionRow>()
  ).results;
}

/** Records the outcome of a replay of a version still in review; the attempt itself is `claimReplay`'s. */
export const markReplay = (db: D1Database, hash: string, outcome: string) =>
  db.prepare("UPDATE versions SET replay_outcome = ? WHERE hash = ? AND status = 'review'").bind(outcome, hash).run();

/**
 * Claims the next attempt at a version: it counts the attempt and its time, and succeeds only while the
 * version is still in review for `reasons` alone with the attempts and time `was` holds (what the queue
 * read saw). False when another tick or a maintainer got there first: then nothing may be sent.
 */
export async function claimReplay(db: D1Database, was: VersionRow, reasons: string, outcome: string, at: string) {
  const r = await db
    .prepare(
      "UPDATE versions SET replay_outcome = ?, replays = replays + 1, replayed_at = ? WHERE hash = ? AND status = 'review' AND reasons = ? AND replays = ? AND replayed_at IS ?",
    )
    .bind(outcome, at, was.hash, reasons, was.replays ?? 0, was.replayed_at ?? null)
    .run();
  return r.meta.changes === 1;
}

/**
 * Takes back the attempt `claimReplay` counted at `at`, for a replay that sent nothing: the version's
 * attempts, time and outcome as `was` holds them.
 */
export const restoreReplay = (db: D1Database, was: VersionRow, at: string) =>
  db
    .prepare(
      "UPDATE versions SET replays = ?, replayed_at = ?, replay_outcome = ? WHERE hash = ? AND status = 'review' AND replays = ? AND replayed_at = ?",
    )
    .bind(was.replays ?? 0, was.replayed_at ?? null, was.replay_outcome ?? null, was.hash, (was.replays ?? 0) + 1, at)
    .run();

/**
 * A replay that answered ok (its attempt is counted already, when it started): the version becomes a
 * candidate with no reason, its evidence says so. Only
 * while it is still in review for `reasons` alone: a maintainer's decision in between stands.
 */
export const promoteReplayed = (db: D1Database, hash: string, reasons: string, evidence: Evidence, at: string) =>
  db
    .prepare(
      "UPDATE versions SET status = 'candidate', reasons = NULL, evidence = ?, updated_at = ?, replayed_at = ?, replay_outcome = 'ok' WHERE hash = ? AND status = 'review' AND reasons = ?",
    )
    .bind(JSON.stringify(evidence), at, at, hash, reasons)
    .run();
