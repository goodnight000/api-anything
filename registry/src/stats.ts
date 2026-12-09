/**
 * The public aggregate stats (`GET /v1/stats`, the home page's strip) and which sites installs taught.
 * Only counts leave here: never a key, a network hash or anything that tells one install from another.
 */
import type { EventCount, EventName, ServedSite, Status } from "../../src/registry-api.js";
import { REVIEW_CATEGORIES, type ReviewCategory, reviewCategory } from "../../src/review.js";
import { confirmed } from "./catalog.js";
import { SERVED, successRate } from "./rules.js";
import { type D1Database, UNCOVERED } from "./store.js";

/** The uploader of a maintainer's seed (worker.ts `adminSeed`, store.ts `seedSite`). */
const SEED = "seed";

/**
 * Installs from first contact to sharing, by install key. The registry sees a key only once its install
 * uploads or reports, so an install with sharing off is never counted.
 */
export interface Funnel {
  /** distinct keys in `keys`; `perDay`: keys first seen each UTC day of the last 30, oldest first, today included */
  seen: { total: number; last30Days: number; perDay: { day: string; new: number }[] };
  /**
   * keys with an accepted report (any outcome); `ok`: with an ok one. `ok.total` counts keys that ever had
   * one accepted (`keys.activated_at`), whatever they reported since; the windows are by the time of the
   * key's latest report on each version
   */
  activated: {
    total: number;
    last7Days: number;
    last30Days: number;
    ok: { total: number; last7Days: number; last30Days: number };
  };
  /** keys that uploaded a version or reported in the last 30 days */
  sharing: { last30Days: number };
  /** when these were counted, usually at most an hour before `generated`; absent (and every count 0) until the first count is stored */
  countedAt?: string;
}

export interface PublicStats {
  generated: string;
  /** last7Days/last30Days: distinct installs that reported, uploaded, claimed or reported an interface in the window */
  installs: { last7Days: number; last30Days: number } & Funnel;
  /** calls reported in the last 7 UTC days, today included; okRate is ok / (ok + fail + wrong) */
  calls: { last7Days: number; ok: number; okRate?: number };
  /** sites with a live op, and their live ops */
  sites: { live: number; operations: number };
  /**
   * of those, the sites an install first shared, and the live ops whose served version an install uploaded.
   * `unconfirmed`: the sites an install first shared that are served with no live op yet (found by their
   * domain only), and their candidate ops
   */
  community: {
    sites: number;
    operations: number;
    uploadsLast30Days: number;
    unconfirmed: { sites: number; operations: number };
  };
  /** domains asked for in the demand window that no site covers */
  wanted: number;
  /**
   * versions installs uploaded in the last 30 days: by their status now, and the reasons of those in
   * review by category (review.ts), each version once in each of its categories. Never a reason's own
   * text, which can name a host or a cookie of what someone learned. `unconfirmed`: of the candidates,
   * those no install but the uploader's has reported ok
   */
  uploads: {
    last30Days: number;
    byStatus: Record<Status, number>;
    reviewReasons: Record<ReviewCategory, number>;
    unconfirmed: number;
  };
  /**
   * what installs counted in the last 7 UTC days, today included: writes that passed the allowWrites gate,
   * writes refused for want of it, and learn_site requests refused as no read. Counts only, of no site
   */
  writes: { last7Days: { called: number; refused: number; learnNotRead: number } };
}

const STATUSES: Status[] = ["candidate", "live", "degraded", "review", "archived", "blocked"];

