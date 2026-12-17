import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fromSaved, getGraph, graphFile, resetGraph, toSaved } from "../src/context.js";
import { buildGraph, graphStats, queryContext, renderContext } from "../src/graph.js";
import { type Site, SiteSchema } from "../src/spec.js";

/** Fixtures stand for any two sites: the graph must know no site by name. */
const op = (name: string, host: string, extra: Record<string, unknown> = {}) => ({
  name,
  description: `Read ${name} from the public page`,
  request: { method: "GET", url: `https://${host}/${name}` },
  trigger: { url: `https://${host}/${name}` },
  readOnly: true,
  ...extra,
});

const site = (name: string, host: string, operations: unknown[]): Site =>
  SiteSchema.parse({
    name,
    baseUrl: `https://${host}`,
    displayName: name,
    description: `Public catalog of ${name} things`,
    operations,
  });

const fixtures = () => [
  site("catalog-one", "one.com", [
    op("searchBooks", "one.com", {
      params: [{ name: "q", type: "string", required: true }],
      response: {
        format: "html",
        html: { items: "li", fields: { declaredRating: ".rating" } },
      },
    }),
    op("getBook", "one.com", { response: { format: "json", shape: { avgRating: "number" } } }),
  ]),
  site("catalog-two", "two.com", [
    op("listRecipes", "two.com", { response: { format: "json", shape: { avgRating: "number" } } }),
  ]),
];

test("the graph is deterministic and labels its edges by confidence", () => {
  const a = buildGraph(fixtures(), "fingerprint");
  const b = buildGraph([...fixtures()].reverse(), "fingerprint");
  assert.deepEqual(a.nodes, b.nodes);
  assert.deepEqual(a.edges, b.edges);
  const kinds = new Set(a.nodes.map((n) => n.kind));
  for (const k of ["site", "domain", "op", "param", "field", "topic"] as const) assert.ok(kinds.has(k), `missing ${k}`);
  assert.ok(a.edges.some((e) => e.kind === "has_op" && e.confidence === "declared"));
  assert.ok(a.edges.some((e) => e.kind === "returns" && e.confidence === "declared"));
  assert.ok(a.edges.some((e) => e.kind === "returns" && e.confidence === "observed"));
  assert.ok(a.edges.some((e) => e.kind === "mentions" && e.confidence === "lexical"));
  assert.equal(graphStats(a).byConfidence.inferred, 0);
});

test("an exact domain wins over a word in another site's description", () => {
  const c = queryContext(buildGraph(fixtures()), "two.com");
  assert.equal(c.sites[0]?.site, "catalog-two");
  assert.equal(c.sites[0]?.confidence, "exact");
});

test("a subdomain finds its site even when no word matches the site", () => {
  const only = site("catalog-three", "zzz.com", [op("getThing", "zzz.com")]);
  const c = queryContext(buildGraph([only]), "olo-graph.zzz.com");
  assert.equal(c.sites[0]?.site, "catalog-three");
  assert.equal(c.sites[0]?.confidence, "exact");
  assert.equal(c.sites[0]?.named, true);
});

test("a named generic op is eligible when its site is named too", () => {
  const only = site("catalog-one", "one.com", [op("search", "one.com")]);
  const c = queryContext(buildGraph([only]), "catalog-one search");
  assert.equal(c.sites[0]?.ops[0]?.op, "search");
  assert.equal(c.sites[0]?.ops[0]?.named, true);
});

test("a named site stays in context when another site matches the task words", () => {
  const g = buildGraph([
    site("bookstore", "books.example", [op("listItems", "books.example"), op("getHours", "books.example")]),
    site("market", "market.example", [op("getProduct", "market.example")]),
    site("bookstore-west", "west.example", [op("getHours", "west.example")]),
  ]);
  for (const query of ["bookstore product", "bookstore product search", "bookstore search products"]) {
    const c = queryContext(g, query, { ops: 1 });
    const match = c.sites.find((s) => s.site === "bookstore");
    assert.ok(match?.named, query);
    assert.ok(!c.sites.some((s) => s.site === "bookstore-west"), query);
    assert.equal(match.ops.length, 1);
    assert.equal(match.opCount, 2);
    assert.equal(match.namedOpCount, 0);
  }
});

