/**
 * Character animation (slices 15, 16 and 47): poses made from how each character moves, and a
 * crowd that spends its animation work where it is seen.
 *
 *  - Steps are laid out from the ground up. While a foot is down it moves back exactly as fast as
 *    the body moves forward, so feet do not slide, and the leg is solved to reach it. Standing,
 *    walking and running are one continuous gait, so there is nothing to cross-fade between them.
 *  - Near characters also place each foot on the ground under it, look at what is near and lean.
 *  - Crowd decides each frame who is posed: near ones every frame, others every 2nd, 4th or 8th in
 *    turn, and ones out of view not at all. Where each character stands is always this frame's.
 *    No character is ever dropped, and a protected one (the player's target) is always posed and
 *    drawn in full.
 *  - Animation reads movement and never changes it.
 */
import type { Leg, Rig, RigAnimator } from "./rigs.ts";

export interface CharacterInput {
  id: string | number;
  /** Index into the crowd's rigs. */
  rig: number;
  x: number;
  y: number;
  z: number;
  /** Facing: forward is (-sin yaw, -cos yaw). */
  yaw: number;
  scale?: number;
  /** Own colour, linear r, g, b. */
  color: readonly [number, number, number];
  /** Bits of the gear it wears. */
  gear?: number;
  /** Head down to the grass when it stands still. */
  graze?: boolean;
  /** Arms up, ready to strike. */
  guard?: boolean;
  /** The player's target, or someone as important: always in full. */
  protect?: boolean;
}

export interface CharacterLevel {
  name: string;
  /** Detailed model, posed every frame with feet on the ground, up to this distance and number. */
  near: number;
  maxNear: number;
  /** Simple model beyond; posed every 2nd frame to `mid`, every 4th to `far`, every 8th after. */
  mid: number;
  far: number;
}

