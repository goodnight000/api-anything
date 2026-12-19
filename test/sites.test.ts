/** Bundled site specs: their recipes against trimmed copies of the live responses, their param rules, and their notes. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { judge } from "../src/classify.js";
import { asText, getAt } from "../src/codec.js";
import { call } from "../src/execute.js";
import { returnedFields, withinRange } from "../src/extract.js";
import { fillTrigger } from "../src/heal.js";
import { buildRequest, holdsRef, MAX_BODY_BYTES, sizeLabel, withDefaults } from "../src/http.js";
import { personalIn } from "../src/publish.js";
import { providerKeys, scanSecrets } from "../src/secrets.js";
import { type Operation, parseSite, type Site } from "../src/spec.js";
import { listSites, siteNotes } from "../src/store.js";
import type { StoredCookie } from "../src/types.js";

const raw = (site: string) => JSON.parse(readFileSync(new URL(`../sites/${site}.json`, import.meta.url), "utf8"));
const op = (site: string, name: string): Operation => parseSite(raw(site)).operations.find((o) => o.name === name)!;
// the parsed spec's params: the schema keeps pattern and hint
const rawParams = (site: string, name: string) => op(site, name).params;
// a clean home, so call() runs the bundled spec
const HOME = mkdtempSync(join(tmpdir(), "aa-sites-"));
mkdirSync(join(HOME, "sites"));
after(() => rmSync(HOME, { recursive: true, force: true }));
const callBundled = (site: string, name: string, args: Record<string, unknown>, fetchImpl: typeof fetch) => {
  process.env.API_ANYTHING_HOME = HOME;
  return call(site, name, args, { fetchImpl, maxTier: 1, minIntervalMs: 0 });
};
const noSession = { cookies: [] as StoredCookie[], values: {} as Record<string, string> };
const ok = (o: Operation, body: string, contentType = "application/json") => {
  const j = judge(o, { status: 200, headers: { "content-type": contentType }, body });
  assert.equal(j.class, "ok", j.reason);
  return j.data as Record<string, unknown>[];
};
// A spec's param pattern is a whole-value JS regex.
const accepts = (p: { pattern?: string }, v: string) => new RegExp(p.pattern!).test(v);

// ---------------------------------------------------------------- recorded answers

/**
 * A bundled op's answer, trimmed to what its recipe reads: test/fixture/sites/<site>.json. It proves
 * the recipe still parses that body, not that the site still answers that way.
 */
interface Fixture {
  op: string;
  args: Record<string, string | number | boolean>;
  status: number;
  contentType: string;
  /** where it came from: recorded live, or built from a real answer */
  note: string;
  /** text, or a JSON answer as JSON */
  body: unknown;
}
const FIXTURES = new URL("./fixture/sites/", import.meta.url);
const fixtures = (site: string): Fixture[] => JSON.parse(readFileSync(new URL(`${site}.json`, FIXTURES), "utf8"));
const bodyOf = (f: Fixture) => (typeof f.body === "string" ? f.body : JSON.stringify(f.body));
const fixture = (site: string, name: string) => bodyOf(fixtures(site).find((f) => f.op === name)!);
// a body this size is a page, not a trimmed answer
const FIXTURE_BYTES = 8 * 1024;

/**
 * Why a fixture may not be kept: someone else's account in it. Only an op that runs signed out, with
 * no credential going into its request; and none of what publish refuses or shows the publisher (a
 * token's shape, an email, a UUID, an IP address).
 */
function fixtureProblems(site: Site, f: Fixture): string[] {
  const o = site.operations.find((x) => x.name === f.op);
  if (!o) return [`${f.op} is no operation of ${site.name}`];
  const out: string[] = [];
  if (o.learnedLoggedIn) out.push(`${f.op} was learned signed in: its answers are an account's`);
  if (o.slots.some(holdsRef)) out.push(`${f.op} sends a cookie or session value: its answers can be an account's`);
  const size = Buffer.byteLength(bodyOf(f));
  if (size > FIXTURE_BYTES) out.push(`${f.op}'s body is ${size} bytes; trim it to at most ${FIXTURE_BYTES}`);
  out.push(...scanSecrets(f, noSession).warnings, ...personalIn(f, `${site.name}/${f.op}`));
  for (const k of providerKeys(JSON.stringify(f))) out.push(`${f.op} holds ${k.what} (${k.sample})`);
  return out;
}

