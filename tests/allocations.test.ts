/**
 * No allocations per frame on hot paths (slice 49, spec section 25.2), counted over a measured
 * route. Each limit is a few times what was measured, and far below what the code allocated
 * before. What is left is mostly numbers the JavaScript engine boxes when a call is not inlined.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Crowd } from "../packages/animation/src/characters.ts";
import { CHARACTER_MODELS, modelRig } from "../packages/animation/src/models.ts";
import { ParticleField } from "../packages/animation/src/particles.ts";
import { GRAZER, PERSON } from "../packages/animation/src/rigs.ts";
import { LightField } from "../packages/lighting/src/lights.ts";
import { FrameProfiler } from "../packages/observability/src/profiler.ts";
import { CHARACTER_LEVELS, LIGHT_LEVELS, PARTICLE_LEVELS } from "../packages/renderer/src/visual.ts";
import { HorizonLadder } from "../packages/terrain/src/horizon.ts";
import { VoxelWorld } from "../packages/voxel/src/world.ts";
import { bytesPerCall, floorBytes } from "./support/alloc.ts";

/** Bytes a frame may allocate. */
const within = (name: string, bytes: number, limit: number) => assert.equal(bytes <= limit, true, `${name}: ${Math.round(bytes)} bytes a frame, limit ${limit}`);

test("the counter sees an allocation, and adds next to nothing itself", () => {
  within("nothing", floorBytes(), 64);
  let keep: number[] = [];
  const seen = bytesPerCall((i) => { keep = [i, i, i, i, i, i, i, i]; });
  assert.equal(seen > 60, true, `${seen}`);
  assert.equal(keep.length, 8);
});

test("walking over finished ground allocates almost nothing", () => {
  const world = new VoxelWorld({ spec: { seed: 7 }, levels: 4, cells: 16, radius: 2, now: () => 0 }), budget = { ms: 1 };
  for (let i = 0; i < 5; i++) world.update(0, 0, 0, budget);
  assert.equal(world.stats.ready, world.stats.desired);
  // 1 m along and back: within a chunk, as nearly every frame of a walk is. It was 13,700 to 48,800.
  within("ground", bytesPerCall((i) => world.update((i % 10) * 0.1, 0, 0, budget)), 1000);
  const ladder = new HorizonLadder(0, 0, { height: () => 0, color: () => [0, 0, 0], levels: 4, gridCells: 16, baseSpacing: 16 }), rows = { maxVertices: 4096 };
  within("horizon", bytesPerCall((i) => ladder.update((i % 10) * 0.1, 0, rows)), 800);
});

test("finished ground wakes up for a step into new ground, a dig and a preparation", () => {
  const world = new VoxelWorld({ spec: { seed: 7 }, levels: 3, cells: 16, radius: 1, now: () => 0 }), settle = () => { for (let i = 0; i < 4; i++) world.update(x, 0, 0, { ms: 1 }); };
  let x = 0;
  settle();
  assert.equal(world.update(x, 0, 0, { ms: 1 }), 0);
  const before = world.stats.builtMain;
  x = world.chunkSize(2) * 1.5;
  settle();
  const walked = world.stats.builtMain;
  assert.ok(walked > before && world.stats.ready === world.stats.desired);
  world.edit({ op: "remove", x, y: world.field.surface?.(x, 0) ?? 0, z: 0, r: 2 } as never);
  settle();
  const dug = world.stats.builtMain;
  assert.ok(dug > walked && world.stats.stale === 0);
  world.prepare("camp", x + 900, 0, 0);
  settle();
  assert.ok(world.stats.builtMain > dug && world.readiness(x + 900, 0, 0) === 1);
});

test("three hundred walking characters allocate less than 100 bytes each a frame", () => {
  const models = Object.keys(CHARACTER_MODELS).map((n) => modelRig(n, new Uint8Array(readFileSync(new URL(`../packages/animation/models/${n}.glb`, import.meta.url))), CHARACTER_MODELS[n]!));
  const view = { x: 0, y: 1.8, z: 0, fx: 0, fz: -1 };
  for (const [name, rigs] of [["models", models], ["procedural", [PERSON, GRAZER]]] as const) for (const level of CHARACTER_LEVELS) {
    const crowd = new Crowd(rigs, 400), list = Array.from({ length: 300 }, (_, i) => ({ id: i, rig: i % rigs.length, x: (i % 20) * 3 - 30, y: 0, z: -5 - Math.floor(i / 20) * 5, yaw: 0, color: [1, 1, 1] as [number, number, number] }));
    // It was 364,900 at most. 4,000 frames first: before that, Node 22 measures its compiler (181,497), not this code.
    within(`${name}, ${level.name}`, bytesPerCall(() => { for (const c of list) c.z -= 0.03; crowd.update(list, view, 1 / 60, level); }, { warm: 4000, calls: 30, batches: 20 }), 30000);
  }
});

test("lights, particles and the profiler allocate almost nothing", () => {
  const f = new LightField(LIGHT_LEVELS[0]!), ids = Array.from({ length: 70 }, (_, i) => `l${i}`);
  within("lights", bytesPerCall((i) => { for (let k = 0; k < 70; k++) f.set(ids[k]!, "lantern", k * 3, 2, 3); f.update(i / 60, 1 / 60, 0, 2, 0); }), 800); // 9,300 before
  const p = new ParticleField(PARTICLE_LEVELS[0]!);
  within("particles", bytesPerCall((i) => p.advance(i / 60, 0, 0, 0)), 400);
  const pr = new FrameProfiler(["a", "b"]);
  within("profiler", bytesPerCall(() => { pr.start(); pr.lap(0); pr.lap(1); pr.end(); }), 1000);
});
