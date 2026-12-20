Origin Engine

Open-source autonomous learning game engine

Master architecture and implementation specification

Founded by Dr. James Fomby. Developed by AIPOSTLE. Proven through OrigOath.

The mission is to build an open-source game engine that continuously evaluates its own performance, learns from execution, predicts resource requirements, selects the best qualified algorithms and protects the player experience.

We will incorporate established technologies wherever possible and independently develop the intelligence, orchestration and integration components that distinguish our engine.

OrigOath will serve as the first production implementation, reference application and performance proving ground.

The engine must be sophisticated internally but simple for developers to use.

1. Foundational engineering principles

Every implementation slice must comply with these requirements.

* Visual completeness takes priority over optional graphics detail.
* Every critical service and method must be measurable.
* Performance decisions must be based on evidence.
* Critical services must support alternative execution strategies where justified.
* Every adaptive decision must be explainable and reversible.
* No optimization may compromise gameplay correctness.
* Learning must never introduce uncontrolled runtime behavior.
* The engine must remain usable without cloud intelligence.
* Third-party software must support commercial distribution under compatible licenses.
* Developers must be able to use the engine without understanding its internal complexity.

We should pursue simplicity through well-defined interfaces, not by eliminating necessary capabilities.

2. Complete master architecture

Master architecture. Local runtime services operate independently of optional cloud learning infrastructure.

3. Engine implementation slices

Each slice must deliver functioning code, documented interfaces, automated tests, performance measurements, failure recovery and a usable demonstration.

No placeholder implementations should be considered complete.

Slice	Required capability
00	Source audit and engine extraction
01	Core orchestration and lifecycle
02	Method and service instrumentation
03	Bottleneck diagnosis
04	Strategy registry and execution contracts
05	Dynamic resource scheduling
06	Continuous terrain
07	Predictive world streaming
08	Seamless terrain materials
09	Scene and dungeon readiness
10	GPU vegetation
11	Asset compilation and compression
12	Memory and GPU residency
13	Shader preparation
14	Lighting, shadows and weather
15	Character and crowd rendering
16	Animation and combat effects
17	Physics, collision and navigation
18	Camera, input and accessibility
19	Frame pacing and adaptive graphics
20	Multiplayer synchronization
21	Fault recovery and resilience
22	Local performance learning
23	Global optimization intelligence
24	Collective learning infrastructure
25	Automated visual quality assurance
26	Engineering intelligence and regression detection
27	Developer SDK and tooling
28	Security, privacy and dependency governance
29	OrigOath production integration
30	Physical hardware and scalability qualification
31	Open-source publication and community governance
32	Resident grass (added 0.5)
33	Horizon ladder: never-blank distance (added 0.5)
34	Adaptive cost prediction (added 0.5)
35	Browser kit and reproducible showcase (added 0.5)
36	Voxel world and voxel level of detail (proposed)
37	Worker and off-main-thread execution (proposed)
38	Gameplay foundations: audio, input, UI, save/load, entities (proposed)
39	Origin Studio editor and control center (proposed)
40	Package distribution, templates and documentation (proposed)
41	Zero-settings first launch and hidden calibration (proposed)
42	Perceptual quality objective and unnoticeable changes (proposed)
43	Moment awareness and game-event readiness (proposed)
44	Player, device and zone memory with power and thermal awareness (proposed)
45	One-slider preference learning and plain-language explanations (proposed)
46	Developer insight reports, regression alerts and certification badge (proposed)

These 32 slices consolidate the capabilities from our previous designs. Each is mandatory for the complete program, although advanced capabilities should not delay delivery of the foundational rendering fixes.

4. Detailed implementation requirements

Foundation, instrumentation and orchestration

00

Source audit and engine extraction

Restore the latest OrigOath source. Map every rendering service, dependency, game-specific component and existing optimization. Establish reproducible builds and performance baselines.

Acceptance requirement

Existing game builds and regression tests pass before extraction. Every engine component has an identified owner and dependency map.

01

Core orchestration

Implement service registration, dependency injection, lifecycle management, typed events, cancellation and deterministic frame scheduling.

Acceptance requirement

Services initialize and shut down in dependency order. Failed initialization produces a controlled recovery.

02

Universal instrumentation

Measure critical methods, service execution, allocations, invocation counts, asynchronous waits, GPU timings and queue depths.

Acceptance requirement

Developers can identify a slow frame and trace it to the responsible service and instrumented method.

03

Bottleneck diagnosis

Correlate CPU, GPU, memory, network and dependency measurements. Distinguish root causes from downstream symptoms.

Acceptance requirement

Injected CPU, GPU, memory and queue bottlenecks are correctly classified or explicitly reported as uncertain.

04

Strategy registry

Create standardized execution interfaces, capability requirements, performance contracts, compatibility checks and fallback strategies.

Acceptance requirement

Qualified implementations can be exchanged without modifying calling game systems.

05

Dynamic resource scheduling

Allocate CPU time, GPU upload capacity, worker availability, memory and bandwidth according to current and predicted workloads.

Acceptance requirement

Essential work cannot starve. Background work respects configured budgets.

World rendering and visual continuity

06

Continuous terrain

Implement persistent coarse terrain, geometry clipmaps or stitched hierarchical meshes, shared height sampling and atomic geometry replacement.

Acceptance requirement

Zero missing ground during qualified walking, mounted travel, flight and camera rotation tests.

07

Predictive world streaming

Evaluate NASA 3D Tiles Renderer for compatible scenery. Implement predictive loading, hierarchical refinement, protected residency and cancellation of obsolete requests.

Acceptance requirement

Distant scenery remains visible while detailed assets load. Streaming follows travel speed and direction.

08

Seamless terrain materials

Implement global texture coordinates, continuous biome blending, consistent normals, shared boundaries, mipmaps and road blending.

Acceptance requirement

No visible square terrain boundaries across approved biome transition routes.

09

Scene and dungeon readiness

Implement destination state machines, collision validation, shader preparation, server-coordinated travel and connected-room preloading.

Acceptance requirement

No player enters an incomplete dungeon or teleport destination.

10

GPU vegetation

Implement deterministic placement, persistent instance buffers, shader wind, grass clusters, tree impostors and protected ground material coverage.

Acceptance requirement

Grass does not disappear during normal travel or remain absent for extended periods after warping.

These slices directly address the rendering problems you are experiencing in OrigOath.

Graphics and resource optimization

11

Intelligent asset compiler

Generate geometry detail levels, compressed textures, optimized meshes, collision representations, dependency manifests and versioned regional asset packages.

Acceptance requirement

Published assets pass visual comparisons and demonstrate measurable resource improvements.

12

Memory and GPU residency

Implement shared resource ownership, reference counting, protected assets, bounded caches, eviction policies and allocation tracking.

Acceptance requirement

Repeated travel and dungeon entry do not produce unbounded resource growth.

13

Shader preparation

Discover material variants, precompile supported shaders asynchronously and warm resources before encounters.

Acceptance requirement

First-use shader stalls are measured and reduced across qualified gameplay routes.

14

Lighting, shadows and weather

Implement independent lighting budgets, cached static lighting, dynamic shadows, atmospheric perspective, water and weather strategies.

Acceptance requirement

Lighting transitions remain stable and preserve combat readability.

15

Character and crowd rendering

Share equipment resources, optimize skeletons, implement distance-based geometry and animation strategies, and preserve selected targets.

Acceptance requirement

Crowded cities and raids meet defined hardware-specific rendering budgets.

16

Animation and combat effects

Implement animation blending, interpolation, scheduled skeletal updates, full-body movement, effect pooling and particle budgets.

Acceptance requirement

Combat remains responsive and readable without excessive visual or animation processing.

Gameplay responsiveness and reliability

17

Physics, collision and navigation

Implement spatial indexing, accelerated collision queries, heightfield sampling, navigation graphs and qualified crowd movement strategies.

Acceptance requirement

Alternative strategies preserve authoritative movement and collision rules.

18

Camera, input and accessibility

Separate camera updates from streaming and networking. Support remapping, one-handed controls, interface scaling, motion sensitivity and accessible combat indicators.

Acceptance requirement

Camera movement remains responsive under streaming pressure. Accessibility settings pass functional tests.

19

Frame pacing and adaptive graphics

Measure frame deadlines, CPU and GPU pressure, thermal degradation indicators and sustained performance. Adjust qualified workloads gradually.

Acceptance requirement

Adaptive decisions improve measured frame consistency without violating visual integrity.

20

Multiplayer synchronization

Implement or extend authoritative simulation, client prediction, reconciliation, snapshot interpolation, spatial interest and durable progression.

Acceptance requirement

Movement and combat remain correct under simulated latency, jitter, disconnects and packet loss.

21

Fault recovery

Recover from failed downloads, worker crashes, GPU context loss, memory pressure, interrupted transitions and network failures.

Acceptance requirement

Fault injection tests verify safe recovery or controlled failure without losing committed progression.

Autonomous intelligence and continuous learning

22

Local performance learning

Implement lightweight cost prediction, contextual bandits, device-specific strategy history, confidence estimates and workload classification.

Acceptance requirement

The local model selects qualified strategies that outperform or match static baselines across representative scenarios.

23

Global optimization intelligence

Coordinate service dependencies, shared resource contention, switching costs, multi-objective optimization and safe rollback.

Acceptance requirement

Local improvements cannot degrade overall engine performance beyond configured limits.

24

Collective learning infrastructure

Implement opt-in telemetry, aggregation, offline model training, independent validation, signed policy distribution and model versioning.

Acceptance requirement

Clients benefit from validated collective learning while remaining functional without cloud connectivity.

25

Automated visual quality assurance

Implement deterministic camera routes, geometry coverage tests, screenshot comparisons, image quality metrics and AI-assisted defect identification.

Acceptance requirement

Known missing terrain, material seams, clipping and visual regressions are detected in controlled test cases.

26

Engineering intelligence

Analyze recurring method bottlenecks, correlate source revisions, generate engineering recommendations and identify performance regressions.

Acceptance requirement

Every recommendation includes supporting traces, reproduction conditions and comparison results. No autonomous production code deployment.

Developer experience and open-source publication

27

Developer SDK and tooling

Provide simple APIs, starter projects, asset tools, diagnostics, configuration schemas, documentation and plugin interfaces.

Acceptance requirement

A new developer can create and run a sample world without understanding internal optimization services.

28

Security, privacy and governance

Implement dependency scanning, license tracking, secret scanning, telemetry consent, signed releases and secure contribution review.

Acceptance requirement

No credentials, private player data or unlicensed assets enter public distributions.

29

OrigOath integration

Replace existing rendering services incrementally. Preserve game content, characters, progression, cities, wildlife, quests, dungeons and raids.

Acceptance requirement

All existing gameplay regression tests and authenticated production-like gameplay routes pass.

30

Physical hardware qualification

Test actual desktop and mobile GPUs, crowded scenes, travel routes, long-duration sessions and multiplayer load.

Acceptance requirement

Published benchmarks include hardware specifications, engine versions, settings and reproducible test procedures.

31

Open-source publication

Publish the qualified engine, documentation, examples, benchmarks, governance policies, contribution procedures and release artifacts.

Acceptance requirement

An independent developer can clone, build, test and run the engine using public instructions.

5. Universal engine service contract

This is how we keep the architecture simple despite its capabilities.

Every major service implements a standardized interface.

interface EngineService {
  readonly id: string;
  initialize(context: EngineContext): Promise<void>;
  update(frame: FrameContext): void;
  getHealth(): ServiceHealth;
  getMetrics(): ServiceMetrics;
  dispose(): Promise<void>;
}

Every interchangeable execution strategy implements another standardized interface.

interface ExecutionStrategy<Input, Output> {
  readonly id: string;
  readonly version: string;
  supports(context: ExecutionContext): boolean;
  predictCost(
    context: ExecutionContext
  ): ResourceCost;
  prepare(
    input: Input,
    signal: AbortSignal
  ): Promise<void>;
  execute(input: Input): Output;
  validate(output: Output): ValidationResult;
  dispose(): void;
}

The engine handles strategy selection, measurement, resource management and recovery.

Game developers should not have to implement those capabilities repeatedly.

These interfaces are proposed starting contracts. Asynchronous worker strategies and transactional strategy switching will require additional lifecycle interfaces.

6. The intelligence decision model

Autonomous execution strategy pipeline

The engine must optimize the complete player experience, not individual method speed in isolation.

A strategy that saves CPU time but overloads the GPU should receive a lower overall score.

A strategy that improves FPS but removes dungeon floors should be disqualified entirely.

Initial optimization objectives

Objective	Proposed weight
Frame consistency	30%
Visual quality	25%
Input responsiveness	20%
Resource efficiency	15%
Energy efficiency	10%

Visual completeness, authoritative gameplay correctness and data integrity remain hard constraints outside the weighted scoring system.

The model cannot trade those requirements for performance.

7. Multiple execution paths

Every critical subsystem should have a known-good baseline and additional qualified alternatives where they provide meaningful benefits.

