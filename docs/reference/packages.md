# Package reference

Every package lives in `packages/<name>/src`. Paths below are relative to that folder.
"Kit" ✓ means the export is in the browser kit (`window.OriginEngineKit`); — means import it from the TypeScript source; "Node" means it needs Node (file system or sockets). Status is the short
form of [slice status](../SLICE_STATUS.md); "headless" means verified in Node tests but not
yet drawn or measured in a browser.

## World systems

### terrain
Height functions, surface colouring, the horizon ladder and its baseline.

| Export | File | Kit | Purpose |
|---|---|---|---|
| `HorizonLadder` | `horizon.ts` | ✓ | Nested clipmap grids; coarsest first, swap only when complete. `update(x, z, budget)`, `covers`, `detailAt`, `horizon`, `pendingLevels`; optional `builder` for workers |
| `ChunkStreamer` | `horizon.ts` | ✓ | Baseline only: uniform chunks, unload-before-replace, scan-order queue |
| `gridNormals`, `fillLadderRows` | `horizon.ts` | ✓ | Shared row builder used on the main thread and in workers |
| `makeSurface(spec)` | `surface.ts` | ✓ | `{ height, color, density }` for a seed |
| `sampleHeight(x, z, seed)` | `height.ts` / `index.ts` | ✓ | The engine's continental height function |
| `buildTerrain`, `coverageAlong`, `TerrainService` | `index.ts` | ✓ | Headless terrain service and coverage along a route |

Status: slices 05, 06, 33 verified.

### vegetation
| Export | File | Kit | Purpose |
|---|---|---|---|
| `GrassField` | `field.ts` | ✓ | Resident, world-anchored grass cells; nearest first; `update(x, z, budget, vx, vz)`, `coverage`, `setBladesPerCell`; optional `builder` |
| `generateGrassBlades`, `bladeMatrices`, `bladeTints` | `field.ts` | ✓ | Deterministic blade generation and instance data |
| `RebuildingGrass` | `baseline.ts` | ✓ | Baseline only: rebuild on move, scan order |
| `VegetationService`, `windOffset`, `splitImpostors` | `index.ts` | — | Headless service |

Status: slices 10, 32 verified.

### voxel
| Export | File | Kit | Purpose |
|---|---|---|---|
| `makeVoxelField(spec)` | `field.ts` | ✓ | Signed density from column height plus caves; `density`, `height` |
| `VoxelEdit`, `applyEdits`, `editsInBox` | `field.ts` | ✓ | Sphere edits (`add` / `remove`) |
| `VoxelCollision` | `field.ts` | ✓ | Ground height and ray hits from the field (never from meshes) |
| `expectedGroundMask`, `heightRayHits` | `field.ts` | ✓ | Expected-ground masks for pixel coverage checks |
| `ChunkMesher`, `meshChunk` | `mesh.ts` | ✓ | Surface-nets meshing that can pause and resume |
| `VoxelWorld` | `world.ts` | ✓ | Voxel clipmap: `update(x, y, z, { ms, maxInFlight })`, `edit`, `prepare`, `readiness`, `coverSquare`, `protect`, `minLevel`, `stats` |
| `TypicalVoxelStreamer` | `baseline.ts` | ✓ | Baseline only: one detail level, fixed view distance |

Status: slice 36 implemented and measured on SwiftShader; reference hardware pending.

## Execution

### workers
| Export | File | Kit | Purpose |
|---|---|---|---|
| `GenerationPool` | `pool.ts` | ✓ | Worker pool: `GenerationPool.browser(source, { size })`, `submit`, `tick`, `cancel`, `healthy`, `ladderBuilder`, `grassBuilder`, `voxelBuilder`, `expectMask` |
| `runJob`, `installWorker` | `jobs.ts` | ✓ | The job runner used in workers and as the main-thread fallback |

Status: slice 37 verified for terrain, grass and voxel meshing.

### renderer
| Export | File | Kit | Purpose |
|---|---|---|---|
| `ThreeBackend` | `three.ts` | ✓ | `create({ canvas, requested, load })`, `createWorld`, `render(world, camera, rect)`, `setSize`, view factories, `holedGroundMaterial`, `applyLightPlan` |
| `LadderView`, `GrassView`, `VoxelView`, `ChunkView`, `TerrainMeshView` | `three.ts` | ✓ | Engine data to three.js meshes; `sync()` uploads changes |
| `CoverageProbe` | `three.ts` | ✓ | Ground coverage measured from rendered pixels |
| `ShaderLibrary` | `index.ts` | — | Shader registration, warm-up and stall accounting |

Status: WebGL 2 verified in the browser; WebGPU behind a startup check.

## Intelligence

### intelligence
| Export | File | Kit | Purpose |
|---|---|---|---|
| `RuleController`, `StaticController` | `controller.ts` | ✓ | Deterministic strategy choice within a budget |
| `gateMachineLearning` | `controller.ts` | ✓ | Keeps machine learning only where it beats the rule controller |
| `AdaptiveLearner` | `adaptive.ts` | ✓ | Cost prediction from scene features, drift detection, pins, `snapshot` / `restore` |
| `LocalLearner` | `index.ts` | ✓ | The original averaging learner, used by the headless core |
| `LearnerMemory`, `zoneWorkload` | `memory.ts` | ✓ | Signed, per-device learner storage |
| `generateSigningKeys`, `signText`, `verifyText`, `signPolicySecure`, `acceptPolicySecure`, `signProfile`, `verifyProfile` | `signing.ts` | ✓ | Ed25519 via WebCrypto |
| `auditRoute`, `imageDelta`, `advise` | `quality.ts` | ✓ | Coverage audits, image comparison, engineering advice from traces |
| `guardPlan` | `global.ts` | ✓ | Refuses a change that would exceed the frame limit |
| `signPolicy`, `acceptPolicy` | `collective.ts` | ✓ | Opt-in collective policy (checksum seal; use the secure versions) |
| `exportProfile`, `importProfile`, `detectHardwareClass` | `profile.ts` | ✓ | Hardware profiles |

