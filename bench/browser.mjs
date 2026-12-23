// What browser-tier calls cost the machine: CPU seconds and peak memory of the whole process tree, Chrome's
// own processes included, which a timer inside Node cannot see. Linux only: each scenario runs in a cgroup of
// its own (systemd-run --user). The site is a localhost server; nothing leaves the machine. Build first.
//
//   node bench/browser.mjs [--repo .] [--rounds 1] [--only tier2-spaced] [--out file.json]
//
// The scenarios run side by side, each on a fresh home, so a round takes about 35 s.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const self = fileURLToPath(import.meta.url);
const run = promisify(execFile);

/** calls, the pause between them, and how long the process stays afterwards */
const SCENARIOS = {
  "tier2-once": { op: "fetched", calls: 1, gapMs: 0, stayMs: 0 },
  "tier2-spaced": { op: "fetched", calls: 5, gapMs: 5000, stayMs: 0 },
  "tier3-spaced": { op: "triggered", calls: 5, gapMs: 5000, stayMs: 0 },
  "tier2-then-idle": { op: "fetched", calls: 1, gapMs: 0, stayMs: 20_000 },
};

// An agent's page: it keeps a timer and an animation going for as long as it is open.
const PAGE = `<!doctype html><title>bench</title><div id="app"></div><script>
const q = new URLSearchParams(location.search).get("q") ?? "root";
fetch("/api/item?q=" + encodeURIComponent(q)).then((r) => r.json()).then((d) => (app.textContent = d.q));
setInterval(() => { for (let i = 0; i < 2e5; i++) Math.sqrt(i); app.dataset.n = Date.now(); }, 50);
(function spin() { app.style.transform = "rotate(" + (Date.now() % 360) + "deg)"; requestAnimationFrame(spin); })();
</script>`;

const spec = (origin) => {
  const op = (name, minTier) => ({
    name,
    readOnly: true,
    minTier,
    params: [{ name: "q", example: "blue" }],
    request: { method: "GET", url: `${origin}/api/item?q=blue`, headers: {} },
    slots: [{ param: "q", at: ["query:q"] }],
    volatile: [],
    match: { method: "GET", host: new URL(origin).hostname, path: "/api/item" },
    trigger: { url: `${origin}/page?q={q}` },
    response: { format: "json" },
  });
  return { name: "bench", baseUrl: origin, operations: [op("fetched", 2), op("triggered", 3)] };
};

/** One scenario, in this process: the part whose cost is measured. */
async function child(repo, name) {
  const { op, calls, gapMs, stayMs } = SCENARIOS[name];
  const { call, closeBrowser } = await import(pathToFileURL(join(repo, "dist/index.js")).href);
  // as the MCP server and `serve` do (a revision from before they did has nothing to call)
  (await import(pathToFileURL(join(repo, "dist/browser.js")).href)).keepBrowserWarm?.();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ms = [];
  for (let i = 0; i < calls; i++) {
    if (i) await sleep(gapMs);
    const t = performance.now();
    const r = await call("bench", op, { q: `item${i}` }, { minIntervalMs: 0 });
    ms.push(Math.round(performance.now() - t));
    assert.equal(r.ok, true, `${name}: ${r.class} ${r.reason}`);
    assert.equal(r.data.q, `item${i}`, `${name}: the answer is another call's`);
  }
  await sleep(stayMs);
  await closeBrowser();
  console.log(JSON.stringify(ms));
}

/** Run by the scenario's own shell: the child's output, then what its cgroup used. */
const METER = `"$@" || exit 1; g=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup); awk '/usage_usec/{print $2}' $g/cpu.stat; cat $g/memory.peak`;

async function measure(repo, name, origin) {
  const home = mkdtempSync(join(tmpdir(), "aa-bench-"));
  try {
    mkdirSync(join(home, "sites"), { recursive: true });
    writeFileSync(join(home, "sites/bench.json"), JSON.stringify(spec(origin)));
    // of the caller's settings only which browser: an attached one (API_ANYTHING_CDP) would run outside the cgroup
    const mine = ([k]) => k === "API_ANYTHING_BROWSER" || !k.startsWith("API_ANYTHING_");
    const env = Object.fromEntries(Object.entries(process.env).filter(mine));
    Object.assign(env, { API_ANYTHING_HOME: home, API_ANYTHING_LOCAL_ONLY: "1", API_ANYTHING_KEY: "bench" });
    const scope = ["--user", "--scope", "--quiet", "-p", "MemoryAccounting=yes", "sh", "-c", METER, "meter"];
    const { stdout } = await run("systemd-run", [...scope, process.execPath, self, "--child", name, "--repo", repo], {
      env,
      timeout: 90_000,
    });
    const [ms, usec, peak] = stdout.trim().split("\n");
    return { name, cpuS: Number(usec) / 1e6, peakMB: Math.round(Number(peak) / 2 ** 20), callMs: JSON.parse(ms) };
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

const { values } = parseArgs({
  options: {
    repo: { type: "string", default: "." },
    rounds: { type: "string", default: "1" },
    only: { type: "string" },
    out: { type: "string" },
    child: { type: "string" },
  },
});
const repo = resolve(values.repo);

if (values.child) {
  await child(repo, values.child);
  process.exit(0);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const api = url.pathname === "/api/item";
  res.setHeader("content-type", api ? "application/json" : "text/html");
  res.end(api ? JSON.stringify({ q: url.searchParams.get("q"), items: [1, 2, 3] }) : PAGE);
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const names = Object.keys(SCENARIOS).filter((n) => !values.only || n === values.only);
assert.ok(names.length, `unknown scenario: ${values.only}`);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const rounds = [];
for (let i = 0; i < Number(values.rounds); i++)
  rounds.push(await Promise.all(names.map((n) => measure(repo, n, origin))));
server.close();
server.closeAllConnections();

const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const results = names.map((name, i) => {
  const of = rounds.map((r) => r[i]);
  return {
    name,
    cpuS: Math.round(median(of.map((r) => r.cpuS)) * 100) / 100,
    cpuSRange: [Math.min(...of.map((r) => r.cpuS)), Math.max(...of.map((r) => r.cpuS))],
    peakMB: median(of.map((r) => r.peakMB)),
    laterCallMs: SCENARIOS[name].calls > 1 ? median(of.flatMap((r) => r.callMs.slice(1))) : undefined,
  };
});
if (values.out) writeFileSync(values.out, `${JSON.stringify({ version, node: process.version, results }, null, 2)}\n`);
console.table(results.map(({ cpuSRange, ...r }) => ({ ...r, range: cpuSRange.map((x) => x.toFixed(2)).join("-") })));
