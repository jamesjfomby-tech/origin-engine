import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { MAIN_THREAD_SIZE, SURFACE_MATERIALS, SurfaceLibrary, bakeSurface, surfaceWeights, type BakedSurface, type SurfaceBuilder, type SurfaceMaterial } from "../packages/materials/src/surfaces.ts";
import { SurfaceView } from "../packages/renderer/src/surfaces.ts";
import { SURFACE_LEVELS, VisualQuality } from "../packages/renderer/src/visual.ts";
import { makeWet } from "../packages/renderer/src/weather.ts";
import { GenerationPool } from "../packages/workers/src/pool.ts";
import { runJob } from "../packages/workers/src/jobs.ts";
import { meshChunk } from "../packages/voxel/src/mesh.ts";

const texel = (b: Uint8Array, size: number, x: number, y: number, a: number) => b[(((y + size) % size) * size + ((x + size) % size)) * 4 + a]!;

/** A worker stand-in: finishes `perCall` layers each time it is asked. */
class Later implements SurfaceBuilder {
  healthy = true;
  queue: { m: SurfaceMaterial; size: number }[] = [];
  lost: { name: string; size: number }[] = [];
  perCall = 1;
  request(m: SurfaceMaterial, size: number) { this.queue.push({ m, size }); }
  collect(): BakedSurface[] { return this.queue.splice(0, this.perCall).map((q) => bakeSurface(q.m, q.size)); }
  failed() { return this.lost.splice(0); }
}

test("each material is textured, keeps the ground's colour on average, and repeats without an edge", () => {
  for (const m of SURFACE_MATERIALS) {
    const size = 64, b = bakeSurface(m, size), n = size * size;
    for (let a = 0; a < 3; a++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += b.albedo[i * 4 + a]! / 127.5;
      assert.ok(Math.abs(sum / n - 1) < 0.015, `${m.name} channel ${a} averages ${sum / n}`);
    }
    // The step across the seam is like the steps inside.
    for (const [data, a] of [[b.albedo, 1], [b.albedo, 3], [b.detail, 0], [b.detail, 1]] as const) {
      let seam = 0, inside = 0;
      for (let y = 0; y < size; y++) {
        seam += Math.abs(texel(data, size, -1, y, a) - texel(data, size, 0, y, a)) + Math.abs(texel(data, size, y, -1, a) - texel(data, size, y, 0, a));
        for (const x of [9, 21, 33, 47]) inside += (Math.abs(texel(data, size, x, y, a) - texel(data, size, x + 1, y, a)) + Math.abs(texel(data, size, y, x, a) - texel(data, size, y, x + 1, a))) / 4;
      }
      assert.ok(seam < inside * 1.7 + size, `${m.name}: ${seam} across the seam, ${inside} inside`);
    }
    let rough = 0, flat = 0;
    for (let i = 0; i < n; i++) { rough += b.detail[i * 4 + 2]! / 255; if (Math.hypot(b.detail[i * 4]! - 127.5, b.detail[i * 4 + 1]! - 127.5) < 1.5) flat++; }
    assert.ok(Math.abs(rough / n - m.roughness) < 0.15, `${m.name} roughness ${rough / n}`);
    assert.ok(flat < n * 0.6, `${m.name} has relief`);
  }
  assert.throws(() => bakeSurface(SURFACE_MATERIALS[0]!, 100), /power of two/);
});

test("a texture is the same wherever it is made, and a smaller one is the same picture", () => {
  for (const m of SURFACE_MATERIALS) {
    const here = bakeSurface(m, 64), { result, transfer } = runJob({ kind: "surface", id: 3, material: structuredClone(m), size: 64 });
    assert.ok(result.kind === "surface" && result.name === m.name && transfer.length === 2);
    assert.deepEqual(result.albedo, here.albedo);
    assert.deepEqual(result.detail, here.detail);
  }
  const rock = SURFACE_MATERIALS[3]!, big = bakeSurface(rock, 256), small = bakeSurface(rock, 64);
  let sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
  const n = 64 * 64;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    let a = 0;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) a += texel(big.albedo, 256, x * 4 + i, y * 4 + j, 1) / 16;
    const b = texel(small.albedo, 64, x, y, 1);
    sx += a; sy += b; xx += a * a; yy += b * b; xy += a * b;
  }
  const r = (n * xy - sx * sy) / Math.sqrt((n * xx - sx * sx) * (n * yy - sy * sy));
  assert.ok(r > 0.8, `correlation ${r}`);
});