test("recorded answers: each fixture's args reach their slots, and its recipe finds every field in the trimmed body", () => {
  const files = readdirSync(FIXTURES).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 4, files.join(", "));
  let n = 0;
  for (const file of files) {
    const site = parseSite(raw(file.slice(0, -5)));
    for (const f of fixtures(site.name)) {
      const at = `${site.name}/${f.op}`;
      assert.deepEqual(fixtureProblems(site, f), [], at);
      const o = site.operations.find((x) => x.name === f.op)!;
      const req = buildRequest(o, f.args, noSession);
      for (const [k, v] of Object.entries(f.args)) {
        // its own slot, or a hole in another slot's template (Google Flights spells the query in one)
        const slots = o.slots.filter((s) => s.param === k || s.template?.includes(`{${k}}`));
        assert.ok(slots.length, `${at}: ${k} has no slot`);
        for (const s of slots) {
          const leaf = asText(getAt(req, s.at));
          assert.ok(
            leaf.includes(asText(v)) || leaf.includes(encodeURIComponent(asText(v))),
            `${at}: ${k} not in ${leaf}`,
          );
        }
      }
      const j = judge(o, {
        status: f.status,
        headers: { "content-type": f.contentType },
        body: bodyOf(f),
        url: req.url,
      });
      assert.equal(j.class, "ok", `${at}: ${j.reason}`);
      const items = (Array.isArray(j.data) ? j.data : [j.data]) as Record<string, unknown>[];
      assert.ok(items.length > 0 && items[0] !== undefined, `${at}: no data`);
      for (const field of returnedFields(o.response) ?? [])
        assert.ok(
          items.some((i) => i?.[field] !== undefined && i[field] !== ""),
          `${at}: no item has ${field}`,
        );
      n++;
    }
  }
  assert.ok(n >= 8, String(n));
});

test("a response range names params and a picked field the op returns", () => {
  const dir = new URL("../sites/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const site = parseSite(JSON.parse(readFileSync(new URL(file, dir), "utf8")));
    for (const o of site.operations) {
      const range = o.response.range;
      if (!range) continue;
      const params = new Set(o.params.map((p) => p.name));
      assert.ok(params.has(range.from), `${site.name}.${o.name}: range.from ${range.from} is not a param`);
      assert.ok(params.has(range.to), `${site.name}.${o.name}: range.to ${range.to} is not a param`);
      const fields = returnedFields(o.response);
      if (fields)
        assert.ok(fields.includes(range.field), `${site.name}.${o.name}: range.field ${range.field} is not returned`);
    }
  }
});

test("recorded answers: a fixture for a signed-in op, or holding a token or someone's address, is refused", () => {
  const gr = parseSite(raw("goodreads"));
  const li = parseSite(raw("linkedin"));
  const f = (op: string, body: unknown): Fixture => ({
    op,
    args: {},
    status: 200,
    contentType: "text/html",
    note: "",
    body,
  });
  const said = (site: Site, x: Fixture) => fixtureProblems(site, x).join("\n");
  assert.match(said(li, f("getMe", "{}")), /learned signed in/);
  assert.match(said(gr, f("getReviews", "{}")), /sends a cookie or session value/);
  assert.match(said(gr, f("getBook", "x".repeat(FIXTURE_BYTES + 1))), /trim it/);
  assert.match(said(gr, f("getBook", `<p>${["jane", "example.com"].join("@")}</p>`)), /email address/);
  assert.match(said(gr, f("getBook", "<p>203.0.113.9</p>")), /IP address/);
  // a JWT's shape, made here so no scanner of this repository reads one in it
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJlLXZhbHVlLWhlcmU"].join(".");
  assert.match(said(gr, f("getBook", { token: jwt })), /looks like a JWT/);
  // an AWS access key id's shape, made here for the same reason
  assert.match(said(gr, f("getBook", `<p>${["AKIA", "Q3EXAMPLE7FAKE00"].join("")}</p>`)), /holds an AWS access key/);
});

// ---------------------------------------------------------------- google-flights

test("google-flights search/top read the results the page embeds, so a metro code like NYC returns flights", () => {
  const body = fixture("google-flights", "search");
  const other = ok(op("google-flights", "search"), body, "text/html; charset=utf-8");
  assert.deepEqual(
    other.map((f) => [f.price, f.to]),
    [
      [149, "EWR"],
      [204, "LGA"],
    ],
  );
  assert.deepEqual(other[0], {
    airline: ["Frontier"],
    price: 149,
    from: "SFO",
    to: "EWR",
    departureTime: [22, 14],
    arrivalDate: [2026, 10, 22],
    arrivalTime: [10, 33],
    durationMinutes: 559,
    via: ["ATL"],
  });
  assert.equal("via" in other[1], false, "a nonstop flight has no via");
  assert.deepEqual(
    ok(op("google-flights", "top"), body, "text/html; charset=utf-8").map((f) => f.price),
    [219],
  );
});

test("google-flights search sends the places as free text in q=, which Google resolves (NYC, a city name)", () => {
  for (const name of ["search", "top"]) {
    const u = new URL(
      buildRequest(
        op("google-flights", name),
        { origin: "SFO", destination: "New York", date: "2026-10-21" },
        noSession,
      ).url,
    );
    assert.equal(u.pathname, "/travel/flights");
    assert.equal(u.searchParams.get("q"), "Flights from SFO to New York on 2026-10-21 one way");
    assert.equal(u.searchParams.get("curr"), "USD");
  }
});