Subsystem	Strategy A	Strategy B	Strategy C
Terrain	Precompiled tiles	Worker-generated meshes	GPU clipmaps
Scenery	Full geometry	Hierarchical streaming	Simplified regional meshes
Vegetation	Detailed instancing	Clustered instancing	Material-based representation
Characters	Full animation	Scheduled animation	Simplified distant animation
Lighting	Dynamic	Cached	Baked
Shadows	Dynamic cascades	Reduced resolution	Simplified representation
Textures	Full detail	GPU compressed	Lower resident mip levels
Collision	Detailed BVH	Simplified mesh	Heightfield where applicable
Effects	GPU particles	Pooled particles	Simplified effects
Streaming	Predictive	Cache-first	Protected fallback
Rendering	WebGL 2	WebGPU	Compatibility profile
Scheduling	Fixed budgets	Adaptive budgets	Deadline-priority scheduling

We should not create three implementations simply to meet a numerical requirement. Each additional path must demonstrate a real benefit and preserve the service contract.

8. Collective intelligence architecture

The global intelligence service should learn across participating games, not only OrigOath.

Performance records should include engine version, strategy version, hardware capability class, workload characteristics, execution duration, frame impact, memory impact, quality validation and confidence.

Protect the model against inaccurate telemetry, malicious submissions, biased hardware samples and outdated performance data.

Never distribute unverified learned policies directly into production.

9. Open-source technology integration specification

Technology	Required evaluation
Three.js	Primary rendering foundation
NASA 3D Tiles Renderer	Hierarchical scenery streaming
NVIDIA Geometry Clipmaps	Continuous terrain algorithm
Meshoptimizer	Geometry compression and simplification
Basis Universal	GPU texture compression
glTF Transform	Asset compilation
Three Mesh BVH	Spatial acceleration
Recast Navigation	Navigation and crowd movement
OpenTuner	Competing optimization strategies
Apache TVM	Learned execution cost models
Vowpal Wabbit	Contextual bandit learning
River	Incremental learning
ONNX Runtime	Optional model inference
Optuna	Offline parameter optimization
OpenTelemetry	Distributed tracing
Perfetto	Performance trace analysis
Spector.js	WebGL diagnostics
Playwright	Browser automation
k6	Server and protocol load testing
MLflow	Model and experiment management

Additional architectural research should include Unreal, Unity, Godot, Babylon.js, PlayCanvas, Bevy, Filament, Ozz Animation, EnTT, FidelityFX and mobile frame-pacing techniques.

Not every technology should become a dependency. Some are research references, some are development tools and others are suitable for direct integration.

The requirement is to evaluate each technology and document whether we adopt, adapt or reject it.

10. Developer experience

This is what I want developers to experience when using Origin Engine.

import { OriginEngine } from "@origin-engine/core";
const engine = await OriginEngine.create({
  targetFPS: 60,
  optimization: "adaptive",
  visualIntegrity: "strict",
  localLearning: true,
  collectiveLearning: false
});
await engine.loadWorld("./world.json");
engine.start();

Five configuration properties should activate a substantial amount of internal functionality.

Advanced developers can register their own strategies, override qualified defaults, inspect traces and configure individual services.

Beginners should be able to use the engine without doing any of that.

11. Developer control center

ORIGIN ENGINE STUDIO

Proposed developer interface

Frame rate

60 FPS

P99 frame

18.2 ms

Coverage

100%

Active strategies

28

Model confidence

96%

Bottlenecks

0

Service intelligence

Terrain

GPU clipmaps

1.2 / 2 ms

Vegetation

Persistent instancing

0.6 / 1 ms

Characters

Adaptive skeletal updates

2.1 / 3 ms

Streaming

Predictive cache

0.8 / 2 ms

Resources

Protected residency

0.4 / 1 ms

Intelligence

Local cost model

0.12 / 0.25 ms

Recent intelligence decisions

Terrain strategy changed

Predicted travel workload increased.

Boss shaders prepared

Upcoming encounter detected.

Texture resources reclaimed

Memory pressure reduced.

Optimization rejected

Visual quality contract failed.

Illustrative dashboard values, not actual engine measurements.

The control center must support drill-down navigation from the entire engine to individual services, methods, source locations, execution strategies, dependencies and historical measurements.

Developers should also be able to disable autonomous adaptation and reproduce a specific performance configuration.

12. Proposed GitHub repository architecture

origin-engine/
  packages/
    core/
    scheduler/
    observability/
    strategies/
    intelligence/
    world/
    terrain/
    streaming/
    vegetation/
    renderer/
    materials/
    lighting/
    animation/
    entities/
    physics/
    navigation/
    networking/
    accessibility/
    recovery/
    assets/
    sdk/
    webgl/
    webgpu/
  tools/
    asset-compiler/
    profiler/
    visual-validator/
    benchmark-runner/
    replay-inspector/
    developer-studio/
  intelligence-platform/
    telemetry/
    training/
    model-registry/
    policy-distribution/
  integrations/
    three/
    nasa-tiles/
    meshoptimizer/
    basis/
    mesh-bvh/
  examples/
    hello-world/
    terrain-demo/
    vegetation-demo/
    dungeon-demo/
    multiplayer-demo/
    adaptive-learning-demo/
  benchmarks/
    traversal/
    camera-rotation/
    terrain/
    vegetation/
    crowds/
    multiplayer/
    memory/
    recovery/
  tests/
    unit/
    integration/
    visual/
    performance/
    security/
    compatibility/
  docs/
    architecture/
    tutorials/
    api/
    contributing/
    research/
  LICENSE
  NOTICE
  SECURITY.md
  CONTRIBUTING.md
  CODE_OF_CONDUCT.md
  GOVERNANCE.md
  ROADMAP.md
  README.md

Use a TypeScript monorepo initially. Avoid unnecessary microservices, package fragmentation and network communication between local engine components.

13. OrigOath as the proving ground

Production qualification environments

Canopyrest

Terrain, vegetation and forest density.

Bellfall Landing

Travel, roads, terrain and coastal rendering.

Dungeon environments

Scene readiness and uninterrupted geometry.

Raid encounters

Animation, effects, AI and multiplayer.

Capital cities

Crowds, architecture and resource pressure.

Mounted and aerial travel

Predictive streaming and horizon coverage.

Conceptual reference imagery, not actual OrigOath screenshots.

Every major engine capability must be exercised through actual OrigOath gameplay.

We should also build independent benchmark environments so other developers can reproduce our results without purchasing OrigOath.

14. Platinum performance certification

These are proposed engineering targets for defined reference hardware.

Measurement	Qualification target
Standard desktop FPS	60
High-end desktop FPS	120
Mobile FPS	30 sustained
Desktop P95 frame time	16.67 ms or better
Desktop P99 frame time	Below 25 ms
Main-thread streaming budget	1–2 ms per frame
Intelligence runtime overhead	Below 0.25 ms amortized per frame
Essential terrain coverage	100%
Missing dungeon geometry	Zero
Visible terrain seams	Zero on qualified routes
Severe traversal stalls	Zero frames over 50 ms on qualified routes
Committed progression loss	Zero in recovery tests
Continuous stability	24 hours
Consecutive teleport tests	100
Raid qualification	20 participants
World boss qualification	100 participants
Capital city qualification	250 visible players
Initial realm capacity	1,000 concurrent connections
Distributed capacity	10,000 eventual test target

The intelligence system must demonstrate measurable improvement against a static optimization baseline.

It must also be compared against a simple deterministic adaptive controller. Machine learning should only remain enabled where it provides additional value.

15. Mandatory completion criteria for every slice

Definition of done

0/16

Working production-quality implementation

Documented public interfaces

Dependency and license verification

Unit tests

Integration tests

Method-level instrumentation

Performance baseline measurements

Alternative strategy evaluation where applicable

Visual integrity validation

Failure and recovery testing

Memory and resource lifecycle testing

Security and privacy review

OrigOath integration validation

Independent sample or benchmark

Developer documentation

Rollback procedure

Passing thousands of gameplay unit tests is not sufficient if the actual rendered world still contains missing terrain.

Every slice needs evidence appropriate to its purpose.

16. Development execution roadmap

0.1

Foundation

Source extraction, instrumentation, orchestration, strategy contracts.

0.2

Continuous World

Terrain, predictive streaming, materials, dungeon readiness and vegetation.

0.3

Graphics Excellence

Assets, shaders, GPU resources, lighting, characters and animation.

0.4

Responsive Gameplay

Camera, input, collision, networking and recovery.

0.5

Autonomous Intelligence

Local learning, cost prediction, strategy selection and global coordination.

0.6

Collective Intelligence

Telemetry, model training, qualification and policy distribution.

0.7

Developer Platform

SDK, examples, tooling, visual inspection and documentation.

0.9

OrigOath Qualification

Production integration, physical hardware testing and scalability benchmarks.

1.0

Open-source Launch

Public repository, verified benchmarks, stable APIs and community governance.

The engine and OrigOath should maintain independent version numbers.

We can deliver improvements to OrigOath throughout engine development rather than waiting for Origin Engine 1.0.

17. Master implementation tracker

Origin Engine development program

0/32 verified

Planned: 32In progress: 0Verified: 0

00

Source audit and extraction

Planned

01

Core orchestration

Planned

02

Universal instrumentation

Planned

03

Bottleneck diagnosis

Planned

04

Strategy registry

Planned

05

Dynamic scheduling

Planned

06

Continuous terrain

Planned

07

Predictive streaming

Planned

08

Seamless materials

Planned

09

Dungeon readiness

Planned

10

GPU vegetation

Planned

11

Asset compiler

Planned

12

Memory and residency

Planned

13

Shader preparation

Planned

14

Lighting and weather

Planned

15

Crowd rendering

Planned

16

Animation and effects

Planned

17

Collision and navigation

Planned

18

Camera and accessibility

Planned

19

Frame pacing

Planned

20

Multiplayer synchronization

Planned

21

Fault recovery

Planned

22

Local learning

Planned

23

Global optimization

Planned

24

Collective learning

Planned

25

Visual quality assurance

Planned

26

Engineering intelligence

Planned

27

Developer SDK

Planned

28

Security and governance

Planned

29

OrigOath integration

Planned

30

Hardware qualification

Planned

31

Open-source publication

Planned

Copy development statusInteractive planning tracker. Not connected to the actual source repository.

18. Open-source community contribution model

I would recommend Apache 2.0 for the core engine, subject to legal and dependency review.

Community developers could contribute new rendering algorithms, optimization strategies, hardware profiles, asset processors, benchmark environments and performance models.

Every contributed strategy must pass correctness, licensing, security, visual quality and performance qualification before it becomes eligible for automatic selection.

This creates an ecosystem where developers can contribute competing solutions to the same problem.

Origin Engine learns which qualified solutions work best under different conditions.

The community benefits collectively.

19. Research and intellectual property

Before public release, we should prepare a technical white paper.

Proposed title.

Origin Engine. A Continuously Learning Architecture for Autonomous Real-Time Game Engine Optimization.

The paper should cover the architecture, instrumentation methodology, performance models, strategy selection algorithms, protected visual invariants, collective learning, fault recovery and reproducible benchmark results.

We should conduct a formal prior-art review and evaluate intellectual property protection before publishing potentially novel implementations.

We should also verify the availability of the Origin Engine name.

20. The long-term AIPOSTLE ecosystem

AIPOSTLE

Technology and innovation

OrigOath

Commercial MMORPG

Origin Engine

Open-source engine

Origin Intelligence

Learning platform

Origin Engine Studio

Developer tools, profiling, analytics and asset compilation

21. Our mission to the gaming community

ORIGIN ENGINE

Autonomous Learning Game Engine

Founded by Dr. James FombyAn AIPOSTLE Technology

Self-monitoring

Self-diagnosing

Self-learning

Self-evaluating

Self-optimizing

Self-recovering

Self-protecting

Open source

Community driven

Build beautiful worlds. Learn continuously. Improve collectively.

22. Final engineering directive

We should treat this as the master specification for the Origin Engine development program.

All 32 original implementation slices are required. Slices 32–46 (sections 23 and 24) extend the program; 32–35 are delivered, 36–46 are proposed and become required once approved. No slice should be marked complete without working implementation and supporting evidence.

The immediate priority remains the problems affecting OrigOath today. Continuous terrain, seamless ground materials, distant rendering, dungeon readiness, grass residency and smooth camera movement.

Build the intelligence infrastructure alongside these improvements so every subsequent engineering decision produces measurable knowledge.

The full source audit remains outstanding. No engine extraction, model training, library integration or public repository creation has been completed through this specification. The interfaces, branding, roadmap, licensing recommendation and numerical targets are proposed and require verification.

Dr. James, the greatest opportunity here is not simply creating another game engine. It is creating an open-source engine that helps developers understand why their games perform poorly and provides qualified mechanisms to improve them.

If we can prove that through OrigOath, publish reproducible results and make the technology accessible to independent developers, we could make a meaningful contribution to the gaming community.

23. Program status at 0.5.0 and path to 1.0

This section records what exists, what was added in 0.5.0, and what remains, measured against the definition of done in section 15. It is the working checklist until 1.0.

23.1 Honest overall position

