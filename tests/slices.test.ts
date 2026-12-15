import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { OriginEngine } from "../packages/core/src/index.ts";
import { missingOwners, SERVICE_OWNERS } from "../packages/core/src/audit.ts";
import { compileMesh } from "../packages/assets/src/compiler.ts";
import { planStream, refineTile, tilesRuntime } from "../packages/streaming/src/index.ts";
import { packInstances, splitImpostors, windOffset } from "../packages/vegetation/src/index.ts";
import { ShaderLibrary } from "../packages/renderer/src/index.ts";
import { lightPlan } from "../packages/lighting/src/index.ts";
import { assignDetail } from "../packages/entities/src/crowd.ts";
import { blendChannels, EffectPool } from "../packages/animation/src/index.ts";
import { findPath, stepDirect } from "../packages/navigation/src/index.ts";
import { combatCue, stepCamera, steer } from "../packages/accessibility/src/index.ts";
import { commitQuest, filterInputs, onDisconnect, reconcile, selectInterest, stepSim } from "../packages/networking/src/index.ts";
import { guardPlan } from "../packages/intelligence/src/global.ts";
import { acceptPolicy, signPolicy } from "../packages/intelligence/src/collective.ts";
import { advise, auditRoute, imageDelta } from "../packages/intelligence/src/quality.ts";
import {
  definePlugin,
  findSecrets,
  licenseAllowed,
  preserveGameplay,
  qualificationReport,
  telemetryPayload,
  validateConfig,
} from "../packages/sdk/src/index.ts";
import { selectBackend } from "../packages/webgpu/src/index.ts";

const blocked = (x: number, z: number) => x === 1 && z === 0;

test("streaming refines detail without dropping the coarse horizon", () => {
  const plan = planStream(0, 0, 0, -8, ["stale"]);
  assert.equal(plan.keep.some((request) => request.id === "coarse-horizon"), true);
  assert.equal(plan.cancelled.includes("stale"), true);
  const parent = plan.keep.find((request) => request.level === 1)!;
  const children = refineTile(parent);
  assert.equal(children.length, 4);
  assert.ok(children.every((child) => child.level === parent.level + 1));
  assert.equal(tilesRuntime().bundled, true);
  assert.equal(tilesRuntime().optional, true);
});

test("vegetation packs an instance buffer, wind, and far impostors", () => {
  const grass = [
    { x: 0, y: 1, z: 0, scale: 1 },
    { x: 40, y: 1, z: 0, scale: 1 },
  ];
  const packed = packInstances(grass);
  assert.equal(packed.length, 10);
  assert.equal(packed[0], 0);
  assert.notEqual(windOffset(packed[4]!, 1), windOffset(packed[4]!, 0));
  const split = splitImpostors(grass, 0, 0, 20);
  assert.equal(split.clusters.length, 1);
  assert.equal(split.impostors.length, 1);
});

test("the asset compiler emits a smaller lod inside the original bounds", () => {
  const compiled = compileMesh(
    {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
    },
    "region-1",
  );
  assert.ok(compiled.lodBytes < compiled.bytes);
  assert.equal(compiled.lodIndices.length > 0, true);
  assert.equal(compiled.bounds.min[0], 0);
  assert.equal(compiled.bounds.max[0], 1);
  assert.equal(compiled.version, "region-1");
});

test("shader discovery warms a route before first use", () => {
  const shaders = new ShaderLibrary();
  const found = shaders.discover([{ shader: "water.lit" }, { shader: "foliage.lit" }]);
  assert.deepEqual(found, ["water.lit", "foliage.lit"]);
  shaders.warm(found);
  assert.equal(shaders.use("water.lit").stallMs, 0);
  assert.equal(shaders.stalls, 0);
});

test("weather cannot drop combat readability", () => {
  for (const weather of ["clear", "rain", "storm"] as const) {
    const plan = lightPlan(weather, weather !== "clear");
    assert.equal(plan.readable, true);
    assert.ok(plan.key >= 0.5);
  }
  assert.equal(lightPlan("storm", false).shadows, "cached");
  assert.equal(lightPlan("storm", true).shadows, "dynamic");
});

test("crowd budget keeps the selected target at full detail", () => {
  const assigned = assignDetail(
    [
      { id: "hero", distance: 90, selected: true },
      { id: "near", distance: 4, selected: false },
      { id: "also", distance: 8, selected: false },
      { id: "far", distance: 100, selected: false },
    ],
    1,
  );
  assert.equal(assigned.find((row) => row.id === "hero")?.detail, "full");
  assert.equal(assigned.find((row) => row.id === "near")?.detail, "full");
  assert.equal(assigned.find((row) => row.id === "also")?.detail, "impostor");
  assert.equal(assigned.find((row) => row.id === "far")?.detail, "hidden");
});

test("animation blends and the effect pool does not grow past its cap", () => {
  assert.deepEqual(blendChannels([0, 10], [10, 0], 0.5), [5, 5]);
  const pool = new EffectPool(1);
  const first = pool.acquire();
  assert.equal(pool.acquire(), null);
  pool.release(first!.id);
  const second = pool.acquire();
  assert.equal(second?.reused, true);
  assert.equal(pool.size(), 1);
});

test("navigation reaches a goal without entering a blocked cell", () => {
  const path = findPath({ x: 0, z: 0 }, { x: 2, z: 0 }, blocked);
  assert.ok(path);
  assert.equal(path!.at(-1)?.x, 2);
  assert.equal(path!.some((cell) => blocked(cell.x, cell.z)), false);
  const direct = stepDirect({ x: 0, z: 0 }, { x: 2, z: 0 }, blocked);
  assert.equal(blocked(direct.x, direct.z), false);
});

