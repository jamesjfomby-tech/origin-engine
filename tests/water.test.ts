import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { skyAt } from "../packages/lighting/src/index.ts";
import { WaterMap, type WaterSpec } from "../packages/water/src/index.ts";
import { WaterView, cascadeGeometry } from "../packages/renderer/src/water.ts";
import { VisualQuality, WATER_LEVELS } from "../packages/renderer/src/visual.ts";

// A bowl 10 m deep, 31.6 m across at the rim's zero; a second bowl 200 m east.
const bowl = (x: number, z: number) => (x * x + z * z) / 100 - 10;
const twin = (x: number, z: number) => Math.min(bowl(x, z), bowl(x - 200, z));
const spec = (level: number, at: [number, number][], extra: Partial<WaterSpec> = {}): WaterSpec => ({
  cell: 2, extent: [-120, -120, 320, 120], bodies: at.map((p, i) => ({ name: `lake${i}`, level, at: p })), ...extra,
});

test("water floods a valley from its seed to its level, and says why a seed made none", () => {
  const w = new WaterMap(twin, spec(0, [[0, 0], [200, 0], [100, 0], [5, 5], [900, 0]]));
  assert.equal(w.bodies.length, 2, "two separate bowls");
  const [a] = w.bodies;
  assert.ok(Math.abs(a!.area - Math.PI * 1000) / (Math.PI * 1000) < 0.05, `area ${a!.area} is the bowl's πr²`);
  assert.ok(Math.abs(a!.maxDepth - 10) < 1e-6);
  assert.ok(a!.bounds[0] >= -32 && a!.bounds[2] <= 32);
  assert.match(w.notes.join("\n"), /lake2: the ground at the seed \(90\.0 m\) is not below the level/);
  assert.match(w.notes.join("\n"), /lake3: the seed is already under lake0; joined it/);
  assert.match(w.notes.join("\n"), /lake4: the seed is outside the water extent/);
  assert.equal(w.levelAt(0, 0), 0);
  assert.equal(w.levelAt(100, 0), null, "dry between the bowls");
  assert.equal(w.levelAt(31, 10), null, "inside a flooded cell's reach but above the level: dry");
  assert.ok(w.underwater(0, -1, 0) && !w.underwater(0, 0.5, 0) && !w.underwater(100, -50, 0));

  // Raised past the saddle, the two bowls are one lake.
  const high = new WaterMap(twin, spec(95, [[0, 0], [200, 0]]));
  assert.equal(high.bodies.length, 1);
  assert.match(high.notes.join("\n"), /lake1: the seed is already under lake0/);
  assert.match(new WaterMap(bowl, { cell: 4, extent: [-20, -20, 20, 20], bodies: [{ name: "big", level: 5, at: [0, 0] }] }).notes[0]!, /reaches the edge/);
  assert.throws(() => new WaterMap(bowl, { cell: 0, extent: [0, 0, 1, 1], bodies: [] }), /extent must be non-empty/);
});

test("the surface lies at the level over every flooded cell, faces up, carries depth, and is the same every time", () => {
  const w = new WaterMap(bowl, spec(0, [[0, 0]]));
  const m = w.mesh();
  assert.equal(m.positions.length / 3, m.depth.length);
  for (let i = 1; i < m.positions.length; i += 3) assert.equal(m.positions[i], 0);
  const p = (k: number) => [m.positions[k * 3]!, m.positions[k * 3 + 1]!, m.positions[k * 3 + 2]!];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]!), p(m.indices[t + 1]!), p(m.indices[t + 2]!)];
    const u = [b[0]! - a[0]!, b[2]! - a[2]!], v = [c[0]! - a[0]!, c[2]! - a[2]!];
    assert.ok(u[1]! * v[0]! - u[0]! * v[1]! > 0, "counter-clockwise from above: the normal points up");
  }
  const wet = [...m.depth].filter((d) => d > 0).length, bank = [...m.depth].filter((d) => d <= 0).length;
  assert.equal(wet, w.bodies[0]!.nodes, "every flooded node is a vertex");
  assert.ok(bank > 0, "the cells along the shore reach onto the bank, so the ground cuts the shoreline");
  const again = new WaterMap(bowl, spec(0, [[0, 0]])).mesh();
  assert.deepEqual(again.positions, m.positions);
  assert.deepEqual(again.indices, m.indices);
});

