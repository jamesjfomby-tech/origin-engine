/**
 * Characters from model files (slice 47): a skinned glTF becomes a Rig like any other.
 *
 *  - modelRig() reads the file and its clips, finds when each foot is on the ground in the walk and
 *    the run, and straightens those stretches, so a planted foot moves back exactly as fast as the
 *    body moves forward. The clips then play by distance covered, not by the clock.
 *  - Near characters blend clips and solve each leg to the ground under it. Far ones are shown one
 *    of the poses baked into the crowd's bone texture when the rig is made, at no cost per frame.
 *  - A clip the file does not have is made from the engine's own gait (walk, run) or from the idle
 *    clip (graze, guard, dig, strike).
 *  - characterRig() never throws: a missing or broken file gives the procedural rig of the same
 *    kind, with the reason.
 *
 * A game's own model needs a ModelSpec that names its joints; docs/tutorials/character-models.md says how.
 */
import { Animator, BONE_FLOATS, footAt, gaitAt, type CharacterInput, type Gait, type MotionState, type PoseContext } from "./characters.ts";
import { readGlb, type GltfCharacter, type GltfMesh } from "./gltf.ts";
import { GRAZER, PERSON, rigMesh, type Rig, type RigMesh } from "./rigs.ts";

export type ClipName = "idle" | "walk" | "run" | "graze" | "guard" | "strike" | "dig";

export interface ModelLeg {
  /** Joints: the one that swings the leg, the one below the bend, and the foot. */
  upper: string;
  lower: string;
  foot: string;
  /** Where in the cycle it lands, walking and running, when the gait is made by the engine. */
  walk: number;
  run: number;
}

export interface ModelSpec {
  kind: string;
  /** The procedural rig that stands in, with the same gear numbers. */
  fallback: Rig;
  legs: ModelLeg[];
  head: string;
  neck?: string;
  /** Joint from which the upper body follows an arm's action while the legs walk on. */
  upperBody?: string;
  /** Clip names in the file, when they are not the engine's. */
  clips?: Partial<Record<ClipName, string>>;
  /** Parts of the fallback rig the model can still wear: gear number, its bone there, the joint here and how far from it, m. */
  wears?: { gear: number; from: number; joint: string; offset?: [number, number, number] }[];
  /** How far the neck and head bend down to graze, radians, when there is no clip for it. */
  grazeBend?: [number, number];
  /** Seconds one dig or strike takes. */
  actTime?: number;
}

interface Clip {
  name: ClipName;
  /** Intervals; there is one frame more, equal to the first when it loops. */
  n: number;
  seconds: number;
  q: Float32Array;
  p: Float32Array;
  /** Ground one cycle covers, m (walk and run only). */
  stride: number;
  /** Per leg: part of the cycle on the ground, as [from, length]. */
  stance: [number, number][];
}

const FPS = 24;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (t: number) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };
type Q = ArrayLike<number>;
type Out = Float32Array | Float64Array | number[];
const qmul = (a: Q, i: number, b: Q, j: number, out: Out, o: number) => {
  const ax = a[i]!, ay = a[i + 1]!, az = a[i + 2]!, aw = a[i + 3]!, bx = b[j]!, by = b[j + 1]!, bz = b[j + 2]!, bw = b[j + 3]!;
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
};
const qrot = (q: Q, i: number, x: number, y: number, z: number, out: Out, o: number) => {
  const qx = q[i]!, qy = q[i + 1]!, qz = q[i + 2]!, qw = q[i + 3]!;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[o] = x + qw * tx + qy * tz - qz * ty;
  out[o + 1] = y + qw * ty + qz * tx - qx * tz;
  out[o + 2] = z + qw * tz + qx * ty - qy * tx;
};
// The same two for posing, which only ever sees one kind of array: the compiler makes them several
// times faster than ones that are also used while a file is read.
type F64 = Float64Array;
const mul = (a: F64, i: number, b: F64, j: number, out: F64, o: number) => {
  const ax = a[i]!, ay = a[i + 1]!, az = a[i + 2]!, aw = a[i + 3]!, bx = b[j]!, by = b[j + 1]!, bz = b[j + 2]!, bw = b[j + 3]!;
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
};
const rot = (q: F64, i: number, x: number, y: number, z: number, out: F64, o: number) => {
  const qx = q[i]!, qy = q[i + 1]!, qz = q[i + 2]!, qw = q[i + 3]!;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[o] = x + qw * tx + qy * tz - qz * ty;
  out[o + 1] = y + qw * ty + qz * tx - qx * tz;
  out[o + 2] = z + qw * tz + qx * ty - qy * tx;
};
/** Shortest turn that takes direction FROM to direction ONTO. They are passed in arrays: as arguments each number would be allocated. */
const FROM = new Float64Array(3), ONTO = new Float64Array(3);
const arc = (out: F64) => {
  const ax = FROM[0]!, ay = FROM[1]!, az = FROM[2]!, bx = ONTO[0]!, by = ONTO[1]!, bz = ONTO[2]!;
  const w = Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz)) + ax * bx + ay * by + az * bz;
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = Math.sqrt(x * x + y * y + z * z + w * w);
  if (l < 1e-9) { out[0] = out[1] = out[2] = 0; out[3] = 1; return; }
  out[0] = x / l; out[1] = y / l; out[2] = z / l; out[3] = w / l;
};

/** A model read once and shared by every character that uses it. */
class Model {
  readonly parents: number[];
  readonly clips = new Map<ClipName, Clip>();
  readonly legs: { upper: number; lower: number; foot: number; /** Joints that turn with the leg above the bend, then below it, then those that go with the foot. */ above: number[]; below: number[]; under: number[] }[];
  /** Skin matrix = pose × this, 3×4 by rows. */
  readonly bind: Float32Array;
  readonly upper: Uint8Array;
  readonly footJoints: Uint8Array;
  readonly rest: Float32Array;
  readonly neck: number;
  readonly head: number;
  readonly turnsNeck: number[];
  readonly turnsHead: number[];
  readonly quadruped: boolean;
  readonly count: number;
  readonly spec: ModelSpec;
  /** Where each shin ends, in its own joint's frame. */
  shin: number[][] = [];
  /** Rows of the baked poses, by clip. */
  readonly baked = new Map<ClipName, { row: number; rows: number }>();

