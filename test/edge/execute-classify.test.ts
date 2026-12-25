/**
 * Edge cases for execution, HTTP and classification. Each test is a regression for a bug that was
 * fixed. No browser here: the browser tiers are in execute-tiers.test.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as zlib from "node:zlib";
import { closeBrowser } from "../../src/browser.js";
import { classify, judge, type Observed } from "../../src/classify.js";
import { call } from "../../src/execute.js";
import { capOutput } from "../../src/extract.js";
import { resolver } from "../../src/http.js";
import { cookieHeaderFor, cookieValue, loadSession, saveSession } from "../../src/session.js";
import { type Operation, OperationSchema, parseSite } from "../../src/spec.js";
import { rememberedTier, rememberTier, saveSite } from "../../src/store.js";
import { cookie, type Fixture, opsOn, startFixture, unwrapped } from "./execute-classify.fixture.js";

const HOME = mkdtempSync(join(tmpdir(), "api-anything-edge-exec-"));
process.env.API_ANYTHING_HOME = HOME;
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

let fx: Fixture;
before(async () => {
  fx = await startFixture();
});
after(async () => {
  await closeBrowser();
  fx.close();
  rmSync(HOME, { recursive: true, force: true });
});
beforeEach(() => {
  rmSync(join(HOME, "state.json"), { force: true });
  rmSync(join(HOME, "sessions"), { recursive: true, force: true });
  fx.hits.length = 0;
  fx.otherHits.length = 0;
});

const { rd, site, wrapped } = opsOn(() => fx);
// a limit no test here is about: a machine can stand still for seconds, and the tests of a limit set their own
const t1 = { maxTier: 1 as const, minIntervalMs: 0, timeoutMs: 30_000 };

async function onPublicRedirect<T>(run: (opts: typeof t1 & { fetchImpl: typeof fetch }) => Promise<T>): Promise<T> {
  const remote = "http://remote.example.test";
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const res = await fetch(url.replace(remote, fx.other), init);
    const location = res.headers.get("location");
    if (location?.startsWith(fx.other)) {
      const headers = new Headers(res.headers);
      headers.set("location", location.replace(fx.other, remote));
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  };
  const lookup = resolver.lookup;
  resolver.lookup = async (host) => (host === "remote.example.test" ? [{ address: "93.184.215.14" }] : lookup(host));
  try {
    return await run({ ...t1, fetchImpl });
  } finally {
    resolver.lookup = lookup;
  }
}

/* ----------------------------------------------------------------- cookies and redirects */

