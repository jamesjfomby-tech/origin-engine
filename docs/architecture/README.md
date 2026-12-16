# Architecture

This document explains how Origin Engine is put together and how its parts depend on each
other. Diagrams are written in Mermaid, which GitHub renders in place. For requirements and
acceptance tests, see the [master specification](MASTER_SPEC.md); for what is finished,
see [slice status](../SLICE_STATUS.md).

**Contents**

1. [Design principles and where they are enforced](#1-design-principles-and-where-they-are-enforced)
2. [The layers](#2-the-layers)
3. [Package map and dependencies](#3-package-map-and-dependencies)
4. [One frame, end to end](#4-one-frame-end-to-end)
5. [The decision loop](#5-the-decision-loop)
6. [Residency: why nothing is ever blank](#6-residency-why-nothing-is-ever-blank)
7. [Voxel pipeline](#7-voxel-pipeline)
8. [Workers and the generation pool](#8-workers-and-the-generation-pool)
9. [Zero settings: from first launch to every frame](#9-zero-settings-from-first-launch-to-every-frame)
10. [Memory, signing and trust](#10-memory-signing-and-trust)
11. [Multiplayer](#11-multiplayer)
12. [The headless engine core and services](#12-the-headless-engine-core-and-services)
13. [Rendering backends](#13-rendering-backends)
14. [Sound](#14-sound)
15. [Build, test, benchmark and publish](#15-build-test-benchmark-and-publish)
16. [Extending the engine](#16-extending-the-engine)

---

## 1. Design principles and where they are enforced

Origin Engine is built around hard rules that are **constraints, not weights**: an option
that breaks one is removed from consideration, however fast it is.

| Principle | Enforced by |
|---|---|
| Visual completeness: ground, terrain and dungeon geometry are never dropped | `HorizonLadder`, `GrassField` and `VoxelWorld` residency rules (swap only when complete, coarsest first); `auditRoute` and `CoverageProbe` disqualify strategies that leave holes |
| Gameplay correctness | Strategy contracts disqualify options that change movement, collision or progress; the realm server is authoritative; collision reads the voxel field, never a mesh |
| Every decision measurable, explainable, reversible | Controllers and the governor return a `reason`; `ChangeMasker` logs each change; `pin()` and `reset()` undo |
| Works offline | No runtime network calls; the browser builds embed three.js; memory is local; collective learning is opt-in and signed |
| Changes players cannot notice | `ChangeMasker` applies detail changes only during turns, cuts, loading or menus, with hysteresis |
| Machine learning only where it wins | `gateMachineLearning` compares learner vs rule controller vs static, in the browser |

---

## 2. The layers

```mermaid
flowchart TB
  subgraph Game["Your game"]
    GL["Game loop, input, UI, content"]
  end
  subgraph Experience["Player experience (packages/experience)"]
    ZS["ZeroSettings governor"]
    CM["ChangeMasker"]
    MT["MomentTracker"]
    ER["EventReadiness"]
    ZM["ZoneMemory + ThermalEstimator"]
    AM["AttentionMap"]
    AMB["Ambience (sound)"]
  end
  subgraph Intelligence["Intelligence (packages/intelligence)"]
    RC["RuleController"]
    AL["AdaptiveLearner"]
    LM["LearnerMemory"]
    SG["Ed25519 signing"]
    QA["Quality audits"]
  end
  subgraph World["World systems"]
    HL["HorizonLadder (terrain)"]
    GF["GrassField (vegetation)"]
    VW["VoxelWorld (voxel)"]
  end
  subgraph Exec["Execution"]
    GP["GenerationPool (workers)"]
    TB["ThreeBackend + views (renderer)"]
    CP["CoverageProbe"]
  end
  subgraph Net["Multiplayer"]
    RCL["RealmClient (networking)"]
    RS["RealmServer / LocalRealm (server)"]
  end
  GL --> ZS
  GL --> HL & GF & VW
  GL --> RCL
  ZS --> CM & MT & ZM
  ER --> VW
  AM --> VW
  ZS -. detail level .-> GL
  RC & AL --> GF
  HL & GF & VW --> GP
  HL & GF & VW --> TB
  TB --> CP
  CP -. coverage .-> QA
  RCL <--> RS
  LM & ZM --> SG
```

- **World systems** hold the data that must never be incomplete: terrain grids, grass cells,
  voxel chunks. They decide *what* to build next and *when* it may replace what is drawn.
- **Execution** builds that data (on workers or the main thread) and draws it (three.js).
- **Intelligence** chooses between strategies from measured cost, inside quality contracts.
- **Player experience** turns measurements into one detail level for the whole game,
  chooses moments to apply changes, prepares for events, and remembers.
- **Multiplayer** keeps every player's world consistent, with the server as the authority.

Your game sits on top and calls in. The engine never takes over your game loop.

---

## 3. Package map and dependencies

```mermaid
flowchart LR
  C["core: contracts<br/>EngineService, EngineConfig, events"]
  E["core: OriginEngine<br/>(composes the services below)"]
  subgraph Services["Headless services"]
    observability; strategies; scheduler; streaming; assets; lighting; entities; animation; navigation; recovery; world; materials; physics; accessibility; sdk
  end
  intelligence --> C
  terrain --> C
  vegetation --> terrain
  voxel --> terrain
  workers --> terrain & vegetation & voxel
  renderer --> vegetation & webgpu
  webgl --> terrain & vegetation
  experience --> intelligence
  networking --> voxel
  server --> networking & voxel
  Services --> C
  materials --> terrain
  physics --> terrain
  E --> Services & intelligence & terrain & vegetation & renderer
```

Arrows point from a package to what it imports (checked against the source). `core` holds
both the contracts every service implements and `OriginEngine`, which composes the headless
services. The browser-facing systems (terrain, vegetation, voxel, workers, renderer,
experience, networking) do not need `OriginEngine` and can be used on their own.

The packages that carry the most weight today:

| Package | Role | Key exports |
|---|---|---|
| `terrain` | Height, surface colour, the horizon ladder, baselines | `HorizonLadder`, `makeSurface`, `sampleHeight`, `ChunkStreamer` (baseline) |
| `vegetation` | Resident grass | `GrassField`, `bladeMatrices`, `RebuildingGrass` (baseline) |
| `voxel` | Voxel field, meshing, clipmap, collision | `makeVoxelField`, `VoxelWorld`, `ChunkMesher`, `VoxelCollision`, `TypicalVoxelStreamer` (baseline) |
| `workers` | Off-main-thread generation | `GenerationPool`, `runJob`, `installWorker` |
| `renderer` | three.js backend and views | `ThreeBackend`, `LadderView`, `GrassView`, `VoxelView`, `CoverageProbe` |
| `experience` | Zero settings, moments, memory, sound | `ZeroSettings`, `Calibrator`, `ChangeMasker`, `EventReadiness`, `ZoneMemory`, `Ambience` |
| `intelligence` | Controllers, learner, signing, audits | `RuleController`, `AdaptiveLearner`, `LearnerMemory`, `gateMachineLearning`, `auditRoute` |
| `networking` | Protocol, client prediction | `RealmClient`, `encodeSnapshot`, `stepPlayer` |
| `server` | Authoritative realm | `Realm`, `RealmHost`, `RealmServer`, `LocalRealm`, `FileStore` |
| `core` | Contracts and the headless engine | `OriginEngine`, `EngineService`, `EventBus` |

The other packages (lighting, materials, entities, animation, physics, navigation, streaming,
assets, recovery, accessibility, scheduler, observability, strategies, world, sdk, webgl,
webgpu) are services of the headless core. Several are verified headless only; see
[slice status](../SLICE_STATUS.md). The full list is in the
[package reference](../reference/packages.md).

---

## 4. One frame, end to end

What a game frame looks like in the reference integration (`examples/voxel/voxel.js`):

```mermaid
sequenceDiagram
  participant G as Game loop
  participant V as VoxelWorld / HorizonLadder / GrassField
  participant P as GenerationPool (workers)
  participant N as RealmClient
  participant R as ThreeBackend
  participant Z as ZeroSettings
  participant S as Ambience
  G->>N: update(dt, intent)  (predict, reconcile)
  G->>V: update(x, y, z, budget)
  V->>P: request jobs (nearest first, within budget)
  P-->>V: finished chunks (transferred buffers)
  V->>V: swap in only complete levels/chunks
  G->>R: views.sync()  (upload what changed)
  G->>R: render(world, camera, rect)
  G->>Z: frame({ frameMs, workMs, turn, cut, zone, heat })
  Z-->>G: level change? (only at a masked moment)
  G->>G: applyLevel(level)  (optional detail only)
  G->>S: update(speed, altitude, weather)
  Note over G,R: every ~12 frames: CoverageProbe.measure() checks completeness from pixels
```

Budgets are explicit everywhere: `{ ms }` or `{ maxVertices }` or `{ maxCells }` per frame.
Nothing generates without a budget, and the main thread's streaming work stays near 1 ms.

---

## 5. The decision loop

Every adaptive choice follows the same loop: **measure, disqualify, choose, apply at the
right moment, record**.

```mermaid
flowchart LR
  M["Measure<br/>frame time, work time,<br/>coverage from pixels"] --> D["Diagnose<br/>CPU, GPU, memory,<br/>queues, slowest method"]
  D --> Q{"Quality contract<br/>holes? gameplay change?"}
  Q -- fails --> X["Disqualified<br/>never chosen, logged"]
  Q -- passes --> C["Choose<br/>RuleController or AdaptiveLearner<br/>(gated by measured wins)"]
  C --> G["Guard<br/>frame limit, pins"]
  G --> A["Apply at a masked moment<br/>ChangeMasker"]
  A --> R["Record<br/>reason, before/after,<br/>signed memory"]
  R --> M
```

Two kinds of decisions run on this loop:

1. **Per-system strategy** (for example `grass.full` vs `grass.lod`): a controller picks the
   cheapest strategy that passes its contract. The deterministic `RuleController` is the
   default; the `AdaptiveLearner` (recursive least squares on scene features, drift
   detection, uncertainty-driven re-checks) is used only where `gateMachineLearning` shows it
   wins in the browser. For grass today it does not, so grass uses the rule controller.
2. **Whole-game detail level** (the zero-settings ladder): the `ZeroSettings` governor scores
   frames perceptually, proposes steps, and the masker applies them.

---

## 6. Residency: why nothing is ever blank

The core idea is shared by terrain, grass and voxels: **keep what is drawn until its
replacement is complete, build the essential coarse layer first, and never throw away useful
work**.

```mermaid
stateDiagram-v2
  [*] --> Displayed: built at start (coarsest first)
  Displayed --> Pending: player moved, level must recentre
  Pending --> Pending: build rows/cells inside the frame budget
  Pending --> Displayed: complete, swap in one step
  note right of Pending
    The old grid keeps drawing the whole time.
    A rebuild in progress is finished, not restarted.
  end note
```

How the horizon ladder nests:

```mermaid
flowchart TB
  L5["Level 5 · 64 m spacing · essential, never removed"] --> L4["Level 4 · 32 m"]
  L4 --> L3["Level 3 · 16 m"] --> L2["Level 2 · 8 m"] --> L1["Level 1 · 4 m"] --> L0["Level 0 · 2 m · around the player"]
```

Each level has the same vertex count and twice the width of the one inside it. Outer levels
sit slightly lower so the finer level always wins the depth test. The coarsest level goes
first whenever it must move, so the guaranteed horizon (`ladder.horizon()`) is never used up.

Grass follows the same rules with **world-anchored cells**: a cell's blades depend only on its
world coordinates and seed, the fill queue is re-ordered nearest first (biased toward travel)
each frame but never cleared, and cells are evicted only beyond the radius plus hysteresis.

Measured against the usual pattern (benchmarks in `benchmarks/`): grass coverage while
walking 100% vs 34%; ground drawn at least 99.4% vs 1.7–4.9% for a typical voxel streamer
after a teleport (SwiftShader, 4-core VM; reference-hardware runs are pending).

---

## 7. Voxel pipeline

```mermaid
flowchart LR
  SPEC["VoxelSpec<br/>seed, caves"] --> FIELD["Voxel field<br/>signed density:<br/>height + caves + edits"]
  EDIT["Edits<br/>dig / build spheres"] --> FIELD
  FIELD --> MESH["ChunkMesher<br/>surface nets,<br/>pausable"]
  MESH --> CLIP["VoxelWorld clipmap<br/>levels nest, coarsest first,<br/>swap when complete"]
  CLIP --> VIEW["VoxelView<br/>three.js meshes"]
  FIELD --> COL["VoxelCollision<br/>ground height, ray hits"]
  CLIP --> HOLE["coverSquare()"] --> FAR["HorizonLadder impostor<br/>with the voxel area cut out"]
```

- **The field is the truth.** Collision, arrival checks and the server all read the field, so
  a mesh that is still rebuilding can never let a player fall through.
- **Edits never open the ground.** An edited chunk keeps its old mesh until the rebuilt mesh
  arrives, then swaps.
- **Distance is a heightfield impostor** (a horizon ladder) with a hole where voxels are drawn,
  so the far world costs a few grids instead of thousands of chunks.
- **Readiness hooks:** `prepare(id, x, y, z)` builds a destination ahead of a teleport;
  `readiness(x, y, z)` reports how much is built.

---

## 8. Workers and the generation pool

```mermaid
flowchart LR
  subgraph Main["Main thread"]
    SYS["HorizonLadder / GrassField / VoxelWorld"]
    AD["Builder adapters<br/>request · collect · failed"]
    POOL["GenerationPool<br/>priority queue, tick()"]
  end
  subgraph W["Workers (2–4)"]
    RJ["runJob()<br/>ladder level · grass cell ·<br/>voxel chunk · coverage mask"]
  end
  SYS --> AD --> POOL
  POOL -- "postMessage(job)" --> RJ
  RJ -- "result + transferred ArrayBuffers" --> POOL
  POOL --> AD --> SYS
  POOL -. worker crash or no Worker .-> FB["healthy = false<br/>systems build on the main thread<br/>(identical output)"]
```

- Workers are created from the kit's own source (`K.source`), so nothing extra is fetched.
- Results are transferred, not copied.
- The same `runJob` code runs on the main thread when workers are unavailable, which the tests
  check byte for byte.

---

## 9. Zero settings: from first launch to every frame

```mermaid
flowchart TB
  subgraph First["First launch (during loading)"]
    SIG["readSignals()<br/>GPU tier, cores, memory,<br/>form factor, power"] --> CLS["deviceClass()<br/>coarse, not a fingerprint"]
    CLS --> SP["startingProfile()<br/>own saved → signed collective prior (opt-in) → default"]
    SP --> CAL["Calibrator<br/>renders probe views at levels,<br/>picks the richest that fits"]
  end
  subgraph Play["Every frame while playing"]
    FR["frame time, work time,<br/>turn speed, cuts, UI"] --> GOV["ZeroSettings governor<br/>perceptual score (P95/P99 first)"]
    MOM["MomentTracker<br/>combat · exploration · crowd ·<br/>raid · menu · cinematic · travel"] --> GOV
    HEAT["ThermalEstimator<br/>reference kernel, not scene cost"] --> GOV
    PWR["Power state"] --> GOV
    ZONE["ZoneMemory<br/>arrival level for the next zone"] --> GOV
    GOV --> MASK["ChangeMasker<br/>apply only during a turn, cut,<br/>loading or menu; one step;<br/>no flip-back"]
    MASK --> LVL["Detail level → game applies<br/>(pixel ratio, voxel min level,<br/>grass, shadows…)"]
  end
  CAL --> GOV
  LVL --> ZONE
```

The game defines what each level means; the engine decides which level and when. Ground,
collision and gameplay are never on the ladder.

---

## 10. Memory, signing and trust

```mermaid
flowchart LR
  KEY["Device key pair<br/>Ed25519 via WebCrypto<br/>private key in IndexedDB"] --> SIGN["sign()"]
  STATE["What was learned<br/>zone levels, learner models,<br/>bans, pins"] --> SIGN
  SIGN --> STORE["localStorage / file<br/>(local by default)"]
  STORE --> VERIFY{"verify<br/>signature, device class,<br/>format, shape"}
  VERIFY -- ok --> WARM["Warm start<br/>no re-measuring;<br/>certainty widened so<br/>fresh samples correct it"]
  VERIFY -- "tampered, foreign,<br/>corrupted, mismatched" --> FRESH["Refuse with a reason,<br/>start fresh"]
  POL["Collective policy<br/>(opt-in)"] --> PV{"publisher signature"}
  PV -- ok --> WARM
  PV -- bad --> FRESH
```

- Memory can never break the game: any problem means a fresh start, with a reason.
- Sync and collective learning are off until the player opts in, and carry performance data
  only.
- The older FNV "seal" remains only as a corruption checksum.

---

## 11. Multiplayer

```mermaid
flowchart LR
  subgraph Clients
    C1["RealmClient<br/>predict · reconcile ·<br/>interpolate · tentative edits"]
    C2["RealmClient"]
  end
  subgraph Server["RealmServer (Node) or LocalRealm (in page)"]
    HOST["RealmHost<br/>sockets, rate limits,<br/>reliable channel"]
    REALM["Realm (authoritative)<br/>20 Hz tick · movement · collision ·<br/>dig rules · progression"]
    INT["Interest<br/>96 m, nearest first, cap 300,<br/>20 / 10 / 5 Hz tiers"]
    J["Journal + store<br/>fsync before acknowledge,<br/>survives torn writes"]
  end
  C1 -- "inputs (intent), edits" --> HOST
  C2 -- "inputs, edits" --> HOST
  HOST --> REALM --> INT
  REALM --> J
  INT -- "binary snapshots (per client)" --> C1 & C2
  REALM -- "committed edits, verdicts,<br/>progress (reliable)" --> C1 & C2
```

A dig, end to end:

```mermaid
sequenceDiagram
  participant P as Player's client
  participant S as Realm
  participant O as Other clients
  P->>P: show the dig at once (tentative)
  P->>S: edit (reliable, with the edit it was based on)
  S->>S: check reach, rate, spawn protection,<br/>not inside a player, conflicts
  alt accepted
    S->>S: journal + fsync, then commit
    S-->>P: committed (tentative becomes real)
    S-->>O: committed edit (only within their interest)
  else refused
    S-->>P: rejected: reason
    P->>P: roll the dig back
  end
```

Recovery: a dropped connection resumes as the same player with offline digs applied once; a
crashed server restarts from the journal. Load-test results against the section 14 targets
are in [slice status](../SLICE_STATUS.md) row 20 (raid, world boss and capital city pass;
1,000 connections miss on timing on a 4-core VM).

---

## 12. The headless engine core and services

`OriginEngine` runs a registry of `EngineService`s with ordered dependencies, a fixed-step
update, metrics per service and method, and a snapshot for the developer studio.

```mermaid
flowchart TB
  CFG["EngineConfig<br/>targetFPS, optimization,<br/>visualIntegrity, learning flags"] --> ENG["OriginEngine.create()"]
  ENG --> REG["Service registry<br/>ordered by dependencies"]
  REG --> SVC["observability · recovery · scheduler · strategies ·<br/>learner · residency · terrain · materials · vegetation ·<br/>streaming · world · shaders · effects · lighting ·<br/>animation · navigation · your services"]
  STEP["step(dt)"] --> FIX["fixedUpdate: every service.update(frame)<br/>timed into the MetricsStore"]
  FIX --> DIAG["diagnose(): bottleneck"]
  FIX --> CHOOSE["chooseTerrain(): pins → learner → registry"]
  FIX --> REP["FrameReport: strategies, coverage,<br/>decisions, bottleneck"]
```

The service contract (`packages/core/src/contracts.ts`):

```ts
interface EngineService {
  readonly id: string;
  readonly dependencies?: readonly string[];
  readonly essential?: boolean;            // the scheduler can never starve it
  initialize(context: EngineContext): Promise<void>;
  update(frame: FrameContext): void;
  getHealth(): ServiceHealth;
  getMetrics(): ServiceMetrics;
  dispose(): Promise<void>;
}
```

---

## 13. Rendering backends

```mermaid
flowchart LR
  REQ["requested: auto | webgl2 | webgpu"] --> DEC{"decide"}
  DEC -- webgl2 --> GL2["three.js WebGLRenderer"]
  DEC -- "webgpu, adapter present" --> GPU["three/webgpu WebGPURenderer"]
  GPU -- "device must survive its first frames" --> OK["trusted"]
  GPU -- "fails or device lost" --> GL2
  GL2 & OK --> VIEWS["Same views and materials:<br/>LadderView, GrassView,<br/>VoxelView, ChunkView"]
```

The backend loads three.js through the `load` function you pass, so the engine never bundles
its own copy into your game. The single-file showcases embed three.js themselves to work
offline.

---

## 14. Sound

`Ambience` (`packages/experience/src/ambience.ts`) synthesises everything with Web Audio from
oscillators and one shared noise buffer:

```mermaid
flowchart LR
  ST["State<br/>speed, altitude,<br/>weather, surface, daylight"] --> L["Continuous layers<br/>wind · flight drone · rain"]
  ST --> E["Scheduled events<br/>footsteps / hoofbeats · drips ·<br/>thunder · birds"]
  T["trigger()<br/>dig · teleport · arrive"] --> O["One-shots"]
  L & E & O --> M["Master gain<br/>(mute is a pin)"] --> D["Speakers"]
```

It starts only from a user gesture, and with no audio device every call is a no-op.

---

## 15. Build, test, benchmark and publish

```mermaid
flowchart LR
  SRC["packages/*/src (TypeScript)"] --> TEST["npm test<br/>Node type stripping,<br/>no build step"]
  SRC --> KIT["tools/build-browser<br/>strip types → one classic script<br/>dist/origin-engine.browser.js"]
  KIT --> HTML["dist/showcase.html<br/>dist/voxel.html<br/>(three.js embedded)"]
  HTML --> BENCH["tools/browser-bench<br/>Playwright + Chromium<br/>→ benchmarks/browser/*.json"]
  SRC --> LOAD["tools/load<br/>k6 → benchmarks/load/*.json"]
  PUSH["push to main"] --> CI["GitHub Actions<br/>npm ci · npm test · build"]
  CI --> PAGES["GitHub Pages<br/>live showcases"]
  CI --> SITE["site branch<br/>built copy"]
```

Rules for contributors (from `CLAUDE.md`): all tests pass before every commit; every number
names the hardware and renderer it came from; failures are reported as failures; the
showcases stay current and are benchmarked when a feature lands; one branch and one pull
request per phase.

---

## 16. Extending the engine

| You want to… | Do this |
|---|---|
| Add a new way to do an existing job | Register a strategy with a quality contract; let the controller measure it |
| Add a new kind of optional detail | Add it to your detail ladder's `applyLevel`; never put essential content there |
| Add a world system | Follow the residency rules: budgeted updates, swap only when complete, coarse first |
| Generate off the main thread | Add a job type to `packages/workers/src/jobs.ts` and a builder adapter |
| Add a headless service | Implement `EngineService` and pass it to `OriginEngine.create` |
| Prepare for a new game event | Schedule it with `EventReadiness` and provide `prepare` / `residency` hooks |
| Prove it works | Add a test in `tests/`, a showcase view, and a browser benchmark |
