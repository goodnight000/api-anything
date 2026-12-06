/** What the registry serves: each site with the best version of each of its ops, and search over them. */
import type {
  FoundOp,
  RelatedSite,
  SearchMatch,
  ServedOp,
  ServedSite,
  SiteContext,
  Status,
} from "../../src/registry-api.js";
import {
  domainOf,
  type IndexEntry,
  indexEntry,
  matchQuery,
  operationMatch,
  prepareQuery,
  relatedDomain,
  summarize,
} from "../../src/search.js";
import type { Operation, Site } from "../../src/spec.js";
import { LIMITS } from "../../src/vet.js";
import { byRank, type Rankable, successRate } from "./rules.js";
import {
  aliasesBySite,
  allSites,
  context,
  type D1Database,
  getSite,
  operationsIn,
  ownReview,
  type RankRow,
  type SiteRow,
  servedRows,
} from "./store.js";

/** How long a public read may be served from a cache: the edge's, and the isolate's catalog below. */
export const CACHE_SECONDS = 60;

/** A version as ranked; its stored operation is read only when the version wins its op name. */
type Ranked = RankRow & { operation?: string };

/** A version's operation, parsed once, and its size in the spec a pull writes. */
interface Parsed {
  operation: Operation;
  bytes: number;
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) freeze(v);
  }
  return value;
}

// by version hash, for the isolate's life: a version never changes, and every read would otherwise parse
// and write out every op it serves
const parsed = new Map<string, Parsed>();
const MAX_PARSED = 20_000;

/**
 * The version's operation, frozen (it is shared by every read in the isolate), and its size in the spec a
 * pull writes (src/registry.ts `pull`): inside `operations`, indented, with the version it records. With the
 * longest status, so the size holds whatever its status becomes.
 */
function parse(hash: string, json: string): Parsed {
  let p = parsed.get(hash);
  if (!p) {
    const operation = freeze(JSON.parse(json) as Operation);
    const version = { hash, status: "candidate" };
    p = { operation, bytes: bytes(JSON.stringify({ operations: [{ ...operation, version }] }, null, 2)) };
    if (parsed.size >= MAX_PARSED) parsed.clear();
    parsed.set(hash, p);
  }
  return p;
}

const parsedOf = (r: Ranked): Parsed | undefined =>
  parsed.get(r.hash) ?? (r.operation !== undefined ? parse(r.hash, r.operation) : undefined);

/** Reads and parses any operations of `rows` not already held, keeping all winners for this request. */
async function resolveParsed(db: D1Database, rows: Ranked[]): Promise<Map<string, Parsed>> {
  const out = new Map<string, Parsed>();
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const p = parsed.get(r.hash) ?? (r.operation !== undefined ? parse(r.hash, r.operation) : undefined);
    if (p) out.set(r.hash, p);
    else if (!seen.has(r.hash)) {
      seen.add(r.hash);
      missing.push(r.hash);
    }
  }
  if (missing.length) {
    for (const r of await operationsIn(db, missing)) out.set(r.hash, parse(r.hash, r.operation));
  }
  return out;
}

const servedOp = (r: Ranked, operation: Operation): ServedOp => {
  const rate = successRate(r.oks, r.bad);
  return {
    hash: r.hash,
    status: r.status,
    confirmations: r.confirmations,
    ...(rate !== undefined ? { successRate: rate } : {}),
    ...(r.last_ok_at ? { lastOkAt: r.last_ok_at } : {}),
    registry: {
      hash: r.hash,
      status: r.status,
      confirmations: r.confirmations,
      ...(rate !== undefined ? { successRate: rate } : {}),
      ...(r.last_ok_at ? { lastOkAt: r.last_ok_at } : {}),
    },
    operation,
  };
};

/** What a pull's spec holds of a site besides its ops, written out (its aliases included). */
const contextBytes = ({ domain: _, notes: __, ...site }: SiteContext) =>
  bytes(JSON.stringify({ ...site, operations: [] }, null, 2));

// a viewer's own review version is admitted after everything served to all
const KEEP: Partial<Record<Status, number>> = { live: 0, degraded: 1, candidate: 2, review: 3 };