test("google-flights search/top quote prices in the currency param, default USD", () => {
  for (const name of ["search", "top"]) {
    const args = { origin: "SFO", destination: "NYC", date: "2026-10-21" };
    const request = (currency?: string) =>
      new URL(buildRequest(op("google-flights", name), currency ? { ...args, currency } : args, noSession).url);
    assert.equal(request("EUR").searchParams.get("curr"), "EUR");
    assert.equal(request("JPY").searchParams.get("curr"), "JPY");
    assert.equal(request().searchParams.get("curr"), "USD");
  }
});

test("google-flights search/top open the page their args name, currency included, never a literal placeholder", () => {
  for (const name of ["search", "top"]) {
    const o = op("google-flights", name);
    const trigger = (currency?: string) =>
      new URL(
        fillTrigger(
          o.trigger!,
          withDefaults(o, { origin: "SFO", destination: "NYC", date: "2026-10-21", ...(currency ? { currency } : {}) }),
        ).url,
      );
    assert.equal(trigger("BHD").searchParams.get("curr"), "BHD");
    assert.equal(trigger().searchParams.get("curr"), "USD");
    assert.equal(trigger("BHD").searchParams.get("q"), "Flights from SFO to NYC on 2026-10-21 one way");
    assert.doesNotMatch(trigger("BHD").href, /\{/);
  }
});

test("google-flights priceCalendar: the page's dates are cut to the caller's start..end", () => {
  const o = op("google-flights", "priceCalendar");
  const req = buildRequest(o, { origin: "BOS", destination: "MIA", start: "2026-11-01", end: "2026-11-30" }, noSession);
  const inner = JSON.parse(JSON.parse(new URLSearchParams(req.body!).get("f.req")!)[1]);
  assert.deepEqual(inner[1][13][0][0], [[["BOS", 0]]]);
  assert.deepEqual(inner[1][13][0][1], [[["MIA", 0]]]);
  // the caller's dates are a response slice now, not values the page's request is made to carry
  assert.equal(inner[2].length, 2);
  assert.notDeepEqual(inner[2], ["2026-11-01", "2026-11-30"]);
  for (const date of inner[2]) assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(inner[1][13][0][6], "2026-11-01");
  assert.match(inner[1][13][0][6], /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!o.slots.some((s) => s.param === "start" || s.param === "end"));
  // learning matched "SFO" inside the random x-goog-batchexecute-bgr blob; that header is a session value only
  assert.ok(!o.slots.some((s) => s.param && s.at[0] === "header:x-goog-batchexecute-bgr"));
  assert.equal(o.minTier, 3);
  assert.deepEqual(o.response.range, { field: "date", from: "start", to: "end" });
  // the trigger page has no date in its URL: the picker must show its own window, not a caller-anchored one
  assert.ok(!o.trigger.url.includes("{start}"));
  assert.match(o.trigger.url, /\{origin\}/);
  assert.match(o.trigger.url, /\{destination\}/);
  assert.ok(
    o.trigger.steps?.some(
      (s) => s.action === "wait" && s.selector === 'input[aria-label="Departure"]' && s.state === "visible",
    ),
  );
  // a second load settles the page before the picker's request: a fresh attached context answers error 13 otherwise
  assert.ok(o.trigger.steps?.some((s) => s.action === "goto" && s.value?.includes("/travel/flights?")));
  assert.ok(o.trigger.steps?.some((s) => s.action === "press" && s.value === "Escape"));
  const payload = [
    [null, [[1]], 0, "x", "y"],
    [
      ["2026-11-01", null, [[null, 185], "t1"], 1],
      ["2026-11-02", null, [[null, 120], "t2"], 1],
      ["2026-11-03", null, null, 1],
    ],
  ];
  const body = `)]}'\n\n123\n${JSON.stringify([["wrb.fr", null, JSON.stringify(payload)]])}\n`;
  const all = ok(o, body);
  assert.deepEqual(all, [
    { date: "2026-11-01", price: 185 },
    { date: "2026-11-02", price: 120 },
    { date: "2026-11-03" },
  ]);
  assert.deepEqual(withinRange(all, o.response.range!, { start: "2026-11-02", end: "2026-11-02" }), [
    { date: "2026-11-02", price: 120 },
  ]);
});

test("google-flights params carry a pattern and a hint; the calendar refuses metro codes it can't search", () => {
  for (const name of ["search", "top", "priceCalendar"]) {
    for (const p of rawParams("google-flights", name)) {
      assert.ok(p.pattern && p.hint, `${name}.${p.name} needs pattern and hint`);
      assert.doesNotThrow(() => new RegExp(p.pattern!));
    }
  }
  const [origin, , date] = rawParams("google-flights", "search");
  for (const v of ["SFO", "NYC", "New York", "São Paulo"]) assert.ok(accepts(origin!, v), v);
  assert.ok(!accepts(origin!, "2026-10-21"));
  assert.ok(accepts(date!, "2027-04-15"));
  for (const v of ["Oct 21", "2027-4-15", "04/15/2027"]) assert.ok(!accepts(date!, v), v);
  const [calOrigin, , start] = rawParams("google-flights", "priceCalendar");
  for (const v of ["JFK", "LGA", "EWR", "LHR"]) assert.ok(accepts(calOrigin!, v), v);
  for (const v of ["NYC", "LON", "TYO", "jfk", "New York", "JFKX"]) assert.ok(!accepts(calOrigin!, v), v);
  assert.match(calOrigin!.hint!, /JFK, LGA or EWR/);
  assert.ok(!accepts(start!, "next month"));
});

test("google-flights search with a malformed date is input with the param's hint, and nothing is sent", async () => {
  let sent = 0;
  const r = await callBundled(
    "google-flights",
    "search",
    { origin: "SFO", destination: "NYC", date: "tomorrowish-bad" },
    (async () => {
      sent++;
      return new Response("");
    }) as typeof fetch,
  );
  assert.equal(r.class, "input", JSON.stringify(r));
  assert.match(
    r.reason ?? "",
    /param "date" must be a departure date as YYYY-MM-DD, e\.g\. 2027-04-15, got "tomorrowish-bad"/,
  );
  assert.equal(sent, 0);
  const kw = await callBundled("linkedin", "searchCompanies", { keywords: "rust, zurich" }, (async () => {
    sent++;
    return new Response("");
  }) as typeof fetch);
  assert.equal(kw.class, "input", JSON.stringify(kw));
  assert.equal(sent, 0);
});

test("google-flights search for a past date (Google's Explore page, with a Sign-in link to ServiceLogin) is input, not auth", async () => {
  const explore =
    `<html><head><title>Explore</title></head><body><a href="https://accounts.google.com/ServiceLogin?hl=en-US&continue=https://www.google.com/travel/explore">Sign in</a>` +
    `<script nonce="x">AF_initDataCallback({key: 'ds:0', hash: '1', data:[[null,null,0,"x"]], sideChannel: {}});</script></body></html>`;
  const results = fixture("google-flights", "search");
  const dates: string[] = [];
  const r = await callBundled(
    "google-flights",
    "search",
    { origin: "SFO", destination: "NYC", date: "2020-01-01" },
    (async (u: string | URL | Request) => {
      const q = new URL(String(u)).searchParams.get("q") ?? "";
      dates.push(q.slice(-18, -8));
      return new Response(q.includes("2020-01-01") ? explore : results, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }) as typeof fetch,
  );
  assert.equal(r.class, "input", JSON.stringify(r));
  assert.deepEqual(dates, ["2020-01-01", "2020-01-01", "2027-04-15"]);
});

test("google-flights: Google's 200 'Verifying...' page is a wall, not an args error", async () => {
  const verify =
    `<html dir="rtl" lang="ar-BH"><head><title>Verifying...</title></head><body>` +
    `<div><h1>Verifying your request...</h1><p>Please wait while we verify your session.</p></div>` +
    `<script>/*${"x".repeat(70_000)}*/</script></body></html>`;
  let n = 0;
  const r = await callBundled(
    "google-flights",
    "top",
    { origin: "BAH", destination: "JED", date: "2026-12-08" },
    (async () => {
      n++;
      return new Response(verify, { headers: { "content-type": "text/html; charset=utf-8" } });
    }) as typeof fetch,
  );
  assert.equal(r.class, "blocked", JSON.stringify(r));
  assert.match(r.reason ?? "", /verification page/);
  assert.equal(n, 2, "the call and the identity-less retry: no example args");
});

test("google-flights top: a fallback page for good args (Google sometimes serves one) is answered by a second try, not blamed on the args", async () => {
  const home = `<html><head><title>Find Cheap Flights Worldwide</title></head><body><script nonce="x">AF_initDataCallback({key: 'ds:1', hash: '1', data:[[null,null,0,"x"]], sideChannel: {}});</script></body></html>`;
  const results = fixture("google-flights", "search");
  let n = 0;
  const r = await callBundled(
    "google-flights",
    "top",
    { origin: "SFO", destination: "NYC", date: "2027-05-02" },
    (async () =>
      new Response(n++ === 0 ? home : results, {
        headers: { "content-type": "text/html; charset=utf-8" },
      })) as typeof fetch,
  );
  assert.equal(r.class, "ok", JSON.stringify(r));
  assert.match(r.reason ?? "", /a second try did/);
  assert.equal(n, 2, "no example request, no heal");
});

test("google-flights after too many calls: Google's unusual-traffic page is rate, and the site cools down with nothing sent", async () => {
  // trimmed from the live answer of 2026-11-04 (redirect to /sorry/index, then HTTP 429, no Retry-After); the address is a documentation one
  const sorry =
    `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"><title>https://www.google.com/travel/flights</title></head>` +
    `<body onload="e=document.getElementById('captcha');if(e){e.focus();} if(solveSimpleChallenge) {solveSimpleChallenge(0,0);}"><div style="font-size:13px;">` +
    `Our systems have detected unusual traffic from your computer network.  Please try your request again later.` +
    `<div id="infoDiv0" style="display:none;">This page appears when Google automatically detects requests coming from your computer network which appear to be in violation of the <a href="//www.google.com/policies/terms/">Terms of Service</a>. The block will expire shortly after those requests stop.</div>` +
    `</div><div style="font-size:13px; line-break: anywhere;">IP address: 2001:db8::1<br>Time: 2026-11-04T20:42:31Z<br>URL: https://www.google.com/travel/flights<br></div></body></html>`;
  const home = mkdtempSync(join(tmpdir(), "aa-sites-sorry-"));
  mkdirSync(join(home, "sites"));
  const sent: string[] = [];
  const google = (async (u: string | URL | Request) => {
    const url = new URL(u instanceof Request ? u.url : String(u));
    sent.push(url.pathname);
    if (url.pathname === "/sorry/index")
      return new Response(sorry, { status: 429, headers: { "content-type": "text/html" } });
    const to = `https://www.google.com/sorry/index?continue=${encodeURIComponent(url.href)}&q=x`;
    return new Response("", { status: 302, headers: { location: to } });
  }) as typeof fetch;
  const opts = { fetchImpl: google, maxTier: 1 as const, minIntervalMs: 0 };
  try {
    process.env.API_ANYTHING_HOME = home;
    const r = await call("google-flights", "search", { origin: "SFO", destination: "NYC", date: "2027-04-15" }, opts);
    assert.equal(r.class, "rate", JSON.stringify(r));
    assert.match(r.reason ?? "", /HTTP 429/);
    assert.deepEqual(sent, ["/travel/flights", "/sorry/index"], "no example replay, no heal, no cookie refresh");
    // the cool-down (3 minutes without a Retry-After) answers the next call at once, for every op of the site
    const held = await call(
      "google-flights",
      "priceCalendar",
      { origin: "SFO", destination: "JFK", start: "2027-04-01", end: "2027-04-30" },
      opts,
    );
    assert.deepEqual([held.class, held.cooling], ["rate", true], JSON.stringify(held));
    assert.ok(held.retryAfterMs! > 170_000 && held.retryAfterMs! <= 180_000, String(held.retryAfterMs));
    assert.equal(sent.length, 2, "nothing sent while the site cools down");
  } finally {
    process.env.API_ANYTHING_HOME = HOME;
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- youtube

test("youtube search with the ad layout (VISITOR_INFO1_LIVE set) still returns every video and no {} items", () => {
  // the fixture: an ad, shelves and a continuation among the videos
  const got = ok(op("youtube", "search"), fixture("youtube", "search"), "text/html");
  assert.deepEqual(
    got.map((v) => v.id),
    ["a", "b", "c", "d"],
  );
  assert.deepEqual(got[0], { id: "a", title: "ta", channel: "c", views: "1 view" });
});

test("youtube search reads the lockupViewModel layout some visitors get, and returns each field once", () => {
  // a visitor cookie can put a search in YouTube's lockup layout; the channel sits in an avatar stack or plain text
  const meta = (part0: unknown) => ({
    lockupMetadataViewModel: {
      title: { content: "tl" },
      metadata: {
        contentMetadataViewModel: {
          metadataRows: [{ metadataParts: [part0, { text: { content: "443" }, accessibilityLabel: "443 views" }] }],
        },
      },
    },
  });
  const items = [
    {
      lockupViewModel: {
        contentId: "e",
        metadata: meta({ avatarStack: { avatarStackViewModel: { text: { content: "ch" } } } }),
      },
    },
    { lockupViewModel: { contentId: "f", metadata: meta({ text: { content: "ch" } }) } },
  ];
  const data = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: items } }] } },
      },
    },
  };
  const search = op("youtube", "search");
  const got = ok(search, `<script>var ytInitialData = ${JSON.stringify(data)};</script>`, "text/html");
  assert.deepEqual(got, [
    { id: "e", title: "tl", channel: "ch", views: "443 views" },
    { id: "f", title: "tl", channel: "ch", views: "443 views" },
  ]);
  assert.deepEqual(returnedFields(search.response), ["id", "title", "channel", "views"]);
});

