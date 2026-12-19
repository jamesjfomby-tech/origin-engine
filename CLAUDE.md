# Rules for every Origin Engine session

Origin Engine is an open-source game engine that measures and tunes itself. The master
specification is `docs/architecture/MASTER_SPEC.md`. Slice status is `docs/SLICE_STATUS.md`.
Read both before changing a slice.

## Principles (spec section 1)

- Visual completeness comes before optional detail. Never trade away ground, terrain
  coverage or dungeon geometry for speed. Optional detail (grass density, shadows,
  far LOD) may be reduced; essential content may not.
- Every decision is measurable, explainable and reversible. Each adaptive choice records
  why it was made, and a pin or `reset()` undoes it.
- Never break gameplay correctness. An optimization that changes authoritative movement,
  collision or committed progression is disqualified, however fast it is.
- Works offline. Nothing at runtime may depend on a network service. The browser
  showcase embeds its libraries and loads nothing from a CDN.
- Onion layers (spec section 25.1): imports point only inward, and only ring 3 adapters and ring 4
  apps touch browser, Node or three.js. Inner rings reach the host through `platform()` from
  `packages/core/src/platform.ts`. `tests/layers.test.ts` enforces this; give a new package a ring there.
- Third-party code must carry a licence that allows commercial distribution (see the
  allow-list in `tests/security`).

## Definition of done (spec section 15)

A slice is not complete without all of the following. There are no placeholders: a stub,
a mock that stands in for the real thing, or a "TODO" path does not count.

1. Working, production-quality code.
2. Automated tests (unit and integration) in `tests/`.
3. Performance measured in a real browser (the Playwright harness in
   `tools/browser-bench`), with results saved as JSON in `benchmarks/`.
4. Failure testing: what happens when the dependency, worker, device or data is missing
   or broken, and a test that proves the fallback works.
5. Visual integrity validation: coverage measured from rendered pixels or route audits,
   never assumed.

Each slice must also meet the rest of the sixteen section 15 criteria before it is
marked complete. When a result was measured on software rendering (SwiftShader) or on a
machine that is not a reference device, say so next to the number.

## Every commit

- Run `npm test` before every commit. All tests must pass. Never skip, delete or
  weaken a test to get green.
- Keep commits small and about one thing.
- Do not put a model name in commits, code or docs.

## Keep the showcase current

When a feature lands, add it to `examples/showcase` so it is visible and measured side
by side with the baseline. Then:

1. `npm run build:browser`
2. Open the showcase in Chrome (`npm run bench:browser` drives it in Chromium and
   writes the measurements) and check it runs without console errors.
3. Say in the commit message what changed in the demo.

## Status and docs

- When a slice changes status, update `docs/SLICE_STATUS.md` and section 23 of the
  master specification in the same change.
- Report numbers as measured, with the hardware and renderer they came from. Do not
  round a failure into a pass.

## Branches and pull requests

- One branch per phase (`phase-1`, `phase-2`, ...), branched from the previous phase or
  `main`.
- Open a pull request at the end of each phase with the measured results in its
  description.

## Commands

- `npm test`: the full test suite (Node 22+, no browser needed).
- `npm run build:browser`: writes `dist/origin-engine.browser.js`, `dist/showcase.html` and `dist/voxel.html`.
- `npm run pack:package`: builds and packs the installable package (`dist/npm`, `dist/origin-engine-<version>.tgz`).
- `npm run bench:browser -- --label name [--exec workers|main] [--ctl adaptive|rule|static] [--throttle [mid]] [--budget tight|medium|loose]`:
  runs the showcase in Chromium and writes `benchmarks/browser/<name>.json`.
- `npm run bench:voxel -- --label name [--exec workers|main] [--warm] [--net bad] [--weather cold] [--cache off] [--idle off] [--shared on] [--visits n]`: runs the
  voxel showcase over n visits (default 2) in one browser profile and writes
  `benchmarks/browser/<name>.json` (slice 36, 41–44 and, from the Together phase, slice 20
  measurements; `--net bad` starts that phase on a 120±80 ms link with 8% loss; `--weather cold` plays the
  weather cycle's second lap: hail, sleet and snow).
- `npm run bench:touch -- [--label touch]`: drives the voxel showcase as a touch phone in Chromium (real touch
  events through the DevTools protocol) and writes `benchmarks/browser/<label>.json` (slice 38).
- `npm run perf:gate -- --base a.json,b.json --head c.json,d.json [--expect-fail]`: the CI performance gate
  (slice 50) on bench results made with `bench:browser -- --route short --viewport 640x360 --out dir`.
  `.github/workflows/perf-gate.yml` runs it on every pull request, base against head on one runner, and checks
  that two canaries (`perf:canary frame|coverage`) fail it. `perf:dashboard` builds the Pages dashboard.
- Timing in tests (spec 25.3): inject a clock for adaptive decisions; a real cost check uses `budgetMs()` from
  `tests/support/timing.ts`, and every real-clock read carries a `// timing:` note (`tests/timing-rules.test.ts`).
- `npm run server -- [--port 8787] [--data dir] [--load-test]`: runs a realm server (slice 20);
  metrics at `/metrics`.
- `npm run bench:load -- [--only raid,world-boss,capital-city,realm-1000] [--hold s]`: k6 load
  tests against the section 14 capacity targets; writes `benchmarks/load/`. Needs k6 on the
  PATH or `K6=/path/to/k6` (k6 is AGPL-3.0 and is not bundled).
- `node --experimental-strip-types tools/load/deltas.ts --label name`: the same crowds in one process without k6 or
  sockets, whole snapshots against deltas (slice 49); writes `benchmarks/load/<name>.json`.
- `npm run bench:section14`: the controller comparison (static, rule, learner) on three
  device scenarios. Writes `benchmarks/browser/section14.json`; the next browser build uses
  the controller it kept.

Benchmarks need Playwright's Chromium. In the cloud container use the preinstalled one
(`NODE_PATH=$(npm root -g)`); do not install another Playwright there.
