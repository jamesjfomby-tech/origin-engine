# Getting started

This page gets you from nothing to Origin Engine running, then to your first integration in
your own three.js scene. Each step is short. The [integration guide](integration.md) covers
every capability in depth, and the [architecture](../architecture/README.md) explains how it
all works inside.

## 1. What Origin Engine does, in one minute

Most open-world engines ask players to pick graphics settings, then stream the world in
chunks. When the device can't keep up, players see a **blank horizon**, **grass popping
in**, or **holes in the ground**.

Origin Engine works differently:

| Problem | What Origin does |
|---|---|
| Blank distance | A **horizon ladder** of nested terrain grids. The coarsest is built first and never removed; a grid is swapped only when its replacement is complete. |
| Grass pop-in | **Resident grass**: world-anchored cells, nearest first, never restarted when the player moves. |
| Holes in voxel worlds | A **voxel clipmap** that follows the same rules; edited chunks keep their old mesh until the new one is ready. |
| Settings menus | **Zero settings**: the engine measures the device during loading, picks a detail level, and adjusts it while playing, only at moments the player can't notice. |
| Forgetting every launch | **Signed memory** per device and per world zone, stored locally. |
| Frame hitches from generation | **Web Workers** build terrain, grass and voxel chunks off the main thread. |

Three rules are never broken, however much faster breaking them would be:

1. **Visual completeness:** ground, terrain and dungeon geometry are never dropped for speed.
   Only optional detail (grass density, distant detail, shadows) is reduced.
2. **Gameplay correctness:** nothing changes authoritative movement, collision or progress.
3. **Explainability:** every adaptive decision records why it was made and can be undone.

## 2. Requirements

- **Node.js 22 or newer** (the engine runs its TypeScript directly with Node's type stripping;
  there is no compile step for development).
- **Git.**
- A browser with **WebGL 2** (all current desktop and mobile browsers). WebGPU is used when
  you ask for it and the device passes a startup check.
- Optional: **k6** for multiplayer load tests, **Playwright's Chromium** for browser
  benchmarks.

## 3. Get the code and run it

```bash
git clone https://github.com/jamesjfomby-tech/origin-engine
cd origin-engine
npm ci
npm test                 # the full test suite (no browser needed)
npm run build:browser    # writes dist/origin-engine.browser.js, dist/showcase.html, dist/voxel.html
```

Open `dist/showcase.html` or `dist/voxel.html` in a browser. Both are single files that
embed three.js and the engine, and load nothing from the network.

Other useful commands:

```bash
npm run example          # the headless engine core, prints a frame report
npm run server           # an authoritative realm server on ws://127.0.0.1:8787
npm run bench:browser -- --label mine   # benchmark the showcase in Chromium
npm run bench:voxel -- --label mine     # benchmark the voxel world
```

## 4. Three ways to use the engine

```mermaid
flowchart TD
  Q{"How is your game built?"}
  Q -->|"Plain script tags,<br/>or you want to try it fast"| K["Browser kit<br/>dist/origin-engine.browser.js<br/>window.OriginEngineKit"]
  Q -->|"TypeScript or a bundler<br/>(Vite, esbuild)"| T["Import the TypeScript sources<br/>packages/*/src"]
  Q -->|"You want to see it first"| D["Run the showcases<br/>dist/showcase.html, dist/voxel.html"]
```

### A. The browser kit (fastest)

`npm run build:browser` writes `dist/origin-engine.browser.js`. It is one classic script with
every browser-safe module. Loading it defines `window.OriginEngineKit`:

```html
<script src="origin-engine.browser.js"></script>
<script>
  const K = window.OriginEngineKit;
  console.log(K.version, Object.keys(K).length + ' exports');
</script>
```

The kit does not include three.js. You pass in your own copy (see step 5), so the engine
always uses the same three.js as your game.

### B. TypeScript sources

Add the repository to your project (for example as a git submodule) and import the source
files directly. Vite, esbuild and Node 22+ all read them as they are:

```ts
import { HorizonLadder } from "./origin-engine/packages/terrain/src/horizon.ts";
import { GrassField } from "./origin-engine/packages/vegetation/src/field.ts";
import { ThreeBackend } from "./origin-engine/packages/renderer/src/three.ts";
```

> Packages also carry names such as `@origin-engine/terrain`, but they are not on npm yet and
> some sub-paths (for example the three.js renderer and the network client) are not exported
> by name. Publishing is spec slice 40. Until then, import by path as above, which is how
> the engine's own tests do it.

## 5. Your first integration: a horizon that is never blank

This is the smallest useful integration: replace your terrain with a horizon ladder, drawn
by your own three.js. It works with the browser kit as written; with TypeScript, import the
same names.

```js
const K = window.OriginEngineKit;

// 1. A renderer backend around your canvas. `load` hands the engine your three.js.
const B = await K.ThreeBackend.create({
  canvas: document.querySelector('canvas'),
  requested: 'webgl2',               // 'auto' also tries WebGPU when it is safe
  load: async () => THREE,           // your three.js namespace
});

// 2. A world: scene, sky, fog and lights.
const world = B.createWorld({ fog: '#d99a8a', fogNear: 260, fogFar: 2400 });

// 3. The ground: any height function works. Here, the engine's own.
const height = (x, z) => K.sampleHeight(x, z, 7);
const surface = K.makeSurface({ seed: 7 });           // colours by height and slope
const ladder = new K.HorizonLadder(0, 0, { height, color: surface.color, levels: 6, gridCells: 64, baseSpacing: 2 });
const ground = B.ladderView(world, ladder);           // draws the ladder's grids

// 4. A camera and a frame loop.
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.3, 5000);
B.setSize(innerWidth, innerHeight);
let x = 0, z = 0;
function frame() {
  requestAnimationFrame(frame);
  z -= 1.5;                                           // fly forward
  const y = height(x, z) + 40;
  camera.position.set(x, y, z);
  camera.lookAt(x, y - 10, z - 100);
  ladder.update(x, z, { maxVertices: 4096 });         // a per-frame build budget
  ground.sync();                                      // upload whatever finished
  B.render(world, camera, [0, 0, innerWidth, innerHeight]);
}
frame();
```

What happens: the ladder builds every level once at the start (coarsest first), then rebuilds
levels as you move, a few rows per frame inside the budget. A level is only replaced when its
new grid is finished, so the horizon never goes blank, even if the budget is tiny.

> Always pass a full-screen rectangle to `B.render` when you render one view. The backend
> keeps the last viewport it was given, and the coverage probe uses a small one.

## 6. Add grass that is already there when you stop

```js
const grass = new K.GrassField({ height, cellSize: 12, radius: 64, bladesPerCell: 240, seed: 7 });
grass.update(0, 0, { maxCells: 1e9 });                 // fill everything once at spawn
const grassView = B.grassView(world, grass);

// in frame():
grass.update(x, z, { maxCells: 2 }, vx, vz);            // nearest first, biased toward travel
grassView.sync(x, z, 12);
```

## 7. Where to go next

- Voxel worlds with digging, zero-settings tuning, memory, workers, sound, multiplayer and
  the headless engine core: **[Integration guide](integration.md)**.
- How the systems talk to each other, with diagrams: **[Architecture](../architecture/README.md)**.
- The real integration code, end to end: `examples/showcase/showcase.js` and
  `examples/voxel/voxel.js`. Every technique in these docs is used there and measured.