  constructor(g: GltfCharacter, spec: ModelSpec, rig: Rig) {
    this.spec = spec;
    const J = g.joints.length;
    this.count = J;
    const name = (n: string) => { const i = g.joints.findIndex((k) => g.nodes[k]!.name === n); if (i < 0) throw new Error(`it has no joint "${n}"`); return i; };
    const of = new Map(g.joints.map((n, i) => [n, i] as const));
    this.parents = g.joints.map((n) => { for (let q = g.nodes[n]!.parent; q >= 0; q = g.nodes[q]!.parent) { const i = of.get(q); if (i !== undefined) return i; } return -1; });
    this.parents.forEach((p, i) => { if (p >= i) throw new Error("its joints are not listed parents first; tools/models/prepare.ts orders them"); });
    for (const n of g.nodes) if (n.scale.some((s) => Math.abs(s - 1) > 1e-3)) throw new Error("a joint is scaled; tools/models/prepare.ts works that into the mesh");
    const under = (root: number) => this.parents.map((_, i) => i).filter((i) => { for (let q = i; q >= 0; q = this.parents[q]!) if (q === root) return true; return false; });
    this.legs = spec.legs.map((l) => {
      const upper = name(l.upper), lower = name(l.lower), foot = name(l.foot), f = new Set(under(foot)), low = new Set(under(lower));
      if (!under(upper).includes(lower)) throw new Error(`joint "${l.lower}" does not hang on "${l.upper}"`);
      return { upper, lower, foot, above: under(upper).filter((i) => !low.has(i) && !f.has(i)), below: [...low].filter((i) => !f.has(i)), under: [...f] };
    });
    this.footJoints = new Uint8Array(J);
    for (const l of this.legs) for (const i of l.under) this.footJoints[i] = 1;
    this.head = name(spec.head);
    this.neck = spec.neck === undefined ? -1 : name(spec.neck);
    this.turnsHead = under(this.head);
    this.turnsNeck = this.neck < 0 ? [] : under(this.neck);
    this.upper = new Uint8Array(J);
    if (spec.upperBody !== undefined) for (const i of under(name(spec.upperBody))) this.upper[i] = 1;
    this.quadruped = spec.legs.length >= 4;

    // The file faces +z; the engine faces -z. Half a turn about y, once, here.
    this.bind = new Float32Array(J * 12);
    for (let j = 0; j < J; j++) for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) this.bind[j * 12 + r * 4 + c] = g.inverseBind[j * 16 + c * 4 + r]! * (c === 0 || c === 2 ? -1 : 1);

    const local = (clip: GltfCharacter["clips"][number] | null, t: number, q: Float32Array, p: Float32Array, f: number) => {
      const T = g.nodes.map((n) => n.translation.slice()), R = g.nodes.map((n) => n.rotation.slice());
      for (const c of clip?.channels ?? []) {
        let k = 0;
        while (k < c.times.length - 2 && c.times[k + 1]! <= t) k++;
        const a = c.times[k]!, b = c.times[Math.min(k + 1, c.times.length - 1)]!, u = b > a ? (c.step ? (t >= b ? 1 : 0) : clamp((t - a) / (b - a), 0, 1)) : 0, w = c.path === "rotation" ? 4 : 3, l = Math.min(k + 1, c.times.length - 1);
        let sign = 1;
        if (w === 4) { let d = 0; for (let i = 0; i < 4; i++) d += c.values[k * 4 + i]! * c.values[l * 4 + i]!; if (d < 0) sign = -1; }
        const to = w === 4 ? R[c.node]! : T[c.node]!;
        for (let i = 0; i < w; i++) to[i] = c.values[k * w + i]! * (1 - u) + c.values[l * w + i]! * sign * u;
        if (w === 4) { const n = Math.hypot(...to) || 1; for (let i = 0; i < 4; i++) to[i] = to[i]! / n; }
      }
      for (let j = 0; j < J; j++) {
        // Up to the parent joint, through any plain nodes between.
        let q0 = R[g.joints[j]!]!.slice(), p0 = T[g.joints[j]!]!.slice();
        const stop = this.parents[j]! < 0 ? -1 : g.joints[this.parents[j]!]!;
        for (let n = g.nodes[g.joints[j]!]!.parent; n >= 0 && n !== stop; n = g.nodes[n]!.parent) {
          const np: number[] = [], nq: number[] = [];
          qrot(R[n]!, 0, p0[0]!, p0[1]!, p0[2]!, np, 0); qmul(R[n]!, 0, q0, 0, nq, 0);
          p0 = np.map((v, i) => v + T[n]![i]!); q0 = nq;
        }
        if (stop < 0) { const nq: number[] = []; qmul([0, 1, 0, 0], 0, q0, 0, nq, 0); q0 = nq; p0 = [-p0[0]!, p0[1]!, -p0[2]!]; }
        const o = (f * J + j) * 4;
        // The same sign as the frame before, so neighbours can be mixed.
        let d = 0;
        if (f > 0) for (let i = 0; i < 4; i++) d += q0[i]! * q[o - J * 4 + i]!;
        for (let i = 0; i < 4; i++) q[o + i] = d < 0 ? -q0[i]! : q0[i]!;
        for (let i = 0; i < 3; i++) p[(f * J + j) * 3 + i] = p0[i]!;
      }
    };
    const restQ = new Float32Array(J * 4), restP = new Float32Array(J * 3), G = { q: new Float64Array(J * 4), p: new Float64Array(J * 3) };
    local(null, 0, restQ, restP, 0);
    this.frame(restQ, restP, G);
    this.rest = new Float32Array(G.p);
    const take = (title: ClipName): Clip | null => {
      const want = spec.clips?.[title] ?? title, clip = g.clips.find((c) => c.name === want || c.name.endsWith(`|${want}`));
      if (!clip || !(clip.duration > 0)) return null;
      const n = Math.max(2, Math.round(clip.duration * FPS)), q = new Float32Array((n + 1) * J * 4), p = new Float32Array((n + 1) * J * 3);
      for (let f = 0; f <= n; f++) local(clip, (f / n) * clip.duration, q, p, f);
      return { name: title, n, seconds: clip.duration, q, p, stride: 0, stance: [] };
    };
    const idle = take("idle") ?? { name: "idle" as const, n: 2, seconds: 2, q: repeat(restQ, 3), p: repeat(restP, 3), stride: 0, stance: [] };
    this.clips.set("idle", idle);
    for (const t of ["graze", "guard", "strike", "dig"] as const) { const c = take(t); if (c) this.clips.set(t, c); }
    if (!this.clips.has("graze") && spec.grazeBend) this.clips.set("graze", this.bent(idle, spec.grazeBend));