Slices 01–28 and 31 have working code and automated checks, but most of them run headless: they decide and measure, and do not yet draw or ship. Under section 15 ("no placeholder implementations should be considered complete"), a slice is complete only when it also has production integration, performance baselines on real browsers, failure testing and OrigOath validation. By that standard the engine is a verified decision and measurement core with two production-grade world systems (grass and horizon). It is not yet a complete engine.

23.2 Delivered in 0.5.0

Resident grass (slice 32; packages/vegetation/src/field.ts)
* Grass lives in world-anchored cells generated from world coordinates only. A rebuild or warp cannot move a blade.
* Cells fill nearest first, biased toward travel direction, inside a cell count and/or millisecond budget.
* The fill queue is never restarted by movement; queued work is dropped only when it leaves range plus hysteresis.
* Density changes keep old cells drawn until replacements exist.
* Evidence: under a one-cell-per-frame budget, near coverage while walking is 100% against 5.7% for the rebuild-on-move baseline, which needs over 100 frames to fill after stopping.
* Fixed: VegetationService placement previously depended on the anchor position and reshuffled blades after a warp.

Horizon ladder (slice 33; packages/terrain/src/horizon.ts)
* Nested clipmap grids with equal vertex counts, each twice as wide as the one inside it.
* The coarsest level is built synchronously at start and is essential: it is never removed and always rebuilds first.
* A level that must move is rebuilt into a pending buffer inside a vertex and/or millisecond budget, and swaps only when complete. Nothing is unloaded before its replacement exists. Useful work in progress is never discarded.
* Evidence: at 60 m/s with a two-row-per-frame budget, 0 holes in 96,000 coverage checks. A uniform-chunk baseline with the same vertex budget and horizon distance leaves holes. In the showcase tour the ladder keeps the ground with about 25,000 resident vertices against about 576,000 for uniform 4 m chunks.

Adaptive cost prediction (slice 34; packages/intelligence/src/adaptive.ts)
* One forgetting recursive-least-squares model per workload and strategy, predicting frame cost from scene features the game supplies.
* Lower-confidence-bound choice, so uncertain strategies are re-checked; a minimum sample count per strategy.
* Drift detection reopens the model and logs an event when measurements stop matching predictions.
* Quality failures disqualify a strategy for that workload; pins always win; a choice predicted past the frame limit is refused when it is worse than the current one. Deterministic for a given sample sequence; reset() forgets.
* Evidence: on a varying-load benchmark it averages 4.28 ms against 5.09 ms for the best static choice and 5.90 ms for the averaging LocalLearner.

Learner memory (slices 22 and 44 groundwork; packages/intelligence/src/memory.ts)
* AdaptiveLearner.snapshot() and restore() save and reload everything learned: prediction models, quality bans and pins.
* LearnerMemory signs the state with the device's Ed25519 key and stores it per device class in any key/value store (localStorage, IndexedDB, a file). zoneWorkload(zone, workload) keeps each world zone's learning separate.
* Warm start: a restored learner chooses correctly at once instead of re-measuring from zero. Restored certainty is widened so fresh samples correct it, and drift detection still catches a changed device. In the benchmark, a restored learner facing a device that had become three times slower for one strategy switched after a single sample.
* A missing, corrupted, tampered, foreign-signed or mismatched save is refused with a reason, and play starts fresh. Memory can never break the game. A full save is about half a kilobyte.
* The showcase remembers between visits: the device key lives in IndexedDB and the signed learner state in localStorage. Since phase 1, this applies when the adaptive learner controls grass (?ctl=adaptive). The default rule controller, chosen by the section 14 comparison, keeps no learned state. Benchmark runs never load or save. restore() resets the session's recheck counters, so restored strategies are re-measured within recheckAfter decisions.

Security (slice 24 and 28 update; packages/intelligence/src/signing.ts)
* Ed25519 signatures through WebCrypto for collective policies and hardware profiles. A forged, altered or wrong-key policy or profile is refused.
* The FNV seal remains only as a corruption checksum and is documented as such.

Streaming resilience (slice 07 update)
* A world that requests 3D Tiles when the optional package is not installed no longer throws. The heightfield remains the ground and the status explains why.

Browser kit and showcase (slice 35; tools/build-browser, examples/showcase)
* npm run build:browser produces dist/origin-engine.browser.js (no bundler, no install) and dist/showcase.html.
* The showcase runs the typical streaming pattern and Origin Engine side by side on one camera path with one shared per-frame budget. Ground coverage is measured from rendered pixels against rays that must hit land; grass fill after a stop is timed; the adaptive learner chooses grass drawing live and can be shown adapting to a simulated slower device.

Test suite: 88 tests, all passing (60 at the memory slice, 28 added in phase 1). Benchmark baselines (RebuildingGrass, ChunkStreamer) are kept for comparison only.

23.3 Remaining work against the original slices

Rendering and graphics (slices 10, 13, 14, 15, 16; section 7 rendering row)
* Done in phase 1: a three.js render backend (packages/renderer/src/three.ts) that draws the horizon ladder, resident grass, TerrainService meshes and the lighting plan on WebGL 2, with WebGPU behind the backend selector and a measured fallback when WebGPU fails on start. Remaining: a WebGL 1 compatibility profile (three.js no longer supports WebGL 1), WebGPU measured on real hardware, shadow maps.
* Actual shader compilation and warm-up on qualified routes, measured in a browser.
* Dynamic, cached and baked lighting; cascaded shadows with reduced and simplified alternatives; weather that preserves combat readability.
* Skinned characters, scheduled and distant animation, crowd rendering against hardware budgets, GPU and pooled particles.

Assets (slice 11; section 9)
* Working glTF Transform, meshoptimizer and Basis Universal pipeline with LOD generation and compression, replacing the present checks.

Physics and navigation (slice 17)
* three-mesh-bvh collision and Recast navigation and crowds, with alternative strategies that preserve authoritative movement.

Multiplayer (slice 20; section 14)
* An authoritative server, interest management, prediction and reconciliation over real sockets, and k6 load tests. Targets: raid 20, world boss 100, capital city 250 visible players, 1,000 concurrent connections per realm, 10,000 distributed.
* Phase 3 status: packages/server (authoritative Realm over WebSocket with a durable journal) and RealmClient (prediction, reconciliation, interpolation, tentative digs, reconnect), with failure tests for datagram loss, TCP stalls, a latency spike, a cut connection and a crashed server. k6 load tests (benchmarks/load, server and k6 on one 4-core Xeon VM over loopback, not reference hardware): raid 20, world boss 100 and capital city 250 visible players meet every check (capital: each player sees the other 249, server tick P99 23.4 ms of a 50 ms budget, end-to-end input-to-snapshot P95 70 ms). 1,000 concurrent connections all stayed connected with tick P99 33–35 ms, but missed three checks: 12–12.5% of ticks started late (target ≤ 1%), and end-to-end P95 was about 195 ms for input and 185 ms for digs, measured while the load generator used 2.4 of the 4 cores. Next: run k6 from a separate machine to separate the generator's load from the server's, and cut per-message cost. 10,000 distributed connections not attempted.
* Phase 3 showcase: the voxel showcase's Together phase runs the same realm host and protocol inside the page (LocalRealm, driven from the frame loop) with 24 other clients, drawing players from the camera client's interest set and edits only when committed. Measured in headless Chromium on SwiftShader, same VM, not reference hardware (benchmarks/browser/voxel-multiplayer.json, voxel-multiplayer-badnet.json): 22 of 24 players sent (16 / 4 / 2 at 20 / 10 / 5 Hz, the 2 beyond 96 m never sent), all committed edits drawn, a refused build rolled back, a cut link resumed as the same player in about 0.46 s (0.8 s on a 120±80 ms, 8% loss link), at most 2 corrections, RTT P95 about 155 ms on a 30±10 ms link, client work P95 0.5 ms a frame, realm tick P95 0.6 ms, ground coverage minimum 0.9993. It exposed two protocol faults the ws tests could not (a reliable message overtaking its welcome stalled the channel; a timer-starved page realm fell behind), both fixed and tested. The slice is not complete: the 1,000-connection misses above stand, and 10,000 distributed connections and reference hardware remain. Re-measured on a real GPU (Apple M1 Max, Metal, Chromium 160, current commit; Notes was using one of 10 cores; benchmarks/browser/m1-voxel-multiplayer.json, m1-voxel-multiplayer-badnet.json): 60 FPS with no frames over 50 ms, RTT P95 92–117 ms on the 30±10 ms link, reconnect 347–364 ms (636 ms on the bad link), every committed edit drawn, realm tick P95 0.3–0.4 ms.

Intelligence (slices 22–24, 26)
* Global coordination across services with rollback limits (slice 23).
* Done in phase 1 for grass drawing (benchmarks/browser/section14.json): static baseline, deterministic RuleController and AdaptiveLearner.chooseWithin, measured in Chromium on a normal, a slow and a slowing device. Against the static baseline both adaptive controllers cut budget overruns from 100% to 1–2% on a slow device and from 51% to 1–2% when the device slows mid-route. The learner was not measurably better than the rule controller (overruns 1.1% vs 1.9%, detail within 2 points), so the gate keeps machine learning off for this workload and the showcase runs the rule controller. Remaining: the same comparison for each other adaptive workload. Re-run on a real GPU (Apple M1 Max, Metal, Chromium 160, current commit; Notes was using one of 10 cores; benchmarks/browser/m1-section14.json): the same decision, the rule controller with machine learning off.
* Measured in phase 1 (Chromium, SwiftShader, 4-core Xeon): 0.003–0.004 ms amortized per frame for the learner and 0.001 ms for the rule controller, against the 0.25 ms target. Still to be measured on reference hardware. On an Apple M1 Max (Metal, Chromium 160): 0.004 and 0.001 ms.
* Collective learning service: consented telemetry intake, poisoning and bias defences, offline training, verified and signed policy distribution. Clients keep working with the network off.

Qualification and proof (slices 25, 30; section 14)
* Done in phase 1: tools/browser-bench (npm run bench:browser) runs the showcase route in Chromium and reports FPS, P95 and P99 frame times, stalls over 50 ms, main-thread streaming, pixel-measured ground coverage and grass fill. Remaining: seam detection, more routes, Firefox and Safari, and reference hardware (results so far are software-rendered).
* 24-hour stability, 100 consecutive teleports, recovery without committed progression loss.
* Reference hardware classes (standard desktop, high-end desktop, mobile) and published, reproducible results.

Governance and tracking (sections 9 and 15)
* An adopt / adapt / reject decision, with reasons and licences, for each of the 20 technologies in section 9.
* A per-slice tracker of the 16 completion criteria in section 15, kept in docs/SLICE_STATUS.md.

OrigOath (slices 00, 29)
* OrigOath is a height-map world, not a voxel world: its ground is a height function, with no digging. Its source is now available for the audit of slice 00. The audit and the integration are done in the game's own repository; what the engine needs for them is general and is built here as slices 53 to 70. OrigOath's production engine stays separate until its own proof routes pass.

23.4 Proposed additions beyond the original slices

36 Voxel world and voxel level of detail
Phase 2 status: implemented in packages/voxel and measured in headless Chromium on SwiftShader (benchmarks/browser/voxel-workers.json), not on reference hardware. Phase 4: surface-nets quads that folded near sharp edits left inward-facing, culled triangles (visible holes); quads now take their facing from both halves and split along the diagonal that keeps both triangles facing out. On an Apple M1 Max (Metal, Chromium 160) the origin ground coverage minimum is 0.995 in all 8 visits measured (benchmarks/browser/voxel-fold-fix.json). Drawn chunks waiting on an edit now build straight after uncovered ground and skip the in-flight cap, since a player in a fresh pit otherwise sees the pre-edit surface from below; the first measurement (2,204 to 345 frames with a drawn chunk more than 30 frames behind its edits, over 4 visits) was taken on a heavily loaded machine; re-measured with other applications closed, neither the old nor the new priority showed such frames (worst 5–29 frames, benchmarks/browser/voxel-edit-lag-before.json and -after.json), so the benefit is not shown on a quiet M1 Max. A signed-density field with caves and sphere edits, resumable surface-nets meshing in workers, a nested voxel clipmap that builds coarsest first and swaps only complete levels, and a holed horizon-ladder impostor. Over two visits of the voxel tour (walk, dig, gallop, a 1.8 km teleport, combat, fly, land, menu), pixel-measured ground coverage stayed at or above 0.994 with 0 missing near chunks; the typical single-LOD streamer fell to 0.017–0.049 with up to 39 missing near chunks. Main-thread streaming P95 0.7–0.8 ms, P99 1.6–1.7 ms; 32 of 4,144 frames exceeded 2 ms (maximum 6.7 ms), mostly when a level region moves and the wanted set is rebuilt, and some are garbage-collection pauses. Re-measured on a real GPU (Apple M1 Max, Metal, Chromium 160, current commit; Notes was using one of 10 cores; m1-voxel-workers.json, m1-voxel-main.json): 60 FPS, ground minimum 0.995 with workers, streaming P95 0.5 ms and maximum 2.7 ms; with workers off, P95 1.6 ms and a Dig-phase ground minimum of 0.991, below the SwiftShader 0.994. That dip was a one-frame seam between a chunk showing a new pit and a neighbour not yet rebuilt; edited meshes of drawn chunks now swap in together per edit, and the benchmark, which classes hole pixels near edits from rendered pixels by how deep their rays go under the surface, finds 0 see-through samples in every visit with or without workers (benchmarks/browser/m1-voxel-edit-groups-main.json, m1-voxel-edit-groups-workers.json).
Originally: the original spec assumes a heightfield; games whose ground can be dug need more. (An earlier version of this section called OrigOath a voxel game. It is not: voxels are a feature of the engine, not a requirement of OrigOath.) Required: chunked voxel storage, greedy or surface-nets meshing in workers, voxel LOD that applies the horizon-ladder rules (coarse first, swap only when complete), and voxel horizon impostors. Acceptance: no blank distance and no missing near chunks on qualified voxel routes under the streaming budget.

