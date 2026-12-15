# Governance

Origin Engine is an open-source project of AIPOSTLE, founded by Dr. James Fomby.

## License

The core engine is Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Contributions are accepted under the same license.

## Who decides

AIPOSTLE maintains the default branch and the release tags. Review looks for:

- The public `OriginEngine.create` contract stays small and stable within a minor version.
- New strategies pass correctness before they can be selected automatically.
- Adaptive decisions stay explainable (`StrategyDecision`) and reversible (pin, or `optimization: "off"`).
- No change requires a cloud connection to run the engine.

## Strategy eligibility

A contributed strategy is not eligible for automatic selection until it has:

- A contract test against `ExecutionStrategy`.
- A visual or gameplay validation that disqualifies incomplete output.
- A measurement against the known-good baseline for that subsystem.
- A license compatible with Apache-2.0 commercial distribution.

Passing a microbenchmark is not sufficient if coverage, dungeon readiness, or authoritative movement regresses.

## What 0.1 is not

This document is the project policy. It is not a claim that slice 31 (community launch) or slice 28 (signed releases, scanners) is finished. Collective learning is specified and not implemented. Unverified learned policies are never shipped as production defaults.

## Releases

Engine versions are independent of OrigOath. 0.1.0 is the foundation described in [ROADMAP.md](ROADMAP.md) and [docs/SLICE_STATUS.md](docs/SLICE_STATUS.md).