// ---------------------------------------------------------------- x

test("x getUser answers ok for an account without a typed badge (no verification.verified_type)", () => {
  const getUser = op("x", "getUser");
  // a body holding every learned key path, typed as learned
  const body: Record<string, unknown> = {};
  const sample: Record<string, unknown> = { string: "s", number: 1, boolean: true, null: null };
  for (const [path, type] of Object.entries(getUser.response.shape!).sort(([a], [b]) => a.length - b.length)) {
    const keys = path.split(".");
    let at = body;
    for (const k of keys.slice(0, -1)) at = at[k] as Record<string, unknown>;
    at[keys.at(-1)!] = type === "object" ? {} : type === "array" ? [] : sample[type];
  }
  const result = (body.data as Record<string, Record<string, Record<string, unknown>>>).user_result_by_screen_name
    .result;
  delete (result.verification as Record<string, unknown>).verified_type;
  const got = ok(getUser, JSON.stringify(body)) as unknown as Record<string, unknown>;
  assert.equal(got["verification.is_blue_verified"], true);
  assert.equal("verification.verified_type" in got, false);
});

// ---------------------------------------------------------------- linkedin

const entity = (title: string, url: string) => ({
  itemUnion: {
    entityResult: {
      title: { text: title },
      primarySubtitle: { text: "sub" },
      secondarySubtitle: { text: "sec" },
      navigationUrl: url,
    },
  },
});
const clusters = (...elements: unknown[]) => JSON.stringify({ elements, paging: { count: 10, start: 0 } });

