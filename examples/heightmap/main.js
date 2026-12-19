// The height-map showcase (slices 53 to 55): the same small game twice, with one renderer that the
// page created. Left, the game on its own. Right, the same game after OriginHost.adopt().
//
//   ?bench=1        walk the fixed route, then publish window.__originBench
//   ?workers=off    build everything on the page
//   ?kill=1         stop every worker while the route runs
//   ?break=water    make one system fail while it draws
//   ?on=terrain,sky start with only these systems
//   ?ready=off      jump and change quality without getting ready for it first (slices 56 and 57)
import * as THREE_CORE from "three";
import { CSM } from "three/addons/csm/CSM.js";
import { CSMShader } from "three/addons/csm/CSMShader.js";
import { browserPlatform, configurePlatform } from "@origin-engine/browser";
import { HOST_SYSTEMS, OriginHost } from "@origin-engine/browser/host";
import { GenerationPool, registerSurface } from "@origin-engine/browser/workers";
import { BakedCrowd, GRAZER, Herd, PERSON, bakeModel } from "@origin-engine/browser/characters";
import { GameSounds, SpatialAudio, gameSounds } from "@origin-engine/browser/experience";
import { COATS, createHorse } from "./horse.js";
import { BAKED_LEVELS, CoverageProbe, GpuTimer, SKY_LEVELS, WAVE_LEVELS } from "@origin-engine/browser/renderer";
import { steadyWeather } from "@origin-engine/browser/weather";
import { MEADOW_FLORA, VegetationProbe } from "@origin-engine/browser/vegetation";
import * as ground from "./surface.js";
import { createGame } from "./game.js";
import { spawn } from "./spawn.js";
import { BY_COLOUR } from "./village.js";

configurePlatform(browserPlatform());
const THREE = { ...THREE_CORE, CSM, CSMShader };
const $ = (id) => document.getElementById(id), Q = new URLSearchParams(location.search), BENCH = Q.has("bench");
const fail = (e) => { $("note").textContent = `Could not run: ${e.message}`; window.__originBench = { error: String(e.stack ?? e) }; };

// ---------- the game's own renderer, camera and people ----------
const canvas = $("c"), renderer = new THREE.WebGLRenderer({ canvas, antialias: !BENCH });
renderer.setPixelRatio(BENCH ? 1 : Math.min(devicePixelRatio, 1.75));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.setScissorTest(true);
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 4000);
const walkers = Array.from({ length: 36 }, (_, i) => ({ id: i, rig: i % 3 ? 0 : 1, x: 0, y: 0, z: 0, yaw: 0, color: [[0.35, 0.12, 0.1], [0.12, 0.2, 0.35], [0.3, 0.24, 0.12]][i % 3], graze: i % 3 === 0 }));
const me = { x: 4, z: 40, yaw: 0, speed: 0, mounted: false, eye: 1.75 };
let clock = 0, hour = 9.5, fall = Q.get("weather") ?? "rain";
function moveWalkers(t) {
  for (const w of walkers) {
    const a = w.id * 0.7 + t * (w.rig ? 0.03 : 0.11) * (w.id % 2 ? 1 : -1), r = 7 + w.id * 1.6, cx = 6, cz = -30;
    const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
    w.yaw = Math.atan2(w.x - x, w.z - z);
    w.x = x; w.z = z; w.y = ground.height(x, z);
  }
}
moveWalkers(0);
// The game's horse, written down once, and a herd that runs past the route.
const horse = createHorse(THREE), HORSE = bakeModel(THREE, horse.root, { name: "horse", clips: horse.clips, own: horse.own });
const dry = (x, z) => ground.height(x, z) > ground.SEA + 1.5 && !ground.LAKES.some((l) => Math.hypot(x - l.at[0], z - l.at[1]) < 90) && Math.abs(ground.height(x + 2, z) - ground.height(x - 2, z)) < 2.4 && Math.abs(ground.height(x, z + 2) - ground.height(x, z - 2)) < 2.4;
const herd = new Herd({ x: -10, z: -60, range: 150, count: 22, seed: 4, graze: 14, open: dry });
const horses = herd.animals.map((a, i) => ({ id: `horse ${i}`, model: "horse", clip: "graze", x: 0, y: 0, z: 0, yaw: 0, speed: 0, scale: a.scale, color: COATS[Math.floor(a.coat * COATS.length)] }));
function moveHerd(t) {
  herd.at(t).forEach((a, i) => { const h = horses[i]; h.x = a.x; h.z = a.z; h.y = ground.height(a.x, a.z); h.yaw = a.yaw; h.speed = a.speed; h.clip = a.speed < 0.25 ? (i % 3 ? "graze" : "stand") : undefined; });
}
moveHerd(0);
const wet = (x, z) => ground.height(x, z) < ground.SEA + 0.1;
const audio = new SpatialAudio({ sounds: gameSounds(), occluded: (a, b) => hits(a.x, a.y, a.z, (b.x - a.x) / 60, (b.y + 1 - a.y) / 60, (b.z - a.z) / 60, 59) }), sounds = new GameSounds(audio, { ground: (x, z) => (wet(x, z) ? "water" : ground.height(x, z) < ground.SEA + 2 ? "sand" : "grass") });
if (!BENCH) addEventListener("pointerdown", () => audio.start(), { once: true });
const left = createGame(THREE, walkers), right = createGame(THREE, walkers);

