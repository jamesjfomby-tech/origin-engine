import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../../tools/profiler/run.ts";

test("a profiled walk stays inside a loose CPU bound with full coverage", async () => {
  const result = await run();
  assert.equal(result.ok, true);
});
