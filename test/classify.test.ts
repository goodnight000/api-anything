import assert from "node:assert/strict";
import { test } from "node:test";
import { botWall, classify, consentStep, emptyResults, judge, type Observed, signInForm } from "../src/classify.js";
import { MAX_PAGE_ELEMENTS } from "../src/extract.js";
import { type Operation, OperationSchema, ResponseSchema } from "../src/spec.js";

const op = (over: Record<string, unknown> = {}): Operation =>
  OperationSchema.parse({
    name: "getUser",
    request: { method: "GET", url: "https://x.com/i/api/graphql/ID/UserByScreenName?variables=%7B%7D", headers: {} },
    slots: [{ param: "screen_name", at: ["query:variables", "json:/screen_name"] }],
    trigger: { url: "https://x.com/{screen_name}" },
    params: [{ name: "screen_name" }],
    response: { format: "json", extract: "data.user" },
    readOnly: true,
    ...over,
  });

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Observed => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const html = (status: number, body: string): Observed => ({
  status,
  headers: { "content-type": "text/html; charset=utf-8" },
  body,
});
const cls = (o: Operation, r: Observed) => classify(o, r).class;

test("a body nested past the parser's stack is error, and names the depth instead of quoting it", () => {
  const deep = "[".repeat(20_000) + "]".repeat(20_000);
  const reason = "response is not JSON: the body nests too deeply to parse";
  const judged = judge(op(), json(200, deep));
  assert.equal(judged.class, "error");
  assert.equal(judged.reason, reason);
  // the same body where the extract path would read it, and an op with no extract at all
  assert.equal(judge(op(), json(200, `{"data":${deep}}`)).reason, reason);
  assert.equal(judge(op({ response: { format: "json" } }), json(200, deep)).reason, reason);
  // a shallow body still reads as the shape it is
  assert.equal(judge(op(), json(200, { data: { user: { id: 1 } } })).class, "ok");
});

test("judge classifies raw JSON before projection and shares only its own call's data", () => {
  const operation = op({ response: { format: "json", extract: "data.user", pick: ["id", "name"] } });
  const first = judge(operation, json(200, '{"data":{"user":{"id":9007199254740993,"name":"first"}}}'));
  assert.deepEqual(first, { class: "ok", reason: "ok", data: { id: "9007199254740993", name: "first" } });
  assert.deepEqual(judge(operation, json(200, { data: { user: { id: 2, name: "second" } } })), {
    class: "ok",
    reason: "ok",
    data: { id: 2, name: "second" },
  });
  assert.equal(
    judge(operation, json(200, { data: { user: null }, errors: [{ message: "login_required" }] })).class,
    "auth",
  );
  assert.equal(judge(operation, json(200, { error: { status: "UNAVAILABLE" } })).class, "error");
  assert.equal(judge(operation, json(200, { data: { other: [] } })).class, "drift");
});

test("failureWhen checks structured responses without mistaking missing paths for values", () => {
  const failureWhen = [{ path: "meta.error", op: "nonNull" }];
  const payload = { meta: { error: "private response detail" }, items: [{ id: 1 }] };
  const operation = op({ response: { failureWhen, extract: "items" } });
  const failed = judge(operation, json(200, payload));
  assert.equal(failed.class, "error");
  assert.match(failed.reason, /meta\.error/);
  assert.ok(!failed.reason.includes(payload.meta.error));
  assert.equal(failed.data, undefined);
  assert.equal(judge(operation, json(401, payload)).class, "auth");
  assert.equal(judge(operation, json(429, payload)).class, "rate");
  assert.equal(judge(operation, json(204, "")).class, "ok");
  assert.equal(judge(operation, json(200, "not JSON")).class, "drift");
  assert.deepEqual(judge(op({ response: { extract: "items" } }), json(200, payload)).data, payload.items);

  const graph = op({ response: { extract: "data.user", failureWhen: [{ path: "errors", op: "nonNull" }] } });
  assert.equal(judge(graph, json(200, { data: { user: null }, errors: [{ message: "rate limit" }] })).class, "rate");

  const embedded = { format: "embedded", embedded: { regex: "window.DATA = (\\{)" }, extract: "items", failureWhen };
  const page = (data: unknown) => html(200, `<html><script>window.DATA = ${JSON.stringify(data)}</script></html>`);
  const embeddedRead = op({ response: embedded });
  assert.equal(judge(embeddedRead, page(payload)).class, "error");
  assert.deepEqual(judge(embeddedRead, page({ ...payload, meta: { error: null } })).data, payload.items);
  assert.equal(judge(embeddedRead, html(200, "<html></html>")).class, "drift");
  assert.equal(judge(op({ readOnly: false, response: embedded }), page(payload)).failureCondition, true);

  for (const invalid of [
    { format: "html", failureWhen },
    { format: "embedded", failureWhen },
    { failureWhen: [{ path: "[0]..error", op: "nonNull" }] },
    { failureWhen: [{ path: "items[*].error", op: "nonNull" }] },
    { failureWhen: [{ path: "success", op: "eq" }] },
    { failureWhen: [{ path: "success", op: "eq", value: {} }] },
  ])
    assert.equal(ResponseSchema.safeParse(invalid).success, false);
});

test("valid XSSI text is data rather than drift", () => {
  const operation = op({ response: { format: "json", xssiPrefix: "for (;;);", extract: "data.user" } });
  assert.deepEqual(judge(operation, json(200, 'for (;;);{"data":{"user":{"name":"for (;;);"}}}')), {
    class: "ok",
    reason: "ok",
    data: { name: "for (;;);" },
  });
});

test("an inherited object member never stands in for missing response data", () => {
  for (const extract of ["toString", "constructor", "__proto__"]) {
    const operation = op({ response: { format: "json", extract } });
    assert.equal(judge(operation, json(200, "{}")).class, "drift");
    assert.deepEqual(judge(operation, json(200, `{"${extract}":42}`)), { class: "ok", reason: "ok", data: 42 });
  }
});

test("judge resolves JSON-in-string targets per call and retains the selected RPC's status", () => {
  const operation = op({ response: { format: "json", extract: "[1][2].items", pick: ["id"] } });
  const response = (payload: string | null, status?: number) =>
    json(200, [
      ["wrb.fr", "other", null, null, null, [8]],
      ["wrb.fr", "target", payload, null, null, status === undefined ? null : [status]],
    ]);
  assert.deepEqual(judge(operation, response('{"items":[{"id":9007199254740993}]}')), {
    class: "ok",
    reason: "ok",
    data: [{ id: "9007199254740993" }],
  });
  assert.deepEqual(judge(operation, response('{"items":[{"id":2}]}')).data, [{ id: 2 }]);
  assert.deepEqual(judge(operation, response('{"items":null}')), { class: "ok", reason: "ok", data: null });
  assert.equal(judge(operation, response("{}")).class, "drift");
  assert.equal(judge(operation, response(null, 13)).server, true);
  assert.equal(judge(operation, json(200, [["wrb.fr", "other", null, null, null, [8]]])).class, "drift");
  assert.equal(judge(op(), json(200, { data: '{"user":null}', errors: [{ message: "rate limit" }] })).class, "rate");
});

test("ok: 2xx JSON with the extract path present", () => {
  assert.deepEqual(classify(op(), json(200, { data: { user: { name: "NASA" } } })), { class: "ok", reason: "ok" });
  assert.equal(
    cls(op({ response: { format: "json", xssiPrefix: ")]}'", extract: "a" } }), json(200, ')]}\'\n{"a":1}')),
    "ok",
  );
});

test("drift: 404 on templated API path, persisted-query errors, missing extract, shape change", () => {
  assert.equal(cls(op(), json(404, { message: "Query not found" })), "drift");
  assert.equal(cls(op(), json(200, { errors: [{ message: "PersistedQueryNotFound" }], data: null })), "drift");
  assert.equal(cls(op(), json(400, { errors: [{ message: "The following features cannot be null: x" }] })), "drift");
  assert.equal(cls(op(), json(200, { data: {} })), "drift");
  const shaped = op({
    response: {
      format: "json",
      shape: { a: "object", "a.b": "string", "a.c": "number", "a.d": "array", "a.e": "boolean" },
    },
  });
  assert.equal(cls(shaped, json(200, { a: { b: "x", c: 1, d: [], e: null } })), "ok");
  assert.equal(cls(shaped, json(200, { z: { y: 1 } })), "drift");
  assert.equal(
    cls(op(), html(200, "<!doctype html><title>x</title><div>app</div>")),
    "drift",
    "HTML where JSON expected",
  );
  assert.equal(cls(op(), json(200, "not json at all")), "drift");
});

test("404 with the param in the URL path is input (the entity does not exist)", () => {
  const byPath = op({ slots: [{ param: "screen_name", at: ["path:0"] }] });
  assert.equal(cls(byPath, json(404, {})), "input");
});