// ---------- what the engine is told ----------
const surface = registerSurface("ground", ground);
const pool = Q.get("workers") === "off" ? null : new GenerationPool({ spawn, size: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2)) });
const LAYERS = { terrain: "terrain", meadow: "meadow", plants: "plants", water: "water", characters: "characters" };
const before = {};
const state = () => ({
  toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure, shadows: renderer.shadowMap.enabled, shadowType: renderer.shadowMap.type, autoClear: renderer.autoClear, autoReset: renderer.info.autoReset, clipping: renderer.localClippingEnabled,
  fog: [right.scene.fog.color.getHex(), right.scene.fog.near, right.scene.fog.far], background: right.scene.background.getHex(), sun: [right.sun.intensity, right.sun.color.getHex(), right.sun.castShadow], sky: right.sky.intensity,
  children: right.scene.children.length, csm: [left, right].some((g) => g.tower.material.defines?.USE_CSM !== undefined),
});
Object.assign(before, state());
const only = Q.get("on")?.split(",");
let host;
const t0 = performance.now();
try {
  host = await OriginHost.adopt({
    THREE, renderer, scene: right.scene, camera, surface, pool, budgetMs: 4, quality: ["high", "medium", "low", "essential"],
    lights: { sun: right.sun, sky: right.sky },
    systems: {
      terrain: {}, canopy: {}, meadow: {
        radius: 96, bladesPerCell: 900,
        // The film's flowers, each where it likes to grow. The sunflowers turn with the sun.
        species: Object.fromEntries(MEADOW_FLORA.map(({ name, ...grows }) => [name, { ...grows, faceSun: name === "sunflower", casts: name === "sunflower" || name === "bush" }])),
      }, plants: { cellSize: ground.TREE_CELL },
      water: { source: { cell: 8, extent: [-900, -1400, 900, 900], bodies: ground.LAKES.map(({ name, level, at }) => ({ name, level, at })) },
        bodies: [{ kind: "sea", level: ground.SEA }, { kind: "river", name: "Stream", level: 0, width: 7, flow: 1.6, path: ground.STREAM }] },
      characters: { rigs: [PERSON, GRAZER], list: () => walkers, models: [HORSE], crowd: () => horses, capacity: 64 },
      sky: { moonlight: true }, weather: { state: () => steadyWeather(fall, clock) }, look: { zones: right.village.look }, shadows: {}, post: {},
    },
    on: Object.fromEntries(HOST_SYSTEMS.map((n) => [n, only ? only.includes(n) : n !== "weather"])),
    // The game hides its own version of whatever the engine draws, and shows it again after a failure.
    onSwitch: (name, on) => { if (name === "look" && on && host) dress(); if (LAYERS[name]) right.own[LAYERS[name]].visible = !on; },
  });
} catch (e) { fail(e); throw e; }
// The village's flat colours get a surface while the engine's look is on.
const dress = () => { const look = host.system("look"); if (look) for (const [kind, m] of Object.entries(right.village.materials)) look.wear(m, kind === "mixed" ? BY_COLOUR : kind); };
dress();
const adoptMs = +(performance.now() - t0).toFixed(1);

// ---------- panel ----------
const drawPanel = () => {
  const r = host.report();
  $("systems").innerHTML = HOST_SYSTEMS.map((n) => `<button type="button" data-s="${n}" aria-pressed="${r.systems[n].on}" class="${r.systems[n].on ? "on" : ""}" title="${r.systems[n].reason.replace(/"/g, "&quot;")}">${n}${r.systems[n].on ? ` <i>${r.systems[n].ms.toFixed(2)}</i>` : r.systems[n].failed ? " <i>failed</i>" : ""}</button>`).join("");
  $("quality").innerHTML = host.names.names.map((n) => `<button type="button" data-q="${n}" aria-pressed="${n === host.quality}" class="${n === host.quality ? "on" : ""}">${n}</button>`).join("");
  $("note").textContent = `${r.renderer} ${r.workers} workers. ${r.framesOverBudget} of ${r.frames} frames over ${r.budgetMs} ms.`;
};
$("systems").onclick = (e) => { const b = e.target.closest("button"); if (b) { host.set(b.dataset.s, !host.on(b.dataset.s)); drawPanel(); } };
$("quality").onclick = (e) => { const b = e.target.closest("button"); if (b) { host.setQuality(b.dataset.q); drawPanel(); } };
$("hour").oninput = (e) => { hour = +e.target.value; };
$("year").oninput = (e) => host.setSeason(+e.target.value, { climate: { winter: "lasting" } });
$("moon").oninput = (e) => { host.moon = +e.target.value; };

