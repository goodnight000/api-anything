// maps-1, flights-5 and youtube-1 through a Claude Code agent, one side at a time: browser only or API Anything only.
// Usage: xvfb-run -a node bench/run-live.mjs --out <dir> [--trials 5] [--pilot]
//        node bench/run-live.mjs --out <dir> --summarise <results dir>
// Writes trials.jsonl and keys.jsonl to <dir>, and event logs to <dir>/raw. Run again, it goes on where it stopped.
// PLAYWRIGHT_MCP_CLI names an installed copy of the pinned @playwright/mcp's cli.js, so npx isn't timed.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ALLOW, grade, readKey, Walled } from "./live.mjs";
import { MODEL, PLAYWRIGHT_MCP, runTrial, TASKS, toolCalls } from "./run-agents.mjs";

const LIVE = ["flights-5", "maps-1", "youtube-1"];
const SIDES = ["browser", "api"];
const MAX_RUNS = 36;
// The load average counts low-priority work that gives way, so what decides is what a process of ours gets.
const MIN_SHARE = 0.8;
/** The share of one core a busy process gets now, over half a second. */
const cpuShare = () => {
  const cpu = process.cpuUsage();
  const start = performance.now();
  while (performance.now() - start < 500);
  const { user, system } = process.cpuUsage(cpu);
  return (user + system) / 1000 / (performance.now() - start);
};
// Google walls a machine after about 50 automated requests in a short time
const FLIGHTS_GAP_MS = 60_000;
const WALL_PAUSE_MS = 15 * 60_000;
// API Anything's own notes on a site mention the wall, so each side is matched by what only a walled call says
const WALL = { browser: /google\.com\/sorry\/|detected unusual traffic/i, api: /"class":\s*"rate"/ };

