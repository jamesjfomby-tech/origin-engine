import assert from "node:assert/strict";
import test from "node:test";
import { OriginEngine, EngineInitError, initializeServices } from "../packages/core/src/index.ts";
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../packages/core/src/types.ts";
import { MetricsStore, diagnose } from "../packages/observability/src/index.ts";
import { StrategyRegistry } from "../packages/strategies/src/index.ts";
import { allocate } from "../packages/scheduler/src/index.ts";
import { holeStrategy } from "../packages/terrain/src/strategies.ts";
import { biomeWeights } from "../packages/materials/src/index.ts";
import { coverageAlong, sampleHeight } from "../packages/terrain/src/index.ts";
import { planStream } from "../packages/streaming/src/index.ts";
import { ResidencyCache } from "../packages/assets/src/index.ts";
import { recover } from "../packages/recovery/src/index.ts";
import { reconcile, stepSim } from "../packages/networking/src/index.ts";
import { collide, moveOnHeightfield } from "../packages/physics/src/index.ts";
import { createTraveler } from "../packages/sdk/src/traveler.ts";
import { LocalLearner } from "../packages/intelligence/src/index.ts";

const config = {
  targetFPS: 60,
  optimization: "adaptive" as const,
  visualIntegrity: "strict" as const,
  localLearning: true,
  collectiveLearning: false,
};

test("create starts services and loads a world", async () => {
  const engine = await OriginEngine.create(config);
  await engine.loadWorld({
    name: "Canopyrest",
    seed: 35,
    dungeons: [{ id: "bellcrypt", rooms: ["gate", "hall", "sanctum"] }],
  });
  const report = engine.step(1 / 60);
  assert.equal(report.coverage, 1);
  assert.ok(report.activeStrategies.terrain);
  const snap = engine.snapshot();
  assert.equal(snap.health.terrain?.status, "healthy");
  assert.equal(snap.dungeon.enterAllowed, false);
  await engine.dispose();
});

test("failed initialization disposes started services", async () => {
  const seen: string[] = [];
  const ok = fakeService("alpha", [], seen);
  const bad = fakeService("beta", ["alpha"], seen, true);
  await assert.rejects(
    () => initializeServices([ok, bad], fakeContext()),
    (error: unknown) => error instanceof EngineInitError && error.recovered && error.failedService === "beta",
  );
  assert.deepEqual(seen, ["alpha:init", "beta:init", "alpha:dispose"]);
});

test("slow frame traces to the instrumented method", () => {
  const store = new MetricsStore();
  store.beginFrame(4);
  store.instrument("terrain", "rebuildMesh", 4, () => {
    const start = Date.now(); // timing: lower-bound (a slow frame only gets slower)
    while (Date.now() - start < 5) {
      /* burn a few ms */
    }
  });
  store.record("streaming", "update", 0.2, 4);
  store.endFrame(4);
  const trace = store.traceSlowFrame(1);
  assert.ok(trace);
  assert.equal(trace!.serviceId, "terrain");
  assert.equal(trace!.method, "rebuildMesh");
  assert.equal(trace!.frame, 4);
});

test("bottlenecks separate root cause from symptoms", () => {
  const store = new MetricsStore();
  store.beginFrame(1);
  store.record("terrain", "update", 6, 1);
  store.record("streaming", "update", 0.4, 1);
  store.endFrame(1);
  store.recordQueue("streaming", 20);
  const cpu = diagnose(store.snapshot(), { cpuMs: 2, gpuMs: 4 });
  assert.equal(cpu.classification, "cpu");
  assert.equal(cpu.rootService, "terrain");
  assert.deepEqual(cpu.symptomServices, ["streaming"]);

  const gpuStore = new MetricsStore();
  gpuStore.beginFrame(2);
  gpuStore.record("renderer", "update", 1, 2);
  gpuStore.endFrame(2);
  gpuStore.recordGpu("renderer", 9);
  assert.equal(diagnose(gpuStore.snapshot(), { cpuMs: 2, gpuMs: 4 }).classification, "gpu");

  const mem = new MetricsStore();
  mem.beginFrame(3);
  mem.record("residency", "update", 1.2, 3);
  mem.endFrame(3);
  mem.setMemoryPressure(0.95);
  mem.recordQueue("streaming", 12);
  const memory = diagnose(mem.snapshot(), { cpuMs: 2, gpuMs: 4 });
  assert.equal(memory.classification, "memory");
  assert.ok(memory.symptomServices.includes("streaming"));
});

