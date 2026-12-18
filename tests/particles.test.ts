import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { EFFECTS, PARTICLE_BLOCK, PARTICLE_FLOATS, ParticleField, clearSight, particleAt } from "../packages/animation/src/particles.ts";
import { ParticleView } from "../packages/renderer/src/particles.ts";
import { PARTICLE_LEVELS, VisualQuality } from "../packages/renderer/src/visual.ts";
import { skyAt } from "../packages/lighting/src/index.ts";

const RICH = PARTICLE_LEVELS[0]!, LEAN = PARTICLE_LEVELS[3]!;
const at = (f: ParticleField, i: number, now = f.now) => { const o = [0, 0, 0, 0, 0, 0, 0]; return particleAt(f.data, i, f.kinds, now, o) ? o : null; };
const count = (f: ParticleField, name: string) => { let n = 0; for (let i = 0; i < f.high; i++) if (at(f, i) && f.kinds[f.data[i * PARTICLE_FLOATS + 12]!]!.name === name) n++; return n; };

test("the flight formula matches a step-by-step simulation with gravity, air and wind", () => {
  const f = new ParticleField(RICH);
  f.advance(10, 0, 0, 0);
  for (const name of ["smoke", "dust", "ember", "dirt"]) {
    f.clear();
    f.burst(name, 1, 50, 2, { wind: [3, -2], ground: () => -1000 });
    const o = 0, k = f.kinds[f.data[12]!]!;
    const p = [f.data[o]!, f.data[o + 1]!, f.data[o + 2]!], v = [f.data[o + 4]!, f.data[o + 5]!, f.data[o + 6]!], w = [3 * k.wind, 0, -2 * k.wind];
    const dt = 1e-4, seconds = Math.min(0.8, f.data[7]! * 0.9);
    for (let t = 0; t < seconds; t += dt) for (let a = 0; a < 3; a++) {
      v[a] = v[a]! + ((a === 1 ? -k.gravity : 0) - k.drag * (v[a]! - w[a]!)) * dt;
      p[a] = p[a]! + v[a]! * dt;
    }
    const q = at(f, 0, f.now + seconds)!;
    for (let a = 0; a < 3; a++) assert.ok(Math.abs(q[a]! - p[a]!) < 0.005, `${name} axis ${a}: ${q[a]} against ${p[a]}`);
  }
});

test("dirt lands on the slope it was thrown from and lies still; nothing sinks through", () => {
  const f = new ParticleField(RICH), ground = (x: number, z: number) => 5 + 0.3 * x - 0.2 * z;
  f.advance(1, 0, 5, 0);
  f.burst("dirt", 0, 5, 0, { ground });
  let landed = 0;
  for (let i = 0; i < f.high; i++) {
    const land = f.data[i * PARTICLE_FLOATS + 10]!, life = f.data[i * PARTICLE_FLOATS + 7]!;
    for (let t = 0; t < life; t += 0.05) { const p = at(f, i, 1 + t); if (p) assert.ok(p[1]! > ground(p[0]!, p[2]!) - 0.03, "under the ground"); }
    if (land < life - 0.1) {
      landed++;
      const a = at(f, i, 1 + land + 0.01)!, b = at(f, i, 1 + life - 0.01)!;
      assert.deepEqual(a.slice(0, 3), b.slice(0, 3));
      assert.ok(Math.abs(a[1]! - ground(a[0]!, a[2]!)) < 0.06);
    }
  }
  assert.ok(landed > 30, `${landed} landed`);
});

test("the number alive never passes the level's cap, whatever is asked for, and slots come back", () => {
  for (const level of PARTICLE_LEVELS) {
    const f = new ParticleField(level);
    let now = 0;
    for (let i = 0; i < 400; i++) {
      f.advance((now += 1 / 60), 0, 0, 0);
      for (let k = 0; k < 6; k++) f.burst(EFFECTS[(i + k) % 6]!.name, k, 0, 5, { important: k === 0 });
      f.stream("fire", "flame", 0, 0, 5, 500, 1 / 60);
      assert.ok(f.alive <= level.cap, `${level.name}: ${f.alive}`);
      assert.ok(f.pool.size() <= level.bursts);
    }
    assert.ok(f.stats.trimmed + f.stats.taken + f.stats.refused > 0, "the pressure is counted");
    f.advance(now + 60, 0, 0, 0);
    assert.deepEqual([f.alive, f.high, f.pool.size()], [0, 0, 0]);
    assert.ok(f.burst("dirt", 0, 0, 5) > 0);
  }
});

