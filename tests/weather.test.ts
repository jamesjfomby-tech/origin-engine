import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { skyAt } from "../packages/lighting/src/index.ts";
import { COMBAT_RANGE, WeatherCycle, fogTransmission, overcast, steadyWeather, weatherLook, type WeatherKind } from "../packages/lighting/src/weather.ts";
import { ShelterMap, WeatherView, makeWet } from "../packages/renderer/src/weather.ts";
import { applySky } from "../packages/renderer/src/look.ts";
import { VegetationProbe } from "../packages/renderer/src/plants.ts";
import { VisualQuality, WEATHER_LEVELS } from "../packages/renderer/src/visual.ts";

const CLEAR = { fogNear: 260, fogFar: 2400 };
const cycle = () => new WeatherCycle([{ kind: "rain", from: 10, to: 40, fade: 6 }, { kind: "storm", from: 24, to: 46, fade: 6 }, { kind: "fog", from: 60, to: 80, fade: 5 }], 90);

test("weather is a function of time: the same clock gives the same weather, with soft edges and no jumps", () => {
  const a = cycle(), b = cycle();
  const kinds = new Set<WeatherKind>();
  let prev = a.at(0);
  for (let t = 0; t < 200; t += 0.05) {
    const w = a.at(t);
    assert.deepEqual(w, b.at(t));
    kinds.add(w.kind);
    for (const k of ["rain", "storm", "fog", "cloud", "wet"] as const) {
      assert.ok(w[k] >= 0 && w[k] <= 1);
      assert.ok(Math.abs(w[k] - prev[k]) < 0.02, `${k} jumps at ${t.toFixed(2)}`);
    }
    prev = w;
  }
  assert.deepEqual([...kinds].sort(), ["clear", "fog", "rain", "storm"]);
  assert.deepEqual(a.at(-10), a.at(80), "any time, before the start too");
  assert.throws(() => new WeatherCycle([{ kind: "rain", from: 0, to: 5, fade: 4 }], 60), /does not fit/);
  assert.throws(() => new WeatherCycle([], 0), /positive length/);
});

test("surfaces soak while it rains and stay wet after it stops", () => {
  const c = cycle();
  assert.ok(c.at(12).wet < 0.1 && c.at(40).wet > 0.9);
  const after = c.at(52);
  assert.equal(after.rain, 0);
  assert.ok(after.wet > 0.5 && after.wet < c.at(46).wet, `drying: ${after.wet}`);
  assert.ok(c.at(75).wet < after.wet, "fog does not wet the ground");
});

test("lightning: storms only, and never two flashes within 3 seconds", () => {
  let last = -Infinity, strikes = 0, was = 0;
  for (let t = 0; t < 700; t += 0.02) {
    assert.equal(steadyWeather("rain", t).flash, 0);
    const f = steadyWeather("storm", t).flash;
    if (f > 0 && was === 0) {
      assert.ok(t - last > 3, `flashes ${t - last} s apart`);
      last = t;
      strikes++;
    }
    was = f;
  }
  assert.ok(strikes >= 90, `${strikes} strikes`);
});