export interface Gait {
  /** Ground covered by one full cycle, m. */
  stride: number;
  duty: number;
  lift: number;
  crouch: number;
  /** 0 walking to 1 running. */
  run: number;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (t: number) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

export function legLength(rig: Rig, leg: Leg): [number, number] {
  if (leg.length) return leg.length;
  const hip = rig.bones[leg.upper]!.at[1], knee = rig.bones[leg.lower]!.at[1];
  return [hip - knee, knee - leg.ankle];
}

/** The gait at a speed, m/s. The stride never asks for more than the legs can reach. */
export function gaitAt(rig: Rig, speed: number, out: Gait = { stride: 0, duty: 0, lift: 0, crouch: 0, run: 0 }): Gait {
  const v = Math.abs(speed);
  const run = smooth((v - rig.runAt * 0.45) / (rig.runAt * 0.55));
  const duty = rig.duty[0] + (rig.duty[1] - rig.duty[0]) * run;
  const crouch = rig.crouch[0] + (rig.crouch[1] - rig.crouch[0]) * Math.max(run, 0.8 * smooth(v));
  const leg = rig.legs[0]!, long = leg.length ? leg.length[0] + leg.length[1] : rig.bones[leg.upper]!.at[1] - leg.ankle;
  const reach = 2 * 0.94 * Math.sqrt(Math.max(0, long ** 2 - (long - crouch) ** 2));
  const stride = Math.min(v / (rig.cadence[0] + rig.cadence[1] * v), reach / duty);
  out.stride = stride; out.duty = duty; out.lift = rig.lift * smooth(v / 0.8) * (1 + 0.8 * run); out.crouch = crouch; out.run = run;
  return out;
}

/** Where a foot is at a point of its cycle: ahead of the hip, and above the ground, m. */
export function footAt(g: Gait, phase: number, out: [number, number] = [0, 0]): [number, number] {
  const p = phase - Math.floor(phase), half = (g.duty * g.stride) / 2;
  if (p < g.duty) {
    out[0] = half - p * g.stride;
    out[1] = 0;
  } else {
    const s = (p - g.duty) / (1 - g.duty);
    // Leaves and lands at the speed of the ground, so there is no jerk at either end.
    const m = -g.stride * (1 - g.duty), s2 = s * s, s3 = s2 * s;
    out[0] = -half * (2 * s3 - 3 * s2 + 1) + m * (s3 - 2 * s2 + s) + half * (3 * s2 - 2 * s3) + m * (s3 - s2);
    out[1] = g.lift * Math.sin(Math.PI * s) ** 2 * (1 - 0.35 * s) * 1.2;
  }
  return out;
}

/** Hip and knee angles that put the ankle `ahead` of the hip and `below` it. */
export function solveLeg(upper: number, lower: number, ahead: number, below: number, bend: 1 | -1, out: [number, number] = [0, 0]): [number, number] {
  const d = clamp(Math.sqrt(ahead * ahead + below * below), Math.abs(upper - lower) + 0.02, (upper + lower) * 0.9995);
  const hip = Math.acos(clamp((upper * upper + d * d - lower * lower) / (2 * upper * d), -1, 1));
  const knee = Math.acos(clamp((upper * upper + lower * lower - d * d) / (2 * upper * lower), -1, 1));
  out[0] = Math.atan2(ahead, below) + hip * bend;
  out[1] = -(Math.PI - knee) * bend;
  return out;
}

/** Floats per bone in a palette: a 3×4 matrix by rows. */
export const BONE_FLOATS = 12;

export interface MotionState {
  x: number; y: number; z: number; yaw: number;
  speed: number; phase: number; turn: number;
  /** How far the order of the legs has gone from a walk's to a run's; slower than the speed. */
  trot: number;
  air: number; graze: number; guard: number; lookYaw: number; lookPitch: number; pitch: number; sink: number;
  action: number;
  time: number;
  feet: Float32Array;
}

export interface PoseContext {
  /** Height of the ground for foot placement; without it feet stay on the character's own level. */
  ground?: (x: number, z: number) => number;
  /** What heads turn to within 9 m. */
  look?: { x: number; y: number; z: number } | null;
}

/** What the last step of a character's movement came to. */
export interface Step {
  g: Gait;
  fx: number;
  fz: number;
  /** Between fore and hind legs, m; 0 for someone on two. */
  span: number;
}

/** Poses one character and writes its skin matrices. */
export class Animator implements RigAnimator {
  protected s: MotionState | null = null;
  protected salt: number;
  protected step: Step = { g: { stride: 0, duty: 0.6, lift: 0, crouch: 0, run: 0 }, fx: 0, fz: -1, span: 0 };
  readonly rig: Rig;
  private legs: [number, number][];
  private now: Gait = { stride: 0, duty: 0.6, lift: 0, crouch: 0, run: 0 };
  constructor(rig: Rig, salt = 0) {
    this.rig = rig;
    this.salt = salt;
    this.legs = rig.legs.map((l) => legLength(rig, l));
  }

  get state(): Readonly<MotionState> | null {
    return this.s;
  }

  /** One swing of the right arm (a dig, a strike). */
  act(): void {
    if (this.s) this.s.action = 1;
  }

  protected gait(speed: number): Gait {
    return gaitAt(this.rig, speed, this.now);
  }

  /** Where a foot is now, seen from the character's middle: ahead, and to the right, m. */
  protected footHome(i: number, g: Gait, s: MotionState, out: [number, number]): void {
    const leg = this.rig.legs[i]!, hip = this.rig.bones[leg.upper]!.at;
    footAt(g, s.phase + leg.walk + (leg.run - leg.walk) * s.trot, out);
    out[0] -= hip[2];
    out[1] = hip[0];
  }