    // ---- what the engine's own gait needs to know of these legs ----
    const R = this.rest, dist = (a: number, b: number) => Math.hypot(R[a * 3]! - R[b * 3]!, R[a * 3 + 1]! - R[b * 3 + 1]!, R[a * 3 + 2]! - R[b * 3 + 2]!);
    rig.bones = g.joints.map((n, i) => ({ name: g.nodes[n]!.name, parent: this.parents[i]!, at: [R[i * 3]!, R[i * 3 + 1]!, R[i * 3 + 2]!] }));
    rig.legs = this.legs.map((l, i) => ({
      upper: l.upper, lower: l.lower, foot: l.foot, ankle: R[l.foot * 3 + 1]!, bend: 1, walk: spec.legs[i]!.walk, run: spec.legs[i]!.run,
      length: [dist(l.upper, l.lower), dist(l.lower, l.foot)],
    }));
    rig.head = this.head;
    for (const t of ["walk", "run"] as const) {
      const c = take(t);
      if (c) { this.plant(c); this.clips.set(t, c); } else this.clips.set(t, this.stepped(t, idle, rig));
    }
    const w = this.clips.get("walk")!, r = this.clips.get("run")!;
    // Change from one to the other where their steps are equally far from their own pace.
    rig.runAt = Math.sqrt((w.stride / w.seconds) * (r.stride / r.seconds));
  }

  /** Joint poses in the character's space from ones relative to their parents. */
  globals(q: F64, p: F64, G: { q: F64; p: F64 }): void {
    const J = this.count, gq = G.q, gp = G.p;
    for (let j = 0; j < J; j++) {
      const a = this.parents[j]!, s = j * 4, t = j * 3;
      if (a < 0) { for (let i = 0; i < 4; i++) gq[j * 4 + i] = q[s + i]!; for (let i = 0; i < 3; i++) gp[j * 3 + i] = p[t + i]!; } else {
        mul(gq, a * 4, q, s, gq, j * 4);
        rot(gq, a * 4, p[t]!, p[t + 1]!, p[t + 2]!, gp, j * 3);
        for (let i = 0; i < 3; i++) gp[j * 3 + i] = gp[j * 3 + i]! + gp[a * 3 + i]!;
      }
      const o = j * 4, l = 1 / (Math.sqrt(gq[o]! * gq[o]! + gq[o + 1]! * gq[o + 1]! + gq[o + 2]! * gq[o + 2]! + gq[o + 3]! * gq[o + 3]!) || 1);
      for (let i = 0; i < 4; i++) gq[j * 4 + i] = gq[j * 4 + i]! * l;
    }
  }

  /** The same for one stored frame of a clip. */
  frame(q: Float32Array, p: Float32Array, G: { q: F64; p: F64 }, f = 0): void {
    const J = this.count;
    this.globals(new Float64Array(q.subarray(f * J * 4, (f + 1) * J * 4)), new Float64Array(p.subarray(f * J * 3, (f + 1) * J * 3)), G);
  }

  private footPath(c: Clip, leg: number): { x: number; y: number; z: number }[] {
    const G = { q: new Float64Array(this.count * 4), p: new Float64Array(this.count * 3) }, k = this.legs[leg]!.foot * 3;
    return Array.from({ length: c.n }, (_, f) => { this.frame(c.q, c.p, G, f); return { x: G.p[k]!, y: G.p[k + 1]!, z: G.p[k + 2]! }; });
  }

  /** Finds each foot's time on the ground, one stride for all of them, and takes the slip out. */
  private plant(c: Clip): void {
    const J = this.count, n = c.n, at = (f: number) => ((f % n) + n) % n;
    const paths = this.legs.map((_, i) => this.footPath(c, i)), spans: [number, number][] = [];
    let rate = 0, weight = 0;
    for (const p of paths) {
      const low = Math.min(...p.map((v) => v.y)), high = Math.max(...p.map((v) => v.y)), line = low + Math.max(0.008, (high - low) * 0.2);
      // On the ground: low, and going back (the body goes to -z, so a planted foot goes to +z).
      const down = p.map((v, f) => v.y < line && p[at(f + 1)]!.z - p[at(f - 1)]!.z > 0);
      let from = 0, length = 0;
      for (let f = 0; f < n; f++) if (down[f] && !down[at(f - 1)]) { let l = 1; while (l < n && down[at(f + l)]) l++; if (l > length) { from = f; length = l; } }
      if (length < 2) throw new Error(`its "${c.name}" clip never puts joint "${this.spec.legs[paths.indexOf(p)]!.foot}" down`);
      spans.push([from, length - 1]);
      // Steady part only: the ends are landing and lifting.
      const cut = length > 5 ? 1 : 0, a = p[at(from + cut)]!, b = p[at(from + length - 1 - cut)]!, w = length - 1 - 2 * cut;
      rate += b.z - a.z; weight += w;
    }
    c.stride = (rate / weight) * n;
    if (!(c.stride > 0.05)) throw new Error(`its "${c.name}" clip does not step`);
    const G = { q: new Float64Array(J * 4), p: new Float64Array(J * 3) };
    this.legs.forEach((l, i) => {
      const p = paths[i]!, [from, length] = spans[i]!, step = c.stride / n, rest = this.rest[l.foot * 3 + 1]!;
      let z = 0, x = 0;
      for (let k = 0; k <= length; k++) { const v = p[at(from + k)]!; z += v.z - k * step; x += v.x; }
      z /= length + 1; x /= length + 1;
      const want = (k: number) => [x, rest, z + k * step];
      const fix: number[][] = Array.from({ length: n }, () => [0, 0, 0]);
      for (let k = 0; k <= length; k++) { const v = p[at(from + k)]!, w = want(k); fix[at(from + k)] = [w[0]! - v.x, w[1]! - v.y, w[2]! - v.z]; }
      // In the air the correction at lift-off turns into the one at landing.
      const gap = n - length, a = fix[at(from + length)]!, b = fix[from]!;
      for (let k = 1; k < gap; k++) {
        const u = smooth(k / gap), v = p[at(from + length + k)]!, d = a.map((s, q) => s + (b[q]! - s) * u);
        d[1] = Math.max(d[1]!, rest - v.y);
        fix[at(from + length + k)] = d;
      }
      // The foot moves; what it hangs on does not, so write it back relative to that.
      const parent = this.parents[l.foot]!, back: number[] = [];
      for (let f = 0; f <= n; f++) {
        const d = fix[f % n]!, o = (f * J + l.foot) * 3;
        if (parent < 0) back.splice(0, 3, ...d); else { this.frame(c.q, c.p, G, f); qrot([-G.q[parent * 4]!, -G.q[parent * 4 + 1]!, -G.q[parent * 4 + 2]!, G.q[parent * 4 + 3]!], 0, d[0]!, d[1]!, d[2]!, back, 0); }
        for (let k = 0; k < 3; k++) c.p[o + k] = c.p[o + k]! + back[k]!;
      }
    });
    // Every gait starts as the first leg lands, so one can turn into the other.
    const shift = spans[0]![0], q = c.q.slice(), p = c.p.slice();
    for (let f = 0; f <= n; f++) {
      const s = at(f + shift);
      c.q.set(q.subarray(s * J * 4, (s + 1) * J * 4), f * J * 4);
      c.p.set(p.subarray(s * J * 3, (s + 1) * J * 3), f * J * 3);
    }
    steady(c.q, J, n);
    c.stance = spans.map(([from, length]) => [at(from - shift) / n, length / n]);
  }

  /** A walk or a run made by the engine's gait, for a model without one. */
  private stepped(name: "walk" | "run", idle: Clip, rig: Rig): Clip {
    const J = this.count, n = 24, speed = name === "walk" ? Math.min(1.1, rig.runAt * 0.4) : rig.runAt * 1.8, g = gaitAt(rig, speed), run = name === "run" ? 1 : 0;
    const c: Clip = { name, n, seconds: g.stride / speed, q: repeat(idle.q.subarray(0, J * 4), n + 1), p: repeat(idle.p.subarray(0, J * 3), n + 1), stride: g.stride, stance: [] };
    const shift = run ? rig.legs[0]!.run : rig.legs[0]!.walk, f2: [number, number] = [0, 0], G = { q: new Float64Array(J * 4), p: new Float64Array(J * 3) };
    this.frame(idle.q, idle.p, G);
    for (let f = 0; f <= n; f++) {
      const t = f / n, beat = Math.cos((t - g.duty / 2) * 4 * Math.PI), bob = -g.crouch + g.lift * (0.1 + 0.15 * run) * (beat * (1 - 2 * run) - 1) * 0.5;
      for (let j = 0; j < J; j++) if (this.parents[j]! < 0 && !this.footJoints[j]) {
        const o = (f * J + j) * 3, rock = 0.05 * run * Math.sin(t * 2 * Math.PI);
        c.p[o + 1] = c.p[o + 1]! + bob;
        qmul([Math.sin(rock / 2), 0, 0, Math.cos(rock / 2)], 0, idle.q, j * 4, c.q, (f * J + j) * 4);
      }
      if (this.neck >= 0) this.turn(c, f, G, this.neck, 0.06 * Math.sin(t * 4 * Math.PI) - 0.15 * run);
      this.legs.forEach((l, i) => {
        if (this.parents[l.foot]! >= 0) throw new Error(`it has no "${name}" clip, and its feet hang on its legs, so the engine cannot make one`);
        const leg = rig.legs[i]!, ph = t - shift + (run ? leg.run : leg.walk), o = (f * J + l.foot) * 3;
        footAt(g, ph, f2);
        c.p[o] = this.rest[l.foot * 3]!; c.p[o + 1] = this.rest[l.foot * 3 + 1]! + f2[1]; c.p[o + 2] = this.rest[l.foot * 3 + 2]! - f2[0];
        const u = ph - Math.floor(ph), tip = u < g.duty ? 0 : -Math.sin(Math.PI * ((u - g.duty) / (1 - g.duty))) * (0.5 + 0.4 * run);
        this.turn(c, f, G, l.foot, tip);
      });
    }
    c.stance = rig.legs.map((leg) => { const s = shift - (run ? leg.run : leg.walk); return [s - Math.floor(s), g.duty]; });
    return c;
  }

  /** Turns a joint of one frame about the body's x axis: up is positive. */
  private turn(c: Clip, f: number, G: { q: Float64Array }, j: number, angle: number): void {
    const a = this.parents[j]!, d = [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)], o = (f * this.count + j) * 4, q = c.q.slice(o, o + 4);
    if (a < 0) { qmul(d, 0, q, 0, c.q, o); return; }
    const x: number[] = [], y: number[] = [];
    qmul(d, 0, G.q, a * 4, x, 0); qmul(x, 0, q, 0, y, 0);
    qmul([-G.q[a * 4]!, -G.q[a * 4 + 1]!, -G.q[a * 4 + 2]!, G.q[a * 4 + 3]!], 0, y, 0, c.q, o);
  }

  private bent(idle: Clip, [neck, head]: [number, number]): Clip {
    const J = this.count, n = 24, c: Clip = { name: "graze", n, seconds: 2.4, q: repeat(idle.q.subarray(0, J * 4), n + 1), p: repeat(idle.p.subarray(0, J * 3), n + 1), stride: 0, stance: [] }, G = { q: new Float64Array(J * 4), p: new Float64Array(J * 3) };
    this.frame(idle.q, idle.p, G);
    for (let f = 0; f <= n; f++) {
      const chew = Math.sin((f / n) * 4 * Math.PI);
      if (this.neck >= 0) this.turn(c, f, G, this.neck, -neck + 0.03 * chew);
      this.turn(c, f, G, this.head, -head + 0.07 * Math.sin((f / n) * 8 * Math.PI));
    }
    return c;
  }
}

