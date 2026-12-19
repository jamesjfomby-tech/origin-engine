# Third-party code and assets

Everything here may be used, changed and distributed commercially. `tests/build.test.ts` checks the code's licences
and `tests/models.test.ts` checks the models': each file must be listed here and in
`packages/animation/models/models.json`, with its source, licence and SHA-256.

## Code

| Package | Licence | Used for |
|---|---|---|
| three.js | MIT | Rendering; bundled in the showcases |
| 3d-tiles-renderer | Apache-2.0 | Optional real-world tiles (see NOTICE) |
| ws | MIT | Realm server's WebSockets |
| esbuild | MIT | Build tool only; not shipped |

## Character models

All by [Quaternius](https://quaternius.com), under CC0-1.0 (https://creativecommons.org/publicdomain/zero/1.0/): public
domain, no credit required. Downloaded 18 December 2026. `tools/models/prepare.ts` made each file from its original.

| File | Original | Source page | Licence |
|---|---|---|---|
| `packages/animation/models/farmer.glb` | Farmer | https://poly.pizza/m/7pn3R6hPvE | CC0-1.0 |
| `packages/animation/models/worker.glb` | Worker | https://poly.pizza/m/Yg2bQZO6Hj | CC0-1.0 |
| `packages/animation/models/ranger.glb` | Adventurer | https://poly.pizza/m/ZwF0K7WBmu | CC0-1.0 |
| `packages/animation/models/sheep.glb` | Sheep (Farm Animals Pack) | https://opengameart.org/content/lowpoly-animated-farm-animal-pack | CC0-1.0 |
| `packages/animation/models/cow.glb` | Cow | https://poly.pizza/m/26zM1outCr | CC0-1.0 |
| `packages/animation/models/stag.glb` | Stag | https://poly.pizza/m/tQdzbZ1Cmw | CC0-1.0 |
| `packages/animation/models/doe.glb` | Deer | https://poly.pizza/m/T6Cs7tmMHJ | CC0-1.0 |