/** The best version of each op name, on the row's own columns. */
function winners(rows: Ranked[]): Ranked[] {
  const groups = new Map<string, { row: Ranked; rank: Rankable }>();
  for (const r of rows) {
    const rate = successRate(r.oks, r.bad);
    const rank: Rankable = {
      status: r.status,
      confirmations: r.confirmations,
      createdAt: r.created_at,
      ...(rate !== undefined ? { successRate: rate } : {}),
      ...(r.live_since ? { liveSince: r.live_since } : {}),
    };
    const held = groups.get(r.op_name);
    if (!held || byRank(rank, held.rank) < 0) groups.set(r.op_name, { row: r, rank });
  }
  return [...groups.values()].map((g) => g.row);
}

/** Of the winners, as many as a pull accepts, live first, then the oldest; by op name. */
function kept(best: Ranked[], overhead: number, loaded?: Map<string, Parsed>): ServedOp[] {
  const oldest = best
    .flatMap((row) => {
      const p = loaded ? loaded.get(row.hash) : parsedOf(row);
      // none when the version was deleted between the two reads
      return p ? [{ op: servedOp(row, p.operation), n: p.bytes, createdAt: row.created_at }] : [];
    })
    .sort(
      (a, b) =>
        (KEEP[a.op.status] ?? 9) - (KEEP[b.op.status] ?? 9) ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.op.hash.localeCompare(b.op.hash),
    );
  const out: ServedOp[] = [];
  let size = overhead;
  for (const { op, n } of oldest) {
    if (out.length >= LIMITS.operations) break;
    if (size + n > LIMITS.file) continue;
    out.push(op);
    size += n;
  }
  return out.sort((a, b) => a.operation.name.localeCompare(b.operation.name));
}

/**
 * One version per op: the best of those with its name. Not by match signature alone, as docs/REGISTRY.md
 * has it: real specs hold distinct ops on one endpoint (goodreads getBook and getWorkId, google-flights
 * search and top), and a site must never serve two ops of one name.
 *
 * Only as many as a pull accepts (vet.ts LIMITS.operations, and LIMITS.file with `overhead`, the size of the
 * site's own context): an upload is vetted alone, so without this a few added ops make every client refuse
 * the whole site. Live first, then the oldest, so an op under a new name never pushes out one served before it.
 * Each row carries its `operation` unless the isolate parsed it already.
 */
export function bestPerOp(rows: Ranked[], overhead = 0): ServedOp[] {
  const best = winners(rows);
  const local = new Map<string, Parsed>();
  for (const r of best) {
    const p = parsedOf(r);
    if (p) local.set(r.hash, p);
  }
  return kept(best, overhead, local);
}

const bySiteOf = (rows: Ranked[]) => {
  const out = new Map<string, Ranked[]>();
  for (const r of rows) {
    const held = out.get(r.site);
    if (held) held.push(r);
    else out.set(r.site, [r]);
  }
  return out;
};

/** The sites of `sites` with something to serve from `bySite`, in the order given. */
async function serve(
  db: D1Database,
  sites: SiteRow[],
  aliases: Map<string, string[]>,
  bySite: Map<string, Ranked[]>,
): Promise<ServedSite[]> {
  const plans = sites.map((s) => {
    const known = aliases.get(s.name);
    const site = { ...context(s), ...(known ? { aliases: known } : {}) };
    return { site, best: winners(bySite.get(s.name) ?? []) };
  });
  const loaded = await resolveParsed(
    db,
    plans.flatMap((p) => p.best),
  );
  return plans.flatMap(({ site, best }) => {
    const operations = kept(best, contextBytes(site), loaded);
    // none when every version it has is over the size alone
    return operations.length ? [{ ...site, operations }] : [];
  });
}

/** The catalog every unsigned caller is served, with what a signed read ranks its own versions against. */
interface Public {
  /** when its reads began */
  at: number;
  sites: SiteRow[];
  siteByName: Map<string, SiteRow>;
  aliases: Map<string, string[]>;
  bySite: Map<string, Ranked[]>;
  served: readonly ServedSite[];
  servedByName: Map<string, ServedSite>;
}