test("readability at combat range never falls under 0.5, in any weather at any hour", () => {
  const c = cycle();
  for (let t = 0; t < 90; t += 0.25) {
    const w = c.at(t), look = weatherLook(w, CLEAR);
    const through = fogTransmission(look.fogNear, look.fogFar, COMBAT_RANGE) * (1 - 0.12 * w.rain);
    assert.ok(look.light * through >= 0.5 - 1e-9 && Math.abs(look.readability - look.light * through) < 1e-12);
    assert.ok(look.light <= 1 && look.fogNear < look.fogFar && look.fogFar <= CLEAR.fogFar);
    for (let hour = 0; hour < 24; hour += 3) {
      const sky = skyAt(hour), o = overcast(sky, w, look);
      const total = o.key.intensity + o.hemi.intensity, before = sky.key.intensity + sky.hemi.intensity;
      assert.ok(o.light >= 0.5 - 1e-9, `hour ${hour}: ${o.light}`);
      assert.ok(Math.abs(total / before - o.light / sky.light) < 1e-9, "the lights add up to the light reported");
      assert.match(o.fog + o.key.color + o.sky.top, /^(#[0-9a-f]{6}){3}$/);
    }
  }
  const sky = skyAt(13), storm = steadyWeather("storm"), o = overcast(sky, storm, weatherLook(storm, CLEAR));
  assert.ok(o.key.intensity / (o.key.intensity + o.hemi.intensity) < sky.key.intensity / (sky.key.intensity + sky.hemi.intensity) / 2, "clouds soften shadows");
  assert.equal(overcast(sky, steadyWeather("clear"), weatherLook(steadyWeather("clear"), CLEAR)), sky, "clear weather changes nothing");
});

test("the shelter map follows the camera, fills nearest first, and refills what an edit changed", () => {
  let pit = 0;
  const surface = (x: number, z: number) => x * 0.5 + z - (Math.hypot(x - 3, z) <= 2 ? pit : 0);
  const m = new ShelterMap(surface, 32);
  assert.equal(m.update(0, 0, 9), 9);
  assert.equal(m.at(1, 1), 1.5, "the nearest ring is there");
  assert.equal(m.at(9, 0), null);
  assert.ok(m.waiting > 0);
  while (m.update(0, 0, 200));
  assert.equal(m.waiting, 0);
  assert.equal(m.update(0, 0), 0, "standing still costs nothing");
  assert.ok(m.update(1, 0) <= 31, "one step refills one column");
  for (const [x, z] of [[-14, 3], [10, -15], [16, 15]]) assert.equal(m.at(x!, z!), surface(x!, z!));
  pit = 4;
  m.invalidate(3, 0, 2);
  m.update(1, 0);
  assert.equal(m.at(3, 0), surface(3, 0));
  // A teleport: no height from the old place is left standing for the new one.
  m.update(5000, 5000, 10);
  for (let i = 0; i < m.data.length; i++) assert.ok(m.data[i] === -10000 || m.data[i]! > 7000 || m.data[i]! < 60);
  assert.equal(m.at(4990, 5000), null);
  assert.equal([...m.data].filter((v) => v > 7000).length, 10);
});

function world() {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#ffffff", CLEAR.fogNear, CLEAR.fogFar);
  const ground = new THREE.Group();
  ground.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshLambertMaterial()));
  scene.add(ground);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(10, 8, 6), new THREE.MeshBasicMaterial({ vertexColors: true }));
  sky.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(sky.geometry.attributes.position!.count * 3), 3));
  sky.add(new THREE.Mesh(new THREE.CircleGeometry(1), new THREE.MeshBasicMaterial({ color: "#ffeecc" })));
  scene.add(sky);
  return { scene, ground, grass: new THREE.Group(), sky, sunLight: new THREE.DirectionalLight(), hemiLight: new THREE.HemisphereLight(), base: { sun: 1, hemi: 1, fogFar: CLEAR.fogFar } } as any;
}
const camera = () => new THREE.PerspectiveCamera(60, 1, 0.1, 4000);

function step(v: WeatherView, kind: WeatherKind, under = false) {
  const w = steadyWeather(kind), look = weatherLook(w, CLEAR);
  v.update(camera(), w, look, overcast(skyAt(13), w, look), 1, 600, under);
}

