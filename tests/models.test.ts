import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import * as THREE from "three";
import { BONE_FLOATS, Crowd, type CharacterInput } from "../packages/animation/src/characters.ts";
import { readGlb } from "../packages/animation/src/gltf.ts";
import { CHARACTER_MODELS, characterRig, modelRig, type ModelAnimator } from "../packages/animation/src/models.ts";
import { GRAZER, PERSON, rigMesh, type Rig } from "../packages/animation/src/rigs.ts";
import { CharacterView } from "../packages/renderer/src/characters.ts";
import { CHARACTER_LEVELS } from "../packages/renderer/src/visual.ts";

const DIR = "packages/animation/models";
const file = (name: string) => new Uint8Array(readFileSync(`${DIR}/${name}.glb`));
const NAMES = Object.keys(CHARACTER_MODELS);
const RIGS = NAMES.map((n) => modelRig(n, file(n), CHARACTER_MODELS[n]!));
const who = (o: Partial<CharacterInput> = {}): CharacterInput => ({ id: 1, rig: 0, x: 0, y: 0, z: 0, yaw: 0, color: [1, 1, 1], ...o });
const anim = (rig: Rig, salt = 0) => rig.animate!(salt) as ModelAnimator;

/** Where a point of the model at rest has gone, in the world. */
function at(m: Float32Array, bone: number, p: readonly number[], c: CharacterInput): [number, number, number] {
  const o = bone * BONE_FLOATS, r = (k: number) => m[o + k]! * p[0]! + m[o + k + 1]! * p[1]! + m[o + k + 2]! * p[2]! + m[o + k + 3]!;
  const x = r(0), y = r(4), z = r(8);
  return [c.x + x * Math.cos(c.yaw) + z * Math.sin(c.yaw), c.y + y, c.z - x * Math.sin(c.yaw) + z * Math.cos(c.yaw)];
}

test("every shipped model has a recorded source and a licence on the allow-list, and is the file that was recorded", () => {
  const allowed = new Set(["CC0-1.0", "MIT", "Apache-2.0"]);
  const list = JSON.parse(readFileSync(`${DIR}/models.json`, "utf8")).models as any[];
  assert.deepEqual(list.map((m) => m.file).sort(), readdirSync(DIR).filter((f) => f !== "models.json").sort(), "no model without a record, no record without a model");
  assert.deepEqual(list.map((m) => m.name).sort(), [...NAMES].sort());
  const notices = readFileSync("THIRD_PARTY.md", "utf8");
  for (const m of list) {
    assert.ok(allowed.has(m.licence), `${m.name} is ${m.licence}`);
    assert.match(m.licenceUrl, /^https:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0/);
    assert.ok(m.author && /^https:/.test(m.original.page) && /^https:/.test(m.original.download) && /^[0-9a-f]{64}$/.test(m.original.sha256), m.name);
    assert.equal(createHash("sha256").update(file(m.name)).digest("hex"), m.sha256, `${m.file} has changed since it was recorded`);
    assert.ok(notices.includes(m.file) && notices.includes(m.original.page) && notices.includes(m.licence), `${m.file} is in THIRD_PARTY.md`);
  }
});