const repeat = (a: Float32Array, times: number) => { const out = new Float32Array(a.length * times); for (let i = 0; i < times; i++) out.set(a, i * a.length); return out; };
/** Each frame's quaternions on the same side as the frame before. */
const steady = (q: Float32Array, J: number, n: number) => {
  for (let f = 1; f <= n; f++) for (let j = 0; j < J; j++) {
    const o = (f * J + j) * 4, b = o - J * 4;
    if (q[o]! * q[b]! + q[o + 1]! * q[b + 1]! + q[o + 2]! * q[b + 2]! + q[o + 3]! * q[b + 3]! < 0) for (let i = 0; i < 4; i++) q[o + i] = -q[o + i]!;
  }
};

/** Room for one pose, shared: poses are worked out one at a time. */
const MAX = 128;
const cq = new Float64Array(MAX * 4), cp = new Float64Array(MAX * 3), pose = { q: new Float64Array(MAX * 4), p: new Float64Array(MAX * 3) };
const t4 = new Float64Array(4), t3 = new Float64Array(3);

/** Plays a model's clips by how the character moves. */
export class ModelAnimator extends Animator {
  private m: Model;
  private running = false;
  /** 0 standing to 1 stepping. */
  private go = 0;
  private acting: Clip | undefined;

  /** How far each leg reaches, m. */
  private reaches: number[];