test("illegal terrain strategy is disqualified and a qualified one is selected", async () => {
  const engine = await OriginEngine.create({ ...config, localLearning: false, optimization: "adaptive" });
  const registry = engine.getService<StrategyRegistry>("strategies");
  registry.register(holeStrategy());
  engine.pinStrategy("terrain", null);
  engine.setOptimization("adaptive");
  for (let i = 0; i < 12; i++) engine.step(1 / 60);
  const decision = engine.snapshot().decisions.at(-1)!;
  assert.notEqual(decision.chosenId, "terrain.holes");
  assert.equal(decision.outcome, "retain");
  assert.equal(decision.pipeline.length, 6);
  assert.equal(decision.pipeline.find((stage) => stage.id === "integrity")?.status, "pass");
  assert.ok(decision.disqualified.some((item) => item.id === "terrain.holes"));
  assert.equal(engine.snapshot().coverage, 1);
  engine.pinStrategy("terrain", "terrain.holes");
  const refused = engine.snapshot().decisions.at(-1)!;
  assert.equal(refused.outcome, "reject");
  assert.notEqual(refused.chosenId, "terrain.holes");
  assert.equal(engine.snapshot().coverage, 1);
  assert.ok(refused.explanation.includes("Visual quality contract failed"));
  engine.pinStrategy("terrain", "terrain.tiles");
  assert.equal(engine.snapshot().strategies.terrain, "terrain.tiles");
  assert.equal(engine.snapshot().decisions.at(-1)?.explanation.includes("Pinned"), true);
  await engine.dispose();
});

test("essential work is not starved", () => {
  const grants = allocate(
    [
      { id: "terrain", essential: true, cpuMs: 1.5, gpuMs: 1, uploadMb: 0.2, memoryMb: 8, bandwidthMb: 0.2 },
      { id: "grass", essential: false, cpuMs: 4, gpuMs: 1, uploadMb: 1, memoryMb: 8, bandwidthMb: 1 },
    ],
    { cpuMs: 2, gpuMs: 4, uploadMb: 1, memoryMb: 64, bandwidthMb: 2 },
  );
  const terrain = grants.find((grant) => grant.id === "terrain")!;
  const grass = grants.find((grant) => grant.id === "grass")!;
  assert.equal(terrain.starved, false);
  assert.ok(terrain.grantedCpuMs >= 1.5);
  assert.ok(grass.grantedCpuMs < grass.cpuMs);
});

test("continuous terrain covers walking, mounted travel, and yaw changes", async () => {
  const engine = await OriginEngine.create(config);
  const traveler = createTraveler();
  const points: { x: number; z: number }[] = [];
  traveler.setKeys(["KeyW"]);
  for (let i = 0; i < 180; i++) {
    traveler.step(1 / 60);
    if (i === 40) traveler.setKeys(["KeyW", "KeyA"]);
    if (i === 80) traveler.setKeys(["KeyW", "KeyD"]);
    if (i === 120) traveler.setKeys(["KeyW"]);
    engine.setPose({
      x: traveler.x,
      y: 0,
      z: traveler.z,
      yaw: traveler.yaw,
      speed: Math.abs(traveler.speed),
      vx: traveler.vx,
      vz: traveler.vz,
    });
    engine.step(1 / 60);
    points.push({ x: traveler.x, z: traveler.z });
  }
  const ratio = coverageAlong(points, (x, z) => {
    engine.setPose({ x, y: 0, z, yaw: 0, speed: 0, vx: 0, vz: 0 });
    const terrain = engine.getService<import("../packages/terrain/src/index.ts").TerrainService>("terrain");
    terrain.update(blankFrame());
    return terrain.mesh!;
  });
  assert.equal(ratio, 1);
  assert.ok(Number.isFinite(sampleHeight(12.5, -40.25, 35)));
  await engine.dispose();
});

test("biome weights stay continuous across a former tile edge", () => {
  const edge = 64;
  const left = biomeWeights(edge - 0.05, 10, 35);
  const right = biomeWeights(edge + 0.05, 10, 35);
  for (const key of ["forest", "coast", "highland", "road"] as const) {
    assert.ok(Math.abs(left[key] - right[key]) < 0.02, key);
    }
  const sum = left.forest + left.coast + left.highland + left.road;
  assert.ok(Math.abs(sum - 1) < 1e-6);
});