37 Worker and off-main-thread execution
Phase 1 status: terrain (horizon ladder) and grass generation run in Web Workers through packages/workers with transferable buffers and a tested main-thread fallback; main-thread streaming in the browser is P95 0.3 ms, P99 0.4–0.5 ms, with 0.2–0.4% of frames over 2 ms (also without workers). Phase 2: voxel meshing and coverage expectations also run in workers, with the same main-thread fallback.
Originally: all generation ran on the main thread. Required: terrain, grass and meshing in Web Workers with transferable buffers, a main-thread budget of 1–2 ms for streaming (section 14), and graceful fallback where workers or SharedArrayBuffer are unavailable.

38 Gameplay foundations
Audio (spatial, pooled), input mapping across keyboard, gamepad and touch, UI layer, save and load with versioned schemas, and an entity system for game logic. Each follows the universal service contract in section 5.
Status: all five parts implemented (spatial and procedural audio, input mapping, the UI layer, save/load, entities); not complete, since no physical gamepad or touch screen has been tried (touch is checked through Chromium's touch pipeline, the gamepad with fakes only) and every measurement is from one machine. Spatial audio (packages/experience/src/spatial.ts) places sounds in the world and mixes them through a fixed pool of 16 voices: the loudest at the listener are heard, the rest are virtual and cost no audio nodes; HRTF panning falls back to stereo, then centred, then silence; the voxel raycast muffles sounds behind terrain within a ray budget; the voice cap steps down with a logged reason when mixing is over budget. An offline render checked from its samples confirms direction (3.8–3.9× louder on the near side), distance (4.0× from 4 m to 16 m) and occlusion (0.14 of the open level). In the voxel showcase the herd's calls, hooves and bells and every dig are placed; mixing costs 0.042–0.048 ms a frame on average, P99 0.2 ms (benchmarks/browser/voxel-spatial.json, Apple M1 Max, Metal, Chromium 160). The entity system (packages/entities/src/world.ts) runs game logic on a fixed 30 Hz step with a seeded random, so the same inputs give the same world and a saved world continues identically; changes during iteration are deferred, failing systems are isolated and reported, and optional presentation systems are thinned with a reason when over budget. A herd of 120 animals on the voxel ground costs 0.10 ms a frame on average, P95 0.3 ms, maximum 3.1–7.4 ms, with 0–1 frames over 50 ms in the whole visit (benchmarks/browser/voxel-entities.json, Apple M1 Max, Metal, Chromium 160). The coverage probe now measures the ground only, hiding players and animals that stand in front of it. Save and load (packages/experience/src/save.ts) keeps two checksummed generations per slot so a failed or interrupted write never loses the last good save, migrates old versions one step at a time, refuses corrupt, foreign or invalid saves with a reason, and never overwrites a save from a newer game; in the voxel showcase 20 of 20 saves loaded back identical, save median 0.1 ms, at most 1.4 ms, load at most 0.5 ms (benchmarks/browser/voxel-save.json). Input (packages/experience/src/input.ts) maps keyboard, gamepad and touch to named actions sampled once a frame, releases everything a vanished source held, makes rebinding a reversible pin, and saves bindings under a schema version that falls back to the defaults when the data is bad. Measured on an Apple M1 Max (Metal, Chromium 160): mean 0.018–0.020 ms a frame against 0.05 ms, at most 0.6 ms. The UI layer (packages/experience/src/ui.ts) draws accessible DOM menus driven by the same actions, with a controls screen that rebinds every action; it costs 0.003–0.004 ms a frame on average, and the slowest single render is 6.0–6.7 ms (benchmarks/browser/voxel-ui.json). The gamepad is tested with fakes only. Touch is checked through Chromium's own touch pipeline as a phone (benchmarks/browser/touch.json, 8 of 8): stick, look with a second finger, cancellation, and the share of the screen the panels leave open (87% landscape, 93% portrait, after a fix for phones held sideways, which got the desktop panels covering 95%). Input samples of up to about 5 ms in the first measurement did not recur once other applications on the machine were closed. Ground-coverage dips first seen in benchmark runs with input were folded voxel mesh triangles, not input (fixed under slice 36). Procedural ambience (packages/experience/src/ambience.ts) plays in both showcases: footsteps and hoofbeats from ground speed, wind and a flight drone from speed and height, rain and thunder from the weather, birds on calm clear days, and one-shots for digging and teleports. No audio files; gesture-started; silent fallback when no audio device exists.

39 Origin Studio editor and control center
A browser editor with the control center from section 11: live frame metrics, active strategies, learner predictions and events, bottlenecks, coverage overlays, and world editing. Every adaptive decision is explainable from the Studio (section 1).

40 Package distribution, templates and documentation
Publish compiled JavaScript packages with type declarations to npm (packages currently export TypeScript source), starter templates, tutorials, API reference, and public benchmark pages against plain three.js and Babylon.js.

47 Adaptive visual quality
Originally: slices 14, 15 and 16 verify lighting, weather, crowds, animation and effects as plans and budgets, and the three.js backend draws a lighting plan, but the demos still look like technical demonstrations: there are no shadows on screen, no material response to light, no water, no trees or bushes, and no post-processing. Required, on screen and measured:
* Shadows and lighting drawn from the slice 14 plan: cascaded sun shadows, sky and hemisphere light, and a time of day.
* Physically based materials (base colour, roughness, normal) for terrain, voxels and props, with texture streaming whose resolution adapts per device and never leaves a surface untextured.
* Water: rivers, lakes and waterfalls, with reflection and refraction that scale with the device.
* Vegetation beyond grass: trees, bushes and ferns with wind, built on the resident grass system (slice 32) and its world-anchored cells, so a warp cannot reshuffle them. Distant forests and undergrowth are drawn as aggregated voxel volumes through the voxel clipmap and horizon ladder, with full models only near the player, so a dense forest never thins to an empty hillside at range (the approach current desktop engines use for foliage, applied to the browser).
* Many dynamic lights (lanterns, fires, spells) through clustered lighting on WebGPU, with a capped light count on WebGL 2; the governor sets the shadow-casting light budget per device.
* Weather on screen from the slice 14 plan: rain from drizzle to downpour, thunderstorms, hail, sleet, snow, blizzards, fog, wet and snow-covered surfaces, and flash floods that form bodies of water in hollows, with combat readability kept above 0.5 and footstep sounds to match.
* Characters and animation drawn from slices 15 and 16, and particles from the capped effect pool.
* Real character geometry: people and animals can come from skinned glTF models with their own animation clips (walk, run, idle, graze, dig, strike), not only the procedural rigs. The clips are baked into the same bone texture, so a crowd of models still draws in a few instanced calls, keeps planted feet on slopes, follows the character detail levels, never hides anyone and keeps the protected target in full. Models ship with the game and load from its own origin; every model's source and licence is recorded in the third-party list and must be on the allow-list (CC0 or similar); if a model is missing or fails to load, the procedural rig of the same kind stands in, with the reason recorded and a test that proves it. Measured: the 300-character crowd's cost with models against the procedural rigs (0.6–1.5 ms by level on the M1 Max).
* A post-processing stack: tone mapping, colour grading, bloom, ambient occlusion, depth of field and atmospheric haze.
Every effect in this slice is optional detail under section 1 and the zero-settings governor (section 24): each has levels that scale down per device, every change records why it was made and is masked as in slice 42, a pin or reset() undoes it, and none may reduce ground coverage, terrain, dungeon geometry or gameplay correctness. Each effect is measured on reference hardware (frame cost at each level, and the coverage probe unchanged) and shown in the voxel showcase beside the baseline. The engine makes the look possible; art direction and assets decide it, so the slice ships a small set of example materials and models and documents how a game supplies its own.
Status: all 10 parts implemented (shadows and lighting; post-processing; water; vegetation; weather; characters and animation; particles; surface materials; many dynamic lights; real character geometry). Not complete: the ten parts are on screen and measured on one machine with WebGL 2 only; nothing is measured on a phone or a weaker GPU, WebGPU draws most effects as their plain fallbacks, and the section 15 criteria have not all been checked. Shadows and lighting: a time of day from the lighting package (skyAt: sun and moon as key light, hemisphere light, fog and sky, never under half the golden-hour light), cascaded sun shadows on WebGL 2 with five levels from 4 cascades at 2048 to off (on WebGPU one camera-following shadow map, with the reason recorded), chosen by VisualQuality from the zero-settings governor's level, changed only in the governor's masked frame with its reason, pinnable from the menu and undone by reset(). GPU time is measured per draw with EXT_disjoint_timer_query_webgl2. In the voxel showcase, measured on an Apple M1 Max (Metal, Chromium 160, benchmarks/browser/m1-voxel-shadows.json, 2 visits): Origin's half costs 1.23 ms of GPU a frame (P95 1.85 ms) at 4 cascades and 0.60 ms (P95 1.02–1.07 ms) at the level the governor settled on, against 0.34–0.36 ms for the unshadowed baseline half; the sweep from the same two views reads coverage 1.0 at every level, so shadows never hide ground; the first frame after a level change costs up to 58.5 ms at eye level on a cold first visit (42.8 ms on the second), as the programs rebuild, so a change is held for a masked moment; 60 FPS with 0 frames over 50 ms, ground minimum 0.995, no see-through holes near digs, no console errors. Post-processing (packages/renderer/src/post.ts): the scene is drawn into a multisampled HDR target and finished by one shader family with a switch per feature (bloom through a mip chain, ambient occlusion at half resolution, distant blur from a quarter-resolution copy, haze toward the fog colour with a sun glow, capped at 25% of a pixel), ACES filmic tone mapping and grading, in five levels from all of them to off. On WebGPU, without render targets or when a post shader fails to compile it turns itself off, records why and draws the scene straight to the screen; without float targets it runs on 8-bit targets and says so (tests/post.test.ts). Measured on the same M1 Max (benchmarks/browser/m1-voxel-post.json, 2 visits): at eye level the full stack adds 1.25–1.30 ms of GPU a frame to 0.77–0.79 ms without it, bloom and haze 0.30–0.50 ms, tone mapping and haze 0.06–0.27 ms; coverage 1.0 at every level from both views, and ground contrast read from the finished pixels is 1.09–1.38 times the picture without post-processing, never less. The first measurement found a 350 ms stall the first time the governor moved to a lower level during play: the scene's shaders compile separately for the post target, and that pair of levels had not been drawn. Every governor level's pair of shadow and post levels is now drawn once on the loading screen (up to 348 ms on a cold first visit, 25–44 ms on the second); since then 0 frames over 50 ms in both visits, 60 FPS, ground minimum 0.995, no see-through holes, no console errors. The family is GLSL with #define switches on WebGL 2; it is not yet written in TSL (slice 49), so WebGPU has no post-processing. Water: lakes are world content, flooded from the ground's own valleys to a level from a seed point (packages/water, pure and deterministic; a seed on dry ground, in a body already flooded or outside the area is recorded, never silently turned into water), drawn over every cell touching a flooded node so the ground cuts the shoreline, with depth per vertex for colour, see-through and a soft shore, and a cascade down the steepest bank of each lake. The look (packages/renderer/src/water.ts) has four levels and no off, since the lakes are content: a mirrored render with an oblique near plane plus a refraction render of the lakebed, a mirrored render without the near detail, and sky reflection with or without waves; the extra renders run only when a lake is in view and the camera is above it, and leave out what cannot show (wholly under the water in the reflection, away from the lake in the refraction). On WebGPU or when a water shader fails, lakes are drawn with a plain transparent surface and the reason is recorded; under a lake the fog closes in. Both halves of the voxel showcase draw the same lakes; the baseline keeps the cheapest look. Measured on the M1 Max (benchmarks/browser/m1-voxel-water.json, 2 visits): the lakes are built in 26–35 ms during loading (74 ha and 24 ha, cascades of 10.5 m and 8 m); at the richest level water adds about 1.0 ms of main-thread work a frame (3.2–3.3 ms against 2.2–2.3 ms) and about 1.0 ms of GPU (3.4–3.5 ms against 2.3–2.5 ms) on the tour; from the shore the richest level costs 1.6–1.9 ms of GPU against 0.95–0.98 ms for calm sky reflection; coverage is the same at every level, and the water's footprint in the finished picture is 0.25–0.26 of the lakeside view and 0.658 from above at every level, so the same lakes show everywhere; 60 FPS, 0 frames over 50 ms, no console errors. Found while measuring: at a level of −20 m the valley lake spilled into the hollow the teleport lands in, and the tour's combat ran on a lakebed under 8 m of water for 600 frames; the valley now stops at −24 m and the tour stays dry. One reflection plane is drawn per frame (the nearest lake's level). Vegetation: trees, bushes and ferns from one forest density field in world-anchored 32 m cells (the same plants whether the player walks or teleports in), excluded from lakes and their banks, steep ground and dug ground, with digs regrowing the cells they touch first; drawn as six instanced meshes with persistent slots (only changed cells are rewritten), detailed and simple tree models by distance with hysteresis, and wind in the vertex shader (GLSL and TSL). Beyond the models the same forest is a canopy shell (tree height where the forest is dense, below the ground where there is none) drawn through a second horizon ladder with a hole the models fill; it is a visual surface outside the measured ground, not part of the voxel field, which carries collision. The four levels change where the models end (trees to 320, 240, 180 or 130 m), never where the forest ends; the baseline draws the same models to 180 m and nothing beyond. Measured on an Apple M1 Max (Metal, Chromium 160, m1-voxel-vegetation.json, 2 visits): forest covers 13–96% of Origin's view between 320 and 2,000 m on the tour and none of the baseline's beyond 240 m (from rendered pixels per distance band); plant streaming 0.2 ms a frame (P95 0.3); Origin's GPU time at the richest level on the tour is 5.1 ms p50 against 3.4–3.5 ms before vegetation (4.0 ms in an earlier run), 1.2–1.3 ms at the settled level; in the densest forest 2,250 instances draw at 1.8–2.7 ms GPU with coverage 1.0 at every level and no clear drop between levels; 60 FPS, 0 frames over 50 ms, 0 see-through holes near edits. A 66.7 ms first-use compile in the forest, found in the first run, is fixed by warming every plant model on the loading screen. Weather: rain, storm and fog fronts are a pure function of the clock (WeatherCycle in the lighting package), so every player sees the same weather, and wetness soaks and dries on the same clock; overcast() puts them on the SkyState that lights, fog, water and post-processing already read. Combat readability (light × fog transmission × rain transmission at 40 m) is held at or above 0.5 by raising the light when fog or rain would break it. Rain is one instanced draw fixed in the world, stopped by a shelter map of the edited ground and the lakes, so caves and overhangs stay dry (0 rain pixels in a cave 25 m down, checked in the browser); wet ground darkens, reflects the sky and gathers puddles where it is flat, through uniforms only, so weather never compiles a program in play. Lightning flashes are always more than 3 s apart. The four levels change streaks, splashes and wet detail, never the weather itself; WebGPU or a failed shader gets plain line rain and no wet surfaces, with the reason. Measured on an Apple M1 Max (Metal, Chromium 160, m1-voxel-weather.json, 2 visits): a storm adds 0.20 ms of GPU at the richest level and 0.00–0.05 ms at the others in the visit with a steady GPU clock; tour GPU at the richest level 5.5 ms p50 against 5.1 ms; a player-sized figure at 25 m keeps 0.55–0.69 of its clear-weather contrast in a storm, read from finished pixels at one hour with one figure colour; coverage 1.0 in every case; 60 FPS, 0 frames over 50 ms, 0 see-through holes near edits. Ambient occlusion's false lines on near-flat ground (its half-size pass unprojected depth away from where it was measured) are fixed: flat ground is darkened by 0 of 255, from up to 14, at no measurable GPU cost (m1-voxel-ao-fix.json), and every benchmark run checks it. Every kind of weather: drizzle, rain, downpour, thunderstorm, hail, sleet, snow, blizzard and fog. Snow lies on the ground and the trees and melts after, hail whitens the ground a little, and heavy rain fills the terrain's own hollows with flash floods up to 1.2 m deep, which drain after (packages/water/src/flood.ts; a drawn surface only: it never changes movement or collision). Footsteps crunch in snow and splash in water; hail ticks and a blizzard howls. The showcase's weather cycle is two laps long, and its menu can hold any kind or go to the nearest flood. Measured on an Apple M1 Max (Metal, Chromium 160, 2 visits each): the cold lap (m1-voxel-weather-cold.json) and the standard lap (m1-voxel-weather-kinds.json) both run at 60 FPS with 0 frames over 50 ms, 0 see-through holes near digs and weather-sweep coverage 1.0; tour GPU P50 at the richest level is 5.8 ms on the cold lap and 5.5 ms on the standard one; a figure at 25 m keeps at least 0.546 of its clear-weather contrast; 280 flood pools are found in 130-134 ms while loading, and moving their surface costs at most 0.5 ms (the cold lap ran before the flood map was widened from 121 pools to 280). The benchmark tour itself never walks into a pool; wading was checked separately with real key presses in Chromium. Part 6, characters and animation (`Crowd`, `Animator` and rig tables in the animation package, `CharacterView` in the renderer; slices 15 and 16): people and grazing animals with skeletons described as data. Steps are laid out from the ground speed, so a planted foot does not slide (tested from 0.5 to 6 m/s) and stands on its own piece of a slope; bodies lean, turn, breathe, look at the viewer, graze, guard, strike and fall. Every character's bones are a row of one texture and the GPU does the skinning, so 120 to 300 characters take at most four draws, shadows included in the same pose. Four levels change how far the detailed model reaches and how often distant characters are posed (every 2nd, 4th or 8th frame); none hides anyone, moves anyone or demotes a protected target. The one undrawn case, counted, is a body the camera is inside. Fallback with its reason: on WebGPU, or if the shader does not compile, everyone is drawn at rest. Showcase: the herd, the players sent to you (shirts still coloured by update rate, with shovels they swing when they dig) and three sparring figures in the fight replace capsules on both halves; the baseline draws and poses everyone in view in full; menu entry "Characters". Measured on an Apple M1 Max (Metal through ANGLE, Chromium 160), `m1-voxel-characters.json`, two visits: 60 FPS, 0 stalls over 50 ms, 0 see-through holes near edits, 0 console errors; animating the tour's 120 to 144 characters takes 0.10 ms a frame on average (baseline 0.15 ms). Tour GPU P50 at the richest level is 6.05–6.09 ms, up from 5.54 before. A crowd of 250 people and 50 animals in view: animation P50 1.4–1.5 ms at the richest level and 0.6 ms at the cheapest, against 2.0–2.3 ms the usual way; GPU above an empty scene 0.45–0.83 ms on the first visit and 0.35–0.82 ms on the second, against 1.6–2.2 ms; the crowd covers 4.8% of the view at the richest level and 4.6% at the cheapest. GPU differences between Origin's own levels are inside the measuring noise (two identical set-ups differed by 0.3–0.4 ms), so on this machine the lower levels are shown to save animation time, not GPU time. Not measured on a phone or a weaker GPU. Part 7, particles (`ParticleField` and the effect table in the animation package, `ParticleView` in the renderer; slice 16's capped effect pool): dirt and dust from digs, dust, snow or spray under hooves by what lies on the ground, sparks from blows, spray where cascades land, falling leaves, and two camp fires with flame, embers and smoke that rain beats down. A particle's whole flight (start, velocity, wind, when it lands on the slope) is written once at birth and the GPU works out the rest, so a living particle costs no processor time and no upload, and everything is one draw. Four levels hold at most 4,096, 2,048, 1,024 or 384 particles; what does not fit is trimmed, taken from something less important or refused, and counted; an important hit always shows its smallest readable number. Smoke and dust thin out along the line of sight to the current target. Fallback with its reason: on WebGPU, or if the shader does not compile, at most 1,024 plain dots placed by the processor. The baseline gets the same events as plain dots placed by the processor and uploaded whole each frame. Menu entry "Particles". The distant blur no longer smears bright sparks into blocks (a weighted copy, and lights stay sharp). Measured on an Apple M1 Max (Metal through ANGLE, Chromium 160), `m1-voxel-particles.json`, two visits: 60 FPS, 0 stalls over 50 ms, 0 see-through holes near edits, 0 console errors; tour GPU P50 at the richest level 6.08 ms (6.05–6.09 before). On the tour (at most 435 alive) the view's frame work is 0.006–0.007 ms on average against 0.014 ms, and uploads 0.1–2.3 KB a frame against 1.3–12 KB in the phases that have particles. A busy fight with 4,027 alive: frame work 0.012–0.014 ms against 0.42–0.48 ms and 26 KB a frame against 112 KB, but the GPU pays 2.5–2.7 ms over the same view without particles at the richest level (1.8–2.1, 0.8–1.0 and at most 0.3 ms at the lower ones), where the baseline's dots cost no more than the measuring noise: real puffs cover 21% of the view against the dots' 9%. Ground coverage reads 1.0 at every level, and a person in the thick of it keeps 0.99–1.04 of their contrast with the ground (baseline 0.87). Not measured on a phone or a weaker GPU. Part 8, surface materials (`packages/materials/src/surfaces.ts`, `SurfaceView` in `packages/renderer/src/surfaces.ts`): grass, straw, soil, rock, snow and bark as physically based materials (base colour, normal, roughness, openness to the sky), made from recipes on the device, nothing downloaded. Textures are ratios that average 1, so the world's own colours stay in charge and the detail fades into them with distance. They are read by world position, so pit walls, caves and overhangs need no texture coordinates; the mesher records how deep each vertex lies below the unedited ground, so a cut shows turf, then soil, then rock. Rain makes them smoother and darker and snow fills their relief. Streaming: four levels ask for 512, 256, 128 or 64 texels (16.8, 4.2, 1.0 and 0.3 MB on the GPU); one worker of its own makes the set, one layer is uploaded a frame, and the set in use is drawn until the next is whole. Changes are numbers and textures, never programs. Fallbacks with their reasons: without a worker, textures are made on the main thread at 64 texels; on WebGPU, or if the shader does not compile, surfaces keep their plain colours. A game supplies its own by passing a table to `SurfaceLibrary`: the first five rows lie on the ground (turf, dry turf, soil, rock, snow), later rows are for props, asked for with `SurfaceView.material({ only: name })`. Showcase: Origin's ground and camp-fire logs wear them, the baseline keeps plain colours; menu entry "Materials". Measured on an Apple M1 Max (Metal through ANGLE, Chromium 160), `m1-voxel-materials.json`, two visits: 60 FPS, 0 stalls over 50 ms, 0 see-through holes in 250 samples near edits, ground minimum 0.995, coverage 1.0 at every level, 0 frames without textures, 0 console errors. Tour GPU P50 at the richest level rises to 7.73-7.75 ms from 6.08, the largest step of any part so far. In the sweep the GPU's clock moved between cases, so P50 shows no order; by P95 the richest level costs 4.85-4.96 ms at eye level against 3.90-3.92 for the plain ground before, and 5.48-5.52 against 4.17-4.18 overhead, about half of it the physically based light and half the textures. Making the 512 set takes 1.4 s of worker time; the loading screen waited 0.5 s for it on the first visit and 1.4 s on the second; one upload takes at most 3.4 ms. Average ground colour moves by at most 9.5 of 255. A 250 ms stall in the first run, when the fires' bark was first seen, did not recur after the fires were drawn on the loading screen. Trees, plants and characters keep plain vertex colours, there is no sand (the world's palette has none), and nothing here was measured on a phone or a weaker GPU. Part 9, many dynamic lights (LightField and the light table in packages/lighting/src/lights.ts, LightView in packages/renderer/src/lights.ts): camp fires that flicker, lantern posts and lanterns in players' hands lit as the light goes, a spell that lights what it passes, and sparks. A game sets its lights each frame; the field keeps the ones that matter most to the viewer up to the level's cap, eases lights in and out over a quarter of a second, starts at most three flashes a second so nothing strobes, and counts what waited. The kept lights are sorted into a grid of 4 m columns fixed in the world, and each pixel reads only its own column's list (at most eight, strongest first) through the material's own light model. The governor's level sets the shadow budget: 64 lights with 2 casting shadows, 48 with 1, 32 with 1 at half the map size, or 16 with none; never off. At most one shadow cube is redrawn a frame, none in daylight or beyond 45 m, and a shadow place changes hands only once faded out. No level compiles a shader. On WebGPU three's own clustered lighting draws the same lights, without shadows and with the reason recorded; if the shader does not compile, the four most important remain as plain lights. A game adds rows to the light table. Baseline: the usual four nearest-in-importance point lights. Menu entry "Moving lights". Measured on an Apple M1 Max (Metal through ANGLE, Chromium 160), m1-voxel-lights.json, two visits: 60 FPS, 0 stalls over 50 ms, 0 see-through holes in 250 samples near edits, ground minimum 0.995, 0 console errors. A camp at night with 2 fires, 70 lanterns and 24 people: the lights brighten 91% of the view at the richest level and 81% at the cheapest against 60% with the usual four, darken none of it, and leave ground coverage at 0.9998 with and without them; shadows cover 2.1% of the view at the richest level. GPU P95 is 6.09-6.12 ms at the richest level, 5.86-6.23 at the others and 5.29-5.31 with no lights; the P50s moved with the GPU's clock and show no order between levels, so the lower levels are not shown to save GPU time here. Choosing and sorting takes 0.013 ms a frame on average (at most 0.4), and the first frame after a level change at most 11.6 ms. Tour GPU P50 at the richest level rises to 8.32-8.37 ms (P95 9.3-9.4) from 7.74 (8.56) for the previous commit run the same day. Two faults in the first version were found by measuring and fixed: the number of shadow lights depended on the level, so a change by hand froze for up to 3.7 s while programs compiled; and three's own light loop ran on every pixel, lit or not, at about 1.1 ms a frame. Steep cuts no longer smear their texture where the smoothed normal points up. On WebGPU the showcase logs one destroyed-shadow-texture validation error, as it did before this part. Not measured on a phone or a weaker GPU. Tests: tests/lights.test.ts. Part 10, real character geometry (`characterRig` in `packages/animation/src/models.ts`, reader in `gltf.ts`, `CharacterView`): three people, sheep, cows, stags and does from skinned glTF files with their own clips (walk, run, idle, graze, guard, strike; the strike also digs). All are by Quaternius under CC0-1.0, recorded with source and SHA-256 in `packages/animation/models/models.json` and `THIRD_PARTY.md` and checked by the licence tests; they are inside the showcase page, which loads nothing from the network. The sheep's file has no walk, run or grazing clip, so the engine makes those. When a file is read, the slip is taken out of each foot's time on the ground and clips then play by distance covered, so planted feet do not slide (tested at 0.5 to 4.5 m/s); near characters solve each leg to the slope under it. Far ones are shown one of the poses baked into the crowd's bone texture, at no posing cost. Levels, the protected target and "nobody is hidden" are unchanged, and only changed rows are uploaded. Fallback: a missing, cut short or damaged file gives the procedural rig of the same kind with the reason in the menu (`tests/models.test.ts`, and seen in Chromium with `?models=broken` and `?models=off`); on WebGPU everyone is still drawn at rest. `docs/tutorials/character-models.md` says how a game supplies its own. Showcase: the herd, players, sparring figures and the 300 crowd, on both halves. Measured on an Apple M1 Max (Metal through ANGLE, Chromium 160), `m1-voxel-models.json`, two visits: 60 FPS, 0 stalls over 50 ms, 0 see-through holes in 250 samples near edits, 0 console errors; tour GPU P50 at the richest level 8.31-8.36 ms (P95 9.3-9.4), as before this part. The crowd of 300, models against procedural rigs in the same run: animation P50 0.5 / 0.5-0.6 / 0.5 / 0.3-0.4 ms from the richest level to the cheapest against 0.4 / 0.4-0.9 / 0.7-0.8 / 0.6 (0.6-1.5 when part 6 was measured), P95 1.4 ms against 1.3-1.4 at the richest and 0.5 against 0.8 at the cheapest. The GPU pays more for them at the richest level: 2.4-2.5 ms above an empty scene against 1.0-1.5, P95 8.2-8.5 ms against 7.0-7.1 for the whole frame, with 465,000 triangles against 286,000 in 14 draws against 4; at the other levels the two are within the measuring noise. Everyone in full, the usual way, costs 9.7-10.7 ms of GPU a frame. The crowd covers 5.9-6.0% of the view at every level, so no level loses anyone. The seven files take 58 ms to read and make the showcase page 6.6 MB, from 2.8. That pixel count found two faults before release: rows changed between two draws could be dropped, and walking backwards gave a broken pose; either left characters undrawn, and both are fixed with tests. Not measured on a phone or a weaker GPU.

53 Host adoption: draw into a game's renderer
Required: every drawing module accepts a renderer, scene and camera the game already owns; the game keeps its render loop and calls the engine once a frame (OriginHost.adopt, frame, render). Terrain, plants, canopy, meadow, water, sky, weather, characters and post-processing each attach as a named group with its own switch, so a game can fall back to its own for any one. Acceptance: the height-map showcase runs with a renderer created by the page, and every system draws through it.
Status: Implemented in packages/host. OriginHost attaches eleven systems (the nine named, sun shadows apart from post-processing, and the look of slice 66) to a renderer, scene and camera the page created, each in a group of its own with its own switch. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-heightmap.json) every system's switch changes the picture (0.4% to 94% of pixels, against 0.0% for drawing the same frame twice); ground coverage is at least 0.988 over the route where the small game's own ground falls to 0.857; OriginHost.frame() is P95 0.7 ms and at most 2.6 ms; after dispose() the renderer, fog, lights and scene are as the game had them. A system that throws is switched off with its reason and the game shows its own (tests/host.test.ts, m5-heightmap-broken.json). Not complete: one machine, WebGL 2 only; no game renderer on WebGPU has been adopted, and a game material first drawn under cascaded shadows still compiles during play (slice 57). host.pause() stops systems and keeps what they built, with the game's light, fog and shadows put back, so a visit below ground does not cost a rebuild on the way out.

54 Game terrain and ecology code in workers
Required: workers load a module the game supplies (height, color, density, trees) instead of only the engine's SurfaceSpec, and the main thread calls the same module. Acceptance: 1,000 random cells built both ways are the same bytes; killing every worker keeps generation going on the main thread.
Status: Implemented in packages/workers (registerSurface, startWorker) and for trees, bushes, ferns and the far canopy as well as ground and grass. 1,000 seeded random cells built on a real worker thread are the same bytes as on the page; with every worker killed in mid-stream ground, grass and plants keep coming (tests/game-surface.test.ts, m5-heightmap-killed.json). A worker without the module loses its jobs to the page.

55 Packaging for games
Required: a versioned ES module bundle, @origin-engine/browser, with three.js 0.187 as a peer dependency, one entry per system and nothing from a CDN. Acceptance: a fresh Vite app imports it and runs the height-map showcase.
Status: Implemented: npm run pack:package writes @origin-engine/browser with three ^0.187.0 as its one required peer. A test installs it in an empty Vite app, builds the showcase's own files against it and checks that the worker carries no renderer and nothing comes from another server; the built app was then run in Chromium (m5-heightmap-vite.json). Not published to npm.

56 Readiness everywhere
Required: the readiness gate of slice 09 as a world service. Before an area, scene or teleport destination opens, its textures are uploaded, its ground and near plants built and its shaders compiled; destinations are built during the travel animation; ground, plant and water textures are protected from eviction. Acceptance: on every qualification route no frame shows an untextured or placeholder surface, measured from pixels, including straight after a teleport.
Status: Implemented and measured on one machine. host.prepare() builds the ground, canopy, grass and plants of a place the player is about to jump to while the old place keeps drawing, waits for textures to decode and uploads them, and opens after a time limit with what was missing if something never comes (tests/host.test.ts). On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-ready.json against m5-ready-off.json) the first frame after the showcase's jump has near grass 1.0 (0 without it) and ground 0.997; getting ready took 301 ms, at most 1.4 ms in a frame; the same with every worker killed (m5-ready-killed.json). A jump nobody announced builds the horizon and one nearer level in that frame, so ground is never blank. Not complete: untextured surfaces are prevented by the gate, not yet looked for in pixels against a reference, and there is no eviction of textures in a host to protect them from.

