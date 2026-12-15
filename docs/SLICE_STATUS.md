# Slice status — 0.2.0

A slice is verified only when this repository contains a working implementation and an automated check. Reserved directories are not implementations.

| Slice | Capability | 0.1.0 |
| --- | --- | --- |
| 00 | OrigOath source audit | Not started. OrigOath stays out of this repository. |
| 01 | Core orchestration | Verified. Dependency order, cancellation, controlled init recovery. |
| 02 | Instrumentation | Verified. Method timings and slow-frame traces. |
| 03 | Bottleneck diagnosis | Verified. CPU, GPU, memory, network, queue, uncertain. |
| 04 | Strategy registry | Verified. Contracts, disqualification, pins, and the six-stage decision pipeline (context, qualify, predict, optimize, integrity, execute) with retain or reject. |
| 05 | Dynamic scheduling | Verified. Essential work is not starved. |
| 06 | Continuous terrain | Verified. Shared height field, recentered mesh, coverage stays 1. |
| 07 | Predictive streaming | Partial. Directional requests, coarse horizon, cancellation. No NASA 3D Tiles runtime. |
| 08 | Seamless materials | Verified. Global biome weights, no tile-local seam. |
| 09 | Dungeon readiness | Verified as a gate. Entry stays closed until phases complete. |
| 10 | Vegetation | Partial. Deterministic resident grass. Not GPU instancing. |
| 11 | Asset compiler | Not started. |
| 12 | Residency | Verified. Bounded cache, protected assets survive eviction. |
| 13–16 | Shaders, lighting, crowds, animation | Not started. |
| 17 | Physics | Partial. Heightfield movement and grid collision. No navigation mesh. |
| 18 | Camera and accessibility | Partial. Chase camera and input signs in the studio. Settings module only. |
| 19 | Frame pacing | Verified. Optional density drops. Terrain coverage does not. |
| 20 | Multiplayer | Partial headless prediction and reconciliation. No network server. |
| 21 | Fault recovery | Verified for the fault catalog without losing committed progression. |
| 22 | Local learning | Verified. Deterministic history, reversible pin, no runtime noise. |
| 23–26 | Global and collective intelligence, visual QA service, engineering agent | Not started. `collectiveLearning` does not contact a network. |
| 27 | SDK | Partial. `OriginEngine.create`, hello-world, studio. |
| — | Standout contracts in 0.2 | Shader warmup metric, hard streaming cap, combat-effect budget, frame capture/replay, hardware profile seal, marketplace refusal. Not a GPU compiler, not a cloud, not OrigOath. |
| 28–31 | Governance release process, OrigOath integration, hardware labs, publication | Docs and this repository only. Not a certification. |
