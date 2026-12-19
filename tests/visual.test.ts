import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { CSM } from "three/addons/csm/CSM.js";
import { CSMShader } from "three/addons/csm/CSMShader.js";
import { lightPlan, skyAt } from "../packages/lighting/src/index.ts";
import { GpuTimer, SHADOW_LEVELS, VisualQuality, type EffectSpec, type TimerGL } from "../packages/renderer/src/visual.ts";
import { SunShadows, applySky } from "../packages/renderer/src/look.ts";

const shadows: EffectSpec = { id: "shadows", label: "Shadows", levels: SHADOW_LEVELS, byGovernor: [0, 1, 2, 3, 4] };

test("time of day: golden hour is the original evening look, and light never drops under half of it", () => {
  const golden = skyAt(17.5);
  assert.equal(golden.key.color, "#ffb27a");
  assert.equal(golden.fog, "#e39a7a");
  assert.deepEqual(golden.sky, { top: "#2a1d4d", mid: "#a2588a", horizon: "#ffb08a" });
  let prev = skyAt(0).keyDirection;
  let worstStep = 0;
  for (let h = 0; h < 24; h += 0.02) {
    const s = skyAt(h);
    assert.ok(s.light >= 0.5, `readable at ${h.toFixed(2)} h (${s.light.toFixed(2)})`);
    assert.ok(s.keyDirection[1] > 0.06, `the key light stays above the ground at ${h.toFixed(2)} h`);
    const d = s.keyDirection;
    worstStep = Math.max(worstStep, (Math.acos(Math.min(1, d[0] * prev[0] + d[1] * prev[1] + d[2] * prev[2])) * 180) / Math.PI);
    prev = d;
  }
  assert.ok(worstStep < 10, `the key light turns instead of jumping (largest step ${worstStep.toFixed(1)}° per 1.2 min)`);
  assert.equal(skyAt(12).key.moon, false);
  assert.equal(skyAt(0).key.moon, true);
  assert.ok(skyAt(12).elevation > 60 && skyAt(0).elevation < -60);
  // Weather still keeps the key light at or above 0.5 on top of the time of day.
  assert.ok(lightPlan("storm", true).key >= 0.5);
});

test("effects follow the governor's changes with its reason; pins hold; reset() undoes them", () => {
  const q = new VisualQuality([shadows], 2);
  const seen: string[] = [];
  q.onChange = (c) => seen.push(`${c.effect}:${c.from}->${c.to}:${c.cause}`);
  assert.equal(q.level("shadows"), 2);
  assert.equal(q.setting<(typeof SHADOW_LEVELS)[number]>("shadows").cascades, 2);
  q.follow(1, 100, "Calm for 8 windows at 3.1 ms; trying richer detail.", "turn");
  assert.equal(q.level("shadows"), 1);
  const c = q.log.at(-1)!;
  assert.equal(c.maskedBy, "turn");
  assert.match(c.reason, /Shadows 3 cascades, 2048: detail level 2\. Calm for 8 windows/);
  q.follow(1, 120, "again");
  assert.equal(q.log.length, 1, "no change, nothing logged");
  q.pin("shadows", 4, 200);
  q.follow(0, 300, "Calm");
  assert.equal(q.level("shadows"), 4, "a pin holds against the governor");
  assert.equal(q.inspect()[0]!.pinned, true);
  q.reset(400);
  assert.equal(q.level("shadows"), 0, "reset returns to the governor's mapping (level 0 now)");
  assert.equal(q.pinned("shadows"), null);
  assert.deepEqual(seen, ["shadows:2->1:governor", "shadows:1->4:pin", "shadows:4->0:reset"]);
  assert.throws(() => q.pin("shadows", 9, 0), /no level 9/);
  assert.throws(() => new VisualQuality([{ ...shadows, byGovernor: [0, 7] }], 0), /level 7/);
  q.pin("shadows", 3, 500);
  q.unpin("shadows", 600);
  assert.equal(q.level("shadows"), 0);
  assert.equal(q.log.at(-1)!.cause, "unpin");
});

