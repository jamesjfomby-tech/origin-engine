import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { CELL_LIGHTS, LIGHT_CELL, LIGHT_GRID, LIGHT_KINDS, LightField, MAX_FLASHES, MAX_LIGHTS, flickerAt, type LightLevel } from "../packages/lighting/src/lights.ts";
import { CSMShader } from "three/addons/csm/CSMShader.js";
import { LightView, THREE_POINT_LOOP } from "../packages/renderer/src/lights.ts";
import { LIGHT_LEVELS, VisualQuality } from "../packages/renderer/src/visual.ts";

const DT = 1 / 60;
const LEVEL: LightLevel = { name: "test", lights: 8, perCell: 4, shadows: 1, size: 256, every: 1 };
const power = (f: LightField, row: number) => Math.max(f.data[row * 8 + 4]!, f.data[row * 8 + 5]!, f.data[row * 8 + 6]!);
const rowAt = (f: LightField, x: number, z: number) => { for (let r = 0; r < MAX_LIGHTS; r++) if (f.data[r * 8 + 3]! > 0 && Math.hypot(f.data[r * 8]! - x, f.data[r * 8 + 2]! - z) < 0.2) return r; return -1; };
/** Rows the shader would read for a place. */
function listed(f: LightField, x: number, z: number): number[] {
  const cx = Math.floor((x - f.origin[0]) / LIGHT_CELL), cz = Math.floor((z - f.origin[1]) / LIGHT_CELL), c = (cz * LIGHT_GRID + cx) * CELL_LIGHTS, out: number[] = [];
  for (let i = 0; i < CELL_LIGHTS && f.grid[c + i]!; i++) out.push(f.grid[c + i]! - 1);
  return out;
}
/** A backend with real three objects and no GPU. */
const fake = (backend = "webgl2", extra: object = {}, renderer: any = { properties: new Map() }) => ({ THREE: { ...THREE, ...extra }, backend, renderer }) as any;
const eye = { position: { x: 0, y: 2, z: 0 } };

test("every place a light reaches lists it, wherever the viewer stands", () => {
  const f = new LightField({ ...LEVEL, lights: 20, perCell: 8, shadows: 0 });
  for (const at of [0, 37.3, -4096.5]) {
    const lamps = [[at + 3, 5], [at - 21.7, -14.2], [at + 60, 40.1]] as const;
    for (let i = 0; i < 30; i++) { lamps.forEach(([x, z], k) => f.set(`${at} ${k}`, "lantern", x, 2, z)); f.update(at + i * DT, DT, at, 2, 0); }
    for (const [x, z] of lamps) {
      const row = rowAt(f, x, z);
      assert.ok(row >= 0);
      for (let a = 0; a < 6.28; a += 0.3) for (const r of [0, 4, 9.9]) assert.ok(listed(f, x + Math.cos(a) * r, z + Math.sin(a) * r).includes(row), `${x},${z} at ${r} m`);
      assert.ok(!listed(f, x + 20, z).includes(row), "and places well beyond it do not");
    }
  }
});

test("a crowded place keeps its strongest lights, strongest first, and says how many it left out", () => {
  const f = new LightField({ ...LEVEL, lights: 40, perCell: 4, shadows: 0 });
  for (let i = 0; i < 30; i++) { for (let k = 0; k < 12; k++) f.set(`l${k}`, "lantern", 1 + k * 0.9, 2, 1); f.update(i * DT, DT, 0, 2, 0); }
  const here = listed(f, 1, 1).map((r) => f.data[r * 8]!);
  assert.equal(here.length, 4);
  assert.ok(here.every((x) => x <= 1 + 0.9 * 3 + 0.01), `the nearest: ${here}`);
  assert.ok(f.stats.crowded > 0);
});

test("the cap holds, the light that matters most stays, and nothing pops when they change", () => {
  const f = new LightField(LEVEL);
  let last = new Map<number, number>(), worst = 0;
  for (let i = 0; i < 400; i++) {
    const t = i * DT, x = i * 0.2; // walking past a long row of lanterns
    for (let k = 0; k < 50; k++) f.set(`l${k}`, "lantern", k * 3, 2, 3);
    f.set("mine", "carried lantern", x, 1, 0, 1, true);
    f.update(t, DT, x, 2, 0);
    assert.ok(f.stats.shown <= LEVEL.lights);
    const now = new Map<number, number>();
    for (let r = 0; r < MAX_LIGHTS; r++) if (f.data[r * 8 + 3]! > 0) now.set(Math.round(f.data[r * 8]! * 10) + (f.data[r * 8 + 2]! < 1 ? 1e6 : 0), power(f, r));
    if (i > 30) {
      assert.ok(rowAt(f, x, 0) >= 0, "the player's own lantern is always lit");
      for (const [k, p] of now) if (k < 1e6) worst = Math.max(worst, Math.abs(p - (last.get(k) ?? 0)));
      for (const [k, p] of last) if (k < 1e6 && !now.has(k)) worst = Math.max(worst, p);
    }
    last = now;
  }
  assert.ok(worst < 8 * 0.15, `largest step in one frame ${worst} of 8`);
  assert.ok(f.stats.waiting > 0);
});

