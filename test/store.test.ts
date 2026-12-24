import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { learnOperation } from "../src/learn.js";
import { LockBusy } from "../src/lock.js";
import { OMITTED } from "../src/secrets.js";
import { lockWait, saveSession } from "../src/session.js";
import type { Site } from "../src/spec.js";
import {
  alreadyPushed,
  appendHeal,
  beginWrite,
  clearCoolDown,
  clearStale,
  coolDown,
  cooling,
  holdRecovery,
  lastHealAt,
  listResolved,
  listSites,
  loadSite,
  markStale,
  recordPushed,
  registryDir,
  rememberedTier,
  rememberTier,
  reserveSend,
  saveSite,
  settleWrite,
  siteNotes,
  staleList,
  staleMark,
} from "../src/store.js";
import { holdInChild, kill } from "./fixture/locks.js";

const site = (description: string): Site => ({
  name: "demo",
  baseUrl: "https://demo.test",
  description,
  operations: [
    {
      name: "get",
      request: { method: "GET", url: "https://demo.test/a", headers: {} },
      slots: [],
      volatile: [],
      trigger: { url: "https://demo.test/" },
      match: {},
      response: { format: "json" },
      params: [],
      readOnly: true,
      minTier: 1,
      learnedLoggedIn: false,
    },
  ],
});

function fresh() {
  process.env.API_ANYTHING_HOME = mkdtempSync(join(tmpdir(), "aa-store-"));
  const bundled = mkdtempSync(join(tmpdir(), "aa-bundled-"));
  return { home: process.env.API_ANYTHING_HOME, bundled };
}

test("resolution: user copy wins over bundled; save writes a user copy", () => {
  const { home, bundled } = fresh();
  writeFileSync(join(bundled, "demo.json"), JSON.stringify({ ...site("bundled"), unknownField: 1 }));
  writeFileSync(join(bundled, "other.json"), JSON.stringify({ ...site("other"), name: "other" }));
  const b = loadSite("demo", bundled)!;
  assert.equal(b.source, "bundled");
  assert.equal(b.site.description, "bundled");
  assert.equal((b.site as Record<string, unknown>).unknownField, undefined, "unknown fields stripped");

  const path = saveSite(site("healed"));
  assert.equal(path, join(home, "sites", "demo.json"));
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  const u = loadSite("demo", bundled)!;
  assert.equal(u.source, "user");
  assert.equal(u.site.description, "healed");
  assert.deepEqual(listSites(bundled), ["demo", "other"]);
  assert.equal(loadSite("missing", bundled), undefined);
  assert.throws(() => loadSite("../x", bundled), /invalid site name/);

  mkdirSync(join(home, "sites"), { recursive: true });
  writeFileSync(join(home, "sites", "bad.json"), JSON.stringify({ name: "bad" }));
  assert.throws(() => loadSite("bad", bundled), /bad\.json: invalid site spec/);
});

test("a local spec holding a literal credential is refused at load, though it is no registry spec", () => {
  const { home, bundled } = fresh();
  const secret = ["sk_live", "localtoken1234567890"].join("_");
  const dirty = site("dirty");
  dirty.operations[0]!.request.headers = { "x-api-key": secret };
  mkdirSync(join(home, "sites"), { recursive: true });
  writeFileSync(join(home, "sites", "demo.json"), JSON.stringify(dirty));
  assert.throws(
    () => loadSite("demo", bundled),
    (e: Error) => /literal credential/.test(e.message) && !e.message.includes(secret),
  );
});

test("a local request whose credential scan stops is refused at load", () => {
  const { home, bundled } = fresh();
  const deep = site("deep");
  Object.assign(deep.operations[0]!.request, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: `${"[".repeat(201)}0${"]".repeat(201)}`,
  });
  mkdirSync(join(home, "sites"), { recursive: true });
  writeFileSync(join(home, "sites", "deep.json"), JSON.stringify(deep));
  assert.throws(() => loadSite("deep", bundled), /nested past what a walk reads \(depth\)/);
});

test("a learned cache key structured around a search arg is not a literal credential", () => {
  const { bundled } = fresh();
  const url = "https://demo.test/search";
  const q = "lamps";
  const { operation } = learnOperation({
    cookies: [],
    exchanges: [
      {
        id: 1,
        resourceType: "xhr",
        request: { method: "GET", url: `${url}?cache_key=query:${q}:page:1:sort:relevance`, headers: {} },
        response: { status: 200, headers: {}, body: "[]", contentType: "application/json" },
      },
    ],
    id: 1,
    examples: [{ q }],
    name: "get",
    trigger: { url },
    readOnly: true,
  });
  const demo = { ...site("learned"), operations: [operation] };
  saveSite(demo);
  assert.equal(loadSite("demo", bundled)?.site.operations[0]?.slots[0]?.template, "query:{q}:page:1:sort:relevance");

  const secret = ["ghp", "A7b9C2D5Ef".repeat(4)].join("_");
  const template = operation.slots[0]!;
  template.template = `query:{q}:page:1:${secret}`;
  operation.request.url = `${url}?cache_key=query:${q}:page:1:${secret}`;
  saveSite(demo);
  assert.throws(() => loadSite("demo", bundled), /literal credential/);
});