test("auth: 401, 403 with login markers, require_login, HTML login page, login redirect, GraphQL auth error", () => {
  assert.equal(cls(op(), json(401, { errors: [{ code: 32, message: "Could not authenticate you" }] })), "auth");
  assert.equal(cls(op(), json(403, { message: "login_required" })), "auth");
  assert.equal(
    cls(
      op(),
      json(401, { message: "Please wait a few minutes before you try again.", require_login: true, status: "fail" }),
    ),
    "auth",
    "Instagram require_login wins over the rate wording",
  );
  assert.equal(cls(op(), html(200, '<html><form><input type="password" name="pass"></form></html>')), "auth");
  assert.equal(
    cls(op(), { ...json(200, { data: { user: {} } }), url: "https://x.com/i/flow/login?redirect=1" }),
    "auth",
  );
  assert.equal(cls(op(), json(200, { errors: [{ message: "Bad guest token" }], data: null })), "auth");
});

test("rate: 429 and rate-limit wording on errors", () => {
  const direct = classify(op(), json(429, {}));
  assert.deepEqual([direct.class, direct.operationRateLimit], ["rate", true]);
  const inBand = classify(op(), json(200, { error: { code: 429 } }));
  assert.deepEqual([inBand.class, inBand.operationRateLimit], ["rate", undefined]);
  assert.equal(cls(op(), json(420, { message: "Rate limit exceeded" })), "rate");
});

test("rate: a failed page is a limit only when what it shows says so, and a page that is not found never is", () => {
  const listing = op({
    request: { method: "GET", url: "https://x.com/properties/1", headers: {} },
    slots: [{ param: "screen_name", at: ["path:1"] }],
    response: { format: "html", html: { items: "h1", fields: { title: "" } } },
  });
  const notice = "<p>We use cookies for security and rate-limiting.</p>";
  const script = '<script>window.__CONFIG__={"features":["rate-limiting"]}</script>';
  const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
  for (const status of [404, 410])
    for (const body of [script, notice]) {
      const c = classify(listing, html(status, page(`<h1>This property has gone</h1>${body}`)));
      assert.deepEqual([c.class, c.reason], ["input", `HTTP ${status}: not found`]);
    }
  assert.equal(cls(listing, html(403, page(`<h1>Forbidden</h1>${script}`))), "blocked");
  assert.equal(cls(listing, html(500, page(`<h1>Error</h1>${script}`))), "error");

  // a page may begin with text, and one too large to read says nothing
  assert.equal(cls(listing, html(404, `This property has gone ${script}`)), "input");
  assert.equal(cls(listing, html(503, page(`<p>Down</p>${script}${"<br>".repeat(200_001)}`))), "error");

  const limits: Observed[] = [
    html(403, page("<h1>Too many requests</h1><p>Try again later.</p>")),
    html(503, page("<p>Too many <strong>requests</strong></p>")),
    html(503, page("<title>Slow down</title>")),
    html(429, page("<h1>Not found</h1>")),
    { ...html(404, page("<h1>Not found</h1>")), headers: { "content-type": "text/html", "retry-after": "60" } },
    json(404, { message: "Too many requests" }),
    { status: 404, headers: { "content-type": "text/plain" }, body: "Too many requests" },
    // a framework's default type on a bare message or on JSON makes neither a page
    html(404, "Too many requests"),
    html(404, '{"error":"rate limit exceeded"}'),
  ];
  for (const r of limits) assert.equal(cls(listing, r), "rate", `${r.status} ${r.body}`);
  // markup-split rate text on a 404/410 stays not-found
  assert.equal(cls(listing, html(404, page("<p>Too many <strong>requests</strong></p>"))), "input");
});

test("rate: any failure that names its wait in Retry-After; a 2xx with one is still its answer", () => {
  const rows: [Observed, string, number | undefined][] = [
    [json(503, "down for maintenance", { "retry-after": "120" }), "rate", 120_000],
    [json(403, { message: "locked" }, { "retry-after": "60" }), "rate", 60_000],
    [json(500, "boom", { "retry-after": "30" }), "rate", 30_000],
    [json(503, "down for maintenance"), "error", undefined],
    [json(429, {}, { "retry-after": "300" }), "rate", 300_000],
    [json(200, { data: { user: { id: 1 } } }, { "retry-after": "5" }), "ok", undefined],
    // Retry-After: 0 names no wait (Reddit's network block page), so the 403 is a block the next tier may pass
    [
      {
        ...html(403, "<p>blocked by network security.</p>"),
        headers: { "content-type": "text/html", "retry-after": "0" },
      },
      "blocked",
      undefined,
    ],
    [json(429, {}, { "retry-after": "0" }), "rate", 0],
  ];
  for (const [r, want, ms] of rows) {
    const c = classify(op(), r);
    assert.deepEqual([c.class, c.retryAfterMs], [want, ms], `${r.status} ${JSON.stringify(r.headers)}`);
  }
  // a wall that names a wait is still a wall
  const wall = html(503, "<html><head><title>Just a moment...</title></head><div id=cf-chl-x></div></html>");
  assert.equal(cls(op(), { ...wall, headers: { ...wall.headers, "retry-after": "10" } }), "blocked");
});

test("rate: a 403 or 429 with an exhausted quota uses a valid epoch reset when Retry-After is absent", () => {
  const reset = Math.floor(Date.now() / 1000) + 45 * 60;
  const quota = { "x-ratelimit-limit": "60", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) };
  for (const status of [403, 429]) {
    const c = classify(op(), json(status, {}, quota));
    assert.deepEqual([c.class, c.rateLimitResetAt], ["rate", reset * 1000]);
    assert.ok(c.retryAfterMs! > 30 * 60_000 && c.retryAfterMs! <= 45 * 60_000);
  }
  for (const status of [403, 429]) {
    const explicit = classify(op(), json(status, {}, { ...quota, "retry-after": "120" }));
    assert.deepEqual(
      [explicit.class, explicit.retryAfterMs, explicit.rateLimitResetAt, explicit.operationRateLimit],
      ["rate", 120_000, undefined, undefined],
    );
  }
  for (const value of ["invalid", "120", String(reset + 7200)]) {
    const c = classify(op(), json(403, {}, { ...quota, "x-ratelimit-reset": value }));
    assert.deepEqual([c.class, c.retryAfterMs, c.rateLimitResetAt], ["rate", undefined, undefined]);
  }
  assert.equal(cls(op(), json(403, {}, { ...quota, "x-ratelimit-remaining": "42" })), "blocked");
  assert.equal(cls(op(), json(200, { data: { user: { id: 1 } } }, quota)), "ok");
  for (const status of [403, 429]) {
    const c = classify(
      op(),
      json(status, { message: "You have exceeded a secondary rate limit" }, { "x-ratelimit-remaining": "42" }),
    );
    assert.deepEqual([c.class, c.retryAfterMs], ["rate", undefined]);
  }
});

test("blocked: 451 is refused to this network or region, with or without a body", () => {
  for (const r of [json(451, { message: "Unavailable for legal reasons" }), json(451, "")]) {
    const c = classify(op(), r);
    assert.equal(c.class, "blocked");
    assert.match(c.reason, /^HTTP 451: not available from this network or region/);
    assert.equal(c.missing, undefined);
  }
});

test("blocked: vendor challenge pages even at 200, cf-mitigated, bare 403", () => {
  assert.equal(
    cls(
      op(),
      html(
        403,
        "<html><head><title>Just a moment...</title></head><script src=/cdn-cgi/challenge-platform/h/b/cf-chl-x></script></html>",
      ),
    ),
    "blocked",
  );
  assert.equal(
    cls(op(), html(200, '<html><script src="https://ct.captcha-delivery.com/c.js"></script></html>')),
    "blocked",
  );
  assert.equal(cls(op(), json(403, { url: "https://geo.captcha-delivery.com/captcha/?initialCid=x" })), "blocked");
  assert.equal(cls(op(), html(200, '<div id="px-captcha"></div>')), "blocked");
  assert.equal(cls(op(), html(200, "<html><title>Reddit - Prove your humanity</title></html>")), "blocked");
  assert.equal(
    cls(op(), html(403, "<H1>Access Denied</H1> Reference #18.1 https://errors.edgesuite.net/18.1")),
    "blocked",
  );
  assert.equal(cls(op(), { ...json(403, ""), headers: { "cf-mitigated": "challenge" } }), "blocked");
  assert.equal(cls(op(), json(403, "")), "blocked");
  const reason = classify(op(), html(200, "<html><title>Just a moment...</title></html>")).reason;
  assert.match(reason, /Cloudflare/);
});

