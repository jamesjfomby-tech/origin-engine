# @origin-engine/browser

Origin Engine for three.js games in the browser: terrain to the horizon, grass, trees, water, sky,
weather, characters and post-processing inside the game you already have, built in Web Workers
and scaled to the device. three.js 0.187 is a peer dependency: the game installs it and passes it in.

This is an alpha. Names and paths may change between versions, so pin the exact version.

```js
import { configurePlatform, browserPlatform } from "@origin-engine/browser";
import { ZeroSettings, readSignals, deviceClass, startingProfile } from "@origin-engine/browser/experience";

configurePlatform(browserPlatform()); // once, at start-up, in the browser
```

## Inside an existing game

The game keeps its renderer, scene, camera and loop:

```js
import * as THREE_CORE from "three";
import { CSM } from "three/addons/csm/CSM.js";
import { CSMShader } from "three/addons/csm/CSMShader.js";
import { OriginHost } from "@origin-engine/browser/host";
import { GenerationPool, registerSurface } from "@origin-engine/browser/workers";
import * as ground from "./my-ground.js"; // height(x, z), color(x, y, z), density(species, x, z), trees(cx, cz)

const origin = await OriginHost.adopt({
  THREE: { ...THREE_CORE, CSM, CSMShader }, // the two add-ons are for cascaded shadows
  renderer, scene, camera, budgetMs: 4,
  surface: registerSurface("ground", ground),
  pool: new GenerationPool({ size: 3, spawn: () => new Worker(new URL("./my-worker.js", import.meta.url), { type: "module" }) }),
  systems: { terrain: {}, meadow: {}, plants: {}, sky: {}, shadows: {} },
  onSwitch: (system, on) => showMyOwn(system, !on), // also called when a system fails
});

// In the loop, after moving the camera:
origin.frame(dtMs, { position, heading, speed, mounted });
origin.render(); // in place of renderer.render(scene, camera)
origin.set("meadow", false); // each system has its own switch
origin.pause(["terrain", "sky"]); // idle and hidden, ready to go on at once: origin.set("terrain", true)
```

A ray cast into the scene passes through the engine's groups. If the game gathers meshes into a list
and casts at that (for its camera, say), leave out groups marked `userData.host`: they reach the horizon.

```js
// my-worker.js
import { startWorker } from "@origin-engine/browser/workers";
import * as ground from "./my-ground.js";
startWorker({ ground });
```

`examples/heightmap` in the repository is a whole small game done this way.

| Path | What it holds |
| --- | --- |
| `@origin-engine/browser` | Platform port, browser platform, shared types |
| `@origin-engine/browser/host` | `OriginHost`, for a game that has its own renderer |
| `@origin-engine/browser/engine` | `OriginEngine`, the orchestrator. Uses `3d-tiles-renderer` if the game installs it |
| `@origin-engine/browser/experience` | Automatic quality, device class, calibration, moments, zone memory, input, sound, UI |
| `@origin-engine/browser/save` | Versioned saves |
| `@origin-engine/browser/terrain` | `HorizonLadder`, height and surface functions |
| `@origin-engine/browser/vegetation` | `GrassField`, `PlantField`, the canopy and their views |
| `@origin-engine/browser/water` | Lakes, cascades and floods |
| `@origin-engine/browser/sky` | Time of day, sun shadows and many lights |
| `@origin-engine/browser/weather` | Weather states, cycles and their view |
| `@origin-engine/browser/characters` | Rigs, crowds and glTF models |
| `@origin-engine/browser/particles` | Particles |
| `@origin-engine/browser/surfaces` | Ground materials |
| `@origin-engine/browser/post` | Post-processing |
| `@origin-engine/browser/voxel` | Voxel field, meshing and world |
| `@origin-engine/browser/workers` | `GenerationPool`, its jobs, `registerSurface` and `startWorker` |
| `@origin-engine/browser/worker` | The module worker that runs those jobs |
| `@origin-engine/browser/renderer` | `ThreeBackend` and its views (the game passes three.js in) |
| `@origin-engine/browser/intelligence` | Learners, controllers, signed memory |
| `@origin-engine/browser/observability` | Frame traces and the profiler |

Nothing in this package contacts a server on its own.

Founded by Dr. James Fomby. Developed by AIPOSTLE. Apache License 2.0; see LICENSE and NOTICE.
