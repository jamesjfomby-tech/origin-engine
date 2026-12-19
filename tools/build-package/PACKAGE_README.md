# origin-engine

Parts of Origin Engine for three.js games in the browser: automatic quality, a horizon that
is never blank, resident grass, voxel worlds and generation in Web Workers.

This is an alpha. Names and paths may change between versions, so pin the exact version.

```js
import { configurePlatform, browserPlatform } from "origin-engine";
import { ZeroSettings, readSignals, deviceClass, startingProfile } from "origin-engine/experience";

configurePlatform(browserPlatform()); // once, at start-up, in the browser
```

| Path | What it holds |
| --- | --- |
| `origin-engine` | Platform port, browser platform, shared types |
| `origin-engine/engine` | `OriginEngine`, the orchestrator. Uses `3d-tiles-renderer` if the game installs it |
| `origin-engine/experience` | Automatic quality, device class, calibration, moments, zone memory, input, sound, UI |
| `origin-engine/save` | Versioned saves |
| `origin-engine/terrain` | `HorizonLadder`, height and surface functions |
| `origin-engine/vegetation` | `GrassField` |
| `origin-engine/voxel` | Voxel field, meshing and world |
| `origin-engine/workers` | `GenerationPool` and its jobs |
| `origin-engine/worker` | The module worker that runs those jobs |
| `origin-engine/renderer` | `ThreeBackend` and its views (the game passes three.js in) |
| `origin-engine/intelligence` | Learners, controllers, signed memory |
| `origin-engine/observability` | Frame traces and the profiler |

Nothing in this package contacts a server on its own.

Founded by Dr. James Fomby. Developed by AIPOSTLE. Apache License 2.0; see LICENSE and NOTICE.
