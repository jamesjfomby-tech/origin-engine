/** Shader warming spread over frames: one object per kind, inside a budget. */
import assert from "node:assert/strict";
import test from "node:test";
import { SceneWarmer } from "../packages/renderer/src/warm.ts";

const mesh = (uuid: string, extra: object = {}, attributes: object = { position: 1 }) => ({ type: "Mesh", material: { uuid }, geometry: { attributes }, ...extra });
const scene = (objects: object[]) => ({ traverse: (f: (o: object) => void) => objects.forEach(f) });

test("hundreds of chunks with one material are one kind, and every kind is prepared once", () => {
  let t = 0;
  const done: any[] = [], w = new SceneWarmer({ compile: (o: any) => { done.push(o); t += 0.6; } }, () => t);
  const s = scene([{ type: "Group" }, ...Array.from({ length: 500 }, () => mesh("ground")), mesh("ground", { receiveShadow: true }), mesh("ground", {}, { position: 1, aDepth: 1 }), mesh("trees", { isInstancedMesh: true }), { ...mesh("x"), material: [{ uuid: "p" }, { uuid: "q" }] }]);
  let frames = 1;
  while (!w.step(s, {}, 1)) { assert.ok(w.stats.maxStepMs <= 1.6); frames++; }
  assert.equal(done.length, 6);
  assert.equal(frames, 4, "listing, then two a frame");
  assert.equal(w.step(s, {}, 1), false, "the next event starts over");
});

test("no compiler, a throwing one and a rejecting one never hold an event up", async () => {
  assert.equal(new SceneWarmer({}).step(scene([mesh("a")]), {}), true);
  for (const compile of [() => { throw new Error("lost"); }, () => Promise.reject(new Error("lost"))]) {
    const w = new SceneWarmer({ compile }, () => 0);
    assert.equal(w.step(scene([mesh("a")]), {}), false);
    assert.equal(w.step(scene([mesh("a")]), {}), true);
  }
  await new Promise((r) => setImmediate(r));
  const empty = new SceneWarmer({ compile() {} }, () => 0);
  assert.equal(empty.step(scene([]), {}), true);
});

test("in a large scene the lights are found once, children are not walked, and a kind already done is skipped", () => {
  let walks = 0, inner = 0;
  const light = { isLight: true }, objects = Array.from({ length: 40 }, (_, i) => mesh(`m${i}`, { traverse() { inner++; } }));
  const s = { fog: "f", traverse: (f: (o: object) => void) => objects.forEach(f), traverseVisible: (f: (o: object) => void) => { walks++; [light, ...objects].forEach(f); } };
  const got: [any, any][] = [], done = new Set<string>();
  const renderer = { isWebGLRenderer: true, compile: (o: any, _c: any, l: any) => { const seen: any[] = [], lights: any[] = []; o.traverse((x: any) => seen.push(x)); l.traverseVisible((x: any) => lights.push(x)); assert.deepEqual([lights, l.fog], [[light], "f"]); got.push([seen[0], l]); } };
  const run = (state: string) => { const w = new SceneWarmer(renderer, () => 0, done, state); while (!w.step(s, {})); };
  run("0|");
  assert.deepEqual([got.length, walks, inner], [40, 1, 0]);
  run("0|");
  assert.equal(got.length, 40, "nothing new");
  run("1|");
  assert.equal(got.length, 80, "another level is another set of programs");
});