Status: slices 21–26, 34 verified; slice 23 global coordination partly; slice 24 service not built.

## Player experience

### experience
| Export | File | Kit | Purpose |
|---|---|---|---|
| `readSignals`, `deviceClass`, `gpuTier`, `formFactor`, `performanceTier` | `device.ts` | ✓ | Coarse device class |
| `startingProfile`, `defaultLevel` | `device.ts` | ✓ | Own level, then signed collective prior (opt-in), then default |
| `Calibrator` | `device.ts` | ✓ | Measures probe views during loading; `step()`, `result()` |
| `ZeroSettings` | `governor.ts` | ✓ | The governor: `frame(input)` returns a masked change or null; `level`, `moments`, `thermal`, `masker` |
| `perceptualScore`, `ChangeMasker`, `AttentionMap` | `perceptual.ts` | ✓ | Perceptual scoring, unnoticeable changes, attention weighting |
| `MomentTracker`, `MOMENT_PROFILES`, `EventReadiness` | `moments.ts` | ✓ | Moments and preparing game events |
| `ZoneMemory`, `gridZone`, `ThermalEstimator`, `referenceKernel`, `referenceRepeat`, `powerTarget` | `zones.ts` | ✓ | Zone memory, heat and power |
| `Ambience`, `stepInterval`, `layerLevels` | `ambience.ts` | ✓ | Procedural sound |

Status: slices 41–44 implemented, measured on SwiftShader; 45–46 proposed; 38 audio started.

## Multiplayer

### networking
| Export | File | Kit | Purpose |
|---|---|---|---|
| `RealmClient` | `client.ts` | ✓ | Connect, predict, reconcile, interpolate, tentative edits, reconnect as the same player |
| Protocol: `encodeSnapshot`, `decodeSnapshot`, `ReliableChannel`, `PROTOCOL` | `protocol.ts` | ✓ | Binary snapshots and a reliable channel |
| Simulation: `stepPlayer`, `SimTerrain`, `EditIndex`, `TICK_HZ` | `sim.ts` | ✓ | The shared deterministic movement and voxel simulation |
| `stepSim`, `reconcile`, `selectInterest`, `interpolate` | `index.ts` | — | Earlier headless helpers |

### server
| Export | File | Kit | Purpose |
|---|---|---|---|
| `Realm` | `realm.ts` | ✓ | Authoritative world: join, inputs, edits, tick, interest, progression |
| `RealmHost` | `host.ts` | ✓ | Connections, rate limits, reliable channel over any socket |
| `RealmServer` | `server.ts` | Node | WebSocket server with `/metrics` |
| `LocalRealm` | `local.ts` | ✓ | The same host in the page, over a simulated link |
| `FileStore`, `MemoryStore`, `replay` | `journal.ts`, `store.ts` | Node / ✓ | Journal with fsync before acknowledge |
| `FaultProxy` | `faults.ts` | Node | Loss, latency and stall injection for tests |

Status: slice 20 implemented and load-tested; 1,000 connections miss on timing on a 4-core VM.

## Headless core and services

| Package | Main export | Purpose | Status |
|---|---|---|---|
| `core` | `OriginEngine`, contracts, `EventBus`, `MetricBag` | Service registry, fixed step, snapshots | Verified |
| `observability` | `MetricsStore`, `diagnose` | Per-method timing, bottleneck classification | Verified |
| `strategies` | `StrategyRegistry`, `scoreStrategy` | Strategy registration, contracts, selection | Verified |
| `scheduler` | `SchedulerService`, `allocate`, `enforceGuarantee` | Frame budgets; essential work is never starved | Verified |
| `streaming` | `StreamingService`, `planStream` | Predictive streaming, optional 3D Tiles | Verified headless |
| `assets` | `ResidencyCache`, `compileMesh` | Residency, mesh compile | Headless; real pipeline (slice 11) pending |
| `lighting` | `LightingService`, `lightPlan` | Light plans per weather | Headless (slice 14) |
| `materials` | `MaterialsService`, `biomeColor` | Biome colouring | Verified |
| `entities` | `EffectBudgetService`, `assignDetail` | Effect and crowd detail budgets | Headless (15–16) |
| `animation` | `AnimationService`, `EffectPool` | Blending, pooled effects | Headless (16) |
| `physics` | `PhysicsService`, `moveOnHeightfield` | Heightfield collision | Headless (17) |
| `navigation` | `NavigationService`, `findPath` | Grid path finding | Headless (17) |
| `recovery` | `RecoveryService`, `recover` | Fault recovery without losing committed progress | Verified |
| `accessibility` | `AccessibilityService`, `stepCamera`, `steer` | Camera comfort, one-handed steering | Verified |
| `world` | `WorldService` | World definition and dungeons | Verified |
| `sdk` | `definePlugin`, `validateConfig`, `preserveGameplay`, `createTraveler` | Plugin API and checks | Verified |
| `webgl`, `webgpu` | backend helpers | Backend capability and selection | Verified |
