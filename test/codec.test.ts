import assert from "node:assert/strict";
import { test } from "node:test";
import { fillTemplate, getAt, parseJson, setAt, type WalkNotes, walk } from "../src/codec.js";
import { buildRequest } from "../src/http.js";
import { OperationSchema, type Request } from "../src/spec.js";

const get = (url: string, headers: Record<string, string> = {}): Request => ({ method: "GET", url, headers });

test("path segments: get decodes, set encodes only that segment", () => {
  const r = get("https://x.com/i/api/graphql/Gb-d6r0vxPOADdG62OEBpQ/UserByScreenName?x=1#frag");
  assert.equal(getAt(r, ["path:3"]), "Gb-d6r0vxPOADdG62OEBpQ");
  assert.equal(getAt(r, ["path:4"]), "UserByScreenName");
  const r2 = setAt(r, ["path:3"], "NEWID");
  assert.equal(r2.url, "https://x.com/i/api/graphql/NEWID/UserByScreenName?x=1#frag");
  assert.equal(setAt(get("https://a.com/u/x"), ["path:1"], "a b/c").url, "https://a.com/u/a%20b%2Fc");
  assert.equal(
    r.url,
    "https://x.com/i/api/graphql/Gb-d6r0vxPOADdG62OEBpQ/UserByScreenName?x=1#frag",
    "input not mutated",
  );
});

test("path segments: a dot segment is refused", () => {
  const r = get("https://a.com/api/projects/p1/tokens/t1");
  for (const v of ["..", "."])
    assert.throws(() => setAt(r, ["path:4"], v), /path segment 4 cannot be "\.\.?": a URL reads it as another address/);
  // what stays inside its segment is written as before, the empty value learning and paging blank a leaf with too
  for (const [v, seg] of [
    ["..a", "..a"],
    ["...", "..."],
    ["", ""],
    ["a/../b", "a%2F..%2Fb"],
    ["../x", "..%2Fx"],
    ["%2e%2e", "%252e%252e"],
  ] as const) {
    const url = setAt(r, ["path:4"], v).url;
    assert.equal(url, `https://a.com/api/projects/p1/tokens/${seg}`);
    assert.equal(new URL(url).pathname.split("/").length, 6, "still its own segment to a URL parser");
  }
});

test("buildRequest: a path arg that is a dot segment is refused, so nothing is built to send", () => {
  const op = OperationSchema.parse({
    name: "deleteToken",
    readOnly: false,
    request: { method: "DELETE", url: "https://a.com/api/projects/p1/tokens/t1", headers: {} },
    slots: [{ param: "id", at: ["path:4"] }],
    trigger: { url: "https://a.com/projects/p1" },
    params: [{ name: "id" }],
  });
  const session = { cookies: [], values: {} };
  assert.equal(buildRequest(op, { id: "t2" }, session).url, "https://a.com/api/projects/p1/tokens/t2");
  for (const id of ["..", "."])
    assert.throws(() => buildRequest(op, { id }, session), /cannot be "\.\.?": a URL reads it as another address/);
});

test("query: raw pairs kept byte-identical, empty values preserved, missing key appended", () => {
  const r = get("https://a.com/s?q=old&cursor=&z=%7E(a%3Ab)&sort=top");
  assert.equal(getAt(r, ["query:cursor"]), "");
  assert.equal(getAt(r, ["query:z"]), "~(a:b)");
  const r2 = setAt(r, ["query:q"], "new value");
  assert.equal(r2.url, "https://a.com/s?q=new%20value&cursor=&z=%7E(a%3Ab)&sort=top");
  assert.equal(setAt(r, ["query:extra"], "1").url, "https://a.com/s?q=old&cursor=&z=%7E(a%3Ab)&sort=top&extra=1");
  // a query that used '+' for spaces keeps using it
  assert.equal(setAt(get("https://a.com/s?q=a+b"), ["query:q"], "c d").url, "https://a.com/s?q=c+d");
});

