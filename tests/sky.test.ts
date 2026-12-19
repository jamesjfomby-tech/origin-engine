import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { ThreeBackend } from "../packages/renderer/src/three.ts";
import { SkyView } from "../packages/renderer/src/sky.ts";
import { SKY_LEVELS } from "../packages/renderer/src/visual.ts";
import { skyAt, type SkyState } from "../packages/lighting/src/index.ts";
import { Air, blendSky } from "../packages/lighting/src/air.ts";
import { seasonLook, seasonMix, seasonalWeather, SEASONS } from "../packages/lighting/src/season.ts";
import { steadyWeather, weatherLook, overcast, type WeatherKind } from "../packages/lighting/src/weather.ts";

const CLEAR = { fogNear: 260, fogFar: 2400 };
const colours = (s: SkyState) => [s.fog, s.sky.top, s.sky.mid, s.sky.horizon, s.key.color, s.hemi.sky, s.hemi.ground].flatMap((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
const step = (a: SkyState, b: SkyState) => Math.max(...colours(a).map((v, i) => Math.abs(v - colours(b)[i]!)));

test("a year turns without a cut, and each season looks like itself", () => {
  let last = seasonMix(0);
  for (let i = 1; i <= 1460; i++) {
    const m = seasonMix(i / 1460);
    assert.ok(Math.abs(SEASONS.reduce((n, s) => n + m[s], 0) - 1) < 1e-9);
    for (const s of SEASONS) assert.ok(Math.abs(m[s] - last[s]) < 0.02, `${s} jumps on day ${i / 4}`);
    last = m;
  }
  const look = (s: any) => seasonLook(seasonMix(s)).forest;
  assert.ok(look("spring").blossom > 0.3 && look("summer").blossom === 0 && look("summer").autumn === 0);
  assert.ok(look("autumn").autumn === 1 && look("autumn").bare === 0 && look("winter").bare === 1);
  assert.equal(seasonLook(seasonMix("winter"), 0).cover, 0, "a warm country has no snow");
  assert.throws(() => seasonMix("monsoon" as any), /no season/);
  assert.deepEqual(seasonMix({ spring: 2, summer: 2 }), { spring: 0.5, summer: 0.5, autumn: 0, winter: 0 });
});

test("the season decides what falls, and readability holds in every weather of every season", () => {
  const winter = seasonLook(seasonMix("winter")), summer = seasonLook(seasonMix("summer"));
  assert.equal(seasonalWeather(steadyWeather("storm"), winter).kind, "blizzard");
  assert.equal(seasonalWeather(steadyWeather("blizzard"), summer).kind, "storm");
  assert.ok(seasonalWeather(steadyWeather("snow"), summer).snow < 0.01 && seasonalWeather(steadyWeather("snow"), summer).rain > 0.4);
  assert.ok(seasonalWeather(steadyWeather("rain"), winter).snow > 0.4 && seasonalWeather(steadyWeather("rain"), winter).rain < 0.01);
  assert.ok(seasonalWeather(steadyWeather("rain"), summer).wet > 0.9);
  for (let i = 0; i < 48; i++) for (const kind of ["clear", "drizzle", "rain", "downpour", "storm", "hail", "sleet", "snow", "blizzard", "fog"] as WeatherKind[]) {
    const w = seasonalWeather(steadyWeather(kind), seasonLook(seasonMix(i / 48)));
    for (const v of [w.rain, w.snow, w.storm, w.cover, w.wet, w.flood]) assert.ok(v >= 0 && v <= 1);
    assert.ok(weatherLook(w, CLEAR).readability >= 0.5, `${kind} at ${i / 48}`);
  }
});

test("the air drifts to a region's colours and into a cave, and the light below never vanishes", () => {
  const air = new Air(), noon = skyAt(12);
  air.frame(1);
  assert.deepEqual(air.apply(noon).sky, noon.sky, "nothing set, nothing changed");
  air.set({ palette: { mid: "#ff8080" }, strength: 1 });
  let last = air.apply(noon);
  for (let i = 0; i < 400; i++) {
    air.frame(1 / 60);
    const s = air.apply(noon);
    assert.ok(step(last, s) <= 4, "no step over four levels of 255");
    last = s;
  }
  assert.ok(last.sky.mid.startsWith("#f"), last.sky.mid);
  // At night the same region is as dark as night, only tinted.
  const night = air.apply(skyAt(0)).sky.mid;
  assert.ok(parseInt(night.slice(1, 3), 16) < 60, night);
  air.set({ cave: 1 });
  for (let i = 0; i < 600; i++) air.frame(1 / 60);
  const deep = air.apply(noon);
  assert.ok(deep.key.intensity < 0.01 && deep.hemi.intensity > 1.2);
  const haze = air.haze(260, 2400, { near: 6, far: 110 });
  assert.ok(Math.abs(haze.far - 110) < 2 && haze.near < 7);
});

test("a sky set from one frame to the next is reached in small steps, and exactly", () => {
  let s = skyAt(12);
  const goal = overcast(skyAt(18.3), steadyWeather("storm"), weatherLook(steadyWeather("storm"), CLEAR));
  for (let i = 0; i < 300; i++) {
    const next = blendSky(s, goal, 1 - Math.exp(-1 / 60 / 0.3));
    assert.ok(step(s, next) <= 14);
    s = next;
  }
  assert.ok(step(s, goal) === 0 && Math.abs(s.hemi.intensity - goal.hemi.intensity) < 1e-3);
  assert.ok(Math.abs(Math.hypot(...s.keyDirection) - 1) < 1e-9);
});

const backend = (webgpu = false) => ({ THREE, backend: webgpu ? "webgpu" : "webgl2", renderer: { properties: new Map() }, skyDome: ThreeBackend.prototype.skyDome }) as any;
const world = () => ({ scene: new THREE.Scene() }) as any;

test("the sky shows stars at night, a bow when the sun meets wet air, and nothing of it in a cave", () => {
  const w = world(), view = new SkyView(backend(), w, { radius: 1000 });
  view.setLevel(SKY_LEVELS[0]!);
  view.update(skyAt(0), { time: 1 });
  assert.ok(view.stats.stars > 0.95);
  view.update(skyAt(0), { time: 1, cave: 1 });
  assert.equal(view.stats.stars, 0);
  view.update(skyAt(8), { time: 2, wet: 1, rain: 0.1 });
  assert.ok(view.stats.rainbow > 0.1);
  view.update(skyAt(12), { time: 2, wet: 1 });
  assert.equal(view.stats.rainbow, 0, "the sun stands too high");
  view.update({ ...skyAt(8), cloud: 1 }, { time: 2, wet: 1 });
  assert.equal(view.stats.rainbow, 0, "no sun, no bow");
  view.update(skyAt(23), { time: 3, flies: 1 });
  assert.ok(view.flies.visible);
  for (let i = 0; i < 30; i++) view.placeFlies(500, -300, () => 12, () => 1);
  const home = view.flies.geometry.attributes.home;
  for (let i = 0; i < home.count; i++) assert.ok(Math.abs(home.getX(i) - 500) < 70 && Math.abs(home.getZ(i) + 300) < 70 && home.getY(i) > 12.4 && home.getY(i) < 14);
  view.dispose();
  assert.equal(w.scene.children.length, 0);
});

test("without its shader the sky is painted, and says why", () => {
  const w = world(), gpu = new SkyView(backend(true), w, { radius: 1000 });
  gpu.setLevel(SKY_LEVELS[0]!);
  gpu.update(skyAt(18), { time: 0 });
  assert.equal(gpu.mode, "plain");
  assert.match(gpu.reason, /WebGPU/);
  const b = backend(), view = new SkyView(b, w, { radius: 1000 });
  view.setLevel(SKY_LEVELS[0]!);
  b.renderer.properties.set(view.dome.material, { currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: "ERROR: 0:7 broken" } } } });
  for (let i = 0; i < 4; i++) view.update(skyAt(12), { time: i });
  assert.match(view.reason, /did not compile: ERROR: 0:7 broken/);
  assert.ok(view.dome.material.isMeshBasicMaterial);
});
