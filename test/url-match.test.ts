/**
 * A page's address to the installed reads it is (url-match.ts), and where it is used: `resolve <url>`,
 * `call <url>`, and the candidates find_context and find_sites add. The address stays on this machine.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer as httpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { resetGraph } from "../src/context.js";
import { DEADLINE } from "../src/deadline.js";
import { fillTrigger } from "../src/heal.js";
import { requestArgs } from "../src/http.js";
import { matchUrl as exported } from "../src/index.js";
import { createServer } from "../src/mcp.js";
import { withNextRequest } from "../src/serve.js";
import { parseSite, type Site } from "../src/spec.js";
import { saveSite } from "../src/store.js";
import { addressOf, matchUrl, shownMatch, shownQuery } from "../src/url-match.js";
import { cliProcess, cli as runCli } from "./fixture/cli-run.js";
import { cpuMs, STOPPED_CPU_MS } from "./fixture/cpu.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const bundled: Site[] = readdirSync(join(root, "sites"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => parseSite(JSON.parse(readFileSync(join(root, "sites", f), "utf8"))));

type OpIn = { name: string; trigger: string; params?: Record<string, unknown>[]; write?: boolean; more?: object };
const siteOf = (name: string, baseUrl: string, ops: OpIn[], more: object = {}): Site =>
  parseSite({
    name,
    baseUrl,
    ...more,
    operations: ops.map((o) => ({
      name: o.name,
      description: `${o.name} of ${name}`,
      readOnly: !o.write,
      request: { method: o.write ? "POST" : "GET", url: `${baseUrl}/api/${o.name}` },
      trigger: { url: o.trigger },
      params: o.params ?? [],
      ...o.more,
    })),
  });
/** What an address is, as `op{args}`. */
const at = (address: string, ...sites: Site[]) =>
  matchUrl(address, sites).map((m) => `${m.op}${JSON.stringify(m.args)}`);

// Reads whose address packs several args into one key or path segment (`filter=from:{from},until:{to}`): not taken apart.
const PACKED = [
  "arxiv.countPapers arxiv.queryPapers clinicaltrials.countStudies clinicaltrials.searchStudies crossref.countWorks",
  "crossref.searchWorks europepmc.countArticles europepmc.getArticle europepmc.searchArticles fda.countReactions",
  "fda.searchAdverseEvents fda.searchRecalls freesound.listPackSounds govinfo.getBill govinfo.listBillActions",
  "govinfo.listBillVersions govinfo.listRelatedBills idealista.countHomes idealista.searchDistrict idealista.searchHomes",
  "maven.getPom maven.listDependencies myntra.countResults myntra.searchFilters myntra.searchProducts",
].flatMap((l) => l.split(" "));
// Read back without these args: the page's `p[]=` holds a filter or a price limit.
const PRICE_LOST = new Set(["flipkart.countResults", "flipkart.searchFilters", "flipkart.searchProducts"]);

/** An address without the query pairs whose hole nothing filled: an optional param with no value has no place in a real one. */
const filledOnly = (url: string): string => {
  const [address, ...fragment] = url.split("#");
  const [page, query] = [address!.split("?")[0]!, address!.split("?").slice(1).join("?")];
  const pairs = query.split("&").filter((x) => x && !/\{\w+\}/.test(x));
  return [page + (pairs.length ? `?${pairs.join("&")}` : ""), ...fragment].join("#");
};

