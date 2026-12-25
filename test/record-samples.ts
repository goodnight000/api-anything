/**
 * Records `response.sample` in the bundled specs from the live sites: each signed-out read once, with its own
 * example args, at the site's pace. An op that does not answer keeps the sample it had.
 *
 *   node --import tsx test/record-samples.ts [--sites a,b] [--missing] [--minutes 10]
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { call } from "../src/execute.js";
import { SAMPLE_CHARS, sampleOf } from "../src/sample.js";
import { parseSite } from "../src/spec.js";

const { values: v } = parseArgs({
  options: { sites: { type: "string" }, missing: { type: "boolean" }, minutes: { type: "string", default: "10" } },
});
process.env.API_ANYTHING_HOME ??= mkdtempSync(join(tmpdir(), "aa-samples-"));
process.env.API_ANYTHING_LOCAL_ONLY = "1";
const DIR = new URL("../sites/", import.meta.url);
const names = v.sites?.split(",") ?? readdirSync(DIR).flatMap((f) => (f.endsWith(".json") ? [f.slice(0, -5)] : []));
const until = Date.now() + Number(v.minutes) * 60_000;

let ok = 0;
const missed: string[] = [];
async function record(name: string): Promise<void> {
  const file = new URL(`${name}.json`, DIR);
  const raw = JSON.parse(readFileSync(file, "utf8")) as {
    operations: { name: string; response: Record<string, unknown> }[];
  };
  const site = parseSite(raw);
  let changed = false;
  for (const op of site.operations) {
    const own = raw.operations.find((o) => o.name === op.name)!;
    if (!op.readOnly || op.learnedLoggedIn || op.response.format === "file" || (v.missing && own.response.sample))
      continue;
    if (Date.now() > until) {
      missed.push(`${name}.${op.name}: out of time`);
      continue;
    }
    const args = Object.fromEntries(op.params.flatMap((p) => (p.example !== undefined ? [[p.name, p.example]] : [])));
    const r = await call(name, op.name, args, { whole: true, maxTier: 1, timeoutMs: 20_000 });
    const sample = r.ok ? sampleOf(r.data) : undefined;
    const chars = JSON.stringify(sample ?? null).length;
    if (sample === undefined || chars > SAMPLE_CHARS) {
      missed.push(
        `${name}.${op.name}: ${r.ok ? (sample ? `${chars} characters` : "empty") : `${r.class} ${r.reason?.slice(0, 80)}`}`,
      );
      // the rest would wait for the same cool-down
      if (r.cooling || r.class === "blocked") break;
      continue;
    }
    own.response.sample = sample;
    changed = true;
    ok++;
  }
  if (changed) writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
}
const queue = [...names];
await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift())
      await record(name).catch((e) => missed.push(`${name}: ${e.message}`));
  }),
);
console.log(`${ok} recorded, ${missed.length} not`);
for (const m of missed) console.log(m);
process.exit(0);
