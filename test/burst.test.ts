/** The first few signed-out reads of a site go at once; the rate over time, and every other send, stay paced. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { type CallOptions, call } from "../src/execute.js";
import { saveSession } from "../src/session.js";
import type { Operation } from "../src/spec.js";
import { BURST, reserveSend, saveSite } from "../src/store.js";

const root = mkdtempSync(join(tmpdir(), "api-anything-burst-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
beforeEach(() => {
  process.env.API_ANYTHING_HOME = mkdtempSync(join(root, "home-"));
  process.env.API_ANYTHING_LOCAL_ONLY = "1";
  delete process.env.API_ANYTHING_PACE;
});

describe("reserveSend", () => {
  const T = 1_800_000_000_000;
  const waits = (n: number, burst: number, site = "s") =>
    Array.from({ length: n }, () => reserveSend(site, 1000, T, undefined, burst) - T);

  for (const [jitter, random] of [
    ["the shortest gaps", 0],
    ["the longest gaps", 0.9999],
    ["any gaps", undefined],
  ] as const)
    test(`${BURST} go at once, then one per interval, so the rate over time does not change: ${jitter}`, (t) => {
      if (random !== undefined) t.mock.method(Math, "random", () => random);
      const w = waits(BURST + 20, BURST);
      assert.deepEqual(w.slice(0, BURST), Array(BURST).fill(0));
      for (let i = BURST; i < BURST + 20; i++)
        assert.ok(
          w[i]! - w[i - 1]! >= 699 && w[i]! - w[i - 1]! <= 1301,
          `send ${i} comes ${w[i]! - w[i - 1]!} ms after`,
        );
    });

  test("no two sends are closer than the interval, whatever the jitter: a site's published limit is a limit", (t) => {
    t.mock.method(Math, "random", () => 0);
    const strict = waits(5, 0);
    for (let i = 1; i < 5; i++) assert.ok(strict[i]! - strict[i - 1]! >= 1000);
    // three a second: the fourth is a second after the first
    assert.ok(waits(4, 3, "three")[3]! >= 1000);
  });

  test("a burst never moves a slot another send reserved back, an older version's included", () => {
    const strict = () => reserveSend("s", 1000, T, undefined, 0) - T;
    assert.equal(strict(), 0);
    const second = strict();
    assert.equal(reserveSend("s", 1000, T, undefined, BURST), T);
    assert.ok(strict() >= second + 700, "the third strict send waits for the second");
    writeFileSync(join(process.env.API_ANYTHING_HOME!, "pace.json"), JSON.stringify({ old: T + 9000 }));
    assert.equal(reserveSend("old", 1000, T, undefined, BURST), T);
    assert.equal(reserveSend("old", 1000, T, undefined, 0), T + 9000);
  });

  test("without burst, each send still waits for the one before", () => {
    const w = waits(4, 0);
    assert.equal(w[0], 0);
    for (let i = 1; i < 4; i++) assert.ok(w[i]! - w[i - 1]! >= 700 && w[i]! - w[i - 1]! <= 1300);
  });

  test("a strict send after a burst waits one gap, not the burst's debt; strict sends use the burst up", () => {
    waits(BURST - 1, BURST);
    const strict = reserveSend("s", 1000, T, undefined, 0) - T;
    assert.ok(strict >= 700 && strict <= 1300, `${strict} ms`);
    waits(BURST + 3, 0, "t");
    assert.ok(
      reserveSend("t", 1000, T, undefined, BURST) - T > 700,
      "more strict sends than a burst holds left no burst",
    );
  });

  test("each site has its own burst, and an idle one gets it back", () => {
    waits(BURST * 2, BURST);
    assert.equal(reserveSend("other", 1000, T, undefined, BURST), T);
    assert.equal(reserveSend("s", 1000, T + 60_000, undefined, BURST), T + 60_000);
  });
});

describe("which calls burst", () => {
  const op = (name: string, readOnly: boolean): Operation =>
    ({
      name,
      readOnly,
      params: [],
      slots: [],
      volatile: [],
      minTier: 1,
      learnedLoggedIn: false,
      request: { method: readOnly ? "GET" : "POST", url: `https://burst.example/${name}`, headers: {} },
      trigger: { url: "https://burst.example/" },
      match: { method: readOnly ? "GET" : "POST", host: "burst.example", path: `/${name}` },
      response: { format: "json" },
    }) as Operation;
  const cookie = (name: string, value: string) => ({
    name,
    value,
    domain: "burst.example",
    path: "/",
    expires: -1,
    secure: true,
    httpOnly: true,
  });

  /**
   * When each of `n` calls in a row was sent, from before the first call: its slot is no sooner, and a slow
   * machine can hold up the first request after its slot, so the gap between two arrivals says nothing.
   */
  async function sent(n: number, name: string, opts: CallOptions = {}): Promise<number[]> {
    const at: number[] = [];
    const began = performance.now();
    const fetchImpl = (async () => {
      at.push(performance.now());
      return new Response('{"a":1}', { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    for (let i = 0; i < n; i++) {
      const r = await call("burst", name, {}, { fetchImpl, maxTier: 1, allowWrites: true, again: true, ...opts });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    return at.map((t) => t - began);
  }
  const site = () =>
    saveSite({
      name: "burst",
      baseUrl: "https://burst.example",
      loginCookies: ["sid"],
      operations: [
        op("read", true),
        op("write", false),
        { ...op("mine", true), learnedLoggedIn: true },
        { ...op("bearer", true), slots: [{ ref: "session:authorization", at: ["header:authorization"] }] },
      ],
    });
  const quick = 600; // under one shortest gap (0.7 s): nothing waited

  test("a signed-out read does, with a guest's cookies too", async () => {
    site();
    saveSession("burst", { cookies: [cookie("visitor", "abcdefgh12345678")], values: {} });
    const at = await sent(4, "read");
    assert.ok(at[3]! - at[0]! < quick, `the fourth went ${at[3]! - at[0]!} ms after the first`);
  });

  for (const [why, name, opts, session] of [
    ["a write", "write", {}, undefined],
    ["a read with a sign-in cookie", "read", {}, { cookies: [cookie("sid", "abcdefgh12345678")], values: {} }],
    ["a read of a session a login made", "read", {}, { cookies: [cookie("x", "1")], values: {}, source: "window" }],
    ["a read learned signed in", "mine", {}, undefined],
    [
      "a read that carries a stored token",
      "bearer",
      {},
      { cookies: [], values: { authorization: "Bearer abcdefgh12345678" } },
    ],
    ["a read whose caller set the interval", "read", { minIntervalMs: 300 }, undefined],
  ] as const)
    test(`${why} does not`, async () => {
      site();
      if (session) saveSession("burst", { ...session, cookies: [...session.cookies] });
      const at = await sent(2, name, opts);
      const least = "minIntervalMs" in opts ? 210 : 700;
      assert.ok(at[1]! >= least - 5, `the second went after ${at[1]} ms`);
    });

  test("a read of a site with a budget does not", async () => {
    process.env.API_ANYTHING_PACE = "burst:perHour=50";
    site();
    const at = await sent(2, "read");
    assert.ok(at[1]! >= 700 - 5, `the second went after ${at[1]} ms`);
  });
});
