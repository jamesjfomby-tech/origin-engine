import assert from "node:assert/strict";
import test from "node:test";
import { run } from "../../tools/visual-validator/run.ts";

test("visual route rejects a hole and accepts a clean pair", async () => {
  const result = await run();
  assert.equal(result.ok, true);
});