test("linkedin searchPeople/searchCompanies collect results from whichever cluster holds them", () => {
  const upsell = { items: [{ itemUnion: { fifComponentCard: {} } }] };
  const feedback = { items: [{ itemUnion: { feedbackCard: { entityUrn: "x" } } }] };
  const people = ok(
    op("linkedin", "searchPeople"),
    clusters(
      upsell,
      { items: [entity("Reid Hoffman", "https://www.linkedin.com/in/reidhoffman?miniProfileUrn=x")] },
      feedback,
    ),
  );
  assert.deepEqual(
    people.map((p) => [p.name, p.url, p.publicId]),
    [["Reid Hoffman", "https://www.linkedin.com/in/reidhoffman?miniProfileUrn=x", "reidhoffman"]],
  );
  // no upsell card (a Premium account): the people are cluster 0 and still found
  assert.equal(ok(op("linkedin", "searchPeople"), clusters({ items: [entity("A", "u")] }, feedback)).length, 1);
  const companies = ok(
    op("linkedin", "searchCompanies"),
    clusters(
      { items: [{ itemUnion: { simpleTextV2: {} } }] },
      { items: [entity("Anthropic", "https://www.linkedin.com/company/anthropicresearch/")] },
    ),
  );
  assert.deepEqual(companies[0], {
    name: "Anthropic",
    subtitle: "sub",
    followers: "sec",
    url: "https://www.linkedin.com/company/anthropicresearch/",
    universalName: "anthropicresearch",
  });
  // no matches: LinkedIn answers no clusters at all
  assert.deepEqual(ok(op("linkedin", "searchCompanies"), clusters()), []);
  // results that moved out of entityResult are drift, not an empty "no results"
  const moved = judge(op("linkedin", "searchCompanies"), {
    status: 200,
    headers: {},
    body: clusters(feedback, { items: [{ itemUnion: { newResult: {} } }] }),
  });
  assert.notEqual(moved.class, "ok");
});