test("a cascade runs down the steepest bank into the water; a gentle valley has none, and says so", () => {
  const cliff = (x: number, z: number) => bowl(x, z) + (x > 34 ? 14 : 0);
  const w = new WaterMap(cliff, { cell: 2, extent: [-80, -80, 80, 80], bodies: [{ name: "pool", level: 0, at: [0, 0], cascade: 20 }] });
  assert.equal(w.cascades.length, 1);
  const c = w.cascades[0]!;
  assert.ok(c.points[0]![0] > 34, "starts on top of the cliff, east");
  assert.ok(c.drop > 14, `drops ${c.drop} m`);
  for (let i = 1; i < c.points.length; i++) assert.ok(c.points[i]![1] <= c.points[i - 1]![1] + 1e-9, "always downhill");
  assert.ok(Math.abs(c.points.at(-1)![1] - 0.25) < 1e-9, "ends on the water");
  const g = cascadeGeometry(w.cascades);
  assert.equal(g.positions.length / 3, c.points.length * 2);
  assert.equal(g.indices.length, (c.points.length - 1) * 6);
  const across = Math.hypot(g.positions[0]! - g.positions[3]!, g.positions[2]! - g.positions[5]!);
  assert.ok(Math.abs(across - c.width) < 1e-6);
  const flat = new WaterMap((x, z) => (x * x + z * z) / 4000 - 1, { cell: 2, extent: [-80, -80, 80, 80], bodies: [{ name: "pond", level: 0, at: [0, 0], cascade: 10 }] });
  assert.equal(flat.cascades.length, 0);
  assert.match(flat.notes.join("\n"), /pond: no bank rises 2 m within 10 m/);
});

function fake(backend: "webgl2" | "webgpu" = "webgl2", failing = false) {
  const draws: { camera: any; target: any; waterVisible: boolean; hidden: boolean; shown: string[] }[] = [];
  const props = new WeakMap<object, any>();
  let target: any = null, scissor = true;
  const near = new THREE.Group();
  const r: any = {
    extensions: { has: () => true },
    getPixelRatio: () => 2,
    properties: { get: (m: object) => (props.has(m) ? props.get(m) : (props.set(m, {}), props.get(m))) },
    getRenderTarget: () => target,
    setRenderTarget: (t: any) => { target = t; },
    getScissorTest: () => scissor,
    setScissorTest: (s: boolean) => { scissor = s; },
    render: (scene: any, camera: any) => {
      const water = scene.getObjectByName("water");
      draws.push({ camera, target, waterVisible: water.visible, hidden: !near.visible, shown: near.children.filter((o: any) => o.visible).map((o: any) => o.name) });
      if (failing) props.set(water.children[0].material, { currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: "ERROR: 0:3: bad" } } } });
    },
  };
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#e39a7a", 260, 2400);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(10), new THREE.MeshBasicMaterial());
  scene.add(sky, near);
  const world: any = { scene, sky, ground: new THREE.Group(), grass: new THREE.Group(), sunLight: new THREE.DirectionalLight(), hemiLight: new THREE.HemisphereLight(), base: { sun: 1, hemi: 1, fogFar: 2400 } };
  return { b: { THREE, backend, renderer: r } as any, world, draws, near, scissor: () => scissor, target: () => target };
}

function lookingAtLake() {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 5000);
  c.position.set(-60, 12, 0);
  c.lookAt(0, 0, 0);
  c.updateMatrixWorld();
  return c;
}

const RECT: [number, number, number, number] = [640, 0, 640, 360];

