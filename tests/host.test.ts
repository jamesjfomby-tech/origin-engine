/** Origin inside a game that keeps its renderer, scene and camera (slice 53), and the game's quality names (slice 65). */
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { CSM } from "three/addons/csm/CSM.js";
import { CSMShader } from "three/addons/csm/CSMShader.js";
import { GRAZER, PERSON } from "../packages/animation/src/rigs.ts";
import { qualityNames } from "../packages/experience/src/quality-names.ts";
import { HOST_SYSTEMS, OriginHost, type HostOptions, type HostSystemName } from "../packages/host/src/index.ts";
import { registerSurface } from "../packages/workers/src/jobs.ts";
import * as ground from "../examples/heightmap/surface.js";

const T: any = { ...THREE, CSM, CSMShader };
const surface = registerSurface("host test", ground);

/** The game: a renderer that draws nothing but keeps its state, a scene with lights, fog and a hut. */
function game() {
  const scene: any = new THREE.Scene();
  scene.background = new THREE.Color("#123456");
  scene.fog = new THREE.Fog("#654321", 50, 300);
  const sun = new THREE.DirectionalLight("#ffeecc", 2), sky = new THREE.HemisphereLight("#aaccee", "#443322", 1);
  sun.position.set(10, 20, 5);
  const hut = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial());
  scene.add(sun, sky, hut);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 3000);
  camera.position.set(0, ground.height(0, 0) + 1.7, 0);
  let target: any = null, scissorTest = true, disposed = 0;
  const viewport = new THREE.Vector4(640, 0, 640, 720), scissor = viewport.clone(), drawn: any[] = [];
  const renderer: any = {
    domElement: {}, toneMapping: 4, toneMappingExposure: 1.2, autoClear: true, localClippingEnabled: false, shadowMap: { enabled: false, type: 2, autoUpdate: true },
    info: { autoReset: true, render: { calls: 3, triangles: 9 }, programs: [], reset() {} }, capabilities: { isWebGL2: true, getMaxAnisotropy: () => 1 }, extensions: { has: () => true, get: () => ({}) },
    render(s: any) { drawn.push(s); }, compile() {}, clear() {}, setSize() {}, getPixelRatio: () => 1, getContext: () => ({ getExtension: () => null, getParameter: () => 0 }),
    getDrawingBufferSize: (v: any) => v.set(1280, 720), getClearColor: (c: any) => c, getClearAlpha: () => 1, setClearColor() {}, setClearAlpha() {},
    getViewport: (v: any) => v.copy(viewport), setViewport: (x: any, y: number, z: number, w: number) => void (x.isVector4 ? viewport.copy(x) : viewport.set(x, y, z, w)),
    getScissor: (v: any) => v.copy(scissor), setScissor: (x: any, y: number, z: number, w: number) => void (x.isVector4 ? scissor.copy(x) : scissor.set(x, y, z, w)),
    getScissorTest: () => scissorTest, setScissorTest: (v: boolean) => void (scissorTest = v), getRenderTarget: () => target, setRenderTarget: (t: any) => void (target = t),
    dispose: () => void disposed++,
  };
  const state = () => JSON.stringify({
    r: [renderer.toneMapping, renderer.toneMappingExposure, renderer.autoClear, renderer.localClippingEnabled, renderer.shadowMap.enabled, renderer.shadowMap.type, renderer.info.autoReset, viewport.toArray(), scissor.toArray(), scissorTest, target],
    s: [scene.background.getHex(), scene.fog.color.getHex(), scene.fog.near, scene.fog.far, sun.intensity, sun.color.getHex(), sun.position.toArray(), sun.castShadow, sky.intensity, sky.color.getHex(), sky.groundColor.getHex()],
    c: scene.children.map((o: any) => o.name || o.type), hut: [hut.castShadow, hut.receiveShadow, (hut.material as any).defines?.USE_CSM],
  });
  return { scene, sun, sky, hut, camera, renderer, state, drawn, disposed: () => disposed };
}
const walkers = [{ id: 1, rig: 0, x: 2, y: 0, z: -4, yaw: 0, color: [1, 0, 0] as [number, number, number] }];
const systems: HostOptions["systems"] = {
  terrain: { levels: 4, gridCells: 16 }, canopy: { levels: 2 }, meadow: { radius: 24, bladesPerCell: 20 }, plants: { radius: 64, cellSize: ground.TREE_CELL },
  water: { source: { cell: 16, extent: [-400, -400, 400, 400], bodies: [{ name: "Mill lake", level: -3, at: [150, -230] }] } },
  characters: { rigs: [PERSON, GRAZER], list: () => walkers }, sky: {}, weather: { state: "rain" }, look: { zones: [{ name: "village", x: 0, z: -40, radius: 30, air: { palette: { sun: "#ffcf90", sky: "#b8c8e0", ground: "#6a5a40", fog: "#e8cfa8", top: "#6f8fc0", horizon: "#f0d8b0" } }, lights: [{ kind: "window", x: 1, y: 2, z: -38 }], emitters: [{ effect: "chimney smoke", x: 2, y: 8, z: -40, rate: 2 }] }] }, shadows: {}, post: {},
};
const adopt = (g: ReturnType<typeof game>, o: Partial<HostOptions> = {}) => OriginHost.adopt({ THREE: T, renderer: g.renderer, scene: g.scene, camera: g.camera, surface, systems, ...o });
const step = (h: OriginHost, n = 1) => { for (let i = 0; i < n; i++) { h.frame(16, { position: { x: i, z: 0 }, speed: 6 }); h.render(); } };

