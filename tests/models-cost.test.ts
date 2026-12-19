import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Crowd, type CharacterInput } from "../packages/animation/src/characters.ts";
import { CHARACTER_MODELS, modelRig } from "../packages/animation/src/models.ts";
import { CHARACTER_LEVELS } from "../packages/renderer/src/visual.ts";
import { budgetMs } from "./support/timing.ts";

const RIGS = Object.keys(CHARACTER_MODELS).map((n) => modelRig(n, new Uint8Array(readFileSync(`packages/animation/models/${n}.glb`)), CHARACTER_MODELS[n]!));
const view = { x: 0, y: 1.8, z: 0, fx: 0, fz: -1 };

test("cost: 300 models are posed within budget", () => {
  const c = new Crowd(RIGS, 300), list: CharacterInput[] = Array.from({ length: 300 }, (_, i) => ({ id: i, rig: i % RIGS.length, x: (i % 20) * 3 - 30, y: 0, z: -5 - Math.floor(i / 20) * 5, yaw: 0, color: [1, 1, 1] }));
  for (let f = 0; f < 60; f++) c.update(list, view, 1 / 60, CHARACTER_LEVELS[0]!);
  const t = performance.now(); // timing: budget, the cost of posing a crowd
  for (let f = 0; f < 60; f++) { for (const m of list) m.z -= 0.02; c.update(list, view, 1 / 60, CHARACTER_LEVELS[0]!); }
  const ms = (performance.now() - t) / 60; // timing: budget, the end of it
  assert.ok(ms < budgetMs(6), `${ms.toFixed(2)} ms a frame`);
});