57 Shader warm-up for game materials
Required: a game registers its own patched materials with the variants they are used in, and they are compiled on the loading screen at every quality level the governor can choose. Acceptance: no frame of play spends more than 8 ms in a shader compile.
Status: Implemented and measured on one machine. host.materials.register() and prepare({ levels: "all" }) compile the scene, the post-processing passes and a game's own patched materials for every detail level and both the HDR target and the screen, and wait for the driver to finish linking. On an Apple M1 Max (m5-ready.json) a change of quality makes 0 new programs and takes at most 1 ms, against 8 to 11 programs and up to 66.9 ms without it (m5-ready-off.json); no frame on the route over 8 ms made a program. Not complete: shadow-depth programs are still made on the first draw that casts, and one machine only. In a scene of thousands of objects the lights are found once and a kind of object already compiled is not looked at again.

58 Meadow: many species, always there
Required: a meadow of many species on the resident-grass rules (world-anchored cells, nearest first, never reshuffled, built in workers), one draw call per species, counts scaled by the governor, games adding their own species; hooks for season tint, gusts and areas kept clear. Acceptance: near coverage is 100% within 1 second of stopping, on foot and mounted; each species' share of the view is measured from pixels.
Status: Implemented and measured on one machine. The meadow system draws any number of species beside the grass, one instanced draw for each: sunflower, lupine, poppy, yarrow, fern, reed and bush are built in, and a game gives its own models, materials, sizes and wind in `meadow.species`, and its own placement in the surface's `flora(cx, cz)`. Cells are tied to the world and made in the workers (or on the main thread when those fail). Blades are curved tufts in the ground's own colour, with single far blades beyond 34 m. `MeadowLook` takes wind, wetness, night, the season's tint and up to eight places kept clear from the game. The governor's level sets how many plants are kept and how far. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-nature.json) grass and plants within 30 m are complete in every frame sampled, at a walk, a gallop and the first frame after a jump, also with every worker killed (m5-nature-killed.json); each species' share of the picture is read from pixels (sunflower 0.39%, lupine 0.27%, poppy 0.17%, yarrow 0.10%). Not complete: one machine only; on WebGPU plants stand still and have no fades.