test("a large legit HTML page that mentions recaptcha is not blocked", () => {
  const page = op({ response: { format: "html", html: { items: "tr.athing", fields: { t: "a" } } }, slots: [] });
  const body = `<html><script src="https://www.google.com/recaptcha/api.js"></script>${"<tr class=athing><td><a>x</a></td></tr>".repeat(3000)}</html>`;
  assert.equal(cls(page, html(200, body)), "ok");
  assert.equal(cls(page, html(200, "<html><p>nothing here</p></html>")), "drift");
});

test("a small page whose recipe finds its items is not walled by a CAPTCHA widget on it; the widget alone is", () => {
  const page = op({ response: { format: "html", html: { items: "li.row", fields: { t: "" } } }, slots: [] });
  const widget = `<script src="https://www.google.com/recaptcha/api.js" async defer></script><div class="g-recaptcha" data-sitekey="k"></div>`;
  const rows = '<ul><li class="row">a</li><li class="row">b</li><li class="row">c</li></ul>';
  // a comment form under the list carries the widget: the page is the data
  assert.equal(cls(page, html(200, `<html><body>${rows}<form action="/comment">${widget}</form></body></html>`)), "ok");
  assert.equal(cls(page, html(200, `<html><body><form action="/verify">${widget}</form></body></html>`)), "blocked");
  // a vendor's interstitial markers stay a wall whatever data the page carries
  const dd = '<script src="https://ct.captcha-delivery.com/c.js"></script>';
  assert.equal(cls(page, html(200, `<html><body>${dd}${rows}</body></html>`)), "blocked");
  // a 404/410 page that loads a CAPTCHA widget in its layout is not a bot wall
  const byPath = op({
    request: { method: "GET", url: "https://example.com/anime/999999", headers: {} },
    slots: [{ param: "id", at: ["path:1"] }],
    params: [{ name: "id" }],
    response: { format: "html", html: { items: "h1", fields: { title: "" } } },
  });
  for (const status of [404, 410]) {
    assert.equal(cls(byPath, html(status, `<html><body><h1>Not found</h1>${widget}</body></html>`)), "input");
    // an actual interstitial marker on a 404 still blocks
    assert.equal(cls(byPath, html(status, `<html><body>${dd}</body></html>`)), "blocked");
  }
});

test("a sign-in form that embeds a CAPTCHA widget is auth; a CAPTCHA page with no sign-in form is blocked", () => {
  const widget = `<script src="https://www.google.com/recaptcha/api.js" async defer></script><div class="g-recaptcha" data-sitekey="k"></div>`;
  const signIn = `<!doctype html><html><head><title>Sign in</title></head><body><form action="/session" method="post"><input name="username"><input type="password" name="password">${widget}<button>Sign in</button></form></body></html>`;
  const interstitial = `<!doctype html><html><head><title>One more step</title></head><body><form action="/verify" method="post">${widget}</form></body></html>`;
  const listed = op({ response: { format: "html", html: { items: "li.r", fields: { t: "" } } } });
  const write = op({ readOnly: false, response: { format: "json" } });
  // an interstitial's own markers win over any form on the page (a hidden or unrelated login form)
  const walled = `<!doctype html><html><head><title>One more step</title></head><body><script src="https://geo.captcha-delivery.com/captcha/"></script><form name="js_challenge"><input name="username"><input type="password" name="password"></form></body></html>`;
  // a script that rides on ordinary pages, named first, must not hide another vendor's interstitial
  const both = walled.replace(
    "<body>",
    '<body><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>',
  );
  assert.equal(cls(op(), html(403, both)), "blocked");
  // Kasada's headers ride on its sites' ordinary answers: a 403 sign-in form with them asks for a login
  assert.equal(
    cls(op(), { status: 403, headers: { "content-type": "text/html", "x-kpsdk-ct": "t" }, body: signIn }),
    "auth",
  );
  assert.equal(
    cls(op(), { status: 403, headers: { "content-type": "text/html", "x-kpsdk-ct": "t" }, body: walled }),
    "blocked",
  );
  for (const o of [op(), listed, write]) {
    for (const status of [200, 403]) {
      assert.equal(cls(o, html(status, signIn)), "auth", `${o.response.format} ${status}`);
      assert.equal(cls(o, html(status, interstitial)), "blocked", `${o.response.format} ${status}`);
      assert.equal(cls(o, html(status, walled)), "blocked", `walled ${o.response.format} ${status}`);
    }
  }
  // the form is found however long the attributes before its action
  const long = signIn
    .replace("<form ", `<form data-state="${"x".repeat(2100)}" `)
    .replace('<input name="username">', "");
  assert.equal(cls(op(), html(403, long)), "auth");
});

test("input: 400 naming a param; error: 5xx and unexplained GraphQL errors", () => {
  assert.equal(cls(op(), json(400, { error: "screen_name is invalid" })), "input");
  assert.equal(cls(op(), json(400, { error: "something odd" })), "error");
  assert.equal(cls(op(), json(503, "upstream")), "error");
  assert.equal(cls(op(), json(200, { errors: [{ message: "User has been suspended" }], data: null })), "error");
});

test("an error status in a 200 body is judged as the HTTP status it stands for, never as moved data", () => {
  // Google batchexecute (issue #21): the payload's place holds a gRPC status instead
  const rpc = op({ response: { format: "json", xssiPrefix: ")]}'", extract: "[0][0][2][1]" } });
  const status = (code: number) => json(200, `)]}'\n\n39\n[["wrb.fr",null,null,null,null,[${code}]]]\n`);
  assert.deepEqual(classify(rpc, status(13)), {
    class: "error",
    reason: `HTTP 200 carrying batchexecute error 13 (INTERNAL), judged as HTTP 500: )]}' 39 [["wrb.fr",null,null,null,null,[13]]]`,
    server: true,
  });
  assert.equal(cls(rpc, status(14)), "error");
  assert.equal(cls(rpc, status(8)), "rate");
  assert.equal(cls(rpc, status(16)), "auth");
  // NOT_FOUND is a 404: missing data, which the example args tell apart from drift
  assert.deepEqual([cls(rpc, status(5)), classify(rpc, status(5)).missing], ["drift", true]);
  // a bad request names no param: like missing data, the example args tell bad args (input) from drift
  assert.deepEqual([cls(rpc, status(3)), classify(rpc, status(3)).missing], ["drift", true]);
  // the status of the RPC the extract path reads, not of another one that failed first
  const two = op({ response: { format: "json", extract: "[1][2].data" } });
  const pair = JSON.stringify([
    ["wrb.fr", "other", null, null, null, [8]],
    ["wrb.fr", "target", null, null, null, [13]],
  ]);
  assert.equal(cls(two, json(200, pair)), "error");
  // the target RPC is absent: another one's status is not its answer, so the data is missing
  assert.equal(cls(two, json(200, JSON.stringify([["wrb.fr", "other", null, null, null, [8]]]))), "drift");
  // a second RPC's failure does not undo the data the extract path finds
  const mixed = `)]}'\n\n9\n[["wrb.fr",null,"[0,[\\"a\\"]]"],["wrb.fr",null,null,null,null,[13]]]\n`;
  assert.equal(cls(rpc, json(200, mixed)), "ok");

  // {"error": {...}} with a gRPC status or an HTTP code, and JSON-RPC
  assert.equal(cls(op(), json(200, { error: { code: 503, message: "backend", status: "UNAVAILABLE" } })), "error");
  assert.equal(cls(op(), json(200, { error: { code: 429, message: "slow down" } })), "rate");
  assert.equal(cls(op(), json(200, { error: { code: 401, message: "who are you" } })), "auth");
  assert.equal(cls(op(), json(200, { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "oops" } })), "error");
  assert.equal(cls(op(), json(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "no method" } })), "drift");
  // an app's own error code is not a status: the missing data decides, as before
  assert.equal(cls(op(), json(200, { error: { code: 190, message: "token expired" } })), "drift");
  // without an extract path the body is the answer, so its error is too; data next to an error field is fine
  const whole = op({ response: { format: "json" } });
  assert.equal(cls(whole, json(200, { error: { status: "INTERNAL" } })), "error");
  assert.equal(cls(op(), json(200, { data: { user: { name: "x" } }, error: { code: 500 } })), "ok");
  // data whose shape changed is drift, whatever error member sits next to it
  const shaped = op({
    response: {
      format: "json",
      extract: "data",
      shape: { data: "object", "data.a": "string", "data.b": "number", "data.c": "array", "data.d": "string" },
    },
  });
  assert.equal(cls(shaped, json(200, { data: { newField: 42 }, error: { status: "INTERNAL" } })), "drift");
  // a null target next to an error is the error, not a successful null; a plain null is still ok
  const nullable = op({ response: { format: "json", extract: "data" } });
  assert.equal(cls(nullable, json(200, { data: null, error: { code: 503, status: "UNAVAILABLE" } })), "error");
  assert.equal(cls(nullable, json(200, { data: null })), "ok");
  // only gRPC's own names count: an inherited property name is no status
  assert.equal(cls(op(), json(200, { error: { status: "toString" } })), "drift");
  // a server failure, at the status line or in the body, says so: nothing is learned about the request
  assert.equal(classify(rpc, status(13)).server, true);
  assert.equal(classify(op(), json(502, "bad gateway")).server, true);
  assert.equal(classify(rpc, status(3)).server, undefined);
  // a write's 200 that carries one was refused, not done
  assert.equal(cls(op({ readOnly: false, response: { format: "json" } }), status(3)), "error");
});