test("a spec that is not JSON is named in the error, never quoted", () => {
  const { home, bundled } = fresh();
  mkdirSync(join(home, "sites"), { recursive: true });
  const path = join(home, "sites", "broken.json");
  writeFileSync(path, '{"k":SECRETX}');
  assert.throws(
    () => loadSite("broken", bundled),
    (e: unknown) => e instanceof Error && e.message === `${path} is corrupt (not valid JSON); fix or delete it`,
  );
});

test("an unchanged spec is reused; an edited, saved or removed one is read again", () => {
  const { home, bundled } = fresh();
  const path = join(bundled, "demo.json");
  writeFileSync(path, JSON.stringify(site("first")));
  const first = loadSite("demo", bundled)!;
  assert.equal(first.site.description, "first");
  // the same validated spec, not a second parse
  assert.equal(loadSite("demo", bundled), first);
  // an edit on disk is seen
  writeFileSync(path, JSON.stringify(site("second and longer")));
  const second = loadSite("demo", bundled)!;
  assert.equal(second.site.description, "second and longer");
  assert.notEqual(second, first);
  // a user copy saved here replaces it at once, while the bundled file is unchanged
  saveSite(site("user copy"));
  const user = loadSite("demo", bundled)!;
  assert.equal(user.source, "user");
  assert.equal(user.site.description, "user copy");
  // a corrupt replacement is an error, not the spec that was cached
  writeFileSync(join(home, "sites", "demo.json"), "{");
  assert.throws(() => loadSite("demo", bundled), /is corrupt \(not valid JSON\)/);
  // a file removed from disk stops being served
  rmSync(join(home, "sites", "demo.json"));
  assert.equal(loadSite("demo", bundled)!.site.description, "second and longer");
  rmSync(path);
  assert.equal(loadSite("demo", bundled), undefined);
});

test("a vetted spec is checked again when its notes file changes, though the spec did not", () => {
  const { bundled } = fresh();
  mkdirSync(registryDir(), { recursive: true });
  const base = site("pulled");
  const shared = {
    ...base,
    baseUrl: "https://news.example.com",
    operations: base.operations.map((op) => ({
      ...op,
      request: { ...op.request, url: "https://news.example.com/api/search" },
      trigger: { url: "https://news.example.com/search" },
      match: { host: "news.example.com", path: "/api/search" },
    })),
    shared: { from: "https://registry.example/v1/sites/demo", sha256: "0".repeat(64) },
  };
  writeFileSync(join(registryDir(), "demo.json"), JSON.stringify(shared));
  const first = loadSite("demo", bundled)!;
  assert.equal(first.source, "registry");
  assert.equal(loadSite("demo", bundled), first, "unchanged spec and notes: the cached spec");
  // notes over the shared limit fail the shared rules: the spec file itself is untouched
  writeFileSync(join(registryDir(), "demo.md"), "x".repeat(9 * 1024));
  assert.throws(() => loadSite("demo", bundled), /fails the shared rules: notes are/);
  writeFileSync(join(registryDir(), "demo.md"), "Short notes.\n");
  const again = loadSite("demo", bundled)!;
  assert.notEqual(again, first);
  assert.equal(loadSite("demo", bundled), again);
  rmSync(join(registryDir(), "demo.md"));
  assert.notEqual(loadSite("demo", bundled), again, "removed notes are a change too");
});

test("listResolved loads what listSites names as loadSite does, from the first directory listing each", () => {
  const { home, bundled } = fresh();
  writeFileSync(join(bundled, "demo.json"), JSON.stringify(site("bundled")));
  writeFileSync(join(bundled, "other.json"), JSON.stringify({ ...site("other"), name: "other" }));
  writeFileSync(join(bundled, "broken.json"), "{");
  saveSite(site("user copy"));
  mkdirSync(join(home, "sites"), { recursive: true });
  writeFileSync(join(home, "sites", "Upper.json"), JSON.stringify({ ...site("upper"), name: "upper" }));
  const all = listResolved(bundled);
  const expected = listSites(bundled).flatMap(
    (name): ({ name: string; resolved: unknown } | { name: string; error: string })[] => {
      try {
        const resolved = loadSite(name, bundled);
        return resolved ? [{ name, resolved }] : [];
      } catch (e) {
        return [{ name, error: (e as Error).message }];
      }
    },
  );
  assert.deepEqual(
    all.map((l) => ("resolved" in l ? l : { name: l.name, error: l.error.message })),
    expected,
  );
  const byName = new Map(all.map((l) => [l.name, l]));
  const demo = byName.get("demo")!;
  assert.ok("resolved" in demo && demo.resolved.source === "user" && demo.resolved.site.description === "user copy");
  assert.ok("error" in byName.get("broken")!);
});