test("every system attaches to the game's own renderer, each in a named group with its own switch", async () => {
  const g = game(), h = await adopt(g);
  step(h, 8);
  for (const name of HOST_SYSTEMS) {
    assert.equal(h.on(name), true, `${name}: ${h.report().systems[name].reason}`);
    assert.equal(h.group(name).name, `origin ${name}`);
    assert.equal(h.group(name).parent, g.scene, "it draws in the game's scene");
  }
  assert.ok(h.group("terrain").children.length && h.group("plants").children.length);
  assert.ok(g.drawn.includes(g.scene), "and through the game's renderer");
  for (const name of HOST_SYSTEMS) {
    h.set(name, false);
    step(h, 2);
    assert.equal(h.group(name), null);
    assert.equal(g.scene.children.some((o: any) => o.name === `origin ${name}`), false, name);
    for (const other of HOST_SYSTEMS) if (other !== name) assert.equal(h.on(other), true, `${name} off leaves ${other} on: ${h.report().systems[other].reason}`);
    assert.equal(h.set(name, true), true);
  }
  h.dispose();
});

test("closing the host gives the game everything back, and never disposes its renderer", async () => {
  const g = game(), before = g.state(), h = await adopt(g);
  step(h, 40);
  assert.notEqual(g.state(), before);
  h.dispose();
  assert.equal(g.state(), before);
  assert.equal(g.disposed(), 0);
  h.frame(16, { position: { x: 0, z: 0 } }); // a late frame after closing does nothing
});

test("a draw leaves the renderer's viewport, scissor, target and counters as the game set them", async () => {
  const g = game(), h = await adopt(g, { on: { water: true, post: true, terrain: true } as never });
  const r = JSON.parse(g.state()).r;
  step(h, 3);
  const after = JSON.parse(g.state()).r;
  for (const i of [2, 6, 7, 8, 9, 10]) assert.deepEqual(after[i], r[i]);
  h.dispose();
});

test("a system that fails while it runs is switched off with the reason, and the game takes over", async () => {
  const g = game(), told: [HostSystemName, boolean][] = [];
  const h = await adopt(g, { onSwitch: (n, on) => void told.push([n, on]) });
  step(h, 2);
  h.system("plants")!.frame = () => { throw new Error("out of trees"); };
  h.system("post")!.draw = () => { throw new Error("no target"); };
  h.system("water")!.before = () => { throw new Error("mirror broke"); };
  told.length = g.drawn.length = 0;
  step(h);
  assert.deepEqual(told, [["plants", false], ["water", false], ["post", false]]);
  assert.equal(g.drawn.at(-1), g.scene, "the frame whose post-processing failed is still drawn");
  const r = h.report().systems;
  assert.equal(r.plants.failed, true);
  assert.match(r.plants.reason, /out of trees/);
  assert.match(r.post.reason, /no target/);
  assert.equal(r.terrain.on && r.sky.on, true);
  assert.equal(h.set("plants", true), true, "it can be tried again");
  h.dispose();
});

