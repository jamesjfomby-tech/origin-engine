import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { sampleHeight } from "../packages/terrain/src/index.ts";
import { HorizonLadder } from "../packages/terrain/src/horizon.ts";
import { PLANT_STRIDE, PlantField, canopyShell, forestDensity, generatePlants } from "../packages/vegetation/src/plants.ts";
import { CanopyView, PlantView, bandShares, plantBands, plantMatrix } from "../packages/renderer/src/plants.ts";
import { ThreeBackend } from "../packages/renderer/src/three.ts";
import { PLANT_LEVELS, VisualQuality } from "../packages/renderer/src/visual.ts";

const height = (x: number, z: number) => sampleHeight(x, z, 7);
const forest = { seed: 7 };
const opts = { forest, height };
const kinds = (f: PlantField) => {
  const n = [0, 0, 0, 0];
  for (const c of f.cells.values()) for (let i = 0; i < c.count; i++) n[c.plants[i * PLANT_STRIDE]!]!++;
  return n;
};

test("plants are the same in a cell however the player got there: walking or teleporting", () => {
  const walk = new PlantField({ ...opts, radius: 160 });
  for (let x = -260; x <= 900; x += 20) walk.update(x, 0, { maxCells: 40 });
  const jump = new PlantField({ ...opts, radius: 160 });
  jump.update(900, 0, {});
  let compared = 0;
  for (const [key, c] of jump.cells) {
    const w = walk.cells.get(key);
    if (!w) continue;
    assert.deepEqual([...w.plants], [...c.plants], key);
    compared++;
  }
  assert.ok(compared > 50, `${compared} cells compared`);
  const n = kinds(jump);
  assert.ok(n.every((k) => k > 0), `every kind grows: ${n}`);
  // Trees only where the forest is; ferns only under it.
  for (const c of jump.cells.values()) for (let i = 0; i < c.count; i++) {
    const o = i * PLANT_STRIDE, k = c.plants[o]!, x = c.plants[o + 1]!, z = c.plants[o + 3]!;
    const f = forestDensity(x, z, height(x, z), forest);
    if (k <= 1) assert.ok(f > 0, "a tree outside the forest");
    if (k === 3) assert.ok(f > 0.4, "a fern outside the forest");
  }
});

test("cells fill nearest first within the budget, and moving never throws work away", () => {
  const f = new PlantField({ ...opts, radius: 200 });
  const s = f.update(0, 0, { maxCells: 5 });
  assert.equal(s.made, 5);
  const d = (c: { cx: number; cz: number }) => Math.hypot((c.cx + 0.5) * 32, (c.cz + 0.5) * 32);
  const made = [...f.cells.values()].map(d);
  assert.ok(Math.max(...made) < 70, `nearest first: ${made.map((v) => v.toFixed(0))}`);
  const born = new Map([...f.cells].map(([k, c]) => [k, c.born]));
  f.update(6, 0, { maxCells: 5 });
  for (const [k, b] of born) assert.equal(f.cells.get(k)?.born, b, "a resident cell is never remade by a move");
  while (f.update(6, 0, { maxCells: 50 }).coverage < 1);
  assert.equal(f.stats()!.coverage, 1);
  f.update(2000, 0, { maxCells: 0 });
  assert.equal(f.cells.size, 0, "everything far behind is let go");
});

