/**
 * What the registry's batched and cached reads must keep: the same statuses and counts as one version
 * judged at a time, the same wanted claims, the same daily recount, a public catalog that never carries one
 * viewer's review versions, and the indexes the reads were made for.
 */
import assert from "node:assert/strict";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { describe, test } from "node:test";
import type { Outcome } from "../../src/registry-api.js";
import { forgetCatalog } from "../src/catalog.js";
import { ABOUT_OP, type Facts, nextStatus, type Thresholds, thresholds } from "../src/rules.js";
import { claimsOf, type D1Database, type D1Statement, holders, recountAll, wantedClaims } from "../src/store.js";
import worker from "../src/worker.js";
import { ADMIN, d1, install, op, registry, seed, send, site, upload } from "./helpers.js";

const DAY = 86_400_000;

/** A deterministic stream of numbers in [0, 1). */
function random(seedValue: number) {
  let a = seedValue;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every SQL statement a database ran, with the values bound to it. */
function recorder(db: D1Database) {
  const seen: { sql: string; values: unknown[] }[] = [];
  const wrap = (sql: string, s: D1Statement, values: unknown[]): D1Statement => ({
    bind: (...v) => wrap(sql, s.bind(...v), v),
    first: <T>() => {
      seen.push({ sql, values });
      return s.first<T>();
    },
    all: <T>() => {
      seen.push({ sql, values });
      return s.all<T>();
    },
    run: () => {
      seen.push({ sql, values });
      return s.run();
    },
  });
  const out: D1Database = { prepare: (sql) => wrap(sql, db.prepare(sql), []), batch: (list) => db.batch(list) };
  return { db: out, seen };
}

const insertSite = (raw: DatabaseSync, name: string, at: string) =>
  raw
    .prepare(
      "INSERT INTO sites (name, domain, base_url, first_uploader, created_at, updated_at) VALUES (?, ?, ?, 'seed', ?, ?)",
    )
    .run(name, `${name}.test`, `https://${name}.test`, at, at);

function insertVersion(
  raw: DatabaseSync,
  v: { hash: string; site: string; status: string; uploader: string; at: string; heal?: number; pending?: number },
  extra: { reporters?: number; statsAt?: string | null; stale?: number } = {},
) {
  raw
    .prepare(
      `INSERT INTO versions (hash, site, op_name, sig, operation, heal, status, uploader, evidence, created_at, updated_at,
        live_since, pending, reporters, stats_at, confirmations, oks, bad)
      VALUES (?, ?, ?, 'sig', '{}', ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      v.hash,
      v.site,
      `op_${v.hash}`,
      v.heal ?? 0,
      v.status,
      v.uploader,
      v.at,
      v.at,
      v.status === "live" || v.status === "degraded" ? v.at : null,
      v.pending ?? 0,
      extra.reporters ?? 0,
      extra.statsAt ?? null,
      extra.stale ?? 0,
      extra.stale ?? 0,
      extra.stale ?? 0,
    );
}

const insertReport = (raw: DatabaseSync, hash: string, key: string, network: string, outcome: string, at: string) =>
  raw
    .prepare("INSERT INTO reports (hash, key, network, outcome, tier, ms, at) VALUES (?, ?, ?, ?, 1, 10, ?)")
    .run(hash, key, network, outcome, at);

/**
 * `n` versions on one site, in six patterns that each move (or hold) a status, with noise: old reports,
 * the uploader's own, outcomes that say nothing about the op. Every report at its own instant.
 */
function judged(raw: DatabaseSync, now: number, n: number, pending: (i: number) => number) {
  const iso = (ms: number) => new Date(ms).toISOString();
  insertSite(raw, "perf", iso(now - 60 * DAY));
  const rand = random(7);
  const hashes: string[] = [];
  let tick = 0;
  const at = (daysAgo: number) => iso(now - daysAgo * DAY - ++tick);
  for (let i = 0; i < n; i++) {
    const hash = i.toString(16).padStart(64, "0");
    hashes.push(hash);
    const pattern = i % 6;
    const status = ["candidate", "candidate", "live", "degraded", "candidate", "review"][pattern]!;
    insertVersion(raw, {
      hash,
      site: "perf",
      status,
      uploader: "up",
      at: iso(now - 50 * DAY),
      heal: pattern === 4 ? 1 : 0,
      pending: pending(i),
    });
    const rep = (key: string, network: string, outcome: string, daysAgo = rand() * 20) =>
      insertReport(raw, hash, key, network, outcome, at(daysAgo));
    if (pattern === 0) for (let k = 0; k < 3; k++) rep(`k${k}`, `n${k}`, "ok");
    if (pattern === 1) for (let k = 0; k < 2; k++) rep(`k${k}`, "n0", "ok");
    if (pattern === 2) {
      for (let k = 0; k < 5; k++) rep(`f${k}`, `n${k}`, k === 4 ? "wrong" : "fail", 1 + k / 10);
      rep("ok0", "n9", "ok", 10);
    }
    if (pattern === 3) for (let k = 0; k < 3; k++) rep(`k${k}`, `n${k}`, "ok", 0.5);
    if (pattern === 4) for (let k = 0; k < 2; k++) rep(`k${k}`, `n${k}`, "ok");
    if (pattern === 5) for (let k = 0; k < 4; k++) rep(`k${k}`, `n${k % 2}`, rand() < 0.5 ? "ok" : "fail");
    // noise every version gets
    rep("up", "nu", "ok");
    rep("old", "n7", "fail", 45);
    if (rand() < 0.5) rep("authy", "n8", "auth");
    if (rand() < 0.3) rep("wrongy", `n${Math.floor(rand() * 6)}`, "wrong");
    for (let k = 0; k < Math.floor(rand() * 6); k++)
      rep(`r${k}`, `n${Math.floor(rand() * 6)}`, ABOUT_OP[Math.floor(rand() * 3)]!);
  }
  return hashes;
}

/** The judge as it was: one version at a time, two reads and up to three writes each. */
function judgeOne(raw: DatabaseSync, t: Thresholds, at: number, v: Record<string, unknown>, force: boolean) {
  const counted = v.stats_at ? Date.parse(v.stats_at as string) : 0;
  if (!force && (v.reporters as number) >= t.statsLiveUpTo && at - counted < t.statsSeconds * 1000) {
    if (!v.pending) raw.prepare("UPDATE versions SET pending = 1 WHERE hash = ?").run(v.hash as string);
    return;
  }
  if (v.pending) raw.prepare("UPDATE versions SET pending = 0 WHERE hash = ?").run(v.hash as string);
  const since = new Date(at - t.recentDays * DAY).toISOString();
  const weekAgo = new Date(at - 7 * DAY).toISOString();
  const now = new Date(at).toISOString();
  const c = raw
    .prepare(
      `SELECT COALESCE(SUM(outcome = 'ok' AND key <> ?), 0) AS okKeys,
        COUNT(DISTINCT CASE WHEN outcome = 'ok' AND key <> ? THEN network END) AS okNetworks,
        COUNT(DISTINCT CASE WHEN outcome = 'wrong' THEN network END) AS wrongNetworks,
        COUNT(DISTINCT CASE WHEN outcome = 'ok' AND at >= ? THEN network END) AS weekOkNetworks,
        COALESCE(SUM(outcome = 'ok'), 0) AS oks,
        COALESCE(SUM(outcome IN ('fail', 'wrong')), 0) AS bad,
        COUNT(*) AS reporters
      FROM reports WHERE hash = ? AND at >= ?`,
    )
    .get(v.uploader as string, v.uploader as string, weekAgo, v.hash as string, since) as Record<string, number>;
  const latest = raw
    .prepare(
      "SELECT outcome, network FROM reports WHERE hash = ? AND at >= ? AND outcome IN (?, ?, ?) ORDER BY at DESC LIMIT ?",
    )
    .all(v.hash as string, since, ...ABOUT_OP, t.degradeWindow) as { outcome: Outcome; network: string }[];
  const failed = latest.filter((r) => r.outcome === "fail" || r.outcome === "wrong");
  const f: Facts = {
    okKeys: c.okKeys!,
    okNetworks: c.okNetworks!,
    wrongNetworks: c.wrongNetworks!,
    heal: v.heal === 1,
    latest: latest.map((r) => r.outcome),
    failedNetworks: new Set(failed.map((r) => r.network)).size,
    weekOkNetworks: c.weekOkNetworks!,
  };
  raw
    .prepare("UPDATE versions SET confirmations = ?, oks = ?, bad = ?, reporters = ?, stats_at = ? WHERE hash = ?")
    .run(c.okKeys!, c.oks!, c.bad!, c.reporters!, now, v.hash as string);
  const status = nextStatus(v.status as never, f, t);
  if (status !== v.status)
    raw
      .prepare(
        "UPDATE versions SET status = ?, updated_at = ?, live_since = CASE WHEN ? = 'live' THEN COALESCE(live_since, ?) ELSE live_since END WHERE hash = ?",
      )
      .run(status, now, status, now, v.hash as string);
}

const table = (raw: DatabaseSync) =>
  raw
    .prepare(
      "SELECT hash, status, confirmations, oks, bad, reporters, stats_at, pending, live_since, updated_at FROM versions ORDER BY hash",
    )
    .all();

const maxBound = (seen: { values: unknown[] }[]) => Math.max(0, ...seen.map((s) => s.values.length));

describe("batched recount", () => {
  test("the every-minute job judges 130 pending versions as one at a time did, in pieces D1 accepts", async () => {
    const now = Date.parse("2026-11-20T12:00:00.000Z");
    const before = registry();
    const after = registry();
    const hashes = judged(before.raw, now, 130, () => 1);
    judged(after.raw, now, 130, () => 1);
    const t = thresholds(before.env);
    const initial = new Map(table(before.raw).map((r) => [r.hash, r.status]));
    for (const v of before.raw.prepare("SELECT * FROM versions WHERE pending = 1").all())
      judgeOne(before.raw, t, now, v, true);

    const rec = recorder(after.env.DB);
    await worker.scheduled({ scheduledTime: now, cron: "* * * * *" }, { ...after.env, DB: rec.db });
    assert.deepEqual(table(after.raw), table(before.raw));
    assert.ok(maxBound(rec.seen) <= 90, `a statement bound ${maxBound(rec.seen)} values`);
    // a chunked read per piece, not per version
    const reads = rec.seen.filter((s) => /^\s*SELECT/i.test(s.sql)).length;
    assert.ok(reads < 15, `${reads} reads for ${hashes.length} versions`);

    const moved = new Set(table(before.raw).map((r) => `${initial.get(r.hash)}>${r.status}`));
    for (const m of ["candidate>live", "live>degraded", "degraded>live", "candidate>candidate", "review>review"])
      assert.ok(moved.has(m), `no ${m} among ${[...moved].join(" ")}`);
  });

  test("a report batch holds back busy versions and recounts the rest as one at a time did", async () => {
    const vars = { STATS_LIVE_UP_TO: "3", STATS_SECONDS: "600" };
    const now = Date.now();
    const recent = new Date(now - 60_000).toISOString();
    const build = () => {
      const r = registry(vars);
      const hashes = judged(r.raw, now, 50, (i) => (i % 4 === 1 ? 1 : 0));
      // a third were counted a minute ago with many reporters: held back, marked pending if not already
      const busy = r.raw.prepare("UPDATE versions SET reporters = 5, stats_at = ? WHERE hash = ?");
      for (const [i, h] of hashes.entries()) if (i % 3 === 0) busy.run(recent, h);
      return r;
    };
    const before = build();
    const after = build();
    const t = thresholds(before.env);
    const rows = before.raw.prepare("SELECT * FROM versions ORDER BY hash").all();
    const as = install();
    const res = await send(after.env, "POST", "/v1/reports", {
      as,
      body: { reports: rows.map((r, i) => ({ hash: r.hash, outcome: i % 5 === 0 ? "fail" : "ok" })) },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.accepted, 50);
    // the reference gets the very report rows the route wrote, then judges as before
    const written = after.raw.prepare("SELECT * FROM reports WHERE key = ?").all(as.key);
    assert.equal(written.length, 50);
    for (const w of written)
      insertReport(
        before.raw,
        w.hash as string,
        w.key as string,
        w.network as string,
        w.outcome as string,
        w.at as string,
      );
    const at = Date.parse(written[0]!.at as string);
    for (const v of rows) judgeOne(before.raw, t, at, v, false);
    assert.deepEqual(table(after.raw), table(before.raw));
    const pending = table(after.raw).filter((r) => r.pending === 1).length;
    assert.ok(pending > 0 && pending < 50, `${pending} pending`);
    // the key and the call counts were written in the same batch
    assert.equal(after.raw.prepare("SELECT reports FROM keys WHERE key = ?").get(as.key)?.reports, 50);
  });

  test("a transient recount failure restores pending on queued versions", async () => {
    const now = Date.parse("2026-11-20T12:00:00.000Z");
    const iso = new Date(now - DAY).toISOString();
    const { env, raw } = registry();
    insertSite(raw, "perf", iso);
    for (const h of ["h1", "h2", "h3"]) {
      insertVersion(raw, { hash: h, site: "perf", status: "live", uploader: "u", at: iso, pending: 1 });
      insertReport(raw, h, "k1", "n1", "ok", iso);
    }
    const failingDb: D1Database = {
      prepare(sql) {
        const s = env.DB.prepare(sql);
        if (!sql.includes("FROM reports")) return s;
        const fail: D1Statement = {
          bind: () => fail,
          first: async () => {
            throw new Error("transient D1 read error");
          },
          all: async () => {
            throw new Error("transient D1 read error");
          },
          run: async () => s.run(),
        };
        return fail;
      },
      batch: (list) => env.DB.batch(list),
    };
    await assert.rejects(
      () => worker.scheduled({ scheduledTime: now, cron: "* * * * *" }, { ...env, DB: failingDb }),
      /transient D1 read error/,
    );
    const pending = raw.prepare("SELECT hash FROM versions WHERE pending = 1 ORDER BY hash").all();
    assert.deepEqual(
      pending.map((r) => r.hash),
      ["h1", "h2", "h3"],
    );
  });
});

describe("daily recount", () => {
  test("one pass over recent reports counts every version as the correlated subqueries did", async () => {
    const now = Date.parse("2026-11-20T03:17:00.000Z");
    const since = new Date(now - 30 * DAY).toISOString();
    const at = new Date(now).toISOString();
    const build = () => {
      const { db, raw } = d1();
      insertSite(raw, "perf", since);
      const rand = random(11);
      const statuses = ["live", "candidate", "degraded", "review", "archived", "blocked"];
      for (let i = 0; i < 200; i++) {
        const hash = `v${i}`;
        // some carry counts no report backs any more, some already hold the right ones
        insertVersion(
          raw,
          { hash, site: "perf", status: statuses[i % 6]!, uploader: i % 7 === 0 ? "k1" : "up", at: since },
          { stale: i % 3 === 0 ? 4 : 0, statsAt: "2026-01-01T00:00:00.000Z" },
        );
        for (let k = 0; k < Math.floor(rand() * 8); k++)
          insertReport(
            raw,
            hash,
            `k${k}`,
            `n${k % 3}`,
            ["ok", "fail", "wrong", "auth", "ok"][Math.floor(rand() * 5)]!,
            new Date(now - rand() * 50 * DAY).toISOString(),
          );
      }
      return { db, raw };
    };
    const before = build();
    const after = build();
    before.raw
      .prepare(
        `UPDATE versions SET
          confirmations = (SELECT COUNT(*) FROM reports r WHERE r.hash = versions.hash AND r.at >= ? AND r.outcome = 'ok' AND r.key <> versions.uploader),
          oks = (SELECT COUNT(*) FROM reports r WHERE r.hash = versions.hash AND r.at >= ? AND r.outcome = 'ok'),
          bad = (SELECT COUNT(*) FROM reports r WHERE r.hash = versions.hash AND r.at >= ? AND r.outcome IN ('fail', 'wrong')),
          reporters = (SELECT COUNT(*) FROM reports r WHERE r.hash = versions.hash AND r.at >= ?),
          stats_at = ?`,
      )
      .run(since, since, since, since, at);
    const was = after.raw.prepare("SELECT hash, confirmations, oks, bad, reporters FROM versions ORDER BY hash").all();
    const changed = (await recountAll(after.db, since, at)).meta.changes;
    const counts = (raw: DatabaseSync) =>
      raw.prepare("SELECT hash, status, confirmations, oks, bad, reporters FROM versions ORDER BY hash").all();
    assert.deepEqual(counts(after.raw), counts(before.raw));
    const now2 = counts(after.raw);
    const differ = now2.filter(
      (r, i) => JSON.stringify({ ...r, status: undefined }) !== JSON.stringify({ ...was[i], status: undefined }),
    );
    assert.equal(changed, differ.length);
    assert.ok(changed > 0 && changed < 200, `${changed} rows written`);
    // only a row whose counts changed is stamped
    const stamped = after.raw.prepare("SELECT COUNT(*) AS n FROM versions WHERE stats_at = ?").get(at);
    assert.equal(stamped?.n, changed);
  });
});

describe("wanted claims", () => {
  test("one grouped query answers what the per-fingerprint loop did, in the key's order", async () => {
    const { db, raw } = d1();
    const rand = random(3);
    const keys = Array.from({ length: 12 }, (_, i) => `key${i}`);
    const now = new Date().toISOString();
    insertSite(raw, "perf", now);
    const put = raw.prepare(
      "INSERT OR IGNORE INTO claims (fingerprint, site, key, network, name_hash, at) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (let i = 0; i < 400; i++) {
      const fp = `fp${Math.floor(rand() * 40)}`;
      put.run(
        fp,
        `site${fp.length}`,
        keys[Math.floor(rand() * keys.length)]!,
        `net${Math.floor(rand() * 5)}`,
        `name${Math.floor(rand() * 2)}`,
        now,
      );
    }
    // some fingerprints are answered already
    for (const fp of ["fp1", "fp7", "fp20"])
      insertVersion(raw, { hash: `answer-${fp}`, site: "perf", status: "candidate", uploader: "x", at: now });
    raw.prepare("UPDATE versions SET claim = substr(hash, 8) WHERE hash LIKE 'answer-%'").run();

    const loop = async (key: string, k: number) => {
      const mine = raw
        .prepare(
          "SELECT c.fingerprint, c.site, c.name_hash FROM claims c WHERE c.key = ? AND NOT EXISTS (SELECT 1 FROM versions v WHERE v.claim = c.fingerprint)",
        )
        .all(key) as { fingerprint: string; site: string; name_hash: string }[];
      const out = [];
      for (const r of mine) {
        const all = await claimsOf(db, r.fingerprint);
        if (holders(all) >= k)
          out.push({
            site: r.site,
            fingerprint: r.fingerprint,
            named: holders(all.filter((x) => x.name_hash === r.name_hash)) >= k,
          });
      }
      return out;
    };
    let wanted = 0;
    let named = 0;
    for (const key of keys)
      for (const k of [1, 2, 3, 4]) {
        const got = await wantedClaims(db, key, k);
        assert.deepEqual(got, await loop(key, k), `${key} k=${k}`);
        wanted += got.length;
        named += got.filter((g) => g.named).length;
      }
    assert.ok(wanted > 0 && named > 0 && named < wanted, `${wanted} wanted, ${named} named`);
  });
});

describe("the isolate's catalog", () => {
  const books = site;
  const author = op({
    name: "getAuthor",
    description: "An author's books",
    request: { method: "GET", url: "https://www.example.com/api/author?id=1", headers: {} },
    slots: [{ param: "id", at: ["query:id"] }],
    trigger: { url: "https://www.example.com/author?id={id}" },
    match: { host: "www.example.com", path: "/api/author" },
    params: [{ name: "id", type: "string", required: true, example: "1" }],
  });
  const names = (body: { matches: { operations: { name: string; status: string }[] }[] }) =>
    body.matches.flatMap((m) => m.operations.map((o) => `${o.name}:${o.status}`)).sort();

  test("public reads are served from it; writes drop it at once; a viewer's review versions reach that viewer only", async () => {
    const { env: plain, raw } = registry();
    const rec = recorder(plain.DB);
    // every request goes through one binding, as a Worker's do: the isolate's catalog is held by binding
    const env = { ...plain, DB: rec.db };
    assert.equal((await seed(env, { site: books, operations: [op()] })).status, 200);
    const first = await send(env, "GET", "/v1/search?q=books");
    assert.deepEqual(names(first.body), ["searchBooks:live"]);
    const mark = rec.seen.length;
    await send(env, "GET", "/v1/search?q=books");
    await send(env, "GET", "/v1/index");
    await send(env, "GET", "/v1/sites/example-com");
    assert.deepEqual(
      rec.seen.slice(mark).filter((s) => /FROM versions|FROM sites|FROM aliases/.test(s.sql)),
      [],
      "a warm catalog reads no versions, sites or aliases",
    );

    const a = install();
    const b = install();
    const up = await send(env, "POST", "/v1/versions", { as: a, body: upload({ site: books, operation: author }) });
    assert.equal(up.body.status, "review");
    const signedBy = async (who: typeof a) => names((await send(env, "GET", "/v1/search?q=books", { as: who })).body);
    assert.deepEqual(await signedBy(a), ["getAuthor:review", "searchBooks:live"]);
    assert.deepEqual(await signedBy(b), ["searchBooks:live"]);
    // after the uploader's own read, the public catalog still holds none of it
    assert.deepEqual(names((await send(env, "GET", "/v1/search?q=books")).body), ["searchBooks:live"]);
    const own = await send(env, "GET", "/v1/sites/example-com", { as: a });
    assert.deepEqual(
      own.body.operations.map((o: { operation: { name: string } }) => o.operation.name),
      ["getAuthor", "searchBooks"],
    );
    const theirs = await send(env, "GET", "/v1/sites/example-com", { as: b });
    assert.equal(theirs.body.operations.length, 1);

    // a maintainer's decision is served on the next read in this isolate, warm catalog or not
    const promote = await send(env, "POST", `/v1/admin/versions/${up.body.hash}`, {
      body: { status: "candidate" },
      headers: { authorization: `Bearer ${ADMIN}` },
    });
    assert.equal(promote.status, 200);
    assert.deepEqual(names((await send(env, "GET", "/v1/search?q=books")).body), [
      "getAuthor:candidate",
      "searchBooks:live",
    ]);
    const live = raw.prepare("SELECT hash FROM versions WHERE op_name = 'searchBooks'").get() as { hash: string };
    await send(env, "POST", `/v1/admin/versions/${live.hash}`, {
      body: { status: "blocked" },
      headers: { authorization: `Bearer ${ADMIN}` },
    });
    // no live op left: the site is found only by its domain
    assert.deepEqual((await send(env, "GET", "/v1/search?q=books")).body.matches, []);
    assert.deepEqual(names((await send(env, "GET", "/v1/search?q=example.com")).body), ["getAuthor:candidate"]);

    // a write that bypasses the routes is not seen until the catalog is dropped
    raw.prepare("UPDATE versions SET status = 'live' WHERE hash = ?").run(live.hash);
    assert.deepEqual((await send(env, "GET", "/v1/search?q=books")).body.matches, []);
    forgetCatalog(env.DB);
    assert.equal((await send(env, "GET", "/v1/search?q=books")).body.matches.length, 1);
  });

  test("a domain nobody shared is still counted and answered no-store with a warm catalog", async () => {
    const { env, raw } = registry();
    await seed(env, { site: books, operations: [op()] });
    await send(env, "GET", "/v1/search?q=books");
    const miss = await send(env, "GET", "/v1/search?q=nobody-shared-this.com");
    assert.equal(miss.status, 200);
    assert.equal(miss.headers.get("cache-control"), "no-store");
    assert.deepEqual(
      raw
        .prepare("SELECT domain FROM demand")
        .all()
        .map((r) => r.domain),
      ["nobody-shared-this.com"],
    );
  });

  test("a report that promotes a candidate is served at once", async () => {
    const { env } = registry();
    const uploader = install();
    const fresh = {
      ...books,
      name: "fresh-books-com",
      domain: "fresh-books.com",
      baseUrl: "https://www.fresh-books.com",
    };
    const freshOp = op({
      request: { method: "GET", url: "https://www.fresh-books.com/api/search?q=dune", headers: {} },
      trigger: { url: "https://www.fresh-books.com/search?q={q}" },
      match: { host: "www.fresh-books.com", path: "/api/search" },
    });
    const up = await send(env, "POST", "/v1/versions", {
      as: uploader,
      body: upload({ site: fresh, operation: freshOp }),
    });
    assert.equal(up.body.status, "candidate");
    const status = async () =>
      (await send(env, "GET", "/v1/search?q=fresh-books.com")).body.matches[0]?.operations[0]?.status;
    assert.equal(await status(), "candidate");
    for (const [i, ip] of ["198.51.100.7", "192.0.2.44"].entries()) {
      const r = await send(env, "POST", "/v1/reports", {
        as: install(),
        ip,
        asn: 64500 + i,
        body: { reports: [{ hash: up.body.hash, outcome: "ok" }] },
      });
      assert.equal(r.status, 200);
    }
    assert.equal(await status(), "live");
  });

  test("edge max-age never outlives the isolate snapshot and skips caching past expiry", async () => {
    const { env, raw } = registry();
    await seed(env, { site: books, operations: [op()] });
    const store = new Map<string, { res: Response; expiresAt: number }>();
    let fakeNow = 1_765_000_000_000;
    const g = globalThis as { caches?: unknown };
    const prevCaches = g.caches;
    const origNow = Date.now;
    Date.now = () => fakeNow;
    g.caches = {
      default: {
        async match(req: Request) {
          const hit = store.get(req.url);
          if (!hit) return undefined;
          if (fakeNow >= hit.expiresAt) {
            store.delete(req.url);
            return undefined;
          }
          return hit.res.clone();
        },
        async put(req: Request, res: Response) {
          const cc = res.headers.get("cache-control") ?? "";
          const m = /max-age=(\d+)/.exec(cc);
          const sec = m ? Number(m[1]) : 0;
          if (sec > 0) store.set(req.url, { res: res.clone(), expiresAt: fakeNow + sec * 1000 });
        },
      },
    };
    try {
      const hit = await send(env, "GET", "/v1/index");
      assert.equal(hit.status, 200);
      assert.equal(hit.headers.get("cache-control"), "public, max-age=60");

      fakeNow += 1000;
      raw.prepare("UPDATE versions SET status = 'blocked' WHERE site = ?").run(books.name);

      fakeNow += 58_000;
      const near = await send(env, "GET", "/v1/sites/example-com");
      assert.equal(near.status, 200);
      assert.equal(near.headers.get("cache-control"), "public, max-age=1");

      fakeNow += 500;
      const lastHalf = await send(env, "GET", "/v1/search?q=books");
      assert.equal(lastHalf.status, 200);
      assert.equal(lastHalf.headers.get("cache-control"), "no-store");
      assert.equal(store.has("https://registry.test/v1/search?q=books"), false);

      fakeNow += 50_000;
      const expired = await send(env, "GET", "/v1/sites/example-com");
      assert.equal(expired.status, 404);
    } finally {
      Date.now = origNow;
      if (prevCaches === undefined) delete g.caches;
      else g.caches = prevCaches;
    }
  });

  test("parsed-cache eviction does not silently drop valid winning operations from catalog", async () => {
    const { env, raw } = registry();
    const aaa = { ...books, name: "aaa-books" };
    assert.equal((await seed(env, { site: aaa, operations: [op(), author] })).status, 200);

    const now = "2026-01-01T00:00:00.000Z";
    const padJson = JSON.stringify(op());
    raw.exec("BEGIN");
    insertSite(raw, "zzz-pad", now);
    const ins = raw.prepare(
      `INSERT INTO versions (hash, site, op_name, sig, operation, heal, status, uploader, evidence, created_at, updated_at,
        live_since, pending, reporters, stats_at, confirmations, oks, bad)
      VALUES (?, 'zzz-pad', ?, ?, ?, 0, 'live', 'u', '{}', ?, ?, ?, 0, 1, NULL, 1, 1, 0)`,
    );
    for (let i = 0; i < 20_005; i++)
      ins.run(`pad-hash-${i}`, `p_${i}`, `GET:zzz-pad.test:/${i}`, padJson, now, now, now);
    raw.exec("COMMIT");
    forgetCatalog(env.DB);

    const got = await send(env, "GET", "/v1/sites/aaa-books");
    assert.equal(got.status, 200);
    assert.deepEqual(got.body.operations.map((o: { operation: { name: string } }) => o.operation.name).sort(), [
      "getAuthor",
      "searchBooks",
    ]);
  });

  test("search checks catalog freshness after rate-limiter waits", async () => {
    const { env, raw } = registry();
    await seed(env, { site: books, operations: [op()] });
    let fakeNow = 1_765_000_000_000;
    const origNow = Date.now;
    Date.now = () => fakeNow;
    try {
      await send(env, "GET", "/v1/index");
      raw.prepare("UPDATE versions SET status = 'blocked' WHERE site = ?").run(books.name);
      fakeNow += 59_000;
      const slowLimiter = {
        async limit() {
          fakeNow += 2000;
          return { success: true };
        },
      };
      const got = await send({ ...env, SEARCH_LIMITER: slowLimiter }, "GET", "/v1/search?q=books");
      assert.equal(got.status, 200);
      assert.deepEqual(got.body.matches, []);
    } finally {
      Date.now = origNow;
    }
  });
});

describe("indexes", () => {
  test("the reads use the indexes made for them", async () => {
    const { env, raw } = registry();
    const rec = recorder(env.DB);
    const watched = { ...env, DB: rec.db };
    await seed(env, { site, operations: [op()] });
    const a = install();
    await send(watched, "GET", "/v1/search?q=books", { as: a });
    await send(watched, "GET", "/v1/stats");
    await send(watched, "GET", "/v1/claims", { as: a });
    const plans = rec.seen.flatMap((s) =>
      (raw.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).all(...(s.values as SQLInputValue[])) as { detail: string }[]).map(
        (p) => p.detail,
      ),
    );
    for (const index of [
      "versions_claim",
      "versions_created_uploader_status",
      "claims_at_key",
      "interface_reports_at_key",
      "versions_review_uploader",
    ])
      assert.ok(
        plans.some((p) => p.includes(index)),
        `no plan uses ${index}`,
      );
    assert.ok(maxBound(rec.seen) <= 90);
  });
});
