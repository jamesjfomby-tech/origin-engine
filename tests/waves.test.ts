import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { WavesView } from "../packages/renderer/src/waves.ts";
import { WAVE_LEVELS } from "../packages/renderer/src/visual.ts";
import { ShoreBuilder, nearestShore, shapeBody, shoreAt, surfHeight, toHalf, waveRise, waveTable, type WaterBodyInput } from "../packages/water/src/waves.ts";
import { registerSurface, runJob } from "../packages/workers/src/jobs.ts";
import { skyAt } from "../packages/lighting/src/index.ts";

/** A beach along z: land where x < 0, the sea floor falling 1 in 12. */
const beach = (x: number, _z: number) => -x / 12;
const at = { x0: -120, z0: -120, cell: 2, size: 120, level: 0 };
const field = (h = beach) => { const b = new ShoreBuilder(h, at); b.step(); return b.field; };

test("the shore field knows depth, distance and the way to land; a worker's is the same bytes", () => {
  const f = field();
  for (const x of [4, 15, 40, 90]) {
    const s = shoreAt(f, x, 5)!;
    assert.ok(Math.abs(s.depth - x / 12) < 1e-4);
    assert.ok(Math.abs(s.distance - x) < 2.2, `${s.distance} at ${x}`);
    assert.ok(s.toX < -0.99 && Math.abs(s.toZ) < 0.05);
  }
  assert.ok(shoreAt(f, -30, 5)!.distance < -27);
  assert.equal(shoreAt(f, 500, 0), null);
  const p = nearestShore(f, 30, 12)!;
  assert.ok(p.x >= 0 && p.x <= 4 && Math.abs(p.z - 12) < 3);
  const surface = registerSurface("beach", { height: beach, color: () => [1, 1, 1] });
  const { result } = runJob({ kind: "shore", id: 1, surface, ...at }) as any;
  assert.deepEqual(Buffer.from(result.data.buffer), Buffer.from(f.data.buffer));
  // A little at a time is the same too.
  const slow = new ShoreBuilder(beach, at);
  let steps = 1;
  while (!slow.step(0)) steps++;
  assert.ok(steps > 100);
  assert.deepEqual(slow.field.half, f.half);
  const none = field(() => 5);
  assert.ok(!none.shore && nearestShore(none, 0, 0) === null);
});

test("half precision agrees with three.js", () => {
  for (const v of [0, 1, -1, 0.5, 3.14159, -273.15, 900, 60000, 1e-5, -0.0003]) assert.ok(Math.abs(toHalf(v) - THREE.DataUtils.toHalfFloat(v)) <= 1, String(v));
});

test("surf travels to the shore, arrives every few seconds, rises before it breaks and runs up the sand", () => {
  const crest = (t: number, from: number, to: number) => { let best = -1, d0 = 0; for (let d = from; d < to; d += 0.1) { const y = surfHeight(d, 0, 0, t, 0.5); if (y > best) { best = y; d0 = d; } } return { d: d0, y: best }; };
  // Follow one crest in.
  let t = 0, c = crest(t, 30, 43);
  const start = c.d;
  for (; c.d > 8; t += 0.1) { const next = crest(t, c.d - 1.5, c.d + 0.4); assert.ok(next.d <= c.d + 0.11); c = next; assert.ok(t < 40); }
  assert.ok(start - c.d > 20);
  for (let s = 0; s < 60; s += 0.25) assert.ok(crest(s, 3, 34).y > 0.3, "there is always a wave on its way in");
  let high = -1, low = 9;
  for (let s = 0; s < 6; s += 0.1) { const y = surfHeight(0, 0, 0, s, 0.5); high = Math.max(high, y); low = Math.min(low, y); }
  assert.ok(high - low > 0.25 && low >= 0);
});