test("nothing grows in water, on dug ground or trees on cliffs; an edit regrows its cells first", () => {
  const wet = (x: number) => x < 0;
  const f = new PlantField({ ...opts, exclude: (x) => wet(x), radius: 150 });
  f.update(0, 0, {});
  for (const c of f.cells.values()) for (let i = 0; i < c.count; i++) assert.ok(c.plants[i * PLANT_STRIDE + 1]! >= 0);
  assert.ok(f.stats()!.skipped.excluded > 0);

  // A pit dug in the densest forest near the start: plants already there stay until their
  // cells are regrown, then are gone.
  let px = 0, pz = 0, best = -1;
  for (let x = -400; x <= 400; x += 8) for (let z = -400; z <= 400; z += 8) {
    const v = forestDensity(x, z, height(x, z), forest);
    if (v > best) { best = v; px = x; pz = z; }
  }
  assert.ok(best > 0.9, `a dense forest near the start (${best})`);
  let pit = false;
  const ground = (x: number, z: number) => height(x, z) - (pit && Math.hypot(x - px, z - pz) < 12 ? 3 : 0);
  const g = new PlantField({ ...opts, ground, radius: 150 });
  g.update(px, pz, {});
  const inPit = (fd: PlantField) => {
    let n = 0;
    for (const c of fd.cells.values()) for (let i = 0; i < c.count; i++) if (Math.hypot(c.plants[i * PLANT_STRIDE + 1]! - px, c.plants[i * PLANT_STRIDE + 3]! - pz) < 12) n++;
    return n;
  };
  const before = inPit(g);
  assert.ok(before > 0, "plants grew where the pit will be");
  pit = true;
  assert.ok(g.invalidate(px, pz, 12) >= 1);
  g.update(px, pz, { maxCells: 0 });
  assert.equal(inPit(g), before, "nothing regrows with no budget");
  g.update(px, pz, { maxCells: 4 });
  assert.equal(inPit(g), 0, "the pit's cells are regrown first, without the plants in the pit");
  assert.ok(g.stats()!.skipped.edited > 0 && g.stats()!.regrown >= 1);

  const cliff = (x: number, z: number) => (x > 20 ? x * 2 : 0) + z * 0;
  const steep = generatePlants(1, 0, { forest: { seed: 1, treeLine: [999, 1000], scale: 1e9 }, height: cliff, cellSize: 32, perCell: { trees: 40, bushes: 0, ferns: 0 } });
  for (let i = 0; i < steep.count; i++) assert.ok(steep.plants[i * PLANT_STRIDE + 1]! <= 21, "no tree on the 2:1 slope");
});

test("the canopy shell stands where the forest is and sinks under the ground where it is not", () => {
  const shell = canopyShell(forest, height, (x) => x > 5000);
  let dense = 0, open = 0;
  for (let x = -1500; x < 1500; x += 37) for (let z = -1500; z < 1500; z += 41) {
    const h = height(x, z), f = forestDensity(x, z, h, forest), c = shell.height(x, z);
    if (f >= 0.55) { assert.ok(Math.abs(c - (h + 11)) < 1e-9); dense++; }
    if (f < 0.08) { assert.ok(c < h); open++; }
    assert.ok(c <= h + 11 + 1e-9 && c >= h - 3 - 1e-9);
  }
  assert.ok(dense > 20 && open > 20, `${dense} dense, ${open} open samples`);
  assert.ok(shell.height(6000, 0) < height(6000, 0), "nothing over excluded ground");
});