// ---------- frame ----------
let W = 0, H = 0;
const resize = () => {
  W = innerWidth; H = innerHeight;
  renderer.setSize(W, H, false);
  camera.aspect = W / 2 / H;
  camera.updateProjectionMatrix();
};
addEventListener("resize", resize);
resize();
const ROUTE = [
  { name: "Walk", s: 8, speed: 6 }, { name: "Stop", s: 3, speed: 0 }, { name: "Gallop", s: 9, speed: 24, mounted: true }, { name: "Stop again", s: 3, speed: 0 },
  { name: "Teleport", s: 4, speed: 0, at: [-240, -760] }, { name: "Ride on", s: 6, speed: 16, mounted: true },
];
const route = { i: 0, t: 0 };
// Readiness: every shader is compiled on the loading screen, and the place ahead is built before the jump.
const READY = Q.get("ready") !== "off", gates = [];
host.materials.register(right.tower.material, { variants: ["shadows"], geometry: right.tower.geometry });
const prepare = (name, o) => { if (READY) gates.push({ name, gate: host.prepare(o) }); };
prepare("loading screen", { levels: "all" });
const enter = (p) => {
  const next = ROUTE[route.i + 1];
  if (next?.at) prepare("jump", { x: next.at[0], z: next.at[1] });
  if (p.at) [me.x, me.z] = p.at;
  me.speed = p.speed; me.mounted = !!p.mounted;
};
enter(ROUTE[0]);
const half = (i) => { const w = Math.floor(W / 2); renderer.setViewport(i * w, 0, w, H); renderer.setScissor(i * w, 0, w, H); };
const cost = { left: 0, right: 0, frame: 0 };
function step(dt) {
  clock += dt;
  const p = ROUTE[route.i];
  if ((route.t += dt) >= p.s && !(BENCH && route.i === ROUTE.length - 1)) { route.i = (route.i + 1) % ROUTE.length; route.t = 0; enter(ROUTE[route.i]); if (!BENCH && !route.i) { me.x = 4; me.z = 40; } }
  me.yaw = Math.sin(clock / 5) * 0.35 + (route.i > 3 ? 2.6 : 0);
  me.x -= Math.sin(me.yaw) * me.speed * dt;
  me.z -= Math.cos(me.yaw) * me.speed * dt;
  const eye = ground.height(me.x, me.z) + (me.mounted ? 2.6 : me.eye);
  camera.position.set(me.x, Math.max(eye, -1), me.z);
  camera.rotation.set(-0.06, me.yaw, 0, "YXZ");
  camera.updateMatrixWorld();
  moveWalkers(clock);
  moveHerd(clock);
  const dark = Math.max(0, Math.min(1, (Math.abs(hour - 12) - 5.2) / 1.2));
  left.village.setNight(dark); right.village.setNight(dark);
  const ears = { x: me.x, y: camera.position.y, z: me.z, yaw: me.yaw };
  sounds.move(me.speed ? [{ id: "me", x: me.x, y: eye - 1.7, z: me.z, hooves: me.mounted }, ...walkers.map((w) => ({ id: w.id, x: w.x, y: w.y, z: w.z, hooves: w.rig === 1 }))] : walkers.map((w) => ({ id: w.id, x: w.x, y: w.y, z: w.z, hooves: w.rig === 1 })), ears, dt);
  sounds.herd("wild", horses, { ...herd.middle, y: ground.height(herd.middle.x, herd.middle.z) + 1 }, ears, dt);
  sounds.surf(host.system("water")?.waves?.surf?.(me.x, me.z) ?? null);
  audio.update(ears, dt);
}
function drawLeft() {
  const a = performance.now();
  left.update(me.x, me.z);
  half(0);
  renderer.render(left.scene, camera);
  cost.left = performance.now() - a;
}
let stats = null;
function drawRight(dt, timer) {
  const a = performance.now();
  right.update(me.x, me.z);
  host.frame(dt * 1000, { position: { x: me.x, z: me.z }, heading: me.yaw, speed: me.speed, mounted: me.mounted, hour });
  cost.frame = performance.now() - a;
  half(1);
  timer?.begin("all"); stats = host.render(); timer?.end();
  cost.right = performance.now() - a;
}

// ---------- measuring ----------
const hits = (ox, oy, oz, dx, dy, dz, far) => {
  for (let t = 0.5; t < far;) {
    const y = oy + dy * t, h = ground.height(ox + dx * t, oz + dz * t);
    if (y <= h) return true;
    if (dy > 0 && y > 260) return false;
    t += Math.max(0.5, (y - h) * 0.4);
  }
  return false;
};
const probe = new CoverageProbe(host.backend, { width: 96, maxDistance: 1800, hits });
const empty = new THREE.Group();
async function coverage(g, groundGroup) {
  const vp = renderer.getViewport(new THREE.Vector4()), sc = renderer.getScissor(new THREE.Vector4());
  const v = await probe.measure({ scene: g.scene, ground: groundGroup, grass: empty, sky: g === right ? host.dome : null }, camera);
  renderer.setRenderTarget(null); renderer.setViewport(vp); renderer.setScissor(sc); renderer.setScissorTest(true);
  return v;
}
const plants = new VegetationProbe(host.backend, 480, 270);
/** Share of the picture each species of the meadow has, from pixels. */
function speciesShares() {
  const view = host.system("meadow")?.floraView;
  if (!view) return null;
  const vp = renderer.getViewport(new THREE.Vector4()), sc = renderer.getScissor(new THREE.Vector4());
  const v = plants.shares({ scene: right.scene, sky: host.dome }, camera, [...view.meshes.map((mesh) => ({ name: mesh.name, mesh }))]);
  renderer.setRenderTarget(null); renderer.setViewport(vp); renderer.setScissor(sc); renderer.setScissorTest(true);
  return v;
}
const SEASONS = { summer: {}, spring: { blossom: 0.5 }, autumn: { autumn: 1 }, winter: { bare: 1, snow: 0.6 } };
/**
 * The forest from 40 m up in each season: the mean colour of the trees against that of the far
 * canopy, both lit by the scene's own light with nothing else drawn, and the forest's share of
 * the surfaces seen between 320 m and 2 km.
 */
