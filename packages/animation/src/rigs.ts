/**
 * Character rigs as data (slices 15, 16 and 47): bones, legs, body parts and gear, and the skinned
 * mesh made from them. A new creature is a new table, not new code.
 *
 *  - A rig faces -z, stands on y = 0 and is described at rest, so every bone's rest rotation is the
 *    identity and a skin matrix is the bone's pose less its rest position.
 *  - Parts are tubes along a path. Each ring hangs on one bone or is shared by two, so knees and
 *    elbows bend smoothly.
 *  - Gear (a hat, a pack, wool, antlers) is in the same mesh, marked with a bit; each character's
 *    mask says what it wears. A crowd in different clothes is still one mesh and one draw.
 */

export interface Bone {
  name: string;
  parent: number;
  /** Rest position in the character's space, m. */
  at: [number, number, number];
}

export interface Leg {
  /** Bones from the hip down; the foot bone is optional. */
  upper: number;
  lower: number;
  foot?: number;
  /** Height of the ankle (or hoof) above the ground at rest. */
  ankle: number;
  /** 1: the knee points forward; -1: back. */
  bend: 1 | -1;
  /** Where in the cycle this leg lands, walking and running. */
  walk: number;
  run: number;
  /** Length above and below the knee, when it is not the height between the bones. */
  length?: [number, number];
}

/** x, y, z, radius across, radius along, bone, then optionally a second bone and its weight. */
export type Ring = [number, number, number, number, number, number, number?, number?];

export interface Part {
  path: Ring[];
  color: string;
  /** How much of the character's own colour this part takes, 0 to 1. */
  tint?: number;
  /** Gear number (from 1): drawn only for characters whose mask has bit `gear - 1`. */
  gear?: number;
  /** Left out of the simple model. */
  fine?: boolean;
  /** Ends cut nearly flat instead of rounded: a brim, a lid. */
  flat?: boolean;
}

export interface Rig {
  name: string;
  bones: Bone[];
  legs: Leg[];
  parts: Part[];
  /** Bones the animator moves by role. */
  chest?: number;
  neck?: number;
  head: number;
  arms?: { upper: number; lower: number }[];
  tail?: number;
  /** Steps a second at a standstill, and how much they quicken per m/s. */
  cadence: [number, number];
  /** Speed at which a walk has become a run, m/s. */
  runAt: number;
  lift: number;
  /** How far the hips sink, standing and running, m. */
  crouch: [number, number];
  /** Share of a step the foot is on the ground, walking and running. */
  duty: [number, number];
  /** Seconds one dig or strike takes; 0.55 when left out. */
  actTime?: number;
  /** A rig from a model file brings its own mesh and its own animator. */
  mesh?: (simple: boolean) => RigMesh;
  animate?: (salt: number) => RigAnimator;
  /** Poses worked out once, for characters too far away to need their own. */
  baked?: { rows: number; data: Float32Array; bones: number };
}

/** What a crowd needs of an animator (packages/animation/src/characters.ts). */
export interface RigAnimator {
  readonly rig: Rig;
  act(): void;
  pose(c: any, dt: number, ctx: any, out: Float32Array, o: number, face?: number): void;
  /** Keeps time and returns the baked row that shows this moment, or -1 when it needs a pose of its own. */
  glance?(c: any, dt: number, face: number): number;
}

const SKIN = "#c98d68", CLOTH = "#39465c", BOOT = "#2e2620", LEATHER = "#7a5433";

const arm = (s: number, u: number, l: number): Part[] => [
  { color: "#ffffff", tint: 1, path: [[0.175 * s, 1.425, 0, 0.068, 0.074, u], [0.23 * s, 1.3, 0, 0.055, 0.06, u], [0.245 * s, 1.16, 0, 0.047, 0.05, u, l, 0.5], [0.25 * s, 1.04, -0.005, 0.043, 0.046, l]] },
  { color: SKIN, path: [[0.25 * s, 1.05, -0.005, 0.036, 0.038, l], [0.255 * s, 0.94, -0.01, 0.03, 0.033, l], [0.255 * s, 0.87, -0.015, 0.032, 0.045, l]] },
];
const leg = (s: number, u: number, l: number, f: number): Part[] => [
  { color: CLOTH, path: [[0.1 * s, 0.95, 0, 0.088, 0.095, 0, u, 0.5], [0.1 * s, 0.8, 0, 0.08, 0.088, u], [0.1 * s, 0.52, -0.005, 0.06, 0.064, u, l, 0.4], [0.1 * s, 0.44, 0, 0.057, 0.062, u, l, 0.75], [0.1 * s, 0.24, 0.005, 0.052, 0.056, l]] },
  { color: BOOT, path: [[0.1 * s, 0.28, 0.005, 0.058, 0.064, l], [0.1 * s, 0.1, 0.01, 0.046, 0.054, l, f, 0.5], [0.1 * s, 0.05, 0.01, 0.048, 0.06, f]] },
  { color: BOOT, path: [[0.1 * s, 0.045, 0.06, 0.045, 0.042, f], [0.1 * s, 0.045, -0.06, 0.05, 0.042, f], [0.1 * s, 0.035, -0.14, 0.042, 0.03, f]] },
];