59 Forests from game data
Required: tree sites per cell and a density map from the game, with the distant canopy reading the same map; a model registry that makes the simple model and the distant impostor; better default models; season inputs shared by models and canopy. Acceptance: forest is visible from 320 m to 2,000 m, no tree pops between models, and near and far seasons match.
Status: Implemented and measured on one machine. A game names its trees' kinds in `trees(cx, cz)` and gives a model, or only a form (conifer, round, tall, weeping, flat) with its colours, in `plants.models`; the simple model and a distant picture from eight sides are made from it. Layered pines and leafy trees with branches and twigs are the built-in ones. `host.forest.set({ blossom, autumn, bare, snow })` is one set of inputs for near models, pictures and the far canopy; leaves fall a few at a time and leave the branches. `sheds` with `density("deciduous")`, or `canopy(x, z)`, gives the far forest the near one's mix and colour. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-nature.json) forest covers 81% of the surfaces seen between 320 m and 2 km from a rise of 40 m; the far canopy's mean light is 0.80 to 0.93 of the near trees' in all four seasons, its hue within 0.07 except in autumn (0.18: the hills in that view hold more pines than the foreground). Trees change model with 8 m of hysteresis. The better trees cost triangles: 2.3 million a frame on the demo's highest level, against 0.5 million before, still 60 fps there. Not complete: one machine only; pictures of trees cast no shadow; WebGPU keeps the simple models to the edge and has no seasons.

60 Sky and atmosphere
Required: clouds lit by the sun, stars, glow, and sunrise and sunset palettes, driven by the game's hour, region, weather, season and place; haze whose distance follows what the horizon has built and is never used to hide missing ground. Acceptance: the sky follows a game-driven cycle with no hard cuts; GPU cost is measured per governor level.
Status: Implemented and measured on one machine. One shaded dome draws clouds lit by the sun, stars, a moon with phases, the glow of a low sun and a rainbow when the sun is out on wet air; fireflies stand over grass on warm nights. host.air.set({ palette, strength, cave, sea }) gives a region's own colours, the dark of a cave and the haze of open water, and the air drifts there. Haze starts to close where the built ground ends and is never drawn nearer to cover a gap. Whatever the game sets from one frame to the next, the light follows within about a second. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-sky.json), through two days, a year, ten changes of weather, three regions and a cave in 25 s, no frame moved the picture by more than 4.0 of 255 (median 0.6); the sky alone costs 0.51 ms of GPU time at the highest level and 0.27 ms at the lowest in half of a 1280 by 720 window. Not complete: one machine only; WebGPU draws the painted sky without clouds.

61 Weather and seasons
Required: the season comes from the game, limits which weather happens, and drives plant colour, snow cover and wet ground; floods stay optional. Acceptance: a four-season cycle in the height-map showcase with combat readability never under 0.5.
Status: Implemented and measured on one machine. host.setSeason() takes a name, a point in the year or a mix and drifts there: blossom, autumn leaves, bare branches, the meadow's tint, flowers that die back, and lying snow on ground, grass and trees. The season limits the weather: snow falls as rain while it is warm, and a winter storm is a blizzard. Weather a game changes at once fades over seconds, and ground soaks and whitens more slowly. In the measured year (benchmarks/browser/m5-sky.json, Apple M1 Max) combat readability was never under 0.61, and a test holds it at 0.5 or more for every weather at 48 points of the year. A material's later hooks now survive a change of shadow level, which used to drop them. Not complete: one machine only; snow and wet ground need the weather system on and WebGL 2; floods stay optional and have no drawing for height maps beyond a game's own pools.