test("materials lie where the ground's colours say, and a cut lays bare soil, then rock", () => {
  for (let i = 0; i < 400; i++) {
    const w = surfaceWeights(i * 7.3, -30 + (i % 90), i * -3.1, (i % 40) * 0.4);
    assert.ok(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9 && w.every((v) => v >= 0));
  }
  const top = (y: number, depth = 0) => { const w = surfaceWeights(0, y, 0, depth); return w.indexOf(Math.max(...w)); };
  assert.deepEqual([top(-10), top(17), top(27), top(45)], [0, 1, 3, 4]);
  assert.deepEqual([top(-10, 0.2), top(-10, 2), top(-10, 12)], [0, 2, 3]);
  assert.equal(top(45, 2), 2, "under snow there is soil too");

  // The mesher records the depth: none on untouched ground, real in a pit.
  const job = { level: 0, cx: 0, cy: 0, cz: 0, cells: 16, voxel: 1, version: 0 };
  const spec = { seed: 7, caves: null };
  let mesh = null, cy = -4;
  for (; cy < 4; cy++) { mesh = meshChunk(spec, { ...job, cy }, []); if (mesh.count > 100) break; }
  assert.equal(mesh!.depths.length, mesh!.count);
  assert.ok(Math.max(...mesh!.depths) < 0.1);
  const p = mesh!.positions, mid = Math.floor(mesh!.count / 2) * 3;
  const pit = meshChunk(spec, { ...job, cy }, [{ op: "remove", x: p[mid]!, y: p[mid + 1]!, z: p[mid + 2]!, r: 3 }]);
  assert.ok(Math.max(...pit.depths) > 1.5);
});

test("streaming: the set in use stays until the next is whole, and late results of an old size are dropped", () => {
  const b = new Later(), lib = new SurfaceLibrary(SURFACE_MATERIALS, b);
  lib.want(16);
  let frames = 0;
  while (!lib.tick()) { assert.equal(lib.set, null); assert.ok(++frames < 20); }
  assert.equal(lib.set!.size, 16);
  assert.deepEqual(lib.set!.layers.map((l) => l.name), SURFACE_MATERIALS.map((m) => m.name));
  lib.want(64);
  lib.tick(); lib.tick();
  assert.equal(lib.set!.size, 16, "half a set is not used");
  lib.want(32); // the device changed its mind
  frames = 0;
  while (!lib.tick()) assert.ok(++frames < 30 && lib.set!.size === 16);
  assert.equal(lib.set!.size, 32);
  assert.ok(lib.stats.dropped >= 4);
  lib.want(64); lib.want(32);
  assert.equal(lib.busy, false, "back to the size in use: nothing to make");
});

test("no worker, or one that fails: textures are made here at a size that is not felt, with the reason", () => {
  const alone = new SurfaceLibrary(SURFACE_MATERIALS);
  alone.want(512);
  let made = 0;
  while (!alone.tick()) { assert.equal(alone.stats.bakedHere, ++made, "one layer a frame"); assert.ok(made < 10); }
  assert.equal(alone.set!.size, MAIN_THREAD_SIZE);
  assert.match(alone.reason, /No worker.*64 texels instead of 512/);

  const b = new Later(), lib = new SurfaceLibrary(SURFACE_MATERIALS, b);
  lib.want(256);
  b.queue.length = 0;
  b.lost.push({ name: "rock", size: 256 });
  for (let i = 0; i < 10 && !lib.set; i++) lib.tick();
  assert.equal(lib.set!.size, MAIN_THREAD_SIZE);
  assert.match(lib.reason, /could not/);
  lib.want(128);
  b.lost.push({ name: "rock", size: 128 });
  b.queue.length = 0;
  lib.tick();
  assert.equal(lib.set!.size, MAIN_THREAD_SIZE, "what is there already is kept");
  assert.equal(lib.busy, false);

  // The real pool without workers hands every job back.
  const pool = new GenerationPool({ size: 1 }), third = new SurfaceLibrary(SURFACE_MATERIALS, pool.surfaceBuilder());
  third.want(128);
  for (let i = 0; i < 10 && !third.set; i++) third.tick();
  assert.equal(third.set!.size, MAIN_THREAD_SIZE);
});

const backend = (renderer: any = {}) => ({ THREE, backend: "webgl2", renderer } as any);

test("the view uploads a layer a frame, swaps whole sets, and never goes back to untextured", () => {
  const b = new Later(), ready: any[] = [];
  b.perCall = 99;
  const v = new SurfaceView(backend({ initTexture: (t: any) => ready.push(t) }), new SurfaceLibrary(SURFACE_MATERIALS, b));
  const level = (size: number) => ({ ...SURFACE_LEVELS[0]!, size });
  v.setLevel(level(32));
  assert.equal(v.uniforms.uSurf!.value.x, 0, "plain colours until the first set");
  let n = 0;
  while (!v.settled) { v.update(); assert.ok(++n < 40); }
  assert.equal(v.stats.layerUploads, SURFACE_MATERIALS.length * 2);
  assert.ok(n >= SURFACE_MATERIALS.length * 2);
  assert.equal(v.uniforms.uSurf!.value.x, 1);
  const first = v.current!;
  let freed = 0;
  first.albedo.addEventListener("dispose", () => freed++);
  assert.deepEqual([...first.albedo.image.data.subarray(0, 64)], [...bakeSurface(SURFACE_MATERIALS[0]!, 32).albedo.subarray(0, 64)]);
  v.setLevel(level(64));
  for (let i = 0; i < 40 && v.current === first; i++) {
    assert.equal(v.uniforms.tSurfA!.value, first.albedo);
    assert.equal(v.uniforms.uSurf!.value.x, 1);
    assert.equal(freed, 0, "the old set is not freed while it is drawn");
    v.update();
  }
  assert.equal(v.current!.size, 64);
  assert.equal(v.uniforms.tSurfA!.value, v.current!.albedo);
  assert.equal(freed, 1);
  assert.equal(v.library.set!.layers.length, 0, "the pixels are let go once uploaded");
  v.dispose();
});

