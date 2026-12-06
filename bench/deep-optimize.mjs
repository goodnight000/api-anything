// Unified benchmark suite for the deep-optimize campaign across engine, runtime, storage, interfaces, and registry.
// Usage:
//   node --import tsx bench/deep-optimize.mjs [--repo .] [--suite all|engine|runtime|storage|interfaces|registry] [--samples 5] [--revision sha] [--out file.json]
//   node --import tsx bench/deep-optimize.mjs --compare base.json cand.json
//   node --import tsx bench/deep-optimize.mjs --compare-rounds b1.json,b2.json,b3.json c1.json,c2.json,c3.json

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const SUITES = ["engine", "runtime", "storage", "interfaces", "registry"];
const FIXED_NOW = Date.UTC(2026, 11, 6, 10, 0, 0);

const { values } = parseArgs({
  options: {
    repo: { type: "string", default: "." },
    suite: { type: "string", default: "all" },
    samples: { type: "string", default: "5" },
    revision: { type: "string" },
    only: { type: "string" },
    out: { type: "string" },
    compare: { type: "string", multiple: true },
    "compare-rounds": { type: "string", multiple: true },
  },
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const round = (n, places = 3) => Math.round(n * 10 ** places) / 10 ** places;
const geomean = (ratios) => (ratios.length ? Math.exp(ratios.reduce((a, b) => a + Math.log(b), 0) / ratios.length) : 1);

function compareReports(baseList, candList) {
  const byName = (list) => {
    const map = new Map();
    for (const run of list) {
      for (const r of run.results) {
        let entry = map.get(r.name);
        if (!entry) {
          entry = { suite: r.suite, digests: new Set(), medians: [], d1: [] };
          map.set(r.name, entry);
        }
        entry.digests.add(r.digest);
        entry.medians.push(r.medianMs);
        if (r.d1) entry.d1.push(r.d1);
      }
    }
    return map;
  };
  const baseMap = byName(baseList);
  const candMap = byName(candList);
  const candSuites = new Set([...candMap.values()].map((x) => x.suite));
  const rows = [];
  const mismatches = [];
  for (const [name, b] of baseMap) {
    const c = candMap.get(name);
    if (!c) {
      if (!candSuites.has(b.suite)) continue;
      throw new Error(`Missing workload in candidate: ${name}`);
    }
    if (b.digests.size !== 1 || c.digests.size !== 1 || [...b.digests][0] !== [...c.digests][0]) {
      mismatches.push({ name, baseDigests: [...b.digests], candDigests: [...c.digests] });
    }
    const baseMs = median(b.medians);
    const candMs = median(c.medians);
    const speedup = baseMs / Math.max(candMs, 1e-6);
    const baseD1 = b.d1.length ? b.d1[Math.floor(b.d1.length / 2)] : undefined;
    const candD1 = c.d1.length ? c.d1[Math.floor(c.d1.length / 2)] : undefined;
    rows.push({
      name,
      suite: b.suite,
      baseMs: round(baseMs),
      candMs: round(candMs),
      speedup: round(speedup, 3),
      parity: b.digests.size === 1 && c.digests.size === 1 && [...b.digests][0] === [...c.digests][0],
      ...(baseD1 && candD1 ? { baseD1, candD1 } : {}),
    });
  }
  assert.ok(rows.length > 0, "No overlapping workloads between baseline and candidate");
  const suites = {};
  for (const s of SUITES) {
    const sub = rows.filter((r) => r.suite === s);
    if (sub.length) suites[s] = round(geomean(sub.map((r) => r.speedup)), 3);
  }
  const overall = round(geomean(rows.map((r) => r.speedup)), 3);
  const flatOrRegressed = rows.filter((r) => r.speedup < 1.05);
  const out = {
    baselineRevisions: [...new Set(baseList.map((r) => r.revision))],
    candidateRevisions: [...new Set(candList.map((r) => r.revision))],
    overallGeomeanSpeedup: overall,
    suiteGeomeanSpeedups: suites,
    mismatches,
    flatOrRegressed,
    rows,
  };
  console.log(JSON.stringify(out, null, 2));
  if (mismatches.length) {
    console.error(`PARITY FAILURE: ${mismatches.length} workload digest mismatch(es)`);
    process.exitCode = 1;
  }
}

if (values.compare?.length || values["compare-rounds"]?.length) {
  if (values["compare-rounds"]?.length) {
    assert.equal(values["compare-rounds"].length, 2, "--compare-rounds takes two comma-separated file lists");
    const baseFiles = values["compare-rounds"][0].split(",").map((f) => JSON.parse(readFileSync(resolve(f), "utf8")));
    const candFiles = values["compare-rounds"][1].split(",").map((f) => JSON.parse(readFileSync(resolve(f), "utf8")));
    compareReports(baseFiles, candFiles);
  } else {
    assert.equal(values.compare.length, 2, "--compare takes two JSON report paths");
    const b = JSON.parse(readFileSync(resolve(values.compare[0]), "utf8"));
    const c = JSON.parse(readFileSync(resolve(values.compare[1]), "utf8"));
    compareReports([b], [c]);
  }
  process.exit(process.exitCode ?? 0);
}

const repo = resolve(values.repo);
const suiteFilter = values.suite;
assert.ok(suiteFilter === "all" || SUITES.includes(suiteFilter), `Unknown --suite: ${suiteFilter}`);
const samples = Number(values.samples);
assert.ok(Number.isInteger(samples) && samples >= 3 && samples % 2 === 1, "--samples must be an odd integer >= 3");

function computeSourceSha256(root) {
  const hash = createHash("sha256");
  const addDir = (rel, ext) => {
    const dir = join(root, rel);
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir)
      .filter((n) => n.endsWith(ext))
      .sort()) {
      hash.update(`${rel}/${f}`).update(readFileSync(join(dir, f)));
    }
  };
  addDir("src", ".ts");
  addDir("registry/src", ".ts");
  addDir("registry/migrations", ".sql");
  addDir("python/src/api_anything", ".py");
  addDir("sites", ".json");
  return hash.digest("hex");
}

const loadSrc = (name) => import(pathToFileURL(join(repo, "src", `${name}.ts`)).href);
const loadRel = (rel) => import(pathToFileURL(join(repo, rel)).href);

const results = [];
const want = (suite, name) =>
  (suiteFilter === "all" || suiteFilter === suite) && (!values.only || values.only === name);

async function measureWarm(suite, name, iterations, fn, verifyDigest) {
  if (!want(suite, name)) return;
  const first = await fn();
  const expectedDigest = verifyDigest(first);
  for (let i = 0; i < 2; i++) await fn();
  const times = [];
  let meta;
  for (let s = 0; s < samples; s++) {
    const t0 = performance.now();
    let out;
    for (let i = 0; i < iterations; i++) out = await fn();
    const dt = (performance.now() - t0) / iterations;
    times.push(dt);
    const d = verifyDigest(out);
    assert.equal(d, expectedDigest, `${name}: output digest drifted across warm samples`);
    if (out && typeof out === "object" && "d1" in out) meta = out.d1;
  }
  const sorted = [...times].sort((a, b) => a - b);
  results.push({
    suite,
    name,
    mode: "warm",
    iterations,
    samples,
    medianMs: round(median(sorted)),
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
    digest: expectedDigest,
    ...(meta ? { d1: meta } : {}),
  });
}