test("a model's planted foot does not slide, walking or running, at any speed", () => {
  for (const rig of RIGS) for (const speed of [0.5, 1.2, 2.6, 4.5]) {
    const a = anim(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who({ yaw: 0.7 }), dt = 1 / 60;
    const clips = (a as any).m.clips, last: ([number, number, number] | null)[] = rig.legs.map(() => null);
    let worst = 0, planted = 0;
    for (let f = 0; f < 420; f++) {
      c.x += -Math.sin(c.yaw) * speed * dt; c.z += -Math.cos(c.yaw) * speed * dt;
      a.pose(c, dt, {}, m, 0);
      if (f < 180) continue;
      const s = a.state!, clip = clips.get(s.trot > 0.5 ? "run" : "walk");
      assert.ok(s.trot < 0.01 || s.trot > 0.99, "a steady speed is a walk or a run, not half of each");
      rig.legs.forEach((l, i) => {
        const [from, length] = clip.stance[i], q = s.phase - from - Math.floor(s.phase - from), down = q > 0.02 && q < length - 0.02;
        const w = at(m, l.foot!, rig.bones[l.foot!]!.at, c), p = last[i];
        if (down) assert.ok(Math.abs(w[1] - l.ankle) < 0.015, `${rig.name} at ${speed}: a planted foot is ${(w[1] - l.ankle).toFixed(3)} off the ground`);
        if (down && p) { worst = Math.max(worst, Math.hypot(w[0] - p[0], w[2] - p[2]) / dt); planted++; }
        assert.ok(w[1] > l.ankle - 0.03, `${rig.name} at ${speed}: a foot is ${(l.ankle - w[1]).toFixed(3)} under the ground`);
        last[i] = down ? w : null;
      });
    }
    assert.ok(planted > 40, `${rig.name} at ${speed}: ${planted}`);
    assert.ok(worst < 0.06 * speed + 0.02, `${rig.name} at ${speed} m/s: a planted foot moves at ${worst.toFixed(3)} m/s`);
  }
});

test("on a slope each foot of a model stands on its own ground, its legs stay joined, and an animal follows the hill", () => {
  const ground = (x: number, z: number) => -0.25 * z + 0.1 * x;
  for (const rig of RIGS) {
    const a = anim(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who();
    for (let i = 0; i < 90; i++) a.pose(c, 1 / 60, { ground }, m, 0);
    for (const l of rig.legs) {
      const p = rig.bones[l.foot!]!.at, w = at(m, l.foot!, p, c), end = at(m, l.lower, p, c), off = w[1] - l.ankle - ground(w[0], w[2]);
      assert.ok(Math.abs(off) < 0.02, `${rig.name}: a foot is ${off.toFixed(3)} off the ground`);
      const gap = Math.hypot(end[0] - w[0], end[1] - w[1], end[2] - w[2]);
      assert.ok(gap < 0.03, `${rig.name}: a shin ends ${gap.toFixed(3)} from its foot`);
    }
    if (rig.legs.length === 4) assert.ok(a.state!.pitch > 0.15, "nose up the hill");
  }
});

test("a model's actions, glances, grazing, falls and changes of pace start and end without a jump", () => {
  for (const rig of RIGS) {
    const a = anim(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who(), look = { x: 3, y: 1.5, z: -3 };
    let prev: Float32Array | null = null, moved = 0, acted = 0;
    const still = new Float32Array(m.length);
    for (let f = 0; f < 700; f++) {
      c.graze = f > 60 && f < 200; c.guard = f > 250 && f < 400;
      if (f === 300) { still.set(m); a.act(); }
      if (f > 420 && f < 450) c.y -= 4 / 60; else if (f === 460) look.x = -3;
      if (f > 500) c.z -= Math.min(5, (f - 500) / 10) / 60;
      a.pose(c, 1 / 60, { look: f > 100 ? look : null }, m, 0);
      assert.ok(m.every(Number.isFinite));
      if (f > 300 && f < 342) for (let i = 0; i < m.length; i++) if (i % 4 !== 3) acted = Math.max(acted, Math.abs(m[i]! - still[i]!));
      if (prev) {
        let d = 0;
        // A leg in a gallop whips round faster than anything else does.
        for (let i = 0; i < m.length; i++) if (i % 4 !== 3) d = Math.max(d, Math.abs(m[i]! - prev[i]!) * (rig.legs.some((l) => [l.upper, l.lower, l.foot].includes(Math.floor(i / 12))) ? 0.8 : 1));
        assert.ok(d < 0.65, `${rig.name}: a bone jumps by ${d.toFixed(2)} in frame ${f}`);
        moved += d;
      }
      prev = m.slice();
    }
    assert.ok(moved > 1);
    if (rig.name !== "sheep") assert.ok(acted > 0.3, `${rig.name}: an act shows (${acted.toFixed(2)})`);
  }
});

test("walking backwards or sideways, near or far, always gives a whole pose", () => {
  const all = [...RIGS, PERSON, GRAZER];
  for (const level of [CHARACTER_LEVELS[0]!, CHARACTER_LEVELS[3]!]) {
    const c = new Crowd(all, 64), list = Array.from({ length: 63 }, (_, i) => who({ id: i, rig: i % all.length, z: -3 - i, yaw: (i % 7) * 0.9 }));
    for (let f = 0; f < 400; f++) {
      for (const m of list) m.z += (((m.id as number) % 5) - 2) * 1.1 / 60;
      for (const m of c.update(list, { x: 0, y: 2, z: 0 }, 1 / 60, level, { ground: (x, z) => 0.2 * x - 0.1 * z, look: view })) {
        const s = (m.animator as any).state;
        assert.ok(s.phase >= 0 && s.phase < 1, `phase ${s.phase}`);
        assert.ok(m.show >= 0 && m.show < c.rows && Number.isInteger(m.show));
      }
      assert.ok(c.palette.every(Number.isFinite), `a pose is not a number in frame ${f}`);
    }
  }
});

test("a grazing model puts its mouth near the grass", () => {
  for (const rig of RIGS.filter((r) => r.legs.length === 4)) {
    const a = anim(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who({ graze: true }), mesh = rigMesh(rig, 8);
    for (let i = 0; i < 400; i++) a.pose(c, 1 / 60, {}, m, 0);
    let low = Infinity;
    for (let f = 0; f < 900; f += 1) {
      a.pose(c, 1 / 60, {}, m, 0);
      if (f % 30) continue;
      for (let i = 0; i < mesh.position.length / 3; i++) if (mesh.skin[i * 4] === rig.head) low = Math.min(low, at(m, rig.head, [...mesh.position.slice(i * 3, i * 3 + 3)], c)[1]);
    }
    assert.ok(low > -0.12 && low < 0.3, `${rig.name}: its mouth gets to ${low.toFixed(2)} m`);
  }
});

test("model meshes: valid joints, outward faces, a far lighter simple model, and the shovel still in hand", () => {
  for (const rig of RIGS) {
    const full = rigMesh(rig, 10), simple = rigMesh(rig, 5, true);
    assert.ok(simple.bodyIndices <= full.bodyIndices * 0.45, `${rig.name}: ${simple.bodyIndices / 3} of ${full.bodyIndices / 3}`);
    for (const m of [full, simple]) {
      const n = m.position.length / 3;
      assert.ok(m.index.every((i) => i < n));
      for (let i = 0; i < n; i++) assert.ok(m.skin[i * 4]! < rig.bones.length && m.skin[i * 4 + 1]! < rig.bones.length && m.skin[i * 4 + 2]! <= 0.5 + 1e-6);
      let v = 0;
      const p = (i: number) => new THREE.Vector3().fromArray(m.position, i * 3);
      for (let i = 0; i < m.bodyIndices; i += 3) v += p(m.index[i]!).dot(p(m.index[i + 1]!).cross(p(m.index[i + 2]!))) / 6;
      assert.ok(v > 0.02, `${rig.name}: volume ${v}`);
      for (let i = 0; i < m.bodyIndices; i++) assert.equal(m.gear[m.index[i]!], 0);
      if (rig.legs.length === 2) assert.ok(m.index.length > m.bodyIndices && m.gear.includes(4));
    }
    if (rig.legs.length === 2) assert.ok(full.skin.some((v, i) => i % 4 === 3 && v === 1), "some of the clothes take the character's own colour");
  }
});

const view = { x: 0, y: 1.8, z: 0, fx: 0, fz: -1 };
const crowdOf = (n: number) => Array.from({ length: n }, (_, i) => who({ id: i, rig: i % RIGS.length, x: 0, z: -(i + 1) * 4 }));

test("a crowd of models: far ones are shown baked poses, nobody is hidden, the target stays in full", () => {
  const list = crowdOf(60);
  list[55]!.protect = true;
  for (const level of CHARACTER_LEVELS) {
    const c = new Crowd(RIGS, 64), wide = c.bones * BONE_FLOATS, baked = c.palette.slice(64 * wide);
    assert.ok(c.rows > 64 && baked.some((v) => v !== 0));
    let shown = 0;
    for (let f = 0; f < 120; f++) {
      for (const m of list) m.z -= (m.id as number) % 3 === 0 ? 1.2 / 60 : 0;
      const order = c.update(list, view, 1 / 60, level);
      assert.equal(order.length, 60, "nobody is hidden");
      for (const m of order) {
        assert.ok(m.show === m.row || (m.show >= 64 && m.show < c.rows));
        if (m.detailed) assert.equal(m.show, m.row, "near ones have a pose of their own");
        // The pose shown belongs to its own rig: joints past that rig's are empty.
        assert.ok(Math.abs(c.palette[m.show * wide]!) + Math.abs(c.palette[m.show * wide + 2]!) > 0);
      }
      shown += c.stats.baked;
    }
    assert.ok(shown > 300, `${level.name}: ${shown} shown baked`);
    const t = c.members.get(55)!;
    assert.ok(t.detailed && t.every === 1 && t.show === t.row, level.name);
    assert.deepEqual(c.palette.slice(64 * wide), baked, "baked poses never change");
  }
});

test("the baked pose is the pose: a far model looks the same either way", () => {
  for (const rig of RIGS) for (const speed of [0, 1.3]) {
    const a = anim(rig), c = who(), J = rig.bones.length * BONE_FLOATS, m = new Float32Array(J), clips = (a as any).m.clips;
    let row = -1, worst = 0, seen = 0;
    for (let f = 0; f < 200; f++) {
      c.z -= speed / 60;
      row = a.glance(c, 1 / 60, 0);
      if (f < 120 || row < 0) continue;
      a.pose(c, 0, {}, m, 0);
      seen++;
      for (let i = 0; i < J; i++) if (i % 4 !== 3) worst = Math.max(worst, Math.abs(m[i]! - rig.baked!.data[row * J + i]!));
    }
    assert.ok(seen > 60, `${rig.name} at ${speed}: ${seen}`);
    // Half a frame of the quickest joint at most.
    assert.ok(worst < 0.45, `${rig.name} at ${speed}: ${worst.toFixed(2)}`);
    assert.ok(clips.size >= 4);
  }
});

test("a missing or broken model: the procedural rig of the same kind stands in, with the reason", () => {
  const good = file("stag"), cut = good.slice(0, 5000), noise = new Uint8Array(4000).fill(7);
  for (const [bytes, reason] of [[null, /missing/], [new Uint8Array(0), /missing/], [cut, /cut short/], [noise, /not a \.glb/]] as const) {
    const r = characterRig("stag", bytes);
    assert.equal(r.rig, GRAZER); assert.equal(r.model, false); assert.match(r.reason, reason); assert.match(r.reason, /^stag: .*grazer stands in/);
  }
  assert.equal(characterRig("farmer", null).rig, PERSON);
  assert.match(characterRig("farmer", null, CHARACTER_MODELS.farmer, "it answered 404").reason, /404/);
  assert.match(characterRig("unicorn", good).reason, /no description/);
  // A sound file that is not what its description says.
  assert.match(characterRig("farmer", good).reason, /has no joint "UpperLegL"/);
  // Damage anywhere in the data never gets past the reader as a bad number or a bad index.
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const b = file("sheep"), view8 = b;
    let r = seed * 7919;
    for (let k = 0; k < 400; k++) { r = (r * 48271) % 2147483647; view8[20 + (r % (b.length - 20))] = r & 255; }
    const got = characterRig("sheep", b);
    if (got.model) { const m = rigMesh(got.rig, 8); assert.ok(m.index.every((i) => i < m.position.length / 3) && m.position.every(Number.isFinite)); } else assert.equal(got.rig, GRAZER);
  }
  assert.ok(characterRig("stag", good).model);
});

test("the reader says what is wrong with a file", () => {
  const glb = (json: unknown, bin = new Uint8Array(16)) => {
    const t = Buffer.from(JSON.stringify(json)), j = Buffer.concat([t, Buffer.alloc((4 - (t.length % 4)) % 4, 32)]), h = Buffer.alloc(20), m = Buffer.alloc(8);
    h.write("glTF"); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + j.length + bin.length, 8); h.writeUInt32LE(j.length, 12); h.write("JSON", 16); m.writeUInt32LE(bin.length); m.write("BIN\0", 4);
    return new Uint8Array(Buffer.concat([h, j, m, bin]));
  };
  assert.throws(() => readGlb(glb({ nodes: [] })), /no skeleton/);
  assert.throws(() => readGlb(glb({ extensionsRequired: ["KHR_draco_mesh_compression"] })), /KHR_draco/);
  assert.throws(() => readGlb(glb({ nodes: [{ children: [1] }, { children: [0] }], skins: [{ joints: [0] }] })), /loop|tree/);
  assert.throws(() => readGlb(glb({ nodes: [{}], skins: [{ joints: [0], inverseBindMatrices: 0 }], accessors: [{ type: "MAT4", componentType: 5126, count: 1, bufferView: 0 }], bufferViews: [{ buffer: 0, byteLength: 64 }] })), /past the end/);
});

test("a view mixes models and stand-ins, draws each rig once, and sends only the rows that changed", () => {
  const scene = new THREE.Scene(), rigs = ["farmer", "sheep", "stag"].map((n) => characterRig(n, n === "stag" ? null : file(n)).rig);
  const sent = new Map<any, any>(), properties = { get: (k: any) => sent.get(k) ?? {} };
  const v = new CharacterView({ THREE, backend: "webgl2", renderer: { properties } } as any, { scene } as any, rigs, { capacity: 32 });
  v.setLevel(CHARACTER_LEVELS[3]!);
  const list = Array.from({ length: 30 }, (_, i) => who({ id: i, rig: i % 3, z: -(i + 1) * 3 }));
  const t = (v as any).texture, wide = v.crowd.bones * 12;
  v.update(list, view, 1 / 60);
  assert.equal(t.updateRanges.length, 0, "the first upload is everything, baked poses too");
  assert.equal(t.image.height, v.crowd.rows);
  // What the GPU holds, kept as three does it: the listed rows, or all of it when none are listed.
  const gpu = new Float32Array(t.image.data.length);
  const draw = () => {
    if (!t.updateRanges.length) gpu.set(t.image.data);
    for (const r of t.updateRanges) { assert.ok(r.count === wide && r.start % wide === 0 && r.start / wide < 32); gpu.set(t.image.data.subarray(r.start, r.start + r.count), r.start); }
    assert.ok(t.updateRanges.length <= 32);
    t.clearUpdateRanges();
    sent.set(t, { __webglTexture: {} });
  };
  draw();
  // However many updates pass between two draws, every character's row arrives.
  for (const skip of [1, 2, 90, 1]) {
    for (let i = 0; i < skip; i++) { for (const m of list) m.z -= 0.02; v.update(list, view, 1 / 60); }
    draw();
    assert.deepEqual(gpu, t.image.data, `after ${skip} updates`);
  }
  sent.clear();
  for (const m of list) m.z -= 0.02;
  v.update(list, view, 1 / 60); v.update(list, view, 1 / 60);
  assert.equal(t.updateRanges.length, 0, "a new graphics context gets everything again");
  assert.equal(v.stats.instances, 30);
  assert.ok(v.stats.draws <= 6 && v.stats.bytes > 0 && v.stats.bytes < 32 * wide * 4);
  // The plain fallback still draws everyone.
  const plain = new CharacterView({ THREE, backend: "webgpu", renderer: {} } as any, { scene } as any, rigs, { capacity: 32 });
  plain.setLevel(CHARACTER_LEVELS[0]!); plain.update(list, view, 1 / 60);
  assert.equal(plain.stats.instances, 30); assert.match(plain.reason, /WebGPU/);
});
