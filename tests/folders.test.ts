import assert from "node:assert/strict";
import test from "node:test";
import type { FolderResult } from "../tools/lib/result.ts";
import { run as adaptive } from "../examples/adaptive-learning-demo/run.ts";
import { run as dungeon } from "../examples/dungeon-demo/run.ts";
import { run as multiplayerDemo } from "../examples/multiplayer-demo/run.ts";
import { run as terrainDemo } from "../examples/terrain-demo/run.ts";
import { run as vegetationDemo } from "../examples/vegetation-demo/run.ts";
import { run as modelRegistry } from "../intelligence-platform/model-registry/run.ts";
import { run as policy } from "../intelligence-platform/policy-distribution/run.ts";
import { run as telemetry } from "../intelligence-platform/telemetry/run.ts";
import { run as training } from "../intelligence-platform/training/run.ts";
import { run as basis } from "../integrations/basis/run.ts";
import { run as meshBvh } from "../integrations/mesh-bvh/run.ts";
import { run as meshopt } from "../integrations/meshoptimizer/run.ts";
import { run as threeLayout } from "../integrations/three/run.ts";
import { run as compiler } from "../tools/asset-compiler/run.ts";
import { run as benchmarks } from "../tools/benchmark-runner/run.ts";
import { run as profiler } from "../tools/profiler/run.ts";
import { run as replay } from "../tools/replay-inspector/run.ts";
import { run as visual } from "../tools/visual-validator/run.ts";

const jobs: (() => Promise<FolderResult>)[] = [
  benchmarks,
  compiler,
  profiler,
  visual,
  replay,
  terrainDemo,
  vegetationDemo,
  dungeon,
  multiplayerDemo,
  adaptive,
  telemetry,
  training,
  modelRegistry,
  policy,
  basis,
  meshBvh,
  meshopt,
  threeLayout,
];

test("every former placeholder folder returns a real result", async () => {
  const results = [];
  for (const job of jobs) results.push(await job());
  const failed = results.filter((result) => !result.ok);
  assert.deepEqual(
    failed.map((result) => `${result.name}: ${result.detail}`),
    [],
  );
  assert.equal(results.length, jobs.length);
});