describe("tier 1 cookies and redirects", () => {
  test("a cookie set on a redirect hop is sent on the next hop (consent/session bootstrap)", async () => {
    site("boot", rd("list", "/bootstrap"));
    const r = await call("boot", "list", {}, t1);
    const second = fx.hits.find((h) => h.url === "/needs-step");
    assert.equal(second?.headers.cookie, "step=1", "the Set-Cookie of the 302 must ride on the follow-up request");
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  test("a Set-Cookie from a tier-1 answer is persisted, so the next call presents the rotated value", async () => {
    site("rot", rd("list", "/rotate"));
    fx.state.rotate = 0;
    const a = await call("rot", "list", {}, t1);
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.ok(
      loadSession("rot").cookies.some((c) => c.name === "tok" && c.value === "1"),
      "tok=1 from the answer is in the jar",
    );
    const b = await call("rot", "list", {}, t1);
    assert.equal(b.ok, true, JSON.stringify(b));
  });

  test("cross-origin redirects drop authorization, ref'd headers and cookies; 303 turns POST into GET", async () => {
    site(
      "xo",
      {
        ...rd("me", "/away?s=302"),
        request: {
          method: "GET",
          url: `${fx.base}/away?s=302`,
          headers: { authorization: "", "x-csrf-token": "", "x-keep": "1" },
        },
        slots: [
          { ref: "session:authorization", at: ["header:authorization"] },
          { ref: "cookie:ct0", at: ["header:x-csrf-token"] },
        ],
        response: { format: "json" },
      },
      {
        name: "post307",
        readOnly: false,
        public: ["authorization"],
        request: {
          method: "POST",
          url: `${fx.base}/away?s=307`,
          headers: { authorization: "Bearer PUBLIC-LITERAL", "content-type": "application/json" },
          body: "{}",
        },
        trigger: { url: `${fx.base}/` },
        response: { format: "json" },
      },
    );
    saveSession("xo", {
      cookies: [cookie("ct0", "SECRET-CSRF-VALUE-123", "127.0.0.1")],
      values: { authorization: "Bearer SECRET-BEARER" },
    });
    const r = await onPublicRedirect((opts) => call("xo", "me", {}, opts));
    assert.equal(r.ok, true, JSON.stringify(r));
    const h = fx.otherHits[0]!.headers;
    assert.equal(h.authorization, undefined);
    assert.equal(h["x-csrf-token"], undefined);
    assert.equal(h.cookie, undefined);
    assert.equal(h["x-keep"], "1");

    fx.otherHits.length = 0;
    const w = await call("xo", "post307", {}, { ...t1, allowWrites: true });
    assert.equal(w.ok, false, JSON.stringify(w));
    assert.match(w.reason ?? "", /it would send this write again/);
    assert.equal(fx.otherHits.length, 0, "a 307 would send the write a second time");

    // the same request as a read (a query sent as a POST) is taken on, without its authorization
    site("xoread", {
      ...rd("query", "/away?s=307"),
      public: ["authorization"],
      request: {
        ...wrapped("").request,
        url: `${fx.base}/away?s=307`,
        headers: { authorization: "Bearer PUBLIC-LITERAL", "content-type": "application/json" },
        body: "{}",
      },
      response: { format: "json" },
    });
    const q = await onPublicRedirect((opts) => call("xoread", "query", {}, opts));
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.deepEqual(
      fx.otherHits.map((h) => [h.method, h.body, h.headers.authorization]),
      [["POST", "{}", undefined]],
      "307 keeps the method and body; even a literal authorization is dropped cross-origin",
    );
  });

  test("a write sent on by 303 to a page that answers 401 ran: it is not sent again", async () => {
    site("prg401", {
      ...rd("save", "/hop?s=303&to=/api/token"),
      readOnly: false,
      request: { method: "POST", url: `${fx.base}/hop?s=303&to=/api/token`, headers: {}, body: "x=1" },
    });
    fx.hits.length = 0;
    const r = await call("prg401", "save", {}, { ...t1, allowWrites: true });
    assert.deepEqual(
      fx.hits.map((h) => `${h.method} ${h.url}`),
      ["POST /hop?s=303&to=/api/token", "GET /api/token"],
      JSON.stringify(r),
    );
    assert.equal(r.ok, false);
    assert.match(r.next ?? "", /check the site/);
    assert.doesNotMatch(r.next ?? "", /retry once/);
  });

  test("a cross-origin 307 is not followed when a body slot holds a session value, whatever encodes it (base64)", async () => {
    // a read with a body (a query sent as a POST): a write stops at any 307
    site("xob64", wrapped("/away?s=307", { readOnly: true }));
    saveSession("xob64", { cookies: [], values: { token: "SECRET-BODY-TOKEN-123" } });
    const r = await call("xob64", "post", {}, t1);
    assert.match(unwrapped(fx.hits[0]!.body), /SECRET-BODY-TOKEN-123/, "the site itself gets its token");
    assert.equal(fx.otherHits.length, 0, `the other origin got ${fx.otherHits[0]?.body}`);
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.reason ?? "", /not following the HTTP 307 redirect to http:\/\/localhost/);
    assert.match(r.next ?? "", /^do not retry: .* re-learn it with api-anything add xob64 post/);
    assert.doesNotMatch(r.next ?? "", /retry once/);
    assert.equal(fx.hits.length, 1, "sent once");
  });

  test("a cross-origin redirect drops a header whose ref sits under a JSON layer", async () => {
    site("xowrap", {
      ...rd("me", "/away?s=302"),
      request: {
        method: "GET",
        url: `${fx.base}/away?s=302`,
        headers: { "x-wrap": '{"token":""}', "x-keep": "1" },
      },
      slots: [{ ref: "cookie:ct0", at: ["header:x-wrap", "json:/token"] }],
      response: { format: "json" },
    });
    saveSession("xowrap", { cookies: [cookie("ct0", "SECRET-CSRF-VALUE-123", "127.0.0.1")], values: {} });
    const r = await onPublicRedirect((opts) => call("xowrap", "me", {}, opts));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(String(fx.hits[0]!.headers["x-wrap"]), /SECRET-CSRF-VALUE-123/, "the site itself gets it");
    assert.equal(fx.otherHits[0]!.headers["x-wrap"], undefined);
    assert.equal(fx.otherHits[0]!.headers["x-keep"], "1");
  });

  test("a redirect to a login page where JSON was expected is auth", async () => {
    site("tl", rd("l", "/to-login"));
    const r = await call("tl", "l", {}, t1);
    assert.equal(r.class, "auth", JSON.stringify(r));
  });

  test("jar scoping: longest path first for duplicate names, expired never sent, Secure only over https/localhost", () => {
    const now = 1_800_000_000_000;
    const jar = [
      cookie("sid", "root", ".shop.test"),
      cookie("sid", "api", ".shop.test", { path: "/api" }),
      cookie("old", "x", ".shop.test", { expires: now / 1000 - 1 }),
      cookie("sec", "s", ".shop.test", { secure: true }),
    ];
    assert.equal(cookieHeaderFor(jar, "http://shop.test/api/v1", now), "sid=api; sid=root");
    assert.equal(cookieHeaderFor(jar, "https://shop.test/apix", now), "sid=root; sec=s");
    assert.equal(cookieValue(jar, "sid", "https://shop.test/api/v1", now), "api");
    assert.equal(cookieValue(jar, "sid", "https://evil-shop.test/api", now), undefined, "no suffix match across sites");
  });

  test("a cookie: ref never takes another site's cookie under a multi-label public suffix (co.uk, github.io)", () => {
    // browser.ts siteCookies keeps every cookie whose domain ends in siteOf(host); for bbc.co.uk that is ".co.uk",
    // so the shared profile's argos.co.uk cookies land in bbc's jar
    const jar = [
      cookie("csrftoken", "ARGOS-SECRET", ".argos.co.uk", { secure: true }),
      cookie("csrftoken", "ALICE-SECRET", "alice.github.io", { secure: true }),
    ];
    assert.equal(cookieValue(jar, "csrftoken", "https://api.bbc.co.uk/x"), undefined);
    assert.equal(cookieValue(jar, "csrftoken", "https://mallory.github.io/api"), undefined);
  });
});

/* ----------------------------------------------------------------- bodies */

describe("response bodies", () => {
  test("gzip, br and deflate bodies are decoded", async () => {
    site("enc", ...["gzip", "br", "deflate"].map((e) => rd(e, `/enc?e=${e}`)));
    for (const e of ["gzip", "br", "deflate"]) {
      const r = await call("enc", e, {}, t1);
      assert.deepEqual(r.data, [{ name: "café ☕" }], `${e}: ${JSON.stringify(r)}`);
    }
  });

  test("zstd bodies are decoded", {
    skip: !zlib.zstdCompressSync && "Node 22.15 or newer is required for zstd",
  }, async () => {
    site("enc", rd("zstd", "/enc?e=zstd"));
    const r = await call("enc", "zstd", {}, t1);
    assert.deepEqual(r.data, [{ name: "café ☕" }], JSON.stringify(r));
  });

  test("a UTF-8 BOM before JSON parses", async () => {
    site("bom", rd("b", "/bom"));
    const r = await call("bom", "b", {}, t1);
    assert.deepEqual(r.data, [1], JSON.stringify(r));
  });

  test("the declared charset is honoured (ISO-8859-1 JSON, Shift_JIS HTML)", async () => {
    site(
      "cs",
      rd("latin", "/latin1"),
      rd("sjis", "/sjis", { response: { format: "html", html: { items: "li.i", fields: { t: "" } } } }),
    );
    const l = await call("cs", "latin", {}, t1);
    const s = await call("cs", "sjis", {}, t1);
    assert.deepEqual({ latin: l.data, sjis: s.data }, { latin: [{ name: "café" }], sjis: [{ t: "日本" }] });
  });

  test("an MB-scale JSON array comes back capped at an item boundary with a truncation note", async () => {
    site("big", rd("b", "/huge"));
    const r = await call("big", "b", {}, t1);
    assert.equal(r.ok, true);
    assert.ok(Array.isArray(r.data) && r.data.length > 10 && r.data.length < 50_000);
    assert.ok(JSON.stringify(r).length < 22_000, `output ${JSON.stringify(r).length} chars`);
    assert.match(r.truncated ?? "", /showing \d+ of 50000 items/);
  });

  test("an array whose first item alone exceeds the cap still returns some data", async () => {
    site("fat", rd("f", "/fat-item"));
    const r = await call("fat", "f", {}, t1);
    assert.equal(r.ok, true);
    assert.ok(r.truncated);
    assert.ok(
      Array.isArray(r.data) && r.data.length >= 1,
      `data: ${JSON.stringify(r.data).slice(0, 80)} / ${r.truncated}`,
    );
  });

  test("capping a long string keeps a prefix of the string itself, not of its JSON encoding", () => {
    const html = '<div class="a">\n'.repeat(3000);
    const { data } = capOutput(html);
    assert.equal(typeof data, "string");
    assert.ok(html.startsWith(data as string), `starts with ${JSON.stringify((data as string).slice(0, 30))}`);
  });

  test("capping an object with a big nested array returns a JSON value, not cut JSON text", () => {
    const value = {
      user: { id: 1 },
      timeline: Array.from({ length: 2000 }, (_, i) => ({ id: i, text: "tweet text here" })),
    };
    const { data } = capOutput(value);
    assert.equal(typeof data, "object", `got a ${typeof data}: ${JSON.stringify(data).slice(0, 60)}`);
  });

  test("a read answered 204 with no body succeeds without another send", async () => {
    site("e204", rd("e", "/empty"));
    const r = await call("e204", "e", {}, t1);
    assert.equal(r.class, "ok");
    assert.equal(r.data, null);
    assert.equal(fx.hits.length, 1, "no retry or example check after a 204");
  });

  test("an empty 200 read while the example args still answer is input (the missing-data check), not a heal", async () => {
    site("m204", {
      ...rd("s", "/maybe?q=alice"),
      slots: [{ param: "q", at: ["query:q"] }],
      params: [{ name: "q", example: "alice" }],
    });
    const r = await call("m204", "s", { q: "zz_no_results" }, t1);
    assert.equal(r.class, "input", JSON.stringify(r));
  });
});

/* ----------------------------------------------------------------- transport failures */

describe("timeouts and network errors", () => {
  test("a body that stalls after the headers times out with a clear reason", async () => {
    site("stall", rd("s", "/stall"));
    const t0 = Date.now();
    const r = await call("stall", "s", {}, { ...t1, timeoutMs: 300 });
    assert.equal(r.class, "error");
    assert.match(r.reason ?? "", /no response within 300 ms/);
    assert.ok(Date.now() - t0 < 2500);
  });

  test("a server that never answers times out; a reset is an error; a write reset is sent once and flagged ambiguous", async () => {
    site("net", rd("n", "/never"), rd("r", "/reset"), {
      name: "w",
      readOnly: false,
      request: { method: "POST", url: `${fx.base}/reset`, headers: {}, body: "x=1" },
      trigger: { url: `${fx.base}/` },
    });
    assert.match((await call("net", "n", {}, { ...t1, timeoutMs: 200 })).reason ?? "", /no response within 200 ms/);
    assert.equal((await call("net", "r", {}, t1)).class, "error");
    fx.hits.length = 0;
    const w = await call("net", "w", {}, { ...t1, allowWrites: true });
    assert.equal(w.class, "error");
    assert.equal(fx.hits.length, 1);
    assert.match(w.next ?? "", /may have gone through/);
  });

  test("a network error names its cause (refused, DNS), not just 'fetch failed'", async () => {
    const port = await new Promise<number>((r) => {
      const s = createServer();
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => r(p));
      });
    });
    saveSite(
      parseSite({
        name: "down",
        baseUrl: `http://127.0.0.1:${port}`,
        operations: [{ ...rd("d", "/"), request: { method: "GET", url: `http://127.0.0.1:${port}/x`, headers: {} } }],
      }),
    );
    const r = await call("down", "d", {}, t1);
    assert.equal(r.class, "error");
    assert.match(r.reason ?? "", /ECONNREFUSED|refused/i, `reason: ${r.reason}`);

    const dns = (async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.nowhere.test"), { code: "ENOTFOUND" }),
      });
    }) as typeof fetch;
    const d = await call("down", "d", {}, { ...t1, fetchImpl: dns });
    assert.match(d.reason ?? "", /ENOTFOUND/, `reason: ${d.reason}`);
  });

  test("429 reports the server's Retry-After (seconds and HTTP date)", async () => {
    site("rl", rd("s", "/r429?ra=120"), rd("d", `/r429?ra=${encodeURIComponent("Wed, 21 Oct 2026 07:28:00 GMT")}`));
    const s = await call("rl", "s", {}, t1);
    assert.equal(s.class, "rate");
    assert.match(`${s.reason} ${s.next}`, /120/, JSON.stringify(s));
    const d = await call("rl", "d", {}, t1);
    assert.equal(d.cooling, undefined);
    assert.match(`${d.reason} ${d.next}`, /2026-10-21|Oct 2026/, JSON.stringify(d));
  });
});

