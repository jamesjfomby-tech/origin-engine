# Origin Engine

Open-source autonomous learning game engine.

Founded by Dr. James Fomby. Developed by AIPOSTLE.

**Players never open a graphics menu again.** Origin Engine starts tuned for each device, adapts to the moment, remembers each player and place, and explains its choices (see section 24 of the spec).

## Documentation

- **[Getting started](docs/guide/getting-started.md)**: what the engine does, how to run it, and your first integration in a three.js scene.
- **[Integration guide](docs/guide/integration.md)**: every capability, one section each (horizon, grass, voxels, workers, zero settings, memory, sound, multiplayer).
- **[Architecture](docs/architecture/README.md)**: how the systems connect, with diagrams.
- **[Package reference](docs/reference/packages.md)** and **[glossary](docs/glossary.md)**.
- Live demos: [side-by-side showcase](https://jamesjfomby-tech.github.io/origin-engine/) · [voxel world](https://jamesjfomby-tech.github.io/origin-engine/voxel.html).

Origin Engine measures its own frame, refuses optimizations that break visual completeness or gameplay correctness, and switches only among qualified strategies. It runs with no cloud connection. Collective learning is a later, opt-in slice and is not applied at runtime in this release.

```ts
import { OriginEngine } from "@origin-engine/core";

const engine = await OriginEngine.create({
  targetFPS: 60,
  optimization: "adaptive",
  visualIntegrity: "strict",
  localLearning: true,
  collectiveLearning: false,
});

await engine.loadWorld("./world.json");
engine.start();
```

This repository is version **0.5.0**. Slices 01–28 and 31–35 have working code and tests in this repo. NASA-AMMOS `3d-tiles-renderer` is bundled and stays off unless a world sets `tilesetUrl`. Slices 00, 29, and 30 do not claim an OrigOath checkout or a physical device lab. See [docs/SLICE_STATUS.md](docs/SLICE_STATUS.md).

## Requirements

Node.js 22 or newer.

```bash
npm install            # three.js (MIT) for the renderer, esbuild for the browser build
npm test
npm run example
npm run build:browser  # dist/showcase.html and dist/voxel.html: one file each, no network
```

## What 0.1 actually does

- Service registration, dependency order, cancellation, and controlled recovery if initialization fails.
- Per-method timings and a slow-frame trace that names the service and method.
- Bottleneck classification for CPU, GPU, memory, network, and queue pressure, including downstream symptoms.
- Strategy contracts. A faster strategy that drops ground cover is disqualified. Pins reproduce a configuration.
- CPU budgets that cannot starve essential work.
- Continuous terrain from one world-space height function, recentered as a stitched grid. Coverage stays 1 along walk, mounted travel, and yaw changes.
- Biome weights in global coordinates, so a tile edge is not a material seam.
- Deterministic grass that stays resident across a warp.
- Predictive streaming that always keeps a coarse horizon and cancels obsolete requests.
- Protected residency. Ground resources are not evicted to satisfy a byte budget.
- Frame pacing that sheds optional vegetation density and does not open holes in the ground.
- Local learning from measured samples. It is deterministic, reversible, and ignored when optimization is off.
- Dungeon readiness. Entry stays closed until collision, shaders, and rooms are marked ready.
- Heightfield movement, a uniform-grid collision query, and snapshot reconciliation under reordered inputs.

## Phase 1 (in progress after 0.5)

- **A real renderer.** `ThreeBackend` (`packages/renderer/src/three.ts`) draws the horizon ladder, resident grass, terrain meshes and the lighting plan with three.js on WebGL 2. WebGPU is available behind the backend selector and falls back to WebGL 2, with the reason shown, if its device fails.
- **Generation in Web Workers.** `GenerationPool` (`packages/workers`) builds ladder levels and grass cells off the main thread and transfers the buffers. If workers crash or are missing, generation continues on the main thread.
- **Browser benchmarks.** `npm run bench:browser` drives the showcase in Chromium and writes FPS, P95/P99 frame time, stalls, main-thread streaming and pixel-measured coverage to `benchmarks/browser/`.
- **Section 14 comparison.** `npm run bench:section14` measures the static baseline, a deterministic controller and the learner. For grass drawing the learner did not beat the deterministic controller, so machine learning is off there.

Results so far come from headless Chromium with software rendering (SwiftShader) on a 4-core cloud VM, not reference hardware.

## Phase 2: voxel worlds and zero settings

- **Voxel world.** `packages/voxel` holds a signed-density field with caves and edits, surface-nets meshing in workers, and `VoxelWorld`, a voxel clipmap that follows the horizon-ladder rules: coarsest first, swap only when complete, keep old meshes until edits rebuild. A horizon impostor fills the distance. `VoxelCollision` answers ground and ray queries from the same field.
- **Zero settings.** `packages/experience` identifies a coarse device class, starts from the best known profile, calibrates during loading, masks changes behind turns and UI, prepares game events ahead of time, and remembers zones per device (signed, local, can be forgotten).
- **Voxel showcase.** `dist/voxel.html` tours a voxel world beside a typical single-LOD chunk streamer under the same budget. `npm run bench:voxel` measures it over two visits. On SwiftShader, Origin's pixel-measured ground stayed at or above 0.994 with no missing near chunks; the typical streamer fell to 0.017–0.049 after a teleport.

## New in 0.5

- **Resident grass** (`packages/vegetation/src/field.ts`). World-anchored cells, nearest-first fill, no queue restarts. Grass is already there when the player stops.
- **Horizon ladder** (`packages/terrain/src/horizon.ts`). Nested clipmap grids with the coarsest level built first and never removed. No level is dropped before its replacement is complete, so the distance is never blank.
- **Adaptive learner** (`packages/intelligence/src/adaptive.ts`). Predicts each strategy's cost from what is on screen, re-explores when the device drifts, and keeps quality, pin and frame-limit rules.
- **Learner memory** (`packages/intelligence/src/memory.ts`). What the engine learns is signed and saved per device and per zone, and restored on the next launch, so it never starts from the beginning. Bad or tampered saves are refused and play starts fresh.
- **Real signatures** (`packages/intelligence/src/signing.ts`). Ed25519 for collective policies and hardware profiles.
- **Browser kit and showcase.** `npm run build:browser` writes `dist/origin-engine.browser.js` (no bundler, no install) and `dist/showcase.html`, a side-by-side benchmark against the usual streaming pattern under the same per-frame budget.

The two baselines the showcase and tests compare against (`RebuildingGrass`, `ChunkStreamer`) are kept for benchmarks only.

## Layout

`packages/` holds the runtime. `examples/hello-world` steps the engine without a browser. `tests/foundation.test.ts` is the acceptance suite for this release. The master specification lives in `docs/architecture/MASTER_SPEC.md`.

## License

Apache License 2.0. See [LICENSE](LICENSE).
