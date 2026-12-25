/** What the event-stream tests share: the specs they put in place, and time passed for a reader mid-stream. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Operation, Site } from "../../src/spec.js";
import { pass } from "./clock.js";
import type { Fixture } from "./server.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const specFile = (site: string) => join(process.env.API_ANYTHING_HOME!, "sites", `${site}.json`);
export const readSite = (site: string): Site => JSON.parse(readFileSync(specFile(site), "utf8"));
export const writeSite = (s: Site) => {
  mkdirSync(join(process.env.API_ANYTHING_HOME!, "sites"), { recursive: true });
  writeFileSync(specFile(s.name), JSON.stringify(s));
};
/** Put one op of a site in place, the others kept. */
export function putOp(site: string, o: Operation): void {
  const s = readSite(site);
  writeSite({ ...s, operations: [...s.operations.filter((x) => x.name !== o.name), o] });
}
/** What the fixture's stream answers for `word`, by `recipe`. */
export const items = (word: string) => [
  { name: `${word} one`, rank: 1 },
  { name: `${word} two`, rank: 2 },
];
export const recipe = { extract: "[*].data.items", pick: ["name", "rank"] };

/**
 * `p`, which reads the stream at `path`, with `step` more of the reader's time passed for every 700 ms from
 * the moment the stream is asked for. Its ticks and heartbeats keep real time and fall between the steps, so
 * a bound is reached as it is in real time: step by step, with the stream going on. A step of 1 s leaves a
 * browser that stands still a second to go on before 3 s without an event have passed.
 */
export async function whileItPasses<T>(
  fx: Fixture,
  p: Promise<T>,
  path: string,
  step: number,
  skip: (ms: number) => unknown = pass,
): Promise<T> {
  let settled = false;
  const done = p.finally(() => {
    settled = true;
  });
  done.catch(() => {});
  const before = fx.calls.length;
  const asked = () => fx.calls.slice(before).some((c) => c.path.startsWith(path));
  while (!settled && !asked()) await sleep(20);
  for (await sleep(700); !settled; await sleep(700)) await skip(step);
  return done;
}