test("RestLi parens and colons stay literal when the site left them literal", () => {
  const raw = "(count:20,start:0,query:(keywords:alice,flagshipSearchIntent:SEARCH_SRP))";
  const r = get(`https://www.linkedin.com/voyager/api/graphql?variables=${raw}&queryId=voyagerSearchDashClusters.abc`);
  assert.equal(getAt(r, ["query:variables"]), raw);
  const r2 = setAt(r, ["query:variables"], raw.replace("alice", "bob smith"));
  assert.equal(
    r2.url,
    "https://www.linkedin.com/voyager/api/graphql?variables=(count:20,start:0,query:(keywords:bob%20smith,flagshipSearchIntent:SEARCH_SRP))&queryId=voyagerSearchDashClusters.abc",
  );
  // and a site that percent-encoded parens keeps them encoded
  const enc = get("https://a.com/?v=%28a%29");
  assert.equal(setAt(enc, ["query:v"], "(b)").url, "https://a.com/?v=%28b%29");
});

test("a URN's encoded colons stay encoded inside Rest.li variables whose own colons are literal (#144)", () => {
  const op = OperationSchema.parse({
    name: "getJob",
    readOnly: true,
    request: {
      method: "GET",
      url: "https://www.linkedin.com/voyager/api/graphql?variables=(jobPosting:urn%3Ali%3Afsd_jobPosting%3A123,start:10,count:15)&queryId=q.1",
      headers: {},
    },
    slots: [
      { param: "id", at: ["query:variables"], template: "(jobPosting:urn:li:fsd_jobPosting:{id},start:10,count:15)" },
    ],
    trigger: { url: "https://www.linkedin.com/jobs" },
    params: [{ name: "id" }],
  });
  assert.equal(
    buildRequest(op, { id: "4087" }, { cookies: [], values: {} }).url,
    "https://www.linkedin.com/voyager/api/graphql?variables=(jobPosting:urn%3Ali%3Afsd_jobPosting%3A4087,start:10,count:15)&queryId=q.1",
  );
  // a whole URN param inside List(...): the replaced text's own colons were encoded, so the new ones are
  const list = get("https://a.com/g?variables=(companies:List(urn%3Ali%3Afsd_company%3A1),count:5)");
  for (const [urn, raw] of [
    ["urn:li:fsd_company:99", "urn%3Ali%3Afsd_company%3A99"],
    ["urn:li:member:7", "urn%3Ali%3Amember%3A7"],
  ])
    assert.equal(
      setAt(list, ["query:variables"], `(companies:List(${urn}),count:5)`).url,
      `https://a.com/g?variables=(companies:List(${raw}),count:5)`,
    );
});

test("query: a written value always decodes back to itself, and the bytes it shares with the capture are the capture's", () => {
  const raw = "(a:urn%3Ax%3A1,b:List(%28c%29),q:hello+world,e:%E2%82%AC1)";
  const r = get(`https://a.com/s?v=${raw}&z=1`);
  assert.equal(setAt(r, ["query:v"], getAt(r, ["query:v"])).url, `https://a.com/s?v=${raw}&z=1`, "unchanged value");
  for (const v of [
    "(a:urn:x:2,b:List((c)),q:hello world,e:€1)",
    "(a:urn:x:1,b:List((d)),q:hi there,e:€2)",
    "x & y = 100% #1 +more",
    "",
    "€:€",
  ]) {
    const u = setAt(r, ["query:v"], v).url;
    assert.equal(new URL(u).searchParams.get("v"), v, u);
    assert.ok(u.endsWith("&z=1"), u);
  }
  assert.equal(
    setAt(r, ["query:v"], "(a:urn:x:2,b:List((c)),q:hello world,e:€1)").url,
    "https://a.com/s?v=(a:urn%3Ax%3A2,b:List(%28c%29),q:hello+world,e:%E2%82%AC1)&z=1",
  );
  // an empty or new value is judged by the whole query, but none of its bytes are copied in: no other pair's & or =
  assert.equal(
    setAt(get("https://a.com/s?q=&page=2&size=10"), ["query:q"], "q=&page=2&size=999").url,
    "https://a.com/s?q=q%3D%26page%3D2%26size%3D999&page=2&size=10",
  );
  assert.equal(
    setAt(get("https://a.com/s?page=2&size=10"), ["query:q"], "x&size=10").url,
    "https://a.com/s?page=2&size=10&q=x%26size%3D10",
  );
  // a character that grows when upper-cased (ß) does not shift where an escape is looked for
  assert.equal(setAt(get("https://a.com/%C3%9Fx%2Fy"), ["path:0"], "a/b").url, "https://a.com/a%2Fb");
  assert.equal(setAt(get("https://a.com/ßx%2Fy"), ["path:0"], "a/b").url, "https://a.com/a%2Fb");
  // a capture that does not decode still decides the characters by its own bytes, as before
  assert.equal(setAt(get("https://a.com/s?v=%zz:a"), ["query:v"], "b:c").url, "https://a.com/s?v=b:c");
});

