# Integration guide

Each section adds one capability to a three.js game. Sections stand alone: pick the ones you
need. Code uses the browser kit (`const K = window.OriginEngineKit`); with TypeScript, import
the same names from `packages/<name>/src` (see [Getting started](getting-started.md#b-typescript-sources)).

Every snippet follows the real integrations in `examples/showcase/showcase.js` and
`examples/voxel/voxel.js`, which are the reference to read when something here is unclear.

**Contents**

1. [Renderer backend and worlds](#1-renderer-backend-and-worlds)
2. [A horizon that is never blank](#2-a-horizon-that-is-never-blank)
3. [Resident grass](#3-resident-grass)
4. [Voxel worlds, digging and collision](#4-voxel-worlds-digging-and-collision)
5. [Generation in Web Workers](#5-generation-in-web-workers)
6. [Zero settings: no graphics menu](#6-zero-settings-no-graphics-menu)
7. [Moments and game-event readiness](#7-moments-and-game-event-readiness)
8. [Memory per device and per zone](#8-memory-per-device-and-per-zone)
9. [Choosing between strategies](#9-choosing-between-strategies)
10. [Measuring visual completeness](#10-measuring-visual-completeness)
11. [Sound](#11-sound)
12. [Multiplayer](#12-multiplayer)
13. [The headless engine core](#13-the-headless-engine-core)
14. [Integrating into an existing game: checklist](#14-integrating-into-an-existing-game-checklist)

---

## 1. Renderer backend and worlds

`ThreeBackend` wraps three.js for WebGL 2 or WebGPU and knows how to draw every engine
structure. You supply three.js through `load`, so the engine and your game share one copy.

```js
const B = await K.ThreeBackend.create({
  canvas,                           // your <canvas>
  requested: 'auto',                // 'webgl2' | 'webgpu' | 'auto'
  load: async (backend) => backend === 'webgpu' ? THREE_WEBGPU : THREE,
  antialias: true,
  pixelRatio: Math.min(devicePixelRatio, 1.75),
});
console.log(B.backend, B.reason);  // which backend started, and why
```

`'auto'` uses WebGL 2, the qualified default, unless WebGPU is requested and its device
survives a startup check; if WebGPU fails it falls back to WebGL 2 and says why in
`B.reason`.

A **world** is a scene with sky, fog and lights:

```js
const world = B.createWorld({
  fog: '#d99a8a', fogNear: 260, fogFar: 2400,
  sky: { top: '#2a1d4d', mid: '#a2588a', horizon: '#ffb08a' },
  sun: { color: '#ffb27a', intensity: 2.8, position: [-300, 180, -600] },
  hemi: { sky: '#ffd2b0', ground: '#3a2a4a', intensity: 2.6 },
});
// world.scene, world.sky, world.sunLight, world.hemiLight are plain three.js objects.
```

Render with an explicit rectangle (x, y from the bottom-left, width, height in CSS pixels):

```js
B.setSize(innerWidth, innerHeight);
B.render(world, camera, [0, 0, innerWidth, innerHeight]);
```

Views connect engine data to three.js meshes. Each has a `sync()` you call once per frame
after updating the data; it uploads only what changed:

| View | Source | Created with |
|---|---|---|
| `LadderView` | `HorizonLadder` | `B.ladderView(world, ladder, material?)` |
| `GrassView` | `GrassField` | `B.grassView(world, field)` |
| `VoxelView` | `VoxelWorld` | `B.voxelView(world, voxels)` |
| `ChunkView` | `ChunkStreamer` (baseline) | `B.chunkView(world, streamer)` |
| `TerrainMeshView` | a single terrain mesh | `B.terrainMeshView(world)` |

---

## 2. A horizon that is never blank

```js
const surface = K.makeSurface({ seed: 7 });          // height, colour and grass density
const ladder = new K.HorizonLadder(spawn.x, spawn.z, {
  height: surface.height,
  color: surface.color,
  levels: 6,          // nested grids; each twice as wide as the one inside
  gridCells: 64,      // quads per side per level (even)
  baseSpacing: 2,     // metres between vertices in the finest level
});
const groundView = B.ladderView(world, ladder);

// every frame
ladder.update(player.x, player.z, { maxVertices: 4096 });  // or { maxMs: 1 }
groundView.sync();
```

Rules the ladder enforces for you:

- All levels are built at construction, **coarsest first**. The coarsest is never removed.
- A level that needs to move is rebuilt into a pending buffer inside the budget and **swapped
  only when complete**. Nothing is unloaded before its replacement exists.
- When the coarsest level must move it goes first, so the horizon margin is never used up.

Useful queries: `ladder.covers(x, z)`, `ladder.detailAt(x, z)` (0 is finest),
`ladder.horizon()` (radius guaranteed covered), `ladder.pendingLevels()`.

Use your own terrain: `height` and `color` are any functions of world position.

---

## 3. Resident grass

```js
const field = new K.GrassField({
  height: surface.height,
  density: surface.density,   // 0 = bare (roads, rock, water)
  cellSize: 12,
  radius: 64,                 // kept filled around the player
  bladesPerCell: 240,
  seed: 7,
});
field.update(spawn.x, spawn.z, { maxCells: 1e9 });   // fill once at spawn
const grassView = B.grassView(world, field);

// every frame: nearest cells first, biased toward where the player is heading
field.update(player.x, player.z, { maxCells: 2 /* or maxMs: 1 */ }, velocity.x, velocity.z);
grassView.sync(player.x, player.z, 12);
```

Why grass is already there when the player stops: cells are generated from world
coordinates only, kept while in range, and the fill queue is re-ordered but never thrown
away when the player moves.

Reduce cost without holes: `grassView.sync(x, z, cellSize, { radius: 40, keep: 0.3 })` draws
30% of blades beyond 40 m. `field.setBladesPerCell(n)` changes density and keeps old cells
drawn until replacements are ready. `field.coverage(x, z, 40)` reports the share of nearby
cells on screen.

---

## 4. Voxel worlds, digging and collision

A voxel world is a signed-density field (terrain, caves, edits) meshed with surface nets
into a **voxel clipmap**: nested levels, coarsest first, swapped only when complete.

```js
const SPEC = { seed: 7 };
const field = K.makeVoxelField(SPEC);                 // density, height, caves
const voxels = new K.VoxelWorld({ spec: SPEC, levels: 5, cells: 16, baseVoxel: 1, radius: 2 });
const voxelView = B.voxelView(world, voxels);

// Beyond the voxel area, a horizon ladder fills the distance, with a hole cut where voxels are.
const hole = B.holedGroundMaterial();
const far = new K.HorizonLadder(spawn.x, spawn.z, { height: field.height, color: surface.color, levels: 4, gridCells: 64, baseSpacing: 16 });
const farView = B.ladderView(world, far, hole.material);

// every frame
voxels.protect = [{ x: player.x, z: player.z, r: 24 }];  // never thin detail here
voxels.update(player.x, player.y, player.z, { ms: 1.2, maxInFlight: 6 });
far.update(player.x, player.z, { maxVertices: 4096 });
farView.sync(); voxelView.sync();
hole.setHole(voxels.coverSquare());
```

Digging and building:

```js
voxels.edit({ x, y, z, r: 2.8, op: 'remove' });   // or op: 'add'
let collision = new K.VoxelCollision(field, voxels.edits);  // rebuild after edits
const groundY = collision.groundY(x, z);           // solid ground, from the field, not a mesh
```

Edited chunks keep drawing their old mesh until the rebuilt one is ready, so the ground
changes without ever opening. `voxels.stats` reports `ready`, `desired`, `uncovered` and
`missingNear`.

---

## 5. Generation in Web Workers

Terrain levels, grass cells and voxel chunks can be built off the main thread. The pool
spawns workers from the kit's own source, so nothing extra is downloaded.

```js
const POOL = K.GenerationPool.browser(K.source, { size: 3 });
if (POOL.healthy) {
  ladder.builder = POOL.ladderBuilder({ seed: 7 });
  field.builder = POOL.grassBuilder({ seed: 7 }, 12, 7);
  voxels.builder = POOL.voxelBuilder();
}
// every frame, after the updates:
POOL.tick();
```

If workers are unavailable or crash, `POOL.healthy` turns false and the systems build on the
main thread with identical output (this is tested). Results arrive as transferable buffers,
so nothing is copied.

---

## 6. Zero settings: no graphics menu

The engine picks and adjusts detail by itself. Your game describes a **detail ladder**
(richest first) of optional detail only; ground and gameplay are never on it.

```js
const LADDER = [
  { scale: 1.0, min: 0 }, { scale: 0.85, min: 0 }, { scale: 0.72, min: 1 },
  { scale: 0.6, min: 1 }, { scale: 0.5, min: 2 },
];
function applyLevel(level) {                     // what a level means is up to your game
  B.renderer.setPixelRatio(basePixelRatio * LADDER[level].scale);
  voxels.minLevel = LADDER[level].min;
}
```

**1. Device class** (coarse: GPU tier, cores, memory, form factor, power; nothing that
identifies a person):

```js
const signals = await K.readSignals(B.renderer.getContext());
const CLASS = K.deviceClass(signals);           // e.g. "desktop-mid"
```

**2. Starting level**: the player's own saved level, then a signed collective prior if they
opted in, then a built-in default:

```js
const start = await K.startingProfile(CLASS, LADDER.length, { own: zones.arrivalLevel('*') });
```

**3. Calibration during loading.** Each probe renders one real frame at a level and returns
its cost; run it while a loading screen or intro is up:

```js
const cal = new K.Calibrator({
  length: LADDER.length, start: start.level, targetMs: 16.7, frames: 3,
  probes: views.map((v) => (level) => {
    applyLevel(level); placeCamera(v);
    const t0 = performance.now(); B.render(world, camera, fullRect);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); // wait for the GPU
    return performance.now() - t0;
  }),
});
// call cal.step() once per loading frame until it returns true, then:
const result = cal.result();                    // { level, costs, reason }
```

**4. The governor**, every frame while playing:

```js
const G = new K.ZeroSettings({ length: LADDER.length, start: result.level, zones, thermal: new K.ThermalEstimator() });
// each frame:
const change = G.frame({
  t: clockMs, frameMs, workMs,                  // rAF delta and CPU work this frame
  angularSpeed, cut, ui: menuOpen,              // moments that hide a change
  zone: K.gridZone(player.x, player.z),
  nextZone,                                     // { zone, etaMs } if heading into a new zone
  referenceMs,                                  // K.referenceKernel(repeat) every ~12 frames, for heat
  power: { charging, level },
});
if (change) console.log(change);                // { from, to, maskedBy, reason }
applyLevel(G.level);
```

What the governor does:

- Scores frames the way players feel them (P95/P99 consistency and latency first).
- Proposes richer or lighter levels, but the **change masker** applies a change only during a
  fast turn, a camera cut, a loading screen or an open menu, one step at a time, and never
  flips back within the hysteresis window.
- On battery or when the device runs warm (detected from a fixed reference kernel, not from
  scene cost) it holds a sustainable 30 FPS instead of 60-then-throttle.
- Remembers each zone's settled level and arrives at it next time.

**Attention:** protect detail where the player is looking.

```js
const ATT = new K.AttentionMap();
ATT.targets = [{ x: player.x, y: player.y, z: player.z, weight: 3, radius: 12 }];
// pass ATT.importance to VoxelWorld as options.attention
```

---

## 7. Moments and game-event readiness

Tell the governor what is happening; each moment has its own priorities (combat favours
responsiveness, exploration favours scenery, menus save power):

```js
G.moments.declare('combat', clockMs, 10000);   // or let it infer from workload signals
```

Prepare the destination of a teleport, a boss arena or a city **before** the player arrives:

```js
const ready = new K.EventReadiness({
  prepare: (e) => voxels.prepare(e.id, e.x, e.y, e.z),
  residency: (e) => voxels.readiness(e.x, e.y, e.z),       // 0..1 built
  groundAt: (e) => collision.groundY(e.x, e.z),            // from collision, not a mesh
  warmShaders: () => { B.renderer.compile?.(world.scene, camera); return true; },
  reserve: (e) => { /* hold one level of headroom for arrival */ },
  release: (e) => voxels.cancelPrepare(e.id),
});
ready.schedule({ id: 'tp1', kind: 'teleport', x, y, z, at: clockMs + 3000 }, clockMs);
// each frame: ready.tick(clockMs);
if (ready.canArrive('tp1')) ready.arrive('tp1', clockMs);   // ground, chunks and shaders are ready
```

`ready.log` records each phase (residency, collision, shaders, budget, ready, arrived) with
its time, for display or diagnostics.

---

## 8. Memory per device and per zone

Learning is stored locally, signed with a key that belongs to the device, so a tampered or
foreign save is refused and play simply starts fresh.

```js
// one key pair per device: generate once, keep the private CryptoKey in IndexedDB
const keys = await K.generateSigningKeys();            // { publicKey, privateKey }

const zones = new K.ZoneMemory(CLASS);
await zones.load(localStorage, keys.publicKey);         // { ok, reason }
// ... play ...
zones.record('*', G.level, p99FrameMs);
await zones.save(localStorage, keys.privateKey);
await zones.forget(localStorage);                       // "Forget what it learned"
```

The same pattern stores the adaptive learner (`LearnerMemory`, below). Sync across devices
is opt-in and carries performance data only (`exportForSync` / `importFromSync`).

---

## 9. Choosing between strategies

When a system has several ways to do the same job (full grass vs reduced far grass, tiles vs
clipmap), a **controller** picks one from measured cost. Strategies that fail a quality
contract (holes, frozen gameplay) are disqualified before they are ever tried.

```js
// The deterministic rule controller: richest strategy that fits the budget.
const rule = new K.RuleController({ ladder: ['grass.full', 'grass.lod'], budgetMs: 1.2, upAfter: 10 });
rule.observe(rule.current, measuredMs);
const { strategyId, reason } = rule.choose();

// The adaptive learner: predicts each strategy's cost from scene features.
const learner = new K.AdaptiveLearner({ features: 2, limitMs: 16.7 });
learner.observe({ workload: 'grass', strategyId, features: [blades / 5e4, altitude / 150], frameMs: measuredMs, qualityOk: true });
const choice = learner.choose('grass', ['grass.full', 'grass.lod'], features, current);

// Persist the learner:
const mem = new K.LearnerMemory(localStorage, keys);
await mem.save(learner, CLASS);  await mem.load(learner, CLASS);
```

Machine learning is kept only where it measurably beats the rule controller:
`K.gateMachineLearning(scenarios)` returns which one to use, and the browser build uses the
result of `npm run bench:section14`. Today the rule controller wins for grass, so grass uses
it. Every choice carries a `reason`; `learner.pin(workload, id)` and `reset()` undo choices.

---

## 10. Measuring visual completeness

Do not assume coverage; measure it from rendered pixels.

```js
const probe = new K.CoverageProbe(B, { width: 96, maxDistance: 1500 });
probe.resize(camera.aspect);
const share = await probe.measure(world, camera);   // 0..1 of pixels that must show ground and do
```

For voxel worlds with edits, pass `expectAsync` so the probe's expectation follows digs (see
`examples/voxel/voxel.js`). For routes, `K.auditRoute(samples)` returns defects such as
`missing terrain at x,z`, and `K.imageDelta(a, b)` compares two captures.

---

## 11. Sound

Procedural ambience, synthesised with Web Audio, no audio files:

```js
const sound = new K.Ambience();
startButton.onclick = () => sound.start();             // must be a user gesture
// every frame:
sound.update({ speed, altitude, weather: 'clear' | 'rain' | 'storm', surface: 'grass', daylight: 1 }, dtSeconds);
sound.trigger('dig');      // also 'teleport', 'arrive', 'thunder'
sound.setMuted(true);      // mute is a pin
```

Footsteps follow ground speed (hoofbeats above 12 m/s), wind and a flight drone follow speed
and height, rain and thunder follow weather, birds sing on calm clear days. Without an audio
device every call is a silent no-op.

---

## 12. Multiplayer

The **realm** is authoritative: it owns movement, collision, digging and progress. Clients
send intent, predict locally, and are corrected.

**Server (Node 22+):**

```bash
npm run server -- --port 8787 --data .realm      # metrics at http://127.0.0.1:8787/metrics
```

or from code:

```ts
import { RealmServer } from "./origin-engine/packages/server/src/server.ts";
import { FileStore } from "./origin-engine/packages/server/src/journal.ts";
const server = new RealmServer({ spec: { seed: 7 }, port: 8787, store: new FileStore(".realm") });
await server.listen();
```

**Client (browser):**

```js
const client = new K.RealmClient({ url: 'ws://127.0.0.1:8787', name: 'ada', reconnect: true });
client.events.rejected = (edit, reason) => console.log('refused', reason);   // rolled back for you
client.connect();
// every frame:
client.update(dtMs, { mx, mz, jump, yaw });       // intent, not position
client.edit('remove', x, y, z, 2.8);              // shown at once, confirmed or rolled back
const others = client.players();                  // interpolated, from your interest set
const world = client.worldEdits();                // only committed edits change the world
```

**In-page realm** (no server; the same host and protocol over a simulated link, used by the
voxel showcase):

```js
const realm = new K.LocalRealm({ spec: { seed: 7 }, spawn: [0, 0] }, 7);
realm.link = { latencyMs: 30, jitterMs: 10, loss: 0 };
realm.start();
const c = new K.RealmClient({ url: 'local', socket: (u) => realm.socket(u) });
```

What the realm guarantees: interest management (nearest first, tiered update rates),
dig rules (reach, rate, spawn protection, never inside a player, conflict detection),
progress written to disk before it is acknowledged, and recovery from loss, latency spikes,
cut connections and server crashes with nothing lost or applied twice.

---

## 13. The headless engine core

`OriginEngine` runs the service registry (observability, scheduler, strategies, learner,
terrain, vegetation, streaming, residency, recovery and more) without a renderer. It is used
for tests, tools and server-side simulation.

```ts
import { OriginEngine } from "./origin-engine/packages/core/src/index.ts";
const engine = await OriginEngine.create({
  targetFPS: 60, optimization: "adaptive", visualIntegrity: "strict",
  localLearning: true, collectiveLearning: false,
});
await engine.loadWorld({ name: "Canopyrest", seed: 35, dungeons: [] });
engine.setPose({ x: 0, y: 0, z: 0, yaw: 0, speed: 12, vx: 0, vz: -12 });
const report = engine.step(1 / 60);       // frame report: strategies, coverage, bottleneck
const snap = engine.snapshot();           // full state for the developer studio
engine.pinStrategy("terrain", "terrain.tiles");
await engine.dispose();
```

Add your own service by implementing `EngineService` (`initialize`, `update`, `getHealth`,
`getMetrics`, `dispose`) and passing it in `OriginEngine.create(config, { services: [...] })`.

---

## 14. Integrating into an existing game: checklist

1. **Start with measurement.** Add the `CoverageProbe` and a frame-time log to your current
   game and record a baseline route.
2. **Replace distant terrain** with a `HorizonLadder` (section 2). Keep your near terrain if
   you must; cut a hole with `holedGroundMaterial` where it is.
3. **Replace grass** with `GrassField` (section 3).
4. **Voxel games:** move chunk meshing to `VoxelWorld` and the worker pool (sections 4–5).
5. **Define your detail ladder** with optional detail only, then add calibration and the
   governor (section 6). Remove the graphics menu, or keep it as pins for advanced players.
6. **Declare moments and schedule teleports** (section 7).
7. **Add memory** (section 8) so the second session starts tuned.
8. **Re-run the baseline route** and compare with pixels, not by eye.

Do not:

- put ground, collision or anything gameplay depends on into the detail ladder;
- change levels outside the masker (players notice);
- trust a mesh for collision or arrival checks; use the field or collision data;
- ship telemetry or collective learning without the player's opt-in.