test("linkedin search keywords are percent-encoded once inside the Rest.li query (a double-encoded space finds no company)", () => {
  for (const name of ["searchPeople", "searchCompanies"]) {
    const url = buildRequest(op("linkedin", name), { keywords: "boston dynamics" }, noSession).url;
    assert.match(url, /query=\(keywords:boston%20dynamics,flagshipSearchIntent:SEARCH_SRP,/);
    const [kw] = rawParams("linkedin", name);
    assert.ok(accepts(kw!, "conan o'brien") && accepts(kw!, "Noah Hüsser"));
    for (const v of ["rust engineer, zurich", "a:b", "x (y)"])
      assert.ok(!accepts(kw!, v), `${v} would break the Rest.li query`);
  }
});

// ---------------------------------------------------------------- npm

test("npm fills a scoped name as one path segment and keeps search text separate from pagination", () => {
  const cases = [
    ["getPackage", {}, "https://registry.npmjs.org/%40nestjs%2Fcore"],
    ["getLatestVersion", {}, "https://registry.npmjs.org/%40nestjs%2Fcore/latest"],
    ["getVersion", { version: "11.0.0" }, "https://registry.npmjs.org/%40nestjs%2Fcore/11.0.0"],
    ["getDependencies", {}, "https://registry.npmjs.org/%40nestjs%2Fcore/latest"],
    ["getDownloads", { period: "last-month" }, "https://api.npmjs.org/downloads/point/last-month/%40nestjs%2Fcore"],
  ] as const;
  for (const [name, args, expected] of cases) {
    const request = buildRequest(op("npm", name), { name: "@nestjs/core", ...args }, noSession);
    assert.equal(request.url, expected, name);
  }

  const q = "@nestjs/core café & size=250#readme";
  const search = op("npm", "searchPackages");
  const first = new URL(buildRequest(search, { q }, noSession).url);
  const second = new URL(buildRequest(search, { q, size: 10, from: 10 }, noSession).url);
  assert.equal(first.pathname, "/-/v1/search");
  assert.equal(first.hash, "");
  assert.deepEqual(Object.fromEntries(first.searchParams), { text: q, size: "10", from: "0" });
  assert.deepEqual(Object.fromEntries(second.searchParams), { text: q, size: "10", from: "10" });
});

test("npm distinguishes empty searches, missing releases and manifests without dependencies", () => {
  assert.deepEqual(ok(op("npm", "searchPackages"), '{"objects":[],"total":0}'), []);
  const manifest = { name: "example-package", version: "1.0.0", scripts: { build: "tsc" } };
  assert.deepEqual(ok(op("npm", "getDependencies"), JSON.stringify(manifest)), {
    name: "example-package",
    version: "1.0.0",
  });
  const time = { created: "2020-01-01T00:00:00.000Z", "1.0.0": "2020-01-02T00:00:00.000Z" };
  const packument = { name: manifest.name, "dist-tags": { latest: "1.0.0" }, time, versions: { "1.0.0": manifest } };
  assert.deepEqual(ok(op("npm", "getVersions"), JSON.stringify(packument)), {
    name: "example-package",
    distTags: { latest: "1.0.0" },
    time,
  });
  for (const [name, body] of [
    ["getVersion", '"version not found: 9999.0.0"'],
    ["getPackage", '{"error":"Not found"}'],
  ] as const) {
    const result = judge(op("npm", name), { status: 404, headers: { "content-type": "application/json" }, body });
    assert.equal(result.class, "input", name);
  }
});

test("npm rejects malformed args before sending and observes Retry-After on the limited operation", async () => {
  let sent = 0;
  const throttled: typeof fetch = async () => {
    sent++;
    return new Response('{"error":"Too Many Requests"}', {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "60" },
    });
  };
  const invalid = [
    ["getPackage", { name: "%40nestjs%2Fcore" }],
    ["getVersion", { name: "express", version: "^4.21.2" }],
    ["searchPackages", { q: "express", size: 251 }],
    ["searchPackages", { q: "express", from: 0.5 }],
    ["getDownloads", { name: "express", period: "all-time" }],
  ] as const;
  for (const [name, args] of invalid) {
    const result = await callBundled("npm", name, args, throttled);
    assert.equal(result.class, "input", JSON.stringify(result));
  }
  assert.equal(sent, 0);

  const legacy = buildRequest(op("npm", "getPackage"), { name: "@!!!!!/elemental" }, noSession);
  assert.equal(legacy.url, "https://registry.npmjs.org/%40!!!!!%2Felemental");

  const limited = await callBundled("npm", "getDownloads", { name: "@nestjs/core" }, throttled);
  assert.equal(limited.class, "rate", JSON.stringify(limited));
  assert.equal(limited.tier, 1);
  assert.equal(limited.retryAfterMs, 60_000);
  const held = await callBundled("npm", "getDownloads", { name: "express" }, throttled);
  assert.deepEqual([held.class, held.cooling, sent], ["rate", true, 1]);
  const sibling = await callBundled("npm", "getPackage", { name: "express" }, throttled);
  assert.deepEqual([sibling.class, sibling.cooling, sent], ["rate", undefined, 2]);
});