test("X-like variables JSON in the query: set one leaf, keep key order and other params", () => {
  const variables = '{"screen_name":"nasa","withSafetyMode":true,"count":20}';
  const features = '{"a":true,"b":false}';
  const r = get(
    `https://x.com/i/api/graphql/ID/UserByScreenName?variables=${encodeURIComponent(variables)}&features=${encodeURIComponent(features)}`,
  );
  assert.equal(getAt(r, ["query:variables", "json:/screen_name"]), "nasa");
  assert.equal(getAt(r, ["query:variables", "json:/count"]), 20);
  const r2 = setAt(r, ["query:variables", "json:/screen_name"], 'say "hi" OR x');
  const u = new URL(r2.url);
  assert.equal(u.searchParams.get("variables"), '{"screen_name":"say \\"hi\\" OR x","withSafetyMode":true,"count":20}');
  assert.ok(r2.url.endsWith(`&features=${encodeURIComponent(features)}`), "untouched pair keeps its bytes");
  assert.deepEqual(JSON.parse(u.searchParams.get("variables")!).screen_name, 'say "hi" OR x');
});

test("native type kept when a whole JSON leaf is replaced", () => {
  const r: Request = {
    method: "POST",
    url: "https://a.com/g",
    headers: { "content-type": "application/json" },
    body: '{"v":{"n":1,"s":"x","b":false}}',
  };
  assert.equal(setAt(r, ["body", "json:/v/n"], 42).body, '{"v":{"n":42,"s":"x","b":false}}');
  assert.equal(setAt(r, ["body", "json:/v/n"], "42").body, '{"v":{"n":"42","s":"x","b":false}}');
  assert.equal(setAt(r, ["body", "json:/v/b"], true).body, '{"v":{"n":1,"s":"x","b":true}}');
  assert.equal(setAt(r, ["body", "json:/v/s"], ["a", 1]).body, '{"v":{"n":1,"s":["a",1],"b":false}}');
  assert.throws(() => setAt(r, ["body", "json:/v/missing"], 1), /not found/);
});

test("19-digit snowflake ids never lose precision", () => {
  const body = '{"tweet_id":2085462611575857621,"reply":{"in_reply_to_tweet_id":"2085462611575857621"},"n":1.50}';
  const r: Request = { method: "POST", url: "https://x.com/i/api/graphql/ID/CreateTweet", headers: {}, body };
  assert.equal(getAt(r, ["body", "json:/tweet_id"]), "2085462611575857621");
  // editing a sibling leaves the big number's bytes (and 1.50) untouched
  const r2 = setAt(r, ["body", "json:/reply/in_reply_to_tweet_id"], "1999999999999999999");
  assert.equal(
    r2.body,
    '{"tweet_id":2085462611575857621,"reply":{"in_reply_to_tweet_id":"1999999999999999999"},"n":1.50}',
  );
  // a bigint is written as raw digits, not rounded
  const r3 = setAt(r, ["body", "json:/tweet_id"], 2085462611575857699n);
  assert.equal(
    r3.body,
    '{"tweet_id":2085462611575857699,"reply":{"in_reply_to_tweet_id":"2085462611575857621"},"n":1.50}',
  );
  const leaf = walk(r).find((l) => l.at.join() === "body,json:/tweet_id")!;
  assert.deepEqual([leaf.value, leaf.type], ["2085462611575857621", "number"]);
  assert.deepEqual(parseJson('{"a":12345678901234567890,"b":5}'), { a: "12345678901234567890", b: 5 });
});

// Google Flights GetShoppingResults: form-urlencoding > JSON string > JSON array.
function flightsRequest(origin: string, dest: string) {
  const inner = JSON.stringify([
    [null, null, null, "HKUJcc"],
    [
      null,
      null,
      1,
      null,
      [],
      1,
      [1, 0, 0, 0],
      null,
      null,
      null,
      null,
      null,
      null,
      [
        [[[[origin, 0]]], [[[dest, 0]]], null, 0, null, null, "2026-11-12"],
        [[[[dest, 0]]], [[[origin, 0]]], null, 0, null, null, "2026-11-16"],
      ],
    ],
  ]);
  const outer = JSON.stringify([null, inner]);
  const body = `f.req=${encodeURIComponent(outer)}&at=AFoo%3A1700000000000&`;
  return {
    method: "POST",
    url: "https://www.google.com/_/FlightsFrontendUi/data/GetShoppingResults?f.sid=-123&bl=boq_x&hl=en-US&_reqid=4521&rt=c",
    headers: {
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      "x-goog-ext-259736195-jspb": '["en-US","US","USD"]',
    },
    body,
  } satisfies Request;
}

