import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { sampleHeight } from "../packages/terrain/src/index.ts";
import { FloodMap } from "../packages/water/src/flood.ts";
import { WaterView } from "../packages/renderer/src/water.ts";
import { WATER_LEVELS } from "../packages/renderer/src/visual.ts";

// A slope with two bowls: one 3 m deep, one 0.8 m deep.
const bowl = (x: number, z: number, cx: number, r: number, d: number) => {
  const q = Math.hypot(x - cx, z) / r;
  return q < 1 ? -d * (1 - q * q) : 0;
};
const ground = (x: number, z: number) => 10 + bowl(x, z, -40, 24, 3) + bowl(x, z, 40, 20, 0.8);
const map = (extra = {}) => new FloodMap(ground, { cell: 2, extent: [-100, -60, 100, 60], ...extra });

test("pools form only in hollows, under their spill point, and never deeper than a player wades", () => {
  const f = map();
  assert.equal(f.pools.length, 2);
  const deep = f.pools.find((p) => p.x < 0)!, shallow = f.pools.find((p) => p.x > 0)!;
  assert.ok(Math.abs(deep.depth - 1.2) < 1e-6, "capped at 1.2 m though the bowl holds 3 m");
  assert.ok(shallow.depth > 0.6 && shallow.depth < 0.8, `below the rim: ${shallow.depth}`);
  assert.equal(new FloodMap((x) => x * 0.1, { cell: 2, extent: [-50, -50, 50, 50] }).pools.length, 0, "a slope holds no water");
  assert.equal(map({ exclude: (x: number) => x < 0 }).pools.length, 1, "lakes are left alone");
  assert.throws(() => map({ cell: 0 }), /positive cell/);
  assert.throws(() => new FloodMap(ground, { cell: 10, extent: [0, 0, 10, 10] }), /two cells/);
});

test("the level rises with the fill, is dry at none and outside, and follows the ground", () => {
  const f = map(), p = f.pools.find((q) => q.x < 0)!;
  assert.equal(f.levelAt(p.x, p.z, 0), null);
  let last = -Infinity;
  for (const fill of [0.1, 0.5, 1]) {
    const y = f.levelAt(p.x, p.z, fill)!;
    assert.ok(Math.abs(y - (p.floor + p.depth * fill)) < 1e-9 && y > last);
    last = y;
  }
  assert.equal(f.levelAt(0, 0, 1), null);
  assert.equal(f.levelAt(5000, 0, 1), null);
  for (let x = -70; x < 70; x += 1.7) {
    const y = f.levelAt(x, 3, 1);
    if (y !== null) assert.ok(y > ground(x, 3) && y - ground(x, 3) <= 1.2 + 0.1);
  }
});

test("on the showcase's terrain every pool is inside its rim and at most 1.2 m deep, the same each time", () => {
  const h = (x: number, z: number) => sampleHeight(x, z, 7);
  const make = () => new FloodMap(h, { cell: 6, extent: [-900, -900, 900, 900] });
  const f = make();
  assert.ok(f.pools.length > 10);
  assert.deepEqual(f.pools, make().pools);
  const m = f.mesh();
  assert.ok(m.depth.length === m.pool.length && m.positions.length === m.depth.length * 3);
  for (let i = 0; i < m.depth.length; i++) assert.ok(m.depth[i]! <= m.pool[i]! + 1e-3 && m.pool[i]! <= 1.2 + 1e-6);
  // Every edge of the mesh's outline is on the bank: no pool ends in mid-air.
  const edges = new Map<string, [number, number, number]>();
  for (let t = 0; t < m.indices.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = m.indices[t + e]!, b = m.indices[t + ((e + 1) % 3)]!, k = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(k, [a, b, (edges.get(k)?.[2] ?? 0) + 1]);
  }
  for (const [a, b, n] of edges.values()) if (n === 1) assert.ok(m.depth[a]! <= 1e-3 && m.depth[b]! <= 1e-3, `open water at an edge: ${m.depth[a]}`);
});

function view(backend: string, props?: Map<any, any>) {
  const f = map(), scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#fff", 1, 2);
  const source = { bodies: [], cascades: [], mesh: () => ({ positions: new Float32Array(9), depth: new Float32Array(3), indices: new Uint32Array([0, 1, 2]) }) };
  const renderer = { properties: props && { get: (m: any) => props.get(m) } };
  const v = new WaterView({ THREE, backend, renderer } as any, { scene } as any, source as any, { floods: f.mesh() });
  return { f, v, scene };
}

test("the drawn flood follows the fill, costs nothing while it stands still, and hides when dry", () => {
  for (const backend of ["webgl2", "webgpu"]) {
    const { f, v } = view(backend);
    v.setLevel(WATER_LEVELS[0]!);
    assert.equal(v.floods.visible, false);
    const full = f.mesh(), y = v.floods.geometry.attributes.position.array;
    assert.equal(v.flood(1), true);
    assert.ok(v.floods.visible);
    assert.deepEqual([...y], [...full.positions]);
    assert.equal(v.flood(1.0001), false, "no work for a flood that stands still");
    v.flood(0.5);
    assert.ok(Math.abs(y[1] - (full.positions[1]! - full.pool[0]! * 0.5)) < 1e-5);
    v.flood(0);
    assert.equal(v.floods.visible, false);
    v.warm(true);
    assert.ok(v.floods.visible, "compiled on the loading screen");
    v.warm(false);
    assert.equal(v.floods.visible, false);
    assert.equal(v.floods.material.isShaderMaterial === true, backend === "webgl2");
    v.dispose();
  }
});

test("a flood shader that does not compile leaves plain water, not no water", () => {
  const props = new Map<any, any>();
  const { v } = view("webgl2", props);
  v.setLevel(WATER_LEVELS[3]!);
  v.flood(1);
  props.set(v.floods.material, { currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: "ERROR: 0:1: nope" } } } });
  v.update(new THREE.PerspectiveCamera(), [0, 0, 1, 1], 0);
  assert.equal(v.mode, "plain");
  assert.ok(v.floods.visible && v.floods.material.isMeshBasicMaterial);
});