class FakeGL implements TimerGL {
  QUERY_RESULT_AVAILABLE = 1;
  QUERY_RESULT = 2;
  ext = { TIME_ELAPSED_EXT: 10, GPU_DISJOINT_EXT: 11 };
  queries: { id: number; ns: number; ready: boolean }[] = [];
  active: any = null;
  disjointNext = false;
  hasExt = true;
  getExtension(name: string) {
    return this.hasExt && name === "EXT_disjoint_timer_query_webgl2" ? this.ext : null;
  }
  createQuery() {
    const q = { id: this.queries.length, ns: 0, ready: false };
    this.queries.push(q);
    return q;
  }
  deleteQuery() {}
  beginQuery(_t: number, q: any) {
    assert.equal(this.active, null, "queries never nest");
    this.active = q;
  }
  endQuery() {
    this.active = null;
  }
  getQueryParameter(q: any, p: number) {
    return p === this.QUERY_RESULT_AVAILABLE ? q.ready : q.ns;
  }
  getParameter(p: number) {
    if (p !== this.ext.GPU_DISJOINT_EXT) return 0;
    const d = this.disjointNext;
    this.disjointNext = false;
    return d;
  }
}

test("the GPU timer reads results later without stalling, drops disjoint ones, and is off without the extension", () => {
  const gl = new FakeGL();
  const t = new GpuTimer(gl);
  assert.ok(t.available);
  t.begin("origin");
  t.begin("nested");
  t.end();
  t.begin("origin");
  t.end();
  assert.equal(t.poll(), 0, "nothing ready yet");
  gl.queries[0]!.ns = 2.5e6;
  gl.queries[0]!.ready = true;
  assert.equal(t.poll(), 1);
  gl.queries[1]!.ns = 9e6;
  gl.queries[1]!.ready = true;
  gl.disjointNext = true;
  assert.equal(t.poll(), 0);
  assert.equal(t.disjoint, 1);
  assert.deepEqual(t.take("origin"), [2.5]);
  assert.deepEqual(t.take("origin"), []);
  for (let i = 0; i < 20; i++) {
    t.begin("x");
    t.end();
  }
  assert.equal(t.dropped, 4, "at most 16 waiting queries");
  gl.hasExt = false;
  const off = new GpuTimer(gl);
  assert.equal(off.available, false);
  off.begin("x");
  off.end();
  assert.equal(off.poll(), 0);
  assert.equal(new GpuTimer(null).available, false);
});

/** A backend stand-in with real three.js scene objects (no GPU needed). */
function fakeBackend(backend: "webgl2" | "webgpu", withCsm = true) {
  const T = withCsm ? { ...THREE, CSM, CSMShader } : { ...THREE };
  // properties.get mirrors three's per-material record: the uniforms of the last compile.
  const props = new WeakMap<object, any>();
  const properties = { get: (m: object) => (props.has(m) ? props.get(m) : (props.set(m, {}), props.get(m))) };
  return { THREE: T, backend, renderer: { properties, shadowMap: { enabled: false, type: THREE.PCFShadowMap, autoUpdate: true } } } as any;
}
function world() {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xffffff, 10, 100);
  scene.background = new THREE.Color();
  const hemiLight = new THREE.HemisphereLight();
  const sunLight = new THREE.DirectionalLight();
  scene.add(hemiLight, sunLight);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(3500, 8, 6), new THREE.MeshBasicMaterial({ vertexColors: true }));
  sky.geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(sky.geometry.attributes.position.count * 3), 3));
  sky.add(new THREE.Mesh(new THREE.CircleGeometry(1), new THREE.MeshBasicMaterial()));
  scene.add(sky);
  const ground = new THREE.Group();
  scene.add(ground);
  return { scene, ground, grass: new THREE.Group(), sky, sunLight, hemiLight, base: { sun: 1, hemi: 1, fogFar: 100 } };
}

const cascadeRadius = (w: any) => (w.scene.children.find((o: any) => o.isDirectionalLight && o !== w.sunLight) as any).shadow.radius;

