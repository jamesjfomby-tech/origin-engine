import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
// @ts-ignore the showcase's own horse, as a game would have it
import { createHorse } from "../examples/heightmap/horse.js";
import { Herd } from "../packages/animation/src/herd.ts";
import { bakeModel, BakedCrowd, type BakedModel, type CrowdInput } from "../packages/renderer/src/baked.ts";
import { BAKED_LEVELS } from "../packages/renderer/src/visual.ts";
import { GameSounds, SURFACES, gameSounds } from "../packages/experience/src/foley.ts";
import { SpatialAudio, type SpatialContextLike } from "../packages/experience/src/spatial.ts";
import { budgetMs } from "./support/timing.ts";

const bake = (): { model: BakedModel; horse: any } => { const horse = createHorse(THREE); return { horse, model: bakeModel(THREE, horse.root, { name: "horse", clips: horse.clips, own: horse.own }) }; };
const backend = (scene: any) => ({ THREE, backend: "webgl2", renderer: { properties: { get: () => ({}) } }, scene }) as any;
const crowdOf = (models: BakedModel[], capacity = 400) => { const scene = new THREE.Scene(), b = backend(scene), c = new BakedCrowd(b, { scene } as any, models, { capacity }); c.setLevel(BAKED_LEVELS[0]!); return c; };

/** A vertex as the shader would place it, in the model's own space, at a whole frame. */
function posed(m: BakedModel, v: number, row: number): [number, number, number] {
  const p = m.position.subarray(v * 3, v * 3 + 3), a = m.skin[v * 4]!, b = m.skin[v * 4 + 1]!, w = m.skin[v * 4 + 2]!, out: [number, number, number] = [0, 0, 0];
  for (const [part, share] of [[a, 1 - w], [b, w]] as const) for (let j = 0; j < 3; j++) { const o = (row * m.parts + part) * 12 + j * 4; out[j]! += share * (m.palette[o]! * p[0]! + m.palette[o + 1]! * p[1]! + m.palette[o + 2]! * p[2]! + m.palette[o + 3]!); }
  return out;
}

test("a baked model stands exactly where the game's own skeleton puts it, in every clip", () => {
  const { model, horse } = bake(), v = new THREE.Vector3(), meshes: any[] = [];
  horse.root.traverse((x: any) => { if (x.isMesh) meshes.push(x); });
  assert.ok(model.parts < meshes.length, `${model.parts} parts for ${meshes.length} pieces: what moves together is one part`);
  horse.clips.forEach((c: any, k: number) => {
    const clip = model.clips[k]!;
    for (const f of [0, 3, clip.frames - 1]) {
      c.pose(f / clip.frames);
      horse.root.updateMatrixWorld(true);
      const game: string[] = [], engine: string[] = [], key = (x: number, y: number, z: number) => [x, y, z].map((n) => Math.round(n * 100)).join();
      for (const m of meshes) for (let i = 0; i < m.geometry.attributes.position.count; i++) { v.fromBufferAttribute(m.geometry.attributes.position, i).applyMatrix4(m.matrixWorld); game.push(key(v.x, v.y, v.z)); }
      for (let i = 0; i < model.position.length / 3; i++) engine.push(key(...posed(model, i, clip.row + f)));
      const left = new Set(game), near = (s: string) => { const [x, y, z] = s.split(",").map(Number) as [number, number, number]; for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const d of [-1, 0, 1]) if (left.has([x + a, y + b, z + d].join())) return true; return false; };
      assert.equal(engine.filter((s) => !near(s)).length, 0, `${c.name} frame ${f}`);
    }
  });
});

