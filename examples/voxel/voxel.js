// Origin Engine voxel showcase: a diggable voxel world and the zero-settings player layer.
// Two halves, one camera path, one per-frame budget: left is the usual voxel streaming,
// right is Origin Engine (voxel clipmap + horizon impostor). There is no settings menu:
// the engine calibrates during loading, adapts to the moment, masks every change, and
// remembers each zone on this device.
//
// URL parameters (all optional):
//   backend=webgl2|webgpu   render backend
//   exec=workers|main       where voxel chunks are meshed (default workers)
//   warm=1                  simulate a device that heats up and throttles (from the Fly phase)
//   bench=1                 benchmark mode: steps the tour at a fixed 1/60 s per frame, records
//                           every frame, publishes window.__originBench after one lap.
//   memory=1                in bench mode, load and save memory (for the second-visit test)
//   net=bad                 start the Together phase on a bad link (120±80 ms, 8% loss)
//   realm=ws://host:port    join a real realm server instead of the in-page one
//                           (start it with npm run server -- --load-test so spawn hints apply)
(async () => {
const $ = (id) => document.getElementById(id);
const K = window.OriginEngineKit;
const Q = new URLSearchParams(location.search);
const BENCH = Q.has('bench');
const USE_MEMORY = !BENCH || Q.has('memory');
const note = (t) => { $('note').textContent = t; };
if (!K) { note('The engine kit did not load. Run npm run build:browser.'); return; }

function loadThree(backend) {
  const global = backend === 'webgpu' ? 'THREE_WEBGPU' : 'THREE';
  if (window[global]) return Promise.resolve(window[global]);
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    const inline = document.getElementById('src-three-' + backend);
    el.src = inline ? URL.createObjectURL(new Blob([inline.textContent], { type: 'text/javascript' })) : '../../dist/three-' + backend + '.js';
    el.onload = () => (window[global] ? resolve(window[global]) : reject(new Error('three.js did not define ' + global)));
    el.onerror = () => reject(new Error('three.js for ' + backend + ' could not load'));
    document.head.appendChild(el);
  });
}

const BASE_PR = BENCH ? 1 : Math.min(devicePixelRatio, 1.5);
let B;
try {
  B = await K.ThreeBackend.create({ canvas: $('c'), requested: Q.get('backend') || 'auto', load: loadThree, antialias: !BENCH, pixelRatio: BASE_PR });
} catch (e) {
  note('No renderer could start: ' + e.message);
  window.__originBench = { error: String(e.message) };
  return;
}
const T3 = B.THREE;
// Slice 47 effects (set up once the governor exists; layout() and applyLevel() check them).
let VQ = null, SHADOW = null, POST = null, WATER = null, PLANTS = null, plantGround = null, plantEdits = 0;
$('rnote').textContent = `Renderer: ${B.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'}. ${B.reason}`;

// ---------- 24.1: device class (coarse; the GPU string is read, classified, discarded) ----------
const gl = B.backend === 'webgl2' ? B.renderer.getContext() : null;
const signals = await K.readSignals(gl);
const CLASS = K.deviceClass(signals);
const RENDERER_NAME = signals.gpu || B.backend;

