import assert from "node:assert/strict";
import test from "node:test";
import { runStudio } from "../tools/developer-studio/studio.ts";

test("developer studio reports a real walk instead of a reserved placeholder", async () => {
  const report = await runStudio({ optimization: "off", frames: 12 });
  assert.equal(report.world, "Canopyrest");
  assert.equal(report.coverage, 1);
  assert.equal(report.replay.coverage, 1);
  assert.ok(report.services.some((row) => row.id === "terrain" && row.status === "healthy"));
  assert.ok(report.decision);
  assert.equal(report.decision.stages.length, 6);
  assert.equal(report.optimization, "off");
});
