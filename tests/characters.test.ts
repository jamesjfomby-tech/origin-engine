import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { Animator, BONE_FLOATS, Crowd, footAt, gaitAt, legLength, solveLeg, type CharacterInput } from "../packages/animation/src/characters.ts";
import { GRAZER, PERSON, rigMesh, type Rig } from "../packages/animation/src/rigs.ts";
import { CharacterView } from "../packages/renderer/src/characters.ts";
import { CHARACTER_LEVELS, VisualQuality } from "../packages/renderer/src/visual.ts";

const RIGS = [PERSON, GRAZER];
const who = (o: Partial<CharacterInput> = {}): CharacterInput => ({ id: 1, rig: 0, x: 0, y: 0, z: 0, yaw: 0, color: [1, 1, 1], ...o });

/** A point fixed to a bone, in the world. */
function at(rig: Rig, m: Float32Array, bone: number, p: [number, number, number], c: CharacterInput): [number, number, number] {
  const o = bone * BONE_FLOATS, r = (k: number) => m[o + k]! * p[0] + m[o + k + 1]! * p[1] + m[o + k + 2]! * p[2] + m[o + k + 3]!;
  const x = r(0), y = r(4), z = r(8);
  void rig;
  return [c.x + x * Math.cos(c.yaw) + z * Math.sin(c.yaw), c.y + y, c.z - x * Math.sin(c.yaw) + z * Math.cos(c.yaw)];
}
const ankle = (rig: Rig, i: number): [number, [number, number, number]] => {
  const l = rig.legs[i]!, hip = rig.bones[l.upper]!.at;
  return [l.lower, [hip[0], l.ankle, hip[2]]];
};