test("camera, one-handed steer, and combat cues do not depend on streaming", () => {
  const next = stepCamera({ yaw: 0, pitch: 0 }, { yaw: 1, pitch: 2 }, 1, 0.5);
  assert.equal(next.yaw, 0.5);
  assert.equal(next.pitch, 0.8);
  const settings = { left: "KeyA", right: "KeyD", oneHanded: true, motionScale: 1, uiScale: 1, reducedMotion: true };
  assert.equal(steer(settings, new Set(["KeyA"])), 1);
  assert.equal(steer(settings, new Set(["KeyW"])), -1);
  assert.equal(combatCue(true, true), "banner");
});

test("interest, packet loss, and disconnect keep committed progression", () => {
  const visible = selectInterest({ x: 0, z: 0 }, [{ id: "a", x: 1, z: 1 }, { id: "b", x: 40, z: 0 }], 10);
  assert.deepEqual(visible.map((entity) => entity.id), ["a"]);
  const inputs = [0, 1, 2, 3].map((seq) => ({ seq, tick: seq, ax: 1, az: 0 }));
  let random = 0;
  const delivered = filterInputs(inputs, 0.5, () => {
    random += 0.34;
    return random % 1;
  });
  assert.ok(delivered.length < inputs.length);
  let authority = { tick: 0, x: 0, z: 0, vx: 0, vz: 0 };
  for (const input of delivered.slice(0, 1)) authority = stepSim(authority, input, 0.1);
  const pending = delivered.filter((input) => input.tick >= authority.tick);
  const predicted = reconcile(authority, pending, 0.1);
  assert.equal(predicted.tick >= authority.tick, true);
  const committed = commitQuest({ quests: { bell: "open" } }, "bell");
  assert.equal(onDisconnect(committed).quests.bell, "done");
});

test("a local win that blows the frame limit is rolled back", () => {
  assert.equal(guardPlan(4, 9, 6).accept, false);
  assert.equal(guardPlan(4, 5, 6).accept, true);
});

test("collective policy applies only with consent and a matching seal", () => {
  const policy = signPolicy("2026.1", "terrain.tiles");
  assert.equal(acceptPolicy(policy, false).applied, false);
  assert.equal(acceptPolicy({ ...policy, seal: "deadbeef" }, true).applied, false);
  assert.equal(acceptPolicy(policy, true).strategyId, "terrain.tiles");
});

test("visual audit catches missing ground and engineering advice does not deploy code", () => {
  assert.equal(auditRoute([{ x: 0, z: 0, coverage: 1 }]).ok, true);
  assert.equal(auditRoute([{ x: 1, z: 2, coverage: 0.4 }]).defects[0], "missing terrain at 1,2");
  const delta = imageDelta(new Uint8Array([0, 0, 0, 0]), new Uint8Array([255, 255, 255, 255]));
  assert.ok(delta > 0.9);
  const advice = advise([{ service: "terrain", method: "mesh", ms: 6, frame: 12 }], 1);
  assert.equal(advice?.deploysCode, false);
  assert.match(advice?.reproduction ?? "", /frame 12/);
});

test("sdk config, plugin, secrets, consent, gameplay, and qualification", async () => {
  assert.equal(validateConfig({ targetFPS: 10, optimization: "adaptive", visualIntegrity: "strict", localLearning: true, collectiveLearning: false }).length > 0, true);
  assert.equal(validateConfig({ targetFPS: 60, optimization: "adaptive", visualIntegrity: "strict", localLearning: true, collectiveLearning: false }).length, 0);
  assert.equal(definePlugin({ id: "roads", strategies: ["terrain.tiles"] }).id, "roads");
  assert.equal(findSecrets("key AKIAIOSFODNN7EXAMPLE").length, 1);
  assert.equal(licenseAllowed("GPL-3.0", new Set(["Apache-2.0"])), false);
  assert.equal(telemetryPayload(false, { x: 1, z: 2 }), null);
  const kept = preserveGameplay(
    { content: ["bellcrypt"], progression: { chapter: 2 } },
    { content: ["bellcrypt"], progression: { chapter: 2 } },
  );
  const dropped = preserveGameplay(
    { content: ["bellcrypt"], progression: { chapter: 2 } },
    { content: [], progression: { chapter: 1 } },
  );
  assert.equal(kept.ok, true);
  assert.equal(dropped.ok, false);
  const report = qualificationReport({
    version: "0.3.0",
    hardwareClass: "desktop",
    seed: 35,
    settings: "strict",
    frames: [16, 16, 18],
  });
  assert.equal(report.procedure.length, 3);
  assert.equal(selectBackend().backend, "webgl");
  const engine = await OriginEngine.create({
    targetFPS: 60,
    optimization: "adaptive",
    visualIntegrity: "strict",
    localLearning: false,
    collectiveLearning: false,
  });
  await engine.loadWorld({ name: "Hello", seed: 1 });
  assert.equal(engine.step(1 / 60).coverage, 1);
  assert.deepEqual(missingOwners(Object.keys(engine.snapshot().health)), []);
  assert.equal(SERVICE_OWNERS.terrain, "continuous terrain");
  await engine.dispose();
});

test("public files let an outside developer clone, build, and test", () => {
  for (const file of ["README.md", "LICENSE", "CONTRIBUTING.md", "GOVERNANCE.md", "package.json"]) {
    assert.equal(fs.existsSync(new URL(`../${file}`, import.meta.url)), true);
  }
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(readme, /npm test/);
  assert.match(readme, /OriginEngine.create/);
});