  constructor(rig: Rig, model: Model, salt: number) {
    super(rig, salt);
    this.m = model;
    this.reaches = rig.legs.map((l) => (l.length![0] + l.length![1]) * 0.995);
  }

  override act(): void {
    super.act();
    const c = this.m.clips;
    this.acting = (this.s && this.s.guard > 0.5 ? c.get("strike") ?? c.get("dig") : c.get("dig") ?? c.get("strike"));
  }

  protected override gait(speed: number): Gait {
    const v = Math.abs(speed), w = this.m.clips.get("walk")!, r = this.m.clips.get("run")!;
    this.running = v > this.rig.runAt * (this.running ? 0.88 : 1.12);
    this.go = smooth(v / (0.45 * (w.stride / w.seconds)));
    const trot = this.s?.trot ?? 0, g = this.made;
    g.stride = this.go * (w.stride + (r.stride - w.stride) * trot);
    g.run = this.running ? 1 : 0;
    g.duty = w.stance[0]![1];
    return g;
  }
  private made: Gait = { stride: 0, duty: 0.6, lift: 0, crouch: 0, run: 0 };

  protected override footHome(i: number, _g: Gait, s: MotionState, out: [number, number]): void {
    const m = this.m, l = m.legs[i]!, k = l.foot;
    if (m.parents[k]! >= 0 || this.go < 0.001) { out[0] = -m.rest[k * 3 + 2]!; out[1] = m.rest[k * 3]!; return; }
    const at = (c: Clip, axis: number) => { const x = s.phase * c.n, f = Math.min(c.n - 1, Math.floor(x)), u = x - f, o = (f * m.count + k) * 3 + axis; return c.p[o]! * (1 - u) + c.p[o + m.count * 3]! * u; };
    const mix = (axis: number) => { const w = s.trot < 0.999 ? at(m.clips.get("walk")!, axis) : 0, r = s.trot > 0.001 ? at(m.clips.get("run")!, axis) : 0, v = w + (r - w) * (s.trot < 0.999 ? s.trot : 1); return m.rest[k * 3 + axis]! * (1 - this.go) + v * this.go; };
    out[0] = -mix(2); out[1] = mix(0);
  }

  /** Mixes a clip over what is there: all joints, or only those in `mask` by one weight and the rest by the other. */
  private layer(c: Clip, u: number, w: number, rest = w): void {
    const m = this.m, J = m.count, x = clamp(u, 0, 1) * c.n, f = Math.min(c.n - 1, Math.floor(x)), t = x - f, a = f * J, b = a + J, q = c.q, p = c.p;
    for (let j = 0; j < J; j++) {
      const k = m.upper[j] ? w : rest;
      if (k <= 0) continue;
      const o = j * 4, qa = (a + j) * 4, qb = (b + j) * 4, r = j * 3, pa = (a + j) * 3, pb = (b + j) * 3;
      const x0 = q[qa]! + (q[qb]! - q[qa]!) * t, y0 = q[qa + 1]! + (q[qb + 1]! - q[qa + 1]!) * t, z0 = q[qa + 2]! + (q[qb + 2]! - q[qa + 2]!) * t, w0 = q[qa + 3]! + (q[qb + 3]! - q[qa + 3]!) * t;
      if (k >= 1) { cq[o] = x0; cq[o + 1] = y0; cq[o + 2] = z0; cq[o + 3] = w0; } else {
        const s = cq[o]! * x0 + cq[o + 1]! * y0 + cq[o + 2]! * z0 + cq[o + 3]! * w0 < 0 ? -k : k, h = 1 - k;
        cq[o] = cq[o]! * h + x0 * s; cq[o + 1] = cq[o + 1]! * h + y0 * s; cq[o + 2] = cq[o + 2]! * h + z0 * s; cq[o + 3] = cq[o + 3]! * h + w0 * s;
      }
      const g = k >= 1 ? 1 : k;
      cp[r] = cp[r]! + (p[pa]! + (p[pb]! - p[pa]!) * t - cp[r]!) * g;
      cp[r + 1] = cp[r + 1]! + (p[pa + 1]! + (p[pb + 1]! - p[pa + 1]!) * t - cp[r + 1]!) * g;
      cp[r + 2] = cp[r + 2]! + (p[pa + 2]! + (p[pb + 2]! - p[pa + 2]!) * t - cp[r + 2]!) * g;
    }
  }

  private loop(c: Clip, s: MotionState): number {
    const t = s.time / c.seconds;
    return t - Math.floor(t);
  }

  override glance(c: CharacterInput, dt: number, face: number): number {
    const s = this.follow(c, dt, NOWHERE, face), from = this.m.baked;
    if (s.action > 0 || s.air > 0.03) return -1;
    const clips = this.m.clips;
    if (this.go > 0.98) return s.guard > 0.03 ? -1 : s.trot < 0.03 ? pick(from, clips.get("walk"), s.phase) : s.trot > 0.97 ? pick(from, clips.get("run"), s.phase) : -1;
    if (this.go > 0.02) return -1;
    if (s.graze > 0.97) return pick(from, clips.get("graze"), this.loop(clips.get("graze") ?? clips.get("idle")!, s));
    if (s.guard > 0.97) return pick(from, clips.get("guard"), this.loop(clips.get("guard") ?? clips.get("idle")!, s));
    return s.graze < 0.03 && s.guard < 0.03 ? pick(from, clips.get("idle"), this.loop(clips.get("idle")!, s)) : -1;
  }

  override pose(c: CharacterInput, dt: number, ctx: PoseContext, out: Float32Array, o: number, face = c.yaw): void {
    const s = this.follow(c, dt, ctx, face), m = this.m, clips = m.clips, go = this.go, idle = clips.get("idle")!;
    if (go < 1) this.layer(idle, this.loop(idle, s), 1);
    const graze = clips.get("graze"), guard = clips.get("guard");
    if (graze && s.graze > 0.001) this.layer(graze, this.loop(graze, s), s.graze);
    if (go > 0) {
      if (s.trot < 0.999) this.layer(clips.get("walk")!, s.phase, (go * (1 - s.trot)) / Math.max(1e-6, 1 - go * s.trot));
      if (s.trot > 0.001) this.layer(clips.get("run")!, s.phase, go * (s.trot < 0.999 ? s.trot : 1));
    }
    if (guard && s.guard > 0.001) this.layer(guard, this.loop(guard, s), s.guard, s.guard * (1 - go));
    if (this.acting && s.action > 0) {
      const u = 1 - s.action, w = smooth(u / 0.15) * smooth((1 - u) / 0.25);
      this.layer(this.acting, u, w, w * (1 - go));
    }
    this.finish(s, out, o);
  }