test("embedded: missing data is drift, present is ok", () => {
  const emb = op({ response: { format: "embedded", embedded: { regex: "data:(\\[)" } } });
  assert.equal(cls(emb, html(200, "<script>x({data:[1,2]})</script>")), "ok");
  assert.equal(cls(emb, html(200, "<script>nothing</script>")), "drift");
});

test("a large 200 verification page is a wall, not missing data", () => {
  const body = `<html dir="rtl"><head><title>Verifying...</title></head><body><h1>Verifying your request...</h1><p>Please wait while we verify your session.</p><script>/*${"x".repeat(70_000)}*/</script></body></html>`;
  // over the 64 KB a challenge page is allowed: the size gate skips it, its own words still settle it
  assert.match(botWall(html(200, body)) ?? "", /verification page \(HTTP 200\)/);
  const emb = op({ response: { format: "embedded", embedded: { regex: "data:(\\[)" }, extract: "[0]" } });
  assert.equal(cls(emb, html(200, body)), "blocked");
});

test("verification wording alone is not a wall, and a verification title does not override data", () => {
  const body = "<h1>Verifying your request...</h1><p>Please wait while we verify your session.</p>";
  assert.equal(botWall(html(200, `<title>Verifying your request: a guide</title>${body}`)), undefined);
  assert.match(botWall(html(200, "<title>Verifying...</title>")) ?? "", /verification page/);
  const emb = op({ response: { format: "embedded", embedded: { regex: "data:(\\[)" } } });
  assert.equal(cls(emb, html(200, `<title>Verifying...</title>${body}<script>x({data:[1,2]})</script>`)), "ok");
});

test("auth and rate signals win over drift when the data is gone (X code 215, Instagram 200 JSON, csrf 403)", () => {
  assert.equal(cls(op(), json(400, { errors: [{ message: "Bad Authentication data", code: 215 }] })), "auth");
  assert.equal(
    cls(
      op(),
      json(403, { errors: [{ code: 353, message: "This request requires a matching csrf cookie and header." }] }),
    ),
    "auth",
  );
  assert.equal(cls(op(), json(200, { message: "login_required", require_login: true, status: "fail" })), "auth");
  assert.equal(
    cls(
      op(),
      json(200, { message: "Please wait a few minutes before you try again.", require_login: false, status: "fail" }),
    ),
    "rate",
  );
  assert.equal(cls(op(), json(200, { errors: [{ message: "Rate limit exceeded" }], data: {} })), "rate");
  assert.equal(
    cls(op(), json(200, { data: { user: { bio: "I rate limit my coffee" } } })),
    "ok",
    "wording alone does not matter when the data is there",
  );
});

test("login wording on 400, 403 and 422 is auth; a 422 validation error or form page is not", () => {
  for (const status of [400, 403, 422]) {
    assert.equal(cls(op(), json(status, { message: "Bad Authentication data" })), "auth", `HTTP ${status}`);
    // a rotated public key (Algolia's answer): the credential is refused, not a bot wall
    const key = { message: "Invalid Application-ID or API key", status };
    assert.equal(cls(op(), json(status, key)), "auth", `HTTP ${status}`);
  }
  assert.equal(cls(op(), json(403, { error: "API key expired" })), "auth");
  assert.equal(cls(op(), json(422, { errors: { email: ["is invalid"] } })), "error");
  assert.equal(cls(op(), json(422, { error: "screen_name is invalid" })), "error");
  // a signup's "username taken" page shows a password field; only the wording counts
  const taken =
    '<form action="/users"><p>Username has already been taken</p><input name="username"><input type="password" name="pw"></form>';
  assert.equal(cls(op({ readOnly: false }), html(422, taken)), "error");
});

test("missing data is drift flagged missing, so the caller can check the example args first", () => {
  assert.deepEqual(classify(op(), json(200, { data: {} })), {
    class: "drift",
    reason: 'extract path "data.user" missing',
    missing: true,
  });
  // a read's 404 on a query-param API may be "no such user": the example args tell (edge EC-09)
  assert.equal(
    classify(op(), json(404, "")).missing,
    true,
    "a read's 404 on a templated API path is checked against the examples",
  );
  assert.equal(classify(op({ readOnly: false }), json(404, "")).missing, undefined, "a write's 404 is plain drift");
  // Next.js /_next/data/<buildId>/u/<name>.json: 404 after a deploy is not "no such user"
  const next = op({
    slots: [{ param: "screen_name", at: ["path:4"], template: "{screen_name}.json" }],
    volatile: [{ at: ["path:2"], shape: { charset: "base64url", length: 21 }, anchor: "u" }],
  });
  assert.deepEqual(classify(next, html(404, "<html>404</html>")), {
    class: "drift",
    reason: "HTTP 404",
    missing: true,
  });
});
test("a 204/205 is the protocol's no content: ok with data null, so nothing is healed", () => {
  assert.deepEqual(judge(op(), json(204, "")), { class: "ok", reason: "HTTP 204: no content", data: null });
  assert.deepEqual(judge(op(), json(205, "")), { class: "ok", reason: "HTTP 205: no content", data: null });
  const list = op({ response: { extract: "data.items[*].name" } });
  assert.deepEqual(judge(list, json(200, { data: { items: [] } })).data, []);
  assert.deepEqual(judge(list, json(204, "")).data, []);
  assert.deepEqual(judge(list, json(205, "")).data, []);
  // a write that ran with no body says so, and hands back no data
  assert.deepEqual(judge(op({ readOnly: false }), json(204, "")), {
    class: "ok",
    reason: "HTTP 204, the write ran with no body",
    data: null,
  });
  // an empty poll is the site working, not a shape change
  assert.equal(classify(op(), json(204, "")).missing, undefined);
  // a 200 with an empty body is still ambiguous: the example args tell (edge EC-09)
  assert.equal(classify(op(), json(200, "")).missing, true);
});

test("a write's 2xx is ok whatever the body; judge hands back the text; a bad recipe is an error, not a throw", async () => {
  const { judge } = await import("../src/classify.js");
  const write = op({ readOnly: false, response: { format: "json" } });
  for (const r of [
    json(204, ""),
    html(200, "<html><body>Liked!</body></html>"),
    { status: 200, headers: {}, body: "OK" },
  ]) {
    assert.equal(cls(write, r), "ok", r.body);
  }
  assert.deepEqual(judge(write, { status: 200, headers: {}, body: "OK" }), {
    class: "ok",
    reason: "HTTP 200, non-JSON body",
    data: "OK",
  });
  // the write ran; a landing page with a change-password form is not a login wall (edge EC-05)
  assert.equal(cls(write, html(200, '<form><input type="password"></form>')), "ok");
  assert.equal(cls(write, json(200, { errors: [{ message: "denied" }], data: null })), "error");
  const bad = op({ response: { format: "html", html: { items: "li[", fields: {} } } });
  assert.equal(judge(bad, html(200, "<li>x</li>")).class, "error");
});

test("a logged-out page that only links a sign-in page (Google's ServiceLogin button) is not auth; a sign-in form or a ServiceLogin redirect is", () => {
  const link = `<html><body><a href="https://accounts.google.com/ServiceLogin?hl=en">Sign in</a><div>Explore destinations</div></body></html>`;
  const embedded = op({
    request: { method: "GET", url: "https://www.google.com/travel/flights?q=x", headers: {} },
    response: { format: "embedded", embedded: { regex: "key: 'ds:1'[^[]*data:(\\[)" } },
  });
  const listed = op({
    request: { method: "GET", url: "https://s.test/search?q=x", headers: {} },
    response: { format: "html", html: { items: "li.r", fields: { t: "" } } },
  });
  for (const o of [embedded, listed]) {
    const c = classify(o, html(200, link));
    assert.equal(c.class, "drift", c.reason);
    assert.equal(c.missing, true);
    const form = `<html><form action="/signin"><input name="email"><input type="password" name="pw"></form></html>`;
    assert.equal(cls(o, html(200, form)), "auth");
    assert.equal(cls(o, { ...html(200, link), url: "https://accounts.google.com/ServiceLogin?continue=x" }), "auth");
    assert.equal(cls(o, html(200, "<html><p>Please sign in to continue</p></html>")), "auth");
  }
});