/* ----------------------------------------------------------------- classification */

const gqlOp = (over: Record<string, unknown> = {}): Operation =>
  OperationSchema.parse({
    name: "user",
    request: { method: "GET", url: "https://g.test/graphql?q=1", headers: {} },
    slots: [{ param: "login", at: ["query:q"] }],
    params: [{ name: "login" }],
    trigger: { url: "https://g.test/{login}" },
    response: { format: "json", extract: "data.user" },
    readOnly: true,
    ...over,
  });
const obs = (
  status: number,
  body: string,
  ct = "application/json",
  headers: Record<string, string> = {},
): Observed => ({
  status,
  headers: { "content-type": ct, ...headers },
  body,
});

describe("classification", () => {
  test("challenge pages from every listed vendor are blocked, whatever the status", () => {
    const o = gqlOp();
    const cases: [string, Observed][] = [
      [
        "Cloudflare 403",
        obs(
          403,
          "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>",
          "text/html",
        ),
      ],
      ["Cloudflare cf-mitigated", obs(403, "", "text/html", { "cf-mitigated": "challenge" })],
      ["Cloudflare 503", obs(503, "<title>Just a moment...</title>", "text/html")],
      ["Cloudflare WAF", obs(403, "<title>Attention Required! | Cloudflare</title>", "text/html")],
      [
        "Akamai",
        obs(
          403,
          '<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY>Reference #18.1 <a href="https://errors.edgesuite.net/18.1">',
          "text/html",
        ),
      ],
      ["DataDome JSON", obs(403, '{"url":"https://geo.captcha-delivery.com/captcha/?initialCid=AHrlqAAA"}')],
      ["PerimeterX JSON", obs(403, '{"appId":"PXu6b0qd2S","blockScript":"/u6b0qd2S/captcha/captcha.js","vid":"x"}')],
      ["PerimeterX 200 page", obs(200, "<html><body><div id=px-captcha></div>Press & Hold</body></html>", "text/html")],
      [
        "reCAPTCHA 200 interstitial",
        obs(200, '<html><div class="g-recaptcha" data-sitekey="x"></div></html>', "text/html"),
      ],
    ];
    for (const [name, r] of cases) assert.equal(classify(o, r).class, "blocked", name);
    assert.equal(
      classify(o, obs(429, "<title>Access denied | Error 1015</title> You are being rate limited", "text/html")).class,
      "rate",
    );
  });

  test("Imperva/Incapsula and Kasada interstitials are blocked (tier escalation), not drift or rate", () => {
    const o = gqlOp();
    const incapsula = obs(
      200,
      '<html><head><META NAME="robots" CONTENT="noindex,nofollow"><script src="/_Incapsula_Resource?SWJIYLWA=5074a744"></script></head><body><iframe src="/_Incapsula_Resource?CWUDNSAI=9">Request unsuccessful. Incapsula incident ID: 1</iframe></body></html>',
      "text/html",
    );
    assert.equal(classify(o, incapsula).class, "blocked", "Imperva");
    const kasada = obs(
      429,
      '<html><script src="/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3/ips.js"></script></html>',
      "text/html",
      { "x-kpsdk-ct": "abc" },
    );
    assert.equal(classify(o, kasada).class, "blocked", "Kasada");
  });

  test("400 with a CSRF marker is auth (DESIGN: 400/403 with login or CSRF markers)", () => {
    const w = gqlOp({ readOnly: false, response: { format: "json" } });
    assert.equal(classify(w, obs(403, '{"error":"CSRF token mismatch"}')).class, "auth");
    assert.equal(classify(w, obs(400, '{"error":"CSRF token mismatch"}')).class, "auth");
  });

  test("5xx is error (retry hint), 4xx without markers is not auth", () => {
    assert.equal(classify(gqlOp(), obs(503, "Service Unavailable", "text/plain")).class, "error");
    // one that names its wait is a limit
    assert.equal(
      classify(gqlOp(), obs(503, "Service Unavailable", "text/plain", { "retry-after": "30" })).class,
      "rate",
    );
    assert.equal(classify(gqlOp(), obs(500, '{"error":"internal"}')).class, "error");
    assert.equal(classify(gqlOp(), obs(403, '{"message":"CSRF token missing or incorrect."}')).class, "auth");
    assert.equal(classify(gqlOp(), obs(401, "")).class, "auth");
  });

  test("JSON served as text/html is still JSON; an HTML login page where JSON was expected is auth", () => {
    assert.equal(classify(gqlOp(), obs(200, '{"data":{"user":{"id":1}}}', "text/html; charset=utf-8")).class, "ok");
    assert.equal(
      classify(gqlOp(), obs(200, '<!doctype html><form><input name=u><input type="password"></form>', "text/html"))
        .class,
      "auth",
    );
  });

  test("GraphQL errors with null data map to rate/auth/drift/error", () => {
    const o = gqlOp();
    assert.equal(classify(o, obs(200, '{"errors":[{"message":"Rate limit exceeded"}],"data":null}')).class, "rate");
    assert.equal(classify(o, obs(200, '{"errors":[{"message":"Bad guest token"}]}')).class, "auth");
    assert.equal(classify(o, obs(200, '{"errors":[{"message":"PersistedQueryNotFound"}]}')).class, "drift");
  });

  test("GraphQL partial data: errors next to a null extract target are not a successful null", () => {
    const o = gqlOp();
    const rate = judge(
      o,
      obs(200, '{"data":{"user":null},"errors":[{"message":"Rate limit exceeded","path":["user"]}]}'),
    );
    assert.equal(rate.class, "rate", JSON.stringify(rate));
    const nf = judge(
      o,
      obs(
        200,
        `{"data":{"user":null},"errors":[{"type":"NOT_FOUND","path":["user"],"message":"Could not resolve to a User with the login of 'zz'."}]}`,
      ),
    );
    assert.notEqual(nf.class, "ok", JSON.stringify(nf));
    // errors on an unrelated field with the target present: still ok
    assert.equal(
      judge(o, obs(200, '{"data":{"user":{"id":1},"ads":null},"errors":[{"message":"x","path":["ads"]}]}')).class,
      "ok",
    );
  });

  test("a write answered 2xx is ok even when the landing page has a password field (it ran)", () => {
    const w = gqlOp({ readOnly: false, response: { format: "json" } });
    assert.equal(classify(w, obs(204, "", "")).class, "ok");
    const saved = judge(
      w,
      obs(200, '<!doctype html><h1>Settings saved</h1><form><input type="password" name="new"></form>', "text/html"),
    );
    assert.equal(saved.class, "ok", JSON.stringify(saved));
  });
});