function forestSeasons() {
  const near = host.group("plants"), far = host.group("canopy");
  if (!near || !far) return null;
  const vp = renderer.getViewport(new THREE.Vector4()), sc = renderer.getScissor(new THREE.Vector4()), size = [480, 270];
  const target = new THREE.WebGLRenderTarget(...size, { type: THREE.FloatType }), cam = camera.clone(), out = {};
  cam.aspect = size[0] / size[1]; cam.updateProjectionMatrix(); cam.position.set(me.x, ground.height(me.x, me.z) + 40, me.z); cam.rotation.set(-0.12, me.yaw, 0, "YXZ"); cam.updateMatrixWorld();
  const world = { scene: right.scene, sky: host.dome };
  const bands = plants.measure(world, cam, [near, far], 2048, [0, 320, 2000]);
  const kept = { bg: right.scene.background, fog: right.scene.fog, tone: renderer.toneMapping, alpha: renderer.getClearAlpha(), auto: renderer.shadowMap.autoUpdate }, hidden = [];
  renderer.shadowMap.autoUpdate = false;
  renderer.setScissorTest(false);
  right.scene.background = null; right.scene.fog = null; renderer.toneMapping = THREE.NoToneMapping; renderer.setClearAlpha(0);
  const mean = (only) => {
    for (const c of right.scene.children) if (c !== only && !c.isLight && c.visible) { c.visible = false; hidden.push(c); }
    renderer.setRenderTarget(target); renderer.clear(); renderer.render(right.scene, cam);
    const px = new Float32Array(size[0] * size[1] * 4), sum = [0, 0, 0]; let n = 0;
    renderer.readRenderTargetPixels(target, 0, 0, ...size, px);
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 0.5) { n++; for (let k = 0; k < 3; k++) sum[k] += px[i + k]; }
    for (const c of hidden.splice(0)) c.visible = true;
    return { pixels: n, color: sum.map((v) => +(v / Math.max(1, n)).toFixed(4)) };
  };
  for (const [name, season] of Object.entries(SEASONS)) {
    host.forest.set({ blossom: 0, autumn: 0, bare: 0, snow: 0, ...season });
    const a = mean(near), b = mean(far), light = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722, hue = (c) => { const l = c[0] + c[1] + c[2] || 1; return c.map((v) => v / l); };
    const ha = hue(a.color), hb = hue(b.color);
    out[name] = { near: a, far: b, lightRatio: +(light(b.color) / light(a.color)).toFixed(2), hueDistance: +Math.hypot(...ha.map((v, i) => v - hb[i])).toFixed(3) };
  }
  host.forest.set(SEASONS.summer); host.forest.set({ blossom: 0, autumn: 0, bare: 0, snow: 0 });
  right.scene.background = kept.bg; right.scene.fog = kept.fog; renderer.toneMapping = kept.tone; renderer.setClearAlpha(kept.alpha); renderer.shadowMap.autoUpdate = kept.auto;
  target.dispose();
  renderer.setRenderTarget(null); renderer.setViewport(vp); renderer.setScissor(sc); renderer.setScissorTest(true);
  return { forestShare: { to320m: bands[0].share, from320To2000m: bands[1].share }, seasons: out };
}
const gl = renderer.getContext();
/** GPU time of one object alone at each of its levels, ms (median of 24 draws). */
async function gpuLevels(object, levels, set) {
  const timer = new GpuTimer(gl), hidden = [], out = {};
  if (!timer.available) return null;
  for (const c of right.scene.children) if (c.visible && !c.isLight && c !== object) { let inside = false; object.traverseAncestors((p) => { inside ||= p === c; }); if (!inside) { c.visible = false; hidden.push(c); } }
  const beside = object.parent.children.filter((c) => c !== object && c.visible);
  for (const c of beside) c.visible = false;
  for (const l of levels) {
    set(l); half(1);
    for (let i = 0; i < 4; i++) { renderer.render(right.scene, camera); await new Promise(requestAnimationFrame); }
    const from = timer.results.length;
    for (let i = 0; i < 24; i++) { timer.begin(l.name); renderer.render(right.scene, camera); timer.end(); await new Promise(requestAnimationFrame); timer.poll(); }
    for (let i = 0; i < 30 && timer.results.length < from + 24; i++) { await new Promise(requestAnimationFrame); timer.poll(); }
    const ms = timer.results.slice(from).map((r) => r.ms).sort((a, b) => a - b);
    out[l.name] = ms.length ? +ms[ms.length >> 1].toFixed(3) : null;
  }
  for (const c of [...hidden, ...beside]) c.visible = true;
  set(levels[host.level]);
  return out;
}
/**
 * The beach: in every frame sampled a wave must be on its way in, and the height the game is told
 * must be the height drawn, read back from the sea's own shader.
 */
