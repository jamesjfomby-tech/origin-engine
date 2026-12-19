/** Look zones: a place with its own light, haze, finish, small lights and surfaces (slice 66). */
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { EFFECTS, ZONE_EFFECTS } from "../packages/animation/src/particles.ts";
import { skyAt } from "../packages/lighting/src/index.ts";
import { LIGHT_KINDS, LightField, ZONE_LIGHTS } from "../packages/lighting/src/lights.ts";
import { fogTransmission, steadyWeather, weatherLook } from "../packages/lighting/src/weather.ts";
import { LookZones, burning, type LookZone } from "../packages/lighting/src/zones.ts";
import { BUILDING_MATERIALS, SurfaceLibrary, bakeSurface } from "../packages/materials/src/surfaces.ts";
import { LookView } from "../packages/renderer/src/zones.ts";
import { SurfaceView } from "../packages/renderer/src/surfaces.ts";
import { SURFACE_LEVELS } from "../packages/renderer/src/visual.ts";

const PALETTE = { sun: "#ff9a50", sky: "#8090c0", ground: "#604830", fog: "#c08060", top: "#405080", horizon: "#e0a070" };
const TOWN: LookZone = { name: "town", x: 0, z: 0, radius: 100, edge: 80, sight: 0.5, air: { palette: PALETTE, strength: 1 }, grade: { exposure: 1.2, tint: [1.1, 1, 0.9], bloom: 2 }, weather: { cloud: 0.9, storm: 1, fog: 0.6 } };
const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const tones = (s: ReturnType<typeof skyAt>) => [s.key.color, s.hemi.sky, s.hemi.ground, s.fog, s.sky.top, s.sky.mid, s.sky.horizon].flatMap(rgb);

test("walking in and out of a zone never cuts: every value and colour moves in small steps and comes back", () => {
  const z = new LookZones([TOWN]), noon = skyAt(13);
  let last = z.now && { ...z.now }, sky = noon, most = 0, colour = 0, peak = 0, furthest = 0;
  z.frame(0, -400, 0);
  // At a gallop, 24 m/s.
  for (let x = -400; x <= 400; x += 0.4) {
    z.frame(1 / 60, x, 0);
    for (const k of Object.keys(last) as (keyof typeof last)[]) most = Math.max(most, Math.abs(z.now[k] - last[k]));
    const s = z.sky(noon);
    const a = tones(s), b = tones(sky);
    for (let i = 0; i < a.length; i++) colour = Math.max(colour, Math.abs(a[i]! - b[i]!));
    furthest = Math.max(furthest, Math.abs(a[2]! - tones(noon)[2]!));
    last = { ...z.now }; sky = s; peak = Math.max(peak, z.now.exposure);
  }
  assert.ok(most < 0.012, `largest step ${most}`);
  assert.ok(colour <= 3, `largest colour step ${colour} of 255`);
  assert.ok(furthest > 20, `the colours do change (${furthest})`);
  assert.ok(peak > 1.19, "the zone is fully there inside");
  for (let i = 0; i < 600; i++) z.frame(1 / 60, 400, 0);
  assert.deepEqual({ ...z.now }, { exposure: 1, saturation: 1, contrast: 1, r: 1, g: 1, b: 1, bloom: 1, haze: 1, sight: 1, cloud: 0, storm: 0, fog: 0 });
  assert.equal(z.zone, null);
});

test("overlapping zones share the place, any outline works, and what a game asks is held to limits", () => {
  const z = new LookZones([TOWN, { ...TOWN, name: "square", x: 60, grade: { exposure: 9, saturation: -3, tint: [9, 0, Number.NaN] } }, { name: "wall", x: 0, z: 900, distance: (x, q) => Math.max(Math.abs(x), Math.abs(q - 900)) - 50, edge: 10 }]);
  z.frame(0.016, 30, 0);
  assert.ok(z.shares[0]! + z.shares[1]! <= 1.0001);
  assert.ok(z.now.exposure <= 1.3 && z.now.saturation >= 0.6 && z.now.r <= 1.3 && z.now.g >= 0.75 && Number.isFinite(z.now.b));
  z.snap(); z.frame(0.016, 49, 949);
  assert.equal(z.zone!.name, "wall");
  assert.equal(z.share(2, 59, 900) > 0, true);
  assert.equal(z.share(2, 61, 900), 0);
  assert.throws(() => new LookZones([{ name: "nowhere", x: 0, z: 0 }]), /radius or a distance/);
});

