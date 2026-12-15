import assert from "node:assert/strict";
import test from "node:test";
import { validateConfig } from "../../packages/sdk/src/index.ts";
import { selectBackend } from "../../packages/webgpu/src/index.ts";

test("config and backend selection reject unknown hosts", () => {
  assert.deepEqual(
    validateConfig({
      targetFPS: 60,
      optimization: "off",
      visualIntegrity: "strict",
      localLearning: false,
      collectiveLearning: false,
    }),
    [],
  );
  assert.ok(validateConfig({ targetFPS: 10 }).length > 0);
  assert.equal(selectBackend().backend, "webgl");
  assert.equal(selectBackend({}).backend, "webgpu");
});
