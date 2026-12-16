import assert from "node:assert/strict";
import test from "node:test";
import { VegetationService } from "../packages/vegetation/src/index.ts";
import { GrassField } from "../packages/vegetation/src/field.ts";
import { RebuildingGrass } from "../packages/vegetation/src/baseline.ts";
import { HorizonLadder, ChunkStreamer } from "../packages/terrain/src/horizon.ts";
import { sampleHeight } from "../packages/terrain/src/index.ts";

const height = (x: number, z: number) => sampleHeight(x, z, 7);

test("grass placement is keyed to the world, so a warp cannot shuffle blades", async () => {
  const veg = new VegetationService();
  await veg.initialize();
  const key = (b: { x: number; z: number }) => `${b.x.toFixed(3)},${b.z.toFixed(3)}`;
  const inside = (b: { x: number; z: number }) => Math.abs(b.x - 8) < 12 && Math.abs(b.z - 8) < 12;
  const before = new Set(veg.instances.filter(inside).map(key));
  veg.warp(16, 16);
  const after = new Set(veg.instances.filter(inside).map(key));
  assert.ok(before.size > 10);
  assert.deepEqual([...after].sort(), [...before].sort());
});

test("a grass cell is the same every time it is generated", () => {
  const a = new GrassField({ height, seed: 3 });
  const b = new GrassField({ height, seed: 3 });
  assert.deepEqual([...a.generateCell(12, -40).blades], [...b.generateCell(12, -40).blades]);
});

test("grass stays filled while moving and is already full when the player stops", () => {
  const field = new GrassField({ height, cellSize: 16, radius: 96 });
  const naive = new RebuildingGrass(new GrassField({ height, cellSize: 16, radius: 96 }), 4);
  const budget = { maxCells: 1 }; // identical, deliberately tight, per-frame work for both
  let x = 0;
  const z = 0;
  // Warm-up while standing still, as a game does at spawn.
  for (let f = 0; f < 240; f++) {
    field.update(x, z, budget);
    naive.update(x, z, budget);
  }
  let fieldMoving = 0;
  let naiveMoving = 0;
  const frames = 600; // 10 s walking at 7 m/s, 60 fps
  for (let f = 0; f < frames; f++) {
    x += 7 / 60;
    field.update(x, z, budget, 7, 0);
    naive.update(x, z, budget);
    fieldMoving += field.coverage(x, z, 40);
    naiveMoving += naive.coverage(x, z, 40);
  }
  fieldMoving /= frames;
  naiveMoving /= frames;
  assert.ok(fieldMoving > 0.97, `field coverage while moving ${fieldMoving}`);
  assert.ok(naiveMoving < 0.5, `baseline coverage while moving ${naiveMoving}`);
  // Stop: how many frames until the near field is full?
  assert.equal(field.coverage(x, z, 40), 1);
  let naiveFrames = 0;
  while (naive.coverage(x, z, 40) < 1 && naiveFrames < 1000) {
    naive.update(x, z, budget);
    naiveFrames++;
  }
  console.log(`grass coverage while moving: field ${(fieldMoving * 100).toFixed(1)}%, baseline ${(naiveMoving * 100).toFixed(1)}%; baseline frames to fill after stopping ${naiveFrames}`);
  assert.ok(naiveFrames > 30, `baseline needed ${naiveFrames} frames after stopping`);
});

test("changing grass density keeps old cells drawn until their replacements exist", () => {
  const field = new GrassField({ height, radius: 48, bladesPerCell: 100 });
  field.update(0, 0, { maxCells: 1000 });
  const resident = field.cells.size;
  field.setBladesPerCell(40);
  field.update(0, 0, { maxCells: 2 });
  assert.equal(field.cells.size, resident);
  assert.equal(field.coverage(0, 0), 1);
});

test("the horizon ladder never leaves a hole, even at speed on a tiny budget", () => {
  const ladder = new HorizonLadder(0, 0, { height, levels: 6, gridCells: 64, baseSpacing: 2 });
  // Same horizon distance for both: uniform chunks have to reach as far as the ladder does.
  const chunks = new ChunkStreamer({ height, chunkSize: 64, resolution: 4, viewChunks: 30 });
  const budget = { maxVertices: ladder.stride * 2 };
  chunks.update(0, 0, { maxVertices: 1e9 }); // the baseline starts fully loaded
  const horizon = ladder.horizon();
  assert.ok(horizon > 1500);
  let x = 0;
  let z = 0;
  let checks = 0;
  let ladderHoles = 0;
  let chunkHoles = 0;
  for (let f = 0; f < 1200; f++) {
    x += 60 / 60; // 60 m/s, a fast mount or flight
    z -= 20 / 60;
    ladder.update(x, z, budget);
    chunks.update(x, z, budget);
    assert.equal(ladder.displayed.length, 6);
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      for (const r of [10, 120, 480, 1000, 1700]) {
        const px = x + Math.cos(ang) * r;
        const pz = z + Math.sin(ang) * r;
        checks++;
        if (!ladder.covers(px, pz)) ladderHoles++;
        if (!chunks.covers(px, pz)) chunkHoles++;
      }
    }
    // Far points up to the horizon are covered too.
    assert.ok(ladder.covers(x + horizon * 0.98, z));
  }
  assert.equal(ladderHoles, 0);
  console.log(`ladder holes 0 of ${checks}; chunk baseline holes ${chunkHoles} (${((chunkHoles / checks) * 100).toFixed(1)}%)`);
  assert.ok(chunkHoles / checks > 0.01, `baseline hole rate ${chunkHoles / checks}`);
});

test("ladder detail follows the traveler once it has budget", () => {
  const ladder = new HorizonLadder(0, 0, { height, levels: 5, gridCells: 32, baseSpacing: 2 });
  ladder.update(500, 500, { maxVertices: ladder.stride * 2 });
  assert.ok(ladder.detailAt(500, 500) > 0);
  for (let i = 0; i < 200; i++) ladder.update(500, 500, { maxVertices: ladder.stride * 4 });
  assert.equal(ladder.detailAt(500, 500), 0);
  assert.deepEqual(ladder.pendingLevels(), []);
});