test("every bundled read's page, filled with its example args, is that read again with equal args", (t) => {
  const missed: string[] = [];
  let checked = 0;
  let read = 0;
  // which read a page is, not how long a check takes on a busy machine
  const was = DEADLINE.args;
  DEADLINE.args = 30_000;
  t.after(() => {
    DEADLINE.args = was;
  });
  for (const site of bundled)
    for (const op of site.operations.filter((o) => o.readOnly)) {
      checked++;
      const name = `${site.name}.${op.name}`;
      const holes = new Set([...op.trigger.url.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
      // a private site's spec keeps no example: an id stands in
      const values: Record<string, unknown> = Object.fromEntries(
        op.params.flatMap((p) => {
          const v = p.example ?? p.default ?? (p.required && holes.has(p.name) ? "460000000012345" : undefined);
          return v === undefined ? [] : [[p.name, v]];
        }),
      );
      const url = filledOnly(fillTrigger(op.trigger, values).url);
      const m = matchUrl(url, bundled).find((x) => x.site === site.name && x.op === op.name);
      // typed into the page, or picked there: no address says it, so none may be taken for this read
      if (op.params.some((p) => p.required && p.default === undefined && !holes.has(p.name))) {
        assert.equal(m, undefined, `${name} lacks a required arg`);
        continue;
      }
      if (!m) {
        missed.push(name);
        continue;
      }
      assert.deepEqual(requestArgs(op, { ...values, ...m.args }), requestArgs(op, values), name);
      // every value the address holds is given, not left to a default
      for (const h of holes)
        if (values[h] !== undefined && values[h] !== "" && !(PRICE_LOST.has(name) && /Price$/.test(h)))
          assert.ok(h in m.args, `${name} ${h}`);
      read++;
    }
  assert.ok(checked > 900 && read > 700, `${read} of ${checked}`);
  assert.deepEqual(missed.sort(), PACKED);
});

test("an address the README or the docs call is a page of one site's reads, so the command runs as printed", () => {
  const docs = ["README.md", "INSTALL.md", ...readdirSync(join(root, "docs")).map((f) => `docs/${f}`)];
  const called = docs
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) => [
      ...readFileSync(join(root, f), "utf8").matchAll(
        /api-anything call ['"]?(https?:[^\s'"`]+|[\w.-]+\.\w+\/[^\s'"`]+)/g,
      ),
    ])
    .map((m) => m[1]!);
  assert.ok(called.length >= 2, "the README's own example is among them");
  for (const address of new Set(called))
    assert.equal(new Set(matchUrl(address, bundled).map((m) => m.site)).size, 1, address);
});

test("of the reads that share a page, the one a person means is first", () => {
  for (const [address, op] of [
    ["https://www.google.com/maps/search/ramen+in+vancouver", "searchPlaces"],
    ["https://github.com/milvus-io/milvus", "getRepo"],
    ["https://www.goodreads.com/book/show/77566", "getBook"],
    ["https://en.wikipedia.org/wiki/Ada_Lovelace", "getArticleText"],
    ["https://finance.yahoo.com/quote/AAPL/", "getQuote"],
    ["https://pypi.org/project/requests/", "getProject"],
    ["https://news.ycombinator.com/item?id=8863", "getItem"],
    ["https://apps.apple.com/us/app/id324684580", "getApp"],
    ["https://apps.apple.com/us/app/id324684580?see-all=reviews", "getReviews"],
    // the path says which
    ["https://www.youtube.com/@NASA/videos", "listChannelVideos"],
    ["https://musicbrainz.org/release/fba5f8fe-c6c8-4511-8562-c9febf482674", "getRelease"],
    ["https://www.espn.com/nba/team/schedule/_/name/lal", "teamSchedule"],
    // a count is never first
    ["https://www.trustpilot.com/review/www.apple.com", "listReviews"],
    ["https://www.autotrader.ca/cars/honda/civic", "searchCars"],
    // an id, not words to search for
    ["https://www.myntra.com/46802735", "getProduct"],
    ["https://www.myntra.com/running-shoes", "searchProducts"],
  ] as const)
    assert.equal(matchUrl(address, bundled)[0]?.op, op, address);
});

test("a title beside an id, as a browser's address bar has it, is no part of the page", () => {
  for (const [address, op, args] of [
    ["https://www.goodreads.com/book/show/35959740-circe", "getBook", { bookId: "35959740" }],
    ["https://www.goodreads.com/book/show/11588.The_Shining", "getBook", { bookId: "11588" }],
    ["https://store.steampowered.com/app/504230/Celeste/?snr=1", "getApp", { appid: "504230" }],
    ["https://stackoverflow.com/questions/11227809/why-is-it-faster", "getQuestion", { questionId: "11227809" }],
    ["https://apps.apple.com/us/app/spotify-music/id324684580", "getApp", { country: "us", appId: "324684580" }],
  ] as const) {
    const [first] = matchUrl(address, bundled);
    assert.equal(first?.op, op, address);
    for (const [k, v] of Object.entries(args)) assert.equal(String(first!.args[k]), v, address);
  }
  // beside anything but an id, one more segment is another page
  const s = siteOf("s", "https://code.example", [
    { name: "getRepo", trigger: "https://code.example/{owner}/{repo}", params: [{ name: "owner" }, { name: "repo" }] },
    { name: "getItem", trigger: "https://code.example/item/{id}", params: [{ name: "id", pattern: "[0-9]+" }] },
    { name: "getNotes", trigger: "https://code.example/item/{id}/notes", params: [{ name: "id" }] },
    { name: "getSlug", trigger: "https://code.example/post/{slug}", params: [{ name: "slug" }] },
  ]);
  const ops = (path: string) => matchUrl(`https://code.example${path}`, [s]).map((m) => m.op);
  assert.deepEqual(ops("/ann/tool/issues"), []);
  assert.deepEqual(ops("/item/7/notes"), ["getNotes"]);
  assert.deepEqual(ops("/item/7/reviews"), [], "a plain word is a page of the site");
  assert.deepEqual(ops("/item/7/A-Title"), ["getItem"]);
  assert.deepEqual(ops("/item/7/a-title/more"), []);
  assert.deepEqual(ops("/item/a-title"), ["getRepo"]);
  assert.deepEqual(
    matchUrl("https://code.example/post/7-ways", [s])[0]!.args,
    { slug: "7-ways" },
    "text it takes whole",
  );
  // a read that takes the address as it stands is before one that cuts a title off it
  assert.equal(matchUrl("https://www.myntra.com/7-days", bundled)[0]?.op, "searchProducts");
  // a word is a page of the site however it is encoded, and beside a model or a slug that may be a number
  assert.deepEqual(matchUrl("https://www.goodreads.com/book/show/35959740/%72eviews", bundled), []);
  assert.deepEqual(matchUrl("https://www.autoscout24.com/lst/bmw/320/used-cars", bundled), []);
  // one title at most, before the id or behind it, at the root too, and for an id that is typed a number
  const ids = siteOf("ids", "https://a.example", [
    { name: "getArticle", trigger: "https://a.example/article/{id}", params: [{ name: "id", pattern: "[0-9]+" }] },
    { name: "getRoot", trigger: "https://a.example/{id}", params: [{ name: "id", pattern: "[0-9]+" }] },
    { name: "getNumber", trigger: "https://a.example/number/{id}", params: [{ name: "id", type: "number" }] },
  ]);
  const got = (path: string) => matchUrl(`https://a.example${path}`, [ids]).map((m) => [m.op, m.args.id]);
  assert.deepEqual(got("/article/7-days-of-summer/234"), [["getArticle", "234"]]);
  assert.deepEqual(got("/article/7-days-of-summer/reader-comments"), []);
  assert.deepEqual(got("/A-Title/7"), [["getRoot", "7"]]);
  assert.deepEqual(got("/7/A-Title"), [["getRoot", "7"]]);
  assert.deepEqual(got("/number/7-Circe"), [["getNumber", 7]]);
});

test("no site's page is answered by a count or a filter list while another read has it", () => {
  for (const site of bundled)
    for (const op of site.operations) {
      const examples = Object.fromEntries(op.params.map((p) => [p.name, p.example ?? p.default ?? "1"]));
      const found = matchUrl(fillTrigger(op.trigger, examples).url, [site]);
      const last = (name: string) => /^count|(Count|Counts|Filters|Metadata|Summary)$/.test(name);
      if (found.some((m) => !last(m.op))) assert.ok(!last(found[0]!.op), `${site.name}: ${found.map((m) => m.op)}`);
    }
});

test("host, scheme, slash, extra query and fragment", () => {
  const s = siteOf("s", "https://www.shop.example", [
    { name: "item", trigger: "https://www.shop.example/item/A-{id}", params: [{ name: "id" }] },
    {
      name: "search",
      trigger: "https://www.shop.example/search?q={q}&kind=all&page={page}",
      params: [{ name: "q" }, { name: "page", type: "number", required: false, default: 1 }],
    },
    { name: "user", trigger: "https://www.shop.example/@{handle}", params: [{ name: "handle" }] },
    {
      name: "route",
      trigger: "https://app.shop.example/#/pairs/{a},{b}?view={v}",
      params: [{ name: "a" }, { name: "b" }, { name: "v", required: false }],
    },
  ]);
  for (const u of [
    "https://www.shop.example/item/A-7",
    "http://shop.example/item/A-7/",
    "HTTPS://WWW.SHOP.EXAMPLE/item/A-7?ref=mail#reviews",
    "shop.example/item/A-7",
    " https://user:pw@shop.example:443/item/A-7 ",
  ])
    assert.deepEqual(at(u, s), ['item{"id":"7"}'], u);
  for (const u of [
    "https://shop.example/item/B-7",
    "https://shop.example/item/A-",
    "https://shop.example/item/A-7/reviews",
    "https://shop.example/Item/A-7",
    "https://shop.example:8443/item/A-7",
    "https://eu.shop.example/item/A-7",
    "https://shop.example.evil.test/item/A-7",
    "ftp://shop.example/item/A-7",
    "item A-7",
    "",
  ])
    assert.deepEqual(at(u, s), [], u);
  assert.deepEqual(at("https://shop.example/search?utm=x&kind=all&q=red+shoes&page=2", s), [
    'search{"q":"red shoes","page":2}',
  ]);
  assert.deepEqual(at("https://shop.example/search?kind=all&q=red", s), ['search{"q":"red"}']);
  // a literal query param that differs or is missing, a required one that is missing or empty
  for (const q of ["q=red", "q=red&kind=new", "kind=all", "kind=all&q="])
    assert.deepEqual(at(`https://shop.example/search?${q}`, s), [], q);
  assert.deepEqual(at("https://shop.example/@ann", s), ['user{"handle":"ann"}']);
  // a hash route is a page; two readings of its text are none
  assert.deepEqual(at("https://app.shop.example/#/pairs/x,y?view=wide", s), ['route{"a":"x","b":"y","v":"wide"}']);
  assert.deepEqual(at("https://app.shop.example/#/pairs/x,y,z", s), []);
  assert.deepEqual(at("https://app.shop.example/", s), []);
});

test("a literal query value that does not percent-decode still reads its pluses as spaces", () => {
  const s = siteOf("s", "https://shop.example", [
    { name: "sale", trigger: "https://shop.example/search?tag=100%+off&q={q}", params: [{ name: "q" }] },
  ]);
  assert.deepEqual(at("https://shop.example/search?tag=100%+off&q=tea", s), ['sale{"q":"tea"}']);
});

test("encoded values, slashes and unicode are decoded once", () => {
  const s = siteOf("s", "https://docs.example", [
    { name: "tag", trigger: "https://docs.example/tag/{t}", params: [{ name: "t" }] },
    { name: "page", trigger: "https://docs.example/{lang}/docs/{path}", params: [{ name: "lang" }, { name: "path" }] },
    {
      name: "pkg",
      trigger: "https://docs.example/pkg/{name}/v/{v}",
      params: [{ name: "name", example: "@org/kit" }, { name: "v" }],
    },
    { name: "same", trigger: "https://docs.example/x/{c}/y/{c}", params: [{ name: "c" }] },
    {
      name: "archived",
      trigger: "https://docs.example/web/{url}",
      params: [{ name: "url", example: "https://a.example/" }],
    },
  ]);
  const cases: [string, string[]][] = [
    ["/tag/caf%C3%A9%20au%20lait", ['tag{"t":"café au lait"}']],
    ["/tag/東京", ['tag{"t":"東京"}']],
    ["/tag/a%2Fb", ['tag{"t":"a/b"}']],
    ["/tag/100%2525", ['tag{"t":"100%25"}']],
    ["/tag/50%-off", ['tag{"t":"50%-off"}']],
    ["/tag/C++", ['tag{"t":"C++"}']],
    // only a param shown to hold slashes takes several segments
    ["/tag/a/b", []],
    ["/en/docs/Web/API/fetch/", ['page{"lang":"en","path":"Web/API/fetch"}']],
    ["/pkg/@org/kit/v/1", ['pkg{"name":"@org/kit","v":"1"}']],
    ["/pkg/%40org%2Fkit/v/1", ['pkg{"name":"@org/kit","v":"1"}']],
    ["/x/k/y/k", ['same{"c":"k"}']],
    ["/x/k/y/j", []],
    // an address inside the path keeps its own query and slash
    ["/web/https://b.example/p/?id=5", ['archived{"url":"https://b.example/p/?id=5"}']],
  ];
  for (const [path, want] of cases) assert.deepEqual(at(`https://docs.example${path}`, s), want, path);
});

test("reads that share an address are all returned, the most specific template first", () => {
  const s = siteOf("s", "https://code.example", [
    { name: "file", trigger: "https://code.example/{owner}/{repo}", params: [{ name: "owner" }, { name: "repo" }] },
    { name: "langs", trigger: "https://code.example/{owner}/{repo}", params: [{ name: "owner" }, { name: "repo" }] },
    { name: "topic", trigger: "https://code.example/topics/{t}", params: [{ name: "t" }] },
    { name: "star", trigger: "https://code.example/topics/{t}", params: [{ name: "t" }], write: true },
    {
      name: "list",
      trigger: "https://code.example/topics/{t}/{sort}",
      params: [{ name: "t" }, { name: "sort", required: false, default: "hot" }],
    },
  ]);
  const got = matchUrl("https://code.example/topics/ai", [s]);
  assert.deepEqual(
    got.map((m) => m.op),
    ["topic", "list", "file", "langs"],
  );
  assert.equal(got[0]!.description, "topic of s");
  assert.deepEqual(got[1]!.args, { t: "ai" }, "a param left out is left to its default");
  // a write is never offered, alone or beside reads
  assert.deepEqual(
    matchUrl("https://code.example/x", [
      siteOf("w", "https://code.example", [{ name: "post", trigger: "https://code.example/x", write: true }]),
    ]),
    [],
  );
  assert.deepEqual(
    matchUrl("https://github.com/octocat/Hello-World", bundled).map((m) => m.op),
    ["getRepo", "getLanguages"],
  );
  assert.equal(exported, matchUrl);
});

test("an alias stands for the site's own domain, and for no other host of it", () => {
  const ops = [
    { name: "title", trigger: "https://www.films-cdn.example/title/{id}", params: [{ name: "id" }] },
    { name: "api", trigger: "https://api.films-cdn.example/title/{id}", params: [{ name: "id" }] },
  ];
  const s = siteOf("films", "https://www.films-cdn.example", ops, { aliases: ["films.example"] });
  assert.deepEqual(at("https://www.films.example/title/tt1", s), ['title{"id":"tt1"}']);
  assert.deepEqual(at("https://api.films.example/title/tt1", s), ['api{"id":"tt1"}']);
  assert.deepEqual(at("https://myfilms.example/title/tt1", s), []);
  assert.deepEqual(
    at("https://www.films.example/title/tt1", siteOf("films", "https://www.films-cdn.example", ops)),
    [],
  );
});

test("a value its param refuses is no match, and a slow pattern costs only its own site", () => {
  const params = (p: object) => [{ name: "id", ...p }];
  const page = "https://a.example/i/{id}";
  const s = siteOf("s", "https://a.example", [
    { name: "digits", trigger: page, params: params({ pattern: "[0-9]+" }) },
    { name: "listed", trigger: page, params: params({ enum: ["x", "12"] }) },
    { name: "bounded", trigger: page, params: params({ type: "number", min: 1, max: 10 }) },
  ]);
  assert.deepEqual(at("https://a.example/i/7", s), ['digits{"id":"7"}', 'bounded{"id":7}']);
  assert.deepEqual(at("https://a.example/i/12", s), ['digits{"id":"12"}', 'listed{"id":"12"}']);
  assert.deepEqual(at("https://a.example/i/7x", s), []);
  // an id past 2^53 keeps its digits, and stays JSON
  const big = siteOf("b", "https://a.example", [{ name: "big", trigger: page, params: params({ type: "number" }) }]);
  assert.deepEqual(at("https://a.example/i/12345678901234567890", big), ['big{"id":"12345678901234567890"}']);

  const slow = siteOf(
    "slow",
    "https://a.example",
    ["one", "two", "three"].map((name) => ({ name, trigger: page, params: params({ pattern: "(a+)+" }) })),
  );
  const any = siteOf("any", "https://a.example", [{ name: "any", trigger: page, params: params({}) }]);
  const before = cpuMs();
  assert.deepEqual(
    matchUrl(`https://a.example/i/${"a".repeat(60)}!`, [slow, any]).map((m) => m.op),
    ["any"],
  );
  assert.ok(cpuMs() - before < STOPPED_CPU_MS);
});

test("an address thousands of characters long is matched in time that grows with its length", () => {
  const s = siteOf("s", "https://a.example", [
    { name: "pair", trigger: "https://a.example/{a}-to-{b}", params: [{ name: "a" }, { name: "b" }] },
    { name: "deep", trigger: "https://a.example/d/{path}", params: [{ name: "path" }] },
  ]);
  const started = performance.now();
  for (const text of ["-to-".repeat(50_000), "-to".repeat(50_000), "/".repeat(200_000), "%2".repeat(50_000)])
    assert.deepEqual(at(`https://a.example/${text}`, s, ...bundled), [], text.slice(0, 8));
  const long = "a/".repeat(50_000);
  assert.equal(matchUrl(`https://a.example/d/${long}`, [s])[0]!.args.path, long.slice(0, -1));
  assert.equal(matchUrl(`https://arxiv.org/abs/1706.03762?x=${"y".repeat(200_000)}`, bundled).length, 1);
  assert.ok(performance.now() - started < 10_000);
});

test("what an answer shows of an address and its args holds no credential", () => {
  assert.equal(shownQuery("https://ann:pw@a.example/p?token=tok_dummy_1#frag"), "https://a.example/p");
  assert.equal(shownQuery("a.example/p?t=tok_dummy_1"), "a.example/p");
  assert.equal(shownQuery("what is new? #1"), "what is new? #1");
  assert.equal(addressOf("book ratings"), undefined);
  const m = { site: "s", op: "o", args: { id: "7", token: randomBytes(16).toString("hex") } };
  assert.deepEqual(shownMatch(m), { ...m, args: { id: "7", token: "[redacted]" }, redacted: ["token"] });
  assert.equal(shownMatch({ ...m, args: { id: "7" } }).redacted, undefined);
  // an address inside the address, as an archive's is
  const inner = `https://example.org/download?token=${randomBytes(16).toString("hex")}`;
  const [archived] = matchUrl(`https://web.archive.org/web/*/${inner}`, bundled).map(shownMatch);
  assert.ok(archived?.redacted?.length, JSON.stringify(archived));
  assert.ok(!JSON.stringify(archived).includes("token="));
  assert.equal(shownQuery("https://a.example/invite/abc", true), "https://a.example");
  assert.equal(
    shownQuery(`https://web.archive.org/web/*/${inner}`),
    "https://web.archive.org/web/*/https://example.org/download",
  );
});

/* ------------------------------------------------------------ the CLI and MCP, over a real home */

const TOKEN = randomBytes(16).toString("hex");
let home: string;
let web: Server;
let base: string;
/** every request made: to the site, and to the registry (paths under /v1), headers and body included */
const seen: { path: string; whole: string }[] = [];
const envWas = { home: process.env.API_ANYTHING_HOME, registry: process.env.API_ANYTHING_REGISTRY };

before(async () => {
  home = mkdtempSync(join(tmpdir(), "aa-url-"));
  web = httpServer((req, res) => {
    let body = "";
    req.on("data", (d) => {
      body += d;
    });
    req.on("end", () => {
      seen.push({ path: req.url ?? "", whole: JSON.stringify([req.url, req.headers, body]) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url?.startsWith("/v1/search") ? { matches: [] } : { got: req.url }));
    });
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  process.env.API_ANYTHING_HOME = home;
  process.env.API_ANYTHING_REGISTRY = base;
  const id = [{ name: "id", example: "1" }];
  const slot = (name: string) => ({
    request: { method: "GET", url: `${base}/api/${name}?id=1` },
    slots: [{ param: "id", at: ["query:id"] }],
  });
  saveSite(
    siteOf("local", base, [
      { name: "getItem", trigger: `${base}/item/{id}`, params: id, more: slot("getItem") },
      { name: "getUser", trigger: `${base}/user/{id}`, params: id, more: slot("getUser") },
      { name: "getPosts", trigger: `${base}/user/{id}`, params: id, more: slot("getPosts") },
      { name: "buyItem", trigger: `${base}/buy/{id}`, params: id, write: true },
    ]),
  );
  saveSite(
    siteOf("pub", "https://pages.example.com", [
      { name: "getPage", trigger: "https://pages.example.com/p/{id}", params: id },
      { name: "getInvite", trigger: "https://pages.example.com/invite?token={token}", params: [{ name: "token" }] },
      ...["a", "b", "c", "d", "e", "f"].map((n) => ({
        name: `many${n}`,
        trigger: "https://pages.example.com/many/{id}",
        params: id,
      })),
      { name: "sendPage", trigger: "https://pages.example.com/send/{id}", params: id, write: true },
    ]),
  );
});
after(async () => {
  for (const [k, v] of [
    ["API_ANYTHING_HOME", envWas.home],
    ["API_ANYTHING_REGISTRY", envWas.registry],
  ] as const)
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  web.closeAllConnections();
  await new Promise((r) => web.close(r));
  rmSync(home, { recursive: true, force: true });
});

const cli = (...args: string[]) => runCli(home, args);

test("call <url>: the likeliest read is called and the others named; with none, nothing is sent", async () => {
  seen.length = 0;
  const one = await cliProcess(home, ["call", `${base}/item/42?ref=${TOKEN}`, "--min-interval", "0"]);
  assert.equal(one.code, 0, one.stderr);
  const r = JSON.parse(one.stdout);
  assert.deepEqual([r.data, r.resolved], [{ got: "/api/getItem?id=42" }, { site: "local", op: "getItem" }]);
  // k=v replaces what the address holds
  const over = JSON.parse((await cli("call", `${base}/item/42`, "id=43", "--min-interval", "0")).stdout);
  assert.deepEqual(over.data, { got: "/api/getItem?id=43" });
  assert.deepEqual(
    seen.map((x) => x.path),
    ["/api/getItem?id=42", "/api/getItem?id=43"],
  );

  seen.length = 0;
  // several reads: the likeliest is called, and the others are a command away
  const several = await cli("call", `${base}/user/ann?ref=${TOKEN}`, "--min-interval", "0");
  assert.equal(several.code, 0, several.stderr);
  const picked = JSON.parse(several.stdout);
  assert.deepEqual(picked.data, { got: "/api/getUser?id=ann" });
  assert.deepEqual(picked.resolved, {
    site: "local",
    op: "getUser",
    also: ["api-anything call local getPosts id=ann"],
  });
  assert.deepEqual(
    seen.splice(0).map((x) => x.path),
    ["/api/getUser?id=ann"],
  );
  for (const [path, why] of [
    [`/buy/1?ref=${TOKEN}`, "a write's page"],
    [`/nothing?ref=${TOKEN}`, "no op's page"],
  ] as const) {
    const none = await cli("call", `${base}${path}`, "--allow-writes");
    assert.equal(none.code, 1, why);
    assert.deepEqual(JSON.parse(none.stdout).candidates, []);
    assert.match(none.stderr, /^next: .*api-anything learn/m);
    assert.doesNotMatch(none.stdout + none.stderr, new RegExp(TOKEN));
  }
  assert.doesNotMatch(one.stdout + one.stderr + several.stdout + several.stderr, new RegExp(TOKEN));
  assert.deepEqual(seen, []);
});

test("resolve <url> prints each read's ready command, quoted, and sends nothing", async () => {
  seen.length = 0;
  const evil = "x'; touch $(id) `id` &";
  const r = await cliProcess(home, ["resolve", `https://pages.example.com/p/${encodeURIComponent(evil)}`]);
  assert.equal(r.code, 0, r.stderr);
  const { candidates } = JSON.parse(r.stdout);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].args.id, evil);
  // the shell reads the command back as the same words
  if (process.platform !== "win32") {
    const words = await new Promise<string>((done) =>
      execFile("/bin/sh", ["-c", `printf '%s\\n' ${candidates[0].command}`], (_, stdout) => done(stdout)),
    );
    assert.deepEqual(words.trimEnd().split("\n"), ["api-anything", "call", "pub", "getPage", `id=${evil}`]);
  }
  const secret = await cli("resolve", `https://pages.example.com/invite?token=${TOKEN}`);
  assert.deepEqual(JSON.parse(secret.stdout).candidates[0].redacted, ["token"]);
  assert.doesNotMatch(secret.stdout + secret.stderr, new RegExp(TOKEN));
  const none = await cli("resolve", `https://pages.example.com/other/${TOKEN}?t=1`);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /^next: api-anything search example\.com .*api-anything learn/m);
  assert.doesNotMatch(none.stdout + none.stderr, new RegExp(TOKEN));
  assert.equal((await cli("resolve")).code, 1);
  assert.deepEqual(seen, []);
});

test("find_context and find_sites answer an address with its reads, and only its domain leaves the machine", async () => {
  const client = new Client({ name: "probe", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer({ allowWrites: true });
  await server.connect(a);
  await client.connect(b);
  // with the tools listed, the client checks each answer against its output schema
  await client.listTools();
  const ask = async (name: string, query: string, more: object = {}) => {
    const r = await client.callTool({ name, arguments: { query, ...more } });
    const text = (r.content as { text: string }[])[0]!.text;
    assert.doesNotMatch(JSON.stringify(r), new RegExp(TOKEN), `${name} repeats the token`);
    return JSON.parse(text);
  };
  try {
    seen.length = 0;
    for (const tool of ["find_context", "find_sites"]) {
      const one = await ask(tool, `https://ann:${TOKEN}@pages.example.com/p/private-7?ref=${TOKEN}#${TOKEN}`);
      assert.deepEqual(one.candidates, [
        { site: "pub", op: "getPage", description: "getPage of pub", args: { id: "private-7" } },
      ]);
      const call = { tool: "call_operation", args: { site: "pub", op: "getPage", args: { id: "private-7" } } };
      assert.deepEqual(one.nextCall, call);
      assert.match(one.next, /call_operation \{"site":"pub","op":"getPage"/);
      // serve runs the same handler: its answer names the REST request of the step
      const rest = withNextRequest(one, { writes: false, learn: false }) as { nextRequest: unknown };
      assert.deepEqual(rest.nextRequest, {
        method: "POST",
        path: "/v1/call/pub/getPage",
        body: { args: { id: "private-7" } },
      });

      const many = await ask(tool, "pages.example.com/many/3");
      assert.equal(many.candidates.length, 5);
      assert.equal(many.nextCall, undefined);
      assert.match(many.next, /the page of 6 reads .*closest 5/);

      const secret = await ask(tool, `https://pages.example.com/invite?token=${TOKEN}`);
      assert.deepEqual(secret.candidates[0].redacted, ["token"]);
      assert.equal(secret.nextCall, undefined, "a call with the arg left out is no step to run");

      const write = await ask(tool, "https://pages.example.com/send/3");
      assert.equal(write.candidates, undefined);
      const words = await ask(tool, "zzzqqq pages");
      assert.equal(words.candidates, undefined);
    }
    const other = await ask("find_context", "https://pages.example.com/p/7", { site: "local" });
    assert.equal(other.candidates, undefined, "find_context's site narrows the reads too");
    // only find_sites asks the registry: the registrable domain of each address, and nothing else of it
    const paths = [...new Set(seen.map((x) => x.path))];
    assert.deepEqual(paths, ["/v1/search?q=example.com&limit=5", "/v1/search?q=zzzqqq%20pages&limit=5"]);
    for (const x of seen) assert.doesNotMatch(x.whole, new RegExp(`private-7|${TOKEN}|invite|many|ann`));
  } finally {
    await client.close();
    await server.close();
  }
});

test("an address never sends a write, not even one that shares the read's name", async () => {
  const id = [{ name: "id", example: "1" }];
  const at = (path: string) => ({
    request: { method: "GET", url: `${base}${path}?id=1` },
    slots: [{ param: "id", at: ["query:id"] }],
  });
  saveSite(
    siteOf("twice", base, [
      {
        name: "open",
        trigger: `${base}/other/{id}`,
        params: id,
        write: true,
        more: { ...at("/api/write"), request: { method: "POST", url: `${base}/api/write?id=1` } },
      },
      { name: "open", trigger: `${base}/twice/{id}`, params: id, more: at("/api/read") },
    ]),
  );
  seen.length = 0;
  await cli("call", `${base}/twice/7`, "--allow-writes", "--max-tier", "1", "--min-interval", "0");
  assert.deepEqual(
    seen.filter((s) => s.path.startsWith("/api/write")),
    [],
  );
});

test("find_context names no write for an address that is no read's page, and repeats no token in a path", async () => {
  const id = [{ name: "id" }];
  saveSite(
    siteOf("shop", "https://shop.example.net", [
      { name: "buy", trigger: "https://shop.example.net/buy/{id}", params: id, write: true },
    ]),
  );
  saveSite(
    siteOf("club", "https://club.example.org", [
      { name: "getInvite", trigger: "https://club.example.org/join/{token}", params: [{ name: "token" }] },
    ]),
  );
  // the catalog's files are looked at once a second (context.ts), and an earlier test may just have asked
  resetGraph();
  const client = new Client({ name: "probe", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer({ allowWrites: true });
  await server.connect(a);
  await client.connect(b);
  const ask = async (query: string) => {
    const r = await client.callTool({ name: "find_context", arguments: { query } });
    return JSON.parse((r.content as { text: string }[])[0]!.text);
  };
  try {
    const buy = await ask("https://shop.example.net/buy/7");
    assert.doesNotMatch(buy.next, /call_write_operation/);
    assert.match(buy.next, /list_operations \{"sites":\["shop"\]\}/);
    assert.equal(buy.nextCall, undefined);
    const join = await ask(`https://club.example.org/join/${TOKEN}`);
    assert.deepEqual(join.candidates[0].args, { token: "[redacted]" });
    assert.ok(!JSON.stringify(join).includes(TOKEN), JSON.stringify(join));
  } finally {
    await client.close();
    await server.close();
  }
});