test("an extract ending in [*] returns the items: the learned shape is compared per item", () => {
  const items = op({
    response: {
      format: "json",
      extract: "[*]",
      shape: { "[]": "object", "[].id": "string", "[].title": "string", "[].rating": "string", "[].count": "number" },
    },
  });
  assert.equal(
    cls(
      items,
      json(200, [
        { id: "1", title: "Dune", rating: "4.29", count: 10 },
        { id: "2", title: "Emma", rating: "4.0", count: 3 },
      ]),
    ),
    "ok",
  );
  assert.equal(cls(items, json(200, [{ other: 1 }, { other: 2 }])), "drift");
  const nested = op({
    response: {
      format: "json",
      extract: "results[*]",
      shape: {
        results: "array",
        "results[]": "object",
        "results[].a": "string",
        "results[].b": "number",
        "results[].c": "boolean",
      },
    },
  });
  assert.equal(cls(nested, json(200, { results: [{ a: "x", b: 1, c: true }] })), "ok");
});

test("blocked: an Anubis proof-of-work page, even at 200 and on an html op whose items it lacks", () => {
  const page = `<!doctype html><html><head><title>Making sure you&#39;re not a bot!</title>
<script id="anubis-main" defer type="module" src="/.within.website/x/cmd/anubis/static/js/main.mjs"></script></head>
<body><p>Anubis is a compromise.</p></body></html>`;
  const htmlOp = op({ response: { format: "html", html: { items: "li.story", fields: { title: "a" } } } });
  assert.equal(cls(htmlOp, html(200, page)), "blocked");
  assert.equal(cls(htmlOp, html(200, "<title>Making sure you're not a bot!</title>")), "blocked");
});

test("a write's 2xx whose body says it was refused is not ok, and says so; an empty error field is no refusal", () => {
  const write = op({ readOnly: false, response: { format: "json" } });
  for (const body of [
    { data: { createPost: { post: null, userErrors: [{ field: ["title"], message: "Title can't be blank" }] } } },
    { data: { records: { save: { result: { userErrors: [{ message: "taken" }] } } } } },
    { status: "error" },
    { status: "fail", data: { title: "A title is required" } },
    { error: "Message too long" },
    { errors: { title: ["can't be blank"] } },
    { success: true, errors: [{ message: "Message too long" }] },
    { data: { createPost: null }, errors: [{ message: "Message too long" }] },
    { result: { ok: false } },
    { data: { save: { success: false } } },
    { status: 422, message: "Unprocessable" },
    { meta: { statusCode: 400 } },
    { hasError: true },
    { validationErrors: ["title"] },
  ]) {
    const c = classify(write, json(200, body));
    assert.notEqual(c.class, "ok", JSON.stringify(body));
    assert.equal(c.rejected, true, JSON.stringify(body));
  }
  // its wording still names the class: a write refused for a lost session or a limit
  assert.equal(cls(write, json(200, { error: "You are not logged in" })), "auth");
  assert.equal(cls(write, json(200, { status: "error", error: "Rate limit exceeded" })), "rate");
  // GraphQL with no data at all is a request error: by the spec nothing ran
  assert.match(classify(write, json(200, { errors: [{ message: "Message too long" }] })).reason, /nothing ran/);
  // errors next to a payload that is there: the write may have partly run, which is no clear refusal
  const partly = classify(write, json(200, { data: { createPost: { id: 1 } }, errors: [{ message: "x" }] }));
  assert.equal(partly.class, "error");
  assert.equal(partly.rejected, undefined);
  // a server failure in the body is as ambiguous as a 5xx
  assert.equal(classify(write, json(200, { status: 503 })).rejected, undefined);
  for (const body of [
    { ok: true },
    { error: null, data: { id: 1 } },
    { errors: [] },
    { error: "" },
    { errorCode: 0, errorMessage: "none" },
    { data: { createPost: { post: { id: 1 }, userErrors: [] } } },
    { status: "queued", id: "job-1" },
    { status: "pending" },
    { status: "success" },
    { status: 200 },
    { message: "Error report sent. Thanks!" },
    { notifyOnError: true, id: 1 },
    { data: { job: { id: 1, state: "failed" } } },
    { data: { a: { b: { c: { d: { error: "a stored value five levels down" } } } } } },
  ]) {
    assert.equal(cls(write, json(200, body)), "ok", JSON.stringify(body));
  }
  // 201 with a Location is a created resource, whatever its body names
  assert.equal(cls(write, json(201, { errors: ["imported with warnings"] }, { location: "/posts/9" })), "ok");
  // a read's data may carry an error field of its own (a job's, a payment's): reads are judged as before
  assert.equal(cls(op({ response: { format: "json" } }), json(200, { status: "error", error: "timeout" })), "ok");
});

test("a write redirected back to its form with an error, or answered by its form showing errors, is not ok", () => {
  const write = op({
    readOnly: false,
    request: { method: "POST", url: "https://s.test/posts", headers: {} },
    slots: [],
    params: [],
    trigger: { url: "https://s.test/posts/new" },
    response: { format: "json" },
  });
  const page = (body: string, url: string, redirected = true): Observed => ({
    ...html(200, `<html><body><form action="/posts">${body}<input name="title"></form></body></html>`),
    url,
    redirected,
  });
  const errorlist = '<ul class="errorlist"><li>Title can\'t be blank</li></ul>';
  // Post/Redirect/Get back to the form: it may or may not have run, so no clear refusal
  for (const r of [
    page("", "https://s.test/posts/new?error=title_blank"),
    page("", "https://s.test/posts/new#status=failed"),
    page(errorlist, "https://s.test/posts/new"),
    page('<div class="alert alert-danger">Could not save: title is required</div>', "https://s.test/posts/new"),
  ]) {
    const c = classify(write, r);
    assert.equal(c.class, "error", r.url ?? "");
    assert.equal(c.rejected, undefined, r.url ?? "");
  }
  // the form itself answered with its errors: nothing ran
  const rendered = classify(write, page(errorlist, "https://s.test/posts", false));
  assert.equal(rendered.class, "error");
  assert.equal(rendered.rejected, true);
  // back on the form with nothing wrong, on another page, or an error word in the request's own URL: done
  assert.equal(cls(write, page("", "https://s.test/posts/new")), "ok");
  assert.equal(
    cls(write, page('<div class="alert alert-danger">Maintenance tonight</div>', "https://s.test/posts/new")),
    "ok",
  );
  assert.equal(cls(write, page('<ul class="errorlist"><li>Required</li></ul>', "https://s.test/posts/9")), "ok");
  assert.equal(cls(write, page("", "https://s.test/posts?kind=error", false)), "ok");
  // a hidden template for client-side checks is not a shown error
  assert.equal(
    cls(write, page('<ul class="errorlist" hidden><li>Required</li></ul>', "https://s.test/posts/new")),
    "ok",
  );
  // a templated form page matches by its path's shape
  const templated = op({ ...write, trigger: { url: "https://s.test/t/{board}/new" } });
  assert.equal(cls(templated, page(errorlist, "https://s.test/t/cats/new")), "error");
});

test("a list the pick empties is missing data, not 'no results'; html items with none of their fields too", () => {
  const picked = op({ response: { format: "json", extract: "data.items", pick: ["id", "title"] } });
  const renamed = judge(
    picked,
    json(200, {
      data: {
        items: [
          { uid: 1, name: "a" },
          { uid: 2, name: "b" },
        ],
      },
    }),
  );
  assert.equal(renamed.class, "drift");
  assert.equal(renamed.missing, true);
  assert.match(renamed.reason, /pick/);
  assert.deepEqual(judge(picked, json(200, { data: { items: [] } })), { class: "ok", reason: "no results", data: [] });
  // an item with none of the fields next to one with them is dropped, as before
  assert.deepEqual(judge(picked, json(200, { data: { items: [{ id: 1 }, { ad: true }] } })).data, [{ id: 1 }]);
  // a write ran whatever its answer's pick finds
  const write = op({ readOnly: false, response: { format: "json", extract: "items", pick: ["id"] } });
  assert.equal(cls(write, json(200, { items: [{ uid: 1 }] })), "ok");

  const listed = op({ response: { format: "html", html: { items: "ul.r li", fields: { t: ".title", u: "a@href" } } } });
  const items = (inner: string) =>
    html(200, `<html><body><ul class="r"><li>${inner}</li><li>${inner}</li></ul></body></html>`);
  assert.equal(cls(listed, items('<span class="title">Dune</span><a href="/d">x</a>')), "ok");
  assert.equal(cls(listed, items('<span class="title">Dune</span>')), "ok");
  const gone = classify(listed, items('<span class="name">Dune</span><b>no link</b>'));
  assert.deepEqual([gone.class, gone.missing], ["drift", true]);
  assert.match(gone.reason, /none of their fields/);
  // an empty "all:" list or empty text is no field found either
  const tags = op({
    response: { format: "html", html: { items: "ul.r li", fields: { tags: "all:.tag", t: ".title" } } },
  });
  assert.equal(cls(tags, items('<span class="title"> </span>')), "drift");

  const embedded = op({ response: { format: "embedded", embedded: { regex: "data:(\\[)" }, pick: ["id"] } });
  assert.equal(cls(embedded, html(200, '<script>x({data:[{"id":1}]})</script>')), "ok");
  assert.equal(cls(embedded, html(200, '<script>x({data:[{"uid":1}]})</script>')), "drift");
  assert.equal(cls(embedded, html(200, "<script>x({data:[]})</script>")), "ok");
});