test("GitHub REST pages are numbered, qualifiers stay in q, and issue search distinguishes pull requests", () => {
  const search = op("github-rest", "searchIssues");
  const q = 'repo:cli/cli in:title "A & B"';
  const url = new URL(buildRequest(search, { q, page: 2, perPage: 3 }, noSession).url);
  assert.equal(url.origin, "https://api.github.com");
  assert.deepEqual(Object.fromEntries(url.searchParams), { q, page: "2", per_page: "3" });
  assert.deepEqual(search.paging, { param: "page" });
  const out = ok(search, fixture("github-rest", "searchIssues"));
  assert.equal(out[0]?.pullRequestUrl, undefined);
  assert.match(String(out[1]?.pullRequestUrl), /\/pull\/\d+$/);
  const empty = judge(search, {
    status: 200,
    headers: { "content-type": "application/json" },
    body: '{"total_count":0,"incomplete_results":false,"items":[]}',
  });
  assert.deepEqual([empty.class, empty.data], ["ok", []]);
});

test("GitHub REST validates inputs and distinguishes a missing pull request from a rate limit", async () => {
  const owner = "nodejs";
  const repo = "node";
  const args = { owner, repo, number: 66 };
  let sent = 0;
  const missing: typeof fetch = async () => {
    sent++;
    return Response.json({ message: "Not Found", status: "404" }, { status: 404 });
  };
  for (const [name, bad] of [
    ["getPullRequest", { ...args, number: 0 }],
    ["getPullRequest", { ...args, owner: "nodejs/node" }],
    ["listTags", { owner, repo, perPage: 101 }],
    ["listTags", { owner, repo, page: 1.5 }],
    ["searchUsers", { q: " " }],
  ] as const) {
    assert.equal((await callBundled("github-rest", name, bad, missing)).class, "input");
  }
  assert.equal(sent, 0);
  const result = await callBundled("github-rest", "getPullRequest", args, missing);
  assert.deepEqual([result.class, result.tier, sent], ["input", 1, 1]);
});