test("skinned meshes, instanced parts and mirrored parts bake too; hidden ones are left out", () => {
  const root = new THREE.Group(), g = new THREE.BoxGeometry(1, 2, 1), n = g.attributes.position.count;
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { const top = g.attributes.position.getY(i) > 0; si[i * 4] = top ? 1 : 0; sw[i * 4] = 1; }
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4)); g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
  const low = new THREE.Bone(), high = new THREE.Bone(); high.position.y = 1; low.add(high);
  const skinned = new THREE.SkinnedMesh(g, new THREE.MeshLambertMaterial({ color: 0x808080 })); skinned.add(low); skinned.bind(new THREE.Skeleton([low, high])); root.add(skinned);
  const many = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), 2);
  many.setMatrixAt(0, new THREE.Matrix4().makeTranslation(3, 0, 0)); many.setMatrixAt(1, new THREE.Matrix4().makeScale(-1, 1, 1).setPosition(-3, 0, 0)); root.add(many);
  const hidden = new THREE.Mesh(new THREE.BoxGeometry(9, 9, 9), new THREE.MeshLambertMaterial()); hidden.visible = false; root.add(hidden);
  const m = bakeModel(THREE, root, { name: "odd", clips: [{ name: "nod", seconds: 1, frames: 4, pose: (t) => { high.rotation.z = t; } }] });
  assert.equal(m.position.length / 3, n + 48);
  assert.equal(m.parts, 2, "the box and the lower bone never move: one part; the upper bone is the other");
  const v = new THREE.Vector3(); high.rotation.z = 0.5; root.updateMatrixWorld(true);
  const at = [...Array(m.position.length / 3).keys()].map((i) => posed(m, i, 2));
  for (let i = 0; i < n; i++) { skinned.getVertexPosition(i, v); assert.ok(at.some((p) => Math.hypot(p[0] - v.x, p[1] - v.y, p[2] - v.z) < 1e-3), `vertex ${i}`); }
  // A mirrored part still faces outwards.
  for (let i = 0; i < m.index.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromArray(m.position, m.index[i + k]! * 3)), nn = b!.sub(a!).cross(c!.sub(a!)), own = new THREE.Vector3().fromArray(m.normal, m.index[i]! * 3); assert.ok(nn.dot(own) > 0); }
  assert.throws(() => bakeModel(THREE, new THREE.Group(), { name: "nothing", clips: [{ name: "x", seconds: 1, pose() {} }] }), /nothing to draw/);
});

test("gaits follow the ground covered, changes of clip fade, and nobody is left out", () => {
  const { model } = bake(), c = crowdOf([model], 8), h: CrowdInput = { id: 1, model: "horse", x: 0, y: 0, z: 0, yaw: 0 }, view = { x: 0, z: 0 };
  const play = () => { const d = (c.group.children as any[]).find((x) => x.count)!; return [...d.geometry.attributes.bPlay.array.slice(0, 3)] as number[]; };
  const clipAt = (row: number) => model.clips.findIndex((k) => row >= k.row && row <= k.row + k.frames);
  c.update([h], view, 1 / 60);
  assert.equal(model.clips[clipAt(play()[0]!)]!.name, "stand");
  const start = c.stats.instances;
  let before = -1, fades = 0;
  for (let i = 0; i < 180; i++) { h.z += 12 / 60; c.update([h], view, 1 / 60); if (play()[2]! > 0) fades++; }
  assert.equal(model.clips[clipAt(play()[0]!)]!.name, "gallop");
  assert.ok(fades > 5 && play()[2] === 0, "a change of gait fades and then is over");
  const gallop = model.clips[3]!;
  before = play()[0]!; h.z += 1.3; c.update([h], view, 1.3 / 12);
  let gone = (play()[0]! - before) / gallop.frames; gone -= Math.floor(gone);
  assert.ok(Math.abs(gone - 1.3 / gallop.stride) < 0.02, `a metre is the same share of a stride at any frame rate: ${gone}`);
  assert.equal(start, 1);
  // Whole and simple share buffers; more than it can hold is told, not hidden.
  const many = Array.from({ length: 30 }, (_, i) => ({ ...h, id: i, x: i * 9, z: 0 }));
  c.update(many, view, 0);
  assert.equal(c.stats.instances, 16, "eight whole and eight simple");
  c.update([{ ...h, model: "horse" }], view, 0);
  assert.throws(() => c.update([{ ...h, model: "cow" }], view, 0), /no model "cow".*horse/);
  // A kind that arrives while the game runs, and one that leaves.
  c.add({ ...model, name: "cow" }, 2);
  c.update([h, { ...h, id: 2, model: "cow" }], view, 0);
  assert.equal(c.stats.draws, 2);
  c.remove("horse");
  assert.deepEqual([c.has("horse"), c.group.children.length, c.add({ ...model, name: "goat" })], [false, 2, 0]);
});