  /** Movement in, timing out: speed, step, what the feet stand on, and how far each action has got. */
  protected follow(c: CharacterInput, dt: number, ctx: PoseContext, face: number): MotionState {
    const rig = this.rig, scale = c.scale ?? 1;
    let s = this.s;
    const jumped = s && (c.x - s.x) ** 2 + (c.z - s.z) ** 2 > Math.max(1.5, 25 * dt) ** 2;
    if (!s || jumped) {
      s = this.s = {
        x: c.x, y: c.y, z: c.z, yaw: face, speed: 0, phase: (this.salt * 0.381966) % 1, turn: 0, trot: 0, air: 0, graze: 0, guard: c.guard ? 1 : 0,
        lookYaw: 0, lookPitch: 0, pitch: 0, sink: 0, action: 0, time: this.salt * 1.7, feet: new Float32Array(rig.legs.length),
      };
    }
    const fx = -Math.sin(face), fz = -Math.cos(face);
    const dx = c.x - s.x, dz = c.z - s.z, moved = Math.sqrt(dx * dx + dz * dz) / scale;
    const ahead = moved * (dx * fx + dz * fz < 0 ? -1 : 1);
    if (dt > 0) {
      s.speed += (ahead / dt - s.speed) * easing(dt, 0.1);
      let dy = face - s.yaw;
      dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
      s.turn += (clamp(dy / dt, -4, 4) - s.turn) * easing(dt, 0.15);
    }
    s.time += dt;
    const g = this.gait(s.speed);
    // At most 4 cycles a second: a burst from standing scrabbles for a step or two instead of whirring.
    if (g.stride > 1e-4) s.phase += clamp(ahead / g.stride, -4 * dt, 4 * dt);
    // From 0 up to 1 going backwards too, where % would turn negative.
    s.phase -= Math.floor(s.phase);
    if (s.phase >= 1) s.phase = 0;
    s.trot += (g.run - s.trot) * easing(dt, 0.3);
    const gy = ctx.ground ? ctx.ground(c.x, c.z) : c.y;
    // Off the ground: the feet hang. (Standing in a cave the open ground is above; that is not air.)
    const climb = Math.abs(c.y - s.y);
    const falling = dt > 0 && climb / dt > 1.2 && (ctx.ground ? c.y - gy > 0.15 : climb > moved * 0.8);
    s.air += ((falling ? 1 : 0) - s.air) * easing(dt, 0.08);
    const still = 1 - smooth(Math.abs(s.speed) / 0.5);
    s.graze += ((c.graze ? still : 0) - s.graze) * easing(dt, 0.45);
    s.guard += ((c.guard ? 1 : 0) - s.guard) * easing(dt, 0.2);
    s.action = Math.max(0, s.action - dt / (rig.actTime ?? 0.55));
    s.x = c.x; s.y = c.y; s.z = c.z; s.yaw = face;

    // ---- ground under each foot, and the body over them ----
    const legs = rig.legs, foot = FOOT;
    const rx = -fz, rz = fx;
    let lowest = 0, front = 0, back = 0, nf = 0, nb = 0;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i]!, hip = rig.bones[leg.upper]!.at;
      let up = 0;
      if (ctx.ground) {
        this.footHome(i, g, s, foot);
        const a = foot[0] * scale, b = foot[1] * scale;
        up = clamp((ctx.ground(c.x + fx * a + rx * b, c.z + fz * a + rz * b) - c.y) / scale, -0.4, 0.4) * (1 - s.air);
        // A ceiling's or a pit rim's height is not where this character stands.
        if (Math.abs(gy - c.y) > 0.5) up = 0;
      }
      s.feet[i] = s.feet[i]! + (up - s.feet[i]!) * (dt > 0 ? easing(dt, 0.05) : 1);
      const f = s.feet[i]!;
      lowest = Math.min(lowest, f);
      if (legs.length < 4) continue;
      if (hip[2] < -0.05) { front += f; nf++; } else if (hip[2] > 0.05) { back += f; nb++; }
    }
    const span = nf && nb ? Math.abs(rig.bones[legs[0]!.upper]!.at[2] - rig.bones[legs[legs.length - 1]!.upper]!.at[2]) : 0;
    const slope = span ? Math.atan2(front / nf - back / nb, span) : 0;
    s.pitch += (slope - s.pitch) * (dt > 0 ? easing(dt, 0.1) : 1);
    const sink = span ? (front / nf + back / nb) / 2 : lowest;
    s.sink += (sink - s.sink) * (dt > 0 ? easing(dt, 0.08) : 1);
    // ---- what the head turns to ----
    if (ctx.look && s.graze < 0.3) {
      const lx = ctx.look.x - c.x, lz = ctx.look.z - c.z, d = Math.sqrt(lx * lx + lz * lz);
      const yaw = Math.atan2(-(lx * rx + lz * rz), lx * fx + lz * fz);
      const see = d < 9 && d > 0.4 && Math.abs(yaw) < 1.9 ? 1 : 0;
      s.lookYaw += (see * clamp(yaw, -1.1, 1.1) - s.lookYaw) * easing(dt, 0.18);
      s.lookPitch += (see * clamp(Math.atan2(ctx.look.y - (c.y + rig.bones[rig.head]!.at[1] * scale), d), -0.5, 0.5) - s.lookPitch) * easing(dt, 0.18);
    } else {
      s.lookYaw *= 1 - easing(dt, 0.18);
      s.lookPitch *= 1 - easing(dt, 0.18);
    }
    this.step.g = g; this.step.fx = fx; this.step.fz = fz; this.step.span = span;
    return s;
  }

  /** `face` is the way the body faces when that is still turning toward `c.yaw`. */
  pose(c: CharacterInput, dt: number, ctx: PoseContext, out: Float32Array, o: number, face = c.yaw): void {
    const rig = this.rig, s = this.follow(c, dt, ctx, face), g = this.step.g, span = this.step.span, legs = rig.legs, foot = FOOT;
    // ---- angles ----
    const n = rig.bones.length, R = scratch;
    R.fill(0, 0, n * 3);
    const bob = g.lift * (0.12 + 0.2 * g.run);
    const beat = Math.cos((s.phase - g.duty / 2) * 4 * Math.PI);
    const rock = span ? 0.05 * g.run * Math.sin(s.phase * 2 * Math.PI) : 0;
    // Highest over the planted foot in a walk, lowest in a run; only ever down, so feet stay in reach.
    const body = -g.crouch + s.sink + bob * (beat * (1 - 2 * g.run) - 1) * 0.5 - Math.abs(rock) * span * 0.5;
    const breath = Math.sin(s.time * 1.9);
    const lean = s.pitch + rock - (span ? 0.16 * s.graze : 0);
    R[0] = lean;
    R[2] = span ? 0 : clamp(s.turn * 0.03 * Math.min(1, Math.abs(s.speed) / 3), -0.12, 0.12);
    const legSwing = SWING;
    legSwing[0] = legSwing[1] = 0;
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i]!, hip = rig.bones[leg.upper]!.at, root = rig.bones[0]!.at;
      const a = this.legs[i]![0], b = this.legs[i]![1];
      footAt(g, s.phase + leg.walk + (leg.run - leg.walk) * s.trot, foot);
      // The hip moves when the body tilts about its centre.
      const hy = hip[1] - root[1], hz = hip[2] - root[2];
      const hipY = root[1] + body + hy * Math.cos(lean) - hz * Math.sin(lean), hipZ = root[2] + hy * Math.sin(lean) + hz * Math.cos(lean);
      const hang = (i % 2 ? 0.16 : -0.1) * s.air;
      const ahead2 = foot[0] * (1 - s.air) + hang + (hipZ - hip[2]);
      const below = hipY - (leg.ankle + s.feet[i]! + foot[1]) * (1 - s.air) - (hipY - (a + b) * 0.86) * s.air;
      solveLeg(a, b, ahead2, Math.max(0.05, below), leg.bend, BEND);
      const hipA = BEND[0], knee = BEND[1];
      R[leg.upper * 3] = hipA - lean;
      R[leg.lower * 3] = knee;
      if (leg.foot !== undefined) {
        const p = s.phase + leg.walk + (leg.run - leg.walk) * s.trot, sw = p - Math.floor(p) < g.duty ? 0 : Math.sin(Math.PI * ((p - Math.floor(p) - g.duty) / (1 - g.duty)));
        R[leg.foot * 3] = -(hipA + knee) - sw * (0.35 + 0.5 * g.run) * Math.min(1, g.lift / 0.1) - 0.4 * s.air;
      }
      if (i < 2) legSwing[i] = Math.atan2(foot[0], a + b);
    }
    // ---- the rest of the body ----
    const strike = s.action > 0 ? Math.sin(Math.PI * Math.min(1, (1 - s.action) * 1.4)) : 0;
    const wind = s.action > 0 ? Math.sin(Math.PI * Math.min(1, (1 - s.action) * 3.2)) * (1 - strike) : 0;
    if (rig.chest !== undefined) {
      const k = rig.chest * 3;
      R[k] = -(0.03 + 0.16 * g.run + 0.12 * strike + 0.06 * s.guard) + breath * 0.012;
      R[k + 1] = legSwing[0]! * 0.35 + 0.35 * strike - 0.3 * wind - 0.25 * s.guard;
    }
    if (rig.arms) for (let i = 0; i < rig.arms.length; i++) {
      const arm: { upper: number; lower: number } = rig.arms[i]!, side = i === 0 ? -1 : 1, u = arm.upper * 3, l = arm.lower * 3;
      R[u] = legSwing[1 - i]! * (0.95 + 0.4 * g.run) + breath * 0.02;
      R[u + 2] = side * (0.07 + 0.03 * g.run);
      R[l] = 0.2 + 0.95 * g.run + 0.15 * Math.max(0, legSwing[1 - i]!);
      mix(u, 0.75 - 0.15 * i, s.guard); mix(l, 1.45, s.guard);
      mix(u, -0.2, s.air * 0.6); mix(u + 2, side * 0.6, s.air * 0.8);
      if (i === 1) { mix(u, 2.5, wind); mix(l, 1.1, wind); mix(u, 0.55, strike); mix(l, 0.25, strike); }
    }
    const h = rig.head * 3;
    R[h + 1] = s.lookYaw * (rig.neck === undefined ? 1 : 0.6) - (rig.chest === undefined ? 0 : R[rig.chest * 3 + 1]!);
    R[h] = s.lookPitch - (rig.chest === undefined ? 0 : R[rig.chest * 3]! * 0.8);
    if (rig.neck !== undefined) {
      const k = rig.neck * 3, nod = 0.07 * Math.sin(s.phase * 4 * Math.PI) * Math.min(1, Math.abs(s.speed));
      R[k] = -lean * 0.7 + nod + breath * 0.015 - 2.0 * s.graze - 0.35 * g.run;
      R[k + 1] = s.lookYaw * 0.4;
      R[h] = R[h]! + 0.55 * s.graze + 0.3 * g.run + s.graze * 0.06 * Math.sin(s.time * 7);
    }
    if (rig.tail !== undefined) R[rig.tail * 3 + 1] = 0.35 * Math.sin(s.time * 5 + this.salt) * (0.25 + 0.75 * smooth(Math.sin(s.time * 0.6 + this.salt)));

    // ---- matrices: each bone from its parent, then less its rest position ----
    for (let i = 0; i < n; i++) {
      const bone = rig.bones[i]!, j = i * 3, w = i * 12;
      const sx = Math.sin(R[j]!), cx = Math.cos(R[j]!), sy = Math.sin(R[j + 1]!), cy = Math.cos(R[j + 1]!), sz = Math.sin(R[j + 2]!), cz = Math.cos(R[j + 2]!);
      // Ry · Rx · Rz
      const m0 = cy * cz + sy * sx * sz, m1 = -cy * sz + sy * sx * cz, m2 = sy * cx;
      const m3 = cx * sz, m4 = cx * cz, m5 = -sx;
      const m6 = -sy * cz + cy * sx * sz, m7 = sy * sz + cy * sx * cz, m8 = cy * cx;
      if (bone.parent < 0) {
        W[w] = m0; W[w + 1] = m1; W[w + 2] = m2; W[w + 3] = bone.at[0];
        W[w + 4] = m3; W[w + 5] = m4; W[w + 6] = m5; W[w + 7] = bone.at[1] + body;
        W[w + 8] = m6; W[w + 9] = m7; W[w + 10] = m8; W[w + 11] = bone.at[2];
      } else {
        const p = bone.parent * 12, at = rig.bones[bone.parent]!.at;
        const tx = bone.at[0] - at[0], ty = bone.at[1] - at[1], tz = bone.at[2] - at[2];
        for (let r = 0; r < 12; r += 4) {
          const a = W[p + r]!, b = W[p + r + 1]!, d = W[p + r + 2]!;
          W[w + r] = a * m0 + b * m3 + d * m6;
          W[w + r + 1] = a * m1 + b * m4 + d * m7;
          W[w + r + 2] = a * m2 + b * m5 + d * m8;
          W[w + r + 3] = a * tx + b * ty + d * tz + W[p + r + 3]!;
        }
      }
      for (let r = 0; r < 12; r += 4) {
        const a = W[w + r]!, b = W[w + r + 1]!, d = W[w + r + 2]!;
        out[o + w + r] = a; out[o + w + r + 1] = b; out[o + w + r + 2] = d;
        out[o + w + r + 3] = W[w + r + 3]! - (a * bone.at[0] + b * bone.at[1] + d * bone.at[2]);
      }
    }
  }
}
const scratch = new Float64Array(64 * 3);
/** Shared between calls, so posing allocates nothing; poses are worked out one at a time. */
const FOOT: [number, number] = [0.5, 0.5], BEND: [number, number] = [0.5, 0.5], SWING: [number, number] = [0.5, 0.5];
const mix = (j: number, to: number, w: number) => { scratch[j] = scratch[j]! + (to - scratch[j]!) * w; };
/** How far something eases toward its target in a step of `dt`, with time constant `tau`. */
const easing = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
const W = new Float64Array(64 * 12);