test("Google Flights triple-encoded f.req: walk finds leaves, setAt edits one and keeps the rest", () => {
  const r = flightsRequest("SFO", "JFK");
  const leaves = walk(r);
  const sfo = leaves.filter((l) => l.value === "SFO").map((l) => l.at);
  assert.deepEqual(sfo, [
    ["form:f.req", "json:/1", "json:/1/13/0/0/0/0/0"],
    ["form:f.req", "json:/1", "json:/1/13/1/1/0/0/0"],
  ]);
  assert.ok(leaves.find((l) => l.at.join() === "form:f.req")!.container);
  assert.ok(leaves.some((l) => l.at.join() === "header:x-goog-ext-259736195-jspb,json:/2" && l.value === "USD"));

  const r2 = setAt(r, sfo[0]!, "OAK");
  const expected = flightsRequest("SFO", "JFK");
  // decode the edited body and compare with a request built directly
  const outer = JSON.parse(new URLSearchParams(r2.body).get("f.req")!);
  const inner = JSON.parse(outer[1]);
  assert.equal(inner[1][13][0][0][0][0][0], "OAK");
  assert.equal(inner[1][13][1][1][0][0][0], "SFO", "the other SFO is untouched");
  assert.equal(inner[1][13][0][1][0][0][0], "JFK");
  assert.ok(r2.body!.endsWith("&at=AFoo%3A1700000000000&"), "other form pairs keep their bytes");
  assert.equal(r2.url, expected.url);
  assert.equal(getAt(r2, sfo[0]!), "OAK");
});

test("header and whole-body steps", () => {
  const r: Request = { method: "POST", url: "https://a.com/", headers: { "x-csrf-token": "" }, body: "raw" };
  assert.equal(setAt(r, ["header:X-CSRF-Token"], "abc").headers["x-csrf-token"], "abc");
  assert.equal(setAt(r, ["header:x-new"], "1").headers["x-new"], "1");
  assert.equal(setAt(r, ["body"], "new").body, "new");
  assert.throws(() => setAt(r, ["json:/a"], 1), /not a request layer/);
});

test("fillTemplate fills known names only; literal {braces} survive", () => {
  assert.equal(fillTemplate("from:{query} lang:en {viewer{id}}", { query: "cats" }), "from:cats lang:en {viewer{id}}");
  assert.equal(fillTemplate("Bearer {cookie:ct0}", { "cookie:ct0": "tok" }), "Bearer tok");
});

test("walk: path, query, headers, form and JSON-in-JSON leaves with step paths", () => {
  const r: Request = {
    method: "POST",
    url: "https://a.com/api/users/nasa?vars=%7B%22id%22%3A%22x1%22%7D",
    headers: { "content-type": "application/json" },
    body: '{"variables":{"q":"hello","inner":"{\\"deep\\":[1,\\"two\\"]}"},"flag":null}',
  };
  const byAt = new Map(walk(r).map((l) => [l.at.join(" "), l]));
  assert.equal(byAt.get("path:2")!.value, "nasa");
  assert.equal(byAt.get("query:vars json:/id")!.value, "x1");
  assert.equal(byAt.get("body json:/variables/q")!.value, "hello");
  assert.equal(byAt.get("body json:/variables/inner json:/deep/1")!.value, "two");
  assert.equal(byAt.get("body json:/flag")!.type, "null");
  const deep = setAt(r, ["body", "json:/variables/inner", "json:/deep/1"], "three");
  assert.equal(deep.body, '{"variables":{"q":"hello","inner":"{\\"deep\\":[1,\\"three\\"]}"},"flag":null}');
});

test("JSON pointer escapes ~0 and ~1", () => {
  const r: Request = { method: "POST", url: "https://a.com/", headers: {}, body: '{"a/b":{"c~d":"v"}}' };
  const leaf = walk(r).find((l) => l.value === "v")!;
  assert.deepEqual(leaf.at, ["body", "json:/a~1b/c~0d"]);
  assert.equal(setAt(r, leaf.at, "w").body, '{"a/b":{"c~d":"w"}}');
});