/* ----------------------------------------------------------------- the ladder */

describe("execution ladder", () => {
  test("a remembered escalation does not stop --max-tier 1 from trying tier 1", async () => {
    site("mem", rd("l", "/plain"));
    rememberTier("mem", "l", 2);
    const r = await call("mem", "l", {}, t1);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 1);
  });

  test("a remembered browser tier with no browser here falls back to the op's own tier, which forgets it", async () => {
    site("nochrome", rd("l", "/plain"));
    rememberTier("nochrome", "l", 2);
    const was = process.env.API_ANYTHING_BROWSER;
    process.env.API_ANYTHING_BROWSER = join(HOME, "no-such-browser", "chrome");
    try {
      const r = await call("nochrome", "l", {}, { minIntervalMs: 0, timeoutMs: 3000 });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.tier, 1);
      assert.match(r.reason ?? "", /tier 2, remembered from an earlier call, needs a Chromium browser/);
      assert.equal(rememberedTier("nochrome", "l"), undefined);
    } finally {
      if (was === undefined) delete process.env.API_ANYTHING_BROWSER;
      else process.env.API_ANYTHING_BROWSER = was;
    }
  });
  test("an unknown arg name (a typo) is refused instead of silently using the default", async () => {
    site("typo", {
      ...rd("items", "/api/items?page=1"),
      slots: [{ param: "page", at: ["query:page"] }],
      params: [{ name: "page", default: "1", required: false }],
    });
    const r = await call("typo", "items", { pgae: "7" }, t1);
    assert.equal(r.class, "input", JSON.stringify(r));
    assert.equal(fx.hits.length, 0, "nothing sent");
  });

  test("a numeric arg in a form that would be rounded past 2^53 is input, and nothing is sent", async () => {
    site("big", {
      ...rd("items", "/api/items?page=1"),
      slots: [{ param: "page", at: ["query:page"] }],
      params: [{ name: "page", type: "number" }],
    });
    const r = await call("big", "items", { page: "9007199254740993e0" }, t1);
    assert.equal(r.class, "input", JSON.stringify(r));
    assert.match(r.reason ?? "", /would lose precision/);
    assert.equal(fx.hits.length, 0, "nothing sent");
    assert.deepEqual((await call("big", "items", { page: "9007199254740993" }, t1)).data, [
      { page: "9007199254740993" },
    ]);
  });

  test("a corrupt session or state file is reported as such: not 'check the args', and call() does not throw", async () => {
    site("corrupt", rd("l", "/plain"));
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(HOME, "sessions"), { recursive: true });
    writeFileSync(join(HOME, "sessions", "corrupt.json"), '{"cookies":[{"name":"a"');
    const s = await call("corrupt", "l", {}, t1);
    assert.notEqual(s.class, "input", JSON.stringify(s));
    rmSync(join(HOME, "sessions", "corrupt.json"));
    writeFileSync(join(HOME, "state.json"), '{"tier":');
    await assert.doesNotReject(call("corrupt", "l", {}, t1));
  });

  test("in-process concurrent calls to one site are paced and all answer", async () => {
    site("conc", rd("l", "/plain"));
    const t0 = Date.now();
    const rs = await Promise.all([1, 2, 3].map(() => call("conc", "l", {}, { ...t1, minIntervalMs: 100 })));
    assert.ok(rs.every((r) => r.ok));
    assert.ok(Date.now() - t0 >= 135, "3 requests at 100 ms ±30% spacing");
  });
});

