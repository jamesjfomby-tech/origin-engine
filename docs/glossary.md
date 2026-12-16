# Glossary

**Attention map.** Weights for parts of the world the player is looking at or fighting near.
Detail there is protected and built first.

**Baseline.** A deliberately typical implementation (`ChunkStreamer`, `RebuildingGrass`,
`TypicalVoxelStreamer`) kept only to compare against in tests and showcases.

**Budget.** The work a system may do in one frame: milliseconds, vertices or cells. Every
world system takes one.

**Calibration.** Rendering a few probe views at each detail level during loading to pick a
starting level for this device.

**Change masking.** Applying a detail change only during a fast turn, camera cut, loading
screen or open menu, one step at a time, so players do not notice.

**Clipmap.** Nested grids around the player, each twice as wide and half as detailed as the
one inside it. The horizon ladder and the voxel world are both clipmaps.

**Coarsest first.** The outermost, cheapest level is built before anything else and is never
removed, so there is always ground to the horizon.

**Collective learning.** Opt-in sharing of performance data and signed policies across
players. Off by default.

**Coverage.** The share of what should be on screen that is. Measured from rendered pixels
(`CoverageProbe`) or along routes (`auditRoute`).

**Detail ladder.** The game's list of optional-detail levels, richest first. The governor
chooses a level; the game decides what each level changes.

**Device class.** A coarse label for a device (GPU tier, form factor and similar). Not a
fingerprint.

**Disqualified.** A strategy that failed a quality contract. It is never chosen, however fast.

**Drift.** When measured costs stop matching predictions (heat, a driver update, a new zone).
The adaptive learner reopens its model and re-checks.

**Essential content.** Ground, terrain, dungeon geometry, collision and anything gameplay
depends on. Never reduced for speed.

**Governor.** `ZeroSettings`, which turns frame measurements, moments, heat, power and zone
memory into one detail level.

**Interest management.** The server sending each client only nearby players and edits, at
rates that fall with distance.

**Moment.** What the player is doing (combat, exploration, crowd, raid, menu, cinematic,
travel). Each has its own priorities.

**Optional detail.** Anything that may be reduced: grass density, far detail, shadows,
render scale.

**Pin.** A choice fixed by a person or the game. Adaptation respects it until it is removed.

**Quality contract.** The rules a strategy must pass: no holes, no change to gameplay.

**Readiness.** Building, checking and warming a destination (teleport, boss arena, city)
before the player arrives.

**Realm.** The authoritative multiplayer world on the server.

**Residency.** Keeping built content loaded while it is needed, and swapping it only when its
replacement is complete.

**Resident grass.** Grass cells generated from world coordinates and kept while in range, so
moving never discards work.

**Slice.** A unit of the specification with its own acceptance tests. Status is in
`docs/SLICE_STATUS.md`.

**Strategy.** One of several ways to do a job (for example `grass.full`, `grass.lod`).

**SwiftShader.** Software rendering used in cloud tests. Numbers measured on it are labelled
as such and are not reference-hardware results.

**Swap only when complete.** A level, cell or chunk replaces the drawn one in a single step,
after it is fully built.

**Zero settings.** The goal that players never open a graphics menu: the engine starts tuned,
adapts, and remembers.

**Zone.** A 512 m grid square of the world. The engine remembers how each zone ran on each
device class.
