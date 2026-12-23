/** The first few signed-out reads of a site go at once; the rate over time, and every other send, stay paced. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
  const waits = (n: number, burst: boolean, site = "s") =>
    Array.from({ length: n }, () => reserveSend(site, 1000, T, undefined, burst) - T);

  test("a burst goes at once, then one per interval, so the rate over time does not change", () => {
    const w = waits(25, true);
    assert.deepEqual(w.slice(0, BURST - 1), Array(BURST - 1).fill(0));
    // 25 sends owe 24 intervals of 0.7 to 1.3 s, less the burst's head start
    assert.ok(w[24]! > 24 * 700 - BURST * 1000 && w[24]! < 24 * 1300, `the 25th waits ${w[24]} ms`);
    for (let i = BURST + 1; i < 25; i++)
      assert.ok(w[i]! - w[i - 1]! >= 700 - 1, `send ${i} comes ${w[i]! - w[i - 1]!} ms after`);
  });

  test("without burst, each send still waits for the one before", () => {
    const w = waits(4, false);
    assert.equal(w[0], 0);
    for (let i = 1; i < 4; i++) assert.ok(w[i]! - w[i - 1]! >= 700 && w[i]! - w[i - 1]! <= 1300);
  });

  test("a strict send after a burst waits one gap, not the burst's debt; strict sends use the burst up", () => {
    waits(BURST - 1, true);
    const strict = reserveSend("s", 1000, T, undefined, false) - T;
    assert.ok(strict >= 700 && strict <= 1300, `${strict} ms`);
    waits(8, false, "t");
    assert.ok(reserveSend("t", 1000, T, undefined, true) - T > 700, "eight strict sends left no burst");
  });

  test("each site has its own burst, and an idle one gets it back", () => {
    waits(10, true);
    assert.equal(reserveSend("other", 1000, T, undefined, true), T);
    assert.equal(reserveSend("s", 1000, T + 60_000, undefined, true), T + 60_000);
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

  /** when each of `n` calls in a row was sent, from the first */
  async function sent(n: number, name: string, opts: CallOptions = {}): Promise<number[]> {
    const at: number[] = [];
    const fetchImpl = (async () => {
      at.push(performance.now());
      return new Response('{"a":1}', { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    for (let i = 0; i < n; i++) {
      const r = await call("burst", name, {}, { fetchImpl, maxTier: 1, allowWrites: true, again: true, ...opts });
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    return at.map((t) => t - at[0]!);
  }
  const site = () =>
    saveSite({
      name: "burst",
      baseUrl: "https://burst.example",
      loginCookies: ["sid"],
      operations: [op("read", true), op("write", false)],
    });
  const quick = 600; // under one shortest gap (0.7 s): nothing waited

  test("a signed-out read does, with a guest's cookies too", async () => {
    site();
    saveSession("burst", { cookies: [cookie("visitor", "abcdefgh12345678")], values: {} });
    const at = await sent(4, "read");
    assert.ok(at[3]! < quick, `the fourth went after ${at[3]} ms`);
  });

  for (const [why, name, opts, session] of [
    ["a write", "write", {}, undefined],
    ["a read with a sign-in cookie", "read", {}, { cookies: [cookie("sid", "abcdefgh12345678")], values: {} }],
    ["a read of a session a login made", "read", {}, { cookies: [cookie("x", "1")], values: {}, source: "window" }],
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