/* ----------------------------------------------------------------- writes gating */

describe("allowWrites at every entry point", () => {
  const writeSite = () =>
    site("wr", rd("read", "/plain"), {
      name: "follow",
      readOnly: false,
      request: {
        method: "POST",
        url: `${fx.base}/api/follow`,
        headers: { "content-type": "application/json" },
        body: '{"id":"1"}',
      },
      trigger: { url: `${fx.base}/` },
      response: { format: "json" },
    });

  test("library: call refused without allowWrites, heal always refuses a write; nothing sent", async () => {
    writeSite();
    const r = await call("wr", "follow", {}, t1);
    assert.equal(r.class, "refused");
    const { heal } = await import("../../src/execute.js");
    assert.equal((await heal("wr", "follow", {}, { ...t1, allowWrites: true })).class, "refused");
    assert.equal(fx.hits.length, 0);
  });

  test("MCP: writes hidden and refused unless the server allows them", async () => {
    writeSite();
    const { createServer: mcp } = await import("../../src/mcp.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = mcp({});
    await server.connect(a);
    const client = new Client({ name: "probe", version: "0" });
    await client.connect(b);
    const list = await client.callTool({ name: "list_operations", arguments: { site: "wr" } });
    assert.doesNotMatch(JSON.stringify(list), /follow/);
    const r = await client.callTool({ name: "call_operation", arguments: { site: "wr", op: "follow", args: {} } });
    assert.match(JSON.stringify(r), /refused/);
    assert.equal(fx.hits.length, 0);
    await client.close();
  });

  const cli = (...args: string[]) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const p = spawn(process.execPath, ["--import", "tsx", join(ROOT, "src/cli.ts"), ...args], {
        cwd: ROOT,
        env: { ...process.env, API_ANYTHING_HOME: HOME },
      });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => resolve({ code: code ?? -1, out, err }));
    });

  test("CLI: a write without --allow-writes is refused; --dry redacts every credential and sends nothing", async () => {
    writeSite();
    site("dry", {
      ...rd("me", "/plain"),
      request: { method: "GET", url: `${fx.base}/plain`, headers: { authorization: "", "x-csrf-token": "" } },
      slots: [
        { ref: "session:authorization", at: ["header:authorization"] },
        { ref: "cookie:ct0", at: ["header:x-csrf-token"] },
      ],
    });
    saveSession("dry", {
      cookies: [cookie("ct0", "LIVE-CSRF-SECRET-1", "127.0.0.1")],
      values: { authorization: "Bearer LIVE-BEARER-SECRET" },
    });
    const w = await cli("call", "wr", "follow");
    assert.equal(w.code, 1);
    assert.match(w.out, /refused/);
    const d = await cli("call", "dry", "me", "--dry");
    assert.equal(d.code, 0, d.err);
    assert.doesNotMatch(d.out, /LIVE-/);
    assert.match(d.out, /<ct0>/);
    assert.equal(fx.hits.length, 0);
    // verify runs reads only
    const v = await cli("verify", "wr");
    assert.equal(fx.hits.filter((h) => h.method === "POST").length, 0, v.out);
  });

  test("CLI: an invalid --max-tier is rejected", async () => {
    site("mt", rd("l", "/plain"));
    const r = await cli("call", "mt", "l", "--max-tier", "abc");
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.err, /max-tier/);
  });
});