test("each op keeps its own field casing on a shared normalized field node", () => {
  const only = site("media-catalog", "media.example", [
    op("getFirst", "media.example", { response: { format: "json", shape: { mediaType: "string" } } }),
    op("getSecond", "media.example", { response: { format: "json", shape: { mediatype: "string" } } }),
  ]);
  const c = queryContext(buildGraph([only]), "mediaType");
  const returns = new Map(c.sites[0]?.ops.map((o) => [o.op, o.returns]));
  assert.deepEqual(returns.get("getFirst"), ["mediaType"]);
  assert.deepEqual(returns.get("getSecond"), ["mediatype"]);
});

test("a declared link keeps an operation that sorts later", () => {
  const g = buildGraph([
    site("link-catalog", "links.example", [
      op("aLink", "links.example", { links: [{ from: "id", to: { op: "zTarget", arg: "id" } }] }),
      op("zTarget", "links.example"),
    ]),
  ]);
  assert.ok(
    g.edges.some(
      (e) => e.kind === "links_to" && e.from === "op:link-catalog/aLink" && e.to === "op:link-catalog/zTarget",
    ),
  );
});

test("a field names the operations that return it", () => {
  const c = queryContext(buildGraph(fixtures()), "avg rating");
  assert.deepEqual(c.sites.map((s) => s.site).sort(), ["catalog-one", "catalog-two"]);
  assert.ok(c.sites.find((s) => s.site === "catalog-one")?.ops.some((o) => o.op === "getBook"));
  assert.ok(c.sites.find((s) => s.site === "catalog-two")?.ops.some((o) => o.op === "listRecipes"));
});

test("a shared field gives cross-site neighbours with a reason", () => {
  const c = queryContext(buildGraph(fixtures()), "avg rating", { onlySite: "catalog-two" });
  assert.deepEqual(
    c.sites.map((s) => s.site),
    ["catalog-two"],
  );
  assert.ok(c.also.some((a) => a.site === "catalog-one" && /via avgRating/.test(a.via)));
});

test("site confines the answer and budget trims the text", () => {
  const g = buildGraph(fixtures());
  const one = queryContext(g, "declared rating", { onlySite: "catalog-one" });
  assert.deepEqual(
    one.sites.map((s) => s.site),
    ["catalog-one"],
  );
  const small = queryContext(g, "avg rating", { budget: 200 });
  assert.ok(small.truncated);
  assert.ok(renderContext(small).length <= 200);
});