const { values: v } = parseArgs({
  options: {
    out: { type: "string" },
    trials: { type: "string", default: "5" },
    pilot: { type: "boolean", default: false },
    summarise: { type: "string" },
  },
});
if (!v.out) throw new Error("--out is required");
const out = resolve(v.out);
const repo = resolve(import.meta.dirname, "..");
const read = (name) =>
  existsSync(join(out, name))
    ? readFileSync(join(out, name), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const write = (name, row) => appendFileSync(join(out, name), `${JSON.stringify(row)}\n`);
const now = () => new Date().toISOString();
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();

async function run() {
  mkdirSync(join(out, "raw"), { recursive: true });
  const phase = v.pilot ? "pilot" : "counted";
  const commit = git("rev-parse", "HEAD");
  if (!v.pilot && git("status", "--porcelain", "--untracked-files=no", "--", "bench", "src", "sites", "package.json"))
    throw new Error("Commit the harness before the counted trials");
  // only what a signed-in user's own shell has: nothing of the agent that started this script
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CLAUDE|T3|STEED|API_ANYTHING|FORCE_COLOR)/.test(k)),
  );
  const walls = {};
  let flightsFreeAt = 0;

  const wait = async (ms, why) => {
    if (ms <= 0) return;
    console.error(`${now()} waiting ${Math.round(ms / 1000)} s: ${why}`);
    await sleep(ms);
  };
  const walled = (task, where) => {
    walls[task] = { count: (walls[task]?.count ?? 0) + 1, until: Date.now() + WALL_PAUSE_MS };
    write("walls.jsonl", { at: now(), phase, task, where });
  };
  const ready = async (task) => {
    if ((walls[task]?.count ?? 0) > 1) return false;
    if (walls[task]) await wait(walls[task].until - Date.now(), `${task} was walled`);
    if (task === "flights-5") await wait(flightsFreeAt - Date.now(), "Google Flights gap");
    return true;
  };

  const key = async (task, round) => {
    if (!(await ready(task))) return;
    try {
      write("keys.jsonl", { phase, round, ...(await readKey(task)) });
    } catch (e) {
      write("keys.jsonl", { phase, round, task, startedAt: now(), error: String(e) });
      if (e instanceof Walled) walled(task, "key");
    }
    if (task === "flights-5") flightsFreeAt = Date.now() + FLIGHTS_GAP_MS;
  };

  const trial = async (task, side, round) => {
    if (read("trials.jsonl").some((t) => t.phase === phase && t.task === task && t.side === side && t.round === round))
      return;
    if (!(await ready(task))) {
      write("skipped.jsonl", { at: now(), phase, task, side, round, why: "walled twice" });
      return;
    }
    let loadWaitMs = 0;
    let share = cpuShare();
    for (; share < MIN_SHARE && loadWaitMs < 10 * 60_000; loadWaitMs += 15_000, share = cpuShare()) await sleep(15_000);
    const load = loadavg().map((x) => Math.round(x * 10) / 10);
    const runs = read("runs.jsonl").length;
    if (runs >= MAX_RUNS) throw new Error(`${MAX_RUNS} claude runs already started`);
    const at = now();
    write("runs.jsonl", { at, phase, task, side, round });
    const log = join(out, "raw", `${phase}-${task}-${side}-${round}-${at.replace(/[:.]/g, "-")}.jsonl`);
    const events = [];
    const r = await runTrial(task, side, {
      log,
      env,
      headed: true,
      budget: 5,
      timeoutMs: 10 * 60_000,
      onEvent: (ev) => events.push(ev),
    });
    if (task === "flights-5") flightsFreeAt = Date.now() + FLIGHTS_GAP_MS;
    const calls = toolCalls(events);
    const init = events.find((e) => e.type === "system" && e.subtype === "init");
    const u = r.result?.usage ?? {};
    const sawWall = calls.some((c) => WALL[side].test(c.text ?? ""));
    const row = {
      phase,
      round,
      task,
      side,
      at,
      commit,
      load,
      cpuShare: Math.round(share * 100) / 100,
      loadWaitMs,
      code: r.code,
      stopped: r.stopped,
      isError: r.result?.is_error,
      subtype: r.result?.subtype,
      apiError: r.result?.api_error,
      wallMs: r.wallMs,
      turns: r.result?.num_turns,
      toolCalls: calls.length,
      toolErrors: calls.filter((c) => c.isError).length,
      tools: calls.map((c) => c.tool),
      toolChars: calls.reduce((n, c) => n + c.resultChars, 0),
      inputTokens: u.input_tokens,
      cacheWriteTokens: u.cache_creation_input_tokens,
      cacheReadTokens: u.cache_read_input_tokens,
      outputTokens: u.output_tokens,
      costUsd: r.result?.total_cost_usd,
      models: Object.keys(r.result?.modelUsage ?? {}),
      claudeCode: init?.claude_code_version,
      mcp: init?.mcp_servers,
      sawWall,
      answer: r.result?.result,
    };
    // a sign-in or usage limit is the CLI's failure, not a side's: it is no trial, and nothing after it would be one
    const refused = row.isError && /not logged in|usage limit|\/login/i.test(row.answer ?? "");
    if (row.apiError || refused || (!r.result && !r.stopped)) {
      write("aborted.jsonl", row);
      throw new Error(`The claude CLI failed: ${row.answer ?? row.apiError ?? r.error ?? r.code}`);
    }
    write("trials.jsonl", row);
    console.error(`${at} ${phase} ${round} ${task} ${side} ${Math.round(r.wallMs / 100) / 10} s, load ${load[0]}`);
    if (sawWall) walled(task, side);
  };

  for (let round = 1; round <= (v.pilot ? 1 : Number(v.trials)); round++) {
    const sides = round % 2 ? SIDES : SIDES.toReversed();
    for (const [i, side] of sides.entries()) {
      // one flights key between the round's two flights trials, a page key after each of the others
      if (i === 1) await key("flights-5", round);
      for (const task of LIVE) {
        await trial(task, side, round);
        if (task !== "flights-5") await key(task, round);
      }
    }
  }
}

const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const spread = (xs) => {
  const s = xs.filter(Number.isFinite);
  return { median: median(s), min: s.length ? Math.min(...s) : null, max: s.length ? Math.max(...s) : null };
};

