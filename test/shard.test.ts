/** CI runs every test file, and none twice: the parts test/shard.ts makes, and the ones the workflow asks for. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parts, testFiles } from "./shard.js";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const run = /test\/shard\.ts \$\{\{ matrix\.shard \}\}\/(\d+)(?:.* --reserve (\d+))?/;
const legs = workflow.split(/^ {2}(?=\w+:$)/m).filter((job) => run.test(job));

test("each leg of the workflow asks for all of its parts, and they hold each test file once", () => {
  assert.equal(legs.length, 2, "Linux and Windows");
  const files = testFiles();
  assert.ok(files.includes("test/shard.test.ts") && files.some((f) => f.startsWith("registry/")));
  for (const leg of legs) {
    const [, n, reserve] = run.exec(leg)!;
    const asked = /shard: \[(.*)\]/.exec(leg)![1]!.split(", ").map(Number);
    assert.deepEqual(
      asked,
      Array.from({ length: Number(n) }, (_, i) => i + 1),
    );
    const all = parts(files, Number(n), Number(reserve ?? 0));
    assert.deepEqual(all.flat().sort(), [...files].sort());
    assert.ok(all.every((p) => p.length));
  }
});

test("the job a merge looks at waits for every other job", () => {
  const jobs = [...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]!);
  const needs = /^ {4}needs: \[(.*)\]$/m.exec(workflow)![1]!.split(", ");
  assert.ok(needs.length > 3);
  assert.deepEqual(needs.sort(), jobs.filter((j) => j !== "ci").sort());
});

test("the longest files go to different parts, and a new file to the part with the least", () => {
  const took = { "a.test.ts": 50, "b.test.ts": 40, "c.test.ts": 5 };
  const files = ["a.test.ts", "b.test.ts", "c.test.ts", "new.test.ts"];
  assert.deepEqual(parts(files, 2, 0, took), [["a.test.ts"], ["b.test.ts", "c.test.ts", "new.test.ts"]]);
  assert.deepEqual(parts(files, 2, 45, took), [["b.test.ts"], ["a.test.ts", "c.test.ts", "new.test.ts"]]);
});