test("auth stays at tier 1 when no browser tier may run, and when a login is on record", async () => {
  site("pickyoff", rd("items", "/api/picky"));
  // capped at tier 1: the answer is the site's, with the login hint, not "needs tier 2"
  const capped = await call("pickyoff", "items", {}, t1);
  assert.equal(capped.class, "auth", JSON.stringify(capped));
  assert.equal(capped.tier, 1);
  assert.match(capped.next ?? "", /api-anything login pickyoff/);
  // a login was run for this site (its source is recorded, though its cookies are gone): recovery, not a probe
  saveSession("pickyoff", { cookies: [], values: {}, source: "window" });
  fx.hits.length = 0;
  const known = await call("pickyoff", "items", {}, { maxTier: 2, minIntervalMs: 0, timeoutMs: 3000 });
  assert.equal(known.class, "auth", JSON.stringify(known));
  assert.equal(known.tier, 1);
  assert.equal(fx.hits.filter((h) => h.url === "/api/picky").length, 1, "one request, no page fetch");
});

/* ----------------------------------------------------------------- two processes */

test("two processes merging browser cookies into one jar lose nothing", async () => {
  const script = (tag: string) => `
    import { mergeCapture } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/session.ts")).href)};
    for (let i = 0; i < 150; i++) mergeCapture("race", [{ name: "${tag}" + i, value: "v", domain: "race.test", path: "/", expires: -1, httpOnly: false, secure: false }]);
  `;
  const run = (tag: string) =>
    new Promise<number>((resolve) => {
      const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script(tag)], {
        cwd: ROOT,
        env: { ...process.env, API_ANYTHING_HOME: HOME },
        stdio: "inherit",
      });
      p.on("close", (c) => resolve(c ?? -1));
    });
  const codes = await Promise.all([run("a"), run("b")]);
  assert.deepEqual(codes, [0, 0]);
  const n = loadSession("race").cookies.length;
  assert.equal(n, 300, `jar kept ${n} of 300 cookies`);
});