test("grass survives a warp and streaming keeps the coarse horizon ahead of travel", async () => {
  const engine = await OriginEngine.create(config);
  const before = engine.snapshot().vegetationResident;
  engine.setPose({ x: 400, y: 0, z: -220, yaw: 0, speed: 18, vx: 18, vz: -4 });
  const after = engine.getService<import("../packages/vegetation/src/index.ts").VegetationService>("vegetation");
  assert.ok(after.instances.length > 0);
  assert.ok(before > 0);
  const streaming = engine.getService<import("../packages/streaming/src/index.ts").StreamingService>("streaming");
  streaming.setMotion(0, 0, 10, 0);
  const plan = streaming.refresh();
  assert.ok(plan.keep.some((request) => request.id === "coarse-horizon" && request.essential));
  assert.ok(plan.keep.some((request) => request.x > 0));
  const cancelled = planStream(0, 0, -8, 0, ["predict:1:40:0", "coarse-horizon"]);
  assert.ok(cancelled.cancelled.includes("predict:1:40:0"));
  assert.ok(!cancelled.cancelled.includes("coarse-horizon"));
  await engine.dispose();
});

test("protected residency cannot be evicted and recovery keeps progression", () => {
  const cache = new ResidencyCache(1000);
  cache.retain("ground", 400, true);
  cache.retain("detail-a", 400, false);
  cache.retain("detail-b", 400, false);
  assert.equal(cache.has("ground"), true);
  assert.ok(cache.bytes() <= 1000 || cache.has("ground"));
  assert.equal(cache.has("ground"), true);
  for (const fault of ["download", "worker", "gpu-context", "memory", "transition", "network"] as const) {
    const result = recover(fault, true);
    assert.equal(result.ok, true);
    assert.equal(result.progressionCommitted, true);
  }
});

test("frame pacing sheds vegetation detail without dropping coverage", async () => {
  const slow: EngineService = {
    id: "stress",
    dependencies: ["observability"],
    async initialize() {},
    update() {
      const start = performance.now(); // timing: lower-bound (pressure only grows on a slower machine)
      while (performance.now() - start < 22) {
        /* injected CPU pressure */
      }
    },
    getHealth: () => ({ status: "healthy" }),
    getMetrics: () => ({ id: "stress", lastMs: 22, avgMs: 22, budgetMs: 1, invocations: 1 }),
    async dispose() {},
  };
  const engine = await OriginEngine.create(config, { services: [slow] });
  const vegetation = engine.getService<import("../packages/vegetation/src/index.ts").VegetationService>("vegetation");
  const before = vegetation.density;
  engine.step(1 / 60);
  assert.ok(vegetation.density < before);
  assert.equal(engine.snapshot().coverage, 1);
  await engine.dispose();
});

test("local learner matches or beats the static baseline and can be pinned", async () => {
  const learner = new LocalLearner();
  learner.enabled = true;
  for (let i = 0; i < 4; i++) {
    learner.observe({ workload: "flight", strategyId: "terrain.tiles", frameMs: 4.2, qualityOk: true });
    learner.observe({ workload: "flight", strategyId: "terrain.clipmap", frameMs: 1.4, qualityOk: true });
    learner.observe({ workload: "walk", strategyId: "terrain.tiles", frameMs: 1.1, qualityOk: true });
    learner.observe({ workload: "walk", strategyId: "terrain.clipmap", frameMs: 1.6, qualityOk: true });
  }
  assert.equal(learner.recommend("flight", ["terrain.tiles", "terrain.clipmap"]), "terrain.clipmap");
  assert.equal(learner.recommend("walk", ["terrain.tiles", "terrain.clipmap"]), "terrain.tiles");
  const delta = learner.improvementVsBaseline("terrain.tiles");
  assert.ok(delta.delta <= 0.05);
  const engine = await OriginEngine.create(config);
  engine.setOptimization("off");
  assert.equal(engine.snapshot().strategies.terrain, "terrain.tiles");
  engine.pinStrategy("terrain", "terrain.worker");
  assert.equal(engine.snapshot().strategies.terrain, "terrain.worker");
  await engine.dispose();
});