async function beach() {
  const water = host.system("water"), sea = water?.waves;
  if (!sea?.sea) return null;
  [me.x, me.z, me.yaw] = [690, -40, -1.57]; me.speed = 0; step(0);
  while (ground.height(me.x, me.z) > ground.SEA + 0.9) me.x += 1;
  step(0); await settle(90);
  for (let i = 0; i < 300 && !sea.field; i++) await settle(1);
  const N = 96, target = new THREE.WebGLRenderTarget(N, N, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), px = new Float32Array(N * N * 4);
  const above = new THREE.OrthographicCamera(-40, 40, 40, -40, 1, 200), m = sea.sea.material, read = new THREE.ShaderMaterial({ vertexShader: m.vertexShader, fragmentShader: m.fragmentShader, uniforms: m.uniforms, defines: { ...m.defines, PROBE: 1 } });
  const scene = new THREE.Scene(), twin = new THREE.Mesh(sea.sea.geometry, read); twin.frustumCulled = false; scene.add(twin);
  const frames = [], vp = renderer.getViewport(new THREE.Vector4()), sc = renderer.getScissor(new THREE.Vector4());
  for (let n = 0; n < 48; n++) {
    step(0.25); drawRight(0.25); await new Promise(requestAnimationFrame);
    twin.position.copy(sea.sea.position); twin.updateMatrixWorld();
    above.position.set(me.x + 30, 60, me.z); above.up.set(0, 0, -1); above.lookAt(me.x + 30, 0, me.z); above.updateMatrixWorld();
    const tone = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping; renderer.setScissorTest(false);
    renderer.setRenderTarget(target); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(scene, above); renderer.readRenderTargetPixels(target, 0, 0, N, N, px);
    renderer.setRenderTarget(null); renderer.toneMapping = tone; renderer.setViewport(vp); renderer.setScissor(sc); renderer.setScissorTest(true);
    let worst = 0, sum = 0, count = 0, top = -1e9, at = 0, reach = -1e9;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 0.5) continue;
      const told = sea.heightAt(px[i], px[i + 2]);
      if (told !== null) { const e = Math.abs(told - px[i + 1]); worst = Math.max(worst, e); sum += e; count++; }
      const y = px[i + 1] - ground.SEA, g = ground.height(px[i], px[i + 2]) - ground.SEA, d = sea.surfDistance(px[i], px[i + 2]);
      if (d > 3 && d < 34 && y > top) { top = y; at = d; }
      if (y > g && d < 3) reach = Math.max(reach, g);
    }
    frames.push({ crest: +top.toFixed(3), crestDistance: +at.toFixed(1), runUp: +reach.toFixed(3), heightError: { mean: +(sum / Math.max(1, count)).toFixed(4), worst: +worst.toFixed(3) }, points: count });
  }
  target.dispose(); read.dispose();
  const low = sea.state.state, gpu = await gpuLevels(sea.sea, WAVE_LEVELS, (l) => sea.setLevel(l));
  return { seaState: +low.toFixed(2), frames, gpuMs: gpu, stats: { ...sea.stats } };
}
/** The whole picture's time on the graphics processor, ms. */
async function gpuOf() {
  const timer = new GpuTimer(gl);
  if (!timer.available) return null;
  for (let i = 0; i < 16; i++) { drawRight(0.0001, timer); await new Promise(requestAnimationFrame); timer.poll(); }
  for (let i = 0; i < 30 && timer.results.length < 16; i++) { await new Promise(requestAnimationFrame); timer.poll(); }
  const ms = timer.results.map((r) => r.ms).sort((a, b) => a - b);
  return ms.length ? +ms[ms.length >> 1].toFixed(2) : null;
}
/** Midnight through the moon's cycle, and a whole year in front of a still camera: how bright, and how far the picture moves between two frames. */
async function almanac() {
  if (!host.on("sky")) return null;
  [me.x, me.z, me.yaw] = [-60, 60, 0.5]; me.speed = 0; step(0);
  const had = host.on("weather"), w = Math.floor(gl.drawingBufferWidth / 2), h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
  host.set("weather", true); fall = "clear";
  const look = () => {
    gl.readPixels(w, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const small = new Float32Array(48 * 27 * 3); let ground = 0, g = 0;
    for (let j = 0; j < 27; j++) for (let i = 0; i < 48; i++) for (let k = 0; k < 3; k++) { let s = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s += px[(Math.floor((j + (a + 0.5) / 3) * h / 27) * w + Math.floor((i + (b + 0.5) / 3) * w / 48)) * 4 + k]; small[(j * 48 + i) * 3 + k] = s / 9; if (j < 12) { ground += s / 9 * [0.2126, 0.7152, 0.0722][k]; g++; } }
    return { small, ground: ground / (g / 3) };
  };
  const nights = [];
  for (const phase of [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
    // Midnight, and for the half moons the hour at which they stand highest in the dark.
    host.moon = phase; hour = 0; await settle(2); for (let i = 0; i < 90; i++) { clock += 1 / 60; drawRight(1 / 60); }
    nights.push({ phase, groundBrightness: +look().ground.toFixed(1), light: +host.sky.light.toFixed(2), moonElevation: +host.sky.moon.elevation.toFixed(0), lit: +host.sky.moon.lit.toFixed(2) });
  }
  hour = 12; host.moon = 0.5;
  const F = 1600, steps = [], seasons = {}; let last = null, leaves = 0;
  host.setSeason(0, { climate: { winter: "lasting" }, now: true });
  for (let i = 0; i < 120; i++) { clock += 1 / 60; drawRight(1 / 60); }
  for (let n = 0; n <= F; n++) {
    host.setSeason(n / F % 1); clock += 1 / 60; drawRight(1 / 60);
    const v = look();
    if (last) { let s = 0; for (let i = 0; i < v.small.length; i++) s += Math.abs(v.small[i] - last.small[i]); steps.push({ n, d: s / v.small.length }); }
    last = v; leaves = Math.max(leaves, host.system("look")?.view.particles.field.alive ?? 0);
    const q = n / F * 4; if (Math.abs(q % 1 - 0.4) < 0.5 / F * 4) seasons[["spring", "summer", "autumn", "winter"][Math.floor(q) % 4]] = { snow: +host.season.look.cover.toFixed(2), bare: +host.season.look.forest.bare.toFixed(2), autumn: +host.season.look.forest.autumn.toFixed(2), gpuMs: await gpuOf() };
    if (n % 10 === 0) await new Promise(requestAnimationFrame);
  }
  host.setSeason("summer", { climate: null, now: true }); hour = 9.5; host.set("weather", had); await settle(30);
  steps.sort((a, b) => b.d - a.d);
  return { nights, year: { frames: F, largestStep: steps.slice(0, 3).map((x) => ({ frame: x.n, levelsOf255: +x.d.toFixed(2) })), medianStep: +steps[steps.length >> 1].d.toFixed(3), mostParticles: leaves, seasons } };
}
/**
 * A day, a year and a change of weather, region and roof every few seconds, all set by the game
 * from one frame to the next, with the camera still: how far the picture moves between two frames.
 */
async function skies() {
  if (!host.on("sky")) return null;
  [me.x, me.z, me.yaw] = [-60, 60, 0.5]; me.speed = 0; step(0);
  const had = host.on("weather"), kinds = ["clear", "rain", "clear", "snow", "fog", "hail", "clear", "drizzle", "storm", "clear"], places = [{ palette: null }, { palette: { top: "#39567a", mid: "#9aa7b0", horizon: "#d8cfc0", fog: "#b9b3a4", sun: "#ffd9a8" }, strength: 0.8 }, { palette: { top: "#2a1f4a", mid: "#5b4a86", horizon: "#a78fc4", fog: "#7a6a9a" }, strength: 1 }];
  host.set("weather", true); fall = "clear"; hour = 6; host.setSeason("spring", { now: true }); host.air.set(places[0]);
  await settle(60);
  const F = 1500, deltas = []; let last = null, readable = 1, rainbow = 0, flashes = 0;
  const w = Math.floor(gl.drawingBufferWidth / 2), h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
  for (let n = 0; n < F; n++) {
    const u = n / F;
    hour = (6 + u * 48) % 24;
    if (n % 150 === 75) fall = kinds[Math.floor(n / 150) % kinds.length];
    if (n % 375 === 0) host.setSeason(["spring", "summer", "autumn", "winter"][Math.floor(n / 375)]);
    if (n % 500 === 250) host.air.set(places[(Math.floor(n / 500) + 1) % places.length]);
    if (n === 1100) host.air.set({ cave: 1 }); if (n === 1250) host.air.set({ cave: 0 });
    clock += 1 / 60;
    drawRight(1 / 60);
    gl.readPixels(w, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const small = new Float32Array(48 * 27 * 3);
    for (let j = 0; j < 27; j++) for (let i = 0; i < 48; i++) for (let k = 0; k < 3; k++) { let s = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s += px[(Math.floor((j + (a + 0.5) / 3) * h / 27) * w + Math.floor((i + (b + 0.5) / 3) * w / 48)) * 4 + k]; small[(j * 48 + i) * 3 + k] = s / 9; }
    const flash = (host.weather?.state.flash ?? 0) > 0.01;
    if (flash) flashes++;
    if (last && !flash && !last.flash) { let s = 0; for (let i = 0; i < small.length; i++) s += Math.abs(small[i] - last.small[i]); deltas.push({ n, d: s / small.length }); }
    last = { small, flash };
    readable = Math.min(readable, host.weather.look.readability);
    rainbow = Math.max(rainbow, host.system("sky").stats().rainbow);
    if (n % 10 === 0) await new Promise(requestAnimationFrame);
  }
  fall = "clear"; host.air.set({ palette: null, cave: 0 }); host.setSeason("summer", { now: true }); hour = 9.5;
  await settle(30);
  const view = host.system("sky").view, gpu = await gpuLevels(view.dome, SKY_LEVELS, (l) => view.setLevel(l));
  host.set("weather", had);
  deltas.sort((a, b) => b.d - a.d);
  return { frames: F, largestStep: deltas.slice(0, 5).map((x) => ({ frame: x.n, levelsOf255: +x.d.toFixed(2) })), medianStep: +deltas[deltas.length >> 1].d.toFixed(3), leastReadability: +readable.toFixed(3), brightestRainbow: rainbow, lightningFrames: flashes, gpuMs: gpu };
}
/**
 * Through both look zones at a canter, by day and by night: how far the picture moves between two
 * frames against the same walk with the look off, and what the look costs in the middle of each.
 */
async function towns() {
  if (!host.on("look")) return null;
  const w = Math.floor(gl.drawingBufferWidth / 2), h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4), out = {}, hourWas = hour;
  const mean = () => { gl.readPixels(w, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); const s = [0, 0, 0]; let n = 0; for (let i = 0; i < px.length; i += 388) { for (let k = 0; k < 3; k++) s[k] += px[i + k]; n++; } return s.map((v) => v / n); };
  for (const [name, at] of [["village", ground.VILLAGE], ["hollow", ground.HOLLOW]]) for (const [time, hr] of [["day", 13], ["night", 23]]) {
    hour = hr;
    const steps = {}, inside = {};
    // The first walk only loads the land; the second counts.
    for (const on of [false, false, true]) {
      host.set("look", on);
      [me.x, me.z, me.yaw] = [at.x - 130, at.z + 3, -Math.PI / 2]; me.speed = 0; step(0); me.yaw = -Math.PI / 2;
      await settle(60);
      let last = null, worst = 0;
      for (let n = 0; n < 520; n++) {
        me.x = at.x - 130 + n * 0.5; clock += 1 / 60; moveWalkers(clock); moveHerd(clock);
        camera.position.set(me.x, ground.height(me.x, me.z) + 14, me.z); camera.rotation.set(0.35, -Math.PI / 2, 0, "YXZ"); camera.updateMatrixWorld();
        drawRight(1 / 60);
        const m = mean();
        if (last && !((host.weather?.state.flash ?? 0) > 0)) worst = Math.max(worst, Math.hypot(...m.map((v, k) => v - last[k])) / Math.sqrt(3));
        last = m;
        if (n % 10 === 0) await new Promise(requestAnimationFrame);
      }
      steps[on ? "withLook" : "without"] = +worst.toFixed(2);
      [me.x, me.z] = [at.x - 12, at.z + 4]; step(0); me.yaw = -1.2;
      camera.position.set(me.x, ground.height(me.x, me.z) + 1.75, me.z); camera.rotation.set(-0.02, -1.2, 0, "YXZ"); camera.updateMatrixWorld();
      for (let i = 0; i < 150; i++) { clock += 1 / 60; drawRight(1 / 60); await new Promise(requestAnimationFrame); }
      const timer = new GpuTimer(gl), gaps = []; let was = null;
      for (let i = 0; i < 90; i++) { clock += 1 / 60; if (timer.available) timer.begin("f"); drawRight(1 / 60); if (timer.available) timer.end(); const now = await new Promise(requestAnimationFrame); timer.poll?.(); if (was) gaps.push(now - was); was = now; }
      for (let i = 0; i < 10; i++) { await new Promise(requestAnimationFrame); timer.poll?.(); }
      const ms = timer.results.map((r) => r.ms).sort((a, b) => a - b);
      gaps.sort((a, b) => a - b);
      inside[on ? "withLook" : "without"] = { fps: +(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length)).toFixed(1), frameP95Ms: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1), gpuMs: ms.length ? +ms[ms.length >> 1].toFixed(2) : null, hostMs: host.report().systems.look.ms, ...(on ? host.system("look").stats() : {}) };
    }
    out[`${name} ${time}`] = { largestStep: steps, inside };
  }
  hour = hourWas;
  return out;
}
/** 300 horses of the game's own, at every level: what they cost the page and the GPU. */
async function crowds() {
  const view = host.system("characters")?.baked;
  if (!view) return null;
  [me.x, me.z, me.yaw] = [-60, 60, 0.5]; me.speed = 0; step(0);
  const many = new BakedCrowd(host.backend, right, [HORSE], { capacity: 300 }), list = Array.from({ length: 300 }, (_, i) => ({ id: i, model: "horse", x: 0, y: 0, z: 0, yaw: 0, speed: i % 3 ? 12 : 1.5, color: COATS[i % COATS.length] }));
  const out = { animals: 300, parts: HORSE.parts, triangles: { whole: HORSE.index.length / 3, simple: HORSE.simple / 3 }, levels: {} };
  for (const l of BAKED_LEVELS) {
    many.setLevel(l);
    const ms = [];
    for (let n = 0; n < 240; n++) {
      list.forEach((h, i) => { const a = i * 2.4 + n * h.speed / 60 / (8 + i * 0.3), r = 8 + i * 0.3; h.x = me.x - Math.sin(me.yaw) * 50 + Math.cos(a) * r; h.z = me.z - Math.cos(me.yaw) * 50 + Math.sin(a) * r; h.y = ground.height(h.x, h.z); h.yaw = Math.atan2(-Math.sin(a), Math.cos(a)); });
      const t = performance.now(); many.update(list, camera.position, 1 / 60, ground.height); ms.push(performance.now() - t);
      if (n % 4 === 0) { drawRight(1 / 60); await new Promise(requestAnimationFrame); }
    }
    ms.sort((a, b) => a - b);
    out.levels[l.name] = { p50Ms: +ms[120].toFixed(3), p95Ms: +ms[228].toFixed(3), draws: many.stats.draws, triangles: many.stats.triangles, detailed: many.stats.detailed };
  }
  const gpu = await gpuLevels(many.group, BAKED_LEVELS, (l) => { many.setLevel(l); many.update(list, camera.position, 0, ground.height); });
  for (const [k, v] of Object.entries(gpu ?? {})) out.levels[k].gpuMs = v;
  many.dispose();
  return out;
}
/**
 * What is heard when a herd crosses from left to right 15 m ahead, rendered by the browser's own audio
 * to two channels: loudness of each in every tenth of a second, with each way of placing sound.
 */