  /** From joints relative to their parents to skin matrices: slope, glance, legs. */
  private finish(s: MotionState, out: Float32Array, o: number): void {
    const m = this.m, J = m.count, q = pose.q, p = pose.p;
    m.globals(cq, cp, pose);
    // The body goes with the hill; the feet find their own ground below.
    if (s.sink !== 0 || s.pitch !== 0) {
      const hips = p[m.legs[0]!.upper * 3 + 1]!, sn = Math.sin(s.pitch), cs = Math.cos(s.pitch);
      t4[0] = Math.sin(s.pitch / 2); t4[1] = t4[2] = 0; t4[3] = Math.cos(s.pitch / 2);
      for (let j = 0; j < J; j++) {
        if (m.footJoints[j]) continue;
        const y = p[j * 3 + 1]! - hips, z = p[j * 3 + 2]!;
        p[j * 3 + 1] = hips + y * cs - z * sn + s.sink;
        p[j * 3 + 2] = y * sn + z * cs;
        mul(t4, 0, q, j * 4, q, j * 4);
      }
    }
    if (Math.abs(s.lookYaw) + Math.abs(s.lookPitch) > 1e-3) {
      const part = m.neck < 0 ? 1 : 0.6;
      if (m.neck >= 0) this.look(m.turnsNeck, m.neck, s.lookYaw * 0.4, 0);
      this.look(m.turnsHead, m.head, s.lookYaw * part, s.lookPitch);
    }
    // A foot further down than its leg is long brings the body down to it.
    let drop = 0;
    if (s.air < 0.5) for (let i = 0; i < m.legs.length; i++) {
      const l = m.legs[i]!, f = l.foot * 3, u = l.upper * 3, long = this.reaches[i]!;
      const ax = p[f]! - p[u]!, az = p[f + 2]! - p[u + 2]!, flat = Math.min(ax * ax + az * az, long * long * 0.7);
      drop = Math.max(drop, p[u + 1]! - (p[f + 1]! + s.feet[i]!) - Math.sqrt(long * long - flat));
    }
    if (drop > 0) { drop *= 1 - 2 * s.air; for (let j = 0; j < J; j++) if (!m.footJoints[j]) p[j * 3 + 1] = p[j * 3 + 1]! - drop; }
    for (let i = 0; i < m.legs.length; i++) {
      const l = m.legs[i]!, f = l.foot * 3, u = l.upper * 3, k = l.lower * 3;
      let dy = s.feet[i]! * (1 - s.air), dx = 0, dz = 0;
      if (s.air > 0.001) {
        // Off the ground the feet hang a little below where they were drawn up.
        const long = Math.hypot(p[k]! - p[u]!, p[k + 1]! - p[u + 1]!, p[k + 2]! - p[u + 2]!) + Math.hypot(p[f]! - p[k]!, p[f + 1]! - p[k + 1]!, p[f + 2]! - p[k + 2]!);
        dy += (p[u + 1]! - long * 0.9 - p[f + 1]!) * s.air;
        dx += (p[u]! - p[f]!) * 0.5 * s.air;
        dz += (p[u + 2]! + (i % 2 ? -0.14 : 0.1) - p[f + 2]!) * s.air;
      }
      const tx = p[f]! + dx, ty = p[f + 1]! + dy, tz = p[f + 2]! + dz;
      for (let n = 0; n < l.under.length; n++) { const j = l.under[n]!; p[j * 3] = p[j * 3]! + dx; p[j * 3 + 1] = p[j * 3 + 1]! + dy; p[j * 3 + 2] = p[j * 3 + 2]! + dz; }
      TO[0] = tx; TO[1] = ty; TO[2] = tz;
      this.reach(l, i);
    }
    const B = m.bind;
    for (let j = 0; j < J; j++) {
      const x = q[j * 4]!, y = q[j * 4 + 1]!, z = q[j * 4 + 2]!, w = q[j * 4 + 3]!, b = j * 12, e = o + b;
      const m0 = 1 - 2 * (y * y + z * z), m1 = 2 * (x * y - w * z), m2 = 2 * (x * z + w * y), m3 = 2 * (x * y + w * z), m4 = 1 - 2 * (x * x + z * z), m5 = 2 * (y * z - w * x), m6 = 2 * (x * z - w * y), m7 = 2 * (y * z + w * x), m8 = 1 - 2 * (x * x + y * y);
      for (let c = 0; c < 4; c++) {
        const a = B[b + c]!, d = B[b + 4 + c]!, g = B[b + 8 + c]!, t = c === 3 ? 1 : 0;
        out[e + c] = m0 * a + m1 * d + m2 * g + t * p[j * 3]!;
        out[e + 4 + c] = m3 * a + m4 * d + m5 * g + t * p[j * 3 + 1]!;
        out[e + 8 + c] = m6 * a + m7 * d + m8 * g + t * p[j * 3 + 2]!;
      }
    }
  }

  private look(list: number[], about: number, yaw: number, pitch: number): void {
    const sy = Math.sin(yaw / 2), cy = Math.cos(yaw / 2), sx = Math.sin(pitch / 2), cx = Math.cos(pitch / 2);
    // Yaw after pitch, about the body's own axes.
    t4[0] = cy * sx; t4[1] = sy * cx; t4[2] = -sy * sx; t4[3] = cy * cx;
    this.about(list, about * 3);
  }

  /** Turns joints by t4 about where the joint at `o` is. */
  private about(list: number[], o: number): void {
    const q = pose.q, p = pose.p, ox = p[o]!, oy = p[o + 1]!, oz = p[o + 2]!;
    for (let i = 0; i < list.length; i++) {
      const j = list[i]!;
      rot(t4, 0, p[j * 3]! - ox, p[j * 3 + 1]! - oy, p[j * 3 + 2]! - oz, t3, 0);
      p[j * 3] = t3[0]! + ox; p[j * 3 + 1] = t3[1]! + oy; p[j * 3 + 2] = t3[2]! + oz;
      mul(t4, 0, q, j * 4, q, j * 4);
    }
  }