test("a system that cannot start is reported, not thrown, and leaves nothing in the scene", async () => {
  const g = game();
  const h = await adopt(g, { systems: { ...systems, water: { source: null as never }, characters: undefined } });
  assert.equal(h.on("water"), false);
  assert.match(h.report().systems.water.reason, /Could not start/);
  assert.equal(h.set("characters", true), false);
  assert.match(h.report().systems.characters.reason, /Not set up/);
  assert.equal(g.scene.children.some((o: any) => o.name === "origin water"), false);
  h.dispose();
  await assert.rejects(adopt(g, { surface: { game: "nobody registered this" } }), /not registered/);
  await assert.rejects(adopt(g, { renderer: {} }), /renderer/);
});

test("the ground covers the player from the first frame and keeps up without workers", async () => {
  const g = game(), h = await adopt(g, { on: Object.fromEntries(HOST_SYSTEMS.map((n) => [n, n === "terrain"])) });
  const { ladder } = h.system("terrain") as any;
  for (let i = 0; i < 300; i++) {
    h.frame(16, { position: { x: i * 0.4, z: 0 }, speed: 24, mounted: true });
    for (const [dx, dz] of [[0, 0], [30, 0], [0, -80], [-90, 60]]) assert.equal(ladder.covers(i * 0.4 + dx!, dz!), true);
  }
  h.dispose();
});

test("the game's rays pass through the engine's ground and hit the game's own", async () => {
  const g = game(), h = await adopt(g, { on: { terrain: true } });
  const box = new THREE.Mesh(new THREE.BoxGeometry(4, 1, 4));
  box.position.set(0, -900, 0);
  g.scene.add(box);
  g.scene.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 500, 0), new THREE.Vector3(0, -1, 0));
  assert.ok(h.group("terrain").children.length > 0);
  const hit = new Set(ray.intersectObject(g.scene, true).map((i: any) => i.object));
  assert.deepEqual([...hit], [g.hut, box], "the hut above the ground and the box below it, and nothing of the engine's");
  h.dispose();
});

test("a game's quality names stand for the governor's levels", async () => {
  const q = qualityNames(["high", "medium", "low", "essential"]);
  assert.deepEqual([0, 1, 2, 3, 4].map(q.nameOf), ["high", "medium", "low", "low", "essential"]);
  for (const n of q.names) assert.equal(q.nameOf(q.levelOf(n)), n);
  assert.equal(q.nameOf(-3) + q.nameOf(99), "highessential");
  assert.throws(() => q.levelOf("ultra"), /high, medium, low, essential/);
  assert.throws(() => qualityNames(["a", "a"]));
  assert.equal(qualityNames(["only"]).nameOf(4), "only");
  for (let n = 2; n <= 5; n++) for (let l = n; l <= 8; l++) {
    const names = "abcde".slice(0, n).split(""), m = qualityNames(names, l);
    assert.equal(m.nameOf(0) + m.nameOf(l - 1), names[0]! + names.at(-1));
    for (const x of names) assert.equal(m.nameOf(m.levelOf(x)), x, `${n} names, ${l} levels`);
  }
  const g = game(), h = await adopt(g, { quality: q.names });
  h.setQuality("essential");
  assert.equal(h.level, 4);
  assert.equal((h.system("shadows") as any).stats().cascades, 0);
  h.setLevel(0);
  assert.equal(h.quality, "high");
  h.dispose();
});

/** Readiness and shader warm-up (slices 56 and 57). */
const GROUND: Partial<Record<HostSystemName, boolean>> = { terrain: true, canopy: true, meadow: true, plants: true };
const hold = (h: OriginHost, x = 0, z = 0) => h.frame(16, { position: { x, z } });

test("a place is built while the player is still elsewhere, and is whole in the first frame after the jump", async () => {
  for (const announced of [true, false]) {
    const g = game(), h = await adopt(g, { on: GROUND }), far = { x: 6200, z: -4100 };
    const { ladder } = h.system("terrain") as any, field = (h.system("meadow") as any).field, plants = (h.system("plants") as any).field;
    for (let i = 0; i < 30; i++) hold(h);
    if (announced) {
      const gate = h.prepare({ ...far, meadowRadius: 24, plantRadius: 64 });
      for (let i = 0; i < 4000 && !gate.ready; i++) {
        hold(h);
        assert.equal(ladder.detailAt(0, 0), 0, "the old place keeps its finest ground");
        assert.equal(field.coverage(0, 0, 24), 1);
      }
      assert.deepEqual([gate.ready, gate.late], [true, []], gate.waiting().join());
      assert.equal(await gate.opened, gate);
    }
    hold(h, far.x, far.z);
    assert.equal(ladder.covers(far.x, far.z), true, "ground in the first frame, announced or not");
    assert.equal(ladder.surprised, announced ? 0 : 1);
    if (announced) {
      assert.equal(ladder.detailAt(far.x, far.z), 0);
      assert.equal(field.coverage(far.x, far.z, 24), 1);
      assert.equal(plants.coverage(far.x, far.z, 64), 1);
    }
    h.dispose();
  }
});