test("feet follow a slope, whichever way the body faces", () => {
  const { model } = bake(), c = crowdOf([model]), slope = (x: number) => x * 0.3;
  for (const [yaw, side, ahead] of [[0, 0.3, 0], [Math.PI / 2, 0, 0.3], [Math.PI, -0.3, 0]] as const) {
    c.update([{ id: 1, model: 0, x: 0, y: 0, z: 0, yaw }], { x: 0, z: 0 }, 0, slope);
    const s = (c.group.children as any[]).find((x) => x.count)!.geometry.attributes.bSlope.array;
    assert.ok(Math.abs(s[0] - side) < 1e-5 && Math.abs(s[1] - ahead) < 1e-5, `${yaw}: ${s[0]}, ${s[1]}`);
  }
});

test("300 game characters cost the page well under 0.6 ms a frame", () => {
  const { model } = bake(), c = crowdOf([model]), list: CrowdInput[] = Array.from({ length: 300 }, (_, i) => ({ id: i, model: 0, x: (i % 20) * 4, y: 0, z: Math.floor(i / 20) * 4, yaw: i }));
  const ms: number[] = [];
  for (let f = 0; f < 400; f++) { for (const h of list) h.x += 0.1; c.update(list, { x: 40, z: 30 }, 1 / 60, (x, z) => Math.sin(x * 0.1) + z * 0.05); ms.push(c.stats.ms); }
  ms.sort((a, b) => a - b);
  assert.ok(ms[200]! < budgetMs(0.6), `${ms[200]!.toFixed(3)} ms`);
  assert.ok(c.stats.draws <= 2);
});

test("a herd is the same for every player, keeps to open ground, grazes, gallops and never jumps", () => {
  const open = (x: number, z: number) => Math.hypot(x - 60, z) > 40, spec = { x: 0, z: 0, range: 200, count: 20, seed: 7, open }, a = new Herd(spec), b = new Herd(spec);
  assert.ok(a.places.length >= 3 && a.places.every(([x, z]) => open(x, z)));
  b.at(999);
  assert.deepEqual(structuredClone(a.at(123.4)), structuredClone(b.at(123.4)), "a function of seed and time alone");
  let top = 0, still = 0, worst = 0, spun = 0, off = 0, last = structuredClone(a.at(0)), n = 0;
  for (let t = 0; t < a.round * 1.2; t += 0.1) {
    const now = a.at(t);
    now.forEach((h, i) => { const d = Math.hypot(h.x - last[i]!.x, h.z - last[i]!.z); worst = Math.max(worst, d / 0.1); top = Math.max(top, h.speed); const turn = Math.abs(Math.atan2(Math.sin(h.yaw - last[i]!.yaw), Math.cos(h.yaw - last[i]!.yaw))); if (turn > 0.6) spun++; if (h.speed < 0.2) still++; if (!open(h.x, h.z)) off++; n++; });
    last = structuredClone(now);
  }
  assert.ok(top > 10 && top < 26, `top speed ${top}`);
  assert.ok(worst < 26, `moved at ${worst.toFixed(1)} m/s`);
  assert.ok(spun / n < 0.002, `${spun} of ${n} spun on the spot`);
  assert.ok(still / n > 0.3, "it grazes much of the time");
  assert.ok(off / n < 0.01, `${off} of ${n} on closed ground`);
  // The edges of its round meet.
  const end = structuredClone(a.at(a.round - 0.01)), begin = a.at(0.01);
  assert.ok(end.every((h, i) => Math.hypot(h.x - begin[i]!.x, h.z - begin[i]!.z) < 0.6));
});