test("an html recipe's empty selector: a no-results page with no list container answers [] when that element is shown", () => {
  const recipe = { items: "ul.r li", fields: { t: ".title" } };
  const message = html(200, '<html><body><h1>Search</h1><p class="none">No results</p></body></html>');
  // without it, a page with neither list nor container is a selector that matched nothing
  const bare = classify(op({ response: { format: "html", html: recipe } }), message);
  assert.deepEqual([bare.class, bare.missing], ["drift", true]);
  assert.match(bare.reason, /matched nothing/);
  const told = op({ response: { format: "html", html: { ...recipe, empty: "p.none" } } });
  assert.deepEqual(judge(told, message), { class: "ok", reason: "no results", data: [] });
  // the message must be shown: one the page keeps hidden under a missing list says nothing
  assert.equal(cls(told, html(200, '<html><body><p class="none" hidden>No results</p></body></html>')), "drift");
  assert.equal(cls(told, html(200, '<html><body><p class="other">Moved</p></body></html>')), "drift");
  // items on the page win over the message; an explicit empty selector shown on the page wins over a sign-in modal/form
  const rows = html(
    200,
    '<html><body><ul class="r"><li><span class="title">Dune</span></li></ul><p class="none"></p></body></html>',
  );
  assert.deepEqual(judge(told, rows).data, [{ t: "Dune" }]);
  const emptyWithLogin = html(
    200,
    '<html><body><p class="none">No results</p><form action="/login"><input name="username"><input type="password" name="password"></form></body></html>',
  );
  assert.deepEqual(judge(told, emptyWithLogin), { class: "ok", reason: "no results", data: [] });
  // if the empty selector is hidden or absent, the sign-in form still reads as auth
  const hiddenWithLogin = html(
    200,
    '<html><body><p class="none" hidden>No results</p><form action="/login"><input name="username"><input type="password" name="password"></form></body></html>',
  );
  assert.equal(cls(told, hiddenWithLogin), "auth");
  assert.deepEqual(emptyResults(message.body, { ...recipe, empty: "p.none" }), '"p.none" is on the page');
  assert.equal(emptyResults(message.body, recipe), undefined);
  assert.match(emptyResults('<ul class="r"></ul>', recipe)!, /container of "ul.r li" is on the page and empty/);
});

test("html items that match only in markup the page hides: drift names the hidden copy, not a failed selector", () => {
  const recipe = op({ response: { format: "html", html: { items: "ul.r li", fields: { t: ".title" } } } });
  const list = '<ul class="r"><li><span class="title">Dune</span></li></ul>';
  const hidden = html(200, `<html><body><div hidden>${list}</div></body></html>`);
  const judged = judge(recipe, hidden);
  assert.deepEqual([judged.class, judged.missing, judged.hidden], ["drift", true, 1]);
  assert.match(judged.reason, /hidden markup/);
  assert.equal(judged.data, undefined);
  // the same copy shown is a result; a renamed selector (nothing hidden) keeps its plain drift
  assert.deepEqual(judge(recipe, html(200, `<html><body>${list}</body></html>`)).data, [{ t: "Dune" }]);
  const renamed = classify(
    recipe,
    html(200, '<html><body><ul class="results"><li><span class="title">Dune</span></li></ul></body></html>'),
  );
  assert.deepEqual([renamed.class, renamed.hidden], ["drift", undefined]);
  // a template holds the same copy until a script reveals it: hidden markup too
  assert.equal(classify(recipe, html(200, `<html><body><template>${list}</template></body></html>`)).hidden, 1);
});

test("judging an HTML read keeps the response path and pick and resolves links against the final page", () => {
  const listed = op({
    response: {
      format: "html",
      html: { items: "li", fields: { links: "all:a@href", title: "span" } },
      extract: "[1]",
      pick: ["url=links[0]", "title"],
    },
  });
  const observed = {
    ...html(
      200,
      '<html><head><base href="../books/"></head><body><ul><li>ad</li><li><span>Dune</span><a href="dune">Book</a></li></ul></body></html>',
    ),
    url: "https://x.com/redirect/results",
  };
  assert.deepEqual(judge(listed, observed), {
    class: "ok",
    reason: "ok",
    data: { url: "https://x.com/books/dune", title: "Dune" },
  });
});

test("paging reads the next cursor from the whole answer, past extract and pick; a pick-emptied page is drift with none", () => {
  const paged = op({
    response: { format: "json", extract: "data.edges", pick: ["id"] },
    paging: { param: "screen_name", next: "data.pageInfo.next" },
  });
  const page = (edges: unknown[]) => json(200, { data: { edges, pageInfo: { next: "c2" } } });
  const ok = judge(paged, page([{ id: 1, text: "a" }]));
  assert.deepEqual([ok.class, ok.data, ok.nextPage, ok.hasMore], ["ok", [{ id: 1 }], "c2", true]);
  // the site renamed the picked field: no page to go on from, so no cursor to page past it with
  const renamed = judge(paged, page([{ identifier: 1 }]));
  assert.deepEqual([renamed.class, renamed.nextPage, renamed.hasMore], ["drift", undefined, undefined]);
});

test("a signed-in JSON read redirected to a same-site page with no login or challenge is unfinished, not drift", () => {
  const me = op({
    request: { method: "GET", url: "https://www.s.test/api/me", headers: {} },
    slots: [],
    params: [],
    learnedLoggedIn: true,
    response: { format: "json", extract: "data" },
  });
  const consent =
    "<html><body><h1>Before you continue</h1><form action='/save'><button>Accept all</button></form></body></html>";
  const at = (url: string, redirected = true): Observed => ({ ...html(200, consent), url, redirected });
  const c = classify(me, at("https://consent.s.test/terms?continue=%2Fapi%2Fme"));
  assert.equal(c.class, "error");
  assert.equal(c.unfinished, "https://consent.s.test/terms?continue=%2Fapi%2Fme");
  assert.match(c.reason, /consent\.s\.test\/terms/);
  // an SPA's shell at the old path, with no redirect, is real drift
  assert.equal(cls(me, at("https://www.s.test/api/me", false)), "drift");
  // another site, or an op that holds no credential and was learned signed out: drift as before
  assert.equal(cls(me, at("https://consent.other.test/terms")), "drift");
  assert.equal(cls(op({ ...me, learnedLoggedIn: false }), at("https://www.s.test/terms")), "drift");
  const ref = op({ ...me, learnedLoggedIn: false, slots: [{ at: ["header:authorization"], ref: "session:token" }] });
  assert.equal(cls(ref, at("https://www.s.test/terms")), "error");
  // a sign-in page or a challenge keeps its own class
  const signIn = '<html><form action="/session"><input name="email"><input type="password" name="pw"></form></html>';
  assert.equal(cls(me, { ...html(200, signIn), url: "https://www.s.test/verify", redirected: true }), "auth");
  assert.equal(
    cls(me, { ...html(200, "<title>Just a moment...</title>"), url: "https://www.s.test/x", redirected: true }),
    "blocked",
  );
});

