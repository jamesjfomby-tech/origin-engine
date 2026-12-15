import assert from "node:assert/strict";
import test from "node:test";
import { OriginEngine } from "../packages/core/src/index.ts";
import { ShaderLibrary } from "../packages/renderer/src/index.ts";
import { budgetEffects } from "../packages/entities/src/index.ts";
import { enforceGuarantee } from "../packages/scheduler/src/index.ts";
import { holeStrategy } from "../packages/terrain/src/strategies.ts";
import { exportProfile, importProfile } from "../packages/intelligence/src/profile.ts";
import { LocalLearner } from "../packages/intelligence/src/index.ts";

const config = {
  targetFPS: 60,
  optimization: "adaptive" as const,
  visualIntegrity: "strict" as const,
  localLearning: true,
  collectiveLearning: false,
};

test("shader warmup removes the first-use stall", () => {
  const shaders = new ShaderLibrary();
  shaders.register("water");
  const cold = shaders.use("water");
  const again = shaders.use("water");
  assert.equal(cold.stallMs, 8);
  assert.equal(cold.warm, false);
  assert.equal(again.stallMs, 0);
  assert.equal(again.warm, true);
  shaders.register("foliage");
  shaders.warm(["foliage"]);
  assert.equal(shaders.use("foliage").stallMs, 0);
});

test("guarantees clamp streaming and never cut essential terrain", () => {
  const grants = enforceGuarantee(
    [
      { id: "terrain", essential: true, cpuMs: 3 },
      { id: "streaming", essential: false, cpuMs: 3 },
    ],
    { terrain: 1, streaming: 1.5 },
  );
  const terrain = grants.find((grant) => grant.id === "terrain")!;
  const streaming = grants.find((grant) => grant.id === "streaming")!;
  assert.equal(terrain.fellBack, false);
  assert.equal(terrain.grantedMs, 3);
  assert.equal(streaming.fellBack, true);
  assert.equal(streaming.grantedMs, 1.5);
});

test("combat effects stay when decorative ones are dropped", () => {
  const grants = budgetEffects(
    [
      { id: "hit", readable: true, cost: 0.9 },
      { id: "dust", readable: false, cost: 0.8 },
    ],
    0.5,
  );
  assert.equal(grants.find((grant) => grant.id === "hit")?.kept, true);
  assert.equal(grants.find((grant) => grant.id === "dust")?.kept, false);
});

test("a captured frame replays the same strategy without opening ground", async () => {
  const engine = await OriginEngine.create({ ...config, localLearning: false });
  await engine.loadWorld({ name: "Canopyrest", seed: 35 });
  engine.setPose({ x: 4, y: 0, z: -12, yaw: 0.2, speed: 6, vx: 0, vz: -6 });
  for (let i = 0; i < 12; i++) engine.step(1 / 60);
  const capture = engine.captureFrame();
  const replay = engine.replay(capture);
  assert.equal(replay.coverage, 1);
  assert.equal(replay.strategyId, capture.strategyId);
  assert.equal(engine.snapshot().hardwareClass, capture.hardwareClass);
  await engine.dispose();
});

test("marketplace refuses a strategy that breaks visual integrity", async () => {
  const engine = await OriginEngine.create({ ...config, localLearning: false });
  const refused = engine.contribute(holeStrategy());
  assert.equal(refused.accepted, false);
  assert.equal(engine.getService("strategies").list("terrain").some((item) => item.id === "terrain.holes"), false);
  await engine.dispose();
});

test("hardware profiles travel only to the same class and a broken seal is refused", () => {
  const source = new LocalLearner();
  source.observe({ workload: "walk", strategyId: "terrain.tiles", frameMs: 0.4, qualityOk: true });
  source.observe({ workload: "walk", strategyId: "terrain.tiles", frameMs: 0.42, qualityOk: true });
  source.observe({ workload: "walk", strategyId: "terrain.tiles", frameMs: 0.38, qualityOk: true });
  const profile = exportProfile(source, "mobile");
  const match = new LocalLearner();
  assert.equal(importProfile(match, profile, "mobile").applied, true);
  assert.equal(match.recommend("walk", ["terrain.tiles", "terrain.clipmap"]), "terrain.tiles");
  const other = new LocalLearner();
  assert.equal(importProfile(other, profile, "desktop").applied, false);
  assert.equal(other.history().length, 0);
  const tampered = { ...profile, seal: "00000000" };
  assert.equal(importProfile(new LocalLearner(), tampered, "mobile").applied, false);
});

test("reported heat raises pacing without dropping coverage", async () => {
  const engine = await OriginEngine.create({ ...config, localLearning: false });
  await engine.loadWorld({ name: "Canopyrest", seed: 35 });
  const before = engine.snapshot().pacingLevel;
  engine.setThermal(0.9);
  engine.step(1 / 60);
  const snap = engine.snapshot();
  assert.ok(snap.pacingLevel > before);
  assert.equal(snap.coverage, 1);
  assert.equal(snap.thermal, 0.9);
  assert.equal(snap.effects.kept.includes("combat"), true);
  assert.equal(snap.shaderStalls, 0);
  await engine.dispose();
});
