/**
 * A late job's result stays readable for a while. A server whose callers start distinct calls and
 * never read their ids must not hold every result it ever produced for the life of the process.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Jobs } from "../src/jobs.js";

const slow = <T>(value: T, ms = 30) => new Promise<T>((r) => setTimeout(() => r(value), ms));

test("a flood of jobs does not all stay readable: the oldest are dropped past the cap", async () => {
  const jobs = new Jobs<string>(1);
  const ids: string[] = [];
  for (let i = 0; i < 150; i++) {
    const r = await jobs.start(`key-${i}`, `call ${i}`, () => slow(`answer ${i}`));
    assert.ok("job" in r, "a 1 ms wait leaves the call a job");
    ids.push(r.job.id);
  }
  const newest = ids.at(-1)!;
  assert.equal(jobs.get(newest)?.note, "call 149", "the newest id still answers");
  assert.equal(jobs.get(ids[0]!), undefined, "the oldest id is dropped, not held for the process's life");
});

test("a job inside the cap survives the sweep a later start runs", async () => {
  const jobs = new Jobs<string>(1);
  const first = await jobs.start("one", "call one", () => slow("answer one"));
  assert.ok("job" in first);
  await slow(null, 60); // it has finished, well inside KEEP_MS
  const second = await jobs.start("two", "call two", () => slow("answer two"));
  assert.ok("job" in second);
  assert.equal(jobs.get(first.job.id)?.note, "call one");
  assert.equal(jobs.get(second.job.id)?.note, "call two");
});

test("job ids are unguessable enough for a shared table: at least 128 bits", async () => {
  const jobs = new Jobs<string>(1);
  const r = await jobs.start("one", "call one", () => slow("answer one"));
  assert.ok("job" in r);
  assert.ok(r.job.id.length >= 32, `id too short to resist guessing across sessions: ${r.job.id.length} hex chars`);
});