test("cascaded shadows set up every lit material, keep a material's own shader hook, and undo fully when off", () => {
  const b = fakeBackend("webgl2");
  const w = world();
  const camera = new THREE.PerspectiveCamera(60, 1.6, 0.3, 5000);
  const ground = new THREE.MeshLambertMaterial({ vertexColors: true });
  const grass = new THREE.MeshLambertMaterial();
  const windRan: string[] = [];
  grass.onBeforeCompile = (shader: any) => windRan.push(shader.id);
  const sky = w.sky.material;
  const chunk = new THREE.Mesh(new THREE.BoxGeometry(), ground);
  chunk.name = "chunk";
  const blade = new THREE.Mesh(new THREE.BoxGeometry(), grass);
  w.ground.add(chunk, blade);
  let disposed = 0;
  ground.addEventListener("dispose", () => disposed++);
  // As if three had compiled the ground once already: it holds that compile's uniforms.
  const held: any = {};
  b.renderer.properties.get(ground).uniforms = held;
  const rig = new SunShadows(b, w as any, camera, { casts: (o) => o.name === "chunk" });
  assert.equal(rig.mode, "cascades");
  assert.equal(b.renderer.shadowMap.enabled, true);

  const rebuilt = rig.setLevel(SHADOW_LEVELS[1]!);
  assert.equal(rebuilt, 2, "both lit materials are set up; the sky's basic material is not");
  assert.equal(rig.unadopted(), 0);
  assert.equal(ground.defines.CSM_CASCADES, 3);
  assert.equal(w.sunLight.visible, false, "the plain sun is replaced by the cascades");
  assert.equal(w.scene.children.filter((o: any) => o.isDirectionalLight).length, 4, "three cascade lights and the hidden sun");
  assert.ok(chunk.castShadow && chunk.receiveShadow && !blade.castShadow && blade.receiveShadow);
  assert.equal(sky.defines?.USE_CSM, undefined);
  assert.equal(cascadeRadius(w), 3, "the richest levels blur wider");

  // Both hooks run, the material's own first, and the program keys stay distinct.
  const shader = { id: "s", uniforms: {} as any };
  grass.onBeforeCompile(shader as any, null as any);
  assert.deepEqual(windRan, ["s"]);
  assert.ok(shader.uniforms.CSM_cascades, "the cascade uniforms are added");
  assert.notEqual(grass.customProgramCacheKey(), ground.customProgramCacheKey());

  // A lit material added later is unadopted until adopt() runs.
  const herd = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial());
  w.scene.add(herd);
  assert.equal(rig.unadopted(), 1);
  assert.equal(rig.adopt(), 1);
  assert.equal(rig.unadopted(), 0);

  // The light follows the time of day.
  applySky(b, w as any, skyAt(12));
  rig.update();
  const cascade = w.scene.children.find((o: any) => o.isDirectionalLight && o !== w.sunLight) as any;
  assert.equal(cascade.intensity, w.sunLight.intensity);
  assert.equal(cascade.color.getHexString(), w.sunLight.color.getHexString());

  // Fewer cascades: rebuilt for the new count.
  rig.setLevel(SHADOW_LEVELS[3]!);
  assert.equal(ground.defines.CSM_CASCADES, 1);
  assert.equal(cascadeRadius(w), 1);
  assert.equal(disposed, 0, "compiled programs are kept, so returning to a level needs no compile");
  // three reuses a cached program without running the hook again: the uniforms it holds
  // must already carry this rig's cascade breaks, sized for this level.
  rig.update();
  assert.equal(held.CSM_cascades.value.length, 1, "held uniforms follow the new cascade count");
  rig.setLevel(SHADOW_LEVELS[0]!);
  rig.update();
  assert.equal(held.CSM_cascades.value.length, 4);
  assert.ok(held.CSM_cascades.value[3].y > held.CSM_cascades.value[0].y, "and the new rig keeps them up to date");
  assert.equal(disposed, 0);

  // Off: everything is as it was before shadows.
  rig.setLevel(SHADOW_LEVELS[4]!);
  assert.equal(w.sunLight.visible, true);
  assert.equal(w.scene.children.filter((o: any) => o.isDirectionalLight).length, 1);
  assert.equal(ground.defines.USE_CSM, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(ground, "onBeforeCompile"), false);
  grass.onBeforeCompile({ id: "again", uniforms: {} } as any, null as any);
  assert.deepEqual(windRan, ["s", "again"], "the grass keeps its own hook");
  assert.ok(!chunk.castShadow && !chunk.receiveShadow);
  rig.dispose();
});