test("plant levels: lower levels end models nearer, and the bands follow", () => {
  for (let i = 1; i < PLANT_LEVELS.length; i++) {
    const a = PLANT_LEVELS[i - 1]!, b = PLANT_LEVELS[i]!;
    assert.ok(b.trees <= a.trees && b.bushes <= a.bushes && b.ferns <= a.ferns && b.detail <= a.detail);
  }
  const l = PLANT_LEVELS[1]!;
  assert.deepEqual(plantBands(l, 10), [0, 2, 4, 5]);
  assert.deepEqual(plantBands(l, l.detail + 1), [1, 3, 4, -1]);
  assert.deepEqual(plantBands(l, l.trees + 1), [-1, -1, -1, -1]);
  const vq = new VisualQuality([{ id: "plants", label: "Trees", levels: PLANT_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  vq.follow(4, 1, "over budget", "cut");
  assert.equal(vq.level("plants"), 3);
  const m = new Float32Array(16);
  plantMatrix(m, 0, 3, 4, 5, 2, 0.7);
  const ref = new THREE.Matrix4().compose(new THREE.Vector3(3, 4, 5), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.7), new THREE.Vector3(2, 2, 2));
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(m[i]! - ref.elements[i]!) < 1e-6, `element ${i}`);
});

function worldStub() {
  const scene = new THREE.Scene();
  const ground = new THREE.Group();
  scene.add(ground);
  return { scene, ground, grass: new THREE.Group(), sky: null, sunLight: new THREE.DirectionalLight(), hemiLight: new THREE.HemisphereLight(), base: { sun: 1, hemi: 1, fogFar: 1 } } as any;
}

test("instances persist: only changed cells are written, slots are reused, and models follow distance", () => {
  const f = new PlantField({ ...opts, radius: 320 });
  f.update(-260, 0, {});
  const w = worldStub();
  const view = new PlantView({ THREE, backend: "webgl2" } as any, w, f, { casts: true });
  view.setLevel(PLANT_LEVELS[0]!);
  const first = view.sync(-260, 0);
  const expect = [0, 0, 0, 0, 0, 0];
  for (const c of f.cells.values()) {
    const d = Math.hypot((c.cx + 0.5) * 32 + 260, (c.cz + 0.5) * 32);
    const bands = plantBands(PLANT_LEVELS[0]!, d);
    for (let i = 0; i < c.count; i++) { const m = bands[c.plants[i * PLANT_STRIDE]! as 0]; if (m >= 0) expect[m]!++; }
  }
  assert.deepEqual(view.stats.instances, expect);
  assert.equal(first, expect.reduce((a, b) => a + b, 0));
  assert.equal(view.meshes.length, 6, "six draw calls whatever the count");
  assert.ok(view.meshes[0].count >= expect[0]! && view.meshes[0].userData.casts && !view.meshes[5].userData.casts);
  assert.ok(view.meshes[0].instanceMatrix.array.length / 16 >= expect[0]!, "the buffer grew past 256 when needed");

  // Standing still, or stepping back and forth 3 m on band edges: nothing is rewritten.
  assert.equal(view.sync(-260, 0), 0);
  assert.equal(view.sync(-257, 0) + view.sync(-263, 0) + view.sync(-260, 0), 0, "hysteresis");

  // Walk 200 m: cells cross bands and some leave; slots are reused rather than piled up.
  const high0 = view.meshes.map((m: any) => m.count);
  let writes = 0;
  for (let x = -260; x <= -60; x += 10) {
    f.update(x, 0, { maxCells: 20 });
    writes += view.sync(x, 0);
  }
  assert.ok(writes > 0 && view.stats.released > 0);
  const live = view.stats.instances.reduce((a, b) => a + b, 0);
  const high = view.meshes.reduce((a: number, m: any) => a + m.count, 0);
  assert.ok(high <= Math.max(live * 1.6, high0.reduce((a: number, b: number) => a + b, 0) * 1.6), `slots reused: ${high} slots for ${live} plants`);
  // A released slot draws nothing (a zero matrix).
  const m0 = view.meshes[0];
  let zero = 0;
  for (let i = 0; i < m0.count; i++) if (m0.instanceMatrix.array[i * 16 + 15] === 0) zero++;
  assert.equal(zero, m0.count - view.stats.instances[0]!);

  // Warming draws every model once, invisibly, so none compiles mid-play; then back to normal.
  view.setLevel(PLANT_LEVELS[3]!);
  view.sync(-60, 0);
  const empty = view.meshes.findIndex((m: any) => m.count === 0);
  assert.ok(empty >= 0, "a model with no instances at the lowest level");
  view.warm(true);
  assert.ok(view.meshes.every((m: any) => m.count >= 1));
  assert.equal(view.meshes[empty].instanceMatrix.array[15], 0, "the warm instance is a zero matrix: nothing shows");
  view.sync(-60, 0);
  assert.ok(view.meshes.every((m: any) => m.count >= 1), "sync keeps it while warming");
  view.warm(false);
  assert.equal(view.meshes[empty].count, 0);

  // A lower level: the same field, models end nearer.
  view.setLevel(PLANT_LEVELS[3]!);
  view.sync(-60, 0);
  assert.equal(view.stats.instances[5], 0, "no ferns at the lowest level");
  view.dispose();
  assert.equal(w.scene.getObjectByName("plants"), undefined);
});

test("the canopy is drawn outside the ground the probe measures, with a hole the models fill", () => {
  const b = new ThreeBackend(THREE, { localClippingEnabled: false } as any, "webgl2", "", null as any);
  const w = worldStub();
  const shell = canopyShell(forest, height);
  const ladder = new HorizonLadder(0, 0, { height: shell.height, color: shell.color, levels: 3, gridCells: 16, baseSpacing: 16 });
  const view = new CanopyView(b, w, ladder);
  assert.equal(w.ground.children.length, 0, "no canopy mesh in the world's ground");
  assert.equal(view.group.children.length, 3);
  view.setHole(100, 50, 200);
  const planes = view.group.children[0].material.clippingPlanes;
  const half = Math.abs(planes[1].constant) - 100;
  assert.ok(half * Math.SQRT2 <= 200, "the hole's corners are inside the models' circle: nothing is left bare");
  assert.ok(half > 130);
});

test("vegetation share per distance band, from mask pixels", () => {
  const px: number[] = [];
  const add = (d: number, veg: boolean, n: number) => { for (let i = 0; i < n; i++) px.push(Math.round((d / 1000) * 255), veg ? 255 : 0, 255, 255); };
  add(50, true, 30); add(50, false, 70);
  add(600, true, 20); add(600, false, 20);
  for (let i = 0; i < 10; i++) px.push(0, 0, 0, 0); // sky
  const s = bandShares(px, 1000, [0, 100, 500, 1000]);
  assert.deepEqual(s.map((b) => [b.pixels, b.vegetation, b.share]), [[100, 30, 0.3], [0, 0, 0], [40, 20, 0.5]]);
});