  /** Bends a leg so its end meets the foot. The knee keeps to the side the clip has it on. */
  private reach(l: Model["legs"][number], i: number): void {
    const p = pose.p, u = l.upper * 3, k = l.lower * 3, low = this.rig.legs[i]!.length![1], tx = TO[0]!, ty = TO[1]!, tz = TO[2]!;
    const ux = p[u]!, uy = p[u + 1]!, uz = p[u + 2]!, kx = p[k]! - ux, ky = p[k + 1]! - uy, kz = p[k + 2]! - uz;
    const A = Math.sqrt(kx * kx + ky * ky + kz * kz), dx = tx - ux, dy = ty - uy, dz = tz - uz, d0 = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
    const D = clamp(d0, Math.abs(A - low) + 0.01, (A + low) * 0.9995), ex = dx / d0, ey = dy / d0, ez = dz / d0;
    // The way the knee points: its offset from the line hip to ankle as the clip has it, carried along
    // as that line turns to the foot. (Measured from the new line instead, a near-straight leg flips.)
    const end = this.m.shin[i]!;
    rot(pose.q, l.lower * 4, end[0]!, end[1]!, end[2]!, t3, 0);
    const lx = kx + t3[0]!, ly = ky + t3[1]!, lz = kz + t3[2]!, ll = lx * lx + ly * ly + lz * lz || 1e-6, along = (kx * lx + ky * ly + kz * lz) / ll;
    let ox = kx - lx * along, oy = ky - ly * along, oz = kz - lz * along;
    if (ox * ox + oy * oy + oz * oz < 1e-6) { ox = oy = 0; oz = i < 2 && this.m.quadruped ? 1 : -1; }
    FROM[0] = lx; FROM[1] = ly; FROM[2] = lz; ONTO[0] = ex; ONTO[1] = ey; ONTO[2] = ez;
    arc(t4);
    rot(t4, 0, ox, oy, oz, t3, 0);
    const e = t3[0]! * ex + t3[1]! * ey + t3[2]! * ez, nx = t3[0]! - ex * e, ny = t3[1]! - ey * e, nz = t3[2]! - ez * e, nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const a = (A * A + D * D - low * low) / (2 * D), h = Math.sqrt(Math.max(0, A * A - a * a)) / nl;
    const wx = ex * a + nx * h, wy = ey * a + ny * h, wz = ez * a + nz * h;
    FROM[0] = kx; FROM[1] = ky; FROM[2] = kz; ONTO[0] = wx; ONTO[1] = wy; ONTO[2] = wz;
    arc(t4);
    this.about(l.above, u);
    this.about(l.below, u);
    rot(pose.q, l.lower * 4, end[0]!, end[1]!, end[2]!, t3, 0);
    const sx = t3[0]!, sy = t3[1]!, sz = t3[2]!, jx = p[k]!, jy = p[k + 1]!, jz = p[k + 2]!;
    FROM[0] = sx; FROM[1] = sy; FROM[2] = sz; ONTO[0] = tx - jx; ONTO[1] = ty - jy; ONTO[2] = tz - jz;
    arc(t4);
    this.about(l.below, k);
  }

  /** Writes the pose of one frame of one clip, for baking. */
  bake(clip: Clip, f: number, out: Float32Array, o: number): void {
    this.layer(clip, f / clip.n, 1);
    this.finish(STILL(this.m.legs.length), out, o);
  }
}
const NOWHERE: PoseContext = {};
/** Where the leg being bent must reach. */
const TO = new Float64Array(3);
/** The baked row that shows a clip at a point of it, or -1. */
const pick = (from: Model["baked"], clip: Clip | undefined, u: number): number => { const b = clip && from.get(clip.name); return b ? b.row + (Math.round(u * b.rows) % b.rows) : -1; };
const STILL = (legs: number): MotionState => ({ x: 0, y: 0, z: 0, yaw: 0, speed: 0, phase: 0, turn: 0, trot: 0, air: 0, graze: 0, guard: 0, lookYaw: 0, lookPitch: 0, pitch: 0, sink: 0, action: 0, time: 0, feet: new Float32Array(legs) });

/** The engine's mesh from the file's: two joints a vertex, facing -z, with what the rig can wear added. */
function convert(g: GltfMesh, wears: RigMesh[]): RigMesh {
  const n = g.position.length / 3, extra = wears.reduce((s, w) => s + w.position.length / 3, 0), N = n + extra;
  const out: RigMesh = { position: new Float32Array(N * 3), normal: new Float32Array(N * 3), color: new Float32Array(N * 3), skin: new Float32Array(N * 4), gear: new Float32Array(N), index: new Uint32Array(g.index.length + wears.reduce((s, w) => s + w.index.length, 0)), bodyIndices: g.index.length };
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const s = k === 1 ? 1 : -1;
      out.position[i * 3 + k] = g.position[i * 3 + k]! * s; out.normal[i * 3 + k] = g.normal[i * 3 + k]! * s; out.color[i * 3 + k] = g.color[i * 3 + k]!;
    }
    let a = 0, b = -1;
    for (let k = 1; k < 4; k++) if (g.weights[i * 4 + k]! > g.weights[i * 4 + a]!) a = k;
    for (let k = 0; k < 4; k++) if (k !== a && g.weights[i * 4 + k]! > 0 && (b < 0 || g.weights[i * 4 + k]! > g.weights[i * 4 + b]!)) b = k;
    const wa = g.weights[i * 4 + a]!, wb = b < 0 ? 0 : g.weights[i * 4 + b]!, ja = g.joints[i * 4 + a]!;
    if (!(wa > 0)) throw new Error("a vertex hangs on nothing");
    out.skin.set([ja, b < 0 ? ja : g.joints[i * 4 + b]!, wb / (wa + wb), g.tint[i]!], i * 4);
  }
  out.index.set(g.index);
  let v = n, e = g.index.length;
  for (const w of wears) {
    out.position.set(w.position, v * 3); out.normal.set(w.normal, v * 3); out.color.set(w.color, v * 3); out.skin.set(w.skin, v * 4); out.gear.set(w.gear, v);
    for (let i = 0; i < w.index.length; i++) out.index[e + i] = w.index[i]! + v;
    v += w.position.length / 3; e += w.index.length;
  }
  return out;
}