test("a planted foot does not slide, at any speed, for people and animals", () => {
  for (const rig of RIGS) for (const speed of [0.5, 1.4, 2.5, 4.5, 6]) {
    const a = new Animator(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who({ yaw: 0.7 });
    const dt = 1 / 60;
    let worst = 0, planted = 0, lifted = 0;
    const last: ([number, number, number] | null)[] = rig.legs.map(() => null);
    for (let f = 0; f < 360; f++) {
      c.x += -Math.sin(c.yaw) * speed * dt;
      c.z += -Math.cos(c.yaw) * speed * dt;
      a.pose(c, dt, {}, m, 0);
      if (f < 120) continue;
      rig.legs.forEach((_, i) => {
        const [b, p] = ankle(rig, i), w = at(rig, m, b, p, c), l = last[i];
        // On the ground by the gait's own clock (a foot just lifting is low but already moving).
        const g = gaitAt(rig, a.state!.speed), l0 = rig.legs[i]!, ph = a.state!.phase + l0.walk + (l0.run - l0.walk) * a.state!.trot, q = ph - Math.floor(ph);
        const down = q > 0.01 && q < g.duty - 0.01;
        if (down) assert.ok(Math.abs(w[1] - l0.ankle) < 0.012, `a planted foot is ${(w[1] - l0.ankle).toFixed(3)} off the ground`);
        if (down && l) { worst = Math.max(worst, Math.hypot(w[0] - l[0], w[2] - l[2]) / dt); planted++; }
        if (!down) lifted++;
        assert.ok(w[1] > -0.02, `${rig.name} at ${speed}: a foot is ${w[1].toFixed(3)} under the ground`);
        last[i] = down ? w : null;
      });
    }
    assert.ok(planted > 100 && lifted > 100, `${rig.name} at ${speed}: ${planted} planted, ${lifted} lifted`);
    assert.ok(worst < 0.06 * speed + 0.02, `${rig.name} at ${speed} m/s: a planted foot moves at ${worst.toFixed(3)} m/s`);
  }
});

test("the gait is continuous from standing to running and stays inside the legs' reach", () => {
  for (const rig of RIGS) {
    assert.equal(gaitAt(rig, 0).stride, 0);
    assert.equal(gaitAt(rig, 0).lift, 0, "no marching on the spot");
    let prev = gaitAt(rig, 0);
    for (let v = 0.02; v < 12; v += 0.02) {
      const g = gaitAt(rig, v);
      for (const k of ["stride", "duty", "lift", "crouch", "run"] as const) assert.ok(Math.abs(g[k] - prev[k]) < 0.04, `${rig.name} ${k} jumps at ${v.toFixed(2)}`);
      const [a, b] = legLength(rig, rig.legs[0]!);
      assert.ok(Math.hypot((g.duty * g.stride) / 2, a + b - g.crouch) <= a + b + 1e-9, "a foot can reach both ends of its step");
      prev = g;
    }
    const g = gaitAt(rig, 1.4);
    let last = footAt(g, 0);
    for (let p = 0; p <= 1.0001; p += 0.002) {
      const f = footAt(g, p);
      assert.ok(Math.hypot(f[0] - last[0], f[1] - last[1]) < 0.02, "the foot's path has no jump");
      last = [f[0], f[1]];
    }
  }
});

test("the leg solver reaches what it can and never returns nonsense for what it cannot", () => {
  for (const bend of [1, -1] as const) for (const [ahead, below] of [[0, 0.8], [0.3, 0.7], [-0.3, 0.6], [2, 2], [0, 0]] as const) {
    const [h, k] = solveLeg(0.44, 0.41, ahead, below, bend);
    assert.ok(Number.isFinite(h) && Number.isFinite(k) && k * bend <= 0, "knees bend their own way");
    const x = 0.44 * Math.sin(h) + 0.41 * Math.sin(h + k), y = 0.44 * Math.cos(h) + 0.41 * Math.cos(h + k);
    if (Math.hypot(ahead, below) < 0.84 && below > 0.1) assert.ok(Math.hypot(x - ahead, y - below) < 1e-9);
  }
});

test("on a slope each foot stands on its own ground, and an animal's body follows the hill", () => {
  const ground = (x: number, z: number) => -0.3 * z + 0.1 * x;
  for (const rig of RIGS) {
    const a = new Animator(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who();
    for (let i = 0; i < 90; i++) a.pose(c, 1 / 60, { ground }, m, 0);
    rig.legs.forEach((l, i) => {
      const [b, p] = ankle(rig, i), w = at(rig, m, b, p, c);
      assert.ok(Math.abs(w[1] - l.ankle - ground(w[0], w[2])) < 0.02, `${rig.name} foot ${i} is ${(w[1] - l.ankle - ground(w[0], w[2])).toFixed(3)} off the ground`);
    });
    if (rig === GRAZER) assert.ok(a.state!.pitch > 0.2, "nose up the hill");
  }
});

test("actions, glances, grazing and falls start and end without a jump", () => {
  for (const rig of RIGS) {
    const a = new Animator(rig), m = new Float32Array(rig.bones.length * BONE_FLOATS), c = who();
    let prev: Float32Array | null = null, moved = 0;
    const look = { x: 3, y: 1.5, z: -3 };
    for (let f = 0; f < 600; f++) {
      c.graze = f > 60 && f < 200;
      c.guard = f > 250 && f < 400;
      if (f === 300) a.act();
      if (f > 420 && f < 450) c.y -= 4 / 60; else if (f === 460) look.x = -3;
      if (f > 500) c.z -= Math.min(3, (f - 500) / 6) / 60;
      a.pose(c, 1 / 60, { look: f > 100 ? look : null }, m, 0);
      if (prev) {
        // Compare rotations only: the body's height follows the fall.
        let d = 0;
        for (let i = 0; i < m.length; i++) if (i % 4 !== 3) d = Math.max(d, Math.abs(m[i]! - prev[i]!));
        assert.ok(d < 0.5, `${rig.name}: a bone jumps by ${d.toFixed(2)} in frame ${f}`);
        moved += d;
      }
      assert.ok(m.every(Number.isFinite));
      prev = m.slice();
    }
    assert.ok(moved > 1);
  }
  const a = new Animator(PERSON), m = new Float32Array(13 * BONE_FLOATS), c = who();
  a.pose(c, 1 / 60, {}, m, 0);
  c.x = 900;
  a.pose(c, 1 / 60, {}, m, 0);
  assert.equal(a.state!.speed, 0, "a teleport is not a sprint");
});

test("rig meshes: outward normals, valid bones, and a simple model with far fewer triangles", () => {
  for (const rig of RIGS) {
    rig.bones.forEach((b, i) => assert.ok(b.parent < i, "parents come first"));
    const full = rigMesh(rig, 10), simple = rigMesh(rig, 5, true);
    assert.ok(simple.index.length < full.index.length * 0.4, `${simple.index.length / 3} of ${full.index.length / 3}`);
    for (const m of [full, simple]) {
      const n = m.position.length / 3;
      assert.ok(m.index.every((i) => i < n) && m.bodyIndices < m.index.length && m.bodyIndices > 0);
      for (let i = 0; i < n; i++) {
        assert.ok(m.skin[i * 4]! < rig.bones.length && m.skin[i * 4 + 1]! < rig.bones.length && m.skin[i * 4 + 2]! <= 1);
        assert.ok(Math.abs(Math.hypot(m.normal[i * 3]!, m.normal[i * 3 + 1]!, m.normal[i * 3 + 2]!) - 1) < 1e-3);
      }
      // Closed surfaces wound outward have positive volume.
      let v = 0;
      const p = (i: number) => new THREE.Vector3().fromArray(m.position, i * 3);
      for (let i = 0; i < m.index.length; i += 3) v += p(m.index[i]!).dot(p(m.index[i + 1]!).cross(p(m.index[i + 2]!))) / 6;
      assert.ok(v > 0.02 && v < 0.6, `${rig.name} volume ${v}`);
      for (let i = 0; i < m.bodyIndices; i++) assert.equal(m.gear[m.index[i]!], 0);
    }
  }
});

const crowdOf = (n: number, spread = 4) => Array.from({ length: n }, (_, i) => who({ id: i, rig: i % 2, x: 0, z: -(i + 1) * spread }));
const view = { x: 0, y: 1.8, z: 0, fx: 0, fz: -1 };

test("the crowd spends poses where they are seen, hides nobody, and never demotes the target", () => {
  const list = crowdOf(60);
  list[55]!.protect = true;
  let last = Infinity;
  for (const level of CHARACTER_LEVELS) {
    const c = new Crowd(RIGS, 64);
    c.update(list, view, 1 / 60, level);
    assert.equal(c.stats.posed, 60, "everyone has a pose from the first frame");
    let posed = 0;
    for (let f = 0; f < 64; f++) {
      const order = c.update(list, view, 1 / 60, level);
      assert.equal(order.length, 60, "nobody is hidden");
      posed += c.stats.posed;
    }
    const target = c.members.get(55)!;
    assert.ok(target.detailed && target.every === 1, level.name);
    assert.ok(posed < last, `${level.name}: ${posed} poses`);
    assert.ok(c.stats.detailed <= level.maxNear + 1);
    last = posed;
    for (const m of c.members.values()) assert.ok(m.owed < 8.5 / 60, "each waits at most 8 frames");
    // Behind the camera: not posed, still there.
    const back = c.update(list, { ...view, fz: 1 }, 1 / 60, level);
    assert.equal(back.length, 60);
    assert.ok(c.stats.outOfView > 50);
    assert.ok(target.posed && target.owed === 0);
  }
});

test("a body turns the short way round, over a few frames, and gets there", () => {
  const c = new Crowd(RIGS, 4), a = who({ yaw: 3 });
  c.update([a], view, 1 / 60, CHARACTER_LEVELS[0]!);
  a.yaw = -3;
  let prev = 3;
  for (let i = 0; i < 60; i++) {
    const m = c.update([a], view, 1 / 60, CHARACTER_LEVELS[0]!)[0]!;
    assert.ok(m.face >= prev && m.face - prev <= 9 / 60 + 1e-9);
    prev = m.face;
  }
  assert.ok(Math.abs(prev - (2 * Math.PI - 3)) < 0.01);
});

test("a full or broken crowd: refusals are counted, rows are reused, bad numbers never reach the GPU", () => {
  const c = new Crowd(RIGS, 4), level = CHARACTER_LEVELS[0]!;
  assert.equal(c.update(crowdOf(6), view, 1 / 60, level).length, 4);
  assert.equal(c.stats.refused, 2);
  assert.equal(c.update(crowdOf(6).slice(3), view, 1 / 60, level).length, 3, "places free up at once");
  assert.equal(c.stats.refused, 0);
  const bad = [who({ id: 3, x: NaN }), who({ id: 4, rig: 9 }), who({ id: 5 })];
  assert.equal(c.update(bad, view, 1 / 60, level).length, 1);
  assert.equal(c.stats.refused, 2);
  assert.ok(c.palette.every(Number.isFinite));
  assert.equal(new Set([...c.members.values()].map((m) => m.row)).size, c.members.size);
  for (let i = 0; i < 50; i++) c.update(crowdOf(4).map((m) => ({ ...m, id: `${i}-${m.id}` })), view, 1 / 60, level);
  assert.equal(c.members.size, 4);
  assert.throws(() => new Crowd([], 4), /at least one rig/);
});

function make(backend: string, props?: Map<any, any>) {
  const scene = new THREE.Scene();
  const renderer = { properties: props && { get: (m: any) => props.get(m) } };
  return { scene, v: new CharacterView({ THREE, backend, renderer } as any, { scene } as any, RIGS, { capacity: 64, casts: true }) };
}

test("draws do not grow with the crowd; instances carry place, row, gear and colour", () => {
  const { v, scene } = make("webgl2");
  v.update(crowdOf(4), view, 1 / 60);
  assert.equal(v.stats.instances, 0, "nothing before a level is set");
  v.setLevel(CHARACTER_LEVELS[0]!);
  v.warm(true);
  for (const m of v.group.children) assert.equal(m.count, 1, "compiled on the loading screen");
  v.warm(false);
  v.update([], view, 1 / 60);
  for (const m of v.group.children) assert.equal(m.count, 0);
  const list = crowdOf(60);
  list[0] = who({ id: 0, x: 2, y: 3, z: -4, gear: 5, color: [0.1, 0.2, 0.3], scale: 2 });
  v.update(list, view, 1 / 60);
  assert.equal(v.stats.draws, 4);
  assert.equal(v.group.children.reduce((n: number, m: any) => n + m.count, 0), 60);
  const person = v.group.getObjectByName("person"), g = person.geometry.attributes;
  const i = [...Array(person.count).keys()].find((k) => Math.abs(g.aOwn.array[k * 3] - 0.1) < 1e-6)!;
  assert.equal(g.aWho.array[i * 2 + 1], 5);
  assert.deepEqual([...person.instanceMatrix.array.slice(i * 16 + 12, i * 16 + 15)], [2, 3, -4]);
  // Someone the camera stands inside is the one exception, and it is counted.
  v.update([...list.slice(1), who({ id: 0, x: 0.3, z: -0.3 })], view, 1 / 60);
  assert.deepEqual([v.stats.instances, v.stats.inside], [59, 1]);
  v.update([...list.slice(1), who({ id: 0, x: 0.3, y: -3, z: -0.3 })], view, 1 / 60);
  assert.equal(v.stats.inside, 0, "someone in a pit below is drawn");
  assert.ok(person.customDepthMaterial, "the shadow has the same pose");
  for (const [m, lib] of [[person.material, "lambert"], [person.customDepthMaterial, "depth"]] as const) {
    const s = { uniforms: {} as any, vertexShader: (THREE.ShaderLib as any)[lib].vertexShader, fragmentShader: "" };
    m.onBeforeCompile(s, null);
    assert.match(s.vertexShader, /vec4\(position, 1\.0\) \* pose\(\)/);
    assert.ok(s.uniforms.tBones.value.isDataTexture);
    if (lib === "lambert") assert.match(s.vertexShader, /objectNormal = vec4\(normal, 0\.0\) \* pose\(\)/);
    if (lib === "lambert") assert.match(s.vertexShader, /aOwn, aSkin\.w/);
  }
  v.dispose();
  assert.equal(scene.children.length, 0);
});

test("fallbacks: WebGPU and a shader that does not compile draw everyone at rest, with the reason", () => {
  const props = new Map<any, any>();
  const gpu = make("webgpu").v, bad = make("webgl2", props).v;
  assert.match(gpu.reason, /WebGPU/);
  bad.setLevel(CHARACTER_LEVELS[0]!);
  bad.update(crowdOf(10), view, 1 / 60);
  assert.equal(bad.mode, "skinned");
  props.set(bad.group.children[0].material, { currentProgram: { diagnostics: { runnable: false, vertexShader: { log: "ERROR: 0:3: nope" } } } });
  bad.update(crowdOf(10), view, 1 / 60);
  assert.match(bad.reason, /did not compile: ERROR: 0:3: nope/);
  for (const v of [gpu, bad]) {
    v.setLevel(CHARACTER_LEVELS[2]!);
    v.update(crowdOf(10), view, 1 / 60);
    assert.equal(v.mode, "plain");
    assert.equal(v.group.children.reduce((n: number, m: any) => n + m.count, 0), 10);
    for (const m of v.group.children) assert.ok(!Object.hasOwn(m.material, "onBeforeCompile") && m.geometry.drawRange.count < m.geometry.index.count);
  }
});

test("the governor scales characters like every other effect, and a pin holds them", () => {
  const vq = new VisualQuality([{ id: "characters", label: "Characters", levels: CHARACTER_LEVELS, byGovernor: [0, 1, 2, 3, 3] }], 0);
  vq.follow(4, 1, "over budget", "cut");
  assert.equal(vq.level("characters"), 3);
  vq.pin("characters", 0, 2);
  vq.follow(2, 3, "recovering");
  assert.equal(vq.level("characters"), 0);
  vq.reset(4);
  assert.equal(vq.level("characters"), 2);
});