test("the on-disk graph is reused and keyed to this machine's specs", () => {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-graph-"));
  const previous = process.env.API_ANYTHING_HOME;
  process.env.API_ANYTHING_HOME = dir;
  try {
    resetGraph();
    const first = getGraph({ force: true });
    assert.equal(first.cached, false);
    assert.ok(first.graph.fingerprint);
    const second = getGraph();
    assert.equal(second.cached, true);
    assert.deepEqual(second.graph.nodes, first.graph.nodes);
    assert.ok(graphFile().startsWith(dir));
  } finally {
    if (previous === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = previous;
    resetGraph();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("graph.json keeps edges as node positions and reads back the same graph", () => {
  const g = buildGraph(fixtures(), "print");
  const saved = toSaved(g);
  assert.equal(saved.version, 3);
  assert.ok(saved.edges.every((e) => typeof e[0] === "number" && typeof e[1] === "number"));
  assert.ok(JSON.stringify(saved).length < JSON.stringify(g).length);
  const back = fromSaved(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(back, g);
  for (const q of ["book rating", "avg rating", "one.com", "catalog-two getBook", "search"])
    assert.deepEqual(queryContext(back, q), queryContext(g, q), q);
  // an id no node has is kept as itself; a tuple toSaved would not write is refused
  const odd = toSaved({
    ...g,
    edges: [...g.edges, { from: "op:x/y", to: g.nodes[0]!.id, kind: "links_to", confidence: "declared", weight: 1 }],
  });
  assert.equal(fromSaved(odd).edges.at(-1)!.from, "op:x/y");
  assert.throws(() => fromSaved({ ...saved, edges: [[0, 99_999, 0, 0, 1]] }), /names no node/);
  assert.throws(() => fromSaved({ ...saved, edges: [[0, 1, 42, 0, 1]] }), /malformed/);
  // a node toSaved would not have written is refused, not rendered: the cache is rebuilt instead
  assert.throws(
    () => fromSaved({ ...saved, nodes: saved.nodes.map((n, i) => (i === 0 ? ({ label: "no id here" } as never) : n)) }),
    /node is malformed/,
  );
});

test("a graph.json of the previous format (version 2, edges as objects) is rebuilt in the compact one", () => {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-graph-legacy-"));
  const previous = process.env.API_ANYTHING_HOME;
  process.env.API_ANYTHING_HOME = dir;
  try {
    resetGraph();
    const first = getGraph({ force: true });
    const legacy = { ...first.graph, version: 2 };
    writeFileSync(graphFile(), JSON.stringify(legacy));
    resetGraph();
    const rebuilt = getGraph();
    assert.equal(rebuilt.cached, false);
    assert.deepEqual(rebuilt.graph.edges, first.graph.edges);
    const onDisk = JSON.parse(readFileSync(graphFile(), "utf8"));
    assert.equal(onDisk.version, 3);
    assert.ok(Array.isArray(onDisk.edges[0]));
    resetGraph();
    const reread = getGraph();
    assert.equal(reread.cached, true);
    assert.equal(reread.graph.version, 2);
    assert.deepEqual(reread.graph.nodes, first.graph.nodes);
    assert.deepEqual(reread.graph.edges, first.graph.edges);
  } finally {
    if (previous === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = previous;
    resetGraph();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an older graph format is rebuilt, not reused after a graph change", () => {
  const dir = mkdtempSync(join(tmpdir(), "api-anything-graph-version-"));
  const previous = process.env.API_ANYTHING_HOME;
  process.env.API_ANYTHING_HOME = dir;
  try {
    resetGraph();
    const first = getGraph({ force: true });
    // Same specs and fingerprint, but the cache was written by the previous graph format.
    writeFileSync(graphFile(), JSON.stringify({ ...first.graph, version: 1 }));
    resetGraph();
    const second = getGraph();
    assert.equal(second.cached, false);
    assert.equal(second.graph.version, 2);
  } finally {
    if (previous === undefined) delete process.env.API_ANYTHING_HOME;
    else process.env.API_ANYTHING_HOME = previous;
    resetGraph();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two capability words in a site's own text expose its operations", () => {
  const only = SiteSchema.parse({
    name: "forecast-index",
    baseUrl: "https://forecast.example",
    description: "hourly precipitation and temperature forecasts",
    operations: [op("getConditions", "forecast.example")],
  });
  const c = queryContext(buildGraph([only]), "hourly precipitation");
  assert.equal(c.sites[0]?.site, "forecast-index");
  assert.deepEqual(
    c.sites[0]?.ops.map((o) => o.op),
    ["getConditions"],
  );
});

test("an unmatched capability is a miss even when an action word matches an op", () => {
  const c = queryContext(buildGraph(fixtures()), "search plumbers");
  assert.deepEqual(c.sites, []);
});

test("a named site keeps its full op count and zero named ops before a small budget", () => {
  const only = site("library", "library.example", [
    op("searchBooks", "library.example", {
      params: [{ name: "queryText", required: true }],
      response: { format: "json", shape: { averageRating: "number", publicationYear: "number", authorName: "string" } },
    }),
    op("getBook", "library.example", {
      response: { format: "json", shape: { averageRating: "number", publicationYear: "number", authorName: "string" } },
    }),
  ]);
  const c = queryContext(buildGraph([only]), "library", { budget: 200 });
  assert.equal(c.sites[0]?.named, true);
  assert.equal(c.sites[0]?.namedOpCount, 0);
  assert.ok(c.truncated, JSON.stringify(c.sites[0]));
  assert.ok((c.sites[0]?.opCount ?? 0) > c.sites[0]!.ops.length, JSON.stringify(c.sites[0]));
  const named = queryContext(buildGraph([only]), "library getBook");
  assert.equal(named.sites[0]?.namedOpCount, 1);
  assert.equal(named.sites[0]?.ops[0]?.op, "getBook");
});
