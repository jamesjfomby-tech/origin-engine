# Contributing

Origin Engine is Apache-2.0. Founded by Dr. James Fomby. Maintained by AIPOSTLE.

## Run the 0.1 checks

Node.js 22 or newer. No install step.

```bash
npm test
npm run typecheck
npm run example
```

Tests use `node --experimental-strip-types`. Do not use TypeScript parameter properties (`constructor(readonly x)`). That syntax fails under strip-only mode.

## What a contribution must protect

Visual completeness and gameplay correctness are hard constraints. A faster path that drops ground, opens a dungeon early, or changes authoritative movement is not eligible for automatic selection.

Every new execution strategy implements `ExecutionStrategy` and must:

1. Declare `supports`, `predictCost`, `prepare`, `execute`, `validate`, and `dispose`.
2. Fail `validate` when the output breaks a visual or gameplay contract.
3. Ship a test that shows the baseline still wins when the new strategy is disqualified.
4. Remain usable with `collectiveLearning: false` and with optimization `"off"`.

A user pin always beats a learned recommendation. Optimization `"off"` uses the known-good baseline unless the caller pinned something else.

## Do not mark a slice complete in docs unless

- The code path runs.
- An automated check covers the acceptance requirement.
- [docs/SLICE_STATUS.md](docs/SLICE_STATUS.md) is updated in the same change.

Reserved packages that export `implemented: false` are not implementations.

## OrigOath

Do not import OrigOath content, characters, or private assets into this repository. OrigOath is the proving ground later (slice 29), not a dependency of 0.1.