test("state read from memory still sees another writer's update, and an update drops marks long run out", () => {
  const { home } = fresh();
  const file = join(home, "state.json");
  const write = (s: unknown) => {
    // as another process writes it: a new file renamed into place, then aged past the racy window
    writeFileSync(`${file}.tmp`, JSON.stringify(s));
    renameSync(`${file}.tmp`, file);
    const old = new Date(Date.now() - 10_000);
    utimesSync(file, old, old);
  };
  const now = Date.now();
  write({ stale: { "a/x": { until: now + 60_000, reason: "first" } }, tier: {}, healedAt: {}, cool: {} });
  assert.equal(staleMark("a", "x")?.reason, "first");
  assert.equal(staleMark("a", "x")?.reason, "first");
  write({ stale: { "a/x": { until: now + 60_000, reason: "second" } }, tier: { "a/x": 2 }, healedAt: {}, cool: {} });
  assert.equal(staleMark("a", "x")?.reason, "second");
  assert.equal(rememberedTier("a", "x"), 2);

  write({
    stale: {
      "a/x": { until: now - 2 * 60 * 60_000, reason: "long gone" },
      "a/y": { until: now - 60_000, reason: "just gone" },
    },
    tier: {},
    healedAt: {},
    cool: { a: { class: "rate", at: now - 3 * 60 * 60_000, until: now - 2 * 60 * 60_000, reason: "old" } },
  });
  rememberTier("b", "z", 3);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(saved.stale), ["a/y"], "a mark an hour past its end is dropped");
  assert.deepEqual(saved.cool, {});
  assert.deepEqual(saved.tier, { "b/z": 3 });
});

test("site notes stop at the Maintainer notes heading; the user's copy wins", () => {
  const { home, bundled } = fresh();
  writeFileSync(
    join(bundled, "demo.md"),
    "Airport codes only.\n\n- First page only.\n\n## Maintainer notes\n\nVerified 2026-09-27.\n\n## How it works\n\nA POST.\n",
  );
  assert.equal(siteNotes("demo", { bundledDir: bundled }), "Airport codes only.\n\n- First page only.");
  // only that heading on a line of its own ends the notes
  const whole =
    "See ## Maintainer notes below.\n\n## Maintainer notes for callers\n\n## Known limits\n\nFirst page only.";
  writeFileSync(join(bundled, "whole.md"), `${whole}\n`);
  assert.equal(siteNotes("whole", { bundledDir: bundled }), whole);
  writeFileSync(join(bundled, "internal.md"), "## Maintainer notes\n\nNothing for callers.\n");
  assert.equal(siteNotes("internal", { bundledDir: bundled }), "");
  assert.equal(siteNotes("missing", { bundledDir: bundled }), undefined);

  // a user's own file, with the heading capitalized another way
  mkdirSync(join(home, "sites"), { recursive: true });
  writeFileSync(join(home, "sites", "demo.md"), "Mine.\n\n## Maintainer Notes\n\nMy own history.\n");
  assert.equal(siteNotes("demo", { bundledDir: bundled }), "Mine.");
});