test("reflections are drawn from a camera mirrored in the water, cut at the surface, and only when water is in view", () => {
  const f = fake();
  const map = new WaterMap(bowl, spec(0, [[0, 0]]));
  const view = new WaterView(f.b, f.world, map, { nearDetail: () => [f.near] });
  view.setSky(skyAt(17.5));
  assert.equal(view.mode, "shaded");
  const cam = lookingAtLake();

  view.setLevel(WATER_LEVELS[0]!);
  const r = view.update(cam, RECT, 1);
  assert.deepEqual(r, { reflected: true, refracted: true });
  assert.equal(f.draws.length, 2);
  assert.ok(f.draws.every((d) => !d.waterVisible), "the water is never drawn into its own reflection or refraction");
  assert.equal(f.draws[0]!.target.width, 640, "half of a 1280-pixel view");
  assert.equal(f.draws[1]!.camera, cam, "refraction from the real camera");
  assert.equal(f.target(), null);
  assert.equal(f.scissor(), true, "scissor restored");
  assert.ok(f.world.scene.getObjectByName("water").visible);

  // Where the real camera sees the water at P, a mirror shows the point A whose image A' (under
  // the water) lies on the camera's ray through P. The surface reads the reflection at P through
  // the mirror camera's projection, so that projection must put A and P at the same place.
  // Its near plane is the water: anything under the surface is clipped.
  const mirror = f.draws[0]!.camera;
  assert.ok(Math.abs(mirror.position.y + 12) < 1e-9);
  const ndc = (p: THREE.Vector3, c: any) => p.clone().applyMatrix4(c.matrixWorldInverse).applyMatrix4(c.projectionMatrix);
  for (const a of [new THREE.Vector3(10, 4, 3), new THREE.Vector3(-5, 9, -8)]) {
    const image = new THREE.Vector3(a.x, -a.y, a.z);
    const t = cam.position.y / (cam.position.y - image.y);
    const p = cam.position.clone().lerp(image, t);
    assert.ok(Math.abs(p.y) < 1e-9);
    const m = ndc(a, mirror), at = ndc(p, mirror);
    assert.ok(Math.abs(m.x - at.x) < 1e-6 && Math.abs(m.y - at.y) < 1e-6, "the reflection at P is A");
    assert.ok(Math.abs(at.x) < 1 && Math.abs(at.y) < 1, "and P is in the mirror's view");
    assert.ok(m.z > -1 && m.z < 1, "above the water: drawn");
  }
  assert.ok(ndc(new THREE.Vector3(10, -1, 3), mirror).z < -1, "under the water: clipped by the oblique near plane");

  // Near detail: in the mirrored draw only what is wholly under the water is left out; in the
  // refraction only what reaches into the lake is drawn. Everything is shown again afterwards.
  const chunk = (name: string, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(3), new THREE.MeshBasicMaterial());
    m.name = name;
    m.position.set(x, y, z);
    m.geometry.computeBoundingSphere();
    m.updateMatrixWorld();
    f.near.add(m);
  };
  chunk("lakebed", 0, -8, 0);
  chunk("shore", 30, 1, 0);
  chunk("hill", -50, 20, 40);
  f.draws.length = 0;
  view.update(cam, RECT, 1.5);
  assert.deepEqual(f.draws[0]!.shown, ["shore", "hill"], "reflection: the lakebed is under the water");
  assert.deepEqual(f.draws[1]!.shown, ["lakebed", "shore"], "refraction: the hill is away from the lake");
  assert.ok(f.near.children.every((o: any) => o.visible));
  assert.deepEqual([view.stats.culledReflect, view.stats.culledRefract], [1, 1]);

  // "far": near detail is hidden for the mirrored draw only.
  view.setLevel(WATER_LEVELS[1]!);
  f.draws.length = 0;
  assert.deepEqual(view.update(cam, RECT, 2), { reflected: true, refracted: false });
  assert.equal(f.draws.length, 1);
  assert.ok(f.draws[0]!.hidden && f.near.visible);
  assert.equal(f.draws[0]!.target.width, 448, "0.35 of the view");

  // Sky levels draw nothing extra and let the targets go.
  for (const l of WATER_LEVELS.slice(2)) {
    view.setLevel(l);
    f.draws.length = 0;
    assert.deepEqual(view.update(cam, RECT, 3), { reflected: false, refracted: false });
    assert.equal(f.draws.length, 0, l.name);
  }
  const programs = view.compiled();
  for (const l of WATER_LEVELS) view.setLevel(l);
  assert.equal(view.compiled(), programs, "returning to a level compiles nothing new");

  // Not in view, or the camera under the surface: skipped and counted.
  view.setLevel(WATER_LEVELS[0]!);
  const away = lookingAtLake();
  away.lookAt(-200, 12, 0);
  away.updateMatrixWorld();
  const under = lookingAtLake();
  under.position.set(0, -3, 0);
  under.updateMatrixWorld();
  f.draws.length = 0;
  view.update(away, RECT, 4);
  view.update(under, RECT, 4);
  assert.equal(f.draws.length, 0);
  assert.equal(view.stats.skipped, 2);
  view.dispose();
  assert.equal(f.world.scene.getObjectByName("water"), undefined);
});

test("water follows the governor with the other effects, and stays drawn on WebGPU or when its shader fails", () => {
  const vq = new VisualQuality([{ id: "water", label: "Water", levels: WATER_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  vq.follow(4, 10, "Frame cost over budget", "cut");
  assert.equal(vq.level("water"), 3, "the lowest governor level keeps the calm sky-reflecting water");
  assert.ok(WATER_LEVELS.every((l) => l.name !== "off"), "there is no level without lakes");

  const map = new WaterMap(bowl, spec(0, [[0, 0]], { bodies: [{ name: "pool", level: 0, at: [0, 0], cascade: 0 }] }));
  const g = fake("webgpu");
  const onGpu = new WaterView(g.b, g.world, map);
  onGpu.setLevel(WATER_LEVELS[0]!);
  assert.equal(onGpu.mode, "plain");
  assert.match(onGpu.reason, /WebGPU/);
  assert.equal(onGpu.surface.material.isMeshBasicMaterial, true);
  assert.deepEqual(onGpu.update(lookingAtLake(), RECT, 0), { reflected: false, refracted: false });
  assert.ok(g.world.scene.getObjectByName("water surface").visible, "the lakes are still there");

  const s = fake("webgl2", true);
  const broken = new WaterView(s.b, s.world, map);
  broken.setLevel(WATER_LEVELS[0]!);
  broken.update(lookingAtLake(), RECT, 0); // draws, and three marks the program as broken
  broken.update(lookingAtLake(), RECT, 0); // the next frame sees it
  assert.equal(broken.mode, "plain");
  assert.match(broken.reason, /did not compile: ERROR: 0:3: bad/);
  assert.equal(broken.surface.material.isMeshBasicMaterial, true);
  s.draws.length = 0;
  broken.update(lookingAtLake(), RECT, 0);
  assert.equal(s.draws.length, 0, "no more extra renders once plain");

  // Under the surface the fog closes in; out of it the world's fog comes back.
  const fog = s.world.scene.fog;
  broken.underwater(true);
  assert.equal(fog.far, 45);
  broken.underwater(true);
  broken.underwater(false);
  assert.equal(fog.near, 260);
  assert.equal(fog.far, 2400);
});
