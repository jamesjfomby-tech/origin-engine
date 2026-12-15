import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../../benchmarks/traversal/run.ts";

test("a short Canopyrest walk keeps coverage", async () => {
  const result = await run();
  assert.equal(result.ok, true);
});