test("heal log appends JSONL and records the heal time", () => {
  const { home } = fresh();
  appendHeal({ site: "x", op: "getUser", strategy: "rescan", diff: "queryId A -> B" }, 1000);
  appendHeal({ site: "x", op: "getUser", strategy: "recapture", diff: "header added" }, 2000);
  const lines = readFileSync(join(home, "heals.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].strategy, "recapture");
  assert.equal(lastHealAt("x", "getUser"), 2000);
  assert.equal(lastHealAt("x", "other"), undefined);
});

test("stale marks expire after their TTL and carry a reason; tiers are remembered", () => {
  fresh();
  markStale("x", "getUser", "healed twice in 10 min", 30 * 60_000, 0);
  assert.deepEqual(staleMark("x", "getUser", 1000), { until: 30 * 60_000, reason: "healed twice in 10 min" });
  assert.equal(staleMark("x", "getUser", 30 * 60_000), undefined);
  assert.deepEqual(staleList(1000), [
    { site: "x", op: "getUser", until: 30 * 60_000, reason: "healed twice in 10 min" },
  ]);
  clearStale("x", "getUser");
  assert.equal(staleMark("x", "getUser", 1000), undefined);

  assert.equal(rememberedTier("x", "getUser"), undefined);
  rememberTier("x", "getUser", 2);
  assert.equal(rememberedTier("x", "getUser"), 2);
});

test("a stale mark and the heal log never keep a live session value", () => {
  const { home } = fresh();
  const live = "Qa7Ws2Ed9Rf4Tg6Yh1Uj";
  saveSession("x", {
    cookies: [{ name: "sid", value: live, domain: "x.test", path: "/", expires: -1, httpOnly: true, secure: true }],
    values: {},
  });
  markStale("x", "getUser", `heal failed: HTTP 401: bad session ${live}`);
  assert.equal(staleMark("x", "getUser")?.reason, "heal failed: HTTP 401: bad session [redacted]");
  appendHeal({ site: "x", op: "getUser", strategy: "recapture", diff: `token ${encodeURIComponent(live)} -> ref` });
  const log = readFileSync(join(home, "heals.jsonl"), "utf8");
  assert.ok(!log.includes(live) && log.includes("[redacted]"), log);
  // an encoding the replacements miss: the response is left out
  markStale("x", "getUser", `heal failed: HTTP 401: bad session %25${live.charCodeAt(0).toString(16)}${live.slice(1)}`);
  assert.equal(staleMark("x", "getUser")?.reason, `heal failed: ${OMITTED}`);
});

test("write ledger: an unsettled write holds back its repeat, under a local key and without the args", () => {
  const { home } = fresh();
  const args = { comment: "nice post" };
  const first = beginWrite("x", "comment", args, {}, 1000);
  assert.equal(first.send, true);
  // the same args in another key order are the same write; it is still "sending"
  const repeat = beginWrite("x", "comment", { ...args }, {}, 2000);
  assert.deepEqual([repeat.send, !repeat.send && repeat.why], [false, "duplicate"]);
  assert.equal(beginWrite("x", "comment", { comment: "other" }, {}, 2000).send, true);
  assert.equal(beginWrite("x", "comment", args, { again: true }, 2000).send, true);
  if (first.send) settleWrite(first.id, "not_applied", { ok: false, class: "auth" });

  const text = readFileSync(join(home, "writes.json"), "utf8");
  assert.ok(!text.includes("nice post") && !text.includes("other"), text);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(home, "writes.json")).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, "write.key")).mode & 0o777, 0o600);
  }
  // another machine's key gives another digest: the digest cannot be checked against guessed args elsewhere
  const digest = (JSON.parse(text) as { digest: string }[])[0]!.digest;
  writeFileSync(join(home, "write.key"), "00".repeat(32));
  beginWrite("x", "comment", args, { again: true }, 3000);
  const after = JSON.parse(readFileSync(join(home, "writes.json"), "utf8")) as { digest: string }[];
  assert.notEqual(after.at(-1)!.digest, digest);
  // older than a day: dropped
  beginWrite("x", "other", {}, {}, 3000 + 25 * 60 * 60_000);
  assert.equal(JSON.parse(readFileSync(join(home, "writes.json"), "utf8")).length, 1);
});

test("write ledger: processes racing to send the same write let exactly one through", async () => {
  const { home } = fresh();
  const store = new URL("../src/store.ts", import.meta.url).href;
  const script = `const { beginWrite } = await import(${JSON.stringify(store)}); process.stdout.write(String(beginWrite("x", "vote", { id: 7 }).send));`;
  const runs = Array.from(
    { length: 6 },
    () =>
      new Promise<string>((resolve, reject) => {
        execFile(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", script],
          { env: { ...process.env, API_ANYTHING_HOME: home } },
          (e, out) => (e ? reject(e) : resolve(out)),
        );
      }),
  );
  const sent = await Promise.all(runs);
  assert.equal(sent.filter((s) => s === "true").length, 1, sent.join(","));
});

test("secret scan: exact live values are secrets; heuristics only warn, and URL paths do not trip them", async () => {
  const { scanSecrets } = await import("../src/secrets.js");
  const session = {
    cookies: [
      { name: "sid", value: '"abc123secret"', domain: "x.test", path: "/", expires: -1, httpOnly: true, secure: true },
    ],
    values: { authorization: "Bearer zzzzzzzz" },
  };
  const spec = {
    url: "https://x.test/api/graphql/SfvBzVjFV1WLibrBOSdD6w/UserByScreenNameAndMore/extra/segments",
    h: { a: "abc123secret", b: "eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl" },
  };
  const r = scanSecrets(spec, session);
  assert.deepEqual(r.secrets, ["$.h.a holds the live cookie sid"]);
  assert.deepEqual(r.warnings, ["$.h.b looks like a JWT (eyJhbGciOi.eyJzdWIiOiIx....); check it is public"]);
});