test("an important hit always reads: at the leanest level, in a full field, and far away", () => {
  const f = new ParticleField(LEAN), least = EFFECTS.find((k) => k.name === "spark")!.least;
  f.advance(1, 0, 0, 0);
  for (let i = 0; i < 400; i++) f.burst("dirt", 0, 0, 5, { amount: 20 });
  assert.equal(f.alive, LEAN.cap);
  assert.equal(f.burst("dust", 0, 0, 5), 0, "a lesser effect waits");
  const before = f.alive;
  assert.ok(f.burst("spark", 0, 1, 400, { important: true }) >= least);
  assert.ok(count(f, "spark") >= least);
  assert.equal(f.alive, before, "it took places, it did not add any");
  assert.equal(f.burst("spark", 0, 1, 400), 0);
  assert.equal(f.stats.tooFar, 1);
});

test("every level shows every effect near the player, richer levels more", () => {
  for (const kind of EFFECTS) {
    let last = Infinity;
    for (const level of PARTICLE_LEVELS) {
      const f = new ParticleField(level);
      f.advance(0, 0, 0, 0);
      const n = kind.count > 1 ? f.burst(kind.name, 0, 0, 3) : (() => { let m = 0; for (let i = 0; i < 120; i++) m += f.stream("s", kind.name, 0, 0, 3, 30, 1 / 60); return m; })();
      assert.ok(n >= Math.max(1, kind.count > 1 ? kind.least : 1) && n <= last, `${kind.name}, ${level.name}: ${n}`);
      last = n;
    }
  }
});

test("bad input is refused and counted; a clock that goes back starts clean", () => {
  const f = new ParticleField(RICH);
  f.advance(100, 0, 0, 0);
  for (const [n, x, o] of [["nothing", 0, {}], ["dirt", NaN, {}], ["dirt", 0, { scale: 0 }], ["dirt", 0, { amount: NaN }]] as const) assert.equal(f.burst(n, x, 0, 0, o), 0);
  assert.equal(f.stats.invalid, 4);
  f.burst("dirt", 0, 0, 0, { ground: () => NaN, wind: [NaN, 1] });
  assert.ok(f.alive > 0 && f.data.every(Number.isFinite));
  f.stream("x", "flame", 0, 0, 0, NaN, 1);
  f.advance(3, 0, 0, 0);
  assert.equal(f.alive, 0);
  assert.throws(() => new ParticleField(RICH, []), /1 to 16/);
});

test("smoke between you and your target thins out; smoke beside it does not", () => {
  const eye = [0, 1.8, 0], target = [0, 1, -10];
  assert.ok(clearSight([0, 1.4, -5], eye, target, 1.2) < 0.2);
  assert.equal(clearSight([3, 1.4, -5], eye, target, 1.2), 1);
  assert.equal(clearSight([0, 1, -14], eye, target, 1.2), 1, "behind the target");
  assert.equal(clearSight([0, 1.4, -5], eye, target, 0), 1, "nothing to protect");
});

const camera = { position: { x: 0, y: 2, z: 10 }, fov: 60 };
function make(backend: string, options = {}, props?: Map<any, any>) {
  const scene: any = new THREE.Scene();
  scene.fog = new THREE.Fog("#ffffff", 100, 1000);
  return { scene, v: new ParticleView({ THREE, backend, renderer: { properties: props && { get: (m: any) => props.get(m) } } } as any, { scene } as any, RICH, options) };
}
const sky = skyAt(13);