/** Each database's public catalog in this isolate; `gen` counts the writes that made a held one stale. */
const held = new WeakMap<D1Database, { gen: number; data?: Public }>();

function stateOf(db: D1Database) {
  let s = held.get(db);
  if (!s) {
    s = { gen: 0 };
    held.set(db, s);
  }
  return s;
}

/** Drops the isolate's catalog of `db`: every write that can change what is served calls it. */
export function forgetCatalog(db: D1Database) {
  const s = stateOf(db);
  s.gen++;
  s.data = undefined;
}

async function loadPublic(db: D1Database, at: number): Promise<Public> {
  const [rows, sites, aliases] = await Promise.all([servedRows(db), allSites(db), aliasesBySite(db)]);
  const bySite = bySiteOf(rows);
  const served = freeze(await serve(db, sites, aliases, bySite));
  return {
    at,
    sites,
    siteByName: new Map(sites.map((s) => [s.name, s])),
    aliases,
    bySite,
    served,
    servedByName: new Map(served.map((s) => [s.name, s])),
  };
}

/**
 * The public catalog, read again once it is CACHE_SECONDS old or a write in this isolate dropped it. Never
 * shared with a load in flight: a Worker's request may not wait on another's I/O. A load a write overtook
 * is served to its own request only.
 */