test("a storm that never leaves keeps combat readable, and never makes the weather lighter", () => {
  const z = new LookZones([TOWN]);
  z.frame(0.016, 0, 0);
  for (const kind of ["clear", "rain", "blizzard"] as const) {
    const w = steadyWeather(kind, 30), here = z.weather(w), l = weatherLook(here, { fogNear: 60, fogFar: 600 });
    assert.ok(here.cloud >= Math.max(w.cloud, 0.89) && here.storm >= w.storm && here.fog >= w.fog);
    assert.equal(here.rain, w.rain);
    assert.ok(l.readability >= 0.5, `${kind}: ${l.readability}`);
    assert.ok(fogTransmission(l.fogNear, l.fogFar, 10) > 0);
  }
  const plain = new LookZones([{ name: "a", x: 0, z: 0, radius: 5 }]), w = steadyWeather("rain", 5);
  plain.frame(0.016, 0, 0);
  assert.equal(plain.weather(w), w);
});

test("night lights come on over dusk, by day under a heavy sky or underground, and other lights always burn", () => {
  const at = (h: number) => burning("night", skyAt(h));
  assert.equal(at(13), 0);
  assert.equal(at(1), 1);
  let last = 0;
  for (let h = 16; h < 22; h += 0.01) { const v = at(h); assert.ok(v >= last - 1e-9 && v - last < 0.04, `${h}`); last = v; }
  assert.equal(burning("night", skyAt(13), 1), 1);
  assert.equal(burning("always", skyAt(13)), 1);
});

test("a light can have its own colour and reach; the town's tables fit", () => {
  const f = new LightField({ name: "t", lights: 8, perCell: 4, shadows: 0, size: 256, every: 1 }, [...LIGHT_KINDS, ...ZONE_LIGHTS]);
  for (let i = 0; i < 60; i++) { f.set("lamp", "game", 4, 2, 0, 5, false, { color: [0, 1, 0], radius: 900 }); f.update(i / 60, 1 / 60, 0, 2, 0); }
  let row = 0;
  while (!(f.data[row * 8 + 3]! > 0)) row++;
  assert.equal(f.data[row * 8 + 3], 40, "reach is held to 40 m");
  assert.equal(f.data[row * 8 + 4], 0);
  assert.ok(f.data[row * 8 + 5]! > 1);
  assert.ok(EFFECTS.length + ZONE_EFFECTS.length <= 16);
  assert.equal(new Set([...EFFECTS, ...ZONE_EFFECTS].map((e) => e.name)).size, EFFECTS.length + ZONE_EFFECTS.length);
});

test("building textures keep the colour under them, repeat without an edge, and have relief", () => {
  for (const m of BUILDING_MATERIALS) {
    const size = 64, n = size * size, b = bakeSurface(m, size);
    for (let a = 0; a < 3; a++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += b.albedo[i * 4 + a]! / 127.5;
      assert.ok(Math.abs(sum / n - 1) < 0.02, `${m.name} channel ${a} averages ${sum / n}`);
    }
    let seam = 0, worst = 0;
    const px = (x: number, y: number) => b.albedo[(((y + size) % size) * size + ((x + size) % size)) * 4 + 1]!;
    for (let c = 0; c < size; c++) {
      let s = 0;
      for (let y = 0; y < size; y++) s += Math.abs(px(c, y) - px(c + 1, y)) + Math.abs(px(y, c) - px(y, c + 1));
      if (c === size - 1) seam = s; else worst = Math.max(worst, s);
    }
    assert.ok(seam <= worst * 1.15 + size, `${m.name}: ${seam} across the seam, ${worst} at most inside`);
    let bent = 0;
    for (let i = 0; i < n; i++) if (Math.hypot(b.detail[i * 4]! - 127.5, b.detail[i * 4 + 1]! - 127.5) > 1.5) bent++;
    if (m.name !== "marble") assert.ok(bent > n * 0.15, `${m.name} has relief (${bent})`);
  }
});

const fake = () => ({ THREE, backend: "webgl2", renderer: { properties: new Map(), capabilities: { isWebGL2: true, getMaxAnisotropy: () => 1 }, extensions: { has: () => true, get: () => ({}) } } }) as any;
const shader = () => ({ uniforms: {} as any, vertexShader: THREE.ShaderLib.standard!.vertexShader, fragmentShader: THREE.ShaderLib.standard!.fragmentShader });