test("the view: one draw, and only new particles are uploaded", () => {
  const { v, scene } = make("webgl2"), mesh = v.group.children[0];
  v.field.advance(1, 0, 2, 10);
  v.update(camera, sky, 800);
  assert.equal(mesh.visible, false, "nothing alive, nothing drawn");
  // The first frame may upload nothing; a burst uploads its own blocks only.
  v.field.burst("dirt", 0, 0, 0);
  v.update(camera, sky, 800);
  assert.ok(mesh.visible && v.stats.draws === 1);
  assert.ok(v.stats.uploadedBytes > 0 && v.stats.uploadedBytes <= (v.field.alive + PARTICLE_BLOCK) * PARTICLE_FLOATS * 4, `${v.stats.uploadedBytes}`);
  v.field.advance(1.1, 0, 2, 10);
  v.update(camera, sky, 800);
  assert.equal(v.stats.uploadedBytes, 0, "a frame with no new particles uploads nothing");
  assert.ok(mesh.geometry.instanceCount >= v.field.alive);
  assert.equal(mesh.material.depthWrite, false);
  assert.equal(v.group.userData.overlay, true, "left out of mirrors and ground probes");
  for (const [shader, name] of [[mesh.material.vertexShader, "vertex"], [mesh.material.fragmentShader, "fragment"]]) {
    for (const u of shader.matchAll(/uniform \w+ (\w+)/g)) assert.ok(mesh.material.uniforms[u[1]], `${name} uniform ${u[1]}`);
  }
  // Every new slot is inside an uploaded range.
  v.field.stream("a", "flame", 0, 0, 0, 600, 1 / 60);
  const marked = [...v.field.dirty.keys()].filter((i) => v.field.dirty[i]);
  assert.ok(marked.length > 0);
  v.update(camera, sky, 800);
  const ranges = mesh.geometry.attributes.aFrom.data.updateRanges;
  for (const i of marked) assert.ok(ranges.some((r: any) => r.start <= i * PARTICLE_BLOCK * PARTICLE_FLOATS && r.start + r.count >= (i + 1) * PARTICLE_BLOCK * PARTICLE_FLOATS));
  assert.ok(v.field.dirty.every((d) => d === 0));
  v.dispose();
  assert.equal(scene.children.length, 0);
});

test("fallbacks: WebGPU and a failed shader place plain points, with the reason", () => {
  const props = new Map<any, any>(), gpu = make("webgpu").v, bad = make("webgl2", {}, props).v;
  assert.match(gpu.reason, /WebGPU/);
  props.set(bad.group.children[0].material, { currentProgram: { diagnostics: { runnable: false, vertexShader: { log: "ERROR: 0:9: nope" } } } });
  for (const v of [gpu, bad]) {
    v.field.advance(1, 0, 2, 10);
    v.field.burst("dirt", 0, 0, 0);
    v.field.advance(1.2, 0, 2, 10);
    v.update(camera, sky, 800);
    assert.equal(v.mode, "plain");
    const pts = v.group.children[1], o = at(v.field, 0)!;
    assert.equal(pts.geometry.drawRange.count, v.field.alive);
    assert.ok(Math.abs(pts.geometry.attributes.position.array[1] - o[1]!) < 1e-6, "where the formula says");
    assert.equal(v.group.children[0].visible, false);
  }
  assert.match(bad.reason, /did not compile: ERROR: 0:9: nope/);
  const { v } = make("webgpu");
  v.field.advance(1, 0, 0, 0);
  for (let i = 0; i < 60; i++) v.field.burst("dirt", 0, 0, 0, { important: true });
  v.update(camera, sky, 800);
  assert.equal(v.stats.drawn, 1024, "the processor's share is capped");
});

test("the governor scales particles like every other effect, and a pin holds them", () => {
  const vq = new VisualQuality([{ id: "particles", label: "Particles", levels: PARTICLE_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  vq.follow(4, 1, "over budget", "cut");
  assert.equal(vq.level("particles"), 3);
  vq.pin("particles", 0, 2);
  vq.follow(2, 3, "recovering");
  assert.equal(vq.level("particles"), 0);
  vq.reset(4);
  assert.equal(vq.level("particles"), 2);
});