test("secret scan: a live value that is the spec's own origin is not looked for; any other URL is", async () => {
  const { besideOrigins, scanSecrets } = await import("../src/secrets.js");
  const T = "k7Qm9xLp3Rv8Tz1Wn5Ys6Ub4Hc2Jd0Fa";
  const url = "https://www.x.test/services/graphql/?operationName=Q&ssr=0";
  const b64 = (v: string) => Buffer.from(v).toString("base64");
  const held = (value: string, spec: Record<string, unknown> = {}) =>
    scanSecrets(
      { url, ...spec },
      besideOrigins(
        {
          cookies: [
            { name: "__ps_lu", value, domain: "x.test", path: "/", expires: -1, httpOnly: false, secure: true },
          ],
          values: {},
        },
        [url],
      ),
    ).secrets;
  // an analytics cookie keeping the last page, percent-encoded or raw, with or without the slash, quoted:
  // the spec spells it as its host, so a copy anywhere carries nothing new
  for (const v of ["https%3A%2F%2Fwww.x.test%2F", "https://www.x.test/", "https://www.x.test", '"https://www.x.test/"'])
    assert.deepEqual(held(v, { body: '{"from":"https://www.x.test/"}', ctx: b64("https://www.x.test/") }), [], v);
  // ...and the same as a session value
  const values = { "op/last": "https://www.x.test/", "op/token": T };
  assert.deepEqual(besideOrigins({ cookies: [], values }, [url]).values, { "op/token": T });
  // the spec's host or a parent domain of it (a cookie's domain copied into a value), and a browser's
  // User-Agent kept in page storage: the spec spells the host and sends the browser's headers
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0";
  for (const v of ["www.x.test", ".x.test", "x.test", "X.TEST", UA])
    assert.deepEqual(held(v, { host: "www.x.test", ua: UA }), [], v);
  assert.deepEqual(
    besideOrigins({ cookies: [], values: { "op/domain": ".x.test", "op/ua": UA, "op/token": T } }, [url]).values,
    { "op/token": T },
  );

  // any other URL is looked for, wherever it is copied
  const flagged = "$.ctx holds the live cookie __ps_lu";
  for (const v of [
    "https://k7qm9xlp.x.test/", // another host: a capability host is no origin the spec spells
    "k7qm9xlp.x.test", // ...nor as a bare host
    "https://www.x.test:8443/", // another port
    `https://www.x.test/reset/${T}/`, // a path
    "https://www.x.test/?token=abc123", // a query
    "https://www.x.test/#access_token=abc123", // a fragment
    "https://user:hunter22@www.x.test/", // user info
  ]) {
    assert.deepEqual(held(v, { ctx: b64(v) }), [flagged], v);
    assert.deepEqual(held(encodeURIComponent(v), { ctx: b64(v) }), [flagged], v);
  }
  // a quoted value: the unquoted form is looked for, its quote lets nothing off
  assert.deepEqual(held(`https://${T}"`, { ctx: b64(`https://${T}`) }), [flagged]);
});

test("a spec's file name is its name, so saving never overwrites another site's file", () => {
  const { home } = fresh();
  mkdirSync(join(home, "sites"), { recursive: true });
  writeFileSync(join(home, "sites", "work.json"), JSON.stringify({ ...site("copy"), name: "prod" }));
  writeFileSync(join(home, "sites", "prod.json"), JSON.stringify(site("prod")));
  const r = loadSite("work")!;
  assert.equal(r.site.name, "work");
  saveSite(r.site);
  assert.equal(JSON.parse(readFileSync(join(home, "sites", "prod.json"), "utf8")).description, "prod");
});