test("the sea grows with its state without losing its rhythm, and time may be any number", () => {
  const calm = waveTable({ state: 0, heading: 0.3 }, 1e6), storm = waveTable({ state: 1, heading: 0.3 }, 1e6);
  assert.deepEqual(calm.phase, storm.phase);
  let a = 0, b = 0;
  for (let i = 0; i < 400; i++) { a = Math.max(a, waveRise(calm, i * 1.7, i * 0.6)); b = Math.max(b, waveRise(storm, i * 1.7, i * 0.6)); }
  assert.ok(b > 0.7 && b < 1.2 && b > 4 * a);
  // The height over a place is the height of the water that is really there: move a point with the wave and look it up.
  const t = storm;
  for (const [x, z] of [[3, 8], [51, -20], [-7, 99]] as const) {
    let y = 0, px = x, pz = z;
    for (let i = 0; i < 5; i++) { const p = t.k[i * 4]! * x + t.k[i * 4 + 1]! * z - t.phase[i]!, A = t.k[i * 4 + 2]!, n = t.k[i * 4 + 3]!; y += A * Math.sin(p); px += (0.75 * A * t.k[i * 4]! * Math.cos(p)) / n; pz += (0.75 * A * t.k[i * 4 + 1]! * Math.cos(p)) / n; }
    assert.ok(Math.abs(waveRise(t, px, pz) - y) < 0.01);
  }
});

const run = (b: WaterBodyInput, h: (x: number, z: number) => number) => { const g = shapeBody(b, h); for (;;) { const s = g.next(); if (s.done) return s.value; } };

test("a river falls along its path and faces up everywhere; a lake fills its outline", () => {
  const r = run({ kind: "river", level: 0, width: 8, flow: 2, path: [[0, 0, 10], [40, 10, 7], [60, 60, 1]] }, () => -2), p = r.positions;
  assert.equal(Math.max(...[...p].filter((_, i) => i % 3 === 1)), 10);
  assert.equal(Math.min(...[...p].filter((_, i) => i % 3 === 1)), 1);
  for (let i = 0; i < r.indices.length; i += 3) {
    const [a, b, c] = [r.indices[i]! * 3, r.indices[i + 1]! * 3, r.indices[i + 2]! * 3];
    assert.ok((p[b + 2]! - p[a + 2]!) * (p[c]! - p[a]!) - (p[b]! - p[a]!) * (p[c + 2]! - p[a + 2]!) >= 0);
  }
  assert.ok(Math.max(...r.flow) <= 2 && Math.max(...r.flow) > 1.5);
  const l = run({ kind: "lake", level: 3, outline: { x: 10, z: 10, r: 20 } }, (x, z) => Math.hypot(x - 10, z - 10) / 10);
  for (let i = 0; i < l.depth.length; i++) assert.ok(Math.abs(l.depth[i]! - (3 - Math.hypot(l.positions[i * 3]! - 10, l.positions[i * 3 + 2]! - 10) / 10)) < 1e-5);
});

const backend = (webgpu = false) => ({ THREE, backend: webgpu ? "webgpu" : "webgl2", renderer: { properties: new Map() } }) as any;
const BODIES: WaterBodyInput[] = [{ kind: "sea", level: 0 }, { kind: "lake", name: "tarn", level: 30, outline: { x: -400, z: 0, r: 50 } }, { kind: "river", level: 5, width: 8, path: [[-200, 0, 22], [-100, 0, 18]] }];

test("boats ride the sea, lakes keep their own level, land has none; every level has the same water", () => {
  const scene = new THREE.Scene(), v = new WavesView(backend(), { scene } as any, { bodies: BODIES, height: beach, shore: { size: 120, cell: 2 } });
  for (const level of WAVE_LEVELS) {
    v.setLevel(level);
    v.setSky(skyAt(15));
    for (let i = 0; i < 400; i++) v.update(40, 0, 10 + i / 60, 4);
    assert.equal(v.heightAt(-60, 0), null, "dry land");
    const open = v.heightAt(100, 0)!, river = v.heightAt(-150, 1)!;
    assert.ok(Math.abs(open) < 0.6);
    if (!level.waves) assert.equal(open, 0);
    assert.ok(Math.abs(river - 20) < 0.2, String(river));
    assert.equal(v.heightAt(-150, 6), null);
    assert.equal(v.sea.position.x, 40);
  }
  assert.equal(v.stats.fields, 1);
  assert.equal(v.stats.bodies, 2);
  assert.ok(v.group.children.some((c: any) => c.name === "tarn"));
  assert.ok(v.surf(40, 0)!.strength > 0.2);
  for (let i = 0; i < 200; i++) v.update(2500, 0, 20 + i / 60, 4);
  assert.equal(v.group.children.some((c: any) => c.name === "tarn"), false, "far lakes are dropped");
  v.dispose();
  assert.equal(scene.children.length, 0);
});

