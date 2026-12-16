# Slice status — 0.5.0

A slice is verified when this repository contains a working implementation and an automated check. A row that names an external system says so. Those systems are not pretended.

| Slice | Capability | Status |
| --- | --- | --- |
| 00 | OrigOath source audit | Engine service owners are mapped and tested. OrigOath source is not in this repository, so extraction is not claimed. |
| 01 | Core orchestration | Verified. |
| 02 | Instrumentation | Verified. |
| 03 | Bottleneck diagnosis | Verified. |
| 04 | Strategy registry | Verified, including the six-stage pipeline. |
| 05 | Dynamic scheduling | Verified. Essential work is not starved. Streaming and vegetation have hard caps. |
| 06 | Continuous terrain | Verified. Coverage stays 1. |
| 07 | Predictive streaming | Verified for prediction, cancellation, and hierarchical refine. A world that asks for 3D Tiles without the package installed keeps the heightfield and says why. `3d-tiles-renderer` is a bundled optional dependency. It draws only when a world sets `tilesetUrl` and a WebGL camera is attached. The heightfield stays up otherwise. No planetary dataset is included. |
| 08 | Seamless materials | Verified. |
| 09 | Dungeon readiness | Verified as a gate. |
| 10 | Vegetation | Verified for deterministic placement (now keyed to world cells, so a warp cannot reshuffle blades), instance packing, wind, and impostors. Drawn in the browser by the three.js backend (`packages/renderer/src/three.ts`): one instanced mesh per resident cell, GPU wind on WebGL 2 and WebGPU. |
| 11 | Asset compiler | Verified. LOD is smaller and stays inside the source bounds. |
| 12 | Residency | Verified. |
| 13 | Shader preparation | Verified. Discovery plus warmup removes the measured first-use stall. |
| 14 | Lighting and weather | Verified. Weather cannot drop combat readability under 0.5. The three.js backend applies the light plan (key light, fog) in the showcase. Shadow maps are not drawn yet. |
| 15 | Crowds | Verified. Distance budgets cannot demote the selected target. |
| 16 | Animation and effects | Verified. Blending and a capped effect pool. |
| 17 | Physics and navigation | Verified. Heightfield collision plus a navigation graph that does not enter blocked cells. |
| 18 | Camera and accessibility | Verified. Camera stepping, remap, one-handed steer, motion scale, and a non-motion combat cue. |
| 19 | Frame pacing | Verified. Heat can raise pacing. Coverage does not drop. |
| 20 | Multiplayer | Verified headless: prediction, reconciliation, interest, loss, and committed progression across disconnect. No socket server. |
| 21 | Fault recovery | Verified. |
| 22 | Local learning | Verified. The adaptive learner now saves and warm-starts from signed per-device, per-zone memory (memory.ts), so learning never starts from the beginning. |
| 23 | Global optimization | Verified. A local win past the frame limit is refused. |
| 24 | Collective learning | Verified as an opt-in signed policy. Ed25519 signatures (signing.ts) for policies and hardware profiles; the FNV seal remains as a corruption checksum only. No network call. Off by default. |
| 25 | Visual QA | Verified. Coverage routes and image delta catch a known hole. |
| 26 | Engineering advice | Verified. Advice cites a trace and does not deploy code. |
| 27 | SDK | Verified. Config schema, plugin declaration, and a sample world that runs. |
| 28 | Security and privacy | Verified. Secret scan, license allow-list, and telemetry that stays empty without consent. |
| 29 | OrigOath integration | Gameplay preservation contract is tested. OrigOath content and production routes are not in this repository. |
| 30 | Hardware qualification | Report format and procedure are tested. This environment is not a physical device lab. |
| 31 | Publication | Verified. Public license, governance, and a README an outside developer can follow. |
| 32 | Resident grass | Verified. `GrassField` keeps world-anchored cells, fills nearest first inside a cell/ms budget, and never restarts its queue on movement. Under a one-cell-per-frame budget it holds 100% near coverage while walking; the rebuild-on-move baseline holds 5.7% and needs over 100 frames to fill after stopping. |
| 33 | Horizon ladder | Verified. `HorizonLadder` nests clipmap grids, builds the coarsest level first, and swaps a level only when its replacement is complete. At 60 m/s on a two-row-per-frame budget it shows 0 holes in 96,000 checks; a uniform-chunk baseline on the same vertex budget shows holes. |
| 34 | Adaptive cost prediction | Verified. `AdaptiveLearner` predicts each strategy's cost from scene features with forgetting least squares, explores by uncertainty, detects drift, honours pins, quality bans and the frame limit. On a varying-load benchmark it averages 4.28 ms against 5.09 ms for the best static choice and 5.90 ms for the averaging learner. Section 14 comparison (phase 1, browser): for grass drawing the learner (`chooseWithin`) was not measurably better than the deterministic `RuleController`, so machine learning is off for that workload (`benchmarks/browser/section14.json`). |
| 35 | Browser kit and showcase | Verified for build. `npm run build:browser` writes `dist/origin-engine.browser.js` and a single-file `dist/showcase.html` with no bundler. three.js is bundled locally for WebGL 2 and WebGPU, so the page loads nothing from the network. The showcase measures ground coverage from rendered pixels. |

| 37 | Worker execution (proposed, phase 1) | Terrain and grass verified; voxel meshing waits for slice 36. `GenerationPool` (`packages/workers`) runs ladder levels and grass cells in Web Workers and transfers the finished buffers; worker output is bit-identical to main-thread output. Same per-frame build budget either way. Crashed, hung or missing workers are replaced or, when none are left, the ladder and the field build on the main thread (tested). Browser (SwiftShader, 4 cores): Origin main-thread streaming P95 0.3 ms with workers vs 0.9 ms without at the loose budget; 7–12 of 3,183 frames exceed 2 ms in both modes, which a Node replay of the same route does not reproduce. Not yet measured on reference hardware. |

Rendering backend (section 23.3): `ThreeBackend` draws the horizon ladder, resident grass, TerrainService meshes and the lighting plan on WebGL 2 (default) or WebGPU (on request). A WebGPU device that fails or is lost on its first frame falls back to WebGL 2 and reports why. WebGPU has not been measured: the benchmark container's headless Chromium destroys the WebGPU device when a canvas presents.

Proposed slices 36–40 (voxel world, worker execution, gameplay foundations, Origin Studio, distribution) and the full list of remaining work are in section 23 of the master specification. Proposed slices 41–46, the zero-settings player experience, are in section 24.
