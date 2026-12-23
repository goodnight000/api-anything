/** `sessions` and the sign-in problems `status` and `site_status` report: names and times, never a value. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { call } from "../src/execute.js";
import { createServer } from "../src/mcp.js";
import { type KeyStore, setKeyStore } from "../src/seal.js";
import { loadSession, type Session, saveSession } from "../src/session.js";
import { sessionProblems, sessions } from "../src/sessions.js";
import { parseSite } from "../src/spec.js";
import { status } from "../src/status.js";
import { saveSite } from "../src/store.js";
import type { StoredCookie } from "../src/types.js";
import { type Fixture, startFixture } from "./fixture/server.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DAY = 24 * 60 * 60_000;
const NOW = Date.now();
const SECRET = "s3cr3t-value-that-is-never-shown";
const kept = { key: process.env.API_ANYTHING_KEY, home: process.env.API_ANYTHING_HOME };

let fx: Fixture;
let home: string;
before(async () => (fx = await startFixture()));
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "aa-sessions-"));
  process.env.API_ANYTHING_HOME = home;
  delete process.env.API_ANYTHING_KEY;
  setKeyStore(undefined);
});
after(async () => {
  await fx.close();
  setKeyStore(undefined);
  for (const [name, value] of [
    ["API_ANYTHING_KEY", kept.key],
    ["API_ANYTHING_HOME", kept.home],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

/** A cookie that ends `days` from now; none: it says no end. */
const cookie = (name: string, days?: number): StoredCookie => ({
  name,
  value: `${name}-${SECRET}`,
  domain: ".demo.example.com",
  path: "/",
  expires: days === undefined ? -1 : (NOW + days * DAY) / 1000,
  httpOnly: true,
  secure: true,
});

function site(name: string, o: { needs?: boolean; pins?: string[] } = {}): void {
  saveSite(
    parseSite({
      name,
      baseUrl: "https://demo.example.com",
      ...(o.pins ? { loginCookies: o.pins } : {}),
      operations: [
        {
          name: "inbox",
          readOnly: true,
          request: { method: "GET", url: "https://demo.example.com/api/inbox" },
          slots: [],
          params: [],
          trigger: { url: "https://demo.example.com/inbox" },
          ...(o.needs === false ? {} : { learnedLoggedIn: true }),
        },
      ],
    }),
  );
}
const store = (name: string, cookies: StoredCookie[], more: Partial<Session> = {}) =>
  saveSession(name, {
    cookies,
    values: { "session:token": `tok-${SECRET}` },
    pages: [`https://demo.example.com/inbox?key=${SECRET}`],
    ...more,
  });