export interface CrowdMember {
  id: string | number;
  input: CharacterInput;
  /** Row of the palette this character's bones are in. */
  row: number;
  /** Row to draw: its own, or past the last of them a baked one. */
  show: number;
  /** Facing as drawn: turns toward the input's yaw at no more than a body can. */
  face: number;
  detailed: boolean;
  /** Frames between poses: 1, 2, 4 or 8. */
  every: number;
  distance: number;
  animator: RigAnimator;
  /** Time not yet animated, s. */
  owed: number;
  posed: boolean;
  seen: number;
}

export interface CrowdView {
  x: number;
  y: number;
  z: number;
  /** Where the camera looks, level. Without it everyone counts as in view. */
  fx?: number;
  fz?: number;
}

export class Crowd {
  readonly rigs: readonly Rig[];
  readonly capacity: number;
  readonly bones: number;
  /** Skin matrices: `bones` × 12 floats a row. */
  readonly palette: Float32Array;
  /** Rows of the palette: one a character, then the poses worked out once (rigs from models). */
  readonly rows: number;
  private bakedFrom: number[] = [];
  readonly members = new Map<string | number, CrowdMember>();
  readonly stats = { characters: 0, detailed: 0, posed: 0, /** Shown by a baked pose. */ baked: 0, held: 0, outOfView: 0, refused: 0 };
  /** Rows written by the last update. */
  readonly dirty: number[] = [];
  private free: number[] = [];
  private frame = 0;
  private made = 0;
  private order: CrowdMember[] = [];