test("each level draws fewer streaks of the same weather; clear weather and lakes draw none", () => {
  const w = world();
  const v = new WeatherView({ THREE, backend: "webgl2", renderer: {} } as any, w, { surface: () => 0, wet: (o) => (o.parent === w.ground ? "ground" : null) });
  assert.equal(v.mode, "shaded");
  assert.equal(v.stats.wetMaterials, 1);
  const rain = v.group.getObjectByName("rain"), splash = v.group.getObjectByName("splashes");
  let last = Infinity, fog = 0;
  for (const level of WEATHER_LEVELS) {
    v.setLevel(level);
    step(v, "storm");
    assert.equal(rain.geometry.instanceCount, level.drops);
    assert.equal(splash.visible, level.splashes > 0);
    assert.ok(v.stats.drops > 0 && v.stats.drops < last, "never off, always cheaper");
    assert.ok(level.drops <= rain.geometry.attributes.seed.count && level.splashes <= splash.geometry.attributes.seed.count);
    last = v.stats.drops;
    assert.equal(v.wet.uWet.value, 1, "the ground is as wet at every level");
    if (fog) assert.equal(w.scene.fog.far, fog, "the fog is the same at every level");
    fog = w.scene.fog.far;
  }
  assert.ok(fog < CLEAR.fogFar);
  step(v, "storm", true);
  assert.equal(rain.visible, false, "no rain under water");
  step(v, "clear");
  assert.ok(!rain.visible && !splash.visible && w.scene.fog.far === CLEAR.fogFar && w.scene.fog.near === CLEAR.fogNear && v.wet.uWet.value === 0, "clear weather undoes it all");
  v.warm(true);
  step(v, "clear");
  assert.ok(rain.visible && splash.visible && (rain.material as any).uniforms.opacity.value === 0, "warming draws both, invisibly");

  const vq = new VisualQuality([{ id: "weather", label: "Weather", levels: WEATHER_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  vq.follow(4, 1, "over budget", "cut");
  assert.equal(vq.level("weather"), 3);
  vq.pin("weather", 0, 2);
  vq.reset(3);
  assert.equal(vq.level("weather"), 3);
  v.dispose();
  assert.equal(w.scene.getObjectByName("weather"), undefined);
});

test("the wet look fits the real Lambert shader and keeps a material's own hook", () => {
  const u = { uWet: { value: 0.5 }, uSheen: { value: 2 }, uWetSky: { value: new THREE.Color() }, uWetHorizon: { value: new THREE.Color() } };
  const compile = (m: any) => {
    const s = { uniforms: {} as any, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader };
    m.onBeforeCompile(s, null);
    return s;
  };
  const ground = new THREE.MeshLambertMaterial();
  makeWet(ground, u, "ground");
  const g = compile(ground);
  assert.match(g.vertexShader, /vWetP = /);
  for (const part of [/uniform vec3 uWetHorizon/, /diffuseColor\.rgb \*= 1\.0 - 0\.38/, /outgoingLight = mix\(outgoingLight, wetS/]) assert.match(g.fragmentShader, part);
  assert.equal(g.uniforms.uWet, u.uWet, "shared, so weather changes numbers and never programs");

  const leaf = new THREE.MeshLambertMaterial();
  leaf.onBeforeCompile = (s: any) => { s.uniforms.wind = { value: 1 }; };
  leaf.customProgramCacheKey = () => "wind-3";
  makeWet(leaf, u, "foliage");
  const l = compile(leaf);
  assert.ok(l.uniforms.wind && l.uniforms.uWet && !l.uniforms.uSheen);
  assert.equal(leaf.customProgramCacheKey(), "wind-3|wet-foliage");
  assert.notEqual(ground.customProgramCacheKey(), leaf.customProgramCacheKey());
});

test("fallbacks: WebGPU and a shader that does not compile get plain rain, with the reason", () => {
  const gpu = new WeatherView({ THREE, backend: "webgpu", renderer: {} } as any, world(), { surface: () => 0, wet: () => "ground" });
  assert.equal(gpu.mode, "plain");
  assert.match(gpu.reason, /GLSL/);
  assert.equal(gpu.stats.wetMaterials, 0);

  const props = new Map<any, any>();
  const w = world();
  const bad = new WeatherView({ THREE, backend: "webgl2", renderer: { properties: { get: (m: any) => props.get(m) } } } as any, w, { surface: () => 0 });
  bad.setLevel(WEATHER_LEVELS[0]!);
  step(bad, "storm");
  assert.equal(bad.mode, "shaded");
  props.set(bad.group.getObjectByName("rain").material, { currentProgram: { diagnostics: { runnable: false, vertexShader: { log: "ERROR: 0:9: nope" } } } });
  step(bad, "storm");
  assert.equal(bad.mode, "plain");
  assert.match(bad.reason, /did not compile: ERROR: 0:9: nope/);
  for (const v of [gpu, bad]) {
    v.setLevel(WEATHER_LEVELS[3]!);
    step(v, "storm");
    const lines = v.group.children.find((o: any) => o.isLineSegments);
    assert.ok(lines.visible && v.stats.drops > 0, "it still rains");
    assert.ok(!v.group.getObjectByName("rain").visible);
    step(v, "clear");
    assert.equal(lines.visible, false);
  }
});

test("clouds fade the sun's disc and clear skies bring it back; pixel probes never see the rain", () => {
  const w = world();
  const b = { THREE, backend: "webgl2" } as any;
  const disc = w.sky.children[0], own = disc.material.color.clone();
  const storm = steadyWeather("storm");
  applySky(b, w, overcast(skyAt(13), storm, weatherLook(storm, CLEAR)));
  assert.equal(disc.visible, false);
  applySky(b, w, skyAt(13));
  assert.ok(disc.visible && disc.material.color.equals(own));

  const seen: string[] = [];
  const renderer = {
    getRenderTarget: () => null, setRenderTarget() {}, getScissorTest: () => false, setScissorTest() {}, clear() {}, readRenderTargetPixels() {},
    render: (s: any) => s.traverseVisible((o: any) => { if (o.isMesh) seen.push(o.name || "ground"); }),
  };
  const v = new WeatherView({ ...b, renderer }, w, { surface: () => 0 });
  v.setLevel(WEATHER_LEVELS[0]!);
  step(v, "storm");
  new VegetationProbe({ ...b, renderer }, 4, 4).measure(w, camera(), [], 100, [0, 100]);
  assert.deepEqual(seen, ["ground"]);
  assert.ok(v.group.visible && v.group.getObjectByName("rain").visible, "the rain is back after the probe");
});