/** A person, 1.78 m. Gear: 1 hat, 2 pack, 3 hair, 4 shovel. */
export const PERSON: Rig = {
  name: "person",
  bones: [
    { name: "pelvis", parent: -1, at: [0, 0.94, 0] },
    { name: "chest", parent: 0, at: [0, 1.08, 0] },
    { name: "head", parent: 1, at: [0, 1.5, 0] },
    { name: "arm L", parent: 1, at: [-0.2, 1.42, 0] },
    { name: "forearm L", parent: 3, at: [-0.245, 1.16, 0] },
    { name: "arm R", parent: 1, at: [0.2, 1.42, 0] },
    { name: "forearm R", parent: 5, at: [0.245, 1.16, 0] },
    { name: "thigh L", parent: 0, at: [-0.1, 0.92, 0] },
    { name: "shin L", parent: 7, at: [-0.1, 0.48, 0] },
    { name: "foot L", parent: 8, at: [-0.1, 0.07, 0] },
    { name: "thigh R", parent: 0, at: [0.1, 0.92, 0] },
    { name: "shin R", parent: 10, at: [0.1, 0.48, 0] },
    { name: "foot R", parent: 11, at: [0.1, 0.07, 0] },
  ],
  legs: [
    { upper: 7, lower: 8, foot: 9, ankle: 0.07, bend: 1, walk: 0, run: 0 },
    { upper: 10, lower: 11, foot: 12, ankle: 0.07, bend: 1, walk: 0.5, run: 0.5 },
  ],
  chest: 1,
  head: 2,
  arms: [{ upper: 3, lower: 4 }, { upper: 5, lower: 6 }],
  cadence: [0.85, 0.2],
  runAt: 3.2,
  lift: 0.12,
  crouch: [0.012, 0.09],
  duty: [0.6, 0.3],
  parts: [
    { color: CLOTH, path: [[0, 0.88, 0, 0.13, 0.1, 0], [0, 0.97, 0, 0.155, 0.11, 0], [0, 1.04, 0, 0.145, 0.1, 0, 1, 0.5]] },
    { color: "#ffffff", tint: 1, path: [[0, 1.0, 0, 0.15, 0.107, 0, 1, 0.4], [0, 1.12, 0, 0.15, 0.105, 1], [0, 1.3, 0, 0.19, 0.12, 1], [0, 1.41, 0, 0.18, 0.11, 1], [0, 1.465, 0, 0.12, 0.085, 1], [0, 1.5, 0, 0.065, 0.062, 1]] },
    { color: SKIN, path: [[0, 1.46, 0, 0.05, 0.052, 1, 2, 0.5], [0, 1.54, -0.005, 0.052, 0.056, 2]] },
    { color: SKIN, path: [[0, 1.56, -0.02, 0.058, 0.066, 2], [0, 1.62, -0.015, 0.082, 0.096, 2], [0, 1.69, -0.005, 0.085, 0.1, 2], [0, 1.745, 0, 0.062, 0.076, 2]] },
    { color: "#241a14", fine: true, path: [[-0.034, 1.655, -0.104, 0.011, 0.012, 2], [-0.034, 1.64, -0.104, 0.011, 0.012, 2]] },
    { color: "#241a14", fine: true, path: [[0.034, 1.655, -0.104, 0.011, 0.012, 2], [0.034, 1.64, -0.104, 0.011, 0.012, 2]] },
    ...arm(-1, 3, 4), ...arm(1, 5, 6), ...leg(-1, 7, 8, 9), ...leg(1, 10, 11, 12),
    { gear: 1, flat: true, color: LEATHER, path: [[0, 1.715, -0.01, 0.17, 0.18, 2], [0, 1.73, -0.01, 0.17, 0.18, 2]] },
    { gear: 1, flat: true, color: LEATHER, path: [[0, 1.725, -0.005, 0.095, 0.11, 2], [0, 1.82, -0.005, 0.075, 0.09, 2]] },
    { gear: 2, color: "#6b5a3c", path: [[0, 1.08, 0.16, 0.12, 0.07, 1], [0, 1.4, 0.16, 0.13, 0.075, 1]] },
    { gear: 3, color: "#4a2f1d", path: [[0, 1.6, 0.035, 0.085, 0.075, 2], [0, 1.7, 0.02, 0.094, 0.1, 2], [0, 1.765, 0.01, 0.066, 0.075, 2]] },
    { gear: 4, color: "#8b6b43", path: [[0.255, 0.87, 0.35, 0.016, 0.016, 6], [0.255, 0.87, -0.5, 0.016, 0.016, 6]] },
    { gear: 4, color: "#9aa3ab", path: [[0.255, 0.87, -0.5, 0.075, 0.02, 6], [0.255, 0.87, -0.72, 0.06, 0.012, 6]] },
  ],
};