describe("a read refused for the browser's identity headers", () => {
  const UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
  /** what a learned op copies from Chrome, identity and all */
  const chrome = () => ({
    "user-agent": UA,
    "sec-ch-ua": '"Chromium";v="130", "Google Chrome";v="130"',
    "sec-ch-ua-platform": '"macOS"',
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "empty",
    accept: "application/json",
    referer: `${fx.base}/`,
  });
  const at = (path: string, over: Record<string, unknown> = {}) =>
    rd("from", path, { request: { method: "GET", url: `${fx.base}${path}`, headers: chrome() }, ...over });
  const sent = (path: string) => fx.hits.filter((h) => h.url.startsWith(path));

  test("plain HTTP answers without them at tier 1, under max tier 1, and nothing is kept", async () => {
    site("sorry", at("/api/sorry?site=arxiv.org"));
    const r = await call("sorry", "from", {}, t1);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.deepEqual(r.data, [{ sorry: "ok" }]);
    assert.match(r.reason ?? "", /^tier 1 said auth \(HTTP 419: Sorry\); plain HTTP answered without the browser's/);
    const [first, second] = sent("/api/sorry");
    assert.equal(sent("/api/sorry").length, 2);
    assert.match(String(first!.headers["user-agent"]), /Chrome\//);
    assert.equal(second!.url, first!.url);
    assert.doesNotMatch(String(second!.headers["user-agent"]), /Chrome\//);
    for (const h of ["sec-ch-ua", "sec-ch-ua-platform", "sec-fetch-site", "sec-fetch-dest"])
      assert.equal(second!.headers[h], undefined, h);
    assert.equal(second!.headers.accept, "application/json");
    assert.equal(second!.headers.referer, `${fx.base}/`);
    assert.equal(rememberedTier("sorry", "from"), undefined);
    fx.hits.length = 0;
    assert.equal((await call("sorry", "from", {}, t1)).ok, true);
    assert.equal(sent("/api/sorry").length, 2, "the next call sends the stored template first again");
  });

  test("a wall that answers 403 (blocked) gets the same retry instead of a browser", async () => {
    site("sorry403", at("/api/sorry?wall=403"));
    const r = await call("sorry403", "from", {}, t1);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.match(r.reason ?? "", /^tier 1 said blocked/);
    assert.equal(sent("/api/sorry").length, 2);
  });

  test("a site that wants the Chrome user-agent answers the first request: no retry", async () => {
    site("wantsua", at("/api/picky"));
    const r = await call("wantsua", "from", {}, t1);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.reason, undefined);
    assert.equal(sent("/api/picky").length, 1);
  });

  test("a write is sent once, even after a 401 a write may be retried after", async () => {
    site(
      "sorrywrite",
      at("/api/sorry", {
        readOnly: false,
        request: { method: "POST", url: `${fx.base}/api/sorry?wall=401`, headers: chrome(), body: "x=1" },
      }),
    );
    const r = await call("sorrywrite", "from", {}, { ...t1, allowWrites: true });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(sent("/api/sorry").length, 1);
  });

  test("no retry for an op without them, a login on record, or a slot that fills the user-agent", async () => {
    site("bare419", rd("from", "/api/picky"));
    assert.equal((await call("bare419", "from", {}, t1)).class, "auth");
    assert.equal(sent("/api/picky").length, 1, "nothing to remove");

    fx.hits.length = 0;
    site("signedin", at("/api/sorry", { learnedLoggedIn: true }));
    assert.equal((await call("signedin", "from", {}, t1)).class, "auth");
    assert.equal(sent("/api/sorry").length, 1, "learned signed in");

    fx.hits.length = 0;
    site("withref", at("/api/sorry", { slots: [{ ref: "cookie:ct0", at: ["header:x-csrf-token"] }] }));
    saveSession("withref", { cookies: [cookie("ct0", "c", "127.0.0.1")], values: {} });
    assert.equal((await call("withref", "from", {}, t1)).class, "auth");
    assert.equal(sent("/api/sorry").length, 1, "takes a cookie");

    fx.hits.length = 0;
    saveSite(parseSite({ name: "jarlogin", baseUrl: fx.base, loginCookies: ["sid"], operations: [at("/api/sorry")] }));
    saveSession("jarlogin", { cookies: [cookie("sid", "s", "127.0.0.1")], values: {} });
    assert.equal((await call("jarlogin", "from", {}, t1)).class, "auth");
    assert.equal(sent("/api/sorry").length, 1, "a live login cookie in the jar");

    fx.hits.length = 0;
    site(
      "uaslot",
      at("/api/sorry", {
        params: [{ name: "ua", required: true }],
        slots: [{ param: "ua", at: ["header:user-agent"] }],
      }),
    );
    assert.equal((await call("uaslot", "from", { ua: UA }, t1)).class, "auth");
    assert.equal(sent("/api/sorry").length, 1, "the caller fills the user-agent");
  });

  test("a retry answering 429 is the call's answer: no browser", async () => {
    site("sorryrate", at("/api/sorry?bare=429"));
    const r = await call("sorryrate", "from", {}, { minIntervalMs: 0, timeoutMs: 3000 });
    assert.equal(r.class, "rate", JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.match(r.reason ?? "", /^tier 1 said auth .*without the browser's identity headers: /);
    assert.equal(sent("/api/sorry").length, 2);
    assert.equal(rememberedTier("sorryrate", "from"), undefined);
  });

  test("a retry refused again leaves the ladder as it was: tier 1's auth and the login hint", async () => {
    site("sorryagain", at("/api/sorry?bare=419"));
    const r = await call("sorryagain", "from", {}, t1);
    assert.equal(r.class, "auth", JSON.stringify(r));
    assert.equal(r.tier, 1);
    assert.equal(r.reason, "HTTP 419: Sorry");
    assert.match(r.next ?? "", /api-anything login sorryagain/);
    assert.equal(sent("/api/sorry").length, 2);
  });
});

test("two processes writing state.json (tier memory, stale marks) lose nothing", async () => {
  const script = (tag: string) => `
    import { rememberTier } from ${JSON.stringify(pathToFileURL(join(ROOT, "src/store.ts")).href)};
    for (let i = 0; i < 150; i++) rememberTier("race", "${tag}" + i, 2);
  `;
  const run = (tag: string) =>
    new Promise<number>((resolve) => {
      const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script(tag)], {
        cwd: ROOT,
        env: { ...process.env, API_ANYTHING_HOME: HOME },
        stdio: "inherit",
      });
      p.on("close", (c) => resolve(c ?? -1));
    });
  assert.deepEqual(await Promise.all([run("a"), run("b")]), [0, 0]);
  const { readFileSync } = await import("node:fs");
  const n = Object.keys(JSON.parse(readFileSync(join(HOME, "state.json"), "utf8")).tier).length;
  assert.equal(n, 300, `state kept ${n} of 300 tier entries`);
});