62 Height-map water with waves
Required: sea, lake, river and pool bodies on height maps, with heightAt(x, z, time) so boats ride the same waves; waves with foam and glints as the top levels and flat shading as the fallback; a shore field built in a worker that turns waves to the land, breaks them and wets the sand; rivers that flow; a surf sound. Acceptance: on a beach route waves arrive in every frame sampled; coverage and frame rate hold at each level.
Status: Implemented and measured on one machine. water.bodies names one sea and any lakes, rivers and pools; the water system's heightAt(x, z, timeMs) gives the surface with its waves. Open water is five Gerstner waves whose height follows the weather and whose rhythm does not; a shore field built in a worker (on the page when none is left) turns surf to the land, breaks it into foam, runs it up the sand and leaves the sand dark. Rivers flow along their path. SurfEmitter puts the sound at the nearest water's edge. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-sky.json) a wave was on its way in in 48 of 48 frames sampled over 12 s, also with every worker killed (m5-sky-killed.json); the height told to the game was within 0.013 m of the height drawn on average, 0.14 m at worst; the sea alone costs 0.61 ms of GPU time at the highest level and 0.25 ms flat. Not complete: one machine only; these waters mirror the sky, not the land; waves do not push each other round headlands; WebGPU draws flat water.

63 Game characters, mounts and herds
Required: an adapter that takes a game's own skeletons into the GPU crowd, and herds as a system with their sound. Acceptance: 300 characters with a game's rigs are posed within the existing 0.3 to 0.6 ms; a herd crosses the player with correct left-to-right sound.
Status: Implemented and measured on one machine. bakeModel() writes a game's own character, mount or animal down once, pose by pose, from the code that already animates it: jointed pieces, skins, instanced parts and mirrored parts. BakedCrowd then draws everyone of a kind in one call for the near and one for the simpler far model, and once more in each shadow map; bakeSteps() spreads the work over frames, and one whose body the game draws itself can be there for its shadow only. Herd moves animals that graze, gather and run, the same for everyone who has the seed and the time. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m5-herds.json) 300 horses were placed and posed in 0.5 ms of CPU time (P95 0.9 ms) at the highest level and 0.2 ms at the lowest, in 2 draws and 0.2 ms of GPU time; the route held 60 fps, also with every worker killed. Not complete: one machine only; poses are not blended between two clips; without WebGL 2 the crowd stands in its first pose.

64 Spatial audio for games
Required: a game-facing emitter interface on SpatialAudio, with occlusion from the game's own ray test. Acceptance: a sound moving left to right pans and swells as measured from the audio graph; without a PannerNode it falls back to stereo, then centred sound.
Status: Implemented and measured on one machine. gameSounds() is a set of synthesised sounds and GameSounds plays them for a game: steps and hooves by surface and weight, creatures by size, spells by school, surf and whole herds, each from where it is. A herd is heard as its nearest hooves and one rumble for the rest. In a recording rendered from the audio graph (benchmarks/browser/m5-herds.json) a herd that runs past from left to right goes from twice as loud in the left ear to twice as loud in the right with head-related panning, swells about sevenfold as it nears, and falls away again; without a PannerNode it is panned in stereo, and without that it is centred and still swells. Not complete: measured as signals, not by listeners; the sounds are synthesised, and a game can give its own.

65 Housekeeping for integration
Required: governor levels mapped to a game's own quality names; the 300-character allocation test fixed; OrigOath described as the height-map world it is, here and in slices 00 and 29. Acceptance: the names are in both showcases, and the tests pass on the Node version CI uses.
Status: Implemented: qualityNames(), shown in both showcases. The allocation test failed on Node 22, which CI uses, and not because of the machine: V8 12.4 keeps a poor first version of the crowd's update for some 2,000 frames (181,497 bytes a frame), then recompiles it (under 4,000). The test now measures after that; its limit is unchanged, and all tests pass on Node 22.24 and 25.9.

66 Look zones
Required: a place can have its own light, haze, grading, particles, materials and many small lights, blended smoothly at its edge and kept under the governor; caverns through the voxel world. Acceptance: a zone blends in and out with no visible cut and holds 60 FPS on the reference laptop.
Status: Implemented and measured on one machine; voxel caverns are not part of it yet. LookZones are places with a look of their own: colours of light and haze, how far one sees, the finish of the picture, weather that always hangs there, small lights, smoke, steam, embers, spores and mist, and a turning sign in the sky. Shares rise smoothly from a zone's edge to its outline, overlapping zones never add up to more than one, and limits hold whatever a game asks (combat stays readable through weatherLook). The host's look system draws them, keeps hundreds of named lights and chimneys to the nearest that fit the level, takes the game's own point lights into the clustered list, and gives a game's materials the surface of stone, wood, plaster, shingles, thatch, marble, metal, moss or earth while their colours and shader changes stay (wear(); one batch of many colours can wear several). Switching it off gives the materials back. A light may bring its own colour and reach. People and animals have a thin edge of sky light (host.rim), faint under a high sun and strong at night, and a game's own materials can wear it. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m6-heightmap.json) a walk through a village and a storm hollow, by day and by night, moves the picture at most 1.45 of 255 levels between two frames (at most 0.66 on the same walk without zones), at 60 fps with at most 1.1 ms more GPU time. On WebGPU surfaces stay plain and three's own lights are used, with the reason recorded.

67 Seasons and fall colours
Required: one continuous season model that every system reads: palettes per species, each tree at its own pace, falling leaves and litter, snow that builds up and melts, freezing still water, blossom, and a climate per region. Acceptance: a full year plays in the height-map showcase with no visible jumps, every species on its palette, and GPU cost held at each level.
Status: Implemented and measured on one machine. A year turns continuously (seasonMix takes any point of it) for near trees, the far canopy, the meadow, the ground, lying snow and what falls. Each tree turns in its own time, in the colours of its kind; leaves fall around the player while they turn, more in wind and only where the game says trees stand. A Climate says what winter is: lasting (early snow that builds up and lies until spring, earlier with height), passing (snow now and then, gone within a day) or none (dry; it never snows). On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m7-heightmap.json) a year in 1,600 frames before a still camera moves the picture at most 2.13 of 255 levels between two frames (median 0.23), and the whole picture costs 7.1 to 7.4 ms of GPU time in every season. Ponds do not freeze, and roofs take lying snow only through the materials a game gives to the look.

68 Night sky and moon
Required: a moon drawn as a lit sphere whose phase, rise and set follow the sun; moonlight that follows phase and height, with soft shadows; stars and clouds that answer to it; a path of light on water; a brightness floor for night. Acceptance: a full cycle at speed has correct phases and rise times; a full-moon night measures clearly brighter than a new-moon night, and none is under the floor.
Status: Implemented and measured on one machine. moonAt places the moon by hour and phase: a full one rises at sunset and sets at sunrise, and each night it rises about 48 minutes later. With the sky option moonlight, the night's light comes from where the moon stands, as strong as its phase and height make it. The drawn moon is lit from the sun's side, with dark plains, pits and earthshine, larger and warmer near the horizon; a bright one hides the faint stars. Without a bright moon the sky itself lights the ground, so no night is darker than a plain night was. On an Apple M1 Max (Metal, headless Chromium, benchmarks/browser/m7-heightmap.json) the ground at midnight has a brightness of 37.1 of 255 under a new moon and 64.2 under a full one. There is no Milky Way, and clouds are not edged with moonlight on their own.

69 Whole-game budget, readability and accessibility
Required: a governor check with every system on at once per device class, with limits on download, memory and load time; the readability rule of slice 14 extended to bloom, haze, night and snow; reduced motion, a limit on flashes, colours that stay distinguishable. Acceptance: each rule has an automated check on the qualification routes.
Status: Partly done. host.comfort holds reduced motion (wind, gusts and falling leaves calmed), the strongest flash (never more than three in any second) and a floor under the night, and can change at any time. SIGNALS are six colours that stay apart for full sight, the three common kinds of colour blindness included, and confusing() finds pairs that do not. combatReadability extends the 0.5 rule to night, haze, bloom and snow together. checkBudget compares measured frames, download, memory and load time with a device's limits, and reports what was not measured and what nobody has decided; only the frame times have limits so far. All rules have automated tests. Download, memory and load limits are for the game's owner to set, and phones were not measured.

70 Platforms and asset licensing
Required: the same qualification checks in the browser and in packaged desktop builds, a WebGL 2 path for every system with the reason recorded, and every new asset through the licence allow-list and the asset compiler. Acceptance: the proof routes pass on every platform; a disallowed licence is blocked.
Status: Partly done. checkAssets is the licence rule: an allow-list of licences that permit selling, and an author, a source and one record for every file; anything else is refused, and the credits to print are listed. The engine's own models pass it. A device without WebGPU uses WebGL 2 with the reason recorded (since slice 55). The proof routes have run in one browser on one machine; no desktop launcher or store build has been tested.

23.5 Recommended order to 1.0

Phase 1, credibility: real three.js renderer, worker execution (37), the Playwright P95/P99 harness, and the deterministic-controller comparison.
Phase 2 status: the voxel world (36) and the zero-settings core (41–44) are built and measured on software rendering. Assets (11), characters, animation and crowds (15, 16), and physics and navigation (17) keep their 0.5 status and were not part of this phase's work.
Phase 2, worlds, characters and the player layer: voxel world (36), assets (11), characters, animation and crowds (15, 16), physics and navigation (17), and the zero-settings core from section 24: first launch (41), perceptual objective (42), moment awareness (43) and player memory (44).
Phase 3, multiplayer: authoritative server and load qualification (20).
Phase 4, developer experience: Origin Studio (39), gameplay foundations (38), distribution and docs (40), the one-slider preference and explanation panel (45), and developer insight reports (46).
Phase 4 additions, foundations first: layered architecture and configuration (48) and the engineering practices in continuous integration (50), then runtime performance foundations (49) alongside the look. Section 25 has the order.
Phase 4 addition, the look: adaptive visual quality (47), after gameplay foundations (38): shadows and lighting, materials, water, vegetation, weather, characters and animation, particles and post-processing on screen, each scaled by the governor and measured on reference hardware. This is the largest remaining gap between the demos and a shipped game.
Phase 5, collective intelligence and certification: slices 23, 24 and 30 against section 14 targets on reference hardware.

1.0 is declared when every required slice meets all sixteen criteria in section 15 with published evidence, and the section 14 targets are met on the defined reference hardware.

24. Zero-settings player experience

Players should never need a graphics settings menu. The engine starts tuned, adapts to the moment, remembers each player, device and place, and explains itself when asked. Everything in this section obeys section 1: visual completeness and gameplay correctness are never traded for speed, every change is measurable, explainable and reversible, and the engine works fully offline.

Product promise: "Players never open a graphics menu again."

24.1 Zero-settings first launch and hidden calibration (slice 41)
* Before the first frame, the engine identifies a device class from capability signals (GPU tier, cores, memory, screen, touch, power source). It does not fingerprint the individual player.
* It starts from the best known profile for that class: the player's own saved profile, then a signed collective prior when the player has opted in, then built-in defaults.
* Calibration runs during loading screens and intros: shader warm-up, a short set of measured probe scenes, and residency of the starting area. Gameplay frames are never used for disruptive probing.
Phase 2 status: implemented in packages/experience (device.ts). In the voxel showcase there is no settings screen: calibration and residency take 1.2–1.3 s of loading, and the first minute has 0 frames over 50 ms caused by tuning (SwiftShader; 30–44 frames are over 50 ms from load the device cannot carry at any level). The 30-minute comparison has not been run. On an Apple M1 Max (Metal, Chromium 160): classed desktop-high, 0.81–0.85 s of calibration and residency, 0 frames over 50 ms in the first minute.
Acceptance: on reference hardware, the first interactive minute has no frames over 50 ms caused by tuning, and the settled configuration is within 10% of the frame cost the engine reaches after 30 minutes of play.

24.2 Perceptual quality objective and unnoticeable changes (slice 42)
* The objective weights what players perceive: frame consistency (P95/P99) and input-to-photon latency first, then visual completeness, then detail. Raw average FPS is a secondary signal.
* Attention weighting: detail is protected on the player character, current targets, enemies, interactive objects and the screen centre. Periphery and distance are reduced first.
* Change masking: quality changes are applied during fast camera motion, cuts, loading and UI transitions, in small steps, with hysteresis so the same setting cannot oscillate. Visual integrity contracts still apply to every step.
Phase 2 status: implemented (perceptual.ts). Browser: 3 changes per visit, all masked by UI transitions, 0 direction reversals within 10 s. Blind A/B recordings have not been run.
Acceptance: in blind A/B recordings on qualified routes, observers cannot identify the moment of adaptation more often than chance, and no setting changes direction more than once per configured interval.

