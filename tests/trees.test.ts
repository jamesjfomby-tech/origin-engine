/** Tree models, their simple models and pictures, and the seasons (slice 59); grass tufts (slice 58). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { canopyMaterial, CANOPY_BROADLEAF, CANOPY_CONIFER, ForestLook, simplify, treeGeometry, treeMaterial, withLeaves, type TreeForm } from "../packages/renderer/src/trees.ts";
import { PlantView, plantBands } from "../packages/renderer/src/plants.ts";
import { PLANT_LEVELS } from "../packages/renderer/src/visual.ts";
import { canopyShell, generatePlants, PLANT_KINDS, PLANT_STRIDE, PlantField } from "../packages/vegetation/src/plants.ts";
import { tuftInstances } from "../packages/vegetation/src/field.ts";
import { registerSurface, shedding, surfaceFor } from "../packages/workers/src/jobs.ts";

const T = THREE as any, shapes: TreeForm["shape"][] = ["conifer", "round", "tall", "weeping", "flat"];
const backend = { THREE, backend: "webgl2", renderer: {} } as any, world = () => ({ scene: new THREE.Scene() }) as any;

test("every form is about a metre high, stands on the ground, and is cheap; the simple model far cheaper", () => {
  for (const shape of shapes) {
    const near = treeGeometry(T, { shape }), simple = treeGeometry(T, { shape }, 0);
    for (const g of [near, simple]) {
      g.computeBoundingBox();
      const { min, max } = g.boundingBox;
      assert.ok(min.y >= -0.06 && min.y <= 0 && max.y > 0.88 && max.y < 1.2, `${shape}: ${min.y} to ${max.y}`);
      assert.ok([...g.attributes.normal.array, ...g.attributes.position.array, ...g.attributes.color.array].every(Number.isFinite), shape);
    }
    const a = near.attributes.position.count / 3, b = simple.attributes.position.count / 3;
    assert.ok(a < 1500, `${shape}: ${a} triangles`);
    assert.ok(b < 340 && b < a * 0.4, `${shape}: simple ${b} of ${a}`);
    const leaves = new Set([...near.attributes.aLeaf.array].map((v: number) => Math.floor(v)));
    assert.deepEqual([...leaves].sort(), shape === "conifer" ? [0, 2] : [0, 1], `${shape}: bark and leaves`);
  }
});

test("a game's model gets its leaves from its colours, and a simple model of the same size", () => {
  const trunk = new THREE.CylinderGeometry(0.05, 0.05, 0.5, 12, 6), crown = new THREE.SphereGeometry(0.35, 32, 20);
  trunk.translate(0, 0.25, 0); crown.translate(0, 0.65, 0);
  const g = new THREE.BufferGeometry(), a = [trunk.toNonIndexed(), crown.toNonIndexed()], pos = a.flatMap((x) => [...x.attributes.position!.array]);
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(a.flatMap((x, i) => Array.from({ length: x.attributes.position!.count }, () => (i ? [0.05, 0.2, 0.04] : [0.2, 0.12, 0.06]))).flat(), 3));
  const leafy = withLeaves(T, g), n = a[0]!.attributes.position!.count;
  assert.equal(leafy.attributes.aLeaf.getX(0), 0);
  assert.equal(Math.floor(leafy.attributes.aLeaf.getX(n + 3)), 1);
  assert.equal(Math.floor(withLeaves(T, g, true).attributes.aLeaf.getX(n + 3)), 2);
  assert.equal(withLeaves(T, leafy), leafy, "what already has leaves is left alone");
  const low = simplify(T, leafy);
  assert.ok(low.attributes.position.count < leafy.attributes.position.count / 4, `${low.attributes.position.count / 3} triangles left`);
  leafy.computeBoundingBox(); low.computeBoundingBox();
  const s = leafy.boundingBox.getSize(new THREE.Vector3()), l = low.boundingBox.getSize(new THREE.Vector3());
  for (const k of ["x", "y", "z"] as const) assert.ok(l[k] / s[k] > 0.75 && l[k] / s[k] < 1.05, `${k}: ${l[k] / s[k]}`);
});

test("one set of season inputs reaches the models and the canopy, and every chunk patched exists in this three.js", () => {
  const look = new ForestLook(T);
  look.set({ autumn: 2, bare: -1, snow: 0.5 });
  assert.deepEqual(look.uniforms.fSeason.value.toArray(), [0, 1, 0, 0.5]);
  look.set({ bare: 1 });
  assert.equal(look.autumn, 1, "what is not given stays");
  const compile = (m: any) => { const lib = THREE.ShaderLib.lambert, shader = { uniforms: {} as any, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader }; m.onBeforeCompile(shader, null); return shader; };
  const tree = compile(treeMaterial(T, look, { value: 0 }, 0.3)), far = compile(canopyMaterial(new THREE.MeshLambertMaterial({ vertexColors: true }), look));
  for (const s of [tree, far]) {
    assert.equal(s.uniforms.fSeason, look.uniforms.fSeason, "shared, not copied");
    assert.ok(s.fragmentShader.includes("diffuseColor.rgb = forestSeason(") || s.fragmentShader.includes("forestSeason(c, leafy"));
  }
  assert.ok(tree.vertexShader.includes("A fallen leaf is a point") && tree.vertexShader.includes("hh * 0.300"));
  assert.ok(far.vertexShader.includes("vCanopy = vec4("));
});

test("bands: a kind a game adds has models of its own, and without a picture the simple one goes on to the edge", () => {
  const field: any = { cellSize: 32, cells: new Map() };
  const view = new PlantView(backend, world(), field, { models: { birch: { form: { shape: "tall" } }, conifer: { form: { shape: "conifer", crown: 0.3 } } } });
  assert.deepEqual(view.meshes.slice(6).map((m) => m.name), ["birch", "birch, simple"]);
  assert.equal(view.meshes.length, 8, "a renderer that cannot take pictures gets none");
  const level = PLANT_LEVELS[0]!, bands = (d: number) => (view as any).bands(level, d);
  assert.deepEqual(bands(10), [0, 2, 4, 5, 6]);
  assert.deepEqual(bands(level.simple! + 20), [1, 3, plantBands(level, level.simple! + 20)[2], plantBands(level, level.simple! + 20)[3], 7]);
  assert.equal(bands(level.trees + 1)[4], -1);
  for (const t of (view as any).trees.values()) t.far = 99;
  assert.equal(bands(level.simple! + 1)[4], 99, "with one, it takes over from the simple model");
  view.dispose();
});

test("a game's kinds reach a cell by name, and an unknown one says which there are", () => {
  const o = { forest: { seed: 1 }, height: () => 0, cellSize: 32, perCell: { trees: 0, bushes: 0, ferns: 0 }, kinds: [...PLANT_KINDS, "birch"] };
  const made = generatePlants(0, 0, { ...o, sites: () => [{ kind: "birch", x: 3, z: 4, scale: 9 }, { kind: "conifer", x: 5, z: 4, scale: 9 }] } as any);
  assert.deepEqual([made.plants[0], made.plants[PLANT_STRIDE]], [4, 0]);
  assert.throws(() => generatePlants(0, 0, { ...o, sites: () => [{ kind: "palm", x: 3, z: 4, scale: 9 }] } as any), /Unknown plant kind "palm"; use one of .*birch/);
  const field = new PlantField({ ...o, radius: 64, sites: (cx: number, cz: number) => [{ kind: "birch", x: cx * 32 + 1, z: cz * 32 + 1, scale: 5 }], exclude: () => true } as any);
  field.update(0, 0, { maxCells: 99, maxMs: 1000 });
  assert.ok([...field.cells.values()].every((c) => c.count === 1), "a game's own trees are never left out");
});

test("the far forest's colour says how many of its trees shed, or is the game's own", () => {
  const ratio = (c: readonly number[]) => c[0]! / c[1]!, lo = ratio(CANOPY_CONIFER), hi = ratio(CANOPY_BROADLEAF);
  const at = (f: number) => canopyShell({ seed: 3 }, () => 5, undefined, undefined, () => f).color(40, 0, 70);
  assert.ok(Math.abs(ratio(at(0)) - lo) < 1e-3 && Math.abs(ratio(at(1)) - hi) < 1e-3);
  assert.ok(ratio(at(0.5)) > lo + 0.03 && ratio(at(0.5)) < hi - 0.03);
  assert.deepEqual(canopyShell({ seed: 3 }, () => 5, undefined, undefined, undefined, () => [0.2, 0.1, 0.4]).color(0, 0, 0), [0.2, 0.1, 0.4]);
  const s = surfaceFor(registerSurface("trees-test", { height: () => 0, color: () => [0, 0, 0], density: (n: string) => (n === "deciduous" ? 0.8 : 0), sheds: true, canopy: () => [0.1, 0.2, 0.3] }));
  assert.equal(shedding(s)!(1, 1), 0.8);
  assert.equal(shedding(s, { seed: 1 }), undefined, "the engine's own forest keeps its own mix");
  assert.deepEqual(s.canopy!(0, 0), [0.1, 0.2, 0.3]);
});

test("grass tufts stand where the blades stood, in the ground's colour", () => {
  const blades = new Float32Array([1, 2, 3, 0.9, 0.2, -4, 1, 6, 0.9, 1.2]), made = tuftInstances(blades, 2, (x) => [0.1, x > 0 ? 0.3 : 0.2, 0.05], [[0.1, 0.2, 0.05]]), m = made.matrices, c = made.tints;
  assert.deepEqual([m[12], m[13], m[14]].map((v) => +v!.toFixed(2)), [1, 1.98, 3]);
  assert.deepEqual([m[28], m[29], m[30]].map((v) => +v!.toFixed(2)), [-4, 0.98, 6]);
  assert.ok(c[1]! > c[4]!, "greener ground, greener grass");
});