test("a read redirected to the site's cookie-consent page is an error naming it, signed in or not, in every format", () => {
  // Google's consent page: a question, two answers, and a Sign-in link to ServiceLogin
  const consent =
    '<html><head><title>Before you continue</title></head><body><h1>Before you continue</h1><form action="/save"><button>Reject all</button><button>Accept all</button></form><a href="https://accounts.google.com/ServiceLogin">Sign in</a></body></html>';
  const asked = "https://www.s.test/travel/flights?q=AMS";
  const at = (url: string, redirected = true, body = consent): Observed => ({ ...html(200, body), url, redirected });
  const base = {
    request: { method: "GET", url: asked, headers: {} },
    slots: [{ param: "q", at: ["query:q"] }],
    params: [{ name: "q" }],
    trigger: { url: "https://www.s.test/travel/flights?q={q}" },
  };
  const ops = {
    json: op({ ...base, response: { format: "json", extract: "flights" } }),
    html: op({ ...base, response: { format: "html", html: { items: "ul.flights li", fields: { to: ".to" } } } }),
    embedded: op({
      ...base,
      response: { format: "embedded", embedded: { regex: "window.DATA = (\\{)" }, extract: "flights" },
    }),
  };
  const signIn =
    '<html><body><form action="/session"><input name="email"><input type="password" name="pw"></form></body></html>';
  for (const [format, o] of Object.entries(ops)) {
    // what a page without the data is when it is no consent step: a JSON read's HTML page that links
    // ServiceLogin is a login page, as before
    const before = format === "json" ? "auth" : "drift";
    // a consent host label, a consent path segment, and a page that says so and holds the way back
    for (const url of [
      "https://consent.s.test/m?continue=https%3A%2F%2Fwww.s.test%2Ftravel%2Fflights%3Fq%3DAMS",
      "https://www.s.test/consent?continue=%2Ftravel%2Fflights",
      "https://www.s.test/cookie-wall",
      "https://www.s.test/m?continue=%2Ftravel%2Fflights",
    ]) {
      const c = judge(o, at(url));
      assert.equal(c.class, "error", `${format} ${url}: ${c.reason}`);
      assert.equal(c.wall, "consent");
      assert.equal(c.unfinished, url);
      assert.match(c.reason, /the site's cookie-consent page, instead of the data/);
      // signed in, the same page is the same answer
      assert.equal(judge(op({ ...o, learnedLoggedIn: true }), at(url)).wall, "consent");
    }
    // the same words with nowhere to go back to, and no consent in the address: drift as before
    assert.equal(cls(o, at("https://www.s.test/m")), before, format);
    // real drift: the asked address answered without the data, or no redirect is known
    assert.equal(cls(o, at(asked, false)), before, format);
    assert.equal(cls(o, at("https://www.s.test/consent", false)), before, format);
    // another site's consent page is not this site's question
    assert.equal(cls(o, at("https://consent.other.test/m")), before, format);
    // the data moved at the asked address, no consent page in sight: drift
    const moved = format === "json" ? json(200, { trips: [] }) : html(200, "<html><body><p>Flights</p></body></html>");
    assert.equal(cls(o, { ...moved, url: asked, redirected: false }), "drift", format);
    // a sign-in page is auth, a bot challenge blocked, a 404 what it is without the redirect
    assert.equal(cls(o, at("https://consent.s.test/m", true, signIn)), "auth", format);
    assert.equal(cls(o, at("https://www.s.test/consent", true, "<title>Just a moment...</title>")), "blocked", format);
    const gone = { ...html(404, consent), url: "https://www.s.test/consent", redirected: true };
    assert.deepEqual(classify(o, gone), classify(o, { ...html(404, consent) }), format);
    // a consent page where the data is found is the data
    const found = '<html><body><ul class="flights"><li><span class="to">LIS</span></li></ul>Accept all</body></html>';
    if (format === "html") assert.equal(cls(o, at("https://www.s.test/consent", true, found)), "ok");
  }
  // a write sent there is judged as a write
  assert.notEqual(classify(op({ ...ops.json, readOnly: false }), at("https://consent.s.test/m")).wall, "consent");
  assert.equal(consentStep(asked, "https://www.s.test/signin?continue=%2Fx", consent), false, "a sign-in path");
  // a page about consent that moved is the content, not a step before it: the asked address names it too
  const about = "<html><body><h1>Our GDPR policy</h1></body></html>";
  assert.equal(consentStep("https://www.s.test/gdpr", "https://www.s.test/en/gdpr", about), false, "a moved page");
  assert.equal(consentStep("https://www.s.test/help/consent", "https://www.s.test/consent", about), false);
  assert.equal(consentStep("https://consent.s.test/docs", "https://consent.s.test/docs/v2", about), false);
  assert.equal(
    consentStep("https://www.s.test/help", "https://www.s.test/gdpr", about),
    true,
    "a step it did not ask for",
  );
});

/** What `fn` answers and how long it held the thread, in ms. */
const held = <T>(fn: () => T): [T, number] => {
  const t0 = performance.now();
  const value = fn();
  return [value, performance.now() - t0];
};
// A pattern that rescans the body from every unclosed tag takes seconds on these bodies (8 times more per
// doubling for the form scan), and a pass that reads each tag once a few milliseconds: no machine is between.
const LINEAR_MS = 1000;

test("signInForm reads each input and form tag once, and finds the forms it found as one pattern", () => {
  const forms: [string, boolean][] = [
    ['<form><input name="username"><input type="password" name="pw"></form>', true],
    ["<form><input class=x name='email'><input type=password></form>", true],
    ['<FORM><INPUT TYPE="password"><INPUT ID="a" NAME="login"></FORM>', true],
    ['<form><input type="password">\n<input\n  id="k"\n  name="session_key"></form>', true],
    ['<input type="password" autocomplete="current-password">', true],
    ['<input type="password"><input autocomplete=username>', true],
    ['<form method="post" action="/users/sign_in"><input type="password" name="pw"></form>', true],
    ["<form action=/login><input type=password></form>", true],
    // not only a tag's first action=
    ['<form data-action="submit" action="https://s.test/session/new"><input type="password"></form>', true],
    ['<form action="/search"><input type="password" name="pw"></form>', false],
    ['<form action="/login"><input name="username"></form>', false],
    // however long the attributes before it: a tag is read to its own >
    [`<form data-x="${"y".repeat(2100)}" action="/login"><input type="password" name="pw"></form>`, true],
    [`<form><input type="password"><input data-x="${"y".repeat(5000)}" name="username"></form>`, true],
    // the name and the action count in their own tag only
    ['<form class="f"><input type="password"><select name="user"></select><a href="/login">x</a></form>', false],
    ['<form class="f"></form><div data-x action="/sign-in"><input type="password"></div>', false],
    ['<input type="password"><input name="userid_hint">', false],
  ];
  for (const [page, is] of forms) assert.equal(signInForm(page), is, page);
});

test("a body built to slow the sign-in scan is judged in time linear in its size", () => {
  const listed = op({ response: { format: "html", html: { items: "li.r", fields: { t: "" } } }, slots: [] });
  // a password field, then form tags that never close, then actions that name no login: about 16 KB
  const forms = `<html><body><input type="password">${"<form ".repeat(900)}${"action=x/".repeat(1200)}`;
  // the same with inputs that never close: 256 KB
  const inputs = `<html><body><p>type=password</p>${"<input ".repeat(36_000)}`;
  const answers: [string, () => string, string][] = [
    // a vendor's script that rides on ordinary pages, on a challenge status: the sign-in test decides
    ["a 403 naming DataDome", () => cls(op(), html(403, `datadome ${forms}`)), "blocked"],
    [
      "a 403 with Kasada's header",
      () => cls(op(), { status: 403, headers: { "content-type": "text/html", "x-kpsdk-ct": "t" }, body: forms }),
      "blocked",
    ],
    ["an html read whose selector finds nothing", () => cls(listed, html(200, forms)), "drift"],
    ["inputs that never close", () => cls(listed, html(200, inputs)), "drift"],
  ];
  for (const [what, answer, is] of answers) {
    const [c, ms] = held(answer);
    assert.equal(c, is, what);
    assert.ok(ms < LINEAR_MS, `${what}: ${Math.round(ms)} ms`);
  }
});

test("AWS WAF's challenge script is found, and a body of its openings is scanned in linear time", () => {
  const sdk = (src: string) => html(403, `<html><head><script src="${src}"></script></head><body>x</body></html>`);
  for (const src of [
    "https://abc123.edge.sdk.awswaf.com/abc123/def456/challenge.js",
    "/__challenge_AbC-9/v1/challenge.js",
    "/__challenge_x/challenge.js",
  ])
    assert.match(botWall(sdk(src)) ?? "", /^AWS WAF challenge page/, src);
  // the script on an ordinary status, or the path with no script behind it, is no wall
  assert.equal(botWall({ ...sdk("/__challenge_x/challenge.js"), status: 200 }), undefined);
  assert.equal(botWall(sdk("/__challenge_x/other.js")), undefined);
  assert.equal(botWall(sdk('/__challenge_x/a.css"></script><script src="/static/challenge.js')), undefined);
  const [wall, ms] = held(() => botWall(html(403, "/__challenge_a/".repeat(14_000))));
  assert.equal(wall, undefined);
  assert.ok(ms < LINEAR_MS, `${Math.round(ms)} ms`);
});

test("an html answer with more elements than the page budget is refused before it is parsed: error, not drift", () => {
  const listed = op({ response: { format: "html", html: { items: "li.r", fields: { t: "" } } }, slots: [] });
  const page = (elements: number) =>
    html(200, `<html><body><ul><li class="r">first</li></ul>${"<p>".repeat(elements - 4)}</body></html>`);
  const over = judge(listed, page(MAX_PAGE_ELEMENTS + 1));
  // drift would start a heal, which reads the same page again
  assert.equal(over.class, "error");
  assert.match(over.reason, new RegExp(`more than ${MAX_PAGE_ELEMENTS} elements`));
  assert.equal(over.missing, undefined);
  // closing tags, comments and a bare < open no element; they have a budget of their own
  const closers = `${"</p>".repeat(MAX_PAGE_ELEMENTS - 100)}${"<!-- c -->".repeat(10)} 1 < 2`;
  const at = judge(listed, { ...page(MAX_PAGE_ELEMENTS), body: page(MAX_PAGE_ELEMENTS).body + closers });
  assert.equal(at.class, "ok");
  assert.deepEqual(at.data, [{ t: "first" }]);
  const text = judge(listed, { ...page(10), body: page(10).body + "x</p>".repeat(MAX_PAGE_ELEMENTS + 1) });
  assert.equal(text.class, "error");
  assert.match(text.reason, new RegExp(`more than ${MAX_PAGE_ELEMENTS} closing tags, comments and CDATA sections`));
  // the same page where a results page with no results is looked for
  assert.equal(emptyResults(page(MAX_PAGE_ELEMENTS + 1).body, { items: "ul li.r", empty: "p.none" }), undefined);
});

test("GraphQL machine codes decide auth, rate and drift when the message says nothing", () => {
  const gql = (code: string, message = "Access denied") =>
    json(200, { data: null, errors: [{ message, extensions: { code } }] });
  assert.equal(cls(op(), gql("UNAUTHENTICATED")), "auth");
  assert.equal(cls(op(), gql("RATE_LIMITED", "Try later")), "rate");
  assert.equal(cls(op(), gql("THROTTLED", "Try later")), "rate");
  assert.equal(cls(op(), gql("PERSISTED_QUERY_NOT_FOUND", "Not here")), "drift");
  assert.equal(cls(op(), gql("NOT_FOUND", "Nothing")), "input");
  assert.equal(cls(op(), gql("INTERNAL_SERVER_ERROR", "Boom")), "error");
  // the code decides before the prose, and an older `type` field does not hide it
  assert.equal(cls(op(), gql("RATE_LIMITED", "Please log in to continue")), "rate");
  assert.equal(
    cls(
      op(),
      json(200, {
        data: null,
        errors: [{ type: "FORBIDDEN", message: "Try later", extensions: { code: "RATE_LIMITED" } }],
      }),
    ),
    "rate",
  );
});

test("a login path asked for, not redirected to, is not a sign-in: an arg may spell it", () => {
  const article = { data: { user: { id: 1, slug: "login" } } };
  assert.equal(cls(op(), { ...json(200, article), url: "https://x.test/api/articles/login", redirected: false }), "ok");
  assert.equal(cls(op(), { ...json(200, article), url: "https://x.test/login", redirected: true }), "auth");
});

test("an unfollowed redirect to a sign-in page is auth (a tier-3 page's own request is the hop); elsewhere it stays an error", () => {
  const page = op({
    request: { method: "GET", url: "https://admin.s.test/reservations/view?id=1", headers: {} },
    response: { format: "embedded", embedded: { regex: "window.__STATE__ = (\\{)" } },
  });
  const hop = (location: string, status = 302): Observed => ({
    status,
    headers: { location },
    body: "",
    url: "https://admin.s.test/reservations/view?id=1",
  });
  const c = classify(page, hop("/login?next=%2Freservations%2Fview"));
  assert.equal(c.class, "auth", c.reason);
  assert.equal(c.reason, "HTTP 302 to /login");
  assert.equal(cls(page, hop("https://sso.s.test/accounts/login/?next=x", 303)), "auth");
  assert.equal(cls(page, hop("/reservations/view?id=1&tab=2")), "error");
  assert.equal(cls(page, { ...hop("/login"), headers: {} }), "error");
  // an op that asks for a sign-in path itself is not told it was sent to sign in
  const own = op({ request: { method: "GET", url: "https://s.test/login/state", headers: {} } });
  assert.equal(cls(own, hop("/login/next")), "error");
});

/** How many times `run` parses `body` as a page: each parse looks once for the body's first CDATA opener. */
function pageParses<T>(body: string, run: () => T): { value: T; parses: number } {
  const indexOf = String.prototype.indexOf;
  let parses = 0;
  String.prototype.indexOf = function (this: string, ...args: [string, number?]) {
    if (args.length === 1 && args[0] === "<![CDATA[" && this === body) parses++;
    return indexOf.apply(this, args);
  };
  try {
    return { value: run(), parses };
  } finally {
    String.prototype.indexOf = indexOf;
  }
}

test("judge parses an HTML answer at most twice: once as shown, once whole, for every check that asks", () => {
  const list = op({
    response: { format: "html", html: { items: "ul.results li", fields: { name: "a" }, empty: ".no-results" } },
  });
  const hiddenPage = `<html><body><ul class="results"><li hidden><a href="/a">a</a></li></ul></body></html>`;
  const hidden = pageParses(hiddenPage, () => judge(list, html(200, hiddenPage)));
  assert.deepEqual(hidden.value, {
    class: "drift",
    reason:
      'selector "ul.results li" matched nothing the page shows; 1 more match in hidden markup (a hidden container or a template)',
    missing: true,
    hidden: 1,
  });
  assert.equal(hidden.parses, 2);
  const emptyPage = `<html><body><ul class="results"></ul></body></html>`;
  const empty = pageParses(emptyPage, () => judge(list, html(200, emptyPage)));
  assert.deepEqual(empty.value, { class: "ok", reason: "no results", data: [] });
  assert.equal(empty.parses, 2);
  const shownPage = `<html><body><ul class="results"><li><a href="/a">Ann</a></li></ul></body></html>`;
  const shown = pageParses(shownPage, () => judge(list, html(200, shownPage)));
  assert.deepEqual(shown.value, { class: "ok", reason: "ok", data: [{ name: "Ann" }] });
  assert.equal(shown.parses, 1);
  // emptyResults on its own still parses for itself
  assert.equal(
    emptyResults(emptyPage, list.response.html!),
    'the container of "ul.results li" is on the page and empty',
  );
  assert.equal(emptyResults(shownPage, list.response.html!), undefined);
});

test("judge reads embedded JSON once for the verdict, the data and the next page", () => {
  const feed = (pick?: string[]) =>
    op({
      paging: { param: "cursor", next: "props.next" },
      response: {
        format: "embedded",
        embedded: { regex: 'id="__DATA__"[^>]*>\\s*([[{])' },
        extract: "props.items",
        ...(pick ? { pick } : {}),
      },
    });
  const items = Array.from({ length: 50 }, (_, i) => ({ id: i, title: `Story ${i}`, text: "z".repeat(20) }));
  const page = (data: unknown) =>
    `<html><head><script id="__DATA__" type="application/json">${JSON.stringify(data)}</script></head><body></body></html>`;
  const body = page({ props: { items, next: "cursor-2" } });
  const parse = JSON.parse;
  let parses = 0;
  JSON.parse = (text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
    if (text.startsWith('{"props"')) parses++;
    return parse(text, reviver);
  };
  try {
    const picked = judge(feed(["id", "title"]), html(200, body));
    assert.deepEqual(picked, {
      class: "ok",
      reason: "ok",
      data: items.map(({ id, title }) => ({ id, title })),
      nextPage: "cursor-2",
      hasMore: true,
    });
    assert.equal(parses, 1);
    parses = 0;
    assert.deepEqual(judge(feed(), html(200, body)), {
      class: "ok",
      reason: "ok",
      data: items,
      nextPage: "cursor-2",
      hasMore: true,
    });
    assert.equal(parses, 1);
  } finally {
    JSON.parse = parse;
  }
  const last = judge(feed(["id"]), html(200, page({ props: { items, next: null } })));
  assert.equal(last.hasMore, false);
  assert.equal(last.nextPage, undefined);
  assert.deepEqual(judge(feed(["missing"]), html(200, body)), {
    class: "drift",
    reason: "none of the 50 items has a picked field (missing)",
    missing: true,
  });
  assert.deepEqual(judge(feed(), html(200, "<html><body>nothing here</body></html>")), {
    class: "drift",
    reason: "embedded data not found",
    missing: true,
  });
});

test("a body's control characters reach data, never the reason a person reads", () => {
  const value = '{"data":{"user":{"name":"a\\u0000b\\u001b[2Jc"}}}';
  const kept = judge(op(), json(200, value));
  assert.equal(kept.class, "ok");
  assert.deepEqual(kept.data, { name: "a\u0000b\u001b[2Jc" });

  // a text body reaches the reason as cleaned text: a NUL and an ESC become one replacement character
  const refused = judge(op(), html(500, "a\u0000b\u001b[2Jc"));
  assert.ok(refused.reason);
  assert.match(refused.reason, /a\uFFFDb/);
  assert.doesNotMatch(refused.reason, /[\u0000-\u001F\u007F]/);

  // a JSON error keeps its escaped text, which holds no control character to clean
  const failed = judge(op(), json(500, '{"errors":[{"message":"a\\u0000b\\u001b[2Jc"}]}'));
  assert.doesNotMatch(failed.reason ?? "", /[\u0000-\u001F\u007F]/);
});