test("a game's material wears a surface and keeps its own shader change; taking it down gives the material back", () => {
  const v = new SurfaceView(fake(), new SurfaceLibrary(BUILDING_MATERIALS));
  v.setLevel(SURFACE_LEVELS[0]!);
  const a: any = new THREE.MeshStandardMaterial({ color: "#aa7744" }), b: any = new THREE.MeshStandardMaterial(), c: any = new THREE.MeshStandardMaterial();
  let own = 0;
  a.onBeforeCompile = (s: any) => { own++; s.fragmentShader = `// the game's\n${s.fragmentShader}`; };
  v.wear(a, "stone"); v.wear(b, "wood"); v.wear(c, "stone", 0.5);
  assert.equal(b.customProgramCacheKey(), c.customProgramCacheKey(), "one program for all that wear a surface");
  assert.notEqual(a.customProgramCacheKey(), b.customProgramCacheKey());
  const s = shader(); a.onBeforeCompile(s, {});
  assert.equal(own, 1);
  assert.match(s.fragmentShader, /the game's/);
  assert.match(s.fragmentShader, /int layer = int\(uWorn/);
  assert.match(s.vertexShader, /vSurfP = transformed/);
  assert.equal(s.uniforms.uWorn.value.x, BUILDING_MATERIALS.findIndex((m) => m.name === "stone"));
  const d: any = new THREE.MeshStandardMaterial(); v.wear(d, { pick: "return color.g > color.r ? -1 : SURF_WOOD;" });
  const t = shader(); d.onBeforeCompile(t, {});
  assert.match(t.fragmentShader, /#define SURF_WOOD 1\n/);
  assert.match(t.fragmentShader, /int wornPick\(vec3 color, vec3 normal\) \{\nreturn color.g/);
  assert.notEqual(d.customProgramCacheKey(), b.customProgramCacheKey());
  assert.throws(() => v.wear(a, "cheese"), /no surface material/);
  v.dispose();
  const after = shader(); a.onBeforeCompile(after, {});
  assert.doesNotMatch(after.fragmentShader, /uWorn/);
  assert.equal(a.color.getHexString(), "aa7744");
});

test("the view picks what is near, takes in the game's own lights, and reports a name it does not know", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(); scene.add(root);
  const world: any = { scene, root, sun: null, sky: null };
  const lights = Array.from({ length: 300 }, (_, i) => ({ kind: "window", x: i * 4, y: 2, z: 0, when: "night" as const }));
  const make = (z: LookZone[]) => new LookView(fake(), world, z, () => 0);
  assert.throws(() => make([{ ...TOWN, lights: [{ kind: "moonbeam", x: 0, y: 0, z: 0 }] }]), /no light called "moonbeam"/);
  assert.throws(() => make([{ ...TOWN, emitters: [{ effect: "soup", x: 0, y: 0, z: 0, rate: 1 }] }]), /no effect called "soup"/);
  const v = make([{ ...TOWN, radius: 1300, lights, emitters: [{ effect: "chimney smoke", x: 3, y: 6, z: 0, rate: 20 }] }]);
  const lamp = new THREE.PointLight("#ff0000", 3, 12); lamp.position.set(2, 2, 2); scene.add(lamp); lamp.updateMatrixWorld();
  const hidden = new THREE.Group(); hidden.visible = false; hidden.add(new THREE.PointLight("#00ff00", 3, 12)); scene.add(hidden);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()); scene.add(wall);
  v.wear(wall.material, "stone");
  const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 2, 5); camera.updateMatrixWorld();
  v.adopt();
  const copy = wall.material.clone(); copy.onBeforeCompile = wall.material.onBeforeCompile; copy.customProgramCacheKey = wall.material.customProgramCacheKey; scene.add(new THREE.Mesh(wall.geometry, copy)); v.wear(copy, "wood");
  for (let n = 1; n < 90; n++) v.update({ time: n / 30, dtMs: 33, x: 0, y: 0, z: 5, n }, camera, skyAt(0), [0.5, 0.2], 0, 720);
  assert.equal(v.stats.gameLights, 1, "the hidden one does not count");
  assert.ok(v.lights.field.stats.shown > 8 && v.lights.field.stats.shown <= 64);
  assert.ok(v.particles.field.alive > 10);
  const c = shader(); copy.onBeforeCompile(c, {} as any);
  assert.equal(c.fragmentShader.split("uniform vec2 uWorn").length, 2, "a copied material is dressed once");
  const group = v.group;
  v.dispose();
  assert.equal(Object.prototype.hasOwnProperty.call(wall.material, "onBeforeCompile"), false, "the game's material is as it was");
  assert.equal(group.children.some((c: any) => /lights|particles|sigil/.test(c.name)), false);
});