test("the near cascade is drawn every frame and the far ones take turns, unless the view moves", () => {
  const b = { THREE: { ...THREE, CSM, CSMShader }, backend: "webgl2", renderer: { shadowMap: {}, properties: { get: () => ({}) } } } as any;
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000), rig = new SunShadows(b, world() as any, camera);
  rig.setLevel(SHADOW_LEVELS[0]!);
  const lights = (rig as any).csm.lights, count = [0, 0, 0, 0];
  const frame = () => { camera.updateMatrixWorld(); rig.update(); let n = 0; lights.forEach((l: any, i: number) => { assert.equal(l.shadow.autoUpdate, false); if (l.shadow.needsUpdate) { n++; count[i]!++; l.shadow.needsUpdate = false; } }); return n; };
  assert.equal(frame(), 4, "all of them at first");
  count.fill(0);
  let most = 0;
  for (let i = 0; i < 40; i++) most = Math.max(most, frame());
  assert.deepEqual([count, most], [[40, 20, 10, 10], 2]);
  camera.rotation.y += 0.2;
  assert.equal(frame(), 4, "a turn draws them all again");
  rig.dispose();
});

test("without cascades the sun casts one shadow map that follows the camera, and the reason is recorded", () => {
  for (const b of [fakeBackend("webgpu"), fakeBackend("webgl2", false)]) {
    const w = world();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(103, 40, -57);
    const rock = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial());
    w.ground.add(rock);
    const rig = new SunShadows(b, w as any, camera, { casts: () => true });
    assert.equal(rig.mode, "single");
    assert.match(rig.reason, /one sun shadow map/);
    rig.setLevel(SHADOW_LEVELS[0]!);
    applySky(b, w as any, skyAt(15));
    rig.update();
    assert.ok(w.sunLight.castShadow && rock.castShadow && rock.receiveShadow);
    assert.equal(w.sunLight.shadow.mapSize.x, 2048);
    assert.ok(Math.abs(w.sunLight.target.position.x - 103) < 1 && Math.abs(w.sunLight.target.position.z + 57) < 1, "the box is centred on the camera");
    rig.setLevel(SHADOW_LEVELS[4]!);
    assert.ok(!w.sunLight.castShadow && !rock.castShadow);
  }
  const none = new SunShadows({ THREE, backend: "webgl2", renderer: {} } as any, world() as any, new THREE.PerspectiveCamera());
  assert.equal(none.mode, "none");
  assert.equal(none.setLevel(SHADOW_LEVELS[0]!), 0);
});

test("a hook put on a material after the shadows outlives every change of their level", () => {
  const b = { THREE: { ...THREE, CSM, CSMShader }, backend: "webgl2", renderer: { shadowMap: {}, properties: { get: () => ({}) } } } as any, w = world(), camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  const m = new THREE.MeshLambertMaterial(), mesh = new THREE.Mesh(new THREE.BoxGeometry(), m);
  w.scene.add(mesh);
  let first = 0, later = 0;
  m.onBeforeCompile = () => { first++; };
  const s = new SunShadows(b, w as any, camera);
  s.setLevel(SHADOW_LEVELS[0]!);
  s.adopt();
  const under = m.onBeforeCompile;
  m.onBeforeCompile = function (this: any, a: any, r: any) { under.call(this, a, r); later++; };
  const compile = () => m.onBeforeCompile({ uniforms: {}, vertexShader: "", fragmentShader: "" } as any, null as any);
  let n = 0;
  for (const level of [...SHADOW_LEVELS, ...SHADOW_LEVELS]) {
    s.setLevel(level);
    s.adopt();
    compile();
    n++;
    assert.deepEqual([first, later], [n, n], `${level.name}: each hook runs once`);
    assert.equal(s.unadopted(), 0);
    assert.equal(!!m.defines?.USE_CSM, level.cascades > 0);
  }
  s.dispose();
  compile();
  assert.deepEqual([first, later], [n + 1, n + 1]);
});

test("applySky puts the time of day on the lights, fog, background and sky", () => {
  const b = fakeBackend("webgl2");
  const w = world();
  const night = skyAt(1);
  applySky(b, w as any, night, 0.62);
  assert.equal(w.sunLight.color.getHexString(), night.key.color.slice(1));
  assert.ok(Math.abs(w.sunLight.intensity - night.key.intensity * 0.62) < 1e-9);
  assert.equal(w.scene.fog.color.getHexString(), night.fog.slice(1));
  assert.equal(w.scene.background.getHexString(), night.fog.slice(1));
  assert.equal(w.sky.children[0]!.visible, false, "no sun disc at night");
  const top = w.sky.geometry.attributes.color;
  const c = new THREE.Color(night.sky.top);
  assert.ok(Math.abs(top.getX(0) - c.r) < 1e-6, "the zenith takes the sky's top colour");
});