test("a JSON body labeled form-urlencoded (Algolia) is walked as JSON, so its values are found", () => {
  const r: Request = {
    method: "POST",
    url: "https://app-dsn.algolia.net/1/indexes/Item_dev/query",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: '{"query":"sqlite","hitsPerPage":30}',
  };
  const leaf = walk(r).find((l) => l.value === "sqlite");
  assert.deepEqual(leaf?.at, ["body", "json:/query"]);
  assert.equal(setAt(r, leaf!.at, "duckdb").body, '{"query":"duckdb","hitsPerPage":30}');
  const form: Request = { ...r, body: "q=sqlite&n=1" };
  assert.deepEqual(
    walk(form).find((l) => l.value === "sqlite")?.at,
    ["form:q"],
    "a real form body still parses as pairs",
  );
});

test("fillTemplate: doubled braces are literal, so a learned leaf's own {name} text survives", () => {
  assert.equal(
    fillTemplate('query{{repo(name:"{name}"){{name}}}}', { name: "linux" }),
    'query{repo(name:"linux"){name}}',
  );
  assert.equal(fillTemplate("{{{name}}}", { name: "x" }), "{x}");
});

test("a body nested past the JSON reviver's stack fails in the body's terms, not the engine's", () => {
  // the reviver runs once per value down the whole body, so ~5000 levels overflow the stack even
  // though JSON.parse itself handles far more: a 10 KB body a site sends is enough
  const deep = "[".repeat(20_000) + "]".repeat(20_000);
  assert.throws(
    () => parseJson(deep),
    (error: Error) => {
      assert.ok(!(error instanceof RangeError), "an engine stack overflow is not what a caller can act on");
      assert.match(error.message, /the body nests too deeply to parse/);
      return true;
    },
  );
  assert.doesNotThrow(() => parseJson("[".repeat(1_000) + "]".repeat(1_000)), "a body that parses still parses");
});

test("parseJson keeps the digits of a number a double cannot hold, wherever it stands", () => {
  for (const [text, value] of [
    ['{"id":1234567890123456789}', { id: "1234567890123456789" }],
    ["[-9007199254740993, 1]", ["-9007199254740993", 1]],
    ["9007199254740993", "9007199254740993"],
    ['{"n":12e30}', { n: "12e30" }],
    ['{"n":1.5E3,"s":"a \\" } 1"}', { n: 1500, s: 'a " } 1' }],
    ['{"n":0.1234567890123456}', { n: 0.1234567890123456 }],
  ] as const)
    assert.deepEqual(parseJson(text), value, text);
  // brackets inside strings are not nesting, and an even run of backslashes does not escape the quote
  assert.deepEqual(parseJson(`["${"]".repeat(900)}\\\\","${"[".repeat(900)}"]`), [
    `${"]".repeat(900)}\\`,
    "[".repeat(900),
  ]);
});