function summarise(dir) {
  const counted = (row) => row.phase === "counted";
  const keys = read("keys.jsonl").filter((k) => counted(k) && k.rows);
  const trials = read("trials.jsonl")
    .filter(counted)
    .map((t) => {
      const end = Date.parse(t.at) + t.wallMs;
      // the last key read before the answer and the first one after it
      const mine = keys.filter((k) => k.task === t.task);
      const around = [
        mine.filter((k) => Date.parse(k.endedAt) <= end).at(-1),
        mine.find((k) => Date.parse(k.endedAt) > end),
      ].filter(Boolean);
      const failed = t.code !== 0 || t.isError || t.stopped;
      const { correct, why, onlyJson } = failed
        ? { correct: false, why: `no answer: ${t.stopped ?? t.subtype ?? t.code}` }
        : grade(t.task, t.answer, around);
      return { ...t, correct, why, onlyJson, keys: around.map((k) => k.endedAt) };
    });
  const table = [];
  for (const task of ["maps-1", "flights-5", "youtube-1"])
    for (const side of SIDES) {
      const ts = trials.filter((t) => t.task === task && t.side === side);
      const of = (field) => spread(ts.map((t) => t[field]));
      table.push({
        task,
        side,
        trials: ts.length,
        correct: ts.filter((t) => t.correct).length,
        ungraded: ts.filter((t) => t.correct === null).length,
        seconds: spread(ts.map((t) => t.wallMs / 1000)),
        turns: of("turns"),
        toolCalls: of("toolCalls"),
        inputTokens: of("inputTokens"),
        cacheWriteTokens: of("cacheWriteTokens"),
        cacheReadTokens: of("cacheReadTokens"),
        outputTokens: of("outputTokens"),
        costUsd: of("costUsd"),
      });
    }
  const first = trials[0];
  const environment = {
    cpu: `${cpus()[0].model}, ${cpus().length} threads`,
    memoryGb: Math.round(totalmem() / 2 ** 30),
    os: `Linux ${release()}`,
    node: process.version,
    chrome: execFileSync("google-chrome", ["--version"], { encoding: "utf8" }).trim(),
    claudeCode: first?.claudeCode,
    model: MODEL,
    playwrightMcp: PLAYWRIGHT_MCP,
    apiAnything: JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version,
    commit: first?.commit,
  };
  mkdirSync(dir, { recursive: true });
  const save = (name, data) => writeFileSync(join(dir, name), `${JSON.stringify(data, null, 2)}\n`);
  const prompts = Object.fromEntries(LIVE.map((t) => [t, TASKS[t]]));
  save("summary.json", { environment, allowances: ALLOW, prompts, table });
  save("trials.json", trials);
  const lines = read("keys.jsonl").filter(counted);
  writeFileSync(join(dir, "keys.jsonl"), lines.map((k) => `${JSON.stringify(k)}\n`).join(""));
  save("events.json", { walls: read("walls.jsonl"), skipped: read("skipped.jsonl"), claudeRuns: read("runs.jsonl") });
  const n = (x) => (x === null ? "-" : Math.round(x).toLocaleString("en-US"));
  const s = (x) => (x === null ? "-" : x.toFixed(1));
  const rows = table.map(
    (r) =>
      `| ${r.task} | ${r.side === "api" ? "API Anything" : "browser"} | ${r.correct}/${r.trials} | ` +
      `${s(r.seconds.median)} s (${s(r.seconds.min)}–${s(r.seconds.max)}) | ${n(r.turns.median)} | ${n(r.toolCalls.median)} | ` +
      `${n(r.inputTokens.median)} | ${n(r.cacheWriteTokens.median)} | ${n(r.cacheReadTokens.median)} | ${n(r.outputTokens.median)} | ` +
      `${r.costUsd.median === null ? "-" : `$${r.costUsd.median.toFixed(3)}`} |`,
  );
  writeFileSync(
    join(dir, "table.md"),
    `| task | side | correct | time, median (range) | turns | tool calls | input, not cached | cache write | cache read | output | cost |\n|---|---|---|---|---|---|---|---|---|---|---|\n${rows.join("\n")}\n`,
  );
  console.log(readFileSync(join(dir, "table.md"), "utf8"));
  for (const t of trials) console.log(t.phase, t.round, t.task, t.side, t.correct, t.why);
}

if (v.summarise) summarise(resolve(v.summarise));
else await run();
