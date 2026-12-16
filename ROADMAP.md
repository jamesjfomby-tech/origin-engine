# Roadmap

Engine versions are independent of OrigOath. A version ships when its slices have working code and checks, not when the directory exists.

| Version | Theme | State |
| --- | --- | --- |
| 0.1 | Foundation. Orchestration, instrumentation, diagnosis, strategy contracts, scheduling, continuous terrain, materials, residency, pacing, local learning. | This repository. |
| 0.2 | Continuous world. Predictive streaming beyond the coarse horizon, dungeon readiness in a real scene, GPU vegetation. | Partial pieces only. |
| 0.3 | Graphics. Asset compiler, shaders, lighting, characters, animation. | Not started. |
| 0.4 | Responsive gameplay. Camera under load, navigation, networking beyond headless reconciliation, recovery drills. | Partial. |
| 0.5 | Autonomous intelligence. Cost prediction that beats a static baseline on more than terrain, global coordination, rollback limits. | Adaptive cost prediction, drift detection, resident grass and horizon ladder shipped. Global coordination and rollback limits remain. |
| 0.6 | Collective intelligence. Opt-in telemetry, offline training, signed policies. Clients must still run with the network off. | Not started. |
| 0.7 | Developer platform. SDK, examples, visual inspection, tutorials. | `create` / hello-world / studio only. |
| 0.9 | OrigOath qualification. Production integration and hardware labs. | Out of this repository. |
| 1.0 | Public launch. Stable APIs, reproduced benchmarks, governance in force. | Not this release. |

## Immediate OrigOath-facing priorities

These stay first when implementation continues, because they are the failures the engine exists to remove:

1. Continuous terrain with no missing ground.
2. Seamless ground materials.
3. Distant scenery that stays visible while detail loads.
4. Dungeon readiness before entry.
5. Grass that stays resident.
6. Camera motion that stays responsive under streaming.

Intelligence is built beside those fixes so each decision leaves a measurement. It does not replace them.

## Targets

Platinum numbers in the master specification (60 FPS desktop, 100% terrain coverage, zero missing dungeon geometry, and the rest) are qualification targets for defined hardware. 0.1 enforces coverage and the disqualification rules in tests. It does not claim the FPS or concurrency certifications.