test("walk reads a deeply nested JSON body once per byte, with the leaves a value-by-value reading gives", () => {
  let deep: unknown = {
    target: 'leaf "quoted" \\ value',
    nums: [0, -1.5, 2e21, true, false, null],
    inner: '{"x":[1,{"y":"z"}]}',
  };
  for (let d = 0; d < 60; d++)
    deep = { layer: d, pad: `layer ${d} ${"p ".repeat(200)}`, list: [d, { child: deep }], "a/b~c": d };
  const leaves = (v: unknown, at: string[], ptr: string, out: unknown[]): void => {
    if (v && typeof v === "object") {
      for (const [k, c] of Object.entries(v))
        leaves(c, at, `${ptr}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, out);
      return;
    }
    const steps = [...at, `json:${ptr}`];
    if (typeof v !== "string") {
      out.push({ at: steps, value: JSON.stringify(v), type: v === null ? "null" : typeof v });
      return;
    }
    const inner = /^[[{]/.test(v) ? (JSON.parse(v) as unknown) : undefined;
    out.push({ at: steps, value: v, type: "string", ...(inner ? { container: true } : {}) });
    if (inner) leaves(inner, steps, "", out);
  };
  for (const body of [JSON.stringify(deep), JSON.stringify(deep, null, 2)]) {
    const req: Request = {
      method: "POST",
      url: "https://a.com/v1",
      headers: { "content-type": "application/json" },
      body,
    };
    const expected: unknown[] = [{ at: ["body"], value: body, type: "string", container: true }];
    leaves(deep, ["body"], "", expected);
    const got = walk(req).filter((l) => l.at[0] === "body");
    assert.deepEqual(got, expected);
    // getAt and setAt reach the deepest leaf, inside the innermost JSON string, and setAt changes only its bytes
    const deepest = got.find((l) => l.value === "z")!.at;
    assert.equal(getAt(req, deepest), "z");
    const set = setAt(req, deepest, "Z");
    const at = body.lastIndexOf('\\"z\\"');
    assert.equal(set.body, `${body.slice(0, at)}\\"Z\\"${body.slice(at + 5)}`);
  }
});

test("walk notes every repeated key in place, in the order it walks them, including one holding no leaf", () => {
  const body = '{"a":1,"a":{"b":2},"c":[{"d":1,"d":2,"d":{}}],"e":{},"e":{}}';
  const [whole, ...rest] = walk({ method: "POST", url: "https://a.com/", headers: {}, body });
  assert.deepEqual(whole, {
    at: ["body"],
    value: body,
    type: "string",
    repeated: [
      ["body", "json:/a"],
      ["body", "json:/c/0/d"],
      ["body", "json:/c/0/d"],
      ["body", "json:/e"],
    ],
    container: true,
  });
  assert.deepEqual(
    rest.map((l) => [l.at[1], l.value]),
    [
      ["json:/a", "1"],
      ["json:/a/b", "2"],
      ["json:/c/0/d", "1"],
      ["json:/c/0/d", "2"],
    ],
  );
  // the key order a digest of the leaves sees
  assert.deepEqual(Object.keys(whole!), ["at", "value", "type", "repeated", "container"]);
});

test("a JSON field nested past any real request leaves its readable siblings, without overflowing the stack", () => {
  const deep = "[".repeat(20_000) + "]".repeat(20_000);
  const r: Request = {
    method: "POST",
    url: "https://news.example.com/api/report",
    headers: {},
    body: `{"note":${JSON.stringify(deep)},"token":"example"}`,
  };
  // before the bound this threw RangeError out of walk() and took the learning run down with it
  const leaves = walk(r);
  const note = leaves.find((l) => l.at.join(" ") === "body json:/note");
  assert.ok(note, "the field holding it is a leaf of the request");
  assert.equal(note.container, true);
  assert.equal(leaves.find((l) => l.at.join(" ") === "body json:/token")?.value, "example");

  // a document within the bound still walks, JSON inside a string included
  const inside = walk({ ...r, body: `{"note":${JSON.stringify('{"a":{"b":[1,2]}}')}}` });
  assert.equal(inside.find((l) => l.at.join(" ") === "body json:/note")!.container, true);
  assert.equal(inside.find((l) => l.at.join(" ") === "body json:/note json:/a/b/1")?.value, "2");
});

test("a walk that stops at its bound says so, so a caller judging the request can refuse", () => {
  const body = (v: string) => ({ method: "POST", url: "https://news.example.com/api/report", headers: {}, body: v });
  const deep: WalkNotes = {};
  walk(body(`{"v":${"[".repeat(20_000)}${"]".repeat(20_000)}}`), deep);
  assert.equal(deep.stopped, "depth");

  // JSON nested deeper in strings than the walk follows is unread too
  const layers: WalkNotes = {};
  let nested = JSON.stringify({ a: 1 });
  for (let i = 0; i < 5; i++) nested = JSON.stringify({ note: nested });
  walk(body(nested), layers);
  assert.equal(layers.stopped, "layers");

  const shallow: WalkNotes = {};
  walk(body('{"a":{"b":1}}'), shallow);
  assert.equal(shallow.stopped, undefined);
});

test("the last JSON layer can hold ordinary strings, whether the container came wrapped in base64 or not", () => {
  for (const b64 of [false, true]) {
    const notes: WalkNotes = {};
    let text = "plain value";
    for (let i = 0; i < 4; i++) {
      text = JSON.stringify({ content: text });
      if (b64) text = Buffer.from(text).toString("base64url");
    }
    const leaves = walk({ method: "POST", url: "https://news.example.com/api", headers: {}, body: text }, notes);
    assert.equal(notes.stopped, undefined);
    assert.equal(leaves.at(-1)?.value, "plain value");
  }
});