/** The uploads since `since`; `all`: every one of them, whatever its status. */
async function uploadFunnel(db: D1Database, since: string): Promise<PublicStats["uploads"] & { all: number }> {
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  const [rows, unconfirmed, held] = await Promise.all([
    db
      .prepare("SELECT status, COUNT(*) AS n FROM versions WHERE created_at >= ? AND uploader <> ? GROUP BY status")
      .bind(since, SEED)
      .all<{ status: Status; n: number }>(),
    n(
      db,
      "SELECT COUNT(*) AS n FROM versions WHERE created_at >= ? AND uploader <> ? AND status = 'candidate' AND confirmations = 0",
      since,
      SEED,
    ),
    db
      .prepare("SELECT reasons FROM versions WHERE status = 'review' AND created_at >= ? AND uploader <> ?")
      .bind(since, SEED)
      .all<{ reasons: string | null }>(),
  ]);
  let all = 0;
  for (const r of rows.results) {
    all += r.n;
    if (Object.hasOwn(byStatus, r.status)) byStatus[r.status] = r.n;
  }
  const reviewReasons = Object.fromEntries(REVIEW_CATEGORIES.map((c) => [c, 0])) as Record<ReviewCategory, number>;
  for (const r of held.results) {
    let reasons: unknown;
    try {
      reasons = r.reasons ? JSON.parse(r.reasons) : [];
    } catch {
      reasons = [];
    }
    const found = new Set(Array.isArray(reasons) ? reasons.map((x) => reviewCategory(String(x))) : []);
    for (const c of found) reviewReasons[c]++;
  }
  return { last30Days: Object.values(byStatus).reduce((a, b) => a + b, 0), byStatus, reviewReasons, unconfirmed, all };
}

const DAY = 86_400_000;
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Statements adding a batch of reported outcomes to today's call counts. */
export function countCalls(db: D1Database, at: number, outcomes: string[]) {
  const by = new Map<string, number>();
  for (const o of outcomes) by.set(o, (by.get(o) ?? 0) + 1);
  return [...by].map(([outcome, n]) =>
    db
      .prepare(
        "INSERT INTO calls (day, outcome, n) VALUES (?, ?, ?) ON CONFLICT (day, outcome) DO UPDATE SET n = n + excluded.n",
      )
      .bind(utcDay(at), outcome, n),
  );
}

export const forgetCalls = (db: D1Database, before: number) =>
  db.prepare("DELETE FROM calls WHERE day < ?").bind(utcDay(before)).run();

/** Statements adding what an install counted to today's events. */
export const countEvents = (db: D1Database, at: number, events: EventCount[]) =>
  events.map((e) =>
    db
      .prepare(
        "INSERT INTO events (day, name, n) VALUES (?, ?, ?) ON CONFLICT (day, name) DO UPDATE SET n = n + excluded.n",
      )
      .bind(utcDay(at), e.name, e.n),
  );

export const forgetEvents = (db: D1Database, before: number) =>
  db.prepare("DELETE FROM events WHERE day < ?").bind(utcDay(before)).run();