test("a light no longer set fades and is forgotten; bad numbers are refused", () => {
  const f = new LightField(LEVEL);
  for (let i = 0; i < 30; i++) { f.set("a", "lantern", 2, 2, 2); f.update(i * DT, DT, 0, 2, 0); }
  f.update(0.5, DT, 0, 2, 0);
  assert.equal(f.stats.shown, 1, "still fading");
  for (let i = 0; i < 20; i++) f.update(0.52 + i * DT, DT, 0, 2, 0);
  assert.deepEqual([f.stats.shown, f.stats.known, listed(f, 2, 2).length], [0, 0, 0]);
  f.set("b", "lantern", NaN, 0, 0); f.set("b", "lantern", 0, 0, 0, Infinity);
  f.update(1, DT, 0, 2, 0);
  assert.deepEqual([f.stats.invalid, f.stats.known], [2, 0]);
  assert.throws(() => f.set("c", "sun", 0, 0, 0), /no light called/);
  assert.throws(() => f.flash("lantern", 0, 0, 0), /not a flash/);
});

test("lights flicker gently, never strobe, and look the same on every machine", () => {
  for (const k of LIGHT_KINDS) for (let i = 0; i < 2000; i++) {
    const v = flickerAt(k, i * 0.013, 0.37);
    assert.ok(v >= 1 - 1.21 * k.flicker && v > 0.6 && v < 1.4, `${k.name} ${v}`);
    assert.equal(v, flickerAt(k, i * 0.013, 0.37));
  }
  const f = new LightField(LEVEL);
  const started: number[] = [];
  for (let i = 0; i < 600; i++) { const t = i * DT; if (f.flash("spark", 1, 1, 1)) started.push(t); f.update(t, DT, 0, 2, 0); }
  for (const t of started) assert.ok(started.filter((q) => q >= t && q < t + 0.98).length <= MAX_FLASHES);
  assert.ok(started.length >= 25 && f.stats.heldFlashes > 500);
  for (let i = 0; i < 20; i++) f.update(10 + i * DT, DT, 0, 2, 0);
  assert.equal(f.stats.known, 0, "flashes end");
});

test("a shadow place changes hands only when its shadow has faded out", () => {
  const f = new LightField(LEVEL);
  let held = -1, before = 0, swaps = 0;
  for (let i = 0; i < 500; i++) {
    const x = i * 0.1;
    for (let k = 0; k < 6; k++) f.set(`fire${k}`, "camp fire", k * 10, 1, 4);
    f.set("hand", "carried lantern", x, 1, 0, 1, true);
    f.update(i * DT, DT, x, 2, 0);
    const p = f.places[0]!;
    if (p.row !== held) { assert.ok(before <= 0.07, `handed over at ${before}`); assert.ok(p.strength <= 0.07); swaps++; held = p.row; }
    if (p.row >= 0) {
      assert.notEqual(f.data[p.row * 8 + 3], LIGHT_KINDS[2]!.radius, "a lantern in the hand never casts");
      assert.ok(listed(f, f.data[p.row * 8]!, f.data[p.row * 8 + 2]!).includes(p.row));
      assert.equal(f.data[p.row * 8 + 7], -1, "and the shader is told which shadow is its own");
    }
    before = p.strength;
  }
  assert.ok(swaps >= 4);
  f.night = 0;
  for (let i = 0; i < 30; i++) { f.set("fire5", "camp fire", 50, 1, 4); f.update(9 + i * DT, DT, 50, 2, 0); }
  assert.equal(f.places[0]!.row, -1, "no shadow under the sun");
  assert.ok(listed(f, 50, 4).includes(rowAt(f, 50, 4)), "but the light itself still shines");
});