test("dungeon entry stays closed until the destination is ready", async () => {
  const engine = await OriginEngine.create(config);
  await engine.loadWorld({ name: "Bellfall", seed: 7, dungeons: [{ id: "crypt", rooms: ["gate", "nave"] }] });
  const world = engine.getService<import("../packages/world/src/index.ts").WorldService>("world");
  assert.equal(world.tryEnter("crypt").allowed, false);
  assert.equal(world.prepareDungeon("crypt").phase, "loading");
  assert.equal(world.prepareDungeon("crypt").enterAllowed, false);
  world.prepareDungeon("crypt");
  world.prepareDungeon("crypt");
  assert.equal(world.tryEnter("crypt").allowed, true);
  assert.equal(world.prepareDungeon("missing").phase, "failed");
  await engine.dispose();
});

test("prediction reconciles to authority and collision uses the heightfield", () => {
  let state = { tick: 0, x: 0, z: 0, vx: 0, vz: 0 };
  const pending = [];
  for (let seq = 1; seq <= 5; seq++) {
    const input = { seq, tick: seq - 1, ax: 30, az: 0 };
    state = stepSim(state, input, 1 / 60);
    pending.push(input);
  }
  const authority = { tick: 3, x: 0.2, z: 0, vx: 0.1, vz: 0 };
  const predicted = reconcile(authority, pending, 1 / 60);
  assert.ok(predicted.tick >= authority.tick);
  assert.notEqual(predicted.x, authority.x);
  const moved = moveOnHeightfield(0, 0, 3, 0, 0.5, 35);
  assert.equal(moved.y, sampleHeight(moved.x, moved.z, 35));
  const hits = collide([
    { id: "a", x: 0, y: 0, z: 0, radius: 0.6 },
    { id: "b", x: 0.5, y: 0, z: 0, radius: 0.6 },
    { id: "c", x: 20, y: 0, z: 0, radius: 0.6 },
  ]);
  assert.deepEqual(hits, [["a", "b"]]);
});

test("A yaws left and D yaws right on the chase-cam basis", () => {
  const rider = createTraveler();
  rider.setKeys(["KeyW"]);
  for (let i = 0; i < 40; i++) rider.step(1 / 60);
  assert.ok(rider.speed > 0.1);
  const left = createTraveler();
  left.setKeys(["KeyW"]);
  for (let i = 0; i < 20; i++) left.step(1 / 60);
  const y0 = left.yaw;
  left.setKeys(["KeyW", "KeyA"]);
  for (let i = 0; i < 20; i++) left.step(1 / 60);
  const turn = Math.atan2(Math.sin(left.yaw - y0), Math.cos(left.yaw - y0));
  assert.ok(turn > 0.05, `A should increase yaw, got ${turn}`);
  const right = createTraveler();
  right.setKeys(["KeyW"]);
  for (let i = 0; i < 20; i++) right.step(1 / 60);
  const r0 = right.yaw;
  right.setKeys(["KeyW", "KeyD"]);
  for (let i = 0; i < 20; i++) right.step(1 / 60);
  const turnRight = Math.atan2(Math.sin(right.yaw - r0), Math.cos(right.yaw - r0));
  assert.ok(turnRight < -0.05, `D should decrease yaw, got ${turnRight}`);
});

function fakeContext() {
  return {
    config,
    events: { on: () => () => {}, emit: () => {} },
    signal: new AbortController().signal,
    now: () => 0,
    getService: () => {
      throw new Error("missing");
    },
    metrics: new MetricsStore(),
  };
}

function blankFrame(): FrameContext {
  return {
    frame: 1,
    time: 0,
    delta: 1 / 60,
    fixedDelta: 1 / 60,
    alpha: 1,
    signal: new AbortController().signal,
    budgets: { cpuMs: 2, gpuMs: 4, uploadMb: 1, memoryMb: 64, bandwidthMb: 2 },
  };
}

function fakeService(id: string, dependencies: string[], seen: string[], fail = false): EngineService {
  let health: ServiceHealth = { status: "starting" };
  const metrics: ServiceMetrics = { id, lastMs: 0, avgMs: 0, budgetMs: 1, invocations: 0 };
  return {
    id,
    dependencies,
    async initialize() {
      seen.push(`${id}:init`);
      if (fail) {
        health = { status: "failed", message: "injected" };
        throw new Error("injected");
      }
      health = { status: "healthy" };
    },
    update() {},
    getHealth: () => health,
    getMetrics: () => metrics,
    async dispose() {
      seen.push(`${id}:dispose`);
      health = { status: "disposed" };
    },
  };
}
