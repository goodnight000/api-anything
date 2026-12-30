import assert from "node:assert/strict";
import { test } from "node:test";
import { createLongMemory } from "../src/longmemory.js";

test("the optional LongMemory provider ingests and recalls in memory", async () => {
  const memory = await createLongMemory();
  try {
    await memory.ingest({ user_id: "alice", text: "I prefer TypeScript" });
    const result = await memory.recall({ text: "What language?", mode: "strict" });
    assert.match(JSON.stringify(result), /TypeScript/);
  } finally {
    await memory.close();
  }
});