24.3 Moment awareness and game-event readiness (slice 43)
* Games declare moments through the SDK (combat, exploration, crowd, raid, menu, cinematic, travel) or the engine infers them from workload.
* Each moment has a priority profile: combat favours responsiveness and readability, exploration favours scenery, crowds and raids favour stability, menus save power, cinematics favour fidelity.
* Game events (boss arena ahead, teleport selected, entering a city, raid start) trigger preparation in advance: residency, shader warm-up and budget reservation before the player arrives, using the readiness gate from slice 09.
Phase 2 status: implemented (moments.ts). A 1.8 km teleport is ready 1.4 s into a 3 s cast, with 0 frames over 50 ms and 0 near chunks missing after arrival. Combat input latency under raid load has not been measured. On an Apple M1 Max (Metal, Chromium 160) with workers the destination is ready 1.8 s into the cast; with workers off it first took 6.2 s, so arrival waited 3.2 s past the cast (the faster device runs a richer level and the main thread built it inside the usual 1.2 ms budget). PreparationPacer now grows the main-thread budget into the frame's measured headroom when a preparation would miss its arrival, records why, and never reduces detail: ready 2.47 s into the cast, arrival after one frame, cast frames at most 16.8 ms (benchmarks/browser/m1-voxel-main-paced.json). With workers it does nothing.
Acceptance: entering a declared heavy area produces no frames over 50 ms from preparation, and combat input latency stays within its budget under raid load.

24.4 Player, device and zone memory with power and thermal awareness (slice 44)
* Learned profiles are stored per device and per world zone ("this city is heavy on this laptop"), so the engine adjusts before arrival rather than after a drop.
* Power and thermal state shape the target: on battery the engine prefers efficiency; on a warm phone it holds a sustainable rate (for example 30 FPS steady) rather than reaching 60 and then throttling.
* Profiles are local by default, signed (signing.ts), versioned and bounded in size. Delivered groundwork: LearnerMemory in memory.ts saves and warm-starts the adaptive learner per device class and per zone; this slice adds power and thermal awareness, arrival-time adjustment and opt-in sync. Cross-device sync is opt-in and carries only performance profiles, never personal data. A player can reset learning at any time.
Phase 2 status: implemented (zones.ts, governor.ts). Heat is read from the median of recent timings of a fixed reference kernel (at least 1 ms), not from scene cost; simulated throttling was flagged 13 s after it began, and no heat was reported on normal runs. The second visit's arrival P99 was at or under the first visit's settled P99 in 3 of 3 zones on each of the last two runs and 0 of 1 on an earlier run (66.6 vs 64.6 ms, one vsync step). Phase 3, on the longer tour with the multiplayer phase: missed, 2 of 4 zones (66.6 against 50.0–50.1 ms, one frame step on SwiftShader). Mobile 30-minute sessions have not been run. On an Apple M1 Max (Metal, Chromium 160): 4 of 4 zones on both tours; simulated heat flagged about 12 s after it began.
Acceptance: on a second visit to a measured zone, the frame-time P99 on arrival is no worse than the settled P99 of the first visit; on mobile reference devices a 30-minute session holds its target without thermal collapse.

24.5 One-slider preference learning and plain-language explanations (slice 45)
* The only player-facing control is optional: a single slider from "smoother" to "prettier". Moving it shifts the objective weights; the engine keeps adapting around the chosen preference and remembers it.
* A "why did this change?" panel explains recent decisions in plain words from the decision record the engine already keeps (strategy, measurement, prediction, reason).
* Accessibility choices such as reduced motion, colour, text size and camera comfort are never overridden by adaptation.
* Developers can still expose advanced settings; when a player sets one, it becomes a pin and the learner respects it.
Acceptance: every adaptive change in a session is listed with its reason; moving the slider produces a measurable shift in the frame-time versus detail balance within one minute.

24.6 Developer insight reports, regression alerts and certification (slice 46)
* With player consent, aggregated, anonymised reports show where a game performs worst by device class, zone and moment ("zone X is the worst on mid-range Android").
* Continuous integration runs the qualification routes and fails a build that regresses P95, P99, stalls or coverage beyond configured limits.
* An "Origin Certified Smooth" badge is awarded only against published, reproducible measurements on the reference hardware in section 14.
Acceptance: a deliberately introduced regression is caught by CI before merge; reports contain no personal data and can be reproduced from the published method.

24.7 Privacy and control
* No adaptive feature requires a network connection or an account.
* Telemetry, collective priors and profile sync are off until the player opts in, and can be turned off at any time without losing local play quality.
* Device classes are coarse by design so profiles cannot identify an individual.

25. Engineering foundations

The engine measures and tunes itself at runtime. This section applies the same discipline to how the engine is built, so that it gets faster and safer with every commit rather than slower as it grows. Every item obeys section 1 and the definition of done in section 15: each is measured, and a test proves it.

25.1 Layered architecture and configuration (slice 48)
* Onion layers, with imports pointing only inward. Ring 0, core: contracts, types, events, metrics and the registry; it imports nothing and defines the ports. Ring 1, domain: terrain, voxel, vegetation, physics, navigation, animation, lighting, materials, entities, world, assets, and the logic of intelligence and experience; no browser, Node, three.js or input and output. Ring 2, application: the engine orchestrator, scheduler, strategies, streaming plans, zero-settings wiring, event readiness and the SDK. Ring 3, adapters: the three.js renderer, WebGL, WebGPU, workers, Web Audio, input devices, storage, WebCrypto, the WebSocket transport and the Node server. Ring 4, apps: examples, the server command and tools.
* Known violations at the time of writing: packages/core/src/engine.ts imports 16 outer packages (the orchestrator belongs in ring 2), and four files in intelligence and nine in experience use browser APIs directly or as defaults (those defaults belong in ring 3, injected by the apps).
* A layer test in npm test reads every import, assigns each package a ring, and fails on an outward import or on browser, Node or three.js use outside rings 3 and 4.
* One implementation per capability, with behaviour driven by configuration and data. Adapters are chosen in one engine configuration (renderer, storage, audio, transport, workers). Effects, detail levels, sounds, materials, biomes and creatures are data definitions, not separate code paths. Every option has a default, and only options a game would really change are exposed.
* Ports are plain interfaces: no wrappers or data mapping on hot paths. Old import paths keep working through re-exports.
Acceptance: the layer test passes and catches a deliberately added outward import; the voxel and showcase benchmarks show no frame-cost regression after the refactor.
Status: implemented in part. The layer test (tests/layers.test.ts, in npm test) passes and catches a deliberate outward import, host API, Node import and three.js import in an inner ring. The orchestrator moved to packages/engine (ring 2) with the old paths re-exporting it, and every host access in rings 0–2 goes through the Platform port in packages/core/src/platform.ts, built by browserPlatform() or nodePlatform() in packages/platform and installed by the app (the browser kit, the realm server, the test runner). The scan found 3 files in intelligence and 5 in experience that reached the host, plus the engine's frame loop and fetch and the realm client's socket. Built and measured back to back on an Apple M1 Max (Metal, Chromium 160), the showcase and voxel benchmarks show no frame-cost regression (showcase Origin streaming mean 0.283 / 0.284 ms; voxel work median 1.0 / 1.0 ms). Not yet done: the renderer, storage and workers adapters are not chosen in one engine configuration, and effects, sounds and creatures are not all data definitions.

25.2 Runtime performance foundations (slice 49)
* Persistent world cache: generation is seeded and deterministic, so built meshes and density fields are stored in browser storage keyed by seed, edit version, level and engine version, and reused on later visits. A corrupt or stale entry is detected and rebuilt, never drawn.
* GPU instancing for repeated objects (grass, trees, rocks, herds, players), with per-instance level of detail and culling.
* No allocations per frame on hot paths: pooled buffers and objects, checked by a test that counts allocations over a measured route.
* Shared memory between workers (SharedArrayBuffer) where the page is cross-origin isolated, with the current transfer path as the tested fallback.
* Idle-time preparation: when the frame has measured headroom, likely next areas are built ahead, within the same budget rules as the preparation pacer (slice 43).
* One parametric shader family for slice 47 with feature switches, compiled once, warmed during loading and cached, instead of one shader per effect. New shaders are written once in three.js's shading language (TSL), which compiles to WGSL on WebGPU and GLSL on WebGL 2, so one source serves both renderers.
* A built-in profiler: cost per system per frame, recorded in the metrics and shown in Origin Studio (slice 39).
* Network deltas: only changed state is sent, in compact binary, toward the 1,000-connection target in section 14.
Acceptance: each item reports before and after on reference hardware; the second visit to a cached area shows a measured cut in arrival time and main-thread build work; frame stalls over 50 ms do not increase.
Status: implemented in part. Done: instancing, shared worker memory (results in a SharedArrayBuffer on request, transfers as the tested fallback; off by default because it was measured to gain nothing), idle-time preparation (the ground a traveler is heading for, only with measured headroom and the ground here finished; every start and stop is logged with its reason), network deltas (a client that asks gets only what changed since a state it confirmed, with positions of other players in steps of 1/64 m; its own state stays exact), the world cache (chunk meshes and material textures; collision, digs and progression never read it), the profiler, and allocation-free updates of finished ground, horizon, characters, lights and particles, held by a counting test (down to a few kilobytes of boxed numbers for a crowd of 300). Density fields are not stored: collision reads the field itself, which is computed, not built. Measured results are in docs/SLICE_STATUS.md, row 49.

25.3 Engineering practices (slice 50)
* Performance budgets in continuous integration: every pull request runs a short benchmark route and fails on a regression in P95 or P99 frame time, stalls, coverage or memory beyond set limits (this extends slice 46 to the engine itself). Results are published as a dashboard on the project's GitHub Pages site.
* Determinism and replay: a recorded input session replays to the same world state, checked by hash, so a bug can be reproduced exactly.
* Property and fuzz tests for generation, meshing, edits, saves and network messages, so malformed or extreme input cannot crash the engine or open a hole in the ground.
* Visual regression: reference images of fixed camera poses, compared by measured difference, so a change that alters the picture is caught before merge.
* Timing-dependent tests use injected clocks and budgets, so they give the same result on a slow continuous integration runner as on a fast machine.
* Architecture decision records in docs/decisions: each significant choice records the problem, the options, the decision and how it is measured.
* Semantic versioning with a changelog, and compiled, minified packages (slice 40).
Acceptance: a deliberately introduced regression in frame time, coverage, determinism or the picture is each caught by continuous integration before merge.
Status: implemented in part. Done: the performance gate on every pull request (base against head on one runner; P95 and P99 frame time, P95 main-thread work per frame, stalls, coverage, JS heap, console errors), two canaries on every run proving that a frame-time and a coverage regression are caught (first CI run on a GitHub runner with SwiftShader, software rendering: frame canary P95 233.3 ms against a limit of 184.4, coverage canary minimum 0.453 against 0.998), the Pages dashboard, and injected clocks and machine-scaled budgets in timing tests, enforced by tests/timing-rules.test.ts. Not started: determinism and replay, property and fuzz tests, visual regression, decision records. Versioned packages have only a first step: one installable origin-engine package, built and tested from a tarball and not published; so regressions in determinism and the picture are not yet caught.

25.4 Order
Slice 48 comes first, before slice 47, so the new visual work is built on the layered structure. Slice 50's performance gate and timing rules come next, so every later change is measured automatically. Slice 49 runs alongside slice 47: instancing and the shader family are needed by the visual work, and the world cache is a player-visible feature of the zero-settings promise. Slice 51 (splats) follows slice 47; slice 52 (on-device AI characters) comes after the look is in place.

25.5 Advances from current engines, without compromising the core (slices 51 and 52)
These bring techniques that leading engines and the three.js ecosystem adopted in 2025 and 2026 into Origin. Each is accepted only if it keeps every rule in section 1: it is optional detail under the zero-settings governor, it never reduces ground coverage, terrain, dungeon geometry or gameplay correctness, it works fully offline with everything it needs shipped with the game, it has a tested fallback on WebGL 2 and on devices without the feature, its third-party code is on the licence allow-list, and its cost is measured on reference hardware before and after.

51 Captured scenes as Gaussian splats (proposed)
* An optional layer that draws Gaussian splat captures (scanned landmarks, backdrops and props) in the same scene as terrain, voxels and models, using the splat support in three.js core.
* Splat files are part of the game's assets and load from its own origin, never from a network service at runtime.
* The governor sets the splat budget per device (count, sort frequency, resolution), and splats are streamed by distance like other residency.
* Splats never stand in for walkable ground: collision, navigation and the coverage probe use the authoritative terrain and voxels, so a missing or thinned splat cannot open a hole a player can fall through.
Acceptance: a captured landmark renders beside voxel terrain on WebGPU and WebGL 2; frame cost at each budget level is measured; turning splats off leaves the world complete and the coverage probe unchanged.

52 On-device AI characters (proposed, after slice 47)
* Small language and behaviour models run locally in the browser (WebGPU, with a CPU fallback) to drive non-player characters and companions through the entity system (slice 38).
* Models ship with the game and run offline; nothing is sent to a network service, and the feature is off unless the game enables it.
* Inference runs in a worker under its own budget, never on the frame's critical path; when the device cannot afford it, characters fall back to scripted behaviour with the reason recorded.
* Character actions go through the same authoritative rules as player actions, so a model can never change movement, collision or committed progression outside the game's rules.
Acceptance: a character holds a short conversation and acts on it with no network connection; frame pacing is unchanged with inference running; the scripted fallback is exercised by a test.