test("sand is told of the sea once, keeps its own hook, and dries when the sea goes", () => {
  const m = new THREE.MeshLambertMaterial(), mesh = new THREE.Mesh(new THREE.BufferGeometry(), m);
  let own = 0;
  m.onBeforeCompile = () => { own++; };
  const make = () => new WavesView(backend(), { scene: new THREE.Scene() } as any, { bodies: BODIES, height: beach, shore: { size: 120, cell: 2 }, ground: () => [mesh] });
  const shader = () => ({ uniforms: {} as any, vertexShader: "#include <project_vertex>", fragmentShader: "#include <common>\n#include <color_fragment>" });
  const a = make();
  a.wetSand();
  const s = shader();
  m.onBeforeCompile(s as any, null as any);
  assert.equal(own, 1);
  assert.equal(s.fragmentShader.split("float wetSand").length, 2);
  a.setLevel(WAVE_LEVELS[0]!);
  for (let i = 0; i < 300; i++) a.update(0, 0, i / 60, 4);
  assert.ok(s.uniforms.tShore.value && s.uniforms.swash.value.z === 1);
  a.dispose();
  assert.equal(s.uniforms.swash.value.z, 0);
  const b = make();
  b.wetSand();
  const again = shader();
  m.onBeforeCompile(again as any, null as any);
  assert.equal(again.fragmentShader.split("float wetSand").length, 2, "not twice");
});

test("without a worker, or with one that dies, the page builds the shore; mistakes are named", () => {
  let healthy = true;
  const asked: any[] = [], build = { get healthy() { return healthy; }, request: (o: any) => void asked.push(o), collect: () => [], failed: () => [] };
  const v = new WavesView(backend(), { scene: new THREE.Scene() } as any, { bodies: [BODIES[0]!], height: beach, build, shore: { size: 60, cell: 2 } });
  v.setLevel(WAVE_LEVELS[0]!);
  for (let i = 0; i < 50; i++) v.update(0, 0, i, 4);
  assert.ok(asked.length === 1 && !v.field);
  healthy = false;
  for (let i = 0; i < 200; i++) v.update(0, 0, i, 4);
  assert.ok(v.field && v.stats.offPage === 0);
  const bad = (b: any) => () => new WavesView(backend(), { scene: new THREE.Scene() } as any, { bodies: b, height: beach });
  assert.throws(bad([{ kind: "sea", level: 0 }, { kind: "sea", level: 1 }]), /one sea level/);
  assert.throws(bad([{ kind: "lake", name: "Mere", level: 0 }]), /"Mere" has no outline/);
  const flat = new WavesView(backend(true), { scene: new THREE.Scene() } as any, { bodies: BODIES, height: beach });
  flat.setLevel(WAVE_LEVELS[0]!);
  flat.update(50, 0, 1, 4);
  assert.match(flat.reason, /WebGPU/);
  assert.equal(flat.heightAt(100, 0), 0, "flat water is flat for boats too");
});

test("a river without a bed of its own lies on the ground from bank to bank, up hill and down", () => {
  const hill = (x: number, z: number) => Math.sin(x / 20) * 6 + z * 0.1, b: WaterBodyInput = { kind: "river", level: 0.15, drape: 1, width: 10, path: [[0, 0], [120, 30]] };
  const r = run(b, hill), p = r.positions;
  for (let i = 0; i < r.depth.length; i++) {
    const over = p[i * 3 + 1]! - hill(p[i * 3]!, p[i * 3 + 2]!);
    assert.ok(over > -1e-5 && over < 0.1501);
    assert.ok(r.depth[i]! >= 0 && r.depth[i]! <= 1);
  }
  const v = new WavesView(backend(), { scene: new THREE.Scene() } as any, { bodies: [b], height: hill });
  assert.ok(Math.abs(v.heightAt(60, 15)! - hill(60, 15) - 0.15) < 1e-6);
});