test("GitHub REST preserves slash-separated refs and enforces the normal output and transport limits", async () => {
  const body = JSON.parse(fixture("github-rest", "getPullRequest"));
  const args = { owner: "goodnight000", repo: "api-anything", number: 240 };
  const output = await call("github-rest", "getPullRequest", args, {
    maxTier: 1,
    minIntervalMs: 0,
    view: { fields: ["headRef", "body"], maxChars: 256 },
    fetchImpl: async () => Response.json({ ...body, body: "x".repeat(1000) }),
  });
  assert.equal(output.ok, true);
  assert.equal((output.data as { headRef: string }).headRef, body.head.ref);
  assert.match(body.head.ref, /\//);
  assert.ok(output.truncated && JSON.stringify(output.data).length <= 256);

  const capped = await callBundled("github-rest", "getPullRequest", args, async () =>
    Response.json(body, { headers: { "content-length": String(MAX_BODY_BYTES + 1) } }),
  );
  assert.deepEqual([capped.class, capped.tier, capped.retry], ["error", 1, "no"]);
  assert.match(capped.reason ?? "", new RegExp(sizeLabel(MAX_BODY_BYTES)));
});

test("GitHub REST cools through a primary quota reset without cooling the GitHub website operations", async () => {
  let sent = 0;
  const reset = Math.floor(Date.now() / 1000) + 45 * 60;
  const throttled: typeof fetch = async () => {
    sent++;
    return Response.json(
      { message: "API rate limit exceeded" },
      { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } },
    );
  };
  const args = { owner: "nodejs", repo: "node" };
  const limited = await callBundled("github-rest", "listTags", args, throttled);
  assert.deepEqual([limited.class, limited.tier, limited.retry], ["rate", 1, "after_wait"]);
  const held = await callBundled("github-rest", "listBranches", args, throttled);
  assert.deepEqual([held.class, held.cooling, sent], ["rate", true, 1]);
  assert.ok(held.retryAfterMs! > 30 * 60_000, String(held.retryAfterMs));

  const website: typeof fetch = async (input) => {
    assert.equal(String(input), "https://github.com/nodejs/node/_sidebar");
    return Response.json({ languages: { languages: [{ name: "JavaScript", percentage: 70 }] } });
  };
  const legacy = await callBundled("github", "getLanguages", args, website);
  assert.deepEqual([legacy.class, legacy.data], ["ok", [{ name: "JavaScript", percentage: 70 }]]);
  const issueUrl = new URL(buildRequest(op("github", "listIssues"), args, noSession).url);
  assert.equal(issueUrl.searchParams.get("q"), "is:issue state:open");
});

// ---------------------------------------------------------------- notes

test("bundled notes: what every ops and list_operations call sends for a site stays short", () => {
  process.env.API_ANYTHING_HOME = HOME;
  for (const site of listSites()) {
    const sent = siteNotes(site) ?? "";
    assert.ok(
      sent.length <= 2000,
      `${site}.md sends ${sent.length} characters to every caller: move what only a maintainer needs under "## Maintainer notes"`,
    );
  }
});

test("bundled specs: a per-request id in a header is generated, never one request's captured value", () => {
  // A UUID or a W3C traceparent in a header is a value the page made for one request. Sent again it
  // fingerprints every call, and this site walls after enough of them.
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const trace = /^\d{2}-[0-9a-f]{32}-[0-9a-f]{16}-\d{2}$/;
  for (const file of readdirSync(new URL("../sites/", import.meta.url))) {
    if (!file.endsWith(".json")) continue;
    for (const o of raw(file.slice(0, -5)).operations ?? []) {
      for (const [name, value] of Object.entries(o.request?.headers ?? {})) {
        const literal = String(value);
        if (!uuid.test(literal) && !trace.test(literal)) continue;
        const generated = (o.slots ?? []).some(
          (s: { gen?: string; at: string[] }) => s.gen && s.at.includes(`header:${name}`),
        );
        assert.ok(generated, `${file}:${o.name} replays ${name}: delete it, or add a gen slot at header:${name}`);
      }
    }
  }
});

test("bundled specs: every slot names a declared param, and every {ref} names one", () => {
  // A heal rewrites slots and templates together. A param renamed on one side only leaves a request
  // that still sends the old name, or refuses a required arg for no stated reason.
  const problems: string[] = [];
  for (const file of readdirSync(new URL("../sites/", import.meta.url))) {
    if (!file.endsWith(".json")) continue;
    const site = parseSite(raw(file.slice(0, -5)));
    for (const o of site.operations) {
      const names = new Set(o.params.map((p) => p.name));
      for (const s of o.slots)
        if (s.param && !names.has(s.param)) problems.push(`${site.name}/${o.name}: slot names "${s.param}"`);
      const texts = [
        o.request.url,
        JSON.stringify(o.request.headers ?? {}),
        o.request.body ?? "",
        o.trigger?.url ?? "",
        ...o.slots.map((s) => s.template ?? ""),
      ];
      for (const text of texts)
        for (const m of text.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g))
          if (!names.has(m[1]!)) problems.push(`${site.name}/${o.name}: request names {${m[1]}}`);
    }
  }
  assert.deepEqual(problems, []);
});