async function measureCold(suite, name, setupSample, fn, verifyDigest) {
  if (!want(suite, name)) return;
  // One unmeasured warmup/parity run to establish digest (never reusing its state).
  const warmState = await setupSample(-1);
  let expectedDigest;
  try {
    expectedDigest = verifyDigest(await fn(warmState));
  } finally {
    await warmState?.cleanup?.();
  }
  const times = [];
  let extraMeta;
  let d1Meta;
  for (let s = 0; s < samples; s++) {
    const sampleState = await setupSample(s);
    try {
      const t0 = performance.now();
      const out = await fn(sampleState);
      times.push(typeof out?.measuredMs === "number" ? out.measuredMs : performance.now() - t0);
      const d = verifyDigest(out);
      assert.equal(d, expectedDigest, `${name}: output digest drifted on cold sample ${s}`);
      if (out && typeof out === "object" && "d1" in out) d1Meta = out.d1;
      if (out && typeof out === "object" && "extra" in out) extraMeta = { ...(extraMeta ?? {}), ...out.extra };
    } finally {
      await sampleState?.cleanup?.();
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  results.push({
    suite,
    name,
    mode: "cold",
    iterations: 1,
    samples,
    medianMs: round(median(sorted)),
    minMs: round(sorted[0]),
    maxMs: round(sorted[sorted.length - 1]),
    digest: expectedDigest,
    ...(d1Meta ? { d1: d1Meta } : {}),
    ...(extraMeta ? { extra: extraMeta } : {}),
  });
}

// Track active temp homes for cleanup
const tempDirs = [];
const makeTemp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

try {
  // =========================================================================
  // SUITE 1: ENGINE
  // =========================================================================
  if (suiteFilter === "all" || suiteFilter === "engine") {
    const [{ capOutput }, { judge }, { parseSite }, { pagingHints }, { walk }, { outline }, { resultView, getResult }] =
      await Promise.all([
        loadSrc("extract"),
        loadSrc("classify"),
        loadSrc("spec"),
        loadSrc("paging"),
        loadSrc("codec"),
        loadSrc("outline"),
        loadSrc("results"),
      ]);

    const largeRows = Array.from({ length: 10_000 }, (_, i) => ({
      id: `item-${i}`,
      title: `Title number ${i} with descriptive text`,
      score: i * 17,
      url: `/items/${i}`,
    }));

    await measureWarm(
      "engine",
      "cap-large-10k",
      15,
      () => capOutput(largeRows, 20_000),
      (r) => {
        assert.ok(Array.isArray(r.data) && r.data.length > 0 && r.data.length < largeRows.length);
        assert.ok(r.truncated);
        assert.equal(r.data[0], largeRows[0], "kept array items must preserve object identity");
        return sha256(JSON.stringify(r));
      },
    );

    // Paging benchmarks for getResult (records and json)
    const pagingHome = makeTemp("aa-bench-res-");
    const prevHome = process.env.API_ANYTHING_HOME;
    const prevKey = process.env.API_ANYTHING_KEY;
    process.env.API_ANYTHING_HOME = pagingHome;
    process.env.API_ANYTHING_KEY = "bench-deep-opt-passphrase";
    const keptRows = Array.from({ length: 2500 }, (_, i) => ({
      id: i,
      name: `record-${i}`,
      body: "a".repeat(220),
    }));
    const keptView = resultView(keptRows, { maxChars: 20_000 }, FIXED_NOW, false);
    assert.ok(keptView.resultId, "resultView must retain keptRows");

    await measureWarm(
      "engine",
      "get-result-paging-records",
      1,
      () => {
        const collected = [];
        let offset = 0;
        for (let p = 0; p < 20; p++) {
          const r = getResult(keptView.resultId, { offset, maxChars: 20_000 }, FIXED_NOW);
          assert.equal(r.ok, true);
          collected.push(...r.data);
          if (!r.more) break;
          offset = r.more.offset;
        }
        return collected;
      },
      (collected) => {
        assert.ok(collected.length > 500);
        assert.deepEqual(collected[0], keptRows[0]);
        assert.deepEqual(collected[collected.length - 1], keptRows[collected.length - 1]);
        return sha256(JSON.stringify(collected));
      },
    );

    const bigJsonObj = {
      items: keptRows.slice(0, 1500),
      meta: { total: 1500, notes: "x".repeat(4000) },
    };
    const keptJsonView = resultView(bigJsonObj, { maxChars: 20_000 }, FIXED_NOW, false);
    assert.ok(keptJsonView.resultId);

    await measureWarm(
      "engine",
      "get-result-paging-json",
      1,
      () => {
        let out = "";
        let offset = 0;
        for (let p = 0; p < 20; p++) {
          const r = getResult(keptJsonView.resultId, { offset, format: "json", maxChars: 20_000 }, FIXED_NOW);
          assert.equal(r.ok, true);
          assert.equal(r.encoding, "json");
          out += r.data;
          if (!r.more) break;
          offset = r.more.offset;
        }
        return out;
      },
      (out) => {
        const expectedPrefix = JSON.stringify(bigJsonObj).slice(0, out.length);
        assert.equal(out, expectedPrefix);
        return sha256(out);
      },
    );

    if (prevHome === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = prevHome;
    if (prevKey === undefined) delete process.env.API_ANYTHING_KEY;
    else process.env.API_ANYTHING_KEY = prevKey;

    const hiddenHtml = `<html><body><ul>${Array.from(
      { length: 8000 },
      (_, i) => `<li hidden><a href="/h/${i}">hidden-${i}</a></li>`,
    ).join("")}${Array.from({ length: 200 }, (_, i) => `<li><a href="/u/${i}">user-${i}</a></li>`).join(
      "",
    )}</ul></body></html>`;
    const htmlSite = parseSite({
      name: "html-perf",
      baseUrl: "https://example.test",
      operations: [
        {
          name: "list",
          readOnly: true,
          trigger: { url: "https://example.test/" },
          request: { method: "GET", url: "https://example.test/list", headers: {} },
          response: {
            format: "html",
            html: { items: "ul li", fields: { name: "a", url: "a@href" }, empty: ".no-results" },
          },
        },
      ],
    });
    const htmlOp = htmlSite.operations[0];

    await measureWarm(
      "engine",
      "judge-html-hidden-8k",
      3,
      () =>
        judge(htmlOp, {
          status: 200,
          headers: { "content-type": "text/html" },
          body: hiddenHtml,
          url: "https://example.test/list",
        }),
      (r) => {
        assert.equal(r.class, "ok");
        assert.equal(r.data.length, 200);
        return sha256(JSON.stringify(r));
      },
    );

    const driftHtml = `<html><body><div class="wrapper">${Array.from(
      { length: 1500 },
      (_, i) => `<p class="row-${i % 10}">Item ${i} placeholder content</p>`,
    ).join("")}</div><ul class="alt-list"><li>other</li></ul></body></html>`;

    await measureWarm(
      "engine",
      "judge-html-empty-drift",
      5,
      () =>
        judge(htmlOp, {
          status: 200,
          headers: { "content-type": "text/html" },
          body: driftHtml,
          url: "https://example.test/list",
        }),
      (r) => {
        assert.equal(r.class, "drift");
        return sha256(JSON.stringify(r));
      },
    );

    const embeddedRows = Array.from({ length: 1500 }, (_, i) => ({
      id: i,
      title: `Story ${i}`,
      text: "z".repeat(120),
    }));
    const embeddedHtml = `<html><head><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { pageProps: { items: embeddedRows, nextCursor: "cursor-page-2" } },
    })}</script></head><body><div>${"filler ".repeat(10000)}</div></body></html>`;
    const embeddedSite = parseSite({
      name: "emb-perf",
      baseUrl: "https://example.test",
      operations: [
        {
          name: "feed",
          readOnly: true,
          trigger: { url: "https://example.test/" },
          request: { method: "GET", url: "https://example.test/feed", headers: {} },
          paging: { param: "cursor", next: "props.pageProps.nextCursor" },
          response: {
            format: "embedded",
            embedded: { regex: 'id="__NEXT_DATA__"[^>]*>\\s*([[{])' },
            extract: "props.pageProps.items",
            pick: ["id", "title"],
          },
        },
      ],
    });
    const embeddedOp = embeddedSite.operations[0];

    await measureWarm(
      "engine",
      "judge-embedded-paging",
      10,
      () =>
        judge(embeddedOp, {
          status: 200,
          headers: { "content-type": "text/html" },
          body: embeddedHtml,
          url: "https://example.test/feed",
        }),
      (r) => {
        assert.equal(r.class, "ok");
        assert.equal(r.data.length, 1500);
        assert.equal(r.nextPage, "cursor-page-2");
        return sha256(JSON.stringify(r));
      },
    );

    // 60 GraphQL POSTs + real cursor page 1 -> page 2 pair
    const gqlExchanges = Array.from({ length: 60 }, (_, i) => ({
      id: i + 1,
      resourceType: "fetch",
      request: {
        method: "POST",
        url: "https://api.example.test/graphql",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operationName: `Op${i}`,
          variables: { filter: `f-${i}`, nested: { a: i, b: "hello", c: [1, 2, 3] } },
          query: "query Op { items { id } }",
        }),
      },
      response: {
        status: 200,
        headers: { "content-type": "application/json" },
        contentType: "application/json",
        body: JSON.stringify({ data: { items: [{ id: i }], pageInfo: { endCursor: `cur-${i}` } } }),
      },
    }));
    gqlExchanges.push(
      {
        id: 61,
        resourceType: "fetch",
        request: {
          method: "POST",
          url: "https://api.example.test/graphql",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operationName: "FeedPage",
            variables: { after: "cur-init", limit: 20 },
          }),
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          contentType: "application/json",
          body: JSON.stringify({ data: { feed: [{ id: 1 }], pageInfo: { nextCursor: "cur-page-2" } } }),
        },
      },
      {
        id: 62,
        resourceType: "fetch",
        request: {
          method: "POST",
          url: "https://api.example.test/graphql",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operationName: "FeedPage",
            variables: { after: "cur-page-2", limit: 20 },
          }),
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          contentType: "application/json",
          body: JSON.stringify({ data: { feed: [{ id: 2 }], pageInfo: { nextCursor: "cur-page-3" } } }),
        },
      },
    );

    await measureCold(
      "engine",
      "paging-hints-graphql-60",
      () => structuredClone(gqlExchanges),
      (exs) => pagingHints(exs),
      (hints) => {
        assert.ok(hints.length >= 1, "expected at least one GraphQL paging hint");
        return sha256(JSON.stringify(hints));
      },
    );

    // Deep nested request body (~40 KB, depth 10+)
    let deepObj = { target: "leaf-value", nums: Array.from({ length: 40 }, (_, i) => i) };
    for (let d = 0; d < 10; d++) {
      deepObj = {
        layer: d,
        pad: `layer-${d}-${"p".repeat(3000)}`,
        child: deepObj,
      };
    }
    const deepReq = {
      method: "POST",
      url: "https://api.example.test/v1/deep?foo=bar",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(deepObj),
    };

    await measureWarm(
      "engine",
      "codec-walk-deep",
      25,
      () => walk(deepReq),
      (leaves) => {
        assert.ok(leaves.length > 50);
        return sha256(JSON.stringify(leaves));
      },
    );

    const outlineHtml = `<html><body><section class="results">${Array.from(
      { length: 1500 },
      (_, i) =>
        `<article class="card"><h3>${i % 150 === 0 ? "target-example item" : `Other item ${i}`}</h3><p>${"word ".repeat(35)}</p><a href="/item/${i}">View ${i}</a></article>`,
    ).join("")}</section></body></html>`;

    await measureWarm(
      "engine",
      "outline-html-1mb",
      3,
      () => outline("text/html", outlineHtml, ["target-example"]),
      (o) => {
        assert.ok(o?.list, "expected outline HTML list match");
        return sha256(JSON.stringify(o));
      },
    );
  }

  // =========================================================================
  // SUITE 2: RUNTIME
  // =========================================================================
  if (suiteFilter === "all" || suiteFilter === "runtime") {
    const [
      { learnOperation, lookedUp },
      { hostSites },
      { call },
      { saveSite },
      { saveSession },
      { parseSite },
      { importFromBrowsers },
      { makeChromiumDb, makeFirefoxDb },
    ] = await Promise.all([
      loadSrc("learn"),
      loadSrc("host"),
      loadSrc("execute"),
      loadSrc("store"),
      loadSrc("session"),
      loadSrc("spec"),
      loadSrc("import"),
      loadRel("test/fixture/cookie-db.ts"),
    ]);

    // Build 2-run capture with 140 exchanges, 25 large JSON responses, 1 derived lookup, 1 disproved place
    const makeCaptureExchanges = (qVal, lookupIdVal, csrfVal) => {
      const ex = [];
      for (let i = 1; i <= 110; i++) {
        ex.push({
          id: i,
          resourceType: "fetch",
          request: {
            method: "POST",
            url: `https://api.example.test/telemetry/${i % 5}?v=1`,
            headers: { "content-type": "application/json", cookie: `sid=${csrfVal}; other=val-${i}` },
            body: JSON.stringify({ event: "ping", seq: i, q: "constant-noise" }),
          },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            contentType: "application/json",
            body: JSON.stringify({ ok: true }),
          },
        });
      }
      for (let i = 111; i <= 135; i++) {
        ex.push({
          id: i,
          resourceType: "fetch",
          request: {
            method: "GET",
            url: `https://api.example.test/noise/feed-${i}?limit=50`,
            headers: { cookie: `sid=${csrfVal}` },
          },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            contentType: "application/json",
            body: JSON.stringify({
              items: Array.from({ length: 180 }, (_, k) => ({
                id: `${i}-${k}`,
                text: "filler-text-".repeat(15),
              })),
            }),
          },
        });
      }
      // 136: lookup GET carrying example param `slug` and returning `resolvedId`
      ex.push({
        id: 136,
        resourceType: "fetch",
        request: {
          method: "GET",
          url: `https://api.example.test/resolve?slug=${encodeURIComponent(qVal)}`,
          headers: { cookie: `sid=${csrfVal}` },
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          contentType: "application/json",
          body: JSON.stringify({ resolved: { id: lookupIdVal } }),
        },
      });
      // 137: target GET carrying `slug` + derived `id` + disproved constant (`mode=search`)
      ex.push({
        id: 137,
        resourceType: "fetch",
        request: {
          method: "GET",
          url: `https://api.example.test/search/search?q=${encodeURIComponent(qVal)}&rid=${lookupIdVal}`,
          headers: { cookie: `sid=${csrfVal}`, "x-csrf-token": csrfVal },
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          contentType: "application/json",
          body: JSON.stringify({
            results: [{ id: lookupIdVal, slug: qVal, title: `Result for ${qVal}` }],
          }),
        },
      });
      return ex;
    };

    const learnHome = makeTemp("aa-bench-learn-");
    const prevLearnHome = process.env.API_ANYTHING_HOME;
    process.env.API_ANYTHING_HOME = learnHome;

    const ex1 = makeCaptureExchanges("search", "rid-9001", "secretcookievalue123456");
    const ex2 = makeCaptureExchanges("kittens", "rid-9002", "secretcookievalue123456");
    const learnInput = {
      exchanges: ex1,
      exchanges2: ex2,
      examples: [{ q: "search" }, { q: "kittens" }],
      cookies: [
        {
          name: "sid",
          value: "secretcookievalue123456",
          domain: "api.example.test",
          path: "/",
          expires: -1,
          httpOnly: false,
          secure: true,
        },
      ],
      name: "search",
      accepts: (e) => (e.response?.body ?? "").includes('"results"'),
      readOnly: true,
      trigger: { url: "https://api.example.test/page/{q}" },
    };

    await measureCold(
      "runtime",
      "learn-large-capture",
      () => ({ ...structuredClone({ ...learnInput, accepts: undefined }), accepts: learnInput.accepts }),
      (input) => learnOperation(input),
      (learned) => {
        const { learnedAt: _la, ...stableOp } = learned.operation;
        const serialized = JSON.stringify(stableOp);
        assert.ok(!serialized.includes("secretcookievalue123456"), "cookie leaked into spec");
        assert.ok(
          learned.operation.slots.some((s) => s.from && s.path === "resolved.id"),
          "expected derived slot",
        );
        return sha256(serialized);
      },
    );

    // O(E^2) lookedUp fallback across 120 exchanges
    const lookupExchanges = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      resourceType: "fetch",
      request: {
        method: i % 3 === 0 ? "GET" : "POST",
        url:
          i === 9
            ? "https://api.example.test/resolve?slug=blue-mug"
            : `https://api.example.test/items/${i}?item=derived-${i}`,
        headers: {},
        ...(i % 3 !== 0 ? { body: JSON.stringify({ code: `derived-${i}`, ref: `val-${i}` }) } : {}),
      },
      response: {
        status: 200,
        headers: { "content-type": "application/json" },
        contentType: "application/json",
        body: JSON.stringify(i === 9 ? { product: { code: "derived-119" } } : { ok: true, id: i }),
      },
    }));
    const lookupArgs = { slug: "blue-mug" };
    const lookupPages = ["https://api.example.test/p/blue-mug"];

    await measureCold(
      "runtime",
      "learnsite-lookedup-fallback",
      () => structuredClone(lookupExchanges),
      (exs) => {
        const hits = [];
        for (const e of exs) {
          const found = lookedUp(exs, e, lookupArgs, lookupPages);
          if (found.length) hits.push({ id: e.id, path: found[0].path });
        }
        return hits;
      },
      (hits) => {
        assert.ok(hits.length >= 1);
        return sha256(JSON.stringify(hits));
      },
    );

    if (prevLearnHome === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = prevLearnHome;

    // hostSites with 115 bundled specs + 5,000-row Chrome Default cookie DB
    const hostHome = makeTemp("aa-bench-host-");
    const dbRows = Array.from({ length: 4998 }, (_, i) => ({
      host_key: `.anon-${i}.invalid`,
      name: `cookie_${i}`,
      value: "v",
    }));
    dbRows.push({ host_key: ".x.com", name: "auth_token", value: "tok" });
    dbRows.push({ host_key: ".google.com", name: "NID", value: "nid" });
    makeChromiumDb(join(hostHome, "profile", "Default"), dbRows, { password: "bench" });

    const prevHostHome = process.env.API_ANYTHING_HOME;
    process.env.API_ANYTHING_HOME = hostHome;
    await measureWarm(
      "runtime",
      "host-sites-bundled",
      2,
      () => hostSites(),
      (sites) => {
        assert.equal(sites.length, 115);
        const x = sites.find((s) => s.name === "x");
        assert.equal(x?.signedIn, true);
        return sha256(JSON.stringify(sites.map((s) => [s.name, s.signedIn]).sort()));
      },
    );
    if (prevHostHome === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = prevHostHome;

    // call-tier1-sealed (engine-only minIntervalMs: 0, API_ANYTHING_KEY set, sealed 30-cookie session, fresh sealed results.json)
    const callHome = makeTemp("aa-bench-call-");
    const prevCallHome = process.env.API_ANYTHING_HOME;
    const prevCallKey = process.env.API_ANYTHING_KEY;
    process.env.API_ANYTHING_HOME = callHome;
    process.env.API_ANYTHING_KEY = "bench-deep-opt-passphrase";

    let callMode = "ok";
    const srv = createServer((req, res) => {
      if (callMode === "echo-401") {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "bad token secret-cookie-00-xyz123456" }));
      }
      const u = new URL(req.url, "http://127.0.0.1");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ user: { name: u.searchParams.get("name"), ok: true } }));
    });
    await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
    const srvUrl = `http://127.0.0.1:${srv.address().port}`;
    try {
      saveSite(
        parseSite({
          name: "rtcall",
          baseUrl: srvUrl,
          operations: [
            {
              name: "user",
              readOnly: true,
              trigger: { url: `${srvUrl}/` },
              request: { method: "GET", url: `${srvUrl}/api?name=alice`, headers: {} },
              params: [{ name: "name", example: "alice" }],
              slots: [{ param: "name", at: ["query:name"] }],
              response: { format: "json", extract: "user" },
            },
            {
              name: "redos",
              readOnly: true,
              trigger: { url: `${srvUrl}/` },
              request: { method: "GET", url: `${srvUrl}/api?q=abc`, headers: {} },
              params: [{ name: "q", example: "abc", pattern: "^(a+)+$" }],
              slots: [{ param: "q", at: ["query:q"] }],
            },
          ],
        }),
      );
      const cookies = Array.from({ length: 30 }, (_, i) => ({
        name: `c${i}`,
        value: `secret-cookie-${String(i).padStart(2, "0")}-xyz123456`,
        domain: "127.0.0.1",
        path: "/",
        expires: -1,
        httpOnly: false,
        secure: false,
      }));
      saveSession("rtcall", { cookies, values: {} });
      const { resultView } = await loadSrc("results");
      resultView(
        Array.from({ length: 1200 }, (_, i) => ({ i, v: "x".repeat(40) })),
        { maxChars: 20_000 },
        Date.now(),
        false,
      );

      // Guard assertions (outside timer): 401 redaction & ReDoS args deadline
      callMode = "echo-401";
      const r401 = await call("rtcall", "user", { name: "bob" }, { maxTier: 1, minIntervalMs: 0 });
      assert.equal(r401.ok, false);
      assert.ok(!JSON.stringify(r401).includes("secret-cookie-00-xyz123456"), "401 reason leaked cookie");
      const rRedos = await call("rtcall", "redos", { q: `${"a".repeat(28)}!` }, { maxTier: 1, minIntervalMs: 0 });
      assert.equal(rRedos.ok, false);
      callMode = "ok";

      await measureWarm(
        "runtime",
        "call-tier1-sealed",
        10,
        () => call("rtcall", "user", { name: "bob" }, { maxTier: 1, minIntervalMs: 0 }),
        (r) => {
          assert.equal(r.ok, true);
          assert.equal(r.data.name, "bob");
          return sha256(JSON.stringify({ ok: r.ok, class: r.class, tier: r.tier, data: r.data }));
        },
      );
    } finally {
      await new Promise((ok) => srv.close(ok));
      if (prevCallHome === undefined) delete process.env.API_ANYTHING_HOME;
      else process.env.API_ANYTHING_HOME = prevCallHome;
      if (prevCallKey === undefined) delete process.env.API_ANYTHING_KEY;
      else process.env.API_ANYTHING_KEY = prevCallKey;
    }

    // import-pinned-20k: 5 profiles x 20,000 rows, 50 matching target domain
    const importRoot = makeTemp("aa-bench-imp-");
    const prevRoots = process.env.API_ANYTHING_BROWSER_ROOTS;
    const fillerRows = Array.from({ length: 19_950 }, (_, i) => ({
      host_key: `site-${i}.invalid`,
      name: "trk",
      value: "v",
    }));
    const targetRows = Array.from({ length: 50 }, (_, i) => ({
      host_key: i % 2 === 0 ? "audit.test" : ".sub.audit.test",
      name: `sid_${i}`,
      value: `val_${i}`,
    }));
    for (let p = 0; p < 5; p++) {
      makeFirefoxDb(join(importRoot, `profile-${p}`), [...fillerRows, ...targetRows]);
    }
    process.env.API_ANYTHING_BROWSER_ROOTS = JSON.stringify([{ name: "Firefox", family: "firefox", root: importRoot }]);
    try {
      await measureWarm(
        "runtime",
        "import-pinned-20k",
        5,
        () => importFromBrowsers({ url: "https://sub.audit.test", pin: { browser: "Firefox", profile: "profile-0" } }),
        (imp) => {
          assert.equal(imp?.source, "firefox:profile-0");
          assert.equal(imp.cookies.length, 50);
          return sha256(JSON.stringify(imp.cookies.map((c) => [c.domain, c.name, c.value]).sort()));
        },
      );
    } finally {
      if (prevRoots === undefined) delete process.env.API_ANYTHING_BROWSER_ROOTS;
      else process.env.API_ANYTHING_BROWSER_ROOTS = prevRoots;
    }
  }

  // =========================================================================
  // SUITE 3: STORAGE
  // =========================================================================
  if (suiteFilter === "all" || suiteFilter === "storage") {
    const [
      { status },
      { stats },
      { getGraph, resetGraph },
      { queryContext },
      { listSites, loadSite },
      { indexEntry, matchQuery, operationMatch, words },
      { parseSite },
    ] = await Promise.all([
      loadSrc("status"),
      loadSrc("stats"),
      loadSrc("context"),
      loadSrc("graph"),
      loadSrc("store"),
      loadSrc("search"),
      loadSrc("spec"),
    ]);

    const stHome = makeTemp("aa-bench-status-");
    mkdirSync(join(stHome, "sites"), { recursive: true });
    // Seed 40 sites, 8,000 calls, 400 heals, 150 writes, state.json, settings.json
    const stateObj = { stale: {}, tier: {}, healedAt: {}, cool: {} };
    const writesArr = [];
    const callLines = [];
    const healLines = [];
    for (let s = 0; s < 40; s++) {
      const siteName = `stsite-${s}`;
      const spec = parseSite({
        name: siteName,
        baseUrl: `https://${siteName}.example.test`,
        operations: [
          {
            name: "readOp",
            readOnly: true,
            trigger: { url: `https://${siteName}.example.test/` },
            request: { method: "GET", url: `https://${siteName}.example.test/api`, headers: {} },
          },
          {
            name: "writeOp",
            readOnly: false,
            trigger: { url: `https://${siteName}.example.test/` },
            request: { method: "POST", url: `https://${siteName}.example.test/api`, headers: {} },
          },
        ],
      });
      writeFileSync(join(stHome, "sites", `${siteName}.json`), JSON.stringify(spec));
      if (s % 4 === 0) stateObj.tier[`${siteName}/readOp`] = 2;
      if (s % 5 === 0) {
        stateObj.stale[`${siteName}/readOp`] = { until: FIXED_NOW + 600_000, reason: "drift" };
      }
      stateObj.healedAt[`${siteName}/readOp`] = FIXED_NOW - 120_000;
    }
    for (let i = 0; i < 8000; i++) {
      const site = `stsite-${i % 40}`;
      const at = new Date(FIXED_NOW - (i % 6) * 86_400_000 - (i % 1000) * 1000).toISOString();
      callLines.push(
        JSON.stringify({
          at,
          site,
          op: "readOp",
          class: i % 15 === 0 ? "drift" : "ok",
          tier: (i % 2) + 1,
          ms: 20 + (i % 100),
          ...(i % 80 === 0 ? { healed: true } : {}),
        }),
      );
    }
    for (let i = 0; i < 400; i++) {
      healLines.push(
        JSON.stringify({
          at: new Date(FIXED_NOW - i * 60_000).toISOString(),
          site: `stsite-${i % 40}`,
          op: "readOp",
          strategy: i % 2 === 0 ? "rescan" : "recapture",
          ok: true,
        }),
      );
    }
    for (let i = 0; i < 150; i++) {
      writesArr.push({
        id: `w${i}`,
        site: `stsite-${i % 40}`,
        op: "writeOp",
        digest: "deadbeef".repeat(4),
        at: FIXED_NOW - 10_000 - i * 1000,
        status: i % 10 === 0 ? "accepted" : "applied",
        ok: true,
        class: "ok",
      });
    }
    writeFileSync(join(stHome, "state.json"), JSON.stringify(stateObj));
    writeFileSync(join(stHome, "calls.jsonl"), `${callLines.join("\n")}\n`);
    writeFileSync(join(stHome, "heals.jsonl"), `${healLines.join("\n")}\n`);
    writeFileSync(join(stHome, "writes.json"), JSON.stringify(writesArr));
    writeFileSync(
      join(stHome, "settings.json"),
      JSON.stringify({ share: false, askedAt: new Date(FIXED_NOW).toISOString() }),
    );

    const prevStHome = process.env.API_ANYTHING_HOME;
    const prevStKey = process.env.API_ANYTHING_KEY;
    process.env.API_ANYTHING_HOME = stHome;
    process.env.API_ANYTHING_KEY = "bench-deep-opt-passphrase";

    await measureWarm(
      "storage",
      "status-scale-40sites",
      1,
      () => status(undefined, FIXED_NOW),
      (res) => {
        assert.equal(res.ok, true);
        assert.equal(res.sites.length, 40);
        return sha256(JSON.stringify(res).replaceAll(stHome, "<HOME>"));
      },
    );

    // 10k calls across 3 sites
    const statsHome = makeTemp("aa-bench-stats-");
    const tenKLines = Array.from({ length: 10_000 }, (_, i) =>
      JSON.stringify({
        at: new Date(FIXED_NOW - (i % 25) * 86_400_000 - i).toISOString(),
        site: `site-${i % 3}`,
        op: `op-${i % 5}`,
        class: i % 20 === 0 ? "error" : "ok",
        tier: i % 10 === 0 ? 2 : 1,
        ms: 10 + (i % 150),
      }),
    );
    writeFileSync(join(statsHome, "calls.jsonl"), `${tenKLines.join("\n")}\n`);
    process.env.API_ANYTHING_HOME = statsHome;

    await measureWarm(
      "storage",
      "stats-scale-10k",
      3,
      () => stats(30, FIXED_NOW),
      (res) => {
        assert.equal(res.calls, 10_000);
        return sha256(JSON.stringify(res));
      },
    );

    // Warm & cold context + listSites across all 115 bundled specs
    const ctxHome = makeTemp("aa-bench-ctx-");
    process.env.API_ANYTHING_HOME = ctxHome;
    resetGraph();
    const { graph } = getGraph();
    const bundledSites = listSites()
      .map((n) => loadSite(n)?.site)
      .filter(Boolean);
    const ctxQueries = bundledSites
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .filter((_, i) => i % Math.max(1, Math.floor(bundledSites.length / 24)) === 0)
      .slice(0, 24)
      .map((s) =>
        words(`${s.name} ${s.description ?? ""} ${s.operations.map((o) => o.name).join(" ")}`)
          .slice(0, 3)
          .join(" "),
      )
      .filter(Boolean);

    await measureWarm(
      "storage",
      "context-query-warm",
      2,
      () => ctxQueries.map((q) => queryContext(graph, q, { budget: 1600 })),
      (outs) => sha256(JSON.stringify(outs.map((c) => ({ text: c.text, sites: c.sites.map((s) => s.site) })))),
    );

    // Cold graph.json load + first query from disk
    await measureCold(
      "storage",
      "context-disk-cold",
      async () => {
        resetGraph();
        return { query: ctxQueries[0] ?? "search news" };
      },
      ({ query }) => {
        const loaded = getGraph();
        return queryContext(loaded.graph, query, { budget: 1600 });
      },
      (c) => sha256(JSON.stringify({ text: c.text, sites: c.sites.map((s) => s.site) })),
    );

    await measureWarm(
      "storage",
      "list-sites-warm",
      5,
      () => listSites().map((n) => loadSite(n)),
      (all) => {
        assert.equal(all.length, 115);
        return sha256(JSON.stringify(all.map((r) => [r.site.name, r.site.operations.length])));
      },
    );

    // search-rank-1000: 1,000 IndexEntry objects x 20 queries
    const baseEntries = bundledSites.map((s) => indexEntry(s, JSON.stringify(s)));
    const thousandEntries = Array.from({ length: 1000 }, (_, i) => {
      const tpl = baseEntries[i % baseEntries.length];
      return { ...tpl, site: `${tpl.site}-${i}` };
    });
    const rankQueries = ctxQueries.slice(0, 20);

    await measureWarm(
      "storage",
      "search-rank-1000",
      1,
      () =>
        rankQueries.map((q) => {
          const hits = thousandEntries
            .map((e) => ({
              site: e.site,
              m: matchQuery(e, q),
              ops: e.operations.map((o) => ({ op: o.op, ...operationMatch(o, q) })),
            }))
            .filter((x) => x.m.score > 0)
            .sort((a, b) => b.m.score - a.m.score || a.site.localeCompare(b.site))
            .slice(0, 10);
          return hits;
        }),
      (outs) => sha256(JSON.stringify(outs)),
    );

    if (prevStHome === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = prevStHome;
    if (prevStKey === undefined) delete process.env.API_ANYTHING_KEY;
    else process.env.API_ANYTHING_KEY = prevStKey;
  }

  // =========================================================================
  // SUITE 4: INTERFACES
  // =========================================================================
  if (suiteFilter === "all" || suiteFilter === "interfaces") {
    const distCli = join(repo, "dist/cli.js");
    assert.ok(existsSync(distCli), `Built CLI missing at ${distCli}; run npm run build first`);
    const runSub = (args, env = process.env) =>
      new Promise((accept, reject) =>
        execFile(process.execPath, [distCli, ...args], { env }, (err, stdout, stderr) =>
          err ? reject(new Error(`${err.message}\n${stderr}`)) : accept({ stdout, stderr }),
        ),
      );

    await measureCold(
      "interfaces",
      "cli-cold-version",
      async () => ({}),
      () => runSub(["--version"]),
      ({ stdout }) => {
        assert.match(stdout.trim(), /^\d+\.\d+\.\d+/);
        return sha256(stdout.trim());
      },
    );

    await measureCold(
      "interfaces",
      "cli-cold-help",
      async () => ({}),
      () => runSub(["--help"]),
      ({ stdout }) => {
        assert.match(stdout, /api-anything/);
        return sha256(stdout);
      },
    );

    const cliSitesHome = makeTemp("aa-bench-cli-sites-");
    await measureCold(
      "interfaces",
      "cli-cold-sites",
      async () => ({}),
      () => runSub(["sites"], { ...process.env, API_ANYTHING_HOME: cliSitesHome }),
      ({ stdout }) => {
        const parsed = JSON.parse(stdout);
        assert.equal(parsed.length, 115);
        return sha256(JSON.stringify(parsed.map((s) => s.name).sort()));
      },
    );

    // Populated home with sealed results.json + API_ANYTHING_KEY set + localhost fixture server
    const [{ startFixture }] = await Promise.all([loadRel("test/fixture/server.ts")]);
    const fx = await startFixture();
    const popSeed = makeTemp("aa-bench-cli-pop-seed-");
    {
      const prevH = process.env.API_ANYTHING_HOME;
      const prevK = process.env.API_ANYTHING_KEY;
      process.env.API_ANYTHING_HOME = popSeed;
      process.env.API_ANYTHING_KEY = "bench-deep-opt-passphrase";
      const [{ parseSite }, { saveSite }, { resultView }] = await Promise.all([
        loadSrc("spec"),
        loadSrc("store"),
        loadSrc("results"),
      ]);
      saveSite(
        parseSite({
          name: "perf",
          baseUrl: fx.url,
          operations: [
            {
              name: "rows",
              readOnly: true,
              trigger: { url: fx.url },
              request: { method: "GET", url: `${fx.url}/api/spa/user?name=alice`, headers: {} },
              params: [{ name: "name", example: "alice" }],
              slots: [{ param: "name", at: ["query:name"] }],
              response: { format: "json" },
            },
          ],
        }),
      );
      resultView(
        Array.from({ length: 1200 }, (_, i) => ({ i, v: "x".repeat(40) })),
        { maxChars: 20_000 },
        Date.now(),
        false,
      );
      writeFileSync(
        join(popSeed, "settings.json"),
        JSON.stringify({ share: false, askedAt: new Date().toISOString() }),
      );
      if (prevH === undefined) delete process.env.API_ANYTHING_HOME;
      else process.env.API_ANYTHING_HOME = prevH;
      if (prevK === undefined) delete process.env.API_ANYTHING_KEY;
      else process.env.API_ANYTHING_KEY = prevK;
    }

    try {
      await measureCold(
        "interfaces",
        "cli-cold-first-call-populated",
        async () => {
          const fresh = mkdtempSync(join(tmpdir(), "aa-bench-cli-pop-"));
          cpSync(popSeed, fresh, { recursive: true });
          return {
            fresh,
            cleanup: () => rmSync(fresh, { recursive: true, force: true }),
          };
        },
        ({ fresh }) =>
          runSub(["call", "perf", "rows", "name=bob", "--max-tier", "1"], {
            ...process.env,
            API_ANYTHING_HOME: fresh,
            API_ANYTHING_KEY: "bench-deep-opt-passphrase",
          }),
        ({ stdout }) => {
          const r = JSON.parse(stdout);
          assert.equal(r.ok, true, stdout);
          assert.equal(r.data.name, "bob");
          return sha256(JSON.stringify({ ok: r.ok, tier: r.tier, data: r.data }));
        },
      );
    } finally {
      await fx.close();
    }

    // serve-openapi-warm
    const serveHome = makeTemp("aa-bench-serve-");
    const prevServeHome = process.env.API_ANYTHING_HOME;
    process.env.API_ANYTHING_HOME = serveHome;
    const { serve } = await loadSrc("serve");
    const served = await serve({ host: "127.0.0.1", port: 0, token: "bench-token", log: () => {} });
    try {
      await measureWarm(
        "interfaces",
        "serve-openapi-warm",
        10,
        async () => {
          const res = await fetch(`${served.url}/openapi.json`, {
            headers: { authorization: "Bearer bench-token" },
          });
          assert.equal(res.status, 200);
          return res.text();
        },
        (text) => {
          const doc = JSON.parse(text);
          assert.equal(doc.openapi, "3.1.0");
          assert.equal(doc.servers?.[0]?.url, served.url);
          const { servers: _s, ...stableDoc } = doc;
          return sha256(JSON.stringify(stableDoc));
        },
      );
    } finally {
      await served.close();
      if (prevServeHome === undefined) delete process.env.API_ANYTHING_HOME;
      else process.env.API_ANYTHING_HOME = prevServeHome;
    }

    // python-client-100-calls
    const pyScript = `
import json, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
sys.path.insert(0, ${JSON.stringify(join(repo, "python/src"))})
from api_anything import Client

conns = 0
lock = threading.Lock()
BODY = json.dumps({"ok": True, "class": "ok", "tier": 1, "ms": 1, "data": {"name": "bob"}}).encode()

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def setup(self):
        global conns
        with lock:
            conns += 1
        super().setup()
    def do_POST(self):
        n = int(self.headers.get("Content-Length", "0"))
        self.rfile.read(n)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(BODY)))
        self.end_headers()
        self.wfile.write(BODY)
    def log_message(self, *args):
        pass

srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
t = threading.Thread(target=srv.serve_forever, daemon=True)
t.start()
url = f"http://127.0.0.1:{srv.server_address[1]}"
client = Client(url, token="bench-token")
# warmup
client.call("perf", "rows", {"name": "bob"})
conns_before = conns
t0 = time.perf_counter()
outs = []
for _ in range(100):
    r = client.call("perf", "rows", {"name": "bob"})
    outs.append(r.data["name"])
dt_ms = (time.perf_counter() - t0) * 1000.0
conns_used = conns - conns_before
client.close()
srv.shutdown()
srv.server_close()
print(json.dumps({"ms": dt_ms, "connsUsed": conns_used, "outs": outs}))
`;
    const runPy = () =>
      new Promise((accept, reject) =>
        execFile("python3", ["-c", pyScript], (err, stdout, stderr) =>
          err ? reject(new Error(`${err.message}\n${stderr}`)) : accept(JSON.parse(stdout)),
        ),
      );
    await measureCold(
      "interfaces",
      "python-client-100-calls",
      async () => ({}),
      async () => {
        const res = await runPy();
        return { ...res, measuredMs: res.ms, extra: { connsUsed: res.connsUsed } };
      },
      (res) => {
        assert.equal(res.outs.length, 100);
        assert.ok(res.outs.every((x) => x === "bob"));
        return sha256(JSON.stringify(res.outs));
      },
    );
  }

  // =========================================================================
  // SUITE 5: REGISTRY
  // =========================================================================
  if (suiteFilter === "all" || suiteFilter === "registry") {
    const [{ install, signed, ADMIN }, { default: worker }] = await Promise.all([
      loadRel("registry/test/helpers.ts"),
      loadRel("registry/src/worker.ts"),
    ]);
    const migrationsDir = join(repo, "registry/migrations");
    const origDateNow = Date.now;
    Date.now = () => FIXED_NOW;
    try {
      function createInstrumentedD1(dbPath) {
        const raw = new DatabaseSync(dbPath);
        const stats = { statements: 0, batches: 0, rowsRead: 0, bytesRead: 0, sequentialDepth: 0 };
        let waveOpen = false;
        const markWave = () => {
          if (!waveOpen) {
            waveOpen = true;
            stats.sequentialDepth += 1;
            queueMicrotask(() => {
              waveOpen = false;
            });
          }
        };
        const value = (v) => {
          if (v === undefined) throw new Error("D1_TYPE_ERROR: undefined");
          return typeof v === "boolean" ? (v ? 1 : 0) : v;
        };
        const byteLen = (rows) => Buffer.byteLength(JSON.stringify(rows));
        const stmt = (sql, vals = []) => ({
          sql,
          vals,
          bind: (...v) => stmt(sql, v.map(value)),
          first: async () => {
            markWave();
            stats.statements += 1;
            const r = raw.prepare(sql).get(...vals) ?? null;
            if (r) {
              stats.rowsRead += 1;
              stats.bytesRead += byteLen(r);
            }
            return r;
          },
          all: async () => {
            markWave();
            stats.statements += 1;
            const results = raw.prepare(sql).all(...vals);
            stats.rowsRead += results.length;
            stats.bytesRead += byteLen(results);
            return { results };
          },
          run: async () => {
            markWave();
            stats.statements += 1;
            const r = raw.prepare(sql).run(...vals);
            return {
              success: true,
              results: [],
              meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
            };
          },
        });
        const db = {
          prepare: (sql) => stmt(sql),
          async batch(stmts) {
            markWave();
            stats.batches += 1;
            stats.statements += stmts.length;
            raw.exec("BEGIN");
            try {
              const out = [];
              for (const s of stmts) {
                const r = raw.prepare(s.sql).run(...s.vals);
                out.push({
                  success: true,
                  results: [],
                  meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
                });
              }
              raw.exec("COMMIT");
              return out;
            } catch (e) {
              raw.exec("ROLLBACK");
              throw e;
            }
          },
        };
        const resetStats = () => {
          stats.statements = 0;
          stats.batches = 0;
          stats.rowsRead = 0;
          stats.bytesRead = 0;
          stats.sequentialDepth = 0;
        };
        return { db, raw, stats, resetStats };
      }

      // Build deterministic 250-site seed SQLite database
      const regTmp = makeTemp("aa-bench-reg-");
      const seedSqlite = join(regTmp, "seed.sqlite");
      const bundledFiles = readdirSync(join(repo, "sites"))
        .filter((f) => f.endsWith(".json"))
        .sort();
      const realSpecs = bundledFiles.map((f) => JSON.parse(readFileSync(join(repo, "sites", f), "utf8")));
      const installer = install();
      const reporters = Array.from({ length: 40 }, (_, i) => `key-reporter-${i}`);
      const seededHashes = [];
      const recentIso = new Date(FIXED_NOW - 5 * 86_400_000).toISOString();
      const oldStatsIso = new Date(FIXED_NOW - 3600_000).toISOString();

      {
        const raw = new DatabaseSync(seedSqlite);
        for (const f of readdirSync(migrationsDir).sort()) raw.exec(readFileSync(join(migrationsDir, f), "utf8"));
        raw.exec("BEGIN");
        const insSite = raw.prepare(
          "INSERT INTO sites (name, domain, base_url, display_name, description, login_cookies, notes, first_uploader, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const insVer = raw.prepare(
          "INSERT INTO versions (hash, site, op_name, sig, operation, parent, heal, status, reasons, uploader, evidence, created_at, updated_at, last_ok_at, live_since, confirmations, oks, bad, reporters, stats_at) VALUES (?, ?, ?, ?, ?, NULL, 0, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const insRep = raw.prepare(
          "INSERT INTO reports (hash, key, network, outcome, tier, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        const insKey = raw.prepare(
          "INSERT INTO keys (key, first_seen, uploads, reports, activated_at) VALUES (?, ?, ?, ?, ?)",
        );
        const insClaim = raw.prepare(
          "INSERT INTO claims (fingerprint, site, key, network, name_hash, at) VALUES (?, ?, ?, ?, ?, ?)",
        );
        insKey.run(installer.key, recentIso, 1, 0, recentIso);
        for (const rk of reporters) insKey.run(rk, recentIso, 0, 50, recentIso);

        for (let i = 0; i < 250; i++) {
          const tpl = realSpecs[i % realSpecs.length];
          const siteName = i < realSpecs.length ? tpl.name : `${tpl.name}-c${i}`;
          const dom = i < realSpecs.length ? new URL(tpl.baseUrl).hostname : `c${i}.example.test`;
          const baseUrl = `https://${dom}`;
          insSite.run(
            siteName,
            dom,
            baseUrl,
            tpl.displayName ?? siteName,
            tpl.description ?? "news and search API",
            null,
            null,
            "seed",
            recentIso,
            recentIso,
          );
          const opObj = tpl.operations[0];
          const h = sha256(`bench-ver:${siteName}:${opObj.name}`);
          seededHashes.push(h);
          insVer.run(
            h,
            siteName,
            opObj.name,
            `GET:${dom}:/api`,
            JSON.stringify(opObj),
            i < 220 ? "live" : "candidate",
            "seed",
            JSON.stringify({ clientVersion: "seed", learnedLoggedIn: false, cleanReplay: "ok" }),
            recentIso,
            recentIso,
            recentIso,
            i < 220 ? recentIso : null,
            10,
            10,
            0,
            10,
            oldStatsIso,
          );
        }
        // 20,000 reports spread across the 250 versions (80 each on first 250 -> wait 250 * 40 reporters = 10,000; add another 250 versions or 80 reporters!)
        // Use 80 distinct reporter keys x 250 versions = 20,000 reports (80 < STATS_LIVE_UP_TO=100 so recompute still runs!)
        for (let rk = 40; rk < 80; rk++) insKey.run(`key-reporter-${rk}`, recentIso, 0, 50, recentIso);
        for (let i = 0; i < 250; i++) {
          const h = seededHashes[i];
          for (let r = 0; r < 80; r++) {
            insRep.run(h, `key-reporter-${r}`, `net-${r % 10}`, r % 15 === 0 ? "fail" : "ok", 1, 25, recentIso);
          }
        }
        // 20 wanted claims (held by installer + 2 other distinct keys on 3 distinct networks)
        for (let c = 0; c < 20; c++) {
          const fp = sha256(`claim-fp-${c}`);
          const nh = sha256(`claim-name-${c}`);
          const sName = realSpecs[c % realSpecs.length].name;
          insClaim.run(fp, sName, installer.key, "net-claim-0", nh, recentIso);
          insClaim.run(fp, sName, `claim-other-a-${c}`, "net-claim-1", nh, recentIso);
          insClaim.run(fp, sName, `claim-other-b-${c}`, "net-claim-2", nh, recentIso);
        }
        raw.exec("COMMIT");
        raw.close();
      }

      const runWorker = async (inst, method, path, bodyObj) => {
        const text = bodyObj === undefined ? "" : JSON.stringify(bodyObj);
        const headers = {
          "cf-connecting-ip": "198.51.100.7",
          ...(method !== "GET" || path.startsWith("/v1/claims")
            ? signed(installer, method, path, text, Date.now())
            : {}),
          ...(bodyObj !== undefined ? { "content-type": "application/json" } : {}),
        };
        const req = new Request(`https://registry.test${path}`, {
          method,
          headers,
          ...(method === "GET" ? {} : { body: text }),
        });
        const env = { DB: inst.db, ADMIN_TOKEN: ADMIN, SALT: "bench-salt" };
        inst.resetStats();
        const res = await worker.fetch(req, env);
        const outText = await res.text();
        return { status: res.status, text: outText, d1: { ...inst.stats } };
      };

      const cloneEnv = (idx) => {
        const p = join(regTmp, `work-${idx}-${Math.random().toString(36).slice(2)}.sqlite`);
        copyFileSync(seedSqlite, p);
        const inst = createInstrumentedD1(p);
        return {
          inst,
          cleanup: () => {
            try {
              inst.raw.close();
            } catch {}
            rmSync(p, { force: true });
          },
        };
      };

      const cloneColdDb = (idx) => {
        const p = join(regTmp, `cold-${idx}-${Math.random().toString(36).slice(2)}.sqlite`);
        copyFileSync(seedSqlite, p);
        return {
          dbPath: p,
          cleanup: () => rmSync(p, { force: true }),
        };
      };

      const workerUrl = pathToFileURL(join(repo, "registry/src/worker.ts")).href;
      const coldScript = `
import { DatabaseSync } from "node:sqlite";
Date.now = () => Number(process.argv[3]);
const { default: worker } = await import(process.argv[1]);
const raw = new DatabaseSync(process.argv[2]);
const stats = { statements: 0, batches: 0, rowsRead: 0, bytesRead: 0, sequentialDepth: 0 };
let waveOpen = false;
const markWave = () => {
  if (!waveOpen) {
    waveOpen = true;
    stats.sequentialDepth += 1;
    queueMicrotask(() => { waveOpen = false; });
  }
};
const value = (v) => {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: undefined");
  return typeof v === "boolean" ? (v ? 1 : 0) : v;
};
const byteLen = (rows) => Buffer.byteLength(JSON.stringify(rows));
const stmt = (sql, vals = []) => ({
  bind: (...v) => stmt(sql, v.map(value)),
  first: async () => {
    markWave();
    stats.statements += 1;
    const r = raw.prepare(sql).get(...vals) ?? null;
    if (r) { stats.rowsRead += 1; stats.bytesRead += byteLen(r); }
    return r;
  },
  all: async () => {
    markWave();
    stats.statements += 1;
    const results = raw.prepare(sql).all(...vals);
    stats.rowsRead += results.length;
    stats.bytesRead += byteLen(results);
    return { results };
  },
  run: async () => {
    markWave();
    stats.statements += 1;
    const r = raw.prepare(sql).run(...vals);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  },
});
const db = { prepare: (sql) => stmt(sql), async batch() { throw new Error("unused"); } };
const env = { DB: db, ADMIN_TOKEN: process.argv[6], SALT: "bench-salt" };
const req = new Request(\`https://registry.test\${process.argv[5]}\`, {
  method: process.argv[4],
  headers: { "cf-connecting-ip": "198.51.100.7" },
});
const t0 = performance.now();
const res = await worker.fetch(req, env);
const text = await res.text();
const measuredMs = performance.now() - t0;
raw.close();
process.stdout.write(JSON.stringify({ status: res.status, text, d1: stats, measuredMs }));
`;

      const runColdWorker = (dbPath, method, path) =>
        new Promise((accept, reject) =>
          execFile(
            process.execPath,
            [
              "--import",
              "tsx",
              "--input-type=module",
              "-e",
              coldScript,
              workerUrl,
              dbPath,
              String(FIXED_NOW),
              method,
              path,
              ADMIN,
            ],
            (err, stdout, stderr) =>
              err ? reject(new Error(`${err.message}\n${stderr}`)) : accept(JSON.parse(stdout)),
          ),
        );

      await measureCold(
        "registry",
        "registry-search-cold",
        async (i) => cloneColdDb(`sc-${i}`),
        ({ dbPath }) => runColdWorker(dbPath, "GET", "/v1/search?q=news"),
        (r) => {
          assert.equal(r.status, 200);
          const body = JSON.parse(r.text);
          assert.ok(body.matches.length > 0);
          return sha256(r.text);
        },
      );

      const warmInst = cloneEnv("warm");
      await runWorker(warmInst.inst, "GET", "/v1/search?q=news");
      await measureWarm(
        "registry",
        "registry-search-warm",
        5,
        () => runWorker(warmInst.inst, "GET", "/v1/search?q=news"),
        (r) => {
          assert.equal(r.status, 200);
          return sha256(r.text);
        },
      );

      await measureWarm(
        "registry",
        "registry-home-warm",
        5,
        () => runWorker(warmInst.inst, "GET", "/"),
        (r) => {
          assert.equal(r.status, 200);
          // Strip dynamic relative timestamps / nonce if any; HTML home is deterministic
          return sha256(r.text);
        },
      );
      warmInst.cleanup();

      await measureCold(
        "registry",
        "registry-stats-cold",
        async (i) => cloneColdDb(`st-${i}`),
        ({ dbPath }) => runColdWorker(dbPath, "GET", "/v1/stats"),
        (r) => {
          assert.equal(r.status, 200);
          const { generated: _g, installs, ...rest } = JSON.parse(r.text);
          const { countedAt: _ca, ...stableInstalls } = installs ?? {};
          return sha256(JSON.stringify({ ...rest, installs: stableInstalls }));
        },
      );

      const batchReports = { reports: seededHashes.slice(0, 50).map((hash) => ({ hash, outcome: "ok" })) };
      await measureCold(
        "registry",
        "registry-reports-batch-50",
        async (i) => cloneEnv(`rep-${i}`),
        async ({ inst }) => {
          const res = await runWorker(inst, "POST", "/v1/reports", batchReports);
          const vers = inst.raw
            .prepare("SELECT hash, status, confirmations, oks, bad, reporters FROM versions ORDER BY hash")
            .all();
          return { ...res, vers };
        },
        (r) => {
          assert.equal(r.status, 200);
          assert.equal(JSON.parse(r.text).accepted, 50);
          return sha256(JSON.stringify({ text: r.text, vers: r.vers }));
        },
      );

      const claimsInst = cloneEnv("claims");
      await measureWarm(
        "registry",
        "registry-claims-20",
        3,
        () => runWorker(claimsInst.inst, "GET", "/v1/claims"),
        (r) => {
          assert.equal(r.status, 200);
          const body = JSON.parse(r.text);
          assert.equal(body.wanted.length, 20);
          return sha256(r.text);
        },
      );
      claimsInst.cleanup();

      await measureCold(
        "registry",
        "registry-cron-recount",
        async (i) => cloneEnv(`cron-${i}`),
        async ({ inst }) => {
          inst.resetStats();
          await worker.scheduled({ scheduledTime: FIXED_NOW }, { DB: inst.db, ADMIN_TOKEN: ADMIN, SALT: "bench-salt" });
          const vers = inst.raw
            .prepare("SELECT hash, status, confirmations, oks, bad, reporters FROM versions ORDER BY hash")
            .all();
          return { d1: { ...inst.stats }, vers };
        },
        (r) => sha256(JSON.stringify(r.vers)),
      );
    } finally {
      Date.now = origDateNow;
    }
  }

  assert.ok(results.length > 0, "no workloads matched");
  const revision =
    values.revision ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  const report = {
    repo,
    revision,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    sourceSha256: computeSourceSha256(repo),
    results,
  };
  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  if (values.out) {
    mkdirSync(dirname(resolve(values.out)), { recursive: true });
    writeFileSync(resolve(values.out), jsonText);
  }
  console.log(jsonText);
} finally {
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
}