/** Distinct installs that reported, uploaded, claimed or reported an interface since `week`, and since `month`. */
async function activeInstalls(db: D1Database, week: string, month: string): Promise<{ week: number; month: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT CASE WHEN at >= ? THEN key END) AS week, COUNT(DISTINCT key) AS month FROM (
        SELECT key, at FROM reports WHERE at >= ?
        UNION ALL SELECT uploader, created_at FROM versions WHERE created_at >= ? AND uploader <> ?
        UNION ALL SELECT key, at FROM claims WHERE at >= ?
        UNION ALL SELECT key, at FROM interface_reports WHERE at >= ?
      )`,
    )
    .bind(week, month, month, SEED, month, month)
    .first<{ week: number; month: number }>();
  return { week: row?.week ?? 0, month: row?.month ?? 0 };
}

const FUNNEL_SECONDS = 3600;
/** How long a claimed recount holds off other claims, should the request that claimed it die. */
const LEASE_SECONDS = 300;

async function n(db: D1Database, sql: string, ...values: unknown[]): Promise<number> {
  return (
    (
      await db
        .prepare(sql)
        .bind(...values)
        .first<{ n: number }>()
    )?.n ?? 0
  );
}

const days30 = (now: number) => Array.from({ length: 30 }, (_, i) => utcDay(now - (29 - i) * DAY));

/** What the funnel says before it was ever counted. */
const uncounted = (now: number): Funnel => ({
  seen: { total: 0, last30Days: 0, perDay: days30(now).map((day) => ({ day, new: 0 })) },
  activated: { total: 0, last7Days: 0, last30Days: 0, ok: { total: 0, last7Days: 0, last30Days: 0 } },
  sharing: { last30Days: 0 },
});

async function countFunnel(db: D1Database, now: number): Promise<Funnel> {
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const firstDay = utcDay(now - 29 * DAY);
  const days = await db
    .prepare("SELECT substr(first_seen, 1, 10) AS day, COUNT(*) AS n FROM keys WHERE first_seen >= ? GROUP BY day")
    .bind(firstDay)
    .all<{ day: string; n: number }>();
  const byDay = new Map(days.results.map((r) => [r.day, r.n]));
  const perDay = days30(now).map((day) => ({ day, new: byDay.get(day) ?? 0 }));
  const [seen, activated, activatedOk, reported, sharing] = await Promise.all([
    // some report and upload keys have no `keys` row, so count every key the registry holds
    n(
      db,
      "SELECT COUNT(*) AS n FROM (SELECT key FROM keys UNION SELECT key FROM reports UNION SELECT uploader FROM versions WHERE uploader <> ?)",
      SEED,
    ),
    // keys.reports and keys.activated_at outlive the report rows a purged version takes with it
    n(
      db,
      "SELECT COUNT(*) AS n FROM (SELECT key FROM keys WHERE reports > 0 OR activated_at IS NOT NULL UNION SELECT key FROM reports)",
    ),
    // a report row holds only the latest outcome, so an ok then a fail would read as never ok
    n(
      db,
      "SELECT COUNT(*) AS n FROM (SELECT key FROM keys WHERE activated_at IS NOT NULL UNION SELECT key FROM reports WHERE outcome = 'ok')",
    ),
    db
      .prepare(
        `SELECT COUNT(DISTINCT CASE WHEN at >= ? THEN key END) AS week, COUNT(DISTINCT key) AS month,
          COUNT(DISTINCT CASE WHEN at >= ? AND outcome = 'ok' THEN key END) AS weekOk,
          COUNT(DISTINCT CASE WHEN outcome = 'ok' THEN key END) AS monthOk
        FROM reports WHERE at >= ?`,
      )
      .bind(ago(7), ago(7), ago(30))
      .first<{ week: number; month: number; weekOk: number; monthOk: number }>(),
    n(
      db,
      "SELECT COUNT(*) AS n FROM (SELECT key FROM reports WHERE at >= ? UNION SELECT uploader FROM versions WHERE created_at >= ? AND uploader <> ?)",
      ago(30),
      ago(30),
      SEED,
    ),
  ]);
  return {
    seen: { total: seen, last30Days: perDay.reduce((s, d) => s + d.new, 0), perDay },
    activated: {
      total: activated,
      last7Days: reported?.week ?? 0,
      last30Days: reported?.month ?? 0,
      ok: { total: activatedOk, last7Days: reported?.weekOk ?? 0, last30Days: reported?.monthOk ?? 0 },
    },
    sharing: { last30Days: sharing },
    countedAt: new Date(now).toISOString(),
  };
}

/**
 * The funnel as last counted, recounted when that was over an hour ago. One request claims the recount
 * with a lease; the others serve what is held meanwhile, or zeros before the first count is stored.
 */
export async function funnel(db: D1Database, now: number): Promise<Funnel> {
  const held = await db
    .prepare("SELECT body, at FROM snapshots WHERE name = 'funnel'")
    .first<{ body: string | null; at: string | null }>();
  const last = held?.body ? (JSON.parse(held.body) as Funnel) : undefined;
  const at = held?.at ? Date.parse(held.at) : Number.NaN;
  if (last && now - at < FUNNEL_SECONDS * 1000 && at <= now) return last;
  const iso = new Date(now).toISOString();
  // claims only while the snapshot is stale and no live lease holds it, so a request that read a stale
  // snapshot just before another stored a fresh one does not recount again
  const claimed = await db
    .prepare(
      `INSERT INTO snapshots (name, lease) VALUES ('funnel', ?) ON CONFLICT (name) DO UPDATE SET lease = excluded.lease
       WHERE (snapshots.lease IS NULL OR snapshots.lease <= ?)
         AND (snapshots.at IS NULL OR snapshots.at <= ? OR snapshots.at > ?)
       RETURNING name`,
    )
    .bind(
      new Date(now + LEASE_SECONDS * 1000).toISOString(),
      iso,
      new Date(now - FUNNEL_SECONDS * 1000).toISOString(),
      iso,
    )
    .first();
  if (!claimed) return last ?? uncounted(now);
  let counted: Funnel;
  try {
    counted = await countFunnel(db, now);
  } catch (e) {
    await db.prepare("UPDATE snapshots SET lease = NULL WHERE name = 'funnel'").run();
    throw e;
  }
  await db
    .prepare("UPDATE snapshots SET body = ?, at = ?, lease = NULL WHERE name = 'funnel'")
    .bind(JSON.stringify(counted), iso)
    .run();
  return counted;
}

/** Sites an install first shared, and the served versions installs uploaded; `site` narrows to one site. */
export async function community(db: D1Database, site?: string): Promise<{ sites: Set<string>; hashes: Set<string> }> {
  const only = site ? " AND name = ?" : "";
  const [sites, hashes] = await Promise.all([
    db
      .prepare(`SELECT name FROM sites WHERE first_uploader <> ?${only}`)
      .bind(SEED, ...(site ? [site] : []))
      .all<{ name: string }>(),
    db
      .prepare(
        `SELECT hash FROM versions WHERE uploader <> ? AND status IN (${SERVED.map(() => "?").join(", ")})${site ? " AND site = ?" : ""}`,
      )
      .bind(SEED, ...SERVED, ...(site ? [site] : []))
      .all<{ hash: string }>(),
  ]);
  return { sites: new Set(sites.results.map((r) => r.name)), hashes: new Set(hashes.results.map((r) => r.hash)) };
}

/** The stats over `sites`, the catalog as served to an unsigned caller; `by` is `community()` when already read. */
export async function publicStats(
  db: D1Database,
  sites: ServedSite[],
  now: number,
  demandSince: string,
  by?: { sites: Set<string>; hashes: Set<string> },
): Promise<PublicStats> {
  const ago = (days: number) => new Date(now - days * DAY).toISOString();
  const [calls, wanted, taught, active, counted, { all: uploaded, ...uploads }, events] = await Promise.all([
    db
      .prepare(
        `SELECT COALESCE(SUM(n), 0) AS total, COALESCE(SUM(CASE WHEN outcome = 'ok' THEN n END), 0) AS ok,
          COALESCE(SUM(CASE WHEN outcome IN ('fail', 'wrong') THEN n END), 0) AS bad FROM calls WHERE day >= ?`,
      )
      .bind(utcDay(now - 6 * DAY))
      .first<{ total: number; ok: number; bad: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT d.domain) AS n FROM demand d
         WHERE d.at >= ? AND ${UNCOVERED}`,
      )
      .bind(demandSince)
      .first<{ n: number }>(),
    by ?? community(db),
    activeInstalls(db, ago(7), ago(30)),
    funnel(db, now),
    uploadFunnel(db, ago(30)),
    db
      .prepare("SELECT name, COALESCE(SUM(n), 0) AS n FROM events WHERE day >= ? GROUP BY name")
      .bind(utcDay(now - 6 * DAY))
      .all<{ name: EventName; n: number }>(),
  ]);
  const live = sites.filter(confirmed);
  const liveOps = live.flatMap((s) => s.operations.filter((o) => o.status === "live"));
  const waiting = sites.filter((s) => !confirmed(s) && taught.sites.has(s.name));
  const counted7 = (name: EventName) => events.results.find((e) => e.name === name)?.n ?? 0;
  const rate = successRate(calls?.ok ?? 0, calls?.bad ?? 0);
  return {
    generated: new Date(now).toISOString(),
    installs: { last7Days: active.week, last30Days: active.month, ...counted },
    calls: { last7Days: calls?.total ?? 0, ok: calls?.ok ?? 0, ...(rate !== undefined ? { okRate: rate } : {}) },
    sites: { live: live.length, operations: liveOps.length },
    community: {
      sites: live.filter((s) => taught.sites.has(s.name)).length,
      operations: liveOps.filter((o) => taught.hashes.has(o.hash)).length,
      uploadsLast30Days: uploaded,
      unconfirmed: {
        sites: waiting.length,
        operations: waiting.flatMap((s) => s.operations.filter((o) => o.status === "candidate")).length,
      },
    },
    wanted: wanted?.n ?? 0,
    uploads,
    writes: {
      last7Days: {
        called: counted7("write-called"),
        refused: counted7("write-refused"),
        learnNotRead: counted7("learn-not-read"),
      },
    },
  };
}
