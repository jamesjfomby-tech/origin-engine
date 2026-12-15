import assert from "node:assert/strict";
import test from "node:test";
import { OriginEngine } from "../packages/core/src/index.ts";

const config = {
  targetFPS: 60,
  optimization: "off" as const,
  visualIntegrity: "strict" as const,
  localLearning: false,
  collectiveLearning: false,
};

test("3D Tiles stays off unless a world opts in, and the ground stays covered", async () => {
  const engine = await OriginEngine.create(config);
  await engine.loadWorld({ name: "Canopyrest", seed: 35 });
  assert.equal(engine.tilesOption().enabled, false);
  assert.equal(engine.step(1 / 60).coverage, 1);

  await engine.loadWorld({ name: "Canopyrest", seed: 35, tilesetUrl: "https://example.com/tileset.json" });
  const opted = engine.tilesOption();
  assert.equal(opted.bundled, true);
  assert.equal(opted.enabled, true);
  assert.equal(opted.drawing, false);
  assert.equal(opted.url, "https://example.com/tileset.json");
  assert.equal(engine.step(1 / 60).coverage, 1);

  await engine.loadWorld({ name: "Canopyrest", seed: 35 });
  assert.equal(engine.tilesOption().enabled, false);
  await engine.dispose();
});