// ---- sound
function graph(less: string[] = []) {
  const made: any[] = [], param = (v = 0) => ({ value: v, setValueAtTime(x: number) { this.value = x; }, linearRampToValueAtTime(x: number) { this.value = x; }, setTargetAtTime(x: number) { this.value = x; } });
  const node = (kind: string, o: object = {}) => { const n: any = { kind, to: [], connect(t: any) { n.to.push(t); }, disconnect() {}, start() {}, stop() {}, ...o }; made.push(n); return n; };
  const ctx: any = {
    currentTime: 0, sampleRate: 8000, destination: node("out"), resume() {}, close() {},
    createGain: () => node("gain", { gain: param(1) }), createOscillator: () => node("osc", { type: "sine", frequency: param(440), detune: param() }),
    createBiquadFilter: () => node("filter", { type: "lowpass", frequency: param(350), Q: param(1) }), createBufferSource: () => node("source", { buffer: null, loop: false, playbackRate: param(1) }),
    createBuffer: (_: number, len: number) => { const d = new Float32Array(len); return { getChannelData: () => d }; },
    createPanner: () => node("panner", { positionX: param(), positionY: param(), positionZ: param() }), createStereoPanner: () => node("stereo", { pan: param() }),
  };
  for (const k of less) delete ctx[k];
  return { ctx: ctx as SpatialContextLike, made };
}

test("a herd that crosses the player pans from left to right and swells, on every kind of panner", () => {
  for (const [less, kind] of [[[], "hrtf"], [["createPanner"], "stereo"], [["createPanner", "createStereoPanner"], "centre"]] as const) {
    const { ctx, made } = graph([...less]), audio = new SpatialAudio({ context: () => ctx, sounds: gameSounds(), voices: 24 }), game = new GameSounds(audio), me = { x: 0, y: 1.6, z: 0, yaw: 0 };
    audio.start();
    assert.equal(audio.stats.panning, kind);
    const seen: { x: number; loud: number; pan: number | null }[] = [];
    for (let n = 0; n < 480; n++) {
      const x = -48 + n * 0.2, animals = Array.from({ length: 16 }, (_, i) => ({ x: x + (i % 4) * 2, y: 0, z: -14 - Math.floor(i / 4) * 2 }));
      game.herd("h", animals, { x, y: 0.8, z: -17, running: 1 }, me, 1 / 60);
      audio.update(me, 1 / 60);
      const e = audio.inspect().find((v) => v.sound === "herd rumble")!, p = kind === "hrtf" ? made.filter((m) => m.kind === "panner").map((m) => m.positionX.value) : kind === "stereo" ? made.filter((m) => m.kind === "stereo").map((m) => m.pan.value) : [];
      seen.push({ x, loud: e?.heard ?? 0, pan: p.length ? p.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0) : null });
    }
    const at = (x: number) => seen.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
    assert.ok(at(0).loud > at(-40).loud * 1.6 && at(0).loud > at(40).loud * 1.6, "it swells and sinks");
    assert.ok(game.stats.hooves > 100, `${game.stats.hooves} hoofbeats`);
    if (kind === "centre") assert.equal(at(0).pan, null);
    else assert.ok(at(-40).pan! < 0 && at(40).pan! > 0, `${kind}: ${at(-40).pan} to ${at(40).pan}`);
    assert.equal(audio.stats.errors, 0);
    game.dispose();
    assert.equal(audio.inspect().filter((e) => e.sound === "herd rumble").length, 0);
  }
});

test("steps fall with the ground covered, on what lies there, and only where they can be heard", () => {
  const run = (fps: number, speed: number, hooves = false) => {
    const audio = new SpatialAudio({ context: () => null, sounds: gameSounds() }), game = new GameSounds(audio, { ground: (x) => (x > 0 ? "stone" : "snow") }), played: string[] = [], play = audio.play.bind(audio);
    audio.play = (s, at, v) => { played.push(s); return play(s, at, v); };
    for (let i = 0; i <= fps * 4; i++) game.move([{ id: 1, x: -speed * 2 + (i * speed) / fps, y: 0, z: 2, hooves }, { id: 2, x: 500 + i, y: 0, z: 0 }], { x: 0, y: 1.6, z: 0, yaw: 0 }, 1 / fps);
    return { played, game };
  };
  const a = run(60, 3), b = run(30, 3);
  assert.ok(Math.abs(a.played.length - 16) <= 1 && Math.abs(a.played.length - b.played.length) <= 1, `${a.played.length} and ${b.played.length} steps in 12 m`);
  assert.ok(a.played.slice(0, 6).every((s) => s === "step snow") && a.played.slice(-6).every((s) => s === "step stone"));
  assert.equal(a.game.stats.followed, 1, "the one half a kilometre off is not followed");
  const g = run(60, 12, true).played.length;
  assert.ok(Math.abs(g - (48 / 5.2) * 4) <= 4, `${g} hoofbeats`);
  // Carried by a teleport: no drum roll.
  const audio = new SpatialAudio({ context: () => null, sounds: gameSounds() }), game = new GameSounds(audio), me = { x: 0, y: 0, z: 0, yaw: 0 };
  game.move([{ id: 1, x: 0, y: 0, z: 0 }], me, 1 / 60); game.move([{ id: 1, x: 25, y: 0, z: 0 }], me, 1 / 60);
  assert.equal(game.stats.steps, 0);
});

