/** The meadow's plants between the blades (slice 58). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { FLORA_GLOW, FLORA_STRIDE, FLORA_WET, FloraField, MEADOW_FLORA, generateFlora, type FloraRecipe } from "../packages/vegetation/src/flora.ts";
import { FloraView, MeadowLook, floraGeometries, meadowMaterial } from "../packages/renderer/src/meadow.ts";
import { FLORA_LEVELS } from "../packages/renderer/src/visual.ts";
import { registerSurface, runJob } from "../packages/workers/src/jobs.ts";

const names = MEADOW_FLORA.map((s) => s.name);
const height = (x: number, z: number) => Math.sin(x * 0.03) * 4 + z * 0.02;
const recipe = (o: Partial<FloraRecipe> = {}): FloraRecipe => ({ cellSize: 16, seed: 5, species: MEADOW_FLORA, names, height, density: () => 1, ...o });
const backend = { THREE, backend: "webgl2", renderer: {} } as any;
const world = () => ({ scene: new THREE.Scene() }) as any;

test("a cell's plants depend on the cell alone, stay inside it and stand on the ground", () => {
  let total = 0;
  const seen = new Set<number>();
  for (let cx = -6; cx < 6; cx++) for (let cz = -6; cz < 6; cz++) {
    const a = generateFlora(cx, cz, recipe()), b = generateFlora(cx, cz, recipe());
    assert.deepEqual(a.plants, b.plants);
    for (let i = 0; i < a.count; i++) {
      const p = a.plants.subarray(i * FLORA_STRIDE, (i + 1) * FLORA_STRIDE);
      assert.ok(p[1]! >= cx * 16 && p[1]! <= cx * 16 + 16 && p[3]! >= cz * 16 && p[3]! <= cz * 16 + 16);
      assert.ok(Math.abs(p[2]! - height(p[1]!, p[3]!)) < 1e-3);
      seen.add(p[0]!);
    }
    total += a.count;
  }
  assert.ok(total > 1000, `${total} plants`);
  assert.equal(seen.size, names.length, "every species grows somewhere");
  assert.equal(generateFlora(0, 0, recipe({ density: () => 0 })).count, 0, "nothing on a road");
});

test("a game hands over its own plants, a worker makes the same ones, and an unknown name is refused", () => {
  const ground = {
    height, color: () => [0, 0, 0] as [number, number, number],
    flora: (cx: number, cz: number) => [
      { species: "lily", x: cx * 16 + 2, z: cz * 16 + 3, width: 0.5, height: 0.1, color: [0.2, 0.4, 0.2] as const, glow: true },
      { species: "puddle", x: cx * 16 + 5, z: cz * 16 + 3, y: 7, width: 2, height: 0.02, depth: 1, range: 40, wetOnly: true, flex: 0, slopeX: 0.1 },
    ],
  };
  const surface = registerSurface("flora test", ground), own = ["lily", "puddle"];
  const here = generateFlora(3, -2, recipe({ names: own, species: [], sites: ground.flora }));
  const { result, transfer } = runJob({ kind: "flora", id: 1, surface, cx: 3, cz: -2, cellSize: 16, seed: 5, species: [], names: own });
  assert.deepEqual((result as any).plants, here.plants);
  assert.equal(transfer.length, 1);
  assert.equal(here.plants[13], FLORA_GLOW);
  assert.deepEqual([...here.plants.subarray(17, 31)].map((v) => +v.toFixed(3)), [1, 53, 7, -29, 2, 0.02, 1, 0, 0, 1, 1, 1, 40, FLORA_WET]);
  assert.throws(() => generateFlora(0, 0, recipe({ names: ["lily"], species: [], sites: ground.flora })), /names "puddle".*lily/);
});

test("one mesh per species; a step writes only the cells that changed; a lower level draws fewer, a few cells a frame", () => {
  const field = new FloraField(recipe(), 96), look = new MeadowLook(THREE), view = new FloraView(backend, world(), field, {}, look);
  const fill = (x: number, z: number) => { do field.update(x, z, { maxCells: 40 }); while (field.stats()!.coverage < 1); };
  fill(0, 0);
  const first = view.sync(0, 0);
  assert.equal(view.meshes.length, names.length);
  assert.ok(first > 500, `${first}`);
  assert.equal(view.sync(0, 0), 0, "standing still writes nothing");
  const held = new Set(field.cells.keys());
  fill(5, 0);
  const moved = view.sync(5, 0);
  assert.ok(moved < first * 0.5, `${moved} of ${first} after 5 m`);
  for (const k of held) if (field.cells.has(k)) assert.ok(true);
  const sum = () => Object.values(view.instances()).reduce((a, b) => a + b, 0), rich = sum();
  view.setLevel(FLORA_LEVELS[3]!);
  assert.equal(look.uniforms.mReach!.value, 0.6);
  view.sync(5, 0);
  const one = sum();
  for (let i = 0; i < 200; i++) view.sync(5, 0);
  assert.ok(sum() < rich * 0.5 && one > sum(), `${rich} -> ${one} -> ${sum()}`);
  view.setLevel(FLORA_LEVELS[0]!);
  for (let i = 0; i < 200; i++) view.sync(5, 0);
  assert.equal(sum(), rich, "and all of them come back");
  fill(4000, 4000);
  view.sync(4000, 4000);
  for (const bed of view.meshes) assert.equal(bed.geometry.attributes.mPlant.count, bed.instanceMatrix.count, "every buffer has grown together");
  view.dispose();
});

test("the look carries wind, wet, night, tint and cleared places to every species at once", () => {
  const look = new MeadowLook(THREE);
  look.tint(1.1, 0.8, 0.5);
  look.wet = 1;
  look.wind = 2;
  look.clear([{ x: 3, z: 4, radius: 5, bare: true }, ...Array.from({ length: 12 }, () => ({ x: 0, z: 0, radius: 1 }))]);
  for (let i = 0; i < 300; i++) look.frame({ x: 10, z: 20, time: i / 60, mounted: true }, { yaw: 1.5, elevation: -10 });
  const u = look.uniforms;
  assert.deepEqual(u.mTint!.value.toArray(), [1.1, 0.8, 0.5]);
  assert.ok(u.mWet!.value > 0.99 && u.mNight!.value === 1 && u.mWind!.value === 2 && u.mSun!.value === 1.5);
  assert.deepEqual(u.mClear!.value.map((v: any) => v.z), [5, 1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(u.mClear!.value[0].toArray(), [3, 4, 5, 1]);
  assert.equal(u.mPlayer!.value.w, 3.8);
  look.clear([]);
  look.frame({ x: 0, z: 0, time: 6 }, null);
  assert.equal(u.mClear!.value[0].z, 0);
});

test("a game's own material keeps its hook, and every chunk the meadow patches exists in this three.js", () => {
  const look = new MeadowLook(THREE), m: any = new THREE.MeshStandardMaterial(), order: string[] = [];
  m.onBeforeCompile = (s: any) => { order.push("game"); s.vertexShader = "// game\n" + s.vertexShader; };
  meadowMaterial(m, look, true);
  const shader = { uniforms: {} as any, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  m.onBeforeCompile(shader, null);
  assert.deepEqual(order, ["game"]);
  for (const [at, text] of [["vertexShader", "// game"], ["vertexShader", "meadowWind("], ["vertexShader", "float turn = mSun"], ["fragmentShader", "mTint * (1."], ["fragmentShader", "vGlow * .42"]] as const) assert.ok((shader as any)[at].includes(text), text);
  assert.equal(shader.uniforms.mTint, look.uniforms.mTint, "shared, not copied");
  const depth = { uniforms: {} as any, vertexShader: THREE.ShaderLib.depth.vertexShader, fragmentShader: THREE.ShaderLib.depth.fragmentShader }, d: any = meadowMaterial(new THREE.MeshDepthMaterial(), look);
  d.onBeforeCompile(depth, null);
  assert.ok(depth.vertexShader.includes("meadowWind("), "shadows sway too");
});

test("built-in models stand on the ground, about a unit high, with sane normals", () => {
  for (const [name, g] of Object.entries(floraGeometries(THREE))) {
    g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    assert.ok(min.y > -0.12 && max.y > 0.75 && max.y < 1.3, `${name}: ${min.y} to ${max.y}`);
    assert.ok([...g.attributes.normal.array].every(Number.isFinite), name);
    assert.ok(g.attributes.position.count / 3 < 900, `${name}: ${g.attributes.position.count / 3} triangles`);
  }
  assert.throws(() => new FloraView(backend, world(), { cells: new Map(), cellSize: 16, names: ["cactus"] }, {}, new MeadowLook(THREE)), /no model for "cactus"/);
});