const limb = (x: number, z: number, u: number, l: number): Part[] => [
  { color: "#ddd6cd", tint: 1, path: [[x, 0.7, z, 0.055, 0.08, 0, u, 0.5], [x, 0.55, z, 0.045, 0.06, u], [x, 0.34, z, 0.032, 0.036, u, l, 0.5], [x, 0.12, z, 0.024, 0.026, l]] },
  { color: "#2b241d", path: [[x, 0.13, z, 0.026, 0.028, l], [x, 0.035, z - 0.01, 0.031, 0.038, l]] },
];

/** A grazing animal, 0.85 m at the shoulder. Gear: 1 wool, 2 antlers. */
export const GRAZER: Rig = {
  name: "grazer",
  bones: [
    { name: "body", parent: -1, at: [0, 0.74, 0] },
    { name: "neck", parent: 0, at: [0, 0.82, -0.4] },
    { name: "head", parent: 1, at: [0, 1.12, -0.6] },
    { name: "tail", parent: 0, at: [0, 0.82, 0.46] },
    { name: "fore L", parent: 0, at: [-0.11, 0.64, -0.32] },
    { name: "fore shin L", parent: 4, at: [-0.11, 0.33, -0.32] },
    { name: "fore R", parent: 0, at: [0.11, 0.64, -0.32] },
    { name: "fore shin R", parent: 6, at: [0.11, 0.33, -0.32] },
    { name: "hind L", parent: 0, at: [-0.11, 0.64, 0.32] },
    { name: "hind shin L", parent: 8, at: [-0.11, 0.33, 0.32] },
    { name: "hind R", parent: 0, at: [0.11, 0.64, 0.32] },
    { name: "hind shin R", parent: 10, at: [0.11, 0.33, 0.32] },
  ],
  legs: [
    { upper: 4, lower: 5, ankle: 0.02, bend: -1, walk: 0.25, run: 0.5 },
    { upper: 6, lower: 7, ankle: 0.02, bend: -1, walk: 0.75, run: 1 },
    { upper: 8, lower: 9, ankle: 0.02, bend: 1, walk: 0, run: 0 },
    { upper: 10, lower: 11, ankle: 0.02, bend: 1, walk: 0.5, run: 0.5 },
  ],
  neck: 1,
  head: 2,
  tail: 3,
  cadence: [0.9, 0.35],
  runAt: 2.5,
  lift: 0.09,
  crouch: [0.012, 0.085],
  duty: [0.62, 0.35],
  parts: [
    { color: "#ffffff", tint: 1, path: [[0, 0.76, 0.46, 0.1, 0.12, 0], [0, 0.75, 0.3, 0.165, 0.19, 0], [0, 0.73, 0, 0.175, 0.2, 0], [0, 0.75, -0.3, 0.155, 0.2, 0], [0, 0.79, -0.44, 0.09, 0.13, 0, 1, 0.5]] },
    { color: "#ffffff", tint: 1, path: [[0, 0.78, -0.36, 0.09, 0.13, 0, 1, 0.5], [0, 0.96, -0.5, 0.07, 0.09, 1], [0, 1.12, -0.6, 0.056, 0.068, 1, 2, 0.5]] },
    { color: "#e6ded4", tint: 0.9, path: [[0, 1.16, -0.57, 0.06, 0.066, 2], [0, 1.145, -0.68, 0.062, 0.066, 2], [0, 1.09, -0.81, 0.038, 0.04, 2]] },
    { color: "#2b241d", fine: true, path: [[0, 1.08, -0.83, 0.03, 0.028, 2], [0, 1.07, -0.845, 0.024, 0.022, 2]] },
    { color: "#14100c", fine: true, path: [[-0.056, 1.17, -0.67, 0.012, 0.014, 2], [-0.056, 1.155, -0.67, 0.012, 0.014, 2]] },
    { color: "#14100c", fine: true, path: [[0.056, 1.17, -0.67, 0.012, 0.014, 2], [0.056, 1.155, -0.67, 0.012, 0.014, 2]] },
    { color: "#ffffff", tint: 0.8, fine: true, path: [[-0.05, 1.19, -0.58, 0.02, 0.012, 2], [-0.15, 1.22, -0.56, 0.028, 0.01, 2]] },
    { color: "#ffffff", tint: 0.8, fine: true, path: [[0.05, 1.19, -0.58, 0.02, 0.012, 2], [0.15, 1.22, -0.56, 0.028, 0.01, 2]] },
    { color: "#ffffff", tint: 0.9, path: [[0, 0.83, 0.45, 0.028, 0.03, 3], [0, 0.72, 0.55, 0.03, 0.03, 3]] },
    ...limb(-0.11, -0.32, 4, 5), ...limb(0.11, -0.32, 6, 7), ...limb(-0.11, 0.32, 8, 9), ...limb(0.11, 0.32, 10, 11),
    { gear: 1, color: "#f4efe2", path: [[0, 0.8, 0.47, 0.14, 0.15, 0], [0, 0.79, 0.28, 0.225, 0.235, 0], [0, 0.77, 0, 0.235, 0.24, 0], [0, 0.79, -0.28, 0.215, 0.24, 0], [0, 0.84, -0.45, 0.12, 0.15, 0, 1, 0.5]] },
    { gear: 1, color: "#f4efe2", path: [[0, 1.2, -0.56, 0.06, 0.05, 2], [0, 1.215, -0.64, 0.05, 0.04, 2]] },
    { gear: 2, color: "#b59a74", path: [[-0.03, 1.2, -0.6, 0.014, 0.014, 2], [-0.1, 1.36, -0.57, 0.012, 0.012, 2], [-0.2, 1.48, -0.62, 0.008, 0.008, 2]] },
    { gear: 2, color: "#b59a74", path: [[0.03, 1.2, -0.6, 0.014, 0.014, 2], [0.1, 1.36, -0.57, 0.012, 0.012, 2], [0.2, 1.48, -0.62, 0.008, 0.008, 2]] },
  ],
};