test("every sound the module asks for exists and synthesises; a wall muffles it", () => {
  const { ctx, made } = graph(), sounds = gameSounds(), audio = new SpatialAudio({ context: () => ctx, sounds, voices: 4, occluded: () => true }), game = new GameSounds(audio);
  audio.start();
  for (const s of SURFACES) assert.ok(sounds[`step ${s}`] && sounds[`hoof ${s}`]);
  const me = { x: 0, y: 0, z: 0, yaw: 0 }, next = () => { audio.update(me, 1 / 60); audio.update(me, 3); };
  for (const s of SURFACES) { game.strike({ x: 1, y: 0, z: 0, surface: s }); game.strike({ x: 1, y: 0, z: 0, surface: s }, true); next(); }
  for (const v of ["small", "beast", "giant"] as const) { assert.ok(game.creature(v, { x: 2, y: 0, z: 0 })); next(); }
  for (const s of ["fire", "frost", "storm", "nature", "light", "shadow"] as const) for (const m of ["cast", "hit"] as const) { assert.ok(game.spell(s, m, { x: 2, y: 0, z: 0 })); next(); }
  assert.equal(audio.stats.errors, 0, audio.stats.lastError);
  assert.ok(made.some((m) => m.kind === "filter" && m.frequency.value === 700), "muffled behind a wall");
});

test("a character can be there for its shadow only, and a crowd with nobody in it is not drawn", () => {
  const { model } = bake(), crowd = crowdOf([model]), meshes: any[] = [];
  crowd.group.traverse((o: any) => { if (o.isInstancedMesh) meshes.push(o); });
  assert.ok(meshes.length && meshes.every((m) => !m.visible), "nobody there");
  const one = { id: 1, model: "horse", x: 0, y: 0, z: -5, yaw: 0, speed: 0 };
  crowd.update([{ ...one, shadowOnly: true }], { x: 0, y: 1, z: 0 }, 1 / 60);
  const shown = meshes.filter((m) => m.visible);
  assert.equal(shown.length, 1);
  const own = Object.values(shown[0].geometry.attributes as Record<string, any>).find((a) => a.array instanceof Float32Array && a.array[0] === -1);
  assert.ok(own, "marked for the shadow only");
  crowd.update([], { x: 0, y: 1, z: 0 }, 1 / 60);
  assert.ok(meshes.every((m) => !m.visible));
});

test("what shines by itself in the game shines in the crowd, in its own colour", () => {
  const root = new THREE.Group(), add = (m: any, x: number) => { const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m); b.position.x = x; root.add(b); };
  add(new THREE.MeshStandardMaterial({ color: 0x336699 }), 0);
  add(new THREE.MeshBasicMaterial({ color: 0xff0000 }), 3);
  add(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x00ff00, emissiveIntensity: 2 }), 6);
  const m = bakeModel(THREE, root, { name: "lamp", clips: [{ name: "still", seconds: 1, frames: 1, pose() {} }] });
  const seen = new Map<number, [number, number[]]>();
  for (let i = 0; i < m.position.length / 3; i++) seen.set(Math.round(m.position[i * 3]! / 3), [m.skin[i * 4 + 3]!, [...m.color.subarray(i * 3, i * 3 + 3)]]);
  assert.equal(seen.get(0)![0], 0);
  assert.deepEqual(seen.get(1), [-1, [1, 0, 0]]);
  assert.deepEqual(seen.get(2), [-1, [0, 2, 0]]);
});