test("a jump called off, or never made, leaves the field as it was", async () => {
  const g = game(), h = await adopt(g, { on: GROUND });
  for (let i = 0; i < 60; i++) hold(h);
  const field = (h.system("meadow") as any).field, n = field.cells.size, gate = h.prepare({ x: 3000, z: 3000 });
  hold(h);
  assert.ok(field.cells.size > n);
  gate.cancel();
  assert.deepEqual((await gate.opened).late, ["called off"]);
  for (let i = 0; i < 5; i++) hold(h);
  assert.equal(field.cells.size, n);
  h.dispose();
});

test("a gate waits for textures to decode, uploads each once, and opens without one that never comes", async () => {
  const g = game(), sent: any[] = [];
  g.renderer.initTexture = (t: any) => void sent.push(t);
  const h = await adopt(g, { on: { terrain: true } });
  const image: any = { complete: false, naturalWidth: 0, width: 0 }, slow: any = new THREE.Texture(image), canvas: any = new THREE.CanvasTexture({ width: 8, height: 8 } as any);
  const sign = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial({ map: slow }));
  const gate = h.prepare({ objects: [sign], textures: [canvas] });
  for (let i = 0; i < 20; i++) hold(h);
  assert.equal(gate.ready, false);
  assert.match(gate.waiting().join(), /1 texture/);
  assert.deepEqual(sent, [canvas]);
  Object.assign(image, { complete: true, naturalWidth: 64, width: 64 });
  for (let i = 0; i < 20 && !gate.ready; i++) hold(h);
  assert.deepEqual([gate.ready, gate.late, sent], [true, [], [canvas, slow]]);
  const never: any = new THREE.Texture({ complete: true, naturalWidth: 0, width: 0 } as any), late = h.prepare({ textures: [never], limitMs: 30 });
  while (!late.ready) { hold(h); await new Promise((r) => setTimeout(r, 5)); }
  assert.match(late.late.join(), /1 texture/, "it opened, and says what was missing");
  h.dispose();
});

test("every registered material is compiled in each way it is drawn, at every level, and linked before the gate opens", async () => {
  const g = game(), compiled: { o: any; level: number; target: any }[] = [];
  let asked = 0, linked = false;
  let h: OriginHost;
  g.renderer.compile = (o: any) => { if (o.material) compiled.push({ o, level: h.level, target: g.renderer.getRenderTarget() }); };
  g.renderer.info.programs = [{ isReady: () => linked, getUniforms: () => void asked++ }];
  h = await adopt(g, { on: { terrain: true, post: true } });
  step(h, 1);
  const paint = new THREE.MeshStandardMaterial();
  h.materials.register(paint, { variants: ["plain", "instanced", "instanced-color", "shadows"] });
  assert.equal(h.materials.proxies().length, 6);
  const before = JSON.parse(g.state()).r, gate = h.prepare({ levels: "all" });
  for (let i = 0; i < 2000 && !/shaders/.test(gate.waiting().join()); i++) hold(h);
  for (let i = 0; i < 400; i++) hold(h);
  assert.equal(gate.ready, false, "the driver is still linking");
  assert.equal(asked, 0, "asking for uniforms earlier would stall the frame");
  linked = true;
  for (let i = 0; i < 20 && !gate.ready; i++) hold(h);
  assert.deepEqual([gate.ready, gate.late, asked, h.level], [true, [], 1, 0]);
  const mine = compiled.filter((c) => c.o.material === paint);
  assert.deepEqual([...new Set(mine.map((c) => c.level))].sort(), [0, 1, 2, 3, 4]);
  for (const level of [0, 1, 2, 3, 4]) assert.equal(new Set(mine.filter((c) => c.level === level).map((c) => `${c.o.isInstancedMesh}|${!!c.o.instanceColor}|${c.o.receiveShadow}`)).size, 6);
  assert.ok(mine.some((c) => c.target) && mine.some((c) => !c.target), "for the post-processing target and for the screen");
  assert.deepEqual(JSON.parse(g.state()).r[10], before[10], "the render target is put back");
  h.dispose();
});
