# Supplying your own character models

The engine ships seven animated models in `packages/animation/models` (farmer, worker, ranger, sheep, cow, stag, doe).
`THIRD_PARTY.md` lists where each came from and its licence. A game can add its own skinned glTF 2.0 file.

## 1. Describe it

Name the joints the engine moves. Everything else in the file is played as it is.

```ts
import { characterRig, type ModelSpec } from "packages/animation/src/models.ts";
import { PERSON } from "packages/animation/src/rigs.ts";

const KNIGHT: ModelSpec = {
  kind: "person",
  fallback: PERSON,                       // who stands in if the file is missing or broken
  legs: [
    { upper: "UpperLegL", lower: "LowerLegL", foot: "FootL", walk: 0, run: 0 },
    { upper: "UpperLegR", lower: "LowerLegR", foot: "FootR", walk: 0.5, run: 0.5 },
  ],
  head: "Head", neck: "Neck",
  upperBody: "Spine",                     // this joint and up follow an attack while the legs walk on
  clips: { idle: "Idle", walk: "Walking", run: "Running", strike: "Slash" },
};
```

Clips are `idle`, `walk`, `run`, `graze`, `guard`, `strike` and `dig`. One that is missing is made or replaced: the
engine's own gait makes a walk and a run when the feet are joints of their own (not children of the legs), `grazeBend`
bends the neck down, and `dig` and `strike` stand in for each other.

## 2. Load it from your own origin

```ts
const answer = await fetch("/models/knight.glb").catch(() => null);
const bytes = answer?.ok ? new Uint8Array(await answer.arrayBuffer()) : null;
const knight = characterRig("knight", bytes, KNIGHT);
if (!knight.model) console.warn(knight.reason);   // the procedural person is in knight.rig
const view = new CharacterView(backend, world, [knight.rig]);
```

`characterRig` never throws and never leaves a gap: the reason it fell back is in `reason`.

## What a file must be

- glTF 2.0 binary (`.glb`), triangles, one skeleton, at most 128 joints, parents listed before children, no scaled joints.
- In metres, standing on y = 0, facing +z. Walk and run clips play in place.
- Colours in materials and vertices; no textures. A `_TINT` vertex attribute (0 to 1) marks what takes the
  character's own colour.
- Two joints a vertex are used: the strongest two.
- A mesh named `simple` is used far away. Without one the full mesh is used there too, at its full cost.

Most downloaded files are not like that. `tools/models/prepare.ts` converts them (units, pose, scale, joints, colours, the
simple mesh): add a recipe, and an entry with source and licence in `packages/animation/models/models.json`, then run
`node --experimental-strip-types tools/models/prepare.ts --from <folder of originals>`.