export interface RigMesh {
  position: Float32Array;
  normal: Float32Array;
  /** Linear-light base colour. */
  color: Float32Array;
  /** Bone, second bone, weight of the second, tint. */
  skin: Float32Array;
  /** Gear number, 0 for the body. */
  gear: Float32Array;
  index: Uint32Array;
  /** Indices before this one are the body; the rest is gear. */
  bodyIndices: number;
}

const linear = (c: string, i: number) => {
  const v = parseInt(c.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** The skinned mesh of a rig: `sides` points round each ring; simple leaves the fine parts out. */
export function rigMesh(rig: Rig, sides: number, simple = false): RigMesh {
  if (rig.mesh) return rig.mesh(simple);
  const pos: number[] = [], nor: number[] = [], col: number[] = [], skin: number[] = [], gear: number[] = [], idx: number[] = [];
  const parts = rig.parts.filter((p) => !(simple && p.fine));
  let bodyIndices = 0;
  for (const part of [...parts.filter((p) => !p.gear), ...parts.filter((p) => p.gear)]) {
    const rgb = [linear(part.color, 0), linear(part.color, 1), linear(part.color, 2)];
    const first = pos.length / 3, path = part.path, n = path.length;
    const put = (x: number, y: number, z: number, r: Ring) => {
      pos.push(x, y, z);
      nor.push(0, 0, 0);
      col.push(...rgb);
      skin.push(r[5], r[6] ?? r[5], r[6] === undefined ? 0 : r[7]!, part.tint ?? 0);
      gear.push(part.gear ?? 0);
    };
    // Rounded ends: a smaller ring past each end (detailed only), then a point.
    const rings: { c: number[]; a: number[]; b: number[]; ra: number; rb: number; r: Ring }[] = [];
    let tip0: number[] = [], tip1: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = path[i]!, q = path[Math.min(i + 1, n - 1)]!, o = path[Math.max(i - 1, 0)]!;
      let t = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
      const l = Math.hypot(...t) || 1;
      t = t.map((v) => v / l);
      // Across: the x axis, made square to the path (or z where the path runs along x).
      const e = Math.abs(t[0]!) < 0.9 ? [1, 0, 0] : [0, 0, 1];
      const d = e[0]! * t[0]! + e[1]! * t[1]! + e[2]! * t[2]!;
      let a = e.map((v, k) => v - d * t[k]!);
      const al = Math.hypot(...a);
      a = a.map((v) => v / al);
      const b = [t[1]! * a[2]! - t[2]! * a[1]!, t[2]! * a[0]! - t[0]! * a[2]!, t[0]! * a[1]! - t[1]! * a[0]!];
      const ring = { c: [p[0], p[1], p[2]], a, b, ra: p[3], rb: p[4], r: p };
      const end = Math.min(p[3], p[4]) * (part.flat ? 0.08 : 1);
      const out = (s: number) => ring.c.map((v, k) => v + t[k]! * s * end);
      if (i === 0) {
        tip0 = out(simple ? -0.5 : -0.8);
        if (!simple) rings.push({ ...ring, c: out(-0.5), ra: p[3] * 0.75, rb: p[4] * 0.75 });
      }
      rings.push(ring);
      if (i === n - 1) {
        tip1 = out(simple ? 0.5 : 0.8);
        if (!simple) rings.push({ ...ring, c: out(0.5), ra: p[3] * 0.75, rb: p[4] * 0.75 });
      }
    }
    for (const g of rings) for (let s = 0; s < sides; s++) {
      const w = (s / sides) * Math.PI * 2, ca = Math.cos(w) * g.ra, sb = Math.sin(w) * g.rb;
      put(g.c[0]! + g.a[0]! * ca + g.b[0]! * sb, g.c[1]! + g.a[1]! * ca + g.b[1]! * sb, g.c[2]! + g.a[2]! * ca + g.b[2]! * sb, g.r);
    }
    const t0 = pos.length / 3;
    put(tip0[0]!, tip0[1]!, tip0[2]!, path[0]!);
    put(tip1[0]!, tip1[1]!, tip1[2]!, path[n - 1]!);
    const from = idx.length, last = first + (rings.length - 1) * sides;
    for (let i = 0; i < rings.length - 1; i++) for (let s = 0; s < sides; s++) {
      const a = first + i * sides + s, b = first + i * sides + ((s + 1) % sides);
      idx.push(a, b, a + sides, b, b + sides, a + sides);
    }
    for (let s = 0; s < sides; s++) {
      const k = (s + 1) % sides;
      idx.push(t0, first + k, first + s, t0 + 1, last + s, last + k);
    }
    for (let i = from; i < idx.length; i += 3) {
      const [a, b, c] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3] as const;
      const ux = pos[b]! - pos[a]!, uy = pos[b + 1]! - pos[a + 1]!, uz = pos[b + 2]! - pos[a + 2]!;
      const vx = pos[c]! - pos[a]!, vy = pos[c + 1]! - pos[a + 1]!, vz = pos[c + 2]! - pos[a + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, b, c]) { nor[k] = nor[k]! + nx; nor[k + 1] = nor[k + 1]! + ny; nor[k + 2] = nor[k + 2]! + nz; }
    }
    if (!part.gear) bodyIndices = idx.length;
  }
  for (let i = 0; i < nor.length; i += 3) {
    const l = Math.hypot(nor[i]!, nor[i + 1]!, nor[i + 2]!) || 1;
    nor[i] = nor[i]! / l; nor[i + 1] = nor[i + 1]! / l; nor[i + 2] = nor[i + 2]! / l;
  }
  return {
    position: new Float32Array(pos), normal: new Float32Array(nor), color: new Float32Array(col), skin: new Float32Array(skin),
    gear: new Float32Array(gear), index: new Uint32Array(idx), bodyIndices,
  };
}