// ---------- memory: signed and local. Keys in IndexedDB, saves in localStorage ----------
const ls = {
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  removeItem: (k) => { try { localStorage.removeItem(k); } catch {} },
};
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('origin-engine', 1); r.onupgradeneeded = () => r.result.createObjectStore('keys'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function deviceKeys() {
  try {
    const db = await idb();
    const get = () => new Promise((res, rej) => { const q = db.transaction('keys').objectStore('keys').get('device'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    let k = await get(); if (k) return k;
    k = await K.generateSigningKeys();
    await new Promise((res, rej) => { const t = db.transaction('keys', 'readwrite'); t.objectStore('keys').put(k, 'device'); t.oncomplete = res; t.onerror = () => rej(t.error); });
    return k;
  } catch { return null; }
}
const ZM = new K.ZoneMemory(CLASS);
let KEYS = null, memNote = 'Memory is off in benchmark runs.';
if (USE_MEMORY) {
  KEYS = await deviceKeys();
  memNote = KEYS ? (await ZM.load(ls, KEYS.publicKey)).reason : 'Memory unavailable in this browser.';
}

// ---------- the detail ladder: optional detail only, richest first ----------
// Render scale, and the finest voxel level kept away from the player. Every level keeps
// the ground complete: a coarser voxel level or the impostor always covers it.
const LADDER = [
  { scale: 1, min: 0 }, { scale: 0.85, min: 0 }, { scale: 0.72, min: 1 }, { scale: 0.6, min: 1 }, { scale: 0.5, min: 2 },
];
const START_PROFILE = await K.startingProfile(CLASS, LADDER.length, { own: ZM.arrivalLevel('*'), collective: null });

// ---------- the world, as data ----------
const SPEC = { seed: 7 };
const SURFACE = { seed: 7 };
const F = K.makeVoxelField(SPEC);
const SURF = K.makeSurface(SURFACE);
const WORLD = {
  fog: '#e39a7a', fogNear: 260, fogFar: 2400,
  sky: { top: '#2a1d4d', mid: '#a2588a', horizon: '#ffb08a' },
  sun: { color: '#ffb27a', intensity: 2.8, position: [-300, 180, -600], disc: '#ffe2b8' },
  hemi: { sky: '#ffd2b0', ground: '#3a2a4a', intensity: 2.6 },
};
const START = { x: -260, z: 0 };
const BUDGET_MS = 1.2; // main-thread streaming per frame, both sides
// ?shared=on (slice 49) asks for results in shared memory; it needs a cross-origin isolated page.
const POOL = K.GenerationPool.browser(K.source, { shared: Q.get('shared') === 'on', size: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2)) });
const ATT = new K.AttentionMap();
// The profiler (slice 49): what each system costs per frame, always on. The menu shows it.
const PROF = new K.FrameProfiler(['input and menus', 'movement', 'multiplayer', 'entities', 'sound', 'ground', 'trees', 'textures and cache', 'characters', 'particles', 'lights', 'sky and weather', 'drawing', 'governor', 'baseline half', 'coverage probe'], { frames: BENCH ? 6000 : 240 });
const P_ = Object.fromEntries(PROF.systems.map((n) => [n, PROF.id(n)]));
// The world cache (slice 49): ground and textures made on an earlier visit are read back instead of made
// again. Origin's half only; the baseline builds everything each time. ?cache=off leaves it out.
const CACHE = new K.WorldCache({ engine: K.generatorId });
if (Q.get('cache') === 'off') CACHE.off('Turned off for this visit.');
else await CACHE.open(Q.get('cache') === 'broken' ? () => Promise.reject(new Error('refused, as asked by ?cache=broken')) : K.platform().blobs && (() => K.platform().blobs('origin-world-cache')));
const cacheAtStart = { entries: CACHE.entries, bytes: CACHE.bytes, openMs: +CACHE.stats.openMs.toFixed(1) };

const O = { world: B.createWorld(WORLD), calls: 0, ground: 1, streamMs: 0 };
O.vox = new K.VoxelWorld({ spec: SPEC, store: new K.CachedChunks(CACHE), levels: 5, cells: 16, baseVoxel: 1, radius: 2, attention: (x, y, z) => ATT.importance(x, y, z) });
O.ladder = new K.HorizonLadder(START.x, START.z, { height: F.height, color: SURF.color, levels: 4, gridCells: 64, baseSpacing: 16 });
// Surface materials (slice 47): grass, straw, soil, rock, snow and bark with real relief and shine on
// Origin's half; the baseline keeps plain vertex colours. The textures are made here, in a worker of their
// own so a dig never waits behind one, and stream in at the size the governor's level asks for.
const TEXPOOL = K.GenerationPool.browser(K.source, { size: 1, maxInFlight: 1, timeoutMs: 20000 });
const SURFACES = new K.SurfaceView(B, new K.SurfaceLibrary(K.SURFACE_MATERIALS, new K.CachedSurfaces(CACHE, TEXPOOL.surfaceBuilder()), () => performance.now()), { now: () => performance.now() });
O.hole = B.holedGroundMaterial(SURFACES.material());
O.ladderView = B.ladderView(O.world, O.ladder, O.hole.material);
O.view = B.voxelView(O.world, O.vox, SURFACES.material());
// Benchmarks also time the ground without materials, under the same shadows and weather.
const OLD_GROUND = BENCH ? B.groundMaterial() : null;
if (OLD_GROUND) { const m = new T3.Mesh(new T3.BufferGeometry(), OLD_GROUND); m.visible = false; O.world.ground.add(m); }
const L = { world: B.createWorld(WORLD), calls: 0, ground: 1, streamMs: 0 };
L.vox = new K.TypicalVoxelStreamer({ spec: SPEC, viewChunks: 8, voxel: 2 });
L.view = B.voxelView(L.world, L.vox);
const builders = { o: POOL.voxelBuilder(), l: POOL.voxelBuilder(), ladder: POOL.ladderBuilder(SURFACE) };
let exec = Q.get('exec') === 'main' ? 'main' : 'workers';
function applyExec() {
  if (exec === 'workers' && !POOL.healthy) exec = 'main';
  O.vox.builder = exec === 'workers' ? builders.o : undefined;
  O.ladder.builder = exec === 'workers' ? builders.ladder : undefined;
  L.vox.builder = exec === 'workers' ? builders.l : undefined;
  if (PLANTS) PLANTS.builder = exec === 'workers' ? plantBuilder : undefined;
  [...$('execSeg').children].forEach((b) => b.classList.toggle('on', b.dataset.e === exec));
}
$('execSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; exec = b.dataset.e; applyExec(); };
applyExec();
let col = new K.VoxelCollision(F, O.vox.edits);

// ---------- entities (slice 38): a herd that lives on the voxel ground ----------
// Game logic on the entity system: a fixed 30 Hz step, a seeded random, and the voxel
// collision as the only ground truth. Animals wander, run from you, step up at most 0.6 m, and
// fall into the pits you dig (they cannot climb out of a deep one). They follow the tour, and
// your herd is part of your save.
const ENT = new K.EntityWorld({ seed: 38, frameBudgetMs: 0.4 });
const finiteVec = (v, keys) => (v && keys.every((k) => finite(v[k])) ? null : 'not finite numbers');
const ENT_VALIDATORS = {
  pos: (v) => finiteVec(v, ['x', 'y', 'z', 'vy']),
  mind: (v) => finiteVec(v, ['heading', 'speed', 'timer', 'fear']),
  kind: (v) => (v === 0 || v === 1 ? null : 'unknown animal'),
};
const C = {
  pos: ENT.component('pos', { create: () => ({ x: 0, y: 0, z: 0, vy: 0 }), validate: ENT_VALIDATORS.pos }),
  mind: ENT.component('mind', { create: () => ({ heading: 0, speed: 0, timer: 0, fear: 0 }), validate: ENT_VALIDATORS.mind }),
  kind: ENT.component('kind', { create: () => 0, validate: ENT_VALIDATORS.kind }),
};
const HERD = 120;
const herdStats = { fell: 0, trapped: 0, relocated: 0, groundMs: 0 };
function herdAround(x, z, n) {
  for (let i = 0; i < n; i++) {
    const a = ENT.random() * Math.PI * 2, r = 20 + ENT.random() * 70;
    const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
    ENT.spawn([C.pos, { x: px, y: F.height(px, pz), z: pz, vy: 0 }], [C.mind, { heading: ENT.random() * Math.PI * 2, speed: 0, timer: ENT.random() * 3, fear: 0 }], [C.kind, ENT.random() < 0.75 ? 0 : 1]);
  }
}
function playerXZ() { return drive.on ? [tour.x, tour.z] : [camera.position.x, camera.position.z]; }
ENT.addSystem({ name: 'think', stage: 'fixed', order: 1, run(w, dt) {
  const [px, pz] = playerXZ();
  w.each([C.pos, C.mind], (_e, p, m) => {
    const dx = p.x - px, dz = p.z - pz, d2 = dx * dx + dz * dz;
    if (d2 < 14 * 14) { m.heading = Math.atan2(dz, dx); m.speed = 4.5; m.fear = 1; m.timer = 1.5; return; }
    m.fear = Math.max(0, m.fear - dt * 0.5);
    if ((m.timer -= dt) > 0) return;
    m.heading += (w.random() - 0.5) * 2.4;
    m.speed = w.random() < 0.35 ? 0 : 0.4 + w.random() * 0.9;
    m.timer = 1 + w.random() * 3;
  });
} });
ENT.addSystem({ name: 'move', stage: 'fixed', order: 2, run(w, dt) {
  const t0 = performance.now();
  w.each([C.pos, C.mind], (e, p, m) => {
    const nx = p.x + Math.cos(m.heading) * m.speed * dt, nz = p.z + Math.sin(m.heading) * m.speed * dt;
    // The voxel collision is the ground: start a little above the feet so a 0.6 m step is found.
    let g = col.groundY(nx, nz, p.y + 1.2);
    if (g === null) {
      // Solid 1.2 m above the feet ahead: a wall, the side of a pit or a build. Turn away, unless
      // the animal itself is buried (something was built on it): then lift it onto the top.
      if (col.groundY(p.x, p.z, p.y + 1.2) !== null) { m.heading += Math.PI * (0.5 + w.random()); m.timer = 0.5; return; }
      g = col.groundY(p.x, p.z);
      if (g !== null) { p.y = g; p.vy = 0; }
      return;
    }
    if (g > p.y + 0.6) { m.heading += Math.PI * (0.5 + w.random()); m.timer = 0.5; if (p.y < F.height(p.x, p.z) - 1.5) herdStats.trapped++; return; }
    p.x = nx; p.z = nz;
    if (g < p.y - 0.05) {
      p.vy -= 9.8 * dt;
      p.y = Math.max(g, p.y + p.vy * dt);
      if (p.y === g) { if (p.vy < -5) w.emit('fell', e); p.vy = 0; }
    } else { p.y = g; p.vy = 0; }
  });
  herdStats.groundMs = performance.now() - t0;
} });
ENT.addSystem({ name: 'follow', stage: 'fixed', order: 3, run(w) {
  // Animals left far behind by the tour (or a teleport) are moved to just ahead of it.
  const [px, pz] = playerXZ();
  const [fx, fz] = forward();
  w.each([C.pos, C.mind], (_e, p, m) => {
    if ((p.x - px) ** 2 + (p.z - pz) ** 2 < 260 * 260) return;
    const a = (w.random() - 0.5) * 1.6, r = 60 + w.random() * 120;
    p.x = px + (fx * Math.cos(a) - fz * Math.sin(a)) * r; p.z = pz + (fz * Math.cos(a) + fx * Math.sin(a)) * r;
    p.y = col.groundY(p.x, p.z) ?? F.height(p.x, p.z); p.vy = 0; m.fear = 0;
    herdStats.relocated++;
  });
} });
// People and animals (slice 47): one animated crowd per half. Skeletons are data, steps are laid
// out so feet do not slide, and the whole crowd is a few draw calls. Origin's detail follows the
// governor; the baseline draws everyone in full and poses everyone every frame, the usual
// approach. Nobody is hidden at any level, and animation never changes where anyone is.
const lin = (c) => new T3.Color(c).toArray();
// The people and animals are skinned glTF models shipped with the page (THIRD_PARTY.md has their sources).
// If one is missing or broken, the procedural rig of the same kind stands in, and the menu says why.
// `?models=off` leaves them all out; `?models=broken` damages one, to see that.
async function modelBytes(name) {
  if (Q.get('models') === 'off') throw new Error('models are turned off in the address');
  const el = document.getElementById('model-' + name);
  let bytes;
  if (el) {
    const text = atob(el.textContent.trim());
    bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
    el.textContent = '';
  } else {
    const r = await fetch('../../packages/animation/models/' + name + '.glb');
    if (!r.ok) throw new Error(`the model file answered ${r.status}`);
    bytes = new Uint8Array(await r.arrayBuffer());
  }
  return Q.get('models') === 'broken' && name === 'stag' ? bytes.slice(0, bytes.length >> 1) : bytes;
}
const MODELS = { names: ['farmer', 'worker', 'ranger', 'sheep', 'cow', 'stag', 'doe'], rigs: [], loaded: 0, reasons: [], ms: 0 };
{
  const files = await Promise.all(MODELS.names.map((n) => modelBytes(n).then((bytes) => ({ bytes, why: '' }), (e) => ({ bytes: null, why: e.message }))));
  const t0 = performance.now();
  MODELS.names.forEach((n, i) => {
    const r = K.characterRig(n, files[i].bytes, K.CHARACTER_MODELS[n], files[i].why);
    MODELS.rigs.push(r.rig);
    if (r.model) MODELS.loaded++; else MODELS.reasons.push(r.reason);
  });
  MODELS.ms = +(performance.now() - t0).toFixed(1);
}
const RIG = Object.fromEntries(MODELS.names.map((n, i) => [n, i]));
/** Which of the three people someone is. */
const personRig = (i) => i % 3;
for (const side of [O, L]) side.chars = new K.CharacterView(B, side.world, MODELS.rigs, { casts: side === O, capacity: 320 });
const TYPICAL_CHARACTERS = { name: 'typical: everyone in view in full, every frame', near: 1e9, maxNear: 1e9, mid: 1e9, far: 1e9 };
L.chars.setLevel(TYPICAL_CHARACTERS);
const CAST = { herd: [], players: [], foes: [], all: [] };
const HERD_COLOR = [lin('#cfc4ae'), lin('#8a6a4a')];
const herdSeen = new Map();
ENT.addSystem({ name: 'draw', stage: 'frame', essential: true, run(w) {
  CAST.herd.length = 0;
  const k1 = w.alpha;
  w.each([C.pos, C.mind, C.kind], (e, p, m, k) => {
    let r = herdSeen.get(e);
    if (!r) herdSeen.set(e, r = { ax: p.x, ay: p.y, az: p.z, bx: p.x, by: p.y, bz: p.z, tick: w.tick, c: { id: 'h' + e, rig: RIG.sheep, x: 0, y: 0, z: 0, yaw: 0, scale: 1, color: HERD_COLOR[0], gear: 1, graze: false } });
    if (r.tick !== w.tick) {
      // Drawn between the last two logic steps (30 Hz), so it moves smoothly at any frame rate.
      r.ax = r.bx; r.ay = r.by; r.az = r.bz; r.bx = p.x; r.by = p.y; r.bz = p.z; r.tick = w.tick;
      if (Math.abs(r.bx - r.ax) + Math.abs(r.bz - r.az) > 3) { r.ax = r.bx; r.ay = r.by; r.az = r.bz; }
    }
    const c = r.c;
    c.x = r.ax + (r.bx - r.ax) * k1; c.y = r.ay + (r.by - r.ay) * k1; c.z = r.az + (r.bz - r.az) * k1;
    c.yaw = Math.atan2(-Math.cos(m.heading), -Math.sin(m.heading));
    // Sheep with a cow among them now and then; deer, every other one a stag. (Gear is the stand-ins'.)
    const n = e & 0xfffff;
    c.rig = k === 1 ? (n & 1 ? RIG.stag : RIG.doe) : n % 5 === 0 ? RIG.cow : RIG.sheep;
    c.scale = k === 1 || c.rig === RIG.cow ? 1.05 : 1; c.color = HERD_COLOR[k]; c.gear = c.rig === RIG.stag ? 2 : c.rig === RIG.sheep ? 1 : 0;
    c.graze = m.speed === 0 && m.fear === 0;
    CAST.herd.push(c);
  });
  if (herdSeen.size > CAST.herd.length) for (const e of herdSeen.keys()) if (!w.isAlive(e)) herdSeen.delete(e);
} });
ENT.addSystem({ name: 'tally', stage: 'frame', run(w) { herdStats.fell += w.read('fell').length; } });
// The herd's sounds, placed where each animal is (spatial audio, below). Presentation only: it
// uses Math.random, never the world's seeded random, so the herd's logic stays the same.
const herdBells = new Map();
ENT.addSystem({ name: 'sound', stage: 'frame', run(w, dt) {
  if (!SPA.enabled && !BENCH) return;
  const [px, pz] = playerXZ();
  w.each([C.pos, C.mind], (e, p, m) => {
    const d2 = (p.x - px) ** 2 + (p.z - pz) ** 2;
    // One animal in ten is a lead animal wearing a bell.
    if ((e & 0xfffff) % 10 === 0) {
      const id = herdBells.get(e);
      if (id) SPA.move(id, p.x, p.y + 0.9, p.z); else herdBells.set(e, SPA.loop('bell', { x: p.x, y: p.y + 0.9, z: p.z }, 0.7));
    }
    if (d2 > 70 * 70 || dt <= 0) return;
    if (m.speed > 3 && d2 < 40 * 40) { if (Math.random() < dt / 0.3) SPA.play('hoof', { x: p.x, y: p.y + 0.2, z: p.z }, 0.8); if (Math.random() < dt / 0.22) { const { x, y, z } = p; FXP.queue.push(() => FXP.hoof(x, y + 0.05, z)); } }
    else if (Math.random() < dt / 20) SPA.play('call', { x: p.x, y: p.y + 0.8, z: p.z });
  });
  for (const [e, id] of herdBells) if (!w.isAlive(e)) { SPA.remove(id); herdBells.delete(e); }
} });

// ---------- save and load (slice 38): your digs and builds, where you were, your settings ----------
// Saved under a versioned schema in two generations, so a failed or interrupted save never loses
// the last good one. The tour's own digs are not saved; what you dig and build in control is,
// and the next visit starts with it. Benchmarks save the tour's edits to memory instead, at
// every phase (to their own keys), and load each save back to check it.
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const SAVE_SCHEMA = {
  // Version 2 added the herd (slice 38 entities); version 1 saves load with a fresh herd.
  id: 'voxel-world', version: 2,
  defaults: () => ({ edits: [], at: null, lookSpeed: 1, herd: null }),
  migrate: { 1: (d) => ({ ...d, herd: null }) },
  validate: (d) => {
    if (!d || !Array.isArray(d.edits)) return 'edits are missing';
    if (d.edits.length > 20000) return `${d.edits.length} edits is more than the 20,000 a save holds`;
    if (!d.edits.every((e) => e && finite(e.x) && finite(e.y) && finite(e.z) && finite(e.r) && e.r > 0 && e.r < 50 && (e.op === 'add' || e.op === 'remove'))) return 'an edit is malformed';
    if (d.at !== null && !(d.at && finite(d.at.x) && finite(d.at.z) && finite(d.at.yaw) && finite(d.at.alt))) return 'the saved position is malformed';
    if (!(d.lookSpeed >= 0.4 && d.lookSpeed <= 2)) return 'look speed is out of range';
    // Each animal is checked again by the entity world when it loads; bad ones are refused there.
    if (d.herd !== null && !(d.herd && d.herd.format === 'origin-entities' && Array.isArray(d.herd.entities))) return 'the herd is malformed';
    if (d.herd && d.herd.entities.length > 1000) return 'the herd is too large';
    return null;
  },
};
const SAVE_BACKEND = (() => { try { localStorage.setItem('origin.voxel.probe', '1'); localStorage.removeItem('origin.voxel.probe'); return localStorage; } catch { return null; } })();
// Benchmarks write real localStorage under their own prefix, cleared first, so each visit
// measures the same work and never touches a player's save.
const SAVE_PREFIX = BENCH ? 'origin.bench' : 'origin.voxel';
if (BENCH && SAVE_BACKEND) for (const k of Object.keys(localStorage)) if (k.startsWith(SAVE_PREFIX + '.')) localStorage.removeItem(k);
const playerEdits = [];
const editOf = (e) => ({ x: +e.x.toFixed(3), y: +e.y.toFixed(3), z: +e.z.toFixed(3), r: e.r, op: e.op });
const SAVE = SAVE_BACKEND ? new K.SaveService(new K.SaveStore(SAVE_SCHEMA, SAVE_BACKEND, { prefix: SAVE_PREFIX }), () => BENCH
  ? { edits: O.vox.edits.map(editOf), at: null, lookSpeed: 1, herd: ENT.snapshot() }
  : { edits: playerEdits, at: whereYouAre(), lookSpeed: drive.lookSpeed, herd: ENT.snapshot() }, { intervalMs: 20000 }) : null;
// Where you were the last time you had control (the tour's position is not yours to keep).
let lastAt = null;
function whereYouAre() {
  if (drive.on) lastAt = { x: +tour.x.toFixed(2), z: +tour.z.toFixed(2), yaw: +tour.yaw.toFixed(4), alt: +tour.alt.toFixed(2) };
  return lastAt;
}
let saveNote = SAVE ? '' : 'Saving is not available in this browser (storage is off), so nothing is kept between visits.';
let resumeAt = null, loadWarn = false, herdNote = '';
if (SAVE && !BENCH) {
  await SAVE.initialize();
  const l = SAVE.last;
  for (const e of l.data.edits) { O.vox.edit(e); L.vox.edit(e); playerEdits.push(e); }
  if (l.data.herd) {
    const r = ENT.restore(l.data.herd);
    if (!r.ok) herdNote = `Herd: ${r.reason} ${r.refused.slice(0, 3).map((x) => x.reason).join('; ')}`;
  }
  if (l.data.edits.length) col = new K.VoxelCollision(F, O.vox.edits);
  resumeAt = l.data.at; lastAt = l.data.at;
  const n = l.data.edits.length;
  saveNote = l.source === 'defaults' && l.ok ? 'Nothing saved yet: dig or build in control and it is kept.'
    : l.source === 'save' ? `Your world was loaded: ${n} dig${n === 1 ? '' : 's'} and builds.${l.migrated ? ` ${l.reason}` : ''}`
    : l.reason;
  loadWarn = l.source !== 'save' && !(l.source === 'defaults' && l.ok);
  if (herdNote) { saveNote += ` ${herdNote}`; loadWarn = true; }
}
// A saved herd carries on where it was; otherwise a new one starts at the tour's start.
if (ENT.size === 0) herdAround(START.x, START.z, HERD);

// ---------- camera, layout, probe ----------
const camera = new T3.PerspectiveCamera(62, 1, 0.3, 5200);
const probe = new K.CoverageProbe(B, { width: 96, maxDistance: 1500, expectAsync: (cam, w, r, md) => POOL.expectMask(SPEC, cam, w, r, md, O.vox.edits) });
let W = 0, Hh = 0, split = 'x';
function layout() {
  W = innerWidth; Hh = innerHeight; B.setSize(W, Hh); split = W >= Hh * 1.05 ? 'x' : 'y';
  const hl = $('hl').style, hr = $('hr').style, dv = $('divider').style, st = $('stamp').style;
  if (split === 'x') {
    Object.assign(hl, { left: '0', top: '0', width: W / 2 + 'px' }); Object.assign(hr, { left: W / 2 + 'px', top: '0', width: W / 2 + 'px' });
    Object.assign(dv, { left: W / 2 - 1 + 'px', top: '0', width: '2px', height: Hh + 'px' }); camera.aspect = W / 2 / Hh;
  } else {
    Object.assign(hl, { left: '0', top: '0', width: W + 'px' }); Object.assign(hr, { left: '0', top: Hh / 2 + 'px', width: W + 'px' });
    Object.assign(dv, { left: '0', top: Hh / 2 - 1 + 'px', width: W + 'px', height: '2px' }); camera.aspect = W / (Hh / 2);
  }
  Object.assign(st, { left: '0', width: W + 'px', top: Hh * 0.4 + 'px' });
  camera.updateProjectionMatrix(); probe.resize(camera.aspect); SHADOW?.updateFrustums();
}
addEventListener('resize', layout);
layout();

let clock = 0; // simulated ms
let applied = -1;
function applyLevel(level) {
  if (level === applied) return;
  applied = level;
  const d = LADDER[level];
  B.renderer.setPixelRatio(BASE_PR * d.scale);
  B.setSize(W, Hh);
  O.vox.minLevel = d.min;
  // Slice 47: effects follow the governor in the same masked frame, with its reason.
  // (Calibration runs before the governor exists; effects are set up after it.)
  if (VQ) { const last = G.masker.log.at(-1); VQ.follow(level, clock, last?.reason ?? 'Starting level.', last?.maskedBy); }
}

// ---------- streaming, shared by loading and play ----------
let pendingHandler = 0, lastHandler = 0, lastSync = 0, lastUploads = 0;
function stream(x, y, z, ms, inflight, originMs = ms) {
  const t0 = performance.now();
  O.vox.protect = [{ x, z, r: 24 }];
  O.vox.update(x, y, z, { ms: originMs, maxInFlight: inflight });
  O.ladder.update(x, z, { maxVertices: 4096 });
  const s0 = performance.now();
  O.ladderView.sync(); O.view.sync();
  lastSync = performance.now() - s0;
  O.hole.setHole(O.vox.coverSquare());
  const t1 = performance.now();
  PROF.lap(P_.ground);
  L.vox.update(x, y, z, { ms, maxInFlight: inflight });
  L.view.sync();
  const t2 = performance.now();
  PROF.lap(P_['baseline half']);
  if (PLANTS) streamPlants(x, z, tour.yaw, tour.speed);
  PROF.lap(P_.trees);
  const t3 = performance.now();
  TEXPOOL.tick(); SURFACES.update(!VQ); CACHE.tick();
  const texMs = performance.now() - t3;
  PROF.lap(P_['textures and cache']);
  if (BENCH && VQ) rec.surfMs.push(+texMs.toFixed(3));
  POOL.tick();
  pendingHandler += POOL.stats.handlerMs - lastHandler; lastHandler = POOL.stats.handlerMs;
  O.streamMs = t1 - t0 + texMs; L.streamMs = t2 - t1;
}

// ---------- 24.1: residency and hidden calibration while the loading screen is up ----------
const gy0 = col.groundY(START.x, START.z) ?? F.height(START.x, START.z);
const POSES = [
  { look: [START.x + 40, gy0 + 1.8, START.z - 40], at: [START.x, gy0 + 1.8, START.z] },
  { look: [START.x - 60, gy0 - 8, START.z - 20], at: [START.x, gy0 + 1.8, START.z] },
  { look: [START.x, gy0 + 20, START.z - 400], at: [START.x, gy0 + 60, START.z] },
];
function syncFrame() {
  // Waiting on one pixel makes the frame's GPU work finish inside the measurement.
  if (gl) { const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
}
const cal = new K.Calibrator({
  length: LADDER.length, start: START_PROFILE.level, targetMs: 16.7, frames: 3,
  probes: POSES.map((p) => (level) => {
    applyLevel(level);
    camera.position.set(...p.at); camera.lookAt(...p.look);
    const t0 = performance.now();
    B.render(O.world, camera);
    syncFrame();
    return performance.now() - t0;
  }),
});
const loadT0 = performance.now();
let residentMs = null;
// The likely size is made while the ground loads.
{ const e = K.SURFACE_LEVELS[Math.min(START_PROFILE.level, K.SURFACE_LEVELS.length - 1)]; SURFACES.setLevel(e); }
await new Promise((resolve) => {
  let calibrating = false;
  const tick = () => {
    stream(START.x, gy0 + 1.8, START.z, 8, 12);
    const resident = O.vox.coverSquare() && O.vox.stats.uncovered === 0 && O.vox.stats.ready >= O.vox.stats.desired * 0.9;
    if (resident && residentMs === null) residentMs = Math.round(performance.now() - loadT0);
    if (!calibrating && (resident || performance.now() - loadT0 > 20000)) calibrating = true;
    if (calibrating && cal.step()) return resolve();
    const done = calibrating ? cal.frames / (POSES.length * 4 * 2) : Math.min(0.5, O.vox.stats.ready / Math.max(1, O.vox.stats.desired) / 2);
    $('calbar').firstChild.style.width = Math.min(100, done * 100) + '%';
    note(calibrating ? `Measuring this ${CLASS} device… (level ${applied + 1})` : `Building the start area… ${O.vox.stats.ready}/${O.vox.stats.desired} chunks`);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const CAL = { ...cal.result(), residentMs, loadMs: Math.round(performance.now() - loadT0), start: START_PROFILE };
note(`${CAL.reason} Start: ${START_PROFILE.reason}`);
$('calbar').firstChild.style.width = '100%';
// Worker results integrated while loading belong to loading, not to the first played frame.
pendingHandler = 0; lastUploads = O.view.uploads;

// ---------- the governor: the only "settings" there are ----------
const G = new K.ZeroSettings({ length: LADDER.length, start: CAL.level, zones: ZM, thermal: new K.ThermalEstimator(0.25, 8000) });
G.masker.set(CAL.level, 0, `Calibrated during loading: ${CAL.reason}`);

// ---------- slice 47: the look, as optional detail under the governor ----------
// Origin's half gets the effects; the baseline half keeps plain lighting, side by side.
// Shadows only darken lit pixels: ground, digs and collision are the same at every level.
SHADOW = new K.SunShadows(B, O.world, camera, { casts: (o) => o.parent === O.view.group || !!o.userData.casts });
O.view.castShadow = O.view.receiveShadow = false;
// Post-processing: one shader family, a set of switches per level (bloom, AO, distant blur, haze),
// tone mapping and grading. "off" draws Origin's half straight to the screen like the baseline.
POST = new K.PostStack(B);
// Water is world content: both halves draw the same lakes, flooded from the ground's own
// valleys, with a cascade down the steepest bank of each. Origin's look scales with the
// governor; the baseline keeps the cheapest water. Water never changes movement or digs.
// The valley stops at −24 m: at −20 m it spilled into the hollow the teleport lands in, and
// the combat after it was fought on a lakebed under 8 m of water.
const waterT0 = performance.now();
WATER = new K.WaterMap(F.height, { cell: 8, extent: [-2400, -2400, 2400, 2400], bodies: [
  { name: 'Long valley lake', level: -24, at: [-700, -300], cascade: 40 },
  { name: 'East basin', level: -18, at: [500, 600], cascade: 40 },
] });
const waterBuildMs = +(performance.now() - waterT0).toFixed(1);

// Trees, bushes and ferns: world-anchored cells from one forest density field, as instanced
// models near the player; beyond them Origin draws the same forest as a canopy shell through a
// second horizon ladder. The baseline draws the same models to a fixed 180 m and nothing beyond,
// the usual approach. Nothing grows in the lakes or their shores, or on dug ground; plants never
// collide. Digs regrow the cells they touch.
const FOREST = { seed: 7 };
const wetBank = (x, z) => WATER.levelAt(x, z) !== null || WATER.levelAt(x + 6, z) !== null || WATER.levelAt(x - 6, z) !== null || WATER.levelAt(x, z + 6) !== null || WATER.levelAt(x, z - 6) !== null;
plantGround = K.editedHeight(F, O.vox.edits); plantEdits = O.vox.edits.length;
// Origin's trees are attached by the host (slice 53), as a game with its own renderer attaches them:
// it gets this page's renderer and scene and draws in groups of its own. Their cells are made in the
// workers (slice 54); lakes and digs, which only this page knows, are applied as they arrive.
const HOST = await K.OriginHost.adopt({
  THREE: T3, renderer: B.renderer, scene: O.world.scene, camera, surface: SURFACE, pool: POOL, budgetMs: 0.8,
  quality: ['high', 'medium', 'low', 'essential'], lights: { sun: O.world.sunLight, sky: O.world.hemiLight },
  systems: {
    plants: { forest: FOREST, ground: (x, z) => plantGround(x, z), exclude: wetBank, radius: 320 },
    canopy: { forest: FOREST, exclude: wetBank },
  },
});
const plantSystem = HOST.system('plants');
PLANTS = plantSystem.field; O.plants = plantSystem.view;
const plantBuilder = PLANTS.builder;
/** Every plant cell in range, at once and on this thread: behind the loading screen, and in measurements. */
const fillPlants = (x, z) => { const b = PLANTS.builder; PLANTS.builder = undefined; PLANTS.update(x, z, {}); PLANTS.builder = b; };
applyExec();
L.plants = new K.PlantView(B, L.world, PLANTS);
const TYPICAL_PLANTS = { name: 'typical: models to 180 m, nothing beyond', trees: 180, bushes: 80, ferns: 40, detail: 60 };
L.plants.setLevel(TYPICAL_PLANTS);
const VPROBE = new K.VegetationProbe(B, 320, 180), VEG_MAX = 2400, VEG_BANDS = [0, 60, 120, 180, 240, 320, 450, 650, 900, 1300, 2000];
O.canopyLadder = HOST.system('canopy').ladder;
O.canopy = HOST.system('canopy').view;
function streamPlants(x, z, heading = 0, speed = 0) {
  const t0 = performance.now();
  // A dig regrows the cells it touched; the ground plants stand on follows the digs.
  const edits = O.vox.edits;
  if (edits.length !== plantEdits) {
    if (edits.length < plantEdits) for (const c of PLANTS.cells.values()) PLANTS.invalidate((c.cx + 0.5) * PLANTS.cellSize, (c.cz + 0.5) * PLANTS.cellSize, 1);
    else for (let i = plantEdits; i < edits.length; i++) {
      PLANTS.invalidate(edits[i].x, edits[i].z, edits[i].r + 2);
      O.weather?.invalidate(edits[i].x, edits[i].z, edits[i].r + 1); L.weather?.invalidate(edits[i].x, edits[i].z, edits[i].r + 1);
    }
    plantGround = K.editedHeight(F, edits); plantEdits = edits.length;
  }
  HOST.frame(1000 / 60, { position: { x, z }, heading, speed });
  L.plants.sync(x, z);
  if (BENCH) (fx.plantMs ??= []).push(+(performance.now() - t0).toFixed(3));
}
// Flash floods: when it pours, water gathers in the ground's own hollows, up to 1.2 m deep (a player
// wades, and never swims), and drains after. A surface over the ground, like the lakes.
const floodT0 = performance.now();
const FLOODS = new K.FloodMap(F.height, { cell: 8, extent: [-2400, -2400, 2400, 2400], exclude: (x, z) => WATER.levelAt(x, z) !== null });
const floodMesh = FLOODS.mesh(), floodBuildMs = +(performance.now() - floodT0).toFixed(1);
O.water = new K.WaterView(B, O.world, WATER, { nearDetail: () => [O.view.group, O.world.grass, O.plants.group, O.chars.group], floods: floodMesh });
L.water = new K.WaterView(B, L.world, WATER, { floods: floodMesh });
L.water.setLevel(K.WATER_LEVELS[K.WATER_LEVELS.length - 1]);
// Weather: a cycle of two laps of the tour, the same on both halves (it is the world's, like the time
// of day). On the first lap rain builds while digging, a thunderstorm is over the fight and
// floods the hollows, the ground dries during the flight, and fog lies over Together. The second lap is
// cold: a downpour on the walk, hail while digging and galloping, sleet, a blizzard over the fight, snow on
// the ground for the landing, and drizzle that melts it. Origin's rain and wet ground follow the device; the baseline
// draws the cheapest level. Rain lands on the edited ground or the lakes, so caves stay dry.
const LAP_S = 83;
const WX = { cycle: new K.WeatherCycle([{ kind: 'rain', from: 13, to: 50, fade: 6 }, { kind: 'storm', from: 29, to: 48, fade: 5 }, { kind: 'fog', from: 62, to: 80, fade: 5 },
  { kind: 'downpour', from: LAP_S + 1, to: LAP_S + 17, fade: 4 }, { kind: 'hail', from: LAP_S + 15, to: LAP_S + 28, fade: 4 }, { kind: 'sleet', from: LAP_S + 25, to: LAP_S + 36, fade: 4 },
  { kind: 'snow', from: LAP_S + 32, to: LAP_S + 57, fade: 5 }, { kind: 'blizzard', from: LAP_S + 35, to: LAP_S + 50, fade: 4 }, { kind: 'drizzle', from: LAP_S + 54, to: LAP_S + 65, fade: 4 }], 2 * LAP_S), fixed: null, now: null, look: null,
  // ?weather=cold starts on the second lap's weather (the benchmark plays one lap).
  from: Q.get('weather') === 'cold' ? LAP_S : 0 };
const CLEAR_FOG = { fogNear: 260, fogFar: 2400 };
const floodAt = (x, z) => FLOODS.levelAt(x, z, WX.now?.flood ?? 0);
const waterTop = (x, z) => Math.max(WATER.levelAt(x, z) ?? -Infinity, floodAt(x, z) ?? -Infinity);
const rainSurface = (x, z) => Math.max(plantGround(x, z), waterTop(x, z));
// Particles (slice 47): dirt and dust from digs, dust under hooves, spray where cascades land, sparks in
// the fight, falling leaves, and camp fires. Origin's are placed by the GPU from a birth record and follow
// the governor. The baseline gets the same events at full amount, worked out by the processor and uploaded
// whole every frame as plain points, the usual approach. Presentation only: nothing here moves anyone.
O.parts = new K.ParticleView(B, O.world, K.PARTICLE_LEVELS[0]);
L.parts = new K.ParticleView(B, L.world, K.PARTICLE_LEVELS[0], { plain: true });
const PARTS = [O.parts, L.parts];
const FXP = {
  queue: [],
  opts: (more) => ({ wind: WX.now?.wind, ground: rainSurface, ...more }),
  burst(name, x, y, z, more) { const o = FXP.opts(more); for (const p of PARTS) p.field.burst(name, x, y, z, o); },
  stream(id, name, x, y, z, rate, dt, more) { const o = FXP.opts(more); for (const p of PARTS) p.field.stream(id, name, x, y, z, rate, dt, o); },
  // What the ground throws up depends on what lies on it: water, snow, wet earth or dry.
  surface: (x, y, z) => (waterTop(x, z) > y - 0.2 ? 'water' : (WX.now?.cover ?? 0) > 0.3 ? 'snow' : (WX.now?.wet ?? 0) > 0.35 ? 'wet' : 'dry'),
  dig(e, mine) {
    const on = FXP.surface(e.x, e.y, e.z), y = e.y + (e.op === 'add' ? 0 : 0.15), size = Math.min(1.4, e.r / 2), important = mine;
    if (on === 'water') return FXP.burst('splash', e.x, y, e.z, { important, amount: 1.4 });
    if (e.op !== 'add') FXP.burst('dirt', e.x, y, e.z, { important, amount: size });
    if (on === 'snow') FXP.burst('snow puff', e.x, y, e.z, { amount: size, scale: size });
    else if (on === 'dry') FXP.burst('dust', e.x, y, e.z, { amount: size, scale: size });
  },
  hoof(x, y, z) {
    const on = FXP.surface(x, y, z);
    if (on === 'water') FXP.burst('splash', x, y, z, { amount: 0.3 });
    else if (on === 'snow') FXP.burst('snow puff', x, y, z, { amount: 0.35, scale: 0.6 });
    else if (on === 'dry') FXP.burst('hoof dust', x, y, z);
  },
};
// Camp fires: one by the start, one where players gather (placed when Together begins). Rain beats the
// flames down and thickens the smoke.
const FIRES = [];
const LOG_MATERIAL = [SURFACES.material({ only: 'bark', color: '#43301f' }), new T3.MeshLambertMaterial({ color: '#43301f' })];
const LOG = new T3.CylinderGeometry(0.06, 0.075, 0.75, 7);
function campFire(i, x, z) {
  let f = FIRES[i];
  if (!f) {
    f = FIRES[i] = { x, z, y: 0, logs: [O, L].map((side) => {
      const g = new T3.Group();
      for (let k = 0; k < 5; k++) {
        const m = new T3.Mesh(LOG, LOG_MATERIAL[side === O ? 0 : 1]);
        const a = (k / 5) * Math.PI * 2;
        m.position.set(Math.cos(a) * 0.26, 0.13, Math.sin(a) * 0.26); m.rotation.set(Math.sin(a) * -1.2, 0, Math.cos(a) * 1.2);
        m.userData.casts = side === O; g.add(m);
      }
      side.world.scene.add(g); return g;
    }) };
  }
  f.x = x; f.z = z;
}
campFire(0, START.x - 5, START.z - 11);
campFire(1, START.x + 22, START.z - 48);
// Moving lights (slice 47): the fires, lantern posts round both camps, a lantern in every player's hand, and
// a spell and sparks in the fight. Lanterns are lit as the light goes. Both halves get the same lights; Origin's
// half draws up to the level's cap, some with shadows, the baseline the usual four most important.
const POSTS = { n: 18, at: [], meshes: [], lamp: [], hands: [] };
{
  const pole = new T3.CylinderGeometry(0.035, 0.05, 1.9, 6).translate(0, 0.95, 0), lamp = new T3.CylinderGeometry(0.09, 0.11, 0.24, 6).translate(0, 2.02, 0);
  for (const side of [O, L]) {
    const p = new T3.InstancedMesh(pole, new T3.MeshLambertMaterial({ color: '#3a2c20' }), POSTS.n), q = new T3.InstancedMesh(lamp, new T3.MeshBasicMaterial(), POSTS.n);
    for (const m of [p, q]) { m.frustumCulled = false; side.world.scene.add(m); POSTS.meshes.push(m); }
    p.userData.casts = side === O; POSTS.lamp.push(q.material);
    const h = new T3.InstancedMesh(new T3.CylinderGeometry(0.06, 0.075, 0.16, 6), q.material, 32);
    h.frustumCulled = false; h.count = 0; side.world.scene.add(h); POSTS.hands.push(h);
  }
}
function placePosts(from, n, x, z, r0, at = START) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + from, r = r0 * (0.75 + 0.5 * ((i * 7 + from) % 5) / 4);
    let px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
    // Never right in front of where the player stands.
    const dx = px - at.x, dz = pz - at.z, d = Math.hypot(dx, dz) || 1;
    if (d < 6) { px = at.x + (dx / d) * 6; pz = at.z + (dz / d) * 6; }
    POSTS.at[from + i] = [px, pz];
  }
  movePosts();
}
function movePosts() {
  const m = new T3.Matrix4();
  POSTS.at.forEach(([x, z], i) => { m.makeTranslation(x, plantGround(x, z), z); for (const q of POSTS.meshes) q.setMatrixAt(i, m); });
  for (const q of POSTS.meshes) q.instanceMatrix.needsUpdate = true;
  POSTS.edits = O.vox.edits.length;
}
placePosts(0, 8, START.x, START.z - 8, 13);
placePosts(8, 10, START.x + 22, START.z - 48, 12);
const ORB = { on: false, from: null, to: null, t: 0, next: 1.2, meshes: [O, L].map((side) => { const m = new T3.Mesh(new T3.SphereGeometry(0.13, 10, 8), new T3.MeshBasicMaterial({ color: new T3.Color(1.6, 3, 8) })); m.visible = false; side.world.scene.add(m); return m; }) };
O.lights = new K.LightView(B, O.world, K.LIGHT_LEVELS[0]);
L.lights = new K.LightView(B, L.world, K.LIGHT_LEVELS[0], { few: true });
const LIGHTS = {
  views: [O.lights, L.lights],
  set(...a) { for (const v of LIGHTS.views) v.field.set(...a); },
  flash(...a) { for (const v of LIGHTS.views) v.field.flash(...a); },
  /** How far the day has gone: 0 in daylight, 1 at night. */
  dusk: () => Math.max(0, Math.min(1, (12 - skyNow.elevation) / 12 + 0.25 * (skyNow.cloud ?? 0))),
};
const HAND = new T3.Matrix4();
function drawLights(dt) {
  const now = clock / 1000, rain = WX.now?.rain ?? 0, dusk = LIGHTS.dusk();
  if (POSTS.edits !== O.vox.edits.length) movePosts();
  FIRES.forEach((f, i) => { if (waterTop(f.x, f.z) <= f.y + 0.1) LIGHTS.set('fire' + i, 'camp fire', f.x, f.y + 0.95, f.z, (1 - 0.55 * rain) * (0.3 + 0.7 * dusk)); });
  for (const m of POSTS.lamp) m.color.setRGB(0.12 + 5 * dusk, 0.1 + 2.9 * dusk, 0.08 + 1.1 * dusk);
  let held = 0;
  if (dusk > 0) {
    POSTS.at.forEach(([x, z], i) => LIGHTS.set('post' + i, 'lantern', x, plantGround(x, z) + 2.02, z, dusk));
    for (const c of CAST.players) {
      const sin = Math.sin(c.yaw), cos = Math.cos(c.yaw), x = c.x - sin * 0.35 - cos * 0.42, y = c.y + 0.95, z = c.z - cos * 0.35 + sin * 0.42;
      LIGHTS.set('hand' + c.id, 'carried lantern', x, y, z, dusk, c.protect);
      // Someone walking through you would put their lantern in your eye: it still shines, unseen.
      if (held < 32 && Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z) > 1.3) { HAND.makeTranslation(x, y, z); for (const h of POSTS.hands) h.setMatrixAt(held, HAND); held++; }
    }
  }
  for (const h of POSTS.hands) { h.count = held; h.instanceMatrix.needsUpdate = held > 0; }
  // The fight's caster: a slow bolt that lights what it passes and bursts where it lands.
  const caster = CAST.foes[0], mark = CAST.foes[2];
  if (!caster) { ORB.on = false; ORB.next = now + 1; }
  else if (!ORB.on && now >= ORB.next) { ORB.on = true; ORB.t = 0; ORB.from = [caster.x, caster.y + 1.7, caster.z]; ORB.to = [mark.x, mark.y + 0.4, mark.z]; }
  if (ORB.on) {
    ORB.t += dt / 1.1;
    const k = Math.min(1, ORB.t), p = ORB.from.map((v, a) => v + (ORB.to[a] - v) * k); p[1] += Math.sin(k * Math.PI) * 1.1;
    for (const m of ORB.meshes) m.position.set(...p);
    LIGHTS.set('orb', 'spell', ...p, 1, true);
    if (k >= 1) { ORB.on = false; ORB.next = now + 1.3; LIGHTS.flash('spell burst', p[0], p[1] + 0.5, p[2]); FXP.burst('spark', p[0], p[1], p[2], { tint: [0.25, 0.6, 2.5] }); }
  }
  for (const m of ORB.meshes) m.visible = ORB.on;
  O.lights.field.night = dusk;
  const t0 = performance.now(); O.lights.update(now, dt, camera);
  const t1 = performance.now(); L.lights.update(now, dt, camera);
  if (BENCH) { rec.lightO.push(+(t1 - t0).toFixed(3)); rec.lightL.push(+(performance.now() - t1).toFixed(3)); if (frame % 12 === 0) { const s = O.lights.field.stats; rec.lightStats.push([PHASES[tour.i].name, s.shown, O.lights.field.places.filter((p) => p.row >= 0).length, s.crowded, O.lights.stats.uploadedBytes]); } }
}
const LEAF_FROM = { x: 0, z: 0, until: -1 };
function drawParticles(dt) {
  const t0 = performance.now(), c = camera.position, now = clock / 1000;
  for (const p of PARTS) p.field.advance(now, c.x, c.y, c.z);
  // Everything asked for since the last frame, in order.
  for (const run of FXP.queue.splice(0)) run();
  if (dt > 0) {
    const rain = WX.now?.rain ?? 0;
    FIRES.forEach((f, i) => {
      f.y = plantGround(f.x, f.z);
      for (const g of f.logs) g.position.set(f.x, f.y, f.z);
      if (waterTop(f.x, f.z) > f.y + 0.1) return; // drowned
      FXP.stream('flame' + i, 'flame', f.x, f.y + 0.25, f.z, 80 * (1 - 0.7 * rain), dt);
      FXP.stream('ember' + i, 'ember', f.x, f.y + 0.4, f.z, 14 * (1 - rain), dt);
      FXP.stream('smoke' + i, 'smoke', f.x, f.y + 0.9, f.z, 9 + 8 * rain, dt);
    });
    WATER.cascades.forEach((w, i) => { const p = w.points[w.points.length - 1]; FXP.stream('mist' + i, 'mist', p[0], p[1] + 0.3, p[2], 26, dt, { scale: 1.2 }); });
    // Leaves come down near trees, more in a wind.
    if (tour.alt < 20) {
      if (now > LEAF_FROM.until) {
        LEAF_FROM.until = now + 0.5;
        const a = Math.random() * Math.PI * 2, d = 5 + Math.random() * 22, x = c.x + Math.cos(a) * d, z = c.z + Math.sin(a) * d;
        if (!wetBank(x, z) && K.forestDensity(x, z, F.height(x, z), FOREST) > 0.25) FXP.burst('leaf', x, plantGround(x, z) + 5, z, { amount: 2 + Math.hypot(...(WX.now?.wind ?? [0, 0])) * 0.6 });
      }
    }
  }
  const t1 = performance.now();
  const hpx = (split === 'x' ? Hh : Hh / 2) * (B.renderer.getPixelRatio?.() ?? 1), foe = CAST.foes[1];
  for (const p of PARTS) p.protect(foe ? [foe.x, foe.y + 1, foe.z] : null);
  const t2 = performance.now(); O.parts.update(camera, skyNow, hpx);
  const t3 = performance.now(); L.parts.update(camera, skyNow, hpx);
  if (BENCH) { rec.partEvents.push(+(t1 - t0).toFixed(3)); rec.partO.push(+(t3 - t2).toFixed(3)); rec.partL.push(+(performance.now() - t3).toFixed(3)); if (frame % 12 === 0) rec.partStats.push([PHASES[tour.i].name, O.parts.stats.drawn, L.parts.stats.drawn, O.parts.stats.uploadedBytes, L.parts.stats.uploadedBytes]); }
}
// What is underfoot, for footstep sounds: shallow water, lying snow, or the ground itself. Feet
// under cover (a cave, a dug room) are on bare ground.
function underfoot(dry) {
  const feet = camera.position.y - tour.alt;
  if (waterTop(tour.x, tour.z) > feet + 0.03) return 'water';
  return (WX.now?.cover ?? 0) > 0.3 && feet > plantGround(tour.x, tour.z) - 0.6 ? 'snow' : dry;
}
const within = (o, g) => { for (let p = o; p; p = p.parent) if (p === g) return true; return false; };
const wetKind = (side) => (o) => (within(o, side.world.ground) || within(o, side.view.group) ? 'ground' : within(o, side.plants.group) || (side.canopy && within(o, side.canopy.group)) ? 'foliage' : null);
O.weather = new K.WeatherView(B, O.world, { surface: rainSurface, wet: wetKind(O) });
L.weather = new K.WeatherView(B, L.world, { surface: rainSurface, wet: wetKind(L) });
L.weather.setLevel(K.WEATHER_LEVELS[K.WEATHER_LEVELS.length - 1]);
VQ = new K.VisualQuality([
  { id: 'shadows', label: 'Shadows', levels: K.SHADOW_LEVELS, byGovernor: [0, 1, 2, 3, 4] },
  { id: 'post', label: 'Post-processing', levels: K.POST_LEVELS, byGovernor: [0, 1, 2, 3, 4] },
  { id: 'water', label: 'Water', levels: K.WATER_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
  { id: 'plants', label: 'Trees', levels: K.PLANT_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
  { id: 'weather', label: 'Weather', levels: K.WEATHER_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
  { id: 'characters', label: 'Characters', levels: K.CHARACTER_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
  { id: 'particles', label: 'Particles', levels: K.PARTICLE_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
  { id: 'lights', label: 'Moving lights', levels: K.LIGHT_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
  { id: 'materials', label: 'Materials', levels: K.SURFACE_LEVELS, byGovernor: [0, 1, 2, 3, 3] },
], CAL.level);
const fx = { rebuilt: [], gpu: { origin: [], baseline: [] }, waterBuildMs };
function applyShadows() {
  const lv = VQ.setting('shadows');
  const t0 = performance.now();
  const n = SHADOW.setLevel(lv);
  O.view.castShadow = O.view.receiveShadow = lv.cascades > 0;
  fx.rebuilt.push({ t: Math.round(clock), level: VQ.level('shadows'), materials: n, ms: +(performance.now() - t0).toFixed(2) });
}
function applyPost() { POST.setLevel(VQ.setting('post')); }
function applyWater() { O.water.setLevel(VQ.setting('water')); }
function applyPlants() { O.plants.setLevel(VQ.setting('plants')); }
function applyParticles() { O.parts.setLevel(VQ.setting('particles')); }
function applyLights() { O.lights.setLevel(VQ.setting('lights')); }
function applyMaterials() { SURFACES.setLevel(VQ.setting('materials')); }
function applyCharacters() { O.chars.setLevel(VQ.setting('characters')); }
function applyWeather() { O.weather.setLevel(VQ.setting('weather')); }
VQ.onChange = (c) => { if (c.effect === 'shadows') applyShadows(); else if (c.effect === 'post') applyPost(); else if (c.effect === 'water') applyWater(); else if (c.effect === 'plants') applyPlants(); else if (c.effect === 'weather') applyWeather(); else if (c.effect === 'characters') applyCharacters(); else if (c.effect === 'particles') applyParticles(); else if (c.effect === 'materials') applyMaterials(); else if (c.effect === 'lights') applyLights(); };
applyShadows(); applyPost(); applyWater(); applyPlants(); applyWeather(); applyCharacters(); applyParticles(); applyMaterials(); applyLights();
// No frame of play without a texture: wait for the set (or the reason there is none).
{ const t0 = performance.now(); while (!SURFACES.settled && performance.now() - t0 < 8000) { TEXPOOL.tick(); CACHE.tick(); SURFACES.update(true); await new Promise((r) => setTimeout(r, 4)); } fx.surfaceWaitMs = +(performance.now() - t0).toFixed(1); }
// The start area's plants are made while the loading screen is still up.
{ const t0 = performance.now(); fillPlants(START.x, START.z); streamPlants(START.x, START.z); fx.plantFillMs = +(performance.now() - t0).toFixed(1); }
// Time of day: a day passes in under five minutes. One lap of the tour runs from 13:00
// through golden hour into dusk. Both halves share the sky (it is the world's light, not an effect).
const SKY = { turn: -0.68, startHour: 13, secondsPerHour: 12, fixed: null };
let skyNow = K.skyAt(SKY.startHour, { azimuth: SKY.turn });
function updateSky(force) {
  const hour = SKY.fixed ?? SKY.startHour + clock / 1000 / SKY.secondsPerHour;
  // The sky under the weather: lights, fog, water and haze all take it from here.
  const wx = WX.now = WX.fixed ? K.steadyWeather(WX.fixed, clock / 1000) : WX.cycle.at(WX.from + clock / 1000);
  WX.look = K.weatherLook(wx, CLEAR_FOG);
  skyNow = K.overcast(K.skyAt(hour, { azimuth: SKY.turn }), wx, WX.look);
  if (force || frame % 6 === 0) { for (const side of [O, L]) { K.applySky(B, side.world, skyNow); side.water.setSky(skyNow); } POST.setSky(skyNow); }
  // Under a lake the fog closes in, on both halves (applySky has just reset the fog colour).
  const wet = WATER.underwater(camera.position.x, camera.position.y, camera.position.z);
  const hpx = (split === 'x' ? Hh : Hh / 2) * (B.renderer.getPixelRatio?.() ?? 1);
  O.weather.update(camera, wx, WX.look, skyNow, clock / 1000, hpx, wet);
  L.weather.update(camera, wx, WX.look, skyNow, clock / 1000, hpx, wet);
  const fl0 = performance.now(); const moved = O.water.flood(wx.flood); L.water.flood(wx.flood);
  if (BENCH && moved) fx.floodMs = Math.max(fx.floodMs ?? 0, performance.now() - fl0);
  O.water.underwater(wet); L.water.underwater(wet);
  if (wet && !force) { fx.wetFrames = (fx.wetFrames ?? 0) + 1; const ph = PHASES[tour.i].name; (fx.wetPhases ??= {})[ph] = (fx.wetPhases[ph] ?? 0) + 1; }
  SHADOW.update();
}
const GPU = new K.GpuTimer(B.backend === 'webgl2' ? B.renderer.getContext() : null);
// Warm the look while the loading screen is up: the scene's materials compile separately for the
// post target and for the screen, so every governor level's pair of shadow and post levels is
// drawn once here. Otherwise the first move to a level compiles in the middle of play.
{
  const rect = split === 'x' ? [W / 2, 0, W / 2, Hh] : [0, 0, W, Hh / 2];
  const at = (id, g) => { const e = VQ.effects.get(id); return e.levels[e.byGovernor[Math.min(g, e.byGovernor.length - 1)]]; };
  camera.position.set(...POSES[0].at); camera.lookAt(...POSES[0].look);
  fx.warm = [];
  // The fires may be out of view here: draw them anyway, so their bark compiles now and not when first seen.
  const logs = FIRES.flatMap((f) => f.logs.flatMap((g) => g.children));
  for (const m of logs) m.frustumCulled = false;
  for (const m of ORB.meshes) { m.visible = true; m.frustumCulled = false; }
  O.plants.warm(true); L.plants.warm(true); O.chars.warm(true); L.chars.warm(true); O.parts.warm(true); L.parts.warm(true);
  O.weather.warm(true); L.weather.warm(true); O.water.warm(true); L.water.warm(true); updateSky(true);
  B.render(L.world, camera, split === 'x' ? [0, 0, W / 2, Hh] : [0, Hh / 2, W, Hh / 2]);
  for (let g = 0; g < LADDER.length; g++) {
    const t0 = performance.now();
    SHADOW.setLevel(at('shadows', g)); O.view.castShadow = O.view.receiveShadow = at('shadows', g).cascades > 0;
    POST.setLevel(at('post', g)); O.water.setLevel(at('water', g)); O.plants.setLevel(at('plants', g)); O.plants.sync(START.x, START.z); O.weather.setLevel(at('weather', g)); O.lights.setLevel(at('lights', g));
    O.water.update(camera, rect, 0); POST.render(O.world, camera, rect); syncFrame();
    fx.warm.push({ level: g, ms: +(performance.now() - t0).toFixed(1) });
  }
  O.plants.warm(false); L.plants.warm(false); O.chars.warm(false); L.chars.warm(false); O.parts.warm(false); L.parts.warm(false);
  O.weather.warm(false); L.weather.warm(false); O.water.warm(false); L.water.warm(false);
  for (const m of logs) m.frustumCulled = true;
  for (const m of ORB.meshes) { m.visible = false; m.frustumCulled = true; }
  applyShadows(); applyPost(); applyWater(); applyPlants(); applyWeather(); applyCharacters(); applyParticles(); applyLights(); O.plants.sync(START.x, START.z);
}
applyLevel(G.level);

// ---------- 24.3: readiness for game events ----------
let reservedFor = null;
const WARMER = new K.SceneWarmer(B.renderer);
const GATE = new K.EventReadiness({
  prepare: (e) => O.vox.prepare(e.id, e.x, e.y, e.z),
  residency: (e) => O.vox.readiness(e.x, e.y, e.z),
  groundAt: (e) => col.groundY(e.x, e.z),
  // A little each frame: preparing the whole scene at once took 17 ms and dropped a frame.
  warmShaders: () => WARMER.step(O.world.scene, camera, 1),
  reserve: (e) => { reservedFor = e.id; },
  release: (e) => { O.vox.cancelPrepare(e.id); },
});
// On the main thread the destination is built inside the frame's streaming budget. The pacer
// grows that budget into the frame's spare time when the build would otherwise miss the
// arrival; with workers the budget does not limit the build, so it stays as it is.
const PACE = new K.PreparationPacer();
// Idle-time preparation (slice 49): while frames have time to spare and the ground here is
// finished, the ground the traveler is heading for is built ahead. ?idle=off turns it off.
const IDLE = new K.IdlePreparation({ prepare: (id, x, y, z) => O.vox.prepare(id, x, y, z), cancel: (id) => O.vox.cancelPrepare(id), readiness: (x, y, z) => O.vox.readiness(x, y, z) });
IDLE.enabled = Q.get('idle') !== 'off';
const idleFrame = { t: 0, headroomMs: 0, busy: null, places: [] };
function idleStep(workMs) {
  const s = O.vox.stats;
  idleFrame.t = clock; idleFrame.headroomMs = 16.7 - workMs;
  idleFrame.busy = tp && tp.arrivedAt === null ? 'A teleport is being prepared.' : s.missingNear > 0 || (!IDLE.preparing && s.ready < s.desired) ? 'The ground here is not finished.' : null;
  idleFrame.places.length = 0;
  const flat = drive.on ? Math.hypot(camera.position.x - idleAt.x, camera.position.z - idleAt.z) / Math.max(idleAt.dt, 1e-3) : tour.speed;
  const dx = camera.position.x - idleAt.x, dz = camera.position.z - idleAt.z, l = Math.hypot(dx, dz);
  const ahead = l > 0 && l < 20 ? K.placeAhead(camera.position.x, camera.position.y, camera.position.z, (dx / l) * flat, (dz / l) * flat) : null;
  if (ahead) idleFrame.places.push(ahead);
  idleAt.x = camera.position.x; idleAt.z = camera.position.z;
  IDLE.step(idleFrame);
}
const idleAt = { x: 0, z: 0, dt: 1 / 60 };
let otherWorkMs = 0;
function originBudget() {
  if (!tp || tp.arrivedAt !== null || O.vox.builder?.healthy) return BUDGET_MS;
  const ms = PACE.budget({
    t: clock, at: tp.e.at, progress: O.vox.readiness(tp.e.x, tp.e.y, tp.e.z), baseMs: BUDGET_MS,
    headroomMs: G.target.targetMs - otherWorkMs, frameMs: 1000 / 60,
  });
  tp.peakBudgetMs = +PACE.peakMs.toFixed(2); tp.extraBudgetMs = +PACE.extraMs.toFixed(1);
  return ms;
}

// ---------- tour ----------
const PHASES = [
  { name: 'Walk', dur: 12, speed: 5, alt: 1.8 },
  { name: 'Dig', dur: 8, speed: 0, alt: 1.8, dig: true },
  { name: 'Gallop', dur: 12, speed: 24, alt: 2.4 },
  { name: 'Teleport', dur: 3, speed: 0, alt: 1.8, teleport: true },
  { name: 'Combat', dur: 10, speed: 2, alt: 1.8, combat: true },
  { name: 'Fly', dur: 14, speed: 70, alt: 140 },
  { name: 'Land', dur: 6, speed: 0, alt: 1.8 },
  { name: 'Together', dur: 14, speed: 0, alt: 1.8, together: true },
  { name: 'Menu', dur: 4, speed: 0, alt: 1.8, menu: true },
];
const tour = { i: 0, t: 0, x: START.x, z: START.z, yaw: 0, look: 0, alt: 1.8, speed: 0, dist: 0, paused: false, laps: 0, digs: 0 };
$('phases').innerHTML = PHASES.map((p, i) => `<button type="button" data-i="${i}">${p.name}</button>`).join('');
$('phases').onclick = (e) => { const b = e.target.closest('button'); if (!b || BENCH) return; tour.i = +b.dataset.i; tour.t = 0; startPhase(); };
$('pause').onclick = () => { tour.paused = !tour.paused; $('pause').textContent = tour.paused ? 'Resume' : 'Pause'; };
// The heat check times a kernel long enough (>= 1 ms) to sit well above timer resolution.
const KERNEL_REPEAT = K.referenceRepeat(1);
let warm = false, warmSince = 0;
$('warm').onclick = () => { warm = !warm; warmSince = clock; $('warm').classList.toggle('on', warm); };
$('dig').onclick = () => dig('remove');
$('forget').onclick = async () => { await ZM.forget(ls); G.reset(CAL.level, clock); stamp('Learning forgotten', '#fff'); };

let tp = null; const teleports = [];
function forward() { return [-Math.sin(tour.yaw), -Math.cos(tour.yaw)]; }
function dig(op) {
  const [fx, fz] = forward();
  if (MP.on && MP.me?.state) {
    // In the realm a dig is a request: predicted at once, rendered when the server commits it.
    const p = MP.me.state;
    MP.me.edit(op, p.x + fx * 3, op === 'add' ? p.y + 0.8 : p.y - 0.3, p.z + fz * 3, op === 'add' ? 1 : 1.5);
    SPA.play('dig', { x: p.x + fx * 3, y: p.y, z: p.z + fz * 3 });
    return;
  }
  const d = op === 'add' ? 10 : 7;
  const x = tour.x + fx * d, z = tour.z + fz * d;
  const g = col.groundY(x, z) ?? F.height(x, z);
  const e = op === 'add' ? { x, y: g + 2, z, r: 2.2, op } : { x, y: g, z, r: 2.6, op };
  O.vox.edit(e); L.vox.edit(e);
  FXP.queue.push(() => FXP.dig(e, true));
  if (SPA.enabled) SPA.play('dig', { x, y: g, z }); else SND.trigger('dig');
  col = new K.VoxelCollision(F, O.vox.edits);
  if (drive.on && SAVE) { playerEdits.push(editOf(e)); SAVE.markDirty(); }
  rec.edits.push({ t: Math.round(clock), op });
}
// Bench: save the tour's edits at each phase and load the save back to check it round-trips.
function benchSave() {
  SAVE.markDirty();
  const want = O.vox.edits.length;
  SAVE.saveNow().then(async (r) => {
    const l = await SAVE.store.load();
    rec.saves.push({ ok: r.ok, ms: +r.ms.toFixed(3), bytes: r.bytes, edits: want, loadMs: +SAVE.store.stats.lastLoadMs.toFixed(3), same: l.source === 'save' && l.data.edits.length === want, reason: r.ok ? undefined : r.reason });
  });
}
function startPhase() {
  const p = PHASES[tour.i];
  [...$('phases').children].forEach((b, i) => b.classList.toggle('on', i === tour.i));
  stamp(p.name, '#fff');
  // The Menu phase opens the real menu; the plain overlay is the fallback without a view.
  $('menu').style.display = p.menu && !UI.hasView ? 'flex' : 'none';
  if (p.menu && !UI.isOpen) { UI.open(pauseMenu); menuByTour = true; }
  else if (!p.menu && menuByTour) { if (UI.top?.id === 'pause') UI.close(); menuByTour = false; }
  tour.digs = 0;
  if (BENCH && SAVE) benchSave();
  if (p.together) mpStart(); else if (MP.on) mpStop();
  if (p.combat) {
    G.moments.declare('combat', clock, p.dur * 1000);
    const [fx, fz] = forward();
    ATT.targets = [{ x: tour.x, y: 0, z: tour.z, weight: 3, radius: 12 }, ...[-1, 0, 1].map((k) => ({ x: tour.x + fx * 15 + k * 6, y: 0, z: tour.z + fz * 15, weight: 2, radius: 4 }))];
  } else ATT.targets = [{ x: tour.x, y: 0, z: tour.z, weight: 3, radius: 12 }];
  if (p.teleport) {
    const [fx, fz] = forward();
    const x = tour.x + (fx * 0.8 - fz * 0.6) * 1800, z = tour.z + (fz * 0.8 + fx * 0.6) * 1800;
    const e = { id: 'teleport-' + tour.laps, kind: 'teleport', x, y: F.height(x, z) + 2, z, at: clock + p.dur * 1000 };
    PACE.reset();
    tp = { e, scheduledAt: clock, waitMs: 0, arrivedAt: null, readyMs: null, built: { main: O.vox.stats.builtMain, workers: O.vox.stats.builtOffThread, recalled: O.vox.stats.recalled }, peakBudgetMs: BUDGET_MS, extraBudgetMs: 0, after: [], groundL: [], groundR: [], missingL: 0, missingR: 0 };
    GATE.schedule(e, clock); SND.trigger('teleport');
  }
}
// ---------- input (slice 38): keyboard, gamepad and touch mapped to actions ----------
// Any movement, look or action input takes control from the tour; Esc (or Start) hands it back.
// Benchmarks never let input drive: they fire a fixed pattern of real key events instead, to
// measure what input costs per frame without changing the route.
const INPUT = new K.InputService({ target: window, surface: $('c'), storage: BENCH ? null : (() => { try { return localStorage; } catch { return null; } })(), storageKey: 'origin.voxel.input' });
INPUT.initialize();
const drive = { on: false, pitch: -0.06, lookSpeed: SAVE?.last?.data.lookSpeed ?? 1 };
function wantsControl(f) {
  const a = f.actions;
  return a['move-x'].value || a['move-z'].value || a.turn.value || a.pitch.value || a.jump.down || a.dig.pressed || a.build.pressed || f.look.dx || f.look.dy;
}
function driveStep(dt, f) {
  const a = f.actions;
  const prevYaw = tour.yaw + tour.look;
  tour.look = 0;
  const ls = drive.lookSpeed;
  tour.yaw -= (a.turn.value * 1.8 * dt + f.look.dx * 0.004) * ls;
  drive.pitch = Math.max(-1.2, Math.min(0.9, drive.pitch + (a.pitch.value * 1.2 * dt - f.look.dy * 0.003) * ls));
  const fx = -Math.sin(tour.yaw), fz = -Math.cos(tour.yaw);
  const top = (a.sprint.down ? 14 : 6) * (tour.alt > 10 ? 6 : 1);
  const vx = (fx * a['move-z'].value - fz * a['move-x'].value) * top, vz = (fz * a['move-z'].value + fx * a['move-x'].value) * top;
  tour.x += vx * dt; tour.z += vz * dt;
  tour.speed = Math.hypot(vx, vz); tour.dist += tour.speed * dt;
  tour.alt = a.jump.down ? Math.min(200, tour.alt + (tour.alt > 10 ? 40 : 12) * dt) : tour.alt + (1.8 - tour.alt) * Math.min(1, dt * 0.9);
  if (a.dig.pressed) dig('remove');
  if (a.build.pressed) dig('add');
  const ground = tour.alt > 10 ? Math.max(F.height(tour.x, tour.z), F.height(tour.x + fx * 30, tour.z + fz * 30)) : (col.groundY(tour.x, tour.z) ?? F.height(tour.x, tour.z));
  camera.position.set(tour.x, ground + tour.alt, tour.z);
  camera.lookAt(tour.x + fx * 40, ground + tour.alt + drive.pitch * 40, tour.z + fz * 40);
  ATT.camera = { x: tour.x, y: ground + tour.alt, z: tour.z, fx, fy: drive.pitch, fz };
  if (ATT.targets[0]) { ATT.targets[0].x = tour.x; ATT.targets[0].z = tour.z; ATT.targets[0].y = ground; }
  return Math.abs(tour.yaw - prevYaw) / Math.max(dt, 1e-3);
}
function handInput(f) {
  const P = PHASES[tour.i];
  if (f.actions.menu.pressed) { UI.open(pauseMenu); return; }
  // The Together phase is driven by the realm and the teleport by its gate: input waits for them.
  if (!drive.on && !P.together && !P.teleport && !P.menu && wantsControl(f)) {
    drive.on = true; drive.pitch = -0.06;
    stamp(`You have control (${f.device}) · Esc for the menu`, '#5ff0d0');
  }
}
// ---------- UI layer (slice 38): menus on the same actions, so keys, a gamepad and touch all work ----------
// Real buttons, switches and sliders with ARIA. While a menu is open the game gets no input, and
// the press that opens or closes it does not also act. The tour's Menu phase opens it too.
const UI = new K.UiLayer({ host: document.body });
const pauseMenu = {
  id: 'pause', title: 'Menu',
  build: () => [
    { kind: 'label', id: 'where', text: drive.on ? 'You have control. The world keeps streaming behind this menu.' : 'The tour keeps running behind this menu.', tone: 'dim' },
    { kind: 'button', id: 'resume', label: 'Resume', onActivate: () => UI.close() },
    { kind: 'button', id: 'controls', label: 'Controls', detail: 'Change keys and gamepad buttons', onActivate: () => UI.push(K.controlsScreen(UI, INPUT.map, { persist: () => INPUT.persist() })) },
    { kind: 'button', id: 'visuals', label: 'Visuals', detail: 'Effects, weather and time of day', onActivate: () => UI.push(visualsScreen) },
    { kind: 'toggle', id: 'sound', label: 'Sound', value: SND.enabled && !SND.muted, onChange: (v) => { if (v && !SND.enabled && !SND.start()) throw new Error('there is no sound device here'); SND.setMuted(!v); soundLabel(); } },
    { kind: 'slider', id: 'look', label: 'Look speed', value: drive.lookSpeed, min: 0.4, max: 2, step: 0.1, format: (v) => v.toFixed(1) + '×', onChange: (v) => { drive.lookSpeed = v; SAVE?.markDirty(); } },
    { kind: 'label', id: 'saveNote', text: saveLine(), tone: SAVE?.getHealth().status === 'degraded' ? 'warn' : 'dim' },
    ...(SAVE ? [
      { kind: 'button', id: 'save', label: 'Save now', detail: `${playerEdits.length} digs and builds`, onActivate: () => { SAVE.markDirty(); SAVE.saveNow().then((r) => { UI.setStatus(r.ok ? `Saved (${(r.bytes / 1024).toFixed(1)} KB).` : r.reason); UI.invalidate(); }); } },
      ...(resumeAt && !drive.on ? [{ kind: 'button', id: 'resume-at', label: 'Go back to where you left off', onActivate: () => { Object.assign(tour, { x: resumeAt.x, z: resumeAt.z, yaw: resumeAt.yaw, alt: resumeAt.alt, look: 0 }); drive.on = true; resumeAt = null; UI.close(); stamp('Back where you left off · Esc for the menu', '#5ff0d0'); } }] : []),
      { kind: 'button', id: 'forget', label: 'Start fresh next visit', detail: 'Deletes your saved world', disabled: !playerEdits.length && !SAVE.last?.savedAt, onActivate: () => { SAVE.store.remove().then((ok) => { if (ok) { playerEdits.length = 0; resumeAt = null; SAVE.last = null; saveNote = 'Your saved world was deleted. Digs from now on are saved again.'; } UI.setStatus(ok ? 'Deleted. The next visit starts fresh unless you dig again.' : 'It could not be deleted.'); UI.invalidate(); }); } },
    ] : []),
    ...(drive.on ? [{ kind: 'button', id: 'tour', label: 'Hand back to the tour', onActivate: () => { drive.on = false; UI.close(); stamp('Back to the tour', '#fff'); } }] : []),
  ],
};
function saveLine() {
  if (!SAVE) return saveNote;
  const s = SAVE.lastSave;
  if (s && !s.ok) return s.reason;
  if (s?.ok) return `Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${SAVE.dirty ? ', with changes since' : ''}.`;
  return saveNote;
}
let menuByTour = false;
// Slice 47: every effect is automatic; a pin holds one, Reset visuals undoes every pin.
const visualsScreen = { id: 'visuals', title: 'Visuals', build: () => {
  const v = VQ.inspect().find((e) => e.id === 'shadows');
  const pv = VQ.inspect().find((e) => e.id === 'post');
  const wv = VQ.inspect().find((e) => e.id === 'water');
  const xv = VQ.inspect().find((e) => e.id === 'weather');
  const cv = VQ.inspect().find((e) => e.id === 'characters');
  const ltv = VQ.inspect().find((e) => e.id === 'lights');
  const mtv = VQ.inspect().find((e) => e.id === 'materials');
  const ptv = VQ.inspect().find((e) => e.id === 'particles');
  return [
    { kind: 'label', id: 'shadows-why', text: v.pinned ? `Shadows: ${v.name}, held by you.` : `Shadows: ${v.name}, chosen for this device. ${v.why}`, tone: 'dim' },
    { kind: 'choice', id: 'shadows', label: 'Shadows', value: v.pinned ? String(v.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.SHADOW_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('shadows', clock); else VQ.pin('shadows', +val, clock); UI.invalidate(); } },
    { kind: 'label', id: 'post-why', text: POST.mode === 'off' ? `Post-processing is off: ${POST.reason}` : pv.pinned ? `Post-processing: ${pv.name}, held by you.` : `Post-processing: ${pv.name}, chosen for this device. ${pv.why}`, tone: 'dim' },
    { kind: 'choice', id: 'post', label: 'Post-processing', value: pv.pinned ? String(pv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.POST_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('post', clock); else VQ.pin('post', +val, clock); UI.invalidate(); } },
    { kind: 'label', id: 'water-why', text: O.water.mode !== 'shaded' ? `Water is plain: ${O.water.reason}` : wv.pinned ? `Water: ${wv.name}, held by you.` : `Water: ${wv.name}, chosen for this device. ${wv.why}`, tone: 'dim' },
    { kind: 'choice', id: 'water', label: 'Water', value: wv.pinned ? String(wv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.WATER_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('water', clock); else VQ.pin('water', +val, clock); UI.invalidate(); } },
    { kind: 'choice', id: 'weather', label: 'Weather', value: WX.fixed ?? 'cycle',
      options: [{ value: 'cycle', label: 'Changing' }, { value: 'clear', label: 'Clear' }, { value: 'drizzle', label: 'Drizzle' }, { value: 'rain', label: 'Rain' }, { value: 'downpour', label: 'Downpour and flood' }, { value: 'storm', label: 'Thunderstorm' }, { value: 'hail', label: 'Hail' }, { value: 'sleet', label: 'Sleet' }, { value: 'snow', label: 'Snow' }, { value: 'blizzard', label: 'Blizzard' }, { value: 'fog', label: 'Fog' }],
      onChange: (val) => { WX.fixed = val === 'cycle' ? null : val; updateSky(true); UI.invalidate(); } },
    { kind: 'label', id: 'weather-why', text: O.weather.mode === 'plain' ? `Weather is plain: ${O.weather.reason}` : xv.pinned ? `Weather detail: ${xv.name}, held by you.` : `Weather detail: ${xv.name}, chosen for this device. ${xv.why}`, tone: 'dim' },
    { kind: 'choice', id: 'weather-detail', label: 'Weather detail', value: xv.pinned ? String(xv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.WEATHER_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('weather', clock); else VQ.pin('weather', +val, clock); UI.invalidate(); } },
    { kind: 'label', id: 'characters-why', text: O.chars.mode === 'plain' ? `Characters are plain: ${O.chars.reason}` : cv.pinned ? `Characters: ${cv.name}, held by you.` : `Characters: ${cv.name}, chosen for this device. ${cv.why} ${MODELS.loaded} of ${MODELS.names.length} models in use. ${MODELS.reasons.join(' ')}`, tone: 'dim' },
    { kind: 'choice', id: 'characters', label: 'Characters', value: cv.pinned ? String(cv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.CHARACTER_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('characters', clock); else VQ.pin('characters', +val, clock); UI.invalidate(); } },
    { kind: 'label', id: 'materials-why', text: SURFACES.mode === 'plain' ? `Materials are plain: ${SURFACES.reason}` : `${mtv.pinned ? `Materials: ${mtv.name}, held by you.` : `Materials: ${mtv.name}, chosen for this device. ${mtv.why}`} ${SURFACES.library.reason}`, tone: 'dim' },
    { kind: 'choice', id: 'materials', label: 'Materials', value: mtv.pinned ? String(mtv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.SURFACE_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('materials', clock); else VQ.pin('materials', +val, clock); UI.invalidate(); } },
    { kind: 'label', id: 'lights-why', text: O.lights.mode === 'few' ? `Moving lights: the four most important only. ${O.lights.reason}` : `${ltv.pinned ? `Moving lights: ${ltv.name}, held by you.` : `Moving lights: ${ltv.name}, chosen for this device. ${ltv.why}`} ${O.lights.reason}`, tone: 'dim' },
    { kind: 'choice', id: 'lights', label: 'Moving lights', value: ltv.pinned ? String(ltv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.LIGHT_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('lights', clock); else VQ.pin('lights', +val, clock); UI.invalidate(); } },
    { kind: 'label', id: 'particles-why', text: O.parts.mode === 'plain' ? `Particles are plain: ${O.parts.reason}` : ptv.pinned ? `Particles: ${ptv.name}, held by you.` : `Particles: ${ptv.name}, chosen for this device. ${ptv.why}`, tone: 'dim' },
    { kind: 'choice', id: 'particles', label: 'Particles', value: ptv.pinned ? String(ptv.level) : 'auto',
      options: [{ value: 'auto', label: 'Automatic' }, ...K.PARTICLE_LEVELS.map((l, i) => ({ value: String(i), label: l.name }))],
      onChange: (val) => { if (val === 'auto') VQ.unpin('particles', clock); else VQ.pin('particles', +val, clock); UI.invalidate(); } },
    { kind: 'choice', id: 'hour', label: 'Time of day', value: SKY.fixed === null ? 'cycle' : String(SKY.fixed),
      options: [{ value: 'cycle', label: 'Passing' }, { value: '8', label: 'Morning' }, { value: '12.5', label: 'Noon' }, { value: '17.5', label: 'Evening' }, { value: '23', label: 'Night' }],
      onChange: (val) => { SKY.fixed = val === 'cycle' ? null : +val; updateSky(true); UI.invalidate(); } },
    ...(!PHASES[tour.i].teleport && !PHASES[tour.i].together ? [{ kind: 'button', id: 'flood', label: 'See a flash flood', detail: 'Takes you to the nearest flooded hollow, in a downpour', onActivate: () => { visitFlood(); UI.close(); } }] : []),
    { kind: 'toggle', id: 'idle', label: 'Build ahead when idle', value: IDLE.enabled, onChange: (v) => { IDLE.enabled = v; if (!v) IDLE.reset(); } },
    { kind: 'label', id: 'idle-why', text: IDLE.log.length ? `Last: ${IDLE.log.at(-1).reason}` : 'Nothing built ahead yet.', tone: 'dim' },
    { kind: 'label', id: 'profile', text: `Cost per frame: ${PROF.total().mean.toFixed(1)} ms. ${PROF.rows().slice(0, 6).map((r) => `${r.system} ${r.mean.toFixed(2)}`).join(', ')}.`, tone: 'dim' },
    { kind: 'label', id: 'cache-why', text: CACHE.ready ? `World cache: ${CACHE.entries} pieces kept for the next visit (${Math.round(CACHE.bytes / 1e6)} MB); ${CACHE.stats.hits} read back instead of built on this one. ${CACHE.reason}` : `World cache off: ${CACHE.reason}`, tone: 'dim' },
    { kind: 'button', id: 'cache-clear', label: 'Empty the world cache', detail: 'The next visit builds everything again', disabled: !CACHE.ready, onActivate: () => { CACHE.clear().then((ok) => { UI.setStatus(ok ? 'The world cache is empty.' : 'The world cache could not be emptied.'); UI.invalidate(); }); } },
    { kind: 'button', id: 'reset-visuals', label: 'Reset visuals', detail: 'Every effect back to automatic', onActivate: () => { VQ.reset(clock); SKY.fixed = null; WX.fixed = null; updateSky(true); UI.setStatus('Visuals are automatic again.'); UI.invalidate(); } },
  ];
} };
// Stand on the bank of the nearest hollow that fills more than half a metre deep, in control, in a downpour.
function visitFlood() {
  let best = null, d = Infinity;
  for (const p of FLOODS.pools) { const q = Math.hypot(p.x - tour.x, p.z - tour.z); if (p.depth > 0.5 && p.nodes > 20 && q < d) { best = p; d = q; } }
  if (!best) return;
  // The bank with the fewest trees on it and between you and the water, of sixteen directions.
  let ux = 1, uz = 0, r = 0, least = Infinity;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * 2 * Math.PI, dx = Math.cos(a), dz = Math.sin(a);
    let q = 0; while (q < 200 && FLOODS.levelAt(best.x + dx * q, best.z + dz * q, 1) !== null) q += 1;
    let trees = 0; for (let w = q - 20; w <= q + 10; w += 5) { const x = best.x + dx * w, z = best.z + dz * w; trees += K.forestDensity(x, z, F.height(x, z), FOREST); }
    if (trees < least) { least = trees; ux = dx; uz = dz; r = q + 5; }
  }
  Object.assign(tour, { x: best.x + ux * r, z: best.z + uz * r, yaw: Math.atan2(ux, uz), look: 0, alt: 1.8, speed: 0 });
  drive.on = true; drive.pitch = -0.1; cut = true; WX.fixed = 'downpour'; updateSky(true);
  stamp('Walk into the water', '#5ff0d0');
}
// Keep what was done when the page goes away.
if (SAVE && !BENCH) { addEventListener('pagehide', () => { SAVE.flush(); }); document.addEventListener('visibilitychange', () => { if (document.hidden) SAVE.flush(); }); }
$('menuBtn').onclick = () => UI.open(pauseMenu);
// Bench: a key pattern through the real DOM path, every 30 frames (W held for 3 frames, F tapped).
function benchKeys() {
  const k = frame % 30;
  const fire = (type, code) => dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
  if (k === 0) fire('keydown', 'KeyW');
  if (k === 3) fire('keyup', 'KeyW');
  if (k === 10) { fire('keydown', 'KeyF'); fire('keyup', 'KeyF'); }
}

let stampT = 0;
function stamp(text, color) { const s = $('stamp'); s.textContent = text; s.style.color = color; s.style.opacity = 1; clearTimeout(stampT); stampT = setTimeout(() => (s.style.opacity = 0), 1800); }

// ---------- slice 20: other players, through an authoritative realm ----------
// The realm runs in the page (the same RealmHost, Realm and protocol the Node server runs,
// over a simulated link), or on a real server with ?realm=ws://... Every player, the one
// the camera rides with included, is a RealmClient: it sends intent, predicts, and is
// corrected by the server. Avatars are drawn from what the server sent this client (its
// interest set), and only committed edits change the rendered world.
const REALM_URL = Q.get('realm');
const LINKS = { good: { latencyMs: 30, jitterMs: 10, loss: 0 }, bad: { latencyMs: 120, jitterMs: 80, loss: 0.08 } };
let netMode = Q.get('net') === 'bad' ? 'bad' : 'good';
const REALM = REALM_URL ? null : new K.LocalRealm({ spec: SPEC, spawn: [START.x, START.z], protectRadius: 4, allowSpawnHint: true }, 7);
if (REALM) { REALM.link = { ...LINKS[netMode] }; REALM.start(); }
function linkLabel() { if (!REALM) return `server ${REALM_URL}`; const l = REALM.link; return `in-page realm · ${l.latencyMs}±${l.jitterMs} ms · ${Math.round(l.loss * 100)}% loss`; }
$('netBtn').onclick = () => {
  netMode = netMode === 'good' ? 'bad' : 'good';
  if (REALM) REALM.link = { ...LINKS[netMode] };
  $('netBtn').classList.toggle('on', netMode === 'bad');
  mpLog(netMode === 'bad' ? 'Link degraded: 120±80 ms, 8% loss. Prediction keeps your own movement immediate.' : 'Link restored: 30±10 ms.');
};
$('netBtn').classList.toggle('on', netMode === 'bad');
const sock = (url) => (REALM ? REALM.socket(url) : new WebSocket(url));
let seedN = 20;
const rnd = () => ((seedN = (seedN * 1664525 + 1013904223) >>> 0) / 4294967296);
// Who is where: 16 near the camera, 4 at 40-55 m, 2 at 80 m (still in interest, 96 m), 2 at 130 m (outside it).
const RINGS = [...Array(16).fill([3, 11]), ...Array(4).fill([40, 55]), ...Array(2).fill([78, 84]), ...Array(2).fill([125, 135])];
const MP = { on: false, me: null, sock: null, bots: [], seen: new Set(), log: [], rejected: {}, offlineAt: null, ids: [], reconnect: null, frames: [], netMs: [], joinedAt: null, colDirty: false, scripted: 0, lap: 0, laps: [], summary: null, refusals: [] };
function mpLog(s) { MP.log.push({ t: clock, s }); if (MP.log.length > 60) MP.log.shift(); }
function mpClient(name, spawn, mine) {
  const c = new K.RealmClient({ url: REALM_URL || 'local', name, spawn, reconnect: true, socket: mine ? (u) => (MP.sock = sock(u)) : sock });
  c.events.rejected = (e, reason) => {
    MP.rejected[reason] = (MP.rejected[reason] ?? 0) + 1;
    const st = c.state;
    if (MP.refusals.length < 24) MP.refusals.push({ who: name, reason, op: e.op, fromEyeM: st ? +Math.hypot(e.x - st.x, e.y - st.y - 1.6, e.z - st.z).toFixed(2) : null, pending: c.pendingInputs });
    if (mine) { mpLog(`Your ${e.op === 'add' ? 'build' : 'dig'} was refused by the server (${reason}) and rolled back.`); stamp(`Refused: ${reason}`, '#ff9b7b'); }
  };
  c.connect();
  return c;
}
function mpStart() {
  if (MP.on) return;
  MP.on = true; MP.lap++; MP.scripted = 0; MP.frames = []; MP.offlineAt = null; MP.reconnect = null;
  const [fx, fz] = forward();
  const me = MP.me = mpClient('you', [tour.x, tour.z], true);
  me.events.welcome = (w) => {
    MP.ids.push(w.id);
    if (MP.reconnect && MP.reconnect.sameId === null) MP.reconnect.sameId = MP.ids.at(-1) === MP.ids.at(-2) && w.resumed;
    if (MP.joinedAt === null) MP.joinedAt = clock;
    mpLog(w.resumed ? `Back as player ${w.id}: the server kept you for 30 s and resumed you.` : `Joined the realm as player ${w.id}.`);
  };
  me.events.status = (st) => {
    if (st === 'offline' && MP.offlineAt === null) MP.offlineAt = performance.now();
    if (st === 'online' && MP.offlineAt !== null) {
      // 'online' comes just before the welcome that says who we are again.
      MP.reconnect = { offlineMs: Math.round(performance.now() - MP.offlineAt), sameId: null };
      MP.offlineAt = null;
    }
  };
  me.events.correction = (err) => { if (err > 0.05) mpLog(`Server corrected your position by ${(err * 100).toFixed(0)} cm (smoothed over 100 ms).`); };
  me.events.edits = (added) => {
    for (const e of added) {
      if (MP.seen.has(e.seq)) continue;
      MP.seen.add(e.seq);
      const v = { op: e.op, x: e.x, y: e.y, z: e.z, r: e.r };
      O.vox.edit(v); L.vox.edit(v); MP.colDirty = true;
      // Other players' digs are heard where they happen: behind you, through a hill.
      FXP.queue.push(() => FXP.dig(v, e.author === me.id));
      O.chars.act('p' + e.author); L.chars.act('p' + e.author);
      if (e.author !== me.id) SPA.play('dig', { x: e.x, y: e.y, z: e.z }, 0.8);
      if (e.author === me.id) mpLog(`Your ${e.op === 'add' ? 'build' : 'dig'} was committed as edit #${e.seq}.`);
    }
  };
  campFire(1, tour.x + fx * 7 - fz * 2.5, tour.z + fz * 7 + fx * 2.5);
  placePosts(8, 10, FIRES[1].x, FIRES[1].z, 12, tour);
  MP.bots = RINGS.map(([r0, r1], i) => {
    const a = (i / RINGS.length) * Math.PI * 2 * 5, r = r0 + rnd() * (r1 - r0);
    const x = tour.x + fx * 9 + Math.cos(a) * r, z = tour.z + fz * 9 + Math.sin(a) * r;
    return { c: mpClient('bot' + i, [x, z], false), a, r, spin: ((rnd() < 0.5 ? -1 : 1) * (0.8 + rnd() * 1.2)) / r, next: 1 + rnd() * 3, acts: 0, near: r < 20 };
  });
  mpLog(`${MP.bots.length} other players join: 16 close by, 4 at 40-55 m, 2 at 80 m and 2 at 130 m (outside the 96 m interest radius).`);
}
function mpStop() {
  MP.on = false;
  MP.me?.close(); for (const b of MP.bots) b.c.close();
  MP.summary = mpSummary();
  MP.laps.push(MP.summary); MP.summary = null;
  MP.me = null; MP.bots = [];
  CAST.players.length = 0; playerSeen.clear();
}
const at = (c) => (c.state ? { x: c.state.x, y: c.state.y, z: c.state.z } : null);
// One Together frame: script the camera's player, drive the others, apply committed edits.
function mpStep(dt) {
  const t0 = performance.now();
  const me = MP.me, ms = dt * 1000, t = tour.t;
  const [fx, fz] = forward();
  const rx = -fz, rz = fx;
  me.update(ms, { mx: fx * 0.6, mz: fz * 0.6, yaw: tour.yaw });
  const p = at(me);
  // The script: a dig, a build onto another player (the server refuses it), a cut link with a dig while offline.
  if (p && MP.scripted === 0 && t >= 1.5) { MP.scripted++; me.edit('remove', p.x + fx * 3, p.y - 0.3, p.z + fz * 3, 1.6); mpLog('You dig: shown at once by prediction, rendered when the server commits it.'); }
  const friend = at(MP.bots[0].c);
  if (p && friend && MP.scripted === 1 && t >= 4.5) { MP.scripted++; me.edit('add', friend.x, friend.y + 0.9, friend.z, 1); mpLog('You try to build a block on another player.'); }
  if (p && MP.scripted === 2 && t >= 7) {
    MP.scripted++;
    if (REALM) REALM.cut(MP.sock); else MP.sock?.close();
    stamp('Link cut', '#ffb86b'); mpLog('Link cut. Your dig while offline is kept and sent again on reconnect.');
  }
  if (p && MP.scripted === 3 && t >= 7.2) { MP.scripted++; me.edit('remove', p.x + fx * 3 + rx * 2, p.y - 0.3, p.z + fz * 3 + rz * 2, 1.4); }
  // The others: each keeps a place around the walking camera, digs now and then and builds with its ore.
  for (const [i, b] of MP.bots.entries()) {
    const q = at(b.c);
    if (!q || !p) { b.c.update(ms, { mx: 0, mz: 0 }); continue; }
    b.a += b.spin * dt;
    const tx = i === 0 ? p.x + rx * 2.2 + fx * 1.5 : p.x + fx * 9 + Math.cos(b.a) * b.r;
    const tz = i === 0 ? p.z + rz * 2.2 + fz * 1.5 : p.z + fz * 9 + Math.sin(b.a) * b.r;
    const dx = tx - q.x, dz = tz - q.z, d = Math.hypot(dx, dz) || 1, k = Math.min(1, d / 3);
    const hx = dx / d, hz = dz / d;
    b.c.update(ms, { mx: hx * k, mz: hz * k, jump: rnd() < 0.004, yaw: Math.atan2(-hx, -hz) });
    if (i > 0 && b.near && t >= b.next) {
      b.next = t + 2.5 + rnd() * 3; b.acts++;
      if (b.acts % 3 === 0 && b.c.progress.ore >= 1) b.c.edit('add', q.x + hx * 2.6, q.y + 0.8, q.z + hz * 2.6, 0.9);
      else b.c.edit('remove', q.x + hx * 2.2, q.y - 0.4, q.z + hz * 2.2, 1.1 + rnd() * 0.6);
    }
  }
  if (MP.colDirty) { col = new K.VoxelCollision(F, O.vox.edits); MP.colDirty = false; }
  MP.netMs.push(performance.now() - t0);
  return p;
}
// Measured update rate per remote player, from the ticks of the snapshots that carried it.
function tierOf(id) {
  const s = MP.me.remotes.get(id)?.samples;
  if (!s || s.length < 3) return 0;
  const gaps = []; for (let i = 1; i < s.length; i++) gaps.push(s[i].t - s[i - 1].t);
  gaps.sort((a, b) => a - b);
  return gaps[gaps.length >> 1];
}
// The players sent to you: shirts coloured by measured update rate, each with its own gear.
const TIER_COLOR = { 1: lin('#5ff0d0'), 2: lin('#ffb86b'), 4: lin('#b48cff'), 0: lin('#dddddd') };
const GEAR = [4 | 8, 1 | 8, 1 | 2 | 8, 4 | 2 | 8, 4]; // hair, hat, hat and pack, hair and pack (with a shovel), hair only
const playerSeen = new Map();
function mpDraw() {
  const list = MP.me.players();
  const tiers = { 1: 0, 2: 0, 4: 0, 0: 0 };
  const friend = MP.bots[0]?.c.id;
  CAST.players.length = 0;
  for (const pl of list) {
    const tier = tierOf(pl.id); tiers[tier in tiers ? tier : 0]++;
    let c = playerSeen.get(pl.id);
    if (!c) playerSeen.set(pl.id, c = { id: 'p' + pl.id, rig: personRig(pl.id), x: 0, y: 0, z: 0, yaw: 0, scale: 0.95 + (pl.id * 7 % 11) / 100, color: TIER_COLOR[0], gear: GEAR[pl.id % GEAR.length], protect: false });
    c.x = pl.x; c.y = pl.y; c.z = pl.z; c.yaw = pl.yaw; c.color = TIER_COLOR[tier] ?? TIER_COLOR[0]; c.protect = pl.id === friend;
    CAST.players.push(c);
  }
  return { visible: list.length, tiers };
}
// The fight: three sparring figures where the fight's targets are. They circle, guard and strike.
// Presentation only (no rules, no damage); the middle one is your target and always in full detail.
const FOES = [0, 1, 2].map((i) => ({ id: 'foe' + i, rig: personRig(i), x: 0, y: 0, z: 0, yaw: 0, scale: 1.04, color: lin(['#a03028', '#7a2f5c', '#a3622a'][i]), gear: [4, 1, 4 | 2][i], guard: true, protect: i === 1, next: 0.8 + i * 0.6 }));
function drawFoes() {
  CAST.foes.length = 0;
  const P = PHASES[tour.i];
  if (!P.combat || drive.on) { for (const f of FOES) f.next = 0.8; return; }
  const [fx, fz] = forward();
  FOES.forEach((f, i) => {
    const a = tour.t * (0.35 + i * 0.06) + i * 2.1, ahead = 8 + 2 * Math.sin(a), across = (i - 1) * 2.4 + 0.7 * Math.cos(a * 1.3);
    f.x = tour.x + fx * ahead - fz * across; f.z = tour.z + fz * ahead + fx * across;
    f.y = col.groundY(f.x, f.z) ?? F.height(f.x, f.z);
    f.yaw = Math.atan2(-(tour.x - f.x), -(tour.z - f.z));
    if (tour.t < 0.1) { f.next = 0.8 + i * 0.6; f.hit = 0; }
    if (tour.t >= f.next) { f.next = tour.t + 1.3 + i * 0.25; O.chars.act(f.id); L.chars.act(f.id); f.hit = tour.t + 0.22; }
    if (f.hit && tour.t >= f.hit) {
      f.hit = 0;
      const dx = tour.x - f.x, dz = tour.z - f.z, l = Math.hypot(dx, dz) || 1, x = f.x + (dx / l) * 0.9, z = f.z + (dz / l) * 0.9, y = f.y;
      FXP.queue.push(() => { LIGHTS.flash('spark', x, y + 1.35, z, 1, f.protect); FXP.burst('spark', x, y + 1.35, z, { important: f.protect, direction: [dx / l * 0.4, 0.5, dz / l * 0.4] }); FXP.hoof(f.x, y + 0.05, f.z); });
    }
    CAST.foes.push(f);
  });
}
const charView = { x: 0, y: 0, z: 0, fx: 0, fz: -1 }, charCtx = { ground: (x, z) => plantGround(x, z), look: null }, camDir = new T3.Vector3();
function drawCharacters(dt) {
  drawFoes();
  if (!MP.on) CAST.players.length = 0;
  CAST.all.length = 0; CAST.all.push(...CAST.foes, ...CAST.players, ...CAST.herd);
  camera.getWorldDirection(camDir);
  const l = Math.hypot(camDir.x, camDir.z) || 1;
  charView.x = camera.position.x; charView.y = camera.position.y; charView.z = camera.position.z; charView.fx = camDir.x / l; charView.fz = camDir.z / l;
  charCtx.look = tour.alt < 4 ? camera.position : null;
  const t0 = performance.now();
  O.chars.update(CAST.all, charView, dt, charCtx);
  const t1 = performance.now();
  L.chars.update(CAST.all, charView, dt, charCtx);
  if (BENCH) { rec.charO.push(+(t1 - t0).toFixed(3)); rec.charL.push(+(performance.now() - t1).toFixed(3)); if (frame % 12 === 0) rec.charStats.push([PHASES[tour.i].name, O.chars.stats.instances, O.chars.crowd.stats.detailed, O.chars.crowd.stats.posed, L.chars.crowd.stats.posed]); }
}
function mpSummary() {
  const me = MP.me; if (!me) return null;
  const s = (a) => [...a].sort((x, y) => x - y), q = (a, k) => (a.length ? a[Math.min(a.length - 1, Math.floor(k * (a.length - 1)))] : null);
  const rtt = s(me.stats.rtt), net = s(MP.netMs.splice(0)), vis = MP.frames.map((f) => f.visible);
  const committed = MP.bots.reduce((n, b) => n + b.c.stats.editsCommitted, me.stats.editsCommitted);
  const tick = REALM ? s(REALM.realm.stats.tickMs.slice(-400)) : [];
  return {
    lap: MP.lap, link: linkLabel(), others: MP.bots.length, outsideInterest: RINGS.filter(([r0]) => r0 > 96).length,
    visible: { min: vis.some((v) => v > 0) ? Math.min(...vis.slice(vis.findIndex((v) => v > 0))) : null, max: vis.length ? Math.max(...vis) : null, last: MP.frames.at(-1) ?? null },
    rttMs: { p50: q(rtt, 0.5), p95: q(rtt, 0.95), samples: rtt.length },
    bytesIn: me.stats.bytesIn, snapshots: me.stats.snapshots, deltas: me.deltas, corrections: me.stats.corrections, maxCorrectionM: +me.stats.maxCorrection.toFixed(3),
    edits: { committed, rendered: MP.seen.size, rejected: { ...MP.rejected } },
    pendingInputs: me.pendingInputs, refusals: MP.refusals.splice(0),
    reconnect: MP.reconnect, playerIds: [...MP.ids], ore: me.progress.ore,
    clientWorkMs: { p50: q(net, 0.5), p95: q(net, 0.95), max: net.at(-1) ?? null },
    realmTickMs: tick.length ? { p50: +q(tick, 0.5).toFixed(3), p95: +q(tick, 0.95).toFixed(3), max: +tick.at(-1).toFixed(3) } : null,
    link0: REALM ? { ...REALM.counters, tickMs: +REALM.counters.tickMs.toFixed(1) } : null,
  };
}

let cut = false;
function step(dt) {
  const p = PHASES[tour.i];
  tour.t += dt;
  if (p.dig) {
    const marks = [1, 2.5, 4];
    if (tour.digs < marks.length && tour.t >= marks[tour.digs]) { dig('remove'); tour.digs++; }
    if (tour.digs === marks.length && tour.t >= 5.5) { dig('add'); tour.digs++; }
  }
  if (p.teleport && tp && tp.readyMs === null && O.vox.readiness(tp.e.x, tp.e.y, tp.e.z) >= 1) {
    tp.readyMs = Math.round(clock - tp.scheduledAt);
    for (const [k, v] of [['main', O.vox.stats.builtMain], ['workers', O.vox.stats.builtOffThread], ['recalled', O.vox.stats.recalled]]) tp.built[k] = v - tp.built[k];
  }
  if (p.teleport && tp && tp.arrivedAt === null && tour.t >= p.dur) {
    // Arrive only when the destination is ready. The typical side gets no preparation.
    if (GATE.canArrive(tp.e.id)) {
      GATE.arrive(tp.e.id, clock);
      tp.arrivedAt = clock; tp.waitMs = Math.round(clock - tp.e.at);
      tour.x = tp.e.x; tour.z = tp.e.z; cut = true;
      ATT.targets = [{ x: tour.x, y: 0, z: tour.z, weight: 3, radius: 12 }];
      stamp('Teleported', '#5ff0d0'); SND.trigger('arrive');
    } else { tour.t = p.dur; }
  }
  if (tour.t >= p.dur && !(p.teleport && tp && tp.arrivedAt === null)) {
    if (p.teleport && tp) teleports.push(tp);
    tour.i = (tour.i + 1) % PHASES.length; if (tour.i === 0) tour.laps++; tour.t = 0; startPhase();
    if (warmFrom >= 0 && tour.i === warmFrom && !warm) { warm = true; warmSince = clock; $('warm').classList.add('on'); }
  }
  const P = PHASES[tour.i];
  tour.speed += (P.speed - tour.speed) * Math.min(1, dt * (P.speed > tour.speed ? 1.2 : 2.5));
  tour.alt += (P.alt - tour.alt) * Math.min(1, dt * (P.alt > tour.alt ? 0.45 : 0.9));
  const prevYaw = tour.yaw + tour.look;
  tour.yaw = 0.35 * Math.sin(tour.dist * 0.0012) + 0.2 * Math.sin(tour.dist * 0.004);
  // Combat: the camera swings between targets (fast turns); digging: a slow look around.
  tour.look = P.combat ? 1.1 * Math.sin(tour.t * 2.2) : P.together ? 0.45 * Math.sin(tour.t * 0.5) : P.dig ? 0.5 * Math.sin(tour.t * 0.6) : tour.look * (1 - Math.min(1, dt * 2));
  const yaw = tour.yaw + tour.look;
  const fx = -Math.sin(tour.yaw), fz = -Math.cos(tour.yaw);
  tour.x += fx * tour.speed * dt; tour.z += fz * tour.speed * dt; tour.dist += tour.speed * dt;
  const mine = P.together && MP.on ? mpStep(dt) : null;
  if (mine) { tour.x = mine.x + MP.me.smoothing.x; tour.z = mine.z + MP.me.smoothing.z; }
  const ground = mine ? mine.y + MP.me.smoothing.y : tour.alt > 10 ? Math.max(F.height(tour.x, tour.z), F.height(tour.x + fx * 30, tour.z + fz * 30)) : (col.groundY(tour.x, tour.z) ?? F.height(tour.x, tour.z));
  camera.position.set(tour.x, ground + tour.alt, tour.z);
  const lx = -Math.sin(yaw), lz = -Math.cos(yaw);
  const pitch = tour.alt > 40 ? -0.22 : P.dig ? -0.25 : P.together ? -0.1 : -0.06;
  camera.lookAt(tour.x + lx * 40, ground + tour.alt + pitch * 40, tour.z + lz * 40);
  ATT.camera = { x: tour.x, y: ground + tour.alt, z: tour.z, fx: lx, fy: pitch, fz: lz };
  if (ATT.targets[0]) { ATT.targets[0].x = tour.x; ATT.targets[0].z = tour.z; ATT.targets[0].y = ground; }
  return Math.abs(yaw - prevYaw) / Math.max(dt, 1e-3);
}
const warmFrom = Q.get('warm') ? PHASES.findIndex((p) => p.name === 'Fly') : -1;

// ---------- record ----------
// Why the origin side missed ground, when it did: everything known when the sample was taken.
// Holes near edits: every edit sphere in front of the camera is projected into the probe's
// mask, with a margin, when the sample is taken; hole pixels inside any of them count.
const EDIT_MARGIN = 2;
function editsInView() {
  camera.updateMatrixWorld();
  const { width, height } = probe.size;
  const tanY = Math.tan((camera.fov * Math.PI) / 360);
  const out = [];
  const v = new T3.Vector3();
  for (const e of O.vox.edits) {
    v.set(e.x, e.y, e.z).applyMatrix4(camera.matrixWorldInverse);
    const depth = -v.z;
    if (depth <= camera.near) {
      // The camera is inside or beside the edit: the whole view is near it.
      if (v.length() <= e.r + EDIT_MARGIN) out.push({ cx: width / 2, cy: height / 2, rad: Infinity });
      continue;
    }
    v.applyMatrix4(camera.projectionMatrix);
    if (Math.abs(v.x) > 1.5 || Math.abs(v.y) > 1.5) continue;
    const rad = ((e.r + EDIT_MARGIN) / (depth * tanY)) * (height / 2);
    out.push({ cx: ((v.x + 1) / 2) * width, cy: ((v.y + 1) / 2) * height, rad });
  }
  return out;
}
// Each such pixel is classed by how deep its ray goes under the exact surface after the
// expected hit (the field's density is close to the distance from the surface there). Half a
// voxel or more, at the level drawn there, is see-through ground: a missing or stale surface
// the ray passes through. Less is a ray grazing a silhouette, where the mesh sits a few
// centimetres inside the exact surface.
const holeRay = new T3.Raycaster();
function drawnVoxelAt(x, z) {
  let best = null;
  for (const c of O.vox.drawn()) {
    const s = c.cells * c.voxel;
    if (x >= c.cx * s && x < (c.cx + 1) * s && z >= c.cz * s && z < (c.cz + 1) * s && (!best || c.voxel < best.voxel)) best = c;
  }
  return best;
}
function holesNearEdits(near, pixels, cam) {
  const { width, height } = probe.size;
  let n = 0, seeThrough = 0, maxDepth = 0, stale = 0;
  const detail = [];
  for (const [i, j] of pixels) {
    const x = i + 0.5, y = j + 0.5;
    if (!near.some((c) => (x - c.cx) ** 2 + (y - c.cy) ** 2 <= c.rad * c.rad)) continue;
    n++;
    holeRay.setFromCamera({ x: (x / width) * 2 - 1, y: (y / height) * 2 - 1 }, cam);
    const o = holeRay.ray.origin, d = holeRay.ray.direction;
    const t0 = col.raycast(o.x, o.y, o.z, d.x, d.y, d.z, 1500, 0.2);
    if (t0 === null) continue;
    let depth = 0;
    for (let t = t0; t < t0 + 3; t += 0.05) depth = Math.max(depth, col.density(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t));
    const hx = o.x + d.x * t0, hz = o.z + d.z * t0;
    const c = drawnVoxelAt(hx, hz);
    const voxel = c ? c.voxel : 1;
    const old = !!c && c.version < c.want;
    if (old) stale++;
    maxDepth = Math.max(maxDepth, depth);
    const through = depth >= voxel / 2;
    if (through) seeThrough++;
    if (detail.length < 8) detail.push({ t: +t0.toFixed(1), depth: +depth.toFixed(2), voxel, stale: old, through });
  }
  return { pixels: n, seeThrough, staleChunkPixels: stale, maxDepthM: +maxDepth.toFixed(2), detail };
}
function dipContext() {
  const p = camera.position, P = PHASES[tour.i];
  const surface = col.groundY(p.x, p.z);
  return {
    frame, phase: P.name, phaseT: +tour.t.toFixed(2), clock: Math.round(clock), level: G.level,
    camera: { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1), aboveVoxelSurface: surface === null || surface === undefined ? null : +(p.y - surface).toFixed(2), aboveField: +(p.y - F.height(p.x, p.z)).toFixed(2) },
    turnRate: +(lastTurn || 0).toFixed(2), sinceTeleportMs: tp && tp.arrivedAt !== null ? Math.round(clock - tp.arrivedAt) : null,
    missingNear: O.vox.stats.missingNear, stale: O.vox.stats.stale, staleVisible: O.vox.stats.staleVisible, edits: O.vox.edits.length, sinceEditFrames: editSeen.frame === null ? null : frame - editSeen.frame, drive: drive.on, mp: MP.on,
  };
}
let lastTurn = 0;
// Edit-to-render lag: frames from an edit until no origin chunk is drawing a pre-edit mesh
// (visibleFrame), and until no chunk at all is waiting on the edit (frame).
const editSeen = { version: 0, frame: null, visibleFrame: null };
function trackEdits() {
  if (O.vox.editVersion !== editSeen.version) {
    if (editSeen.frame === null) editSeen.frame = frame;
    if (editSeen.visibleFrame === null) editSeen.visibleFrame = frame;
    editSeen.version = O.vox.editVersion;
    return;
  }
  if (editSeen.visibleFrame !== null && O.vox.stats.staleVisible === 0) { rec.editLagVisibleFrames.push([editSeen.visibleFrame, frame - editSeen.visibleFrame, PHASES[tour.i].name]); editSeen.visibleFrame = null; }
  if (editSeen.frame !== null && O.vox.stats.stale === 0) { rec.editLagFrames.push([editSeen.frame, frame - editSeen.frame, PHASES[tour.i].name]); editSeen.frame = null; }
}
const rec = { near: [], lightO: [], lightL: [], lightStats: [], surfMs: [], partEvents: [], partO: [], partL: [], partStats: [], charO: [], charL: [], charStats: [], editSamples: 0, editHoles: [], spaMs: [], entMs: [], saves: [], uiMs: [], uiMenuMs: [], staleAge: [], editLagFrames: [], editLagVisibleFrames: [], dips: [], inputMs: [], spikes: [], frameMs: [], workMs: [], streamMsL: [], streamMsR: [], handlerMs: [], level: [], phase: [], groundL: [], groundR: [], missingL: [], missingR: [], zones: [], edits: [], warmMs: [], targetMs: [], eyeAboveSurface: [], veg: [] };
let zoneVisit = null;
function zoneFrame(zone, frameMs) {
  if (!zoneVisit || zoneVisit.zone !== zone) {
    if (zoneVisit) rec.zones.push(zoneVisit);
    zoneVisit = { zone, at: Math.round(clock), level: G.level, remembered: ZM.arrivalLevel(zone), frames: [] };
  }
  if (clock - zoneVisit.at < 3000) zoneVisit.frames.push(+frameMs.toFixed(2));
}


// ---------- sound: procedural ambience (footsteps, wind, flight, rain, thunder, birds) ----------
// Generated in code, no audio files. Starts with the Start button (a user gesture); off in benchmarks.
const SND = new K.Ambience(BENCH ? { context: () => null } : {});
function soundLabel() { const b = $('soundBtn'); b.textContent = !SND.enabled ? 'Sound' : SND.muted ? 'Sound' : 'Mute'; b.setAttribute('aria-pressed', String(SND.enabled && !SND.muted)); }
$('soundBtn').onclick = () => { if (!SND.enabled) { if (!SND.start()) { $('soundBtn').textContent = 'No sound here'; return; } SPA.start(); SND.setMuted(false); } else SND.setMuted(!SND.muted); soundLabel(); };

// ---------- spatial audio (slice 38): sounds placed in the world ----------
// Animal calls, hooves and bells come from where each animal is, digs from where they land
// (yours and other players'). 16 voices: the loudest sounds at your ears are heard, the rest
// are tracked silently. The voxel terrain between you and a sound muffles it. It shares the
// ambience's output, so the Sound switch mutes both. Benchmarks run it on their own context.
let benchCtx = null;
const SPA = new K.SpatialAudio({
  context: () => (BENCH ? (benchCtx ??= (window.AudioContext ? new AudioContext() : null)) : SND.audioContext),
  output: () => (BENCH ? undefined : SND.output),
  sounds: K.natureSounds(), voices: 16, raysPerFrame: 6, budgetMs: 0.3,
  occluded: (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy, dz);
    return d > 2 && col.raycast(a.x, a.y, a.z, dx / d, dy / d, dz / d, d - 1, 2) !== null;
  },
});
function listener() { const c = ATT.camera; return c ? { x: c.x, y: c.y, z: c.z, yaw: Math.atan2(-c.fx, -c.fz) } : { x: camera.position.x, y: camera.position.y, z: camera.position.z, yaw: 0 }; }
// Rendered check: an offline render of a noise source placed right, left, behind a turn, near
// and far, open and occluded, measured from the output samples.
async function spatialCheck() {
  const OAC = window.OfflineAudioContext;
  if (!OAC) return { ok: false, reason: 'no OfflineAudioContext' };
  const rate = 44100, n = rate * 0.5, skip = Math.floor(rate * 0.2);
  const noise = { loop: true, ref: 4, range: 100, synth: (s) => { const src = s.ctx.createBufferSource(); src.buffer = s.noise; src.loop = true; src.connect(s.out); src.start(s.at); return { stop: (t) => src.stop(t) }; } };
  const render = async (pos, yaw = 0, occluded = false) => {
    const off = new OAC(2, n, rate);
    let seed = 7; const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const a = new K.SpatialAudio({ context: () => off, sounds: { n: noise }, occluded: () => occluded, random: rnd });
    a.start(); a.loop('n', pos); a.update({ x: 0, y: 0, z: 0, yaw }, 1 / 60);
    const buf = await off.startRendering();
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    let l = 0, r = 0, hf = 0;
    for (let i = skip; i < n; i++) { l += L[i] * L[i]; r += R[i] * R[i]; const m = L[i] + R[i], p = L[i - 1] + R[i - 1]; hf += (m - p) * (m - p); }
    const k = n - skip;
    return { l: Math.sqrt(l / k), r: Math.sqrt(r / k), rms: Math.sqrt((l + r) / (2 * k)), hf: Math.sqrt(hf / k), panning: a.stats.panning };
  };
  try {
    const right = await render({ x: 5, y: 0, z: 0 }), left = await render({ x: -5, y: 0, z: 0 }), turned = await render({ x: 5, y: 0, z: 0 }, Math.PI);
    const near = await render({ x: 0, y: 0, z: -4 }), far = await render({ x: 0, y: 0, z: -16 }), hidden = await render({ x: 0, y: 0, z: -4 }, 0, true);
    const r3 = (v) => +v.toFixed(3);
    const res = {
      panning: right.panning,
      rightRatio: r3(right.r / right.l), leftRatio: r3(left.l / left.r), turnedRatio: r3(turned.l / turned.r),
      distanceRatio: r3(near.rms / far.rms), occludedLoudness: r3(hidden.rms / near.rms),
      occludedBrightness: r3((hidden.hf / hidden.rms) / (near.hf / near.rms)),
    };
    res.ok = res.rightRatio > 1.5 && res.leftRatio > 1.5 && res.turnedRatio > 1.5 && res.distanceRatio > 3.2 && res.distanceRatio < 4.8 && res.occludedLoudness < 0.5 && res.occludedBrightness < 0.7;
    return res;
  } catch (e) { return { ok: false, reason: String(e?.message ?? e) }; }
}
let SPA_CHECK = null;
if (BENCH) spatialCheck().then((r) => { SPA_CHECK = r; });

// ---------- main loop ----------
let last = 0, frame = 0, running = false, lastRender = 0;
function nextZone(zone) {
  const [fx, fz] = forward();
  for (let s = 0.25; s <= 3; s += 0.25) {
    const z = K.gridZone(tour.x + fx * tour.speed * s, tour.z + fz * tour.speed * s);
    if (z !== zone) return { zone: z, etaMs: s * 1000 };
  }
  return null;
}
// A lightning flash is followed by its thunder.
const soundWeather = () => WX.now?.kind ?? 'clear';
let thunderAt = null, wasFlash = false;
function thunder() {
  const f = (WX.now?.flash ?? 0) > 0.3;
  if (f && !wasFlash) thunderAt = clock + 1400;
  wasFlash = f;
  if (thunderAt !== null && clock >= thunderAt) { thunderAt = null; SND.trigger('thunder'); }
}
function loop(now) {
  requestAnimationFrame(loop);
  const realMs = last ? now - last : 16.7; last = now;
  if (!running) return;
  const f0 = performance.now();
  PROF.start();
  const dt = BENCH ? 1 / 60 : Math.min(0.05, realMs / 1000);
  let turn = 0;
  // The in-page realm runs from the frame loop: timers in a busy page fire late.
  REALM?.pump();
  PROF.lap(P_.multiplayer);
  if (BENCH) benchKeys();
  INPUT.update();
  const inp = INPUT.last;
  const u0 = performance.now();
  UI.handle(inp, dt);
  const uiHandleMs = performance.now() - u0;
  const menuHas = UI.captures;
  if (BENCH) rec.inputMs.push(+INPUT.map.stats.sampleMs.toFixed(4)); else if (!menuHas) handInput(inp);
  PROF.lap(P_['input and menus']);
  if (drive.on && (tour.paused || menuHas)) { /* in control and in a menu: hold still */ }
  else if (drive.on) { clock += dt * 1000; turn = driveStep(dt, inp); SND.update({ speed: tour.speed, altitude: tour.alt, weather: soundWeather(), surface: underfoot('grass') }, dt); }
  else if (!tour.paused) { clock += dt * 1000; turn = step(dt); SND.update({ speed: tour.speed, altitude: tour.alt, weather: soundWeather(), surface: underfoot(PHASES[tour.i].dig ? 'dirt' : 'grass') }, dt); }
  lastTurn = turn;
  thunder();
  PROF.lap(P_.movement);
  // Entities: logic on its fixed step after the camera moved; drawing once a frame.
  const e0 = performance.now();
  if (!tour.paused && !(drive.on && menuHas)) ENT.step(dt); else ENT.step(0);
  if (BENCH) rec.entMs.push(+(performance.now() - e0).toFixed(4));
  PROF.lap(P_.entities);
  SPA.update(listener(), dt);
  PROF.lap(P_.sound);
  if (BENCH) rec.spaMs.push(+SPA.stats.lastMs.toFixed(4));
  const u1 = performance.now();
  UI.update();
  if (BENCH) { const ms = +(uiHandleMs + performance.now() - u1).toFixed(4); rec.uiMs.push(ms); if (UI.isOpen) rec.uiMenuMs.push(ms); }
  else SAVE?.update();
  if (BENCH) { trackEdits(); rec.staleAge.push(O.vox.stats.staleVisibleAge); }
  PROF.lap(P_['input and menus']);
  const y = camera.position.y;
  stream(tour.x, y, tour.z, BUDGET_MS, 6, originBudget());
  GATE.tick(clock);
  PROF.lap(P_.ground);
  // Simulated heat: everything slows down by a factor that grows to 2× over 20 s, the way a
  // throttling phone does. Frame work is padded, and the reference kernel runs that much slower.
  const slow = warm ? 1 + Math.min(1, (clock - warmSince) / 20000) : 1;
  let warmMs = 0;
  if (slow > 1) { warmMs = (performance.now() - f0) * (slow - 1); const w0 = performance.now(); while (performance.now() - w0 < warmMs) {} }
  // Heat check: a fixed piece of work, timed every 12 frames.
  let referenceMs;
  if (frame % 12 === 0) { referenceMs = K.referenceKernel(KERNEL_REPEAT); if (slow > 1) { const k0 = performance.now(); while (performance.now() - k0 < referenceMs * (slow - 1)) {} referenceMs *= slow; } }
  // Menus cap the frame rate to save power.
  const cap = G.moments.profile.capFps;
  PROF.lap(P_.governor);
  if (MP.on && MP.me) { const v = mpDraw(); if (frame % 6 === 0) MP.frames.push({ frame, ...v }); }
  PROF.lap(P_.multiplayer);
  drawCharacters(tour.paused || (drive.on && menuHas) ? 0 : dt);
  PROF.lap(P_.characters);
  drawParticles(tour.paused || (drive.on && menuHas) ? 0 : dt);
  PROF.lap(P_.particles);
  drawLights(tour.paused || (drive.on && menuHas) ? 0 : dt);
  PROF.lap(P_.lights);
  const half = split === 'x' ? [[0, 0, W / 2, Hh], [W / 2, 0, W / 2, Hh]] : [[0, Hh / 2, W, Hh / 2], [0, 0, W, Hh / 2]];
  if (!cap || now - lastRender >= 1000 / cap - 2) {
    updateSky();
    PROF.lap(P_['sky and weather']);
    GPU.begin('baseline');
    L.water.update(camera, half[0], clock / 1000);
    L.plants.setTime(clock / 1000); O.plants.setTime(clock / 1000);
    L.calls = B.render(L.world, camera, half[0]).calls;
    GPU.end();
    PROF.lap(P_['baseline half']);
    // Tagged with the shadow level it was drawn at; results arrive a few frames later.
    GPU.begin(`o${VQ.level('shadows')}.${VQ.level('post')}.${VQ.level('water')}`);
    if (BENCH) { const k = `${PHASES[tour.i].name}/${WX.now.kind}`; (fx.wxFrames ??= {})[k] = (fx.wxFrames[k] ?? 0) + 1; fx.wxReadable = Math.min(fx.wxReadable ?? 1, WX.look.readability); fx.floodPeak = Math.max(fx.floodPeak ?? 0, WX.now.flood); if (tour.alt < 4) { const f = underfoot('dry'); (fx.underfoot ??= {})[f] = (fx.underfoot[f] ?? 0) + 1; } }
    if (BENCH && SURFACES.mode === 'textured' && !SURFACES.current) fx.untextured = (fx.untextured ?? 0) + 1;
    O.water.update(camera, half[1], clock / 1000);
    O.calls = POST.render(O.world, camera, half[1]).calls;
    GPU.end();
    lastRender = now;
    PROF.lap(P_.drawing);
  }
  const workMs = performance.now() - f0;
  otherWorkMs = Math.max(0, workMs - O.vox.stats.lastMs);
  idleAt.dt = dt; idleStep(workMs);
  if (BENCH && frame % 6 === 0) rec.near.push([PHASES[tour.i].name, +O.vox.readiness(camera.position.x, camera.position.y, camera.position.z).toFixed(4)]);
  const zone = K.gridZone(tour.x, tour.z);
  const P = PHASES[tour.i];
  const change = G.frame({
    t: clock, frameMs: realMs, workMs, angularSpeed: turn, cut, ui: !!P.menu, zone, nextZone: nextZone(zone), referenceMs,
    power: { charging: signals.charging ?? null, level: signals.batteryLevel ?? null },
    workload: { speed: tour.speed, uiOpen: !!P.menu },
  });
  if (reservedFor && tp && tp.arrivedAt !== null) {
    // Arrival headroom: one step lighter, masked by the teleport cut, released by the rule when calm.
    G.masker.propose(Math.min(LADDER.length - 1, G.level + 1), clock, 'Headroom reserved for the teleport arrival.');
    reservedFor = null;
  }
  if (change) stamp(`Detail ${change.from + 1} → ${change.to + 1} (${change.maskedBy})`, '#5ff0d0');
  applyLevel(G.level);
  cut = false;
  PROF.lap(P_.governor);
  // Slice 47 vegetation: how much of each half is forest at each distance, from rendered pixels.
  if (BENCH && frame % 90 === 45) {
    const o = VPROBE.measure(O.world, camera, [O.plants.group, O.canopy.group], VEG_MAX, VEG_BANDS);
    const l = VPROBE.measure(L.world, camera, [L.plants.group], VEG_MAX, VEG_BANDS);
    rec.veg.push({ frame, phase: PHASES[tour.i].name, o: o.map((b) => [b.pixels, b.vegetation]), l: l.map((b) => [b.pixels, b.vegetation]) });
  }
  if (frame % 12 === 0) {
    // Players are not ground: they are hidden while the probe draws its mask. The expectation
    // follows the digs, so a camera standing in a dug pit is judged against the pit.
    if (BENCH && P.together) rec.eyeAboveSurface.push([frame, +(camera.position.y - F.height(camera.position.x, camera.position.z)).toFixed(2)]);
    for (const s of [O, L]) { s.chars.group.visible = false; s.parts.group.visible = false; }
    // The frame is captured now: the result resolves later, once the worker's expectation is back.
    const at = frame, ctx = BENCH ? dipContext() : null;
    const near = BENCH ? editsInView() : null, snap = near?.length ? camera.clone() : null;
    probe.measure(L.world, camera).then((v) => { L.ground = v; if (BENCH) rec.groundL.push([at, +v.toFixed(4)]); });
    probe.measure(O.world, camera).then((v) => {
      O.ground = v;
      if (!BENCH) return;
      rec.groundR.push([at, +v.toFixed(4)]);
      if (v < 0.99) rec.dips.push({ ...ctx, resolvedFrame: frame, coverage: +v.toFixed(4), holes: { ...probe.lastHoles } });
      if (near.length) {
        rec.editSamples++;
        const px = holesNearEdits(near, probe.lastHolePixels, snap);
        if (px.pixels) rec.editHoles.push({ ...ctx, resolvedFrame: frame, coverage: +v.toFixed(4), ...px, editsInView: near.length });
      }
    });
    for (const s of [O, L]) { s.chars.group.visible = true; s.parts.group.visible = true; }
  }
  PROF.lap(P_['coverage probe']);
  if (tp && tp.arrivedAt !== null && clock - tp.arrivedAt < 2000) {
    tp.after.push(+realMs.toFixed(1));
    tp.missingL = Math.max(tp.missingL, L.vox.stats.missingNear);
    tp.missingR = Math.max(tp.missingR, O.vox.stats.missingNear);
  }
  zoneFrame(zone, realMs);
  if (!P.menu && G.moments.current.moment !== 'cinematic') playLevels[G.level]++;
  if (BENCH && O.streamMs + pendingHandler > 4) rec.spikes.push({ frame, phase: PHASES[tour.i].name, vox: +O.vox.stats.lastMs.toFixed(2), total: +O.streamMs.toFixed(2), handler: +pendingHandler.toFixed(2), sync: +lastSync.toFixed(2), uploads: O.view.uploads - lastUploads });
  lastUploads = O.view.uploads;
  if (BENCH) {
    rec.frameMs.push(+realMs.toFixed(2)); rec.workMs.push(+workMs.toFixed(2));
    rec.streamMsL.push(+L.streamMs.toFixed(3)); rec.streamMsR.push(+(O.streamMs + pendingHandler).toFixed(3)); rec.handlerMs.push(+pendingHandler.toFixed(3));
    rec.level.push(G.level); rec.phase.push(tour.i); rec.missingL.push(L.vox.stats.missingNear); rec.missingR.push(O.vox.stats.missingNear);
    rec.warmMs.push(+warmMs.toFixed(1)); rec.targetMs.push(G.target.targetMs);
    if (tour.laps >= 1) finish();
  }
  pendingHandler = 0;
  // Slice 47: new meshes (herd, players) get the shadow setup; GPU times arrive late.
  if (frame % 30 === 0) SHADOW.adopt();
  GPU.poll();
  if (BENCH) {
    for (const r of GPU.results) if (r.tag === 'baseline') fx.gpu.baseline.push(+r.ms.toFixed(3)); else { const [sh, po, wa] = r.tag.slice(1).split('.'); fx.gpu.origin.push([+sh, +r.ms.toFixed(3), +po, +wa]); }
    if (frame % 60 === 0) fx.unadoptedMax = Math.max(fx.unadoptedMax ?? 0, SHADOW.unadopted());
  }
  GPU.results.length = 0;
  frame++;
  if (frame % 6 === 0) hud();
  PROF.end();
}

let finished = false;
async function finish() {
  if (finished) return; finished = true; running = false;
  if (zoneVisit) rec.zones.push(zoneVisit);
  await saveMemory();
  window.__originBench = {
    version: K.version, backend: B.backend, backendReason: B.reason, renderer: RENDERER_NAME, exec, deviceClass: CLASS,
    viewport: [W, Hh], calibration: CAL, memory: memNote, rec, editSwaps: { together: O.vox.stats.editSwaps, forced: O.vox.stats.forcedEditSwaps },
    changes: G.masker.log, flips10s: G.masker.flipsWithin(10000), events: G.events, moments: G.moments.history,
    gate: GATE.log, pace: PACE.decisions, teleports, zonesLearned: ZM.state.zones, pool: { ...POOL.stats, healthy: POOL.healthy },
    idle: { enabled: IDLE.enabled, ...IDLE.stats, log: IDLE.log.slice(-20) },
    profile: { rows: PROF.rows(), total: PROF.total(), frames: PROF.held, overheadMs: PROF.overheadMs() },
    cache: { state: CACHE.state, reason: CACHE.reason, atStart: cacheAtStart, entries: CACHE.entries, bytes: CACHE.bytes, stats: { ...CACHE.stats }, ground: { main: O.vox.stats.builtMain, workers: O.vox.stats.builtOffThread, recalled: O.vox.stats.recalled }, texturePoolMs: Math.round(TEXPOOL.stats.workerMs) },
    origin: { ...O.vox.stats }, typical: { ...L.vox.stats },
    input: { ...INPUT.map.stats, health: INPUT.getHealth() },
    ui: { ...UI.stats, open: UI.isOpen, screen: UI.top?.id ?? null, focused: UI.focused, hasView: UI.hasView },
    save: SAVE ? { ...SAVE.store.stats, health: SAVE.getHealth() } : null,
    entities: (() => {
      // Round trip: the herd as saved, loaded into a fresh world with the same components.
      const snap = JSON.stringify(ENT.snapshot());
      const w2 = new K.EntityWorld({ seed: 1 });
      for (const n of ['pos', 'mind', 'kind']) w2.component(n, { create: () => null, validate: ENT_VALIDATORS[n] });
      const r = w2.restore(JSON.parse(snap));
      return { count: ENT.size, tick: ENT.tick, droppedTime: +ENT.droppedTime.toFixed(3), systems: ENT.systemStats.map((s) => ({ name: s.name, runs: s.runs, maxMs: +s.maxMs.toFixed(3), meanMs: +(s.totalMs / Math.max(1, s.runs)).toFixed(4), failures: s.failures, thinned: s.thinned, stopped: s.stopped })), herd: { ...herdStats }, snapshotBytes: snap.length, roundTrip: { loaded: r.loaded, refused: r.refused.length, same: JSON.stringify(w2.snapshot()) === snap } };
    })(),
    fx: {
      mode: SHADOW.mode, reason: SHADOW.reason, post: { mode: POST.mode, reason: POST.reason, hdr: POST.hdr, compiled: POST.compiled(), sweep: fx.postSweep ?? null, aoCheck: fx.aoCheck ?? null },
      plants: { levels: K.PLANT_LEVELS.map((l) => l.name), typical: TYPICAL_PLANTS.name, fillMs: fx.plantFillMs, streamMs: fx.plantMs ?? [], field: PLANTS.stats(), offThread: PLANTS.madeOffThread, host: HOST.report(), origin: O.plants.stats, baseline: L.plants.stats, canopyUploads: O.canopy.view.uploads, bands: VEG_BANDS, tour: rec.veg, sweep: fx.plantSweep ?? null },
      weather: { mode: O.weather.mode, reason: O.weather.reason, levels: K.WEATHER_LEVELS.map((l) => l.name), stats: { ...O.weather.stats }, baseline: { ...L.weather.stats }, frames: fx.wxFrames ?? {}, minReadability: fx.wxReadable ?? null, floods: { pools: FLOODS.pools.length, buildMs: floodBuildMs, vertices: floodMesh.depth.length, peak: +(fx.floodPeak ?? 0).toFixed(3), maxStepMs: +(fx.floodMs ?? 0).toFixed(2) }, underfoot: fx.underfoot ?? {}, sweep: fx.weatherSweep ?? null },
      characters: { models: { loaded: MODELS.loaded, of: MODELS.names.length, reasons: MODELS.reasons, readMs: MODELS.ms, names: MODELS.names }, sweepRigs: fx.crowdSweepRigs ?? null, mode: O.chars.mode, reason: O.chars.reason, levels: K.CHARACTER_LEVELS.map((l) => l.name), typical: TYPICAL_CHARACTERS.name, paletteBytes: O.chars.paletteBytes, origin: { ...O.chars.stats }, baseline: { ...L.chars.stats }, msOrigin: rec.charO, msBaseline: rec.charL, tour: rec.charStats, sweep: fx.crowdSweep ?? null },
      particles: { mode: O.parts.mode, reason: O.parts.reason, levels: K.PARTICLE_LEVELS.map((l) => l.name), origin: { ...O.parts.field.stats }, baseline: { ...L.parts.field.stats }, msEvents: rec.partEvents, msOrigin: rec.partO, msBaseline: rec.partL, tour: rec.partStats, sweep: fx.particleSweep ?? null },
      materials: { mode: SURFACES.mode, reason: SURFACES.reason, levels: K.SURFACE_LEVELS.map((l) => l.name), texels: SURFACES.current?.size ?? 0, bytes: SURFACES.bytes, stats: { ...SURFACES.stats }, library: { ...SURFACES.library.stats }, libraryReason: SURFACES.library.reason, workerMs: +TEXPOOL.stats.workerMs.toFixed(0), waitMs: fx.surfaceWaitMs, msFrame: rec.surfMs, untexturedFrames: fx.untextured ?? 0, sweep: fx.surfaceSweep ?? null },
      lights: { mode: O.lights.mode, reason: O.lights.reason, baseline: L.lights.reason, levels: K.LIGHT_LEVELS.map((l) => l.name), stats: { ...O.lights.field.stats }, materials: O.lights.stats.materials, shadowBytes: O.lights.bytes, msOrigin: rec.lightO, msBaseline: rec.lightL, tour: rec.lightStats, sweep: fx.lightSweep ?? null },
      water: { mode: O.water.mode, reason: O.water.reason, bodies: WATER.bodies, cascades: WATER.cascades.map((c) => ({ body: c.body, drop: +c.drop.toFixed(1) })), notes: WATER.notes, stats: O.water.stats, compiled: O.water.compiled(), wetFrames: fx.wetFrames ?? 0, wetPhases: fx.wetPhases ?? {}, buildMs: fx.waterBuildMs, sweep: fx.waterSweep ?? null }, gpuTimer: GPU.available, disjoint: GPU.disjoint, dropped: GPU.dropped,
      sweep: fx.sweep ?? null, warm: fx.warm ?? null, resetFrameMs: fx.resetFrameMs, audioStartMs: fx.audioStartMs, rebuilt: fx.rebuilt, gpu: fx.gpu, unadoptedMax: fx.unadoptedMax ?? 0,
      changes: VQ.log.slice(), now: VQ.inspect(), sky: { startHour: SKY.startHour, secondsPerHour: SKY.secondsPerHour, endHour: +skyNow.hour.toFixed(2) },
    },
    spatial: { ...SPA.stats, cap: SPA.voiceCap, decisions: SPA.decisions.slice(), context: benchCtx ? { state: benchCtx.state, sampleRate: benchCtx.sampleRate, baseLatency: benchCtx.baseLatency ?? null } : null, check: SPA_CHECK, bells: herdBells.size },
    phases: PHASES.map((p) => p.name), net: { mode: netMode, laps: MP.laps, log: MP.log.map((l) => ({ t: Math.round(l.t), s: l.s })) },
  };
}
// The device-wide start for next time: the level held for the most gameplay frames
// (menus and cinematics have their own targets and are not counted).
const playLevels = new Array(LADDER.length).fill(0);
async function saveMemory() {
  if (!USE_MEMORY || !KEYS) return;
  const s = [...rec.frameMs.slice(-600)].sort((a, b) => a - b);
  const most = playLevels.some((n) => n > 0) ? playLevels.indexOf(Math.max(...playLevels)) : G.level;
  ZM.record('*', most, s.length ? s[Math.floor(0.99 * (s.length - 1))] : 16.7);
  try { await ZM.save(ls, KEYS.privateKey); } catch {}
}
if (!BENCH) { setInterval(saveMemory, 15000); addEventListener('pagehide', saveMemory); }

// ---------- HUD ----------
const pct = (v) => (v * 100).toFixed(v >= 0.999 ? 0 : 1) + '%';
function hud() {
  const set = (id, v, good) => { const el = $(id); el.textContent = v; el.className = good === undefined ? '' : good ? 'good' : 'bad'; };
  set('lg', pct(L.ground), L.ground >= 0.995); set('rg', pct(O.ground), O.ground >= 0.995);
  set('ln', String(L.vox.stats.missingNear), L.vox.stats.missingNear === 0); set('rn', String(O.vox.stats.missingNear), O.vox.stats.missingNear === 0);
  set('ld', String(L.calls)); set('rd', String(O.calls));
  $('lc').textContent = `${L.vox.stats.ready} chunks`; $('rc').textContent = `${O.vox.stats.visible} chunks + horizon`;
  $('lns').textContent = `${L.streamMs.toFixed(2)} ms streaming`; $('rns').textContent = `${O.streamMs.toFixed(2)} ms streaming`;
  $('cls').textContent = CLASS;
  const d = LADDER[G.level];
  $('lvl').textContent = `${HOST.names.nameOf(G.level)} (${G.level + 1} of ${LADDER.length}) · scale ${d.scale} · finest voxel ${2 ** d.min} m`;
  const m = G.moments.current;
  $('mom').textContent = `${m.moment} (${m.source}) · ${G.target.targetMs.toFixed(1)} ms${G.thermal.warm ? ' · warm' : ''}`;
  const zones = Object.keys(ZM.state.zones).filter((z) => z !== '*').length;
  $('zon').textContent = `${K.gridZone(tour.x, tour.z)} · ${zones} remembered`;
  if (MP.on && MP.me) {
    const me = MP.me, v = MP.frames.at(-1), rtt = me.stats.rtt.at(-1);
    $('nlink').textContent = me.status === 'online' ? `${linkLabel()} · RTT ${rtt !== undefined ? Math.round(rtt) : '…'} ms` : `${me.status}…`;
    $('nply').textContent = v ? `${v.visible} of ${MP.bots.length} sent · ${v.tiers[1]} at 20 Hz, ${v.tiers[2]} at 10 Hz, ${v.tiers[4]} at 5 Hz` : 'joining…';
    const rej = Object.entries(MP.rejected).map(([k, n]) => `${k} ${n}`).join(', ');
    $('nedit').textContent = `${MP.seen.size} committed and drawn${rej ? ` · refused: ${rej}` : ''}`;
    $('nfix').textContent = `${me.stats.corrections} corrections · ${me.stats.reconnects} reconnects${MP.reconnect ? ` (${MP.reconnect.offlineMs} ms, ${MP.reconnect.sameId ? 'same player' : 'new player'})` : ''}`;
  } else if (MP.laps.length) {
    const l = MP.laps.at(-1);
    $('nply').textContent = `last visit: ${l.visible.max} of ${l.others} sent`; $('nlink').textContent = linkLabel();
  }
  const why = [
    ...MP.log.slice(-4),
    ...G.masker.log.slice(-4).map((r) => ({ t: r.t, s: `Detail ${r.from + 1}→${r.to + 1}, hidden by ${r.maskedBy}: ${r.reason}` })),
    ...GATE.log.slice(-3).map((g) => ({ t: g.t, s: `${g.id} ${g.phase}: ${g.detail}` })),
    ...G.events.filter((e) => e.kind !== 'remember').slice(-3).map((e) => ({ t: e.t, s: `${e.kind}: ${e.detail}` })),
    ...VQ.log.slice(-2).map((c) => ({ t: c.t, s: c.reason })),
  ].sort((a, b) => b.t - a.t).slice(0, 6);
  $('why').innerHTML = why.map((w) => `<div>${(w.t / 1000).toFixed(1)} s · ${w.s.replace(/</g, '&lt;')}</div>`).join('') + `<div>${memNote.replace(/</g, '&lt;')}</div>`;
}

function start() {
  $('intro').style.display = 'none';
  running = true; startPhase();
  if (loadWarn) stamp('Your save could not be fully loaded · Esc for the menu to see why', '#ffb86b');
  window.__origin = { K, IDLE, CACHE, PROF, B, O, L, G, ZM, GATE, camera, tour, probe, POOL, CAL, MP, REALM, ENT, SAVE, SND, SPA, spatialCheck, VQ, SHADOW, POST, SKY, GPU, rec, fx, F, PLANTS, WATER, FLOODS, WX, CAST, crowdSweep, particleSweep, surfaceSweep, lightSweep, LIGHTS, POSTS, SURFACES, TEXPOOL, FXP, FIRES, campFire, updateSky, aoCheck, underfoot, visitFlood, SND_STATS: () => SND.stats, get col() { return col; }, INPUT, drive };
}
$('start').disabled = false;
$('start').textContent = 'Start the tour';
$('start').onclick = () => { if (SND.start()) SPA.start(); soundLabel(); start(); };
requestAnimationFrame(loop);
// Slice 47 measurement, before the tour: every shadow level drawn from the same two views at
// the same hour. GPU time per draw, the first frame after the change (programs rebuild), and
// the coverage probe, which must read the same at every level.
// Ambient occlusion, checked on a scene with a known answer: flat ground gets none (it once drew
// lines there), and the foot of a box still does. Differences are in 0–255 steps of the picture.
async function aoCheck() {
  const T = B.THREE, gl = B.renderer.getContext(), pr = B.renderer.getPixelRatio();
  const scene = new T.Scene(); scene.background = new T.Color('#808080');
  const mat = new T.MeshBasicMaterial({ color: '#808080' });
  const plane = new T.Mesh(new T.PlaneGeometry(4000, 4000), mat); plane.rotation.x = -Math.PI / 2; scene.add(plane);
  const box = new T.Mesh(new T.BoxGeometry(3, 3, 3), mat); box.position.set(0, 1.5, -9); scene.add(box);
  const world = { scene, sky: null };
  const rect = split === 'x' ? [W / 2, 0, W / 2, Hh] : [0, 0, W, Hh / 2];
  const [X, Y, RW, RH] = rect.map((v) => Math.round(v * pr));
  const cam = camera.clone(); cam.position.set(0, 1.8, 0); cam.rotation.set(0, 0, 0);
  const strength = POST.options.aoStrength, level = VQ.level('post');
  const grab = (s) => { POST.options.aoStrength = s; POST.render(world, cam, rect); const px = new Uint8Array(RW * RH * 4); gl.readPixels(X, Y, RW, RH, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const rows = [];
  for (const l of [0, 1]) for (const [name, pitch, roll] of [['level', -0.1, 0], ['tilted', -0.35, 0.12], ['down', -0.9, 0]]) {
    POST.setLevel(K.POST_LEVELS[l]); cam.rotation.set(pitch, 0, roll); cam.updateMatrixWorld();
    box.visible = false;
    const on = grab(strength), off = grab(0);
    let worst = 0, marked = 0, n = 0;
    for (let i = 0; i < on.length; i += 4) { const d = off[i + 1] - on[i + 1]; n++; if (d > 2) marked++; if (d > worst) worst = d; }
    box.visible = true;
    const bon = grab(strength), boff = grab(0);
    let foot = 0; for (let i = 0; i < bon.length; i += 4) foot = Math.max(foot, boff[i + 1] - bon[i + 1]);
    rows.push({ level: l, view: name, flatWorst: worst, flatMarked: +(marked / n).toFixed(4), cornerDarkest: foot });
  }
  POST.options.aoStrength = strength; POST.setLevel(K.POST_LEVELS[level]);
  for (const m of [plane, box]) m.geometry.dispose(); mat.dispose();
  return rows;
}
// Weather, at eye level in the open, at 13:00. Cases are drawn in turn, one a frame, so each sees
// the same GPU clock speed. Combat readability is read from the finished picture: how far a
// player-sized figure's colour stands from what is around it, against the same figure in clear air.
async function weatherSweep(raf, rect) {
  const gl = B.renderer.getContext(), pr = B.renderer.getPixelRatio();
  SKY.fixed = 13;
  const gy = col.groundY(START.x, START.z) ?? F.height(START.x, START.z);
  camera.position.set(START.x, gy + 1.8, START.z);
  const at = [START.x, 0, START.z - 25]; at[1] = F.height(at[0], at[2]);
  camera.lookAt(at[0], at[1] + 0.9, at[2]); camera.updateMatrixWorld();
  const figure = new B.THREE.Mesh(new B.THREE.BoxGeometry(0.7, 1.8, 0.7), new B.THREE.MeshLambertMaterial({ color: '#b03a2e' }));
  figure.position.set(at[0], at[1] + 0.9, at[2]); O.world.scene.add(figure); SHADOW.adopt();
  const draw = () => { clock += 1000 / 60; updateSky(true); O.water.update(camera, rect, clock / 1000); POST.render(O.world, camera, rect); };
  const read = (x, y, w, h) => { const px = new Uint8Array(w * h * 4); gl.readPixels(Math.round(x), Math.round(y), w, h, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const mean = (px) => { const c = [0, 0, 0]; for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 3; k++) c[k] += px[i + k]; return c.map((v) => v / (px.length / 4)); };
  const screen = (x, y, z) => { const p = new B.THREE.Vector3(x, y, z).project(camera); return [(rect[0] + (p.x * 0.5 + 0.5) * rect[2]) * pr, (rect[1] + (p.y * 0.5 + 0.5) * rect[3]) * pr]; };
  const a = screen(at[0] - 0.2, at[1] + 0.4, at[2]), b = screen(at[0] + 0.2, at[1] + 1.5, at[2]);
  const fw = Math.max(2, Math.round(b[0] - a[0])), fh = Math.max(2, Math.round(b[1] - a[1]));
  const contrast = () => {
    // Mean of 12 frames: rain moves across the figure.
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      draw();
      const f = mean(read(a[0], a[1], fw, fh)), l = mean(read(a[0] - fw * 4, a[1], fw, fh)), r = mean(read(a[0] + fw * 4, a[1], fw, fh));
      sum += Math.hypot(...f.map((v, k) => v - (l[k] + r[k]) / 2));
    }
    return sum / 12;
  };
  const rows = [];
  WX.fixed = 'clear';
  for (let i = 0; i < 8; i++) { await raf(); draw(); }
  const clear = contrast();
  for (const kind of ['clear', 'drizzle', 'rain', 'downpour', 'storm', 'hail', 'sleet', 'snow', 'blizzard', 'fog']) for (let level = 0; level < K.WEATHER_LEVELS.length; level++) {
    // Every level of the heaviest kinds; the richest and the cheapest of the rest.
    if ((kind === 'clear' || kind === 'fog') && level > 0) continue;
    if (!['storm', 'hail', 'blizzard'].includes(kind) && level % 3 > 0) continue;
    WX.fixed = kind; VQ.pin('weather', level, 0);
    const t0 = performance.now(); draw(); syncFrame(); const firstMs = performance.now() - t0;
    for (let i = 0; i < 8; i++) { await raf(); draw(); }
    const c = contrast();
    // What falls, in the picture: pixels it changes, the same frame drawn with and without it.
    POST.render(O.world, camera, rect);
    const [X, Y, RW, RH] = rect.map((v) => Math.round(v * pr));
    const withRain = read(X, Y, RW, RH);
    O.weather.group.visible = false; POST.render(O.world, camera, rect);
    const dry = read(X, Y, RW, RH);
    O.weather.group.visible = true;
    let changed = 0; for (let i = 0; i < dry.length; i += 4) if (Math.abs(dry[i] - withRain[i]) + Math.abs(dry[i + 1] - withRain[i + 1]) + Math.abs(dry[i + 2] - withRain[i + 2]) > 12) changed++;
    figure.visible = false;
    const coverage = await probe.measure(O.world, camera);
    figure.visible = true;
    rows.push({ kind, level, name: K.WEATHER_LEVELS[level].name, firstFrameMs: +firstMs.toFixed(1), drops: O.weather.stats.drops, splashes: O.weather.stats.splashes, flakes: O.weather.stats.flakes, stones: O.weather.stats.stones + O.weather.stats.bounces, promised: +WX.look.readability.toFixed(3), contrast: +c.toFixed(1), readable: +(c / clear).toFixed(3), rainPixels: +(changed / (dry.length / 4)).toFixed(4), coverage: +coverage.toFixed(4), tag: `w${kind}${level}` });
  }
  // GPU time, the cases interleaved.
  GPU.poll(); GPU.results.length = 0;
  const times = {};
  const collect = () => { GPU.poll(); for (const r of GPU.results) (times[r.tag] ??= []).push(r.ms); GPU.results.length = 0; };
  for (let i = 0; i < rows.length * 40; i++) {
    const r = rows[i % rows.length];
    await raf();
    WX.fixed = r.kind; VQ.pin('weather', r.level, 0);
    GPU.begin(r.tag); draw(); GPU.end(); collect();
  }
  for (let i = 0; i < 12; i++) { await raf(); collect(); }
  for (const r of rows) { const ms = (times[r.tag] ?? []).sort((x, y) => x - y); r.gpuMs = ms.length ? { n: ms.length, p50: +ms[ms.length >> 1].toFixed(3), p95: +ms[Math.floor(0.95 * (ms.length - 1))].toFixed(3) } : null; delete r.tag; }
  O.world.scene.remove(figure); figure.geometry.dispose(); figure.material.dispose();
  clock = 0;
  return { clearContrast: +clear.toFixed(1), figurePixels: [fw, fh], rows };
}
// A busy fight: the same bursts, fires and spray for every level and for the usual way, each with its own
// particles and only one shown a frame, in a new random order each round. Pixels: the share of the view
// they change, and how much of a person standing in the thick of it can still be told from the
// ground behind (the contrast with every particle, over the contrast with none).
async function particleSweep(raf, rect) {
  const gl = B.renderer.getContext(), pr = B.renderer.getPixelRatio();
  WX.fixed = 'clear'; SKY.fixed = 13; updateSky(true);
  O.parts.group.visible = false;
  const gx = START.x, gz = START.z, gy = F.height(gx, gz);
  camera.position.set(gx, gy + 1.8, gz); camera.lookAt(gx, gy + 0.9, gz - 12); camera.updateMatrixWorld();
  const cases = [...K.PARTICLE_LEVELS.map((level, i) => ({ level: i, name: level.name, view: new K.ParticleView(B, O.world, level) })),
    { level: 'typical', name: 'typical: every particle placed by the processor', view: new K.ParticleView(B, O.world, K.PARTICLE_LEVELS[0], { plain: true }) }];
  const foe = { id: 'sweepfoe', rig: 0, x: gx, y: F.height(gx, gz - 8), z: gz - 8, yaw: Math.PI, scale: 1, color: lin('#a03028'), gear: 4, guard: true, protect: true };
  const cview = { x: gx, y: gy + 1.8, z: gz, fx: 0, fz: -1 };
  for (let k = 0; k < 20; k++) O.chars.update([foe], cview, 1 / 60, {});
  const hpx = rect[3] * pr, o = { ground: F.height, wind: [1.5, 0.5] };
  let s = 99; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  let t = 0;
  const step = (dt) => {
    t += dt;
    const ev = [];
    if (r() < dt * 16) ev.push(['dirt', r, r], ['dust', r, r]);
    if (r() < dt * 14) ev.push(['spark', r, r]);
    if (r() < dt * 10) ev.push(['splash', r, r]);
    const at = ev.map(([n]) => [n, gx + (r() - 0.5) * 14, gz - 4 - r() * 14]);
    for (const c of cases) {
      const f = c.view.field; f.advance(t, camera.position.x, camera.position.y, camera.position.z);
      for (const [n, x, z] of at) f.burst(n, x, F.height(x, z) + (n === 'spark' ? 1.3 : 0.1), z, o);
      for (let i = 0; i < 4; i++) { const x = gx - 7.5 + i * 5, z = gz - 13, y = F.height(x, z); f.stream('a' + i, 'flame', x, y + 0.2, z, 90, dt, o); f.stream('b' + i, 'smoke', x, y + 0.9, z, 40, dt, o); f.stream('c' + i, 'ember', x, y + 0.4, z, 60, dt, o); f.stream('d' + i, 'mist', x, y + 0.3, z - 4, 40, dt, o); }
    }
  };
  for (const c of cases) c.view.protect([foe.x, foe.y + 1, foe.z]);
  const show = (c) => { for (const q of cases) q.view.group.visible = q === c; };
  const draw = () => { O.water.update(camera, rect, t); POST.render(O.world, camera, rect); };
  for (let k = 0; k < 300; k++) step(1 / 60);
  const [X, Y, RW, RH] = rect.map((v) => Math.round(v * pr));
  const grab = () => { const px = new Uint8Array(RW * RH * 4); gl.readPixels(X, Y, RW, RH, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  VQ.pin('post', 4, 0); show(null); await raf(); draw();
  O.chars.group.visible = false; draw(); const ground = grab(); O.chars.group.visible = true; draw(); const person = grab();
  const body = []; for (let k = 0; k < person.length; k += 4) if (Math.abs(person[k] - ground[k]) + Math.abs(person[k + 1] - ground[k + 1]) + Math.abs(person[k + 2] - ground[k + 2]) > 60) body.push(k);
  const contrast = (a, b) => { let v = 0; for (const k of body) v += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2]); return v / Math.max(1, body.length); };
  const clean = contrast(person, ground), rows = [];
  for (const c of cases) {
    show(c); c.view.update(camera, skyNow, hpx); const t0 = performance.now(); draw(); syncFrame(); const first = performance.now() - t0;
    const on = grab(); O.chars.group.visible = false; draw(); const without = grab(); O.chars.group.visible = true;
    let n = 0; for (let k = 0; k < on.length; k += 4) if (Math.abs(on[k] - person[k]) + Math.abs(on[k + 1] - person[k + 1]) + Math.abs(on[k + 2] - person[k + 2]) > 24) n++;
    const coverage = await probe.measure(O.world, camera);
    rows.push({ level: c.level, name: c.name, mode: c.view.mode, firstFrameMs: +first.toFixed(1), pixels: +(n / (on.length / 4)).toFixed(4), targetContrast: +(contrast(on, without) / clean).toFixed(3), coverage: +coverage.toFixed(4), cpu: [], bytes: [], alive: [] });
  }
  VQ.unpin('post', 0); VQ.pin('post', 0, 0);
  GPU.poll(); GPU.results.length = 0;
  const times = {}, collect = () => { GPU.poll(); for (const q of GPU.results) (times[q.tag] ??= []).push(q.ms); GPU.results.length = 0; };
  for (let round = 0; round < 60; round++) {
    const order = [...cases.keys(), -1];
    for (let k = order.length - 1; k > 0; k--) { const q = Math.floor(r() * (k + 1)); [order[k], order[q]] = [order[q], order[k]]; }
    for (const i of order) {
      await raf(); step(1 / 60);
      // Everyone's frame work is done and timed every frame, shown or not.
      cases.forEach((c, j) => { const c0 = performance.now(); c.view.update(camera, skyNow, hpx); rows[j].cpu.push(performance.now() - c0); rows[j].bytes.push(c.view.stats.uploadedBytes); rows[j].alive.push(c.view.stats.drawn); });
      show(cases[i] ?? null);
      GPU.begin(i < 0 ? 'none' : 'c' + i); draw(); GPU.end(); collect();
    }
  }
  for (let k = 0; k < 12; k++) { await raf(); collect(); }
  const sum = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? { n: v.length, p50: +v[v.length >> 1].toFixed(3), p95: +v[Math.floor(0.95 * (v.length - 1))].toFixed(3) } : null; };
  const mean = (a) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(3);
  rows.forEach((q, i) => { q.gpuMs = sum(times['c' + i] ?? []); q.cpuMs = { mean: mean(q.cpu), ...sum(q.cpu) }; delete q.cpu; q.bytesPerFrame = Math.round(mean(q.bytes)); delete q.bytes; q.alive = Math.round(mean(q.alive)); q.stats = { ...cases[i].view.field.stats }; });
  for (const c of cases) c.view.dispose();
  O.parts.group.visible = true; O.chars.update([], cview, 0);
  return { noneGpuMs: sum(times.none ?? []), targetPixels: body.length, rows };
}
// A crowded place: 250 people (the capital-city target, section 14) and 50 animals walking about in
// view. Each level, and the baseline's way, drawn in turn, one a frame, so each sees the same GPU
// clock speed. Pixels say whether a cheaper level loses anyone: the share of the view the crowd
// covers, the same moment drawn with and without it.
const CROWD = { people: 250, animals: 50 };
/** `models`: the people and animals from files; otherwise the same crowd of procedural rigs. */
async function crowdSweep(raf, rect, models) {
  const chars = models ? O.chars : new K.CharacterView(B, O.world, [K.PERSON, K.GRAZER], { casts: true, capacity: 320 });
  if (!models) O.chars.group.visible = false;
  const gl = B.renderer.getContext(), pr = B.renderer.getPixelRatio();
  WX.fixed = 'clear'; SKY.fixed = 13; updateSky(true);
  const keep = chars.level;
  const gy = F.height(START.x, START.z);
  camera.position.set(START.x, gy + 5, START.z); camera.lookAt(START.x, gy - 3, START.z - 40); camera.updateMatrixWorld();
  const list = [];
  let s = 12345; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < CROWD.people + CROWD.animals; i++) {
    const person = i < CROWD.people, d = 6 + 74 * Math.sqrt(r()), a = (r() - 0.5) * 1.2;
    list.push({ id: 's' + i, rig: models ? (person ? personRig(i) : 3 + (i & 3)) : person ? 0 : 1, cx: START.x + Math.sin(a) * d, cz: START.z - Math.cos(a) * d, r: 1 + r() * 3, w: (r() < 0.5 ? -1 : 1) * (person ? 1.4 : 1) * (0.6 + r() * 1.4), p: r() * 6.28, x: 0, y: 0, z: 0, yaw: 0,
      scale: person ? 0.94 + r() * 0.12 : 0.95, color: [0.1 + r() * 0.6, 0.1 + r() * 0.6, 0.1 + r() * 0.6], gear: person ? GEAR[i % GEAR.length] & 7 : 1 + (i & 1) });
  }
  let t = 0;
  const move = (dt) => { t += dt; for (const c of list) { const a = c.p + (t * c.w) / c.r; c.x = c.cx + Math.cos(a) * c.r; c.z = c.cz + Math.sin(a) * c.r; c.y = F.height(c.x, c.z); c.yaw = Math.atan2(Math.sin(a) * Math.sign(c.w), -Math.cos(a) * Math.sign(c.w)); } };
  const view = { x: camera.position.x, y: camera.position.y, z: camera.position.z, fx: 0, fz: -1 }, ctx = { ground: F.height, look: camera.position };
  // The shadows are fitted to this camera, not to where the tour left it.
  SHADOW.update();
  const draw = () => { O.water.update(camera, rect, t); POST.render(O.world, camera, rect); };
  const [X, Y, RW, RH] = rect.map((v) => Math.round(v * pr));
  const grab = () => { const px = new Uint8Array(RW * RH * 4); gl.readPixels(X, Y, RW, RH, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const cases = [...K.CHARACTER_LEVELS, TYPICAL_CHARACTERS];
  const rows = [];
  for (const [i, level] of cases.entries()) {
    // Post off while counting pixels: bloom and blur spread a figure past its edge.
    VQ.pin('post', 4, 0); chars.setLevel(level);
    t = 0; for (let k = 0; k < 24; k++) { move(1 / 60); chars.update(list, view, 1 / 60, ctx); }
    const t0 = performance.now(); draw(); syncFrame(); const first = performance.now() - t0;
    const settled = async () => { for (let k = 0; k < 4; k++) { await raf(); draw(); } return grab(); };
    const on = await settled();
    chars.group.visible = false; const off = await settled(); chars.group.visible = true;
    let n = 0; for (let k = 0; k < on.length; k += 4) if (Math.abs(on[k] - off[k]) + Math.abs(on[k + 1] - off[k + 1]) + Math.abs(on[k + 2] - off[k + 2]) > 24) n++;
    const coverage = await probe.measure(O.world, camera);
    rows.push({ level: i < K.CHARACTER_LEVELS.length ? i : 'typical', name: level.name, firstFrameMs: +first.toFixed(1), pixels: +(n / (on.length / 4)).toFixed(4), coverage: +coverage.toFixed(4), drawn: chars.stats.instances, draws: chars.stats.draws, triangles: chars.stats.triangles, baked: [], bytes: [], detailed: chars.crowd.stats.detailed, cpu: [], posed: [] });
  }
  VQ.unpin('post', 0); VQ.pin('post', 0, 0);
  GPU.poll(); GPU.results.length = 0;
  const times = {}, collect = () => { GPU.poll(); for (const q of GPU.results) (times[q.tag] ??= []).push(q.ms); GPU.results.length = 0; };
  // Each case keeps its own crowd in step by posing it every frame; only its own frame is timed.
  for (const [i, level] of cases.entries()) {
    chars.setLevel(level);
    for (let k = 0; k < 120; k++) {
      await raf(); move(1 / 60);
      const c0 = performance.now(); chars.update(list, view, 1 / 60, ctx); const ms = performance.now() - c0;
      if (k >= 16) { rows[i].cpu.push(ms); rows[i].posed.push(chars.crowd.stats.posed); rows[i].baked.push(chars.crowd.stats.baked); rows[i].bytes.push(chars.crowd.stats.posed ? chars.stats.bytes : 0); }
      draw();
    }
  }
  // GPU time: every case and no crowd at all, in a new random order each round, so neither the
  // clock speed nor the frame before favours one.
  for (let round = 0; round < 60; round++) {
    const order = [...cases.keys(), -1];
    for (let k = order.length - 1; k > 0; k--) { const q = Math.floor(r() * (k + 1)); [order[k], order[q]] = [order[q], order[k]]; }
    for (const i of order) {
      await raf(); move(1 / 60); chars.setLevel(cases[Math.max(i, 0)]); chars.update(list, view, 1 / 60, ctx);
      chars.group.visible = i >= 0;
      GPU.begin(i < 0 ? 'none' : 'c' + i); draw(); GPU.end(); collect();
    }
  }
  chars.group.visible = true;
  for (let k = 0; k < 12; k++) { await raf(); collect(); }
  const sum = (a) => { const v = [...a].sort((x, y) => x - y); return v.length ? { n: v.length, p50: +v[v.length >> 1].toFixed(3), p95: +v[Math.floor(0.95 * (v.length - 1))].toFixed(3) } : null; };
  for (const [i, q] of rows.entries()) { q.gpuMs = sum(times['c' + i] ?? []); q.cpuMs = sum(q.cpu); for (const k of ['posed', 'baked', 'bytes']) q[k] = +(q[k].reduce((x, y) => x + y, 0) / q[k].length).toFixed(1); delete q.cpu; }
  if (models) { chars.setLevel(keep); chars.update([], view, 0); } else { chars.dispose(); O.chars.group.visible = true; }
  return { ...CROWD, noneGpuMs: sum(times.none ?? []), rows };
}
// A camp at night: two fires, 70 lanterns and 24 people. Each level, no lights at all, and the usual four plain
// lights on the same ground, in short blocks in a new random order each round. Pixels, without
// post-processing: how much of the view the lights brighten, and that they never darken any of it.
async function lightSweep(raf, rect) {
  const gl = B.renderer.getContext(), pr = B.renderer.getPixelRatio(), keep = O.lights.level, gx = START.x, gz = START.z;
  WX.fixed = 'clear'; SKY.fixed = 23;
  const gy = F.height(gx, gz);
  camera.position.set(gx, gy + 3.2, gz); camera.lookAt(gx, F.height(gx, gz - 20), gz - 20); camera.updateMatrixWorld(); updateSky(true);
  const people = Array.from({ length: 24 }, (_, i) => { const x = gx + ((i * 7) % 24) - 12, z = gz - 6 - ((i * 5) % 24); return { id: 'lit' + i, rig: personRig(i), x, y: F.height(x, z), z, yaw: i, scale: 1, color: lin(['#a03028', '#3a5c7a', '#8a8a4a'][i % 3]), gear: 0 }; });
  for (let k = 0; k < 20; k++) O.chars.update(people, { x: gx, y: gy + 3.2, z: gz, fx: 0, fz: -1 }, 1 / 60, {});
  const cases = [...K.LIGHT_LEVELS.map((level, i) => ({ level: i, name: level.name, set: level, n: 72 })), { level: 'none', name: 'no moving lights, the richest level idle', set: K.LIGHT_LEVELS[0], n: 0 }, { level: 'bare', name: 'no moving lights, the cheapest level idle', set: K.LIGHT_LEVELS[3], n: 0 }, { level: 'usual', name: 'the four most important only, no shadows', set: { ...K.LIGHT_LEVELS[3], lights: 4 }, n: 72 }];
  const field = O.lights.field;
  let t = 1000;
  field.night = 1;
  const step = (c) => {
    t += 1 / 60;
    for (let i = 0; i < c.n; i++) {
      if (i < 2) { const x = gx - 4 + i * 9, z = gz - 12 - i * 5; field.set('sf' + i, 'camp fire', x, F.height(x, z) + 0.95, z); }
      else { const a = i * 2.39996, r = 3.4 * Math.sqrt(i), x = gx + Math.cos(a) * r, z = gz - 18 + Math.sin(a) * r; field.set('sl' + i, 'lantern', x, F.height(x, z) + 2, z); }
    }
    const t0 = performance.now(); O.lights.update(t, 1 / 60, camera); return performance.now() - t0;
  };
  const draw = () => { O.water.update(camera, rect, 0); POST.render(O.world, camera, rect); };
  const settle = (c) => { O.lights.setLevel(c.set); for (let i = 0; i < 80; i++) step(c); };
  const [X, Y, RW, RH] = rect.map((v) => Math.round(v * pr));
  const grab = () => { const px = new Uint8Array(RW * RH * 4); gl.readPixels(X, Y, RW, RH, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const rows = [], px = [];
  VQ.pin('post', 4, 0); for (const g of [O.parts.group]) g.visible = false;
  for (const c of cases) {
    settle(c); await raf(); const t0 = performance.now(); draw(); syncFrame(); const first = performance.now() - t0; step(c); draw(); px.push(grab());
    // The same frame with the moving lights' shadows faded out: what they cover.
    let shadowed = 0;
    if (c.set.shadows) {
      const lamps = O.lights.group.children.filter((l) => l.castShadow), was = lamps.map((l) => l.shadow.intensity);
      for (const l of lamps) l.shadow.intensity = 0; draw(); lamps.forEach((l, i) => { l.shadow.intensity = was[i]; });
      const open = grab(), p = px.at(-1); let n = 0;
      for (let k = 0; k < RW * Math.floor(RH * 0.6) * 4; k += 4) { n++; if (open[k] + open[k + 1] + open[k + 2] - p[k] - p[k + 1] - p[k + 2] > 12) shadowed++; }
      shadowed = +(shadowed / n).toFixed(4);
    }
    rows.push({ level: c.level, name: c.name, firstFrameMs: +first.toFixed(1), shown: field.stats.shown, shadowed, crowded: field.stats.crowded, reaching: field.stats.reaching, shadowBytes: O.lights.bytes, coverage: +(await probe.measure(O.world, camera)).toFixed(4), cpu: [] });
  }
  const dark = px[cases.findIndex((c) => c.level === 'none')];
  rows.forEach((q, i) => { let up = 0, down = 0, sum = 0, n = 0; for (let k = 0; k < RW * Math.floor(RH * 0.6) * 4; k += 4) { const d = px[i][k] + px[i][k + 1] + px[i][k + 2] - dark[k] - dark[k + 1] - dark[k + 2]; n++; sum += d / 3; if (d > 24) up++; if (d < -12) down++; } q.brightened = +(up / n).toFixed(4); q.darkened = +(down / n).toFixed(4); q.meanGain = +(sum / n).toFixed(1); });
  VQ.unpin('post', 0); VQ.pin('post', 0, 0);
  let s = 11; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  GPU.poll(); GPU.results.length = 0;
  const times = {}, collect = () => { GPU.poll(); for (const q of GPU.results) (times[q.tag] ??= []).push(q.ms); GPU.results.length = 0; };
  for (let round = 0; round < 8; round++) {
    const order = [...cases.keys()];
    for (let k = order.length - 1; k > 0; k--) { const q = Math.floor(r() * (k + 1)); [order[k], order[q]] = [order[q], order[k]]; }
    for (const i of order) {
      settle(cases[i]);
      for (let f = 0; f < 14; f++) { await raf(); const ms = step(cases[i]); if (f >= 4) { rows[i].cpu.push(ms); GPU.begin('l' + i); } draw(); if (f >= 4) GPU.end(); collect(); }
    }
  }
  for (let i = 0; i < 12; i++) { await raf(); collect(); }
  const sum = (a) => { a.sort((x, y) => x - y); return a.length ? { n: a.length, p50: +a[a.length >> 1].toFixed(3), p95: +a[Math.floor(0.95 * (a.length - 1))].toFixed(3) } : null; };
  rows.forEach((q, i) => { q.gpuMs = sum(times['l' + i] ?? []); q.cpuMs = sum(q.cpu); delete q.cpu; });
  O.parts.group.visible = true; O.chars.update([], { x: gx, y: gy, z: gz, fx: 0, fz: -1 }, 0);
  O.lights.setLevel(keep); for (let i = 0; i < 40; i++) { t += 1 / 60; O.lights.update(t, 1 / 60, camera); }
  return { lanterns: 70, fires: 2, people: 24, rows };
}
// Every level of the surface materials, the same shader with its textures off, and the plain ground there
// was before (the far horizon keeps the new light), each drawn in a new random order each round: standing, over a fresh pit, and from a height.
// Pixels: how much fine contrast the ground has, and how far its average colour moves (it should not).
async function surfaceSweep(raf, rect) {
  const gl = B.renderer.getContext(), pr = B.renderer.getPixelRatio(), keep = SURFACES.level;
  WX.fixed = 'clear'; SKY.fixed = 15.5;
  const cases = [];
  // Largest last, so the set the tour wants is the one left in the library.
  for (const level of [...K.SURFACE_LEVELS].reverse()) {
    const bake0 = TEXPOOL.stats.workerMs, t0 = performance.now();
    SURFACES.setLevel(level);
    while (SURFACES.current?.size !== level.size && performance.now() - t0 < 20000) { await raf(); TEXPOOL.tick(); CACHE.tick(); SURFACES.update(); }
    cases.unshift({ level: K.SURFACE_LEVELS.indexOf(level), name: level.name, set: level, bytes: SURFACES.bytes, bakeMs: +(TEXPOOL.stats.workerMs - bake0).toFixed(0), readyMs: +(performance.now() - t0).toFixed(0), tex: SURFACES.detach() });
  }
  cases.push({ level: 'no textures', name: 'the same light, no textures', set: K.SURFACE_LEVELS[3], tex: null }, { level: 'before', name: 'plain ground, as before', old: true, set: K.SURFACE_LEVELS[3], tex: null });
  const own = O.view.material;
  const use = (c) => { SURFACES.show(c.tex, c.set); for (const m of O.view.group.children) m.material = c.old ? OLD_GROUND : own; };
  const gy = col.groundY(START.x, START.z) ?? F.height(START.x, START.z);
  const views = [
    { name: 'eye level', at: [START.x, gy + 1.8, START.z], look: [START.x + 1, gy - 0.4, START.z - 9] },
    { name: 'overhead', at: [START.x + 30, gy + 45, START.z + 30], look: [START.x - 20, gy, START.z - 30] },
  ];
  const [X, Y, RW, RH] = rect.map((v) => Math.round(v * pr));
  const grab = () => { const px = new Uint8Array(RW * RH * 4); gl.readPixels(X, Y, RW, RH, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const draw = () => { O.water.update(camera, rect, 0); POST.render(O.world, camera, rect); };
  let s = 5; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const rows = [];
  for (const v of views) {
    camera.position.set(...v.at); camera.lookAt(...v.look); camera.updateMatrixWorld(); updateSky(true);
    VQ.pin('post', 4, 0);
    // The lower 40% of the picture is ground in both views.
    const look = (px) => { let n = 0, fine = 0; const mean = [0, 0, 0], l = (i) => px[i] * 0.21 + px[i + 1] * 0.72 + px[i + 2] * 0.07; for (let y = 0; y < RH * 0.4 - 1; y++) for (let x = 0; x < RW - 1; x++) { const i = (y * RW + x) * 4; n++; fine += Math.abs(l(i) - l(i + 4)) + Math.abs(l(i) - l(i + RW * 4)); for (let a = 0; a < 3; a++) mean[a] += px[i + a]; } return { fine: fine / n / 2, mean: mean.map((q) => q / n) }; };
    const list = [];
    for (const c of cases) {
      use(c); await raf(); const t0 = performance.now(); draw(); syncFrame(); const first = performance.now() - t0; draw();
      const p = look(grab());
      list.push({ view: v.name, level: c.level, name: c.name, firstFrameMs: +first.toFixed(1), fineContrast: +p.fine.toFixed(2), mean: p.mean, coverage: +(await probe.measure(O.world, camera)).toFixed(4), bytes: c.bytes ?? 0, bakeMs: c.bakeMs ?? null, readyMs: c.readyMs ?? null });
    }
    const flat = list.find((q) => q.level === 'no textures').mean;
    for (const q of list) { q.colourShift = +Math.max(...q.mean.map((m, a) => Math.abs(m - flat[a]))).toFixed(1); q.mean = q.mean.map((m) => +m.toFixed(1)); }
    VQ.unpin('post', 0); VQ.pin('post', 0, 0);
    GPU.poll(); GPU.results.length = 0;
    const times = {}, collect = () => { GPU.poll(); for (const q of GPU.results) (times[q.tag] ??= []).push(q.ms); GPU.results.length = 0; };
    for (let round = 0; round < 50; round++) {
      const order = [...cases.keys()];
      for (let k = order.length - 1; k > 0; k--) { const q = Math.floor(r() * (k + 1)); [order[k], order[q]] = [order[q], order[k]]; }
      for (const i of order) { use(cases[i]); await raf(); GPU.begin('m' + i); draw(); GPU.end(); collect(); }
    }
    for (let i = 0; i < 12; i++) { await raf(); collect(); }
    list.forEach((q, i) => { const a = (times['m' + i] ?? []).sort((x, y) => x - y); q.gpuMs = a.length ? { n: a.length, p50: +a[a.length >> 1].toFixed(3), p95: +a[Math.floor(0.95 * (a.length - 1))].toFixed(3) } : null; });
    rows.push(...list);
  }
  use(cases[0]); for (const c of cases.slice(1)) { c.tex?.albedo.dispose(); c.tex?.detail.dispose(); }
  SURFACES.setLevel(keep);
  return { hour: 15.5, rows };
}
async function fxSweep() {
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const gy = col.groundY(START.x, START.z) ?? F.height(START.x, START.z);
  const views = [
    { name: 'eye level', at: [START.x, gy + 1.8, START.z], look: [START.x, gy - 0.6, START.z - 40] },
    { name: 'overhead', at: [START.x + 30, gy + 45, START.z + 30], look: [START.x - 20, gy, START.z - 30] },
  ];
  const rect = split === 'x' ? [W / 2, 0, W / 2, Hh] : [0, 0, W, Hh / 2];
  SKY.fixed = 17.5; // golden hour: long shadows, the hardest case for the shadow maps
  WX.fixed = 'clear'; // each effect alone; weather has its own sweep at the end
  const out = [];
  for (const v of views) {
    camera.position.set(...v.at); camera.lookAt(...v.look);
    for (let level = 0; level < K.SHADOW_LEVELS.length; level++) {
      VQ.pin('shadows', level, 0);
      const t0 = performance.now();
      updateSky(true); B.render(O.world, camera, rect); syncFrame();
      const firstMs = performance.now() - t0;
      for (let i = 0; i < 20; i++) { await raf(); updateSky(); B.render(O.world, camera, rect); }
      GPU.poll(); GPU.results.length = 0;
      for (let i = 0; i < 60; i++) { await raf(); updateSky(); GPU.begin('sweep'); B.render(O.world, camera, rect); GPU.end(); GPU.poll(); }
      for (let i = 0; i < 12; i++) { await raf(); GPU.poll(); }
      const ms = GPU.take('sweep').sort((a, b) => a - b);
      const coverage = await probe.measure(O.world, camera);
      out.push({
        view: v.name, level, name: K.SHADOW_LEVELS[level].name, firstFrameMs: +firstMs.toFixed(1),
        gpuMs: ms.length ? { n: ms.length, p50: +ms[ms.length >> 1].toFixed(3), p95: +ms[Math.floor(0.95 * (ms.length - 1))].toFixed(3), max: +ms[ms.length - 1].toFixed(3) } : null,
        coverage: +coverage.toFixed(4), unadopted: SHADOW.unadopted(),
      });
    }
  }
  // Post-processing, at one shadow level: GPU time per level, the first frame after a change,
  // the coverage probe, and ground contrast read from the finished pixels (the probe draws the
  // scene, not the post picture, so this shows haze and AO never wash the ground out).
  VQ.pin('shadows', 2, 0);
  const gl = B.backend === 'webgl2' ? B.renderer.getContext() : null, pr = B.renderer.getPixelRatio?.() ?? 1;
  const contrast = (v) => {
    if (!gl) return null;
    const x = Math.round(rect[0] * pr), w = Math.round(rect[2] * pr), h = Math.round(rect[3] * pr);
    const rows = v.name === 'eye level' ? Math.round(h * 0.45) : h;
    const px = new Uint8Array(w * rows * 4);
    gl.readPixels(x, Math.round(rect[1] * pr), w, rows, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let n = 0, sum = 0, sq = 0;
    for (let i = 0; i < px.length; i += 4 * 7) { const l = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255; n++; sum += l; sq += l * l; }
    const mean = sum / n;
    return { mean: +mean.toFixed(4), std: +Math.sqrt(Math.max(0, sq / n - mean * mean)).toFixed(4) };
  };
  const post = [];
  for (const v of views) {
    camera.position.set(...v.at); camera.lookAt(...v.look);
    const rows = [];
    for (let level = 0; level < K.POST_LEVELS.length; level++) {
      VQ.pin('post', level, 0);
      const t0 = performance.now();
      updateSky(true); POST.render(O.world, camera, rect); syncFrame();
      const firstMs = performance.now() - t0;
      for (let i = 0; i < 20; i++) { await raf(); updateSky(); POST.render(O.world, camera, rect); }
      GPU.poll(); GPU.results.length = 0;
      for (let i = 0; i < 60; i++) { await raf(); updateSky(); GPU.begin('sweep'); POST.render(O.world, camera, rect); GPU.end(); GPU.poll(); }
      for (let i = 0; i < 12; i++) { await raf(); GPU.poll(); }
      const ms = GPU.take('sweep').sort((a, b) => a - b);
      await raf(); updateSky(); POST.render(O.world, camera, rect);
      const c = contrast(v);
      const coverage = await probe.measure(O.world, camera);
      rows.push({
        view: v.name, level, name: K.POST_LEVELS[level].name, passes: POST.lastPasses.length, firstFrameMs: +firstMs.toFixed(1),
        gpuMs: ms.length ? { n: ms.length, p50: +ms[ms.length >> 1].toFixed(3), p95: +ms[Math.floor(0.95 * (ms.length - 1))].toFixed(3), max: +ms[ms.length - 1].toFixed(3) } : null,
        coverage: +coverage.toFixed(4), ground: c, mode: POST.mode,
      });
    }
    // Ground contrast against "off", the picture without post-processing.
    const off = rows[rows.length - 1].ground?.std;
    for (const r of rows) r.contrastVsOff = off && r.ground ? +(r.ground.std / off).toFixed(3) : null;
    post.push(...rows);
  }
  fx.postSweep = post;
  // Water, from the lake's shore and from above, at one shadow and post level. The footprint is
  // the share of the finished picture that changes when the water is hidden: the same lakes
  // must show at every level.
  VQ.pin('post', 2, 0);
  const grab = () => {
    if (!gl) return null;
    const x = Math.round(rect[0] * pr), y = Math.round(rect[1] * pr), w = Math.round(rect[2] * pr), h = Math.round(rect[3] * pr);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px;
  };
  let shore = null;
  for (let d = 0; d < 1500 && shore === null; d += 4) if (WATER.levelAt(START.x - d, START.z) !== null) shore = START.x - d;
  const wviews = shore === null ? [] : [
    { name: 'lakeside', at: [shore + 30, F.height(shore + 30, START.z) + 1.8, START.z], look: [shore - 200, -24, START.z - 20] },
    { name: 'over the lake', at: [shore + 40, 60, START.z + 40], look: [shore - 160, -24, START.z - 60] },
  ];
  const wrows = [];
  for (const v of wviews) {
    camera.position.set(...v.at); camera.lookAt(...v.look);
    for (let level = 0; level < K.WATER_LEVELS.length; level++) {
      VQ.pin('water', level, 0);
      const draw = () => { updateSky(); O.water.update(camera, rect, performance.now() / 1000); POST.render(O.world, camera, rect); };
      const t0 = performance.now();
      draw(); syncFrame();
      const firstMs = performance.now() - t0;
      for (let i = 0; i < 20; i++) { await raf(); draw(); }
      GPU.poll(); GPU.results.length = 0;
      for (let i = 0; i < 60; i++) { await raf(); GPU.begin('sweep'); draw(); GPU.end(); GPU.poll(); }
      for (let i = 0; i < 12; i++) { await raf(); GPU.poll(); }
      const ms = GPU.take('sweep').sort((a, b) => a - b);
      await raf(); draw(); const withWater = grab();
      O.water.group.visible = false; POST.render(O.world, camera, rect); const without = grab(); O.water.group.visible = true;
      let changed = 0, n = 0;
      if (withWater && without) for (let i = 0; i < withWater.length; i += 4 * 3) { n++; if (Math.abs(withWater[i] - without[i]) + Math.abs(withWater[i + 1] - without[i + 1]) + Math.abs(withWater[i + 2] - without[i + 2]) > 24) changed++; }
      const coverage = await probe.measure(O.world, camera);
      wrows.push({
        view: v.name, level, name: K.WATER_LEVELS[level].name, firstFrameMs: +firstMs.toFixed(1),
        gpuMs: ms.length ? { n: ms.length, p50: +ms[ms.length >> 1].toFixed(3), p95: +ms[Math.floor(0.95 * (ms.length - 1))].toFixed(3), max: +ms[ms.length - 1].toFixed(3) } : null,
        coverage: +coverage.toFixed(4), footprint: n ? +(changed / n).toFixed(4) : null, mode: O.water.mode,
      });
    }
  }
  fx.waterSweep = { shore, rows: wrows };
  // Trees: from eye level and from the air, at each level, with the forest's share of the view
  // per distance band for Origin (models, then the canopy) and the baseline (models to 180 m).
  VQ.unpin('water', 0);
  let wood = null, best = -1;
  for (let x = START.x - 600; x <= START.x + 600; x += 24) for (let z = START.z - 600; z <= START.z + 600; z += 24) {
    if (wetBank(x, z)) continue;
    const v = K.forestDensity(x, z, F.height(x, z), FOREST);
    if (v > best) { best = v; wood = [x, z]; }
  }
  const pviews = [
    { name: 'in the forest', at: [wood[0] - 90, F.height(wood[0] - 90, wood[1] + 20) + 1.8, wood[1] + 20], look: [wood[0], F.height(wood[0], wood[1]) + 6, wood[1]] },
    { name: 'eye level', at: [START.x, F.height(START.x, START.z) + 1.8, START.z], look: [wood[0], F.height(wood[0], wood[1]) + 4, wood[1]] },
    { name: 'from the air', at: [START.x, F.height(START.x, START.z) + 140, START.z], look: [START.x + (wood[0] - START.x) * 3, F.height(wood[0], wood[1]), START.z + (wood[1] - START.z) * 3] },
  ];
  const prows = [];
  for (const v of pviews) {
    camera.position.set(...v.at); camera.lookAt(...v.look);
    const lrect = split === 'x' ? [0, 0, W / 2, Hh] : [0, Hh / 2, W, Hh / 2];
    const settle = () => { for (let i = 0; i < 60; i++) { fillPlants(camera.position.x, camera.position.z); O.plants.sync(camera.position.x, camera.position.z); L.plants.sync(camera.position.x, camera.position.z); O.canopyLadder.update(camera.position.x, camera.position.z, { maxVertices: 1e9 }); O.canopy.sync(); } };
    for (let level = 0; level < K.PLANT_LEVELS.length; level++) {
      VQ.pin('plants', level, 0);
      settle(); O.canopy.setHole(camera.position.x, camera.position.z, K.PLANT_LEVELS[level].trees);
      const draw = () => { updateSky(); O.plants.setTime(performance.now() / 1000); O.water.update(camera, rect, performance.now() / 1000); POST.render(O.world, camera, rect); };
      const t0 = performance.now();
      draw(); syncFrame();
      const firstMs = performance.now() - t0;
      for (let i = 0; i < 20; i++) { await raf(); draw(); }
      GPU.poll(); GPU.results.length = 0;
      for (let i = 0; i < 60; i++) { await raf(); GPU.begin('sweep'); draw(); GPU.end(); GPU.poll(); }
      for (let i = 0; i < 12; i++) { await raf(); GPU.poll(); }
      const ms = GPU.take('sweep').sort((a, b) => a - b);
      const coverage = await probe.measure(O.world, camera);
      const veg = VPROBE.measure(O.world, camera, [O.plants.group, O.canopy.group], VEG_MAX, VEG_BANDS);
      prows.push({
        view: v.name, level, name: K.PLANT_LEVELS[level].name, firstFrameMs: +firstMs.toFixed(1), instances: [...O.plants.stats.instances],
        gpuMs: ms.length ? { n: ms.length, p50: +ms[ms.length >> 1].toFixed(3), p95: +ms[Math.floor(0.95 * (ms.length - 1))].toFixed(3), max: +ms[ms.length - 1].toFixed(3) } : null,
        coverage: +coverage.toFixed(4), shares: veg.map((b) => b.share),
      });
    }
    // The baseline at the same view, and its GPU time.
    GPU.poll(); GPU.results.length = 0;
    for (let i = 0; i < 60; i++) { await raf(); GPU.begin('sweepL'); updateSky(); B.render(L.world, camera, lrect); GPU.end(); GPU.poll(); }
    for (let i = 0; i < 12; i++) { await raf(); GPU.poll(); }
    const lms = GPU.take('sweepL').sort((a, b) => a - b);
    prows.push({ view: v.name, level: 'baseline', name: TYPICAL_PLANTS.name, instances: [...L.plants.stats.instances], gpuMs: lms.length ? { n: lms.length, p50: +lms[lms.length >> 1].toFixed(3) } : null,
      shares: VPROBE.measure(L.world, camera, [L.plants.group], VEG_MAX, VEG_BANDS).map((b) => b.share) });
  }
  fx.plantSweep = { wood, density: +best.toFixed(3), bands: VEG_BANDS, rows: prows };
  fillPlants(START.x, START.z); streamPlants(START.x, START.z);
  VQ.unpin('plants', 0);
  fx.aoCheck = await aoCheck();
  fx.weatherSweep = await weatherSweep(raf, rect);
  // The same crowd twice: of models, then of the procedural rigs they replace.
  fx.crowdSweep = await crowdSweep(raf, rect, true);
  fx.crowdSweepRigs = await crowdSweep(raf, rect, false);
  fx.particleSweep = await particleSweep(raf, rect);
  fx.surfaceSweep = await surfaceSweep(raf, rect);
  fx.lightSweep = await lightSweep(raf, rect);
  VQ.reset(0);
  SKY.fixed = null; WX.fixed = null;
  // Back to automatic: the rig is rebuilt with new shadow maps. Draw that once here and record
  // it, so the tour's first frame does not also carry it.
  const t0 = performance.now();
  updateSky(true); POST.render(O.world, camera, rect); syncFrame();
  fx.resetFrameMs = +(performance.now() - t0).toFixed(1);
  for (let i = 0; i < 10; i++) { await raf(); updateSky(); POST.render(O.world, camera, rect); }
  GPU.poll(); GPU.results.length = 0;
  fx.sweep = out;
}
// Audio starts first, as before the sweep existed: creating the audio graph takes over 100 ms
// (recorded), which would otherwise land in the tour's first measured frame.
if (BENCH) { const s0 = performance.now(); SPA.start(); fx.audioStartMs = +(performance.now() - s0).toFixed(1); if (Q.get('sweep') !== 'off') await fxSweep(); start(); }
})();