  constructor(rigs: readonly Rig[], capacity = 256) {
    if (!rigs.length || !(capacity > 0)) throw new Error("a crowd needs at least one rig and room for one character");
    this.rigs = rigs;
    this.capacity = capacity;
    this.bones = Math.max(...rigs.map((r) => r.bones.length));
    for (let i = capacity - 1; i >= 0; i--) this.free.push(i);
    let rows = 0;
    for (const r of rigs) { this.bakedFrom.push(capacity + rows); rows += r.baked?.rows ?? 0; }
    const wide = this.bones * BONE_FLOATS;
    this.rows = capacity + rows;
    this.palette = new Float32Array(this.rows * wide);
    rigs.forEach((r, i) => { if (r.baked) for (let k = 0; k < r.baked.rows; k++) this.palette.set(r.baked.data.subarray(k * r.baked.bones * BONE_FLOATS, (k + 1) * r.baked.bones * BONE_FLOATS), (this.bakedFrom[i]! + k) * wide); });
  }

  act(id: string | number): void {
    this.members.get(id)?.animator.act();
  }

  update(list: readonly CharacterInput[], view: CrowdView, dt: number, level: CharacterLevel, ctx: PoseContext = {}): readonly CrowdMember[] {
    const frame = ++this.frame, st = this.stats;
    st.refused = 0;
    // The order is kept from frame to frame, so sorting it again is quick and allocates nothing.
    const order = this.order;
    // Leave first, so their rows are free for who arrives.
    for (let i = 0; i < list.length; i++) { const m = this.members.get(list[i]!.id); if (m) m.seen = frame; }
    for (let i = 0; i < order.length; i++) if (order[i]!.seen !== frame) this.leave(order[i]!);
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!, rig = this.rigs[c.rig];
      let m = this.members.get(c.id);
      if (!rig || !Number.isFinite(c.x + c.y + c.z + c.yaw)) { st.refused++; if (m) this.leave(m); continue; }
      if (m && m.animator.rig !== rig) { m.animator = animatorOf(rig, this.made++); m.posed = false; }
      if (!m) {
        const row = this.free.pop();
        if (row === undefined) { st.refused++; continue; }
        m = { id: c.id, input: c, row, show: row, face: c.yaw, detailed: false, every: 1, distance: 0, animator: animatorOf(rig, this.made++), owed: 0, posed: false, seen: frame };
        this.members.set(c.id, m);
        order.push(m);
      }
      m.input = c;
      const turn = c.yaw - m.face, short = turn - Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
      m.face += clamp(short * Math.min(1, dt * 14), -TURN * dt, TURN * dt);
      m.distance = Math.sqrt((c.x - view.x) ** 2 + (c.y - view.y) ** 2 + (c.z - view.z) ** 2);
    }
    let here = 0;
    for (let i = 0; i < order.length; i++) if (order[i]!.seen === frame) order[here++] = order[i]!;
    if (order.length !== here) order.length = here;
    for (let i = 1; i < here; i++) {
      const m = order[i]!;
      let k = i - 1;
      for (; k >= 0 && before(m, order[k]!); k--) order[k + 1] = order[k]!;
      order[k + 1] = m;
    }
    let near = 0, written = 0;
    st.posed = st.held = st.outOfView = st.baked = 0;
    for (let i = 0; i < here; i++) {
      const m = order[i]!, c = m.input, d = m.distance;
      // 10% of slack, so someone on the line does not change model every frame.
      m.detailed = !!c.protect || (near < level.maxNear && d < level.near * (m.detailed ? 1.1 : 1));
      if (m.detailed) near++;
      m.every = m.detailed ? 1 : d < level.mid ? 2 : d < level.far ? 4 : 8;
      m.owed += dt;
      // Well behind the camera, and too far for its shadow to reach into view.
      const out = !c.protect && d > 12 && view.fx !== undefined && (c.x - view.x) * view.fx + (c.z - view.z) * view.fz! < -0.15 * d;
      const due = !m.posed || (!out && (m.every === 1 || (frame + m.row) % m.every === 0));
      if (!due) { if (out) st.outOfView++; else st.held++; continue; }
      const still = m.detailed || !m.animator.glance ? -1 : m.animator.glance(c, Math.min(m.owed, 0.25), m.face);
      if (still >= 0) {
        m.show = this.bakedFrom[c.rig]! + still;
        m.owed = 0;
        m.posed = true;
        st.baked++;
        continue;
      }
      m.show = m.row;
      // A glance that asked for a pose has already kept the time.
      m.animator.pose(c, m.detailed || !m.animator.glance ? Math.min(m.owed, 0.25) : 0, m.detailed ? ctx : DISTANT, this.palette, m.row * this.bones * BONE_FLOATS, m.face);
      m.owed = 0;
      m.posed = true;
      this.dirty[written++] = m.row;
      st.posed++;
    }
    if (this.dirty.length !== written) this.dirty.length = written;
    st.characters = here;
    st.detailed = near;
    return order;
  }

  private leave(m: CrowdMember): void {
    this.members.delete(m.id);
    this.free.push(m.row);
    m.seen = -1;
  }
}
/** Drawn first: whoever is protected, then the nearest. */
const before = (a: CrowdMember, b: CrowdMember) => (!!a.input.protect === !!b.input.protect ? a.distance < b.distance : !!a.input.protect);
const animatorOf = (rig: Rig, salt: number): RigAnimator => (rig.animate ? rig.animate(salt) : new Animator(rig, salt));
/** Beyond the detailed model: no ground under each foot and no glances, which nobody would see. */
const DISTANT: PoseContext = {};
/** Fastest a body turns, radians a second. */
const TURN = 9;