/** A rig from a .glb file. Throws an error that says what is wrong with it. */
export function modelRig(name: string, bytes: Uint8Array, spec: ModelSpec): Rig {
  const g = readGlb(bytes), base = spec.fallback;
  if (g.joints.length > MAX) throw new Error(`it has ${g.joints.length} joints; ${MAX} is the most`);
  const rig: Rig = { name, bones: [], legs: [], parts: [], head: 0, cadence: base.cadence, runAt: base.runAt, lift: base.lift, crouch: base.crouch, duty: base.duty, actTime: spec.actTime ?? 0.8 };
  const model = new Model(g, spec, rig), J = model.count;
  // Where each shin ends in its own frame: the foot's place at rest.
  const rq = new Float64Array(J * 4), G = { q: rq, p: new Float64Array(J * 3) }, idle = model.clips.get("idle")!;
  model.frame(idle.q, idle.p, G);
  model.shin = model.legs.map((l) => { const q = l.lower * 4, v: number[] = []; qrot([-G.q[q]!, -G.q[q + 1]!, -G.q[q + 2]!, G.q[q + 3]!], 0, G.p[l.foot * 3]! - G.p[l.lower * 3]!, G.p[l.foot * 3 + 1]! - G.p[l.lower * 3 + 1]!, G.p[l.foot * 3 + 2]! - G.p[l.lower * 3 + 2]!, v, 0); return v; });

  const full = g.meshes.find((m) => m.name !== "simple") ?? g.meshes[0]!, low = g.meshes.find((m) => m.name === "simple") ?? full;
  const wears = (simple: boolean) => (spec.wears ?? []).map((w) => {
    const joint = rig.bones.findIndex((b) => b.name === w.joint);
    if (joint < 0) throw new Error(`it has no joint "${w.joint}"`);
    const part = rigMesh({ ...base, parts: base.parts.filter((p) => p.gear === w.gear) }, simple ? 5 : 8, simple), from = base.arms?.find((a) => a.lower === w.from) ? HAND : base.bones[w.from]!.at, to = rig.bones[joint]!.at;
    for (let i = 0; i < part.position.length; i++) part.position[i] = part.position[i]! - from[i % 3]! + to[i % 3]! + (w.offset?.[i % 3] ?? 0);
    for (let i = 0; i < part.skin.length; i += 4) { part.skin[i] = part.skin[i + 1] = joint; part.skin[i + 2] = 0; }
    return part;
  });
  const meshes = [convert(full, wears(false)), convert(low, wears(true))];
  rig.mesh = (simple) => meshes[simple ? 1 : 0]!;
  rig.animate = (salt) => new ModelAnimator(rig, model, salt);

  // ---- poses for the far crowd ----
  const maker = new ModelAnimator(rig, model, 0);
  let rows = 0;
  for (const t of ["idle", "graze", "guard", "walk", "run"] as const) {
    const c = model.clips.get(t);
    if (!c) continue;
    const k = t === "walk" || t === "run" ? c.n : Math.max(2, Math.ceil(c.n / 3));
    model.baked.set(t, { row: rows, rows: k });
    rows += k;
  }
  const data = new Float32Array(rows * J * BONE_FLOATS);
  for (const [t, b] of model.baked) { const c = model.clips.get(t)!; for (let k = 0; k < b.rows; k++) maker.bake(c, (k / b.rows) * c.n, data, (b.row + k) * J * BONE_FLOATS); }
  if (!data.every(Number.isFinite)) throw new Error("its poses do not come out as numbers");
  rig.baked = { rows, data, bones: J };
  return rig;
}
/** Where PERSON holds things. */
const HAND: [number, number, number] = [0.255, 0.87, -0.015];

export interface CharacterRig {
  rig: Rig;
  /** The file was used; otherwise `reason` says why the procedural rig stands in. */
  model: boolean;
  reason: string;
}

/** The rig for a character: from its file if it can be, otherwise the procedural one of the same kind. */
export function characterRig(name: string, bytes: Uint8Array | null | undefined, spec: ModelSpec | undefined = CHARACTER_MODELS[name], why = ""): CharacterRig {
  if (!spec) return { rig: PERSON, model: false, reason: `${name}: no description of this model; a person stands in.` };
  const stand = (reason: string): CharacterRig => ({ rig: spec.fallback, model: false, reason: `${name}: ${reason}; the procedural ${spec.fallback.name} stands in.` });
  if (!bytes?.length) return stand(why || "the model file is missing");
  try {
    return { rig: modelRig(name, bytes, spec), model: true, reason: "" };
  } catch (e) {
    return stand(`the model cannot be used: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const two = (q: "L" | "R", at: number): ModelLeg => ({ upper: `UpperLeg${q}`, lower: `LowerLeg${q}`, foot: `Foot${q}`, walk: at, run: at });
const PEOPLE: Omit<ModelSpec, "kind"> = {
  fallback: PERSON, legs: [two("L", 0), two("R", 0.5)], head: "Head", neck: "Neck", upperBody: "Abdomen", wears: [{ gear: 4, from: 6, joint: "WristR", offset: [0, -0.1, -0.01] }], actTime: 0.7,
};
const CATTLE: Omit<ModelSpec, "kind"> = {
  fallback: GRAZER, head: "Head", neck: "Neck1",
  legs: [["Front", "FrontUpperLeg", "L", 0.25], ["Front", "FrontUpperLeg", "R", 0.75], ["Back", "BackLeg", "L", 0], ["Back", "BackLeg", "R", 0.5]].map(([e, u, q, at]) => ({ upper: `${u}${q}`, lower: `${e}LowerLeg${q}`, foot: `IK${e}Leg${q}`, walk: at as number, run: at as number })),
};
/** The models in packages/animation/models (their sources and licences are in models.json there). */
export const CHARACTER_MODELS: Record<string, ModelSpec> = {
  farmer: { kind: "person", ...PEOPLE },
  worker: { kind: "person", ...PEOPLE },
  ranger: { kind: "person", ...PEOPLE },
  // This one comes with an idle clip only; the engine makes its walk, run and grazing.
  sheep: {
    kind: "animal", fallback: GRAZER, head: "Head", neck: "Neck", grazeBend: [1.9, -0.3],
    legs: ([["Front", "L", 0.25, 0.5], ["Front", "R", 0.75, 1], ["Back", "L", 0, 0], ["Back", "R", 0.5, 0.5]] as const).map(([e, q, walk, run]) => ({ upper: `${e}UpLeg${q}`, lower: `${e}LowLeg${q}`, foot: `${e}Foot${q}`, walk, run })),
  },
  cow: { kind: "animal", ...CATTLE },
  stag: { kind: "animal", ...CATTLE },
  doe: { kind: "animal", ...CATTLE },
};