test("export refuses a request whose credential scan cannot finish", async () => {
  const { exportSite } = await import("../src/store.js");
  fresh();
  const spec = site("demo");
  spec.operations[0]!.request.body = `{"value":${"[".repeat(220)}"example"${"]".repeat(220)}}`;
  assert.throws(() => exportSite("demo", { spec }), /refusing to export: .* exceeds the credential scan's depth limit/);
});

test("export: shapes and typed example values stripped, examples kept on request, public headers allowed", async () => {
  const { exportSite } = await import("../src/store.js");
  const { saveSession } = await import("../src/session.js");
  fresh();
  const spec: Site = {
    ...site("x"),
    operations: [
      {
        ...site("x").operations[0]!,
        request: {
          method: "POST",
          url: "https://demo.test/a",
          headers: { authorization: "Bearer PUBLICBEARERPUBLICBEARER" },
          body: '{"id":1234567,"q":"alpha"}',
        },
        slots: [
          { param: "id", at: ["body", "json:/id"] },
          { param: "q", at: ["body", "json:/q"] },
        ],
        params: [
          { name: "id", type: "number", required: true, example: 1234567 },
          { name: "q", type: "string", required: true, example: "alpha" },
        ],
        response: { format: "json", shape: { "viewer.accounts.jane.doe@corp.example": "object" } },
        public: ["authorization"],
      },
    ],
  };
  saveSite(spec);
  saveSession("demo", { cookies: [], values: { authorization: "Bearer PUBLICBEARERPUBLICBEARER" } });
  const r = exportSite("demo");
  const op = r.spec.operations[0]!;
  assert.equal(op.request.body, '{"id":null,"q":"{q}"}');
  assert.equal(op.response.shape, undefined);
  assert.equal(op.params[0]!.example, undefined);
  assert.deepEqual(r.secrets, [], "the public header is allowed");
  assert.equal(exportSite("demo", { keepExamples: true }).spec.operations[0]!.params[1]!.example, "alpha");
  const privateSpec = { ...spec, operations: [{ ...spec.operations[0]!, public: undefined }] };
  saveSite(privateSpec);
  assert.throws(() => loadSite("demo"), /literal credential/);
  assert.deepEqual(exportSite("demo", { spec: privateSpec }).secrets, [
    "$.operations[0].request.headers.authorization holds the live session value authorization",
  ]);
});

test("export preserves no-content list results without keeping captured shape keys", async () => {
  const { judge } = await import("../src/classify.js");
  const { exportSite } = await import("../src/store.js");
  fresh();
  const spec = site("x");
  for (const extract of [undefined, "data.items"]) {
    const key = extract ?? "";
    const op = {
      ...spec.operations[0]!,
      readOnly: true,
      response: { format: "json" as const, extract, shape: { [`${key}[].privateName`]: "string" } },
    };
    const exported = exportSite("demo", { spec: { ...spec, operations: [op] } }).spec.operations[0]!;
    assert.deepEqual(exported.response.shape, { [key]: "array" });
    for (const status of [204, 205]) {
      const response = { status, headers: {}, body: "" };
      assert.deepEqual(judge(op, response).data, []);
      assert.deepEqual(judge(exported, response).data, []);
    }
  }
});

test("export refuses a hand-written step that types a password, which no live session holds", async () => {
  const { exportSite } = await import("../src/store.js");
  fresh();
  const op = site("x").operations[0]!;
  const steps = [{ action: "fill" as const, selector: "#pw", value: "Hunter2-RealPassw0rd!" }];
  saveSite({ ...site("x"), operations: [{ ...op, trigger: { ...op.trigger, steps } }] });
  assert.deepEqual(exportSite("demo").secrets, [
    "$.operations[0].trigger steps[0] fills a password or one-time-code field (#pw): a sign-in is the user's: ask them to run api-anything login <site> (it imports the cookies of the browser they are signed in with, no password)",
  ]);
});

test("send slots: each moves the site's next send on by the interval ±30%, kept on disk, any one corrupt file aside", () => {
  const { home } = fresh();
  const now = 1_000_000;
  const at = [reserveSend("a", 1000, now)];
  for (let i = 0; i < 20; i++) at.push(reserveSend("a", 1000, now));
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  assert.equal(at[0], now, "an idle site sends at once");
  assert.ok(
    gaps.every((g) => g >= 700 && g <= 1300),
    gaps.join(","),
  );
  assert.ok(new Set(gaps).size > 1, "not one fixed period");
  assert.equal(reserveSend("b", 1000, now), now, "another site has its own slot");
  // another process reads the same slot
  assert.equal(JSON.parse(readFileSync(join(home, "pace.json"), "utf8")).a > at.at(-1)!, true);
  writeFileSync(join(home, "pace.json"), "{not json");
  assert.equal(reserveSend("a", 1000, now), now);
});

test("cool-downs: scope, expiration, block precedence, capped wait and login reset", () => {
  fresh();
  const now = Date.now();
  coolDown("Demo", { class: "rate", reason: "HTTP 429" }, 60_000, now);
  assert.equal(cooling("demo", "get", now + 1)?.class, "rate");
  assert.equal(cooling("demo", "get", now + 60_001), undefined);

  coolDown("Demo", { class: "rate", reason: "HTTP 429", op: "get" }, 60_000, now);
  coolDown("demo", { class: "rate", reason: "HTTP 429", op: "post" }, 120_000, now);
  assert.equal(cooling("demo", "get", now + 60_001), undefined);
  assert.equal(cooling("demo", "post", now + 60_001)?.until, now + 120_000);
  assert.equal(cooling("demo", "list", now + 60_001), undefined);
  coolDown("demo", { class: "blocked", reason: "x", status: 451, op: "list" }, 30_000, now);
  assert.equal(cooling("demo", "post", now)?.status, 451);
  assert.equal(cooling("demo", "get", now + 30_001)?.until, now + 60_000);

  coolDown("demo", { class: "blocked", reason: "x", status: 451 }, 365 * 24 * 3600_000, now);
  assert.equal(cooling("demo", "post", now)?.until, now + 30 * 60_000);
  clearCoolDown("demo");
  assert.equal(cooling("demo", "post", now), undefined);
  assert.equal(cooling("demo", "get", now), undefined);
});

test("send slots and the write ledger: a lock another process keeps throws LockBusy, reserving and recording nothing", async () => {
  const { home } = fresh();
  lockWait.ms = 200;
  try {
    const pace = await holdInChild(join(home, "pace.json"));
    try {
      assert.throws(() => reserveSend("a", 1000, 0), LockBusy, "no process-local slot in its place");
    } finally {
      await kill(pace);
    }
    const ledger = await holdInChild(join(home, "writes.json"));
    try {
      assert.throws(() => beginWrite("x", "vote", { id: 7 }), LockBusy);
    } finally {
      await kill(ledger);
    }
    assert.equal(beginWrite("x", "vote", { id: 7 }).send, true, "nothing was recorded by the refused one");
  } finally {
    lockWait.ms = 30_000;
  }
});

test("besideOrigins with triggerPages: allows filled URLs and segment prefixes, keeps credentials and secrets", async () => {
  const { besideOrigins, credentialsOf, opPages, scanSecrets, triggerPages } = await import("../src/secrets.js");
  const cookie = (name: string, value: string) => ({
    name,
    value,
    domain: ".samsung.test",
    path: "/",
    expires: -1,
    httpOnly: false,
    secure: true,
  });

  const trigger = {
    url: "https://www.samsung.test/us/tvs/{slug}/?q={q}#specs",
    softFrom: "https://www.samsung.test/us/store/",
    steps: [
      { action: "goto" as const, value: "https://www.samsung.test/us/tvs/compare/{slug}/" },
      { action: "goto" as const, selector: "https://www.samsung.test/us/tvs/specs/{slug}/" },
    ],
  };
  const page1 = "https://www.samsung.test/us/tvs/qled-4k/?q=smart%20tv#specs";
  const pages = triggerPages(trigger, [
    { slug: "qled-4k", q: "smart tv" },
    { slug: "tv/4k", q: "a&b" },
  ]);
  assert.ok(pages.includes("https://www.samsung.test/us/tvs/qled-4k/?q=smart%20tv#specs"));
  assert.ok(pages.includes("https://www.samsung.test/us/tvs/tv%2F4k/?q=a%26b#specs"));
  assert.ok(pages.includes("https://www.samsung.test/us/store/"));
  assert.ok(pages.includes("https://www.samsung.test/us/tvs/compare/qled-4k/"));
  assert.ok(pages.includes("https://www.samsung.test/us/tvs/specs/qled-4k/"));

  // opPages pulls example/default args and unstripped request leaf values + checks
  const opPagesList = opPages(
    {
      request: { method: "GET", url: "https://api.samsung.test/tvs?q=neo%20qled", headers: {} },
      trigger,
      params: [
        { name: "slug", type: "string" as const, required: false, default: "qled-4k" },
        { name: "q", type: "string" as const, required: true },
      ],
      slots: [{ param: "q", at: ["query:q"] }],
      checks: [{ expect: "result" as const, args: { slug: "frame-tv", q: "art mode" } }],
    },
    [{ slug: "oled-4k", q: "4k" }],
  );
  assert.ok(opPagesList.some((u) => u.includes("/us/tvs/qled-4k/?q=neo%20qled#specs")));
  assert.ok(opPagesList.some((u) => u.includes("/us/tvs/oled-4k/?q=4k#specs")));
  assert.ok(opPagesList.some((u) => u.includes("/us/tvs/frame-tv/?q=art%20mode#specs")));

  const urls = ["https://api.samsung.test/tvs", trigger.url, trigger.softFrom];
  const kept = [
    ["raw", page1],
    ["encoded", encodeURIComponent(page1)],
    ["quoted", `"${page1}"`],
    ["quotedEncoded", `"${encodeURIComponent(page1)}"`],
    ["specialCharsEncoded", encodeURIComponent("https://www.samsung.test/us/tvs/tv%2F4k/?q=a%26b#specs")],
    ["noSlash", "https://www.samsung.test/us/tvs/qled-4k?q=smart%20tv#specs"],
    ["relTail", "/us/tvs/qled-4k?q=smart%20tv#specs"],
    ["relPlus", "/us/tvs/qled-4k/?q=smart+tv#specs"],
    ["prefixSlash", "https://www.samsung.test/us/"],
    ["prefixNoSlash", "https://www.samsung.test/us/tvs"],
    ["relPrefix", "/us/"],
    ["mixedCase", "HTTPS://WWW.SAMSUNG.TEST/Us/Tvs/QLED-4K?Q=Smart+TV#SPECS"],
    ["plusVsPct20", "https://www.samsung.test/us/tvs/qled-4k/?q=smart+tv#specs"],
    ["softFrom", "https://www.samsung.test/us/store"],
    ["gotoStep", "https://www.samsung.test/us/tvs/compare/qled-4k"],
    ["gotoSelectorStep", "https://www.samsung.test/us/tvs/specs/qled-4k"],
  ] as const;
  const secrets = [
    ["extraQuery", "https://www.samsung.test/us/tvs/qled-4k/?q=smart%20tv&token=secret-token-123"],
    ["prefixExtraQuery", "https://www.samsung.test/us/tvs?token=secret-token-123"],
    ["extraFragment", "https://www.samsung.test/us/tvs/qled-4k/#secret-token-123"],
    ["prefixFragment", "https://www.samsung.test/us/#secret"],
    ["otherPath", "https://www.samsung.test/reset/secret-token-123"],
    ["subReset", "https://www.samsung.test/us/reset/secret-token-123"],
    ["relReset", "/reset/secret-token-123"],
    ["nonSegmentPrefix", "/u"],
    ["absNonSegmentPrefix", "https://www.samsung.test/u"],
    ["protoRel", "//evil.test/us/tvs/qled-4k"],
    ["protoRelEncoded", encodeURIComponent("//evil.test/us/tvs/qled-4k")],
    ["userinfo", "https://user:pass@www.samsung.test/us/tvs/qled-4k/"],
    ["otherOrigin", "https://evil.test/us/tvs/qled-4k/"],
    ["otherPort", "https://www.samsung.test:8443/us/tvs/qled-4k/"],
    ["httpScheme", "http://www.samsung.test/us/tvs/qled-4k/"],
    ["bareScalar", "qled-4k-secret-uuid-9876"],
  ] as const;

  const filtered = besideOrigins(
    {
      cookies: [...kept, ...secrets].map(([k, v]) => cookie(`c_${k}`, v)),
      values: Object.fromEntries([...kept, ...secrets].map(([k, v]) => [`v_${k}`, v])),
    },
    urls,
    pages,
  );
  assert.deepEqual(
    filtered.cookies.map((c) => c.name),
    secrets.map(([k]) => `c_${k}`),
  );
  assert.deepEqual(
    Object.keys(filtered.values),
    secrets.map(([k]) => `v_${k}`),
  );

  // Bare arg scalars and reset-link URLs remain credentials to scanSecrets
  const scalar = "qled-4k-secret-uuid-9876";
  const reset = "https://www.samsung.test/reset/secret-token-123";
  const op = {
    name: "get",
    request: {
      method: "GET",
      url: `https://api.samsung.test/tvs?id=${scalar}&r=${encodeURIComponent(reset)}`,
      headers: {},
    },
    slots: [],
    volatile: [],
    trigger: { url: "https://www.samsung.test/us/tvs/{id}/" },
    match: {},
    response: { format: "json" as const },
    params: [{ name: "id", type: "string" as const, required: true, example: scalar }],
    readOnly: true,
    minTier: 1 as const,
    learnedLoggedIn: false,
  };
  const live = credentialsOf(
    besideOrigins(
      {
        cookies: [
          cookie("_ba_last_url", encodeURIComponent(`https://www.samsung.test/us/tvs/${scalar}/`)),
          cookie("sid", scalar),
          cookie("rst", reset),
        ],
        values: {},
      },
      ["https://api.samsung.test/tvs", op.trigger.url],
      opPages(op),
    ),
  );
  assert.deepEqual(
    live.cookies.map((c) => c.name),
    ["sid", "rst"],
  );
  const found = scanSecrets(op, live).secrets;
  assert.ok(found.includes("$.request.url holds the live cookie sid"), JSON.stringify(found));
  assert.ok(found.includes("$.request.url holds the live cookie rst"), JSON.stringify(found));
  assert.equal(
    found.some((s) => s.includes("_ba_last_url")),
    false,
    JSON.stringify(found),
  );
});

test("the cookies an import put into Chrome are known as long as the hold a failed recovery sets (#399)", () => {
  fresh();
  const minute = 60_000;
  const t = Date.now();
  recordPushed("s", "print", t);
  const why = { session: "p", class: "auth" as const, reason: "sign-in" };
  // the recovery fails nine minutes after the login, and holds for ten
  assert.ok(holdRecovery("s", "op", why, t, t + 9 * minute));
  assert.equal(alreadyPushed("s", "print", t + 18 * minute), true);
  assert.equal(alreadyPushed("s", "other", t + 18 * minute), false);
  assert.equal(alreadyPushed("s", "print", t + 19 * minute + 1), false);

  // the record runs out while the recovery that went by it is still running
  recordPushed("late", "print", t);
  const began = t + 10 * minute - 1000;
  assert.ok(holdRecovery("late", "op", why, began, t + 10 * minute + 1000));
  assert.equal(alreadyPushed("late", "print", t + 12 * minute), true);
  // one that ran out before the call began says nothing about it
  recordPushed("old", "print", t);
  assert.ok(holdRecovery("old", "op", why, t + 11 * minute, t + 12 * minute));
  assert.equal(alreadyPushed("old", "print", t + 12 * minute), false);
});