async function crossing() {
  const out = {};
  for (const [name, less] of [["panner", []], ["stereo", ["createPanner"]], ["centred", ["createPanner", "createStereoPanner"]]]) {
    const S = 8, ctx = new OfflineAudioContext(2, 24000 * S, 24000), ears = { x: 0, y: 1.6, z: 0, yaw: 0 };
    for (const k of less) ctx[k] = undefined;
    const mix = new SpatialAudio({ context: () => ctx, sounds: gameSounds(), voices: 24 }), heard = new GameSounds(mix);
    mix.start();
    const animals = Array.from({ length: 18 }, (_, i) => ({ dx: (i % 6) * 2.6 - 6.5, z: -15 - Math.floor(i / 6) * 2.5, x: 0, y: 0 }));
    const move = (t) => { const x = -48 + 12 * t; for (const a of animals) a.x = x + a.dx; heard.herd("h", animals, { x, y: 0.8, z: -17.5, running: 1 }, ears, 1 / 50); mix.update(ears, 1 / 50); };
    move(0);
    for (let n = 1; n < S * 50; n++) ctx.suspend(n / 50).then(() => { move(n / 50); ctx.resume(); });
    const buffer = await ctx.startRendering(), l = buffer.getChannelData(0), r = buffer.getChannelData(1), rows = [];
    for (let i = 0; i < S * 2; i++) { let a = 0, b = 0; for (let k = i * 12000; k < (i + 1) * 12000; k++) { a += l[k] * l[k]; b += r[k] * r[k]; } rows.push({ left: +Math.sqrt(a / 12000).toFixed(4), right: +Math.sqrt(b / 12000).toFixed(4) }); }
    out[name] = { panning: mix.stats.panning, hooves: heard.stats.hooves, halfSeconds: rows };
    heard.dispose(); mix.dispose();
  }
  return out;
}
/** The right half's pixels, frozen in time. */
function shot() {
  half(1); host.render();
  const w = Math.floor(gl.drawingBufferWidth / 2), h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
  gl.readPixels(w, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px;
}
const changed = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) n++; return +(n / (a.length / 4)).toFixed(4); };
async function settle(n) { for (let i = 0; i < n; i++) { drawRight(0.0001); await new Promise(requestAnimationFrame); } }

