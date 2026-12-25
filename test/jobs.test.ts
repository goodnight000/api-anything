/**
 * A late job's result stays readable for a while. A server whose callers start distinct calls and
 * never read their ids must not hold every result it ever produced for the life of the process.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Jobs } from "../src/jobs.js";

/** Work that is still running when its caller stops waiting, however late a busy machine's timers fire: `finish` ends it. */
function working<T>(value: T) {
  let finish = () => {};
  const work = new Promise<T>((r) => {
    finish = () => r(value);
  });
  return { work: () => work, finish };
}

test("a flood of jobs does not all stay readable: the oldest are dropped past the cap", async () => {
  const jobs = new Jobs<string>(1);
  const ids: string[] = [];
  for (let i = 0; i < 150; i++) {
    const { work, finish } = working(`answer ${i}`);
    const r = await jobs.start(`key-${i}`, `call ${i}`, work);
    assert.ok("job" in r, "a 1 ms wait leaves the call a job");
    ids.push(r.job.id);
    finish();
    await r.job.settled;
  }
  const newest = ids.at(-1)!;
  assert.equal(jobs.get(newest)?.note, "call 149", "the newest id still answers");
  assert.equal(jobs.get(ids[0]!), undefined, "the oldest id is dropped, not held for the process's life");
});

test("a job inside the cap survives the sweep a later start runs", async () => {
  const jobs = new Jobs<string>(1);
  const one = working("answer one");
  const first = await jobs.start("one", "call one", one.work);
  assert.ok("job" in first);
  one.finish();
  await first.job.settled;
  await new Promise((r) => setImmediate(r)); // it is marked finished, well inside KEEP_MS
  assert.ok(first.job.finished);
  const two = working("answer two");
  const second = await jobs.start("two", "call two", two.work);
  assert.ok("job" in second);
  assert.equal(jobs.get(first.job.id)?.note, "call one");
  assert.equal(jobs.get(second.job.id)?.note, "call two");
  two.finish();
});

test("job ids are unguessable enough for a shared table: at least 128 bits", async () => {
  const jobs = new Jobs<string>(1);
  const { work, finish } = working("answer one");
  const r = await jobs.start("one", "call one", work);
  finish();
  assert.ok("job" in r);
  assert.ok(r.job.id.length >= 32, `id too short to resist guessing across sessions: ${r.job.id.length} hex chars`);
});