test("the levels step down and never to nothing; a pin holds and reset undoes it", () => {
  for (let i = 1; i < LIGHT_LEVELS.length; i++) {
    const a = LIGHT_LEVELS[i - 1]!, b = LIGHT_LEVELS[i]!;
    assert.ok(b.lights < a.lights && b.perCell <= a.perCell && b.shadows * b.size <= a.shadows * a.size);
  }
  assert.ok(LIGHT_LEVELS.at(-1)!.lights >= 8 && LIGHT_LEVELS[0]!.lights <= MAX_LIGHTS);
  const q = new VisualQuality([{ id: "lights", label: "Moving lights", levels: LIGHT_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  q.pin("lights", 3, 0);
  assert.equal((q.setting("lights") as any).shadows, 0);
  assert.ok(q.inspect()[0]!.pinned);
  q.reset(1);
  assert.ok(!q.inspect()[0]!.pinned);
});

test("the view lights every material, keeps earlier shader changes, and draws each shadow once a frame", () => {
  const scene = new THREE.Scene(), b = fake();
  const a = new THREE.MeshStandardMaterial(), c = new THREE.MeshBasicMaterial();
  let ran = 0;
  a.onBeforeCompile = () => { ran++; };
  a.customProgramCacheKey = () => "mine";
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), a), new THREE.Mesh(new THREE.BoxGeometry(), c));
  const v = new LightView(b, { scene } as any, LIGHT_LEVELS[0]!);
  assert.equal(v.stats.materials, 1);
  assert.equal(v.adopt(), 0, "adopting twice changes nothing");
  const shader = { uniforms: {} as any, fragmentShader: "#include <common>\nvoid main(){\n#include <lights_fragment_begin>\n}" };
  a.onBeforeCompile(shader as any, null as any);
  assert.equal(ran, 1);
  assert.ok(shader.uniforms.tLights && shader.fragmentShader.includes("RE_Direct("));
  assert.ok(!shader.fragmentShader.includes(THREE_POINT_LOOP) && shader.fragmentShader.includes("geometryViewDir"), "no light is added twice, and the rest of three's lighting stays");
  for (const chunk of [THREE.ShaderChunk.lights_fragment_begin, (CSMShader as any).lights_fragment_begin]) assert.equal(chunk.split(THREE_POINT_LOOP).length, 2);
  assert.match(a.customProgramCacheKey(), /^mine\|lights-clustered$/);
  for (let i = 0; i < 40; i++) { v.field.set("f", "camp fire", 3, 1, 3); v.update(i * DT, DT, eye); }
  const lamps = v.group.children;
  assert.deepEqual([lamps.length, lamps[0].castShadow, lamps[0].shadow.autoUpdate, lamps[0].shadow.needsUpdate, v.stats.shadowDraws], [2, true, false, true, 1]);
  assert.equal(lamps[1].intensity, 0);
  v.field.set("g", "camp fire", -3, 1, 3);
  let most = 0, draws = 0;
  for (let i = 0; i < 60; i++) { v.field.set("f", "camp fire", 3, 1, 3); v.field.set("g", "camp fire", -3, 1, 3); v.update(0.7 + i * DT, DT, eye); most = Math.max(most, v.stats.shadowDraws); draws += v.stats.shadowDraws; }
  assert.deepEqual([most, draws, lamps[1].intensity], [1, 60, 1], "two casters take turns");
  v.setLevel(LIGHT_LEVELS[3]!);
  assert.ok(lamps.every((l: any) => l.visible && l.castShadow), "the same lights are compiled in at every level");
  for (let i = 0; i < 40; i++) { v.field.set("f", "camp fire", 3, 1, 3); v.update(2 + i * DT, DT, eye); }
  assert.ok(lamps.every((l: any) => l.intensity === 0), "dark at the cheapest level");
  assert.equal(v.uniforms.uLights.value.z, 1, "the fire still burns, from the grid");
  v.dispose();
  assert.equal(scene.children.length, 2);
});

test("if the shader does not compile, the four most important lights remain and the reason is kept", () => {
  const scene = new THREE.Scene(), m = new THREE.MeshLambertMaterial(), props = new Map<any, any>();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
  const v = new LightView(fake("webgl2", {}, { properties: props }), { scene } as any, LIGHT_LEVELS[0]!);
  props.set(m, { currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: "ERROR: no texelFetch" } } } });
  for (let i = 0; i < 60; i++) { for (let k = 0; k < 9; k++) v.field.set(`l${k}`, "lantern", 2 + k * 4, 2, 0); v.update(i * DT, DT, eye); }
  assert.equal(v.mode, "few");
  assert.match(v.reason, /did not compile: ERROR: no texelFetch/);
  const on = v.group.children.filter((l: any) => l.visible && l.intensity > 0);
  assert.equal(on.length, 4);
  assert.ok(on.every((l: any) => l.position.x < 2 + 4 * 4 && !l.castShadow));
  const shader = { uniforms: {} as any, fragmentShader: "#include <common>\n#include <lights_fragment_begin>" }, plain = shader.fragmentShader;
  m.onBeforeCompile(shader as any, null as any);
  assert.equal(shader.fragmentShader, plain, "materials go back to the plain shader");
});

test("on WebGPU three's clustered lighting draws them, or four lights when it is missing", () => {
  class ClusteredLighting {}
  const renderer: any = { lighting: null }, scene = new THREE.Scene();
  const v = new LightView(fake("webgpu", { ClusteredLighting }, renderer), { scene } as any, LIGHT_LEVELS[0]!);
  assert.ok(renderer.lighting instanceof ClusteredLighting);
  for (let i = 0; i < 40; i++) { for (let k = 0; k < 20; k++) v.field.set(`l${k}`, "lantern", k, 2, 0); v.update(i * DT, DT, eye); }
  assert.equal(v.group.children.filter((l: any) => l.intensity > 0).length, 20);
  assert.match(v.reason, /cast no shadows/);
  const w = new LightView(fake("webgpu"), { scene: new THREE.Scene() } as any, LIGHT_LEVELS[0]!);
  assert.equal(w.mode, "few");
  assert.match(w.reason, /no clustered lighting/);
});