const one = (name: string) => sessions(name, NOW)[0]!;
const iso = (days: number) => new Date(((NOW + days * DAY) / 1000) * 1000).toISOString();
const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((done) =>
    execFile(
      process.execPath,
      ["--import", "tsx", join(ROOT, "src", "cli.ts"), ...args],
      { cwd: ROOT, env: { ...process.env, API_ANYTHING_HOME: home, ...env } },
      (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );

test("each session says where it came from, its sign-in cookies' names, and when the earliest ends", () => {
  site("good");
  store("good", [cookie("sid", 40), cookie("auth_token", 30), cookie("_ga", 1), cookie("theme")], {
    source: "chrome:Profile 1",
  });
  const { updatedAt, ...e } = one("good");
  assert.ok(Math.abs(Date.parse(updatedAt!) - Date.now()) < 60_000);
  assert.equal(e.profile?.toLowerCase(), "chrome/profile 1");
  assert.deepEqual(
    { ...e, profile: undefined },
    {
      site: "good",
      loggedIn: true,
      source: "chrome:Profile 1",
      profile: undefined,
      signInCookies: ["auth_token", "sid"],
      expiresAt: iso(30),
    },
  );

  // one that says no end has none, and a date no clock holds is none either
  store("window", [cookie("sid"), { ...cookie("auth_token"), expires: 1e18 }], { source: "window" });
  const w = one("window");
  assert.deepEqual(
    [w.loggedIn, w.source, w.expiresAt, w.problem, w.next],
    [true, "window", undefined, undefined, undefined],
  );
  assert.deepEqual(
    sessions(undefined, NOW).map((x) => x.site),
    ["good", "window"],
  );
});

test("an expired sign-in, one that ends within 3 days, and none at all", () => {
  site("late");
  store("late", [cookie("sid", -2), cookie("theme", 90)], { source: "window" });
  const late = one("late");
  assert.deepEqual([late.loggedIn, late.problem, late.expiresAt], [false, "session_expired", iso(-2)]);
  assert.deepEqual(late.signInCookies, ["sid"]);
  assert.match(late.next!, /^ask the user to run api-anything login late --window/);

  site("soon");
  store("soon", [cookie("sid", 2.9), cookie("auth_token", 300)], { source: "chrome:Work" });
  const soon = one("soon");
  assert.deepEqual([soon.loggedIn, soon.problem, soon.expiresAt], [true, "session_expiring", iso(2.9)]);
  assert.match(soon.next!, /^to renew it before it ends, ask the user to sign in .* api-anything login soon$/);
  store("soon", [cookie("sid", 3.1)], { source: "chrome:Work" });
  assert.equal(one("soon").problem, undefined);

  // what every visitor gets is no sign-in, whatever its name, and its end is no news
  site("guest", { needs: false });
  store("guest", [cookie("app_session", -1), cookie("_ga", 1)], { guestCookies: ["app_session"] });
  const { updatedAt: _u, ...guest } = one("guest");
  assert.deepEqual(guest, { site: "guest", loggedIn: false, signInCookies: [] });

  // a call's save dropped the expired cookie: the login on record is all that says there was one
  site("gone");
  store("gone", [cookie("theme", 90)], { source: "file" });
  const gone = one("gone");
  assert.deepEqual([gone.problem, gone.expiresAt], ["session_expired", undefined]);
  assert.match(gone.next!, /export the site's cookies again/);

  // a pinned name decides alone, and all of them must be live
  site("pinned", { pins: ["a1", "b1"] });
  store("pinned", [cookie("a1", 30), cookie("b1", -1), cookie("sid", 1)], { source: "window" });
  const pinned = one("pinned");
  assert.deepEqual([pinned.loggedIn, pinned.problem, pinned.expiresAt], [false, "session_expired", iso(-1)]);
  assert.deepEqual([pinned.signInCookies, pinned.missing], [["a1", "b1"], ["b1"]]);
  store("pinned", [cookie("a1", 30)], { source: "window" });
  assert.match(sessionProblems("pinned", NOW)[0]!.detail, /holds no live b1 cookie/);
});

test("status and site_status report it for a site whose operations need a sign-in, and only then", async () => {
  site("late");
  store("late", [cookie("sid", -2)], { source: "chrome:Work" });
  site("soon");
  store("soon", [cookie("sid", 1)], { source: "window" });
  site("open", { needs: false });
  store("open", [cookie("sid", -2)], { source: "window" });
  site("fine");
  store("fine", [cookie("sid", 30)], { source: "window" });
  store("nospec.example", [cookie("sid", -2)], { source: "window" });

  const said = (name?: string) => status(name, NOW).problems.filter((p) => /^session_/.test(p.problem));
  assert.deepEqual(
    said().map((p) => [p.site, p.problem]),
    [
      ["late", "session_expired"],
      ["soon", "session_expiring"],
    ],
  );
  assert.equal(said()[0]!.detail, `the stored sign-in (sid) expired at ${iso(-2)}`);
  assert.equal(said()[1]!.detail, `the stored sign-in (sid) ends at ${iso(1)}`);
  assert.deepEqual(said("late"), said().slice(0, 1));
  assert.deepEqual(said("fine"), []);

  const client = new Client({ name: "probe", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  await client.connect(b);
  try {
    const r = await client.callTool({ name: "site_status", arguments: {} });
    const text = (r.content as { text: string }[])[0]!.text;
    const problems = (JSON.parse(text).problems as { site: string; problem: string; next: string }[]).filter((p) =>
      p.problem.startsWith("session_"),
    );
    assert.deepEqual(
      problems.map((p) => p.site),
      ["late", "soon"],
    );
    // the step in MCP terms: the login tool, by import and by window
    assert.match(problems[0]!.next, /the login tool \{"site":"late"\}/);
    assert.match(problems[1]!.next, /the login tool \{"site":"soon","mode":"window"\}/);
    assert.doesNotMatch(text, new RegExp(SECRET));
    assert.ok(!(await client.listTools()).tools.some((t) => /session/.test(t.name)), "no tool was added");
  } finally {
    await client.close();
  }
});

test("nothing is sent or written, and no value or address query is printed", async () => {
  // a real session of the fixture's: the cookies a call was given and the token its page holds
  saveSite(
    parseSite({
      name: "fixture",
      baseUrl: fx.url,
      operations: [
        {
          name: "user",
          readOnly: true,
          learnedLoggedIn: true,
          request: { method: "GET", url: `${fx.url}/api/spa/user?name=ann` },
          slots: [],
          params: [],
          trigger: { url: `${fx.url}/spa/ann` },
        },
      ],
    }),
  );
  const token = fx.mintSession();
  saveSession("fixture", {
    cookies: [
      { ...cookie("sid", -1), value: token, domain: "127.0.0.1", secure: false },
      { ...cookie("user_session", 1), value: `live-${token}`, domain: "127.0.0.1", secure: false },
    ],
    values: { csrf: `csrf-${token}` },
    valueHosts: { csrf: "127.0.0.1" },
    source: "chrome:Work",
    pages: [`${fx.url}/spa/ann?token=${token}`],
  });
  assert.equal((await call("fixture", "user", {}, { maxTier: 1, minIntervalMs: 0 })).ok, true);
  site("late");
  store("late", [cookie("sid", -2)], { source: "window" });

  const tree = () =>
    readdirSync(home, { recursive: true, encoding: "utf8" })
      .sort()
      .map((f) => [
        f,
        statSync(join(home, f)).mtimeMs,
        statSync(join(home, f)).isFile() && readFileSync(join(home, f), "utf8"),
      ]);
  const was = tree();
  const sent = fx.calls.length;
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("a request was sent");
  let text: string;
  try {
    text = JSON.stringify([sessions(), sessions("late"), sessionProblems()]);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(tree(), was);
  assert.equal(fx.calls.length, sent);
  const cli = await run(["sessions"]);
  assert.equal(cli.code, 0, cli.stdout);
  assert.deepEqual(
    JSON.parse(cli.stdout).sessions.map((s: { site: string }) => s.site),
    ["fixture", "late"],
  );
  const shown = [text, cli.stdout, cli.stderr, (await run(["status"])).stdout].join("\n");
  const s = loadSession("fixture");
  for (const secret of [token, SECRET, ...s.cookies.map((c) => c.value), ...Object.values(s.values), "?token="])
    assert.ok(!shown.includes(secret), `${secret} is in the output`);
});

test("sessions takes a site as login does, and never repeats an address it was given", async () => {
  site("late");
  store("late", [cookie("sid", -2)], { source: "window" });
  store("other.example", [cookie("sid", 9)], { source: "window" });
  assert.equal(sessions("LATE")[0]?.site, "late");
  assert.equal(sessions("https://demo.example.com/inbox?key=1")[0]?.site, "late");
  assert.equal(sessions("https://www.other.example/")[0]?.site, "other.example");
  assert.deepEqual(sessions("nosuch"), []);
  const none = await run(["sessions", `https://unknown.example/?key=${SECRET}`]);
  assert.equal(none.code, 1);
  assert.match(JSON.parse(none.stdout).error, /no stored session/);
  assert.doesNotMatch(none.stdout + none.stderr, new RegExp(SECRET));
});

test("a session file that cannot be opened is one entry with its reason", async () => {
  let key: Buffer | undefined;
  const keys: KeyStore = {
    name: "secret-tool",
    get: () => key,
    put: (k) => {
      key = k;
    },
  };
  setKeyStore(keys);
  site("late");
  store("late", [cookie("sid", -2)], { source: "window" });
  // this machine has no key store: the sealed file stays shut, and a plaintext one still opens
  setKeyStore(null);
  const plain = { cookies: [cookie("sid", 9)], values: {}, source: "window" };
  writeFileSync(join(home, "sessions", "plain.json"), JSON.stringify(plain));
  writeFileSync(join(home, "sessions", "torn.json"), `{"cookies":[{"value":"${SECRET}`);
  writeFileSync(join(home, "sessions", "odd.json"), '{"cookies":[null]}');
  const all = sessions(undefined, NOW);
  assert.deepEqual(
    all.map((s) => [s.site, s.loggedIn, !!s.error, !!s.next]),
    [
      ["late", undefined, true, true],
      ["odd", undefined, true, true],
      ["plain", true, false, false],
      ["torn", undefined, true, true],
    ],
  );
  assert.match(all[0]!.error!, /secret-tool key, which is not available here/);
  assert.match(all[3]!.error!, /torn\.json is corrupt/);
  assert.doesNotMatch(JSON.stringify(all), new RegExp(SECRET));
  assert.deepEqual(sessionProblems(undefined, NOW), []);

  const copy = mkdtempSync(join(tmpdir(), "aa-sessions-copy-"));
  cpSync(home, copy, { recursive: true });
  const cli = await run(["sessions"], { API_ANYTHING_HOME: copy });
  assert.equal(cli.code, 0, cli.stdout);
  assert.equal(JSON.parse(cli.stdout).sessions.length, 4);
  rmSync(copy, { recursive: true, force: true });
});

test("a home with no session lists none", () => {
  assert.deepEqual(sessions(), []);
  mkdirSync(join(home, "sessions"));
  writeFileSync(join(home, "sessions", "not a name.json"), "{}");
  assert.deepEqual(sessions(), []);
});
