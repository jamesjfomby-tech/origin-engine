# Origin Engine

Open-source autonomous learning game engine.

Founded by Dr. James Fomby. Developed by AIPOSTLE.

**Players never open a graphics menu again.** Origin Engine starts tuned for each device, adapts to the moment, remembers each player and place, and explains its choices (see section 24 of the spec).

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

Node.js 22 or newer. No install step is required to run the tests.

```bash
npm test
npm run example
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