async function publicCatalog(db: D1Database, now: number): Promise<Public> {
  const s = stateOf(db);
  if (s.data && s.data.at <= now && now - s.data.at < CACHE_SECONDS * 1000) return s.data;
  const gen = s.gen;
  const data = await loadPublic(db, now);
  if (s.gen === gen) s.data = data;
  return data;
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Remaining whole seconds before the isolate's public catalog expires, bounded by CACHE_SECONDS. */
export function catalogTtlSeconds(db: D1Database, now = Date.now()): number {
  const data = held.get(db)?.data;
  if (!data || data.at > now || now - data.at >= CACHE_SECONDS * 1000) return CACHE_SECONDS;
  return Math.floor((CACHE_SECONDS * 1000 - (now - data.at)) / 1000);
}

/**
 * The sites with something to serve this viewer, by name; `name` narrows to one. Everything served to all
 * comes from the isolate's public catalog; a signed read adds its own review versions, read on their own
 * and ranked with the public ones of their sites, so nothing of one viewer's ever reaches another.
 */
export async function catalog(db: D1Database, viewer?: string, name?: string, now = Date.now()): Promise<ServedSite[]> {
  const [pub, own] = await Promise.all([publicCatalog(db, now), viewer ? ownReview(db, viewer, name) : []]);
  if (!own.length) {
    if (name === undefined) return [...pub.served];
    const one = pub.servedByName.get(name);
    return one ? [one] : [];
  }
  const mine = bySiteOf(own);
  // a site made since the public catalog was read
  const fresh = await Promise.all(
    [...mine.keys()]
      .filter((n) => !pub.siteByName.has(n))
      .map(async (n) => ({ row: await getSite(db, n), aliases: await aliasesBySite(db, n) })),
  );
  const rows = [...mine.keys()].flatMap((n) => {
    const row = pub.siteByName.get(n) ?? fresh.find((f) => f.row?.name === n)?.row;
    return row ? [row] : [];
  });
  const aliases = new Map(pub.aliases);
  for (const f of fresh) for (const [n, list] of f.aliases) aliases.set(n, list);
  const redone = await serve(
    db,
    rows,
    aliases,
    new Map([...mine].map(([n, list]) => [n, [...(pub.bySite.get(n) ?? []), ...list]])),
  );
  const out = new Map<string, ServedSite>();
  for (const s of pub.served) if (name === undefined || s.name === name) out.set(s.name, s);
  for (const n of mine.keys()) out.delete(n);
  for (const s of redone) out.set(s.name, s);
  return [...out.values()].sort((a, b) => byName(a.name, b.name));
}
const asSite = (s: ServedSite): Site => ({
  name: s.name,
  baseUrl: s.baseUrl,
  ...(s.displayName ? { displayName: s.displayName } : {}),
  ...(s.description ? { description: s.description } : {}),
  ...(s.aliases?.length ? { aliases: s.aliases } : {}),
  operations: s.operations.map((o) => o.operation),
});

// by object: a site the isolate's catalog holds is the same object on every read
const entries = new WeakMap<ServedSite, IndexEntry>();
const summaries = new WeakMap<Operation, ReturnType<typeof summarize>>();

/** The site as an index entry; its sha256 is over its served versions, so it changes when one does. */
export function entryOf(s: ServedSite): IndexEntry {
  let e = entries.get(s);
  if (!e) {
    e = indexEntry(asSite(s), s.operations.map((o) => o.hash).join("\n"));
    entries.set(s, e);
  }
  return e;
}

function summaryOf(op: Operation) {
  let s = summaries.get(op);
  if (!s) {
    s = summarize(op);
    summaries.set(op, s);
  }
  return s;
}

const foundOp = (o: ServedOp, signature: string): FoundOp => ({
  name: o.operation.name,
  signature,
  ...(o.operation.description ? { description: o.operation.description } : {}),
  status: o.status,
  confirmations: o.confirmations,
  ...(o.successRate !== undefined ? { successRate: o.successRate } : {}),
  ...(o.lastOkAt ? { lastOkAt: o.lastOkAt } : {}),
  ...(o.registry ? { registry: o.registry } : {}),
  ...(o.operation.learnedLoggedIn ? { login: true as const } : {}),
  params: o.operation.params.map((p) => ({
    name: p.name,
    type: p.type,
    required: p.required,
    ...(p.description ? { description: p.description } : {}),
    ...(p.hint ? { hint: p.hint } : {}),
    ...(p.example !== undefined ? { example: p.example } : {}),
  })),
});

/** A site some other install confirmed: it has a live op. Only these are listed and found by words. */
export const confirmed = (s: ServedSite) => s.operations.some((o) => o.status === "live");

/**
 * The sites that answer a query, best first, cut as the client's search cuts (src/registry.ts `search`).
 * Anyone can upload a site that says it is Amazon, so a site with no live op is found only by a domain or
 * URL query naming its own domain, and a confirmed site always ranks above it.
 */
export function search(sites: readonly ServedSite[], query: string, limit: number): SearchMatch[] {
  const q = prepareQuery(query);
  const byDomain = q.domain !== undefined;
  const scored = sites
    .flatMap((s) => {
      const live = confirmed(s);
      return byDomain || live ? [{ s, live, ...matchQuery(entryOf(s), q) }] : [];
    })
    .sort((a, b) => Number(b.live) - Number(a.live) || b.score - a.score || a.s.name.localeCompare(b.s.name));
  // a site far behind the best answer matched a stray word
  const best = Math.max(0, ...scored.map((x) => x.score));
  return scored
    .filter(({ score }) => score > 0 && score * 3 >= best)
    .slice(0, limit)
    .map(({ s, matched, unmatched }) => ({
      name: s.name,
      domain: s.domain,
      ...(s.displayName ? { displayName: s.displayName } : {}),
      ...(s.description ? { description: s.description } : {}),
      ...(s.aliases?.length ? { aliases: s.aliases } : {}),
      matched,
      unmatched,
      operations: s.operations.map((o) => {
        const signature = summaryOf(o.operation).op;
        return {
          ...foundOp(o, signature),
          ...operationMatch({ op: signature, description: o.operation.description }, q),
        };
      }),
    }));
}
const MAX_RELATED = 3;

/**
 * Beside a domain search that matched nothing: confirmed sites of another region, whose domain or alias
 * differs from the asked one only in the public suffix. Confirmed only: anyone may upload a site on
 * paypal.co, and a hint is read as a pointer.
 */
export function related(sites: ServedSite[], query: string): RelatedSite[] {
  const asked = domainOf(query);
  if (!asked) return [];
  return sites
    .filter(confirmed)
    .flatMap((s) => {
      const domain = [s.domain, ...(s.aliases ?? [])].find((d) => relatedDomain(asked, d));
      return domain
        ? [
            {
              name: s.name,
              domain,
              ...(s.displayName ? { displayName: s.displayName } : {}),
              note: `another region's site: it does not cover ${asked}`,
            },
          ]
        : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_RELATED);
}