async function bench() {
  const rec = { adoptMs, phases: {}, systems: {}, before };
  const frames = [];
  let last = null, killed = false;
  if (Q.has("shot")) { if (Q.has("season")) { const [blossom, autumn, bare, snow] = Q.get("season").split(",").map(Number); host.forest.set({ blossom, autumn, bare, snow }); } if (Q.has("hour")) hour = +Q.get("hour"); if (Q.has("year")) host.setSeason(Number(Q.get("year")) || Q.get("year"), { now: true }); if (Q.has("moon")) host.moon = +Q.get("moon"); if (Q.has("weather")) host.set("weather", true); if (Q.has("at")) { [me.x, me.z, me.yaw] = Q.get("at").split(",").map(Number); } await settle(200); for (let i = 0; i < +(Q.get("run") ?? 0); i++) { clock += 1 / 60; drawRight(1 / 60); await new Promise(requestAnimationFrame); } step(0); drawLeft(); drawRight(0.0001); window.__originBench = { ready: true }; return; }
  await settle(120);
  while (gates.some((g) => !g.gate.ready)) await settle(1);
  for (;;) {
    const p = ROUTE[route.i], now = await new Promise(requestAnimationFrame), gap = last === null ? null : now - last;
    last = now;
    if (Q.has("kill") && route.i === 2 && !killed) { killed = true; pool?.terminate(); }
    const a = performance.now(), at = route.i, programs = renderer.info.programs.length;
    step(1 / 60); drawLeft(); drawRight(1 / 60);
    const f = { jumped: route.i !== at && !!ROUTE[route.i].at, programs: renderer.info.programs.length - programs, phase: p.name, gap, work: performance.now() - a, left: cost.left, right: cost.right, frame: cost.frame, calls: stats.calls, triangles: stats.triangles };
    if (Q.has("break") && route.i === 2 && host.on(Q.get("break"))) { const s = host.system(Q.get("break")); s.frame = () => { throw new Error("broken on purpose"); }; }
    if (frames.length % 20 === 0 || f.jumped) {
      f.groundLeft = await coverage(left, left.own.terrain);
      f.groundRight = await coverage(right, host.group("terrain") ?? right.own.terrain);
      f.grassLeft = 1 - left.grassMissing(me.x, me.z);
      f.grassRight = host.system("meadow")?.field.coverage(me.x, me.z, 30) ?? null;
      f.floraRight = host.system("meadow")?.flora?.coverage(me.x, me.z, 30) ?? null;
      f.species = speciesShares();
      last = null; // reading pixels is not the game's frame
    }
    frames.push(f);
    if (route.i === ROUTE.length - 1 && route.t >= p.s) break;
  }
  rec.frames = frames;
  [me.x, me.z, me.yaw] = [-240, -20, 0]; me.speed = 0; step(0);
  await settle(150); // a wood of both kinds
  rec.forest = forestSeasons();
  rec.beach = await beach();
  rec.sky = await skies();
  rec.almanac = await almanac();
  rec.towns = await towns();
  rec.crowd = await crowds();
  rec.crossing = await crossing();
  rec.sounds = { ...sounds.stats, mix: { ...audio.stats } };
  rec.report = host.report();
  rec.log = host.log;
  // Quality changes, before the switches below take systems down (what they build again compiles again).
  rec.levels = host.names.names.map((n) => { const p = renderer.info.programs.length, t = performance.now(); host.setQuality(n); drawRight(0.0001); return { changeMs: +(performance.now() - t).toFixed(1), newPrograms: renderer.info.programs.length - p, name: n, level: host.level, calls: stats.calls, triangles: stats.triangles }; });
  host.setQuality("high");
  // Every system draws through the host: what its switch changes on screen, at the lake and time frozen.
  [me.x, me.z, me.yaw] = [84, -150, -0.75]; me.speed = 0; clock = 60;
  moveWalkers(clock); for (const w of walkers) { w.x += 84; w.z -= 140; w.y = ground.height(w.x, w.z); }
  camera.position.set(me.x, ground.height(me.x, me.z) + 3, me.z); camera.rotation.set(-0.08, me.yaw, 0, "YXZ"); camera.updateMatrixWorld();
  if (!Q.has("break")) {
    for (const n of HOST_SYSTEMS) host.set(n, true);
    await settle(150);
    for (const n of HOST_SYSTEMS) {
      if (n === "look") { [me.x, me.z] = [64, -6]; camera.position.set(me.x, ground.height(me.x, me.z) + 1.75, me.z); camera.rotation.set(-0.06, 0.3, 0, "YXZ"); camera.updateMatrixWorld(); await settle(60); }
      const on = shot(), again = shot();
      host.set(n, false); await settle(2);
      const off = shot(), report = host.report().systems[n];
      const t = performance.now(); host.set(n, true); const backMs = performance.now() - t; await settle(60);
      rec.systems[n] = { pixelsChangedBySwitch: changed(on, off), pixelsChangedByNothing: changed(on, again), onAgain: host.on(n), switchOnMs: +backMs.toFixed(1), off: report.reason };
    }
  }
  rec.gates = gates.map(({ name, gate }) => ({ name, ready: gate.ready, late: gate.late, ms: +gate.ms.toFixed(0), maxStepMs: +gate.maxStepMs.toFixed(1) }));
  host.dispose();
  rec.after = state();
  rec.workersAtEnd = rec.report.workers;
  rec.gpu = (() => { const e = gl.getExtension("WEBGL_debug_renderer_info"); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : "unknown"; })();
  rec.three = THREE.REVISION;
  rec.viewport = [W, H];
  window.__originBench = rec;
}

drawPanel();
if (BENCH) bench().catch(fail);
else {
  let last = performance.now(), n = 0;
  const loop = (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    step(dt); drawLeft(); drawRight(dt);
    if (n++ % 30 === 0) drawPanel();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
window.__host = host;