test("levels: always a texture, each cheaper than the last, numbers only, and reversible", () => {
  for (let i = 0; i < SURFACE_LEVELS.length; i++) {
    const l = SURFACE_LEVELS[i]!;
    assert.ok(l.size >= MAIN_THREAD_SIZE && l.reach >= 50);
    if (i) assert.ok(l.size < SURFACE_LEVELS[i - 1]!.size && l.reach < SURFACE_LEVELS[i - 1]!.reach);
  }
  const v = new SurfaceView(backend(), new SurfaceLibrary()), m = v.material(), version = m.version, key = m.customProgramCacheKey();
  for (const l of SURFACE_LEVELS) v.setLevel(l);
  assert.equal(m.version, version, "no recompile");
  assert.equal(m.customProgramCacheKey(), key);
  const vq = new VisualQuality([{ id: "materials", label: "Materials", levels: SURFACE_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  vq.follow(4, 1, "over budget", "cut");
  assert.equal(vq.level("materials"), 3);
  vq.pin("materials", 0, 2);
  vq.follow(3, 3, "still over", "cut");
  assert.equal(vq.level("materials"), 0);
  vq.reset(4);
  assert.equal(vq.level("materials"), 3);
  assert.match(vq.log[0]!.reason, /over budget/);
});

test("the shader fits three's physical material, and wet ground and snow build on it", () => {
  const v = new SurfaceView(backend(), new SurfaceLibrary());
  const u = { uWet: { value: 0.5 }, uSheen: { value: 2 }, uCover: { value: 0 }, uWetSky: { value: new THREE.Color() }, uWetHorizon: { value: new THREE.Color() } };
  const compile = (m: any) => { const s = { uniforms: {} as any, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader }; m.onBeforeCompile(s, null); return s; };
  const ground = v.material();
  makeWet(ground, u, "ground");
  const g = compile(ground), at = (t: string) => { const i = g.fragmentShader.indexOf(t); assert.ok(i > 0, t); return i; };
  assert.match(g.vertexShader, /vSurfDepth = aDepth/);
  assert.match(g.vertexShader, /vWetP = /);
  assert.equal(g.uniforms.tSurfA, v.uniforms.tSurfA);
  assert.equal(g.uniforms.uWet, u.uWet);
  // Colour before wetness before light; relief before snow; roughness before wet roughness before light.
  assert.ok(at("surfTint * k") < at("#include <color_fragment>") && at("#include <color_fragment>") < at("1.0 - 0.38 * uWet"));
  assert.ok(at("surfBend, 0.0") < at("snowHere = facing"));
  assert.ok(at("roughnessFactor = surfRough") < at("0.75 * uWet") && at("0.75 * uWet") < at("#include <lights_physical_fragment>"));
  assert.ok(at("indirectDiffuse *= surfOpen") > at("#include <aomap_fragment>"));
  const bark = v.material({ only: "bark", color: "#43301f" });
  assert.match(compile(bark).fragmentShader, /surfLayer\(5, 1\.0/);
  assert.notEqual(bark.customProgramCacheKey(), ground.customProgramCacheKey());
  assert.throws(() => v.material({ only: "marble" }), /marble/);
  assert.throws(() => new SurfaceView(backend(), new SurfaceLibrary(SURFACE_MATERIALS.slice(0, 2))).material(), /five materials/);
});

test("fallbacks: WebGPU and a shader that does not compile keep plain colours, with the reason", () => {
  const gpu = new SurfaceView({ THREE, backend: "webgpu", renderer: {} } as any, new SurfaceLibrary());
  assert.equal(gpu.mode, "plain");
  assert.match(gpu.reason, /GLSL/);
  gpu.setLevel(SURFACE_LEVELS[0]!);
  gpu.update();
  assert.ok(gpu.settled && gpu.uniforms.uSurf!.value.x === 0);

  const props = new Map<any, any>(), v = new SurfaceView(backend({ properties: { get: (m: any) => props.get(m) } }), new SurfaceLibrary());
  const m = v.material(), version = m.version;
  v.setLevel(SURFACE_LEVELS[3]!);
  v.update();
  assert.equal(v.mode, "textured");
  props.set(m, { currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: "ERROR: 0:9: nope" } } } });
  v.update();
  assert.equal(v.mode, "plain");
  assert.match(v.reason, /ERROR: 0:9: nope/);
  assert.ok(m.version > version, "the material is compiled again, plain");
  const s = { uniforms: {} as any, vertexShader: "a", fragmentShader: "b" };
  m.onBeforeCompile(s, null);
  assert.deepEqual([s.vertexShader, s.fragmentShader], ["a", "b"]);
});
