/**
 * Waves on a height map's water (slice 62). Pure functions of place and time: the shader draws
 * them and the game asks waterHeight() for the same numbers, so a boat rides the wave you see.
 *
 *  - Open water is a sum of Gerstner waves whose size, not whose rhythm, follows the sea state:
 *    the weather can change without the water jumping.
 *  - Near land the shore field (distance and direction to the shore, depth) takes over: waves turn
 *    to face the land, rise, break and run up the sand. The field is built from the game's own
 *    height function, in a worker where there is one.
 */

export interface WaveSpec {
  /** Turned from the wind's heading, radians. */
  turn: number;
  /** Crest to crest, m. */
  length: number;
  /** Height above rest in the highest sea, m. */
  amp: number;
}
export const WAVES: readonly WaveSpec[] = [
  { turn: 0, length: 46, amp: 0.55 }, { turn: 0.5, length: 29, amp: 0.3 }, { turn: -0.7, length: 17, amp: 0.16 }, { turn: 1.2, length: 9.5, amp: 0.075 }, { turn: -1.5, length: 5.6, amp: 0.04 },
];
/** Where a boat and the shader agree on the surf: crest to crest and seconds between arrivals. */
export const SURF = { length: 13, period: 6, from: 70, full: 16 } as const;
/** How far the crests lean forward; more would fold them over. */
export const LEAN = 0.75;

const TAU = Math.PI * 2;
const ss = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface SeaState {
  /** 0 a calm day, 1 a storm. */
  state: number;
  /** Where the swell travels, radians from +x towards +z. */
  heading: number;
}

/** Share of a wave's full height at a sea state. */
export const swell = (state: number) => 0.16 + 0.84 * Math.min(1, Math.max(0, state));
/** Height of the breakers, and how high the last of a wave runs up the sand, m. */
export const breaker = (state: number) => 0.22 + 0.85 * Math.min(1, Math.max(0, state));
export const runUp = (state: number) => 0.14 + 0.4 * Math.min(1, Math.max(0, state));

/** Wave vectors, heights and phases at a moment: what the shader is given, 4 numbers and a phase each. */
export function waveTable(s: SeaState, seconds: number): { k: Float32Array; phase: Float32Array } {
  const k = new Float32Array(WAVES.length * 4), phase = new Float32Array(WAVES.length), a = swell(s.state);
  WAVES.forEach((w, i) => {
    const n = TAU / w.length, h = s.heading + w.turn;
    k[i * 4] = Math.cos(h) * n;
    k[i * 4 + 1] = Math.sin(h) * n;
    k[i * 4 + 2] = w.amp * a;
    k[i * 4 + 3] = n;
    // Deep water: long waves run faster. Wrapped here, where numbers have room, so a long session stays exact.
    phase[i] = (Math.sqrt(9.81 * n) * seconds) % TAU;
  });
  return { k, phase };
}

/** How the surf's phase shifts along a coast, so it does not arrive as one ruler-straight line. */
export const alongShore = (x: number, z: number) => 1.6 * Math.sin(x * 0.021 + z * 0.013) + 1.1 * Math.sin(z * 0.034 - x * 0.009);

/** The surf's rise at a distance from the shore (positive in the water), m. */
export function surfHeight(d: number, x: number, z: number, seconds: number, state: number): number {
  const th = (TAU * (seconds % (SURF.period * 64))) / SURF.period + alongShore(x, z);
  const env = ss(SURF.from, SURF.full, d) * ss(0.5, 9, d);
  const crest = Math.pow(0.5 + 0.5 * Math.sin((TAU * d) / SURF.length + th), 3);
  return breaker(state) * crest * env + runUp(state) * ss(16, 0, d) * (0.5 + 0.5 * Math.sin(th + 1.45));
}

/** Depth's hold on the open waves: they sink away over the shallows, where the surf takes over. */
export const overDepth = (depth: number) => ss(0, 7, depth);

/** Rise of the open waves at a place, m. `from` leaves out the longest, which a lake has no room for. */
export function waveRise(t: { k: Float32Array; phase: Float32Array }, x: number, z: number, scale = 1, from = 0): number {
  // Crests also move the water sideways, so look for the water that is now over (x, z).
  let px = x, pz = z, y = 0;
  for (let step = 0; step < 4; step++) {
    let dx = 0, dz = 0;
    y = 0;
    for (let i = from; i < t.phase.length; i++) {
      const kx = t.k[i * 4]!, kz = t.k[i * 4 + 1]!, a = t.k[i * 4 + 2]! * scale, n = t.k[i * 4 + 3]!, p = kx * px + kz * pz - t.phase[i]!;
      y += a * Math.sin(p);
      dx += (LEAN * a * kx * Math.cos(p)) / n;
      dz += (LEAN * a * kz * Math.cos(p)) / n;
    }
    px = x - dx;
    pz = z - dz;
  }
  return y;
}

/** A square of sea and shore around a place. Four numbers per node: depth, distance to the shore (negative on land), and the way to land. */
export interface ShoreField {
  x0: number;
  z0: number;
  cell: number;
  size: number;
  level: number;
  data: Float32Array;
  /** The same in half precision, as the texture wants it. */
  half: Uint16Array;
  /** Any shore in it at all. */
  shore: boolean;
}

const bits = new Uint32Array(1), asFloat = new Float32Array(bits.buffer);
/** A number in half precision (16 bits), which every WebGL 2 device can blend between texels. */
export function toHalf(v: number): number {
  asFloat[0] = Math.max(-65000, Math.min(65000, v));
  const b = bits[0]!, sign = (b >>> 16) & 0x8000, e = ((b >>> 23) & 255) - 112, m = b & 0x7fffff;
  if (e <= 0) return e < -10 ? sign : sign | ((m | 0x800000) >> (14 - e));
  return sign | (e << 10) | (m >> 13);
}

/** Builds a ShoreField a little at a time, or all at once in a worker. */
export class ShoreBuilder {
  readonly field: ShoreField;
  private row = 0;
  private height: (x: number, z: number) => number;

  constructor(height: (x: number, z: number) => number, at: { x0: number; z0: number; cell: number; size: number; level: number }) {
    this.height = height;
    this.field = { ...at, data: new Float32Array(at.size * at.size * 4), half: new Uint16Array(at.size * at.size * 4), shore: false };
  }

  /** Returns true when the field is done. */
  step(maxMs = Infinity): boolean {
    const f = this.field, n = f.size, t0 = performance.now();
    while (this.row < n) {
      for (let i = 0, j = this.row; i < n; i++) f.data[(j * n + i) * 4] = f.level - this.height(f.x0 + i * f.cell, f.z0 + j * f.cell);
      this.row++;
      if (performance.now() - t0 > maxMs) return false;
    }
    this.rest ??= this.measure();
    while (!this.rest.next().done) if (performance.now() - t0 > maxMs) return false;
    return true;
  }
  private rest: Generator<void, void, void> | null = null;

  /** Exact distances to the nearest node of the other kind, both ways (Felzenszwalb and Huttenlocher). */
  private *measure(): Generator<void, void, void> {
    const { size: n, cell, data } = this.field, inf = 1e9, sides = [new Float32Array(n * n), new Float32Array(n * n)];
    const v = new Int32Array(n), z = new Float32Array(n + 1), f = new Float32Array(n);
    let wet = 0;
    for (let k = 0; k < n * n; k++) if (data[k * 4]! > 0) wet++;
    this.field.shore = wet > 0 && wet < n * n;
    for (let side = 0; side < 2; side++) {
      const d = sides[side]!;
      for (let k = 0; k < n * n; k++) d[k] = data[k * 4]! > 0 === (side === 0) ? inf : 0;
      const line = (start: number, stride: number) => {
        for (let q = 0; q < n; q++) f[q] = d[start + q * stride]!;
        let k = 0;
        v[0] = 0; z[0] = -inf; z[1] = inf;
        for (let q = 1; q < n; q++) {
          let s = 0;
          do { const r = v[k]!; s = (f[q]! + q * q - (f[r]! + r * r)) / (2 * q - 2 * r); } while (s <= z[k]! && --k > -1);
          k++;
          v[k] = q; z[k] = s; z[k + 1] = inf;
        }
        k = 0;
        for (let q = 0; q < n; q++) {
          while (z[k + 1]! < q) k++;
          d[start + q * stride] = (q - v[k]!) ** 2 + f[v[k]!]!;
        }
      };
      for (let i = 0; i < n; i++) { line(i, n); if (i % 24 === 23) yield; }
      for (let j = 0; j < n; j++) { line(j * n, 1); if (j % 24 === 23) yield; }
    }
    const far = n * cell;
    const raw = new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) raw[k] = data[k * 4]! > 0 ? Math.min(far, (Math.sqrt(sides[0]![k]!) - 0.5) * cell) : -Math.min(far, (Math.sqrt(sides[1]![k]!) - 0.5) * cell);
    // The grid's own steps would show in the surf as a staircase: smooth once.
    const at = (i: number, j: number) => raw[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]!;
    for (let j = 0; j < n; j++) { for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 4;
      data[k + 1] = (4 * at(i, j) + 2 * (at(i - 1, j) + at(i + 1, j) + at(i, j - 1) + at(i, j + 1)) + at(i - 1, j - 1) + at(i + 1, j - 1) + at(i - 1, j + 1) + at(i + 1, j + 1)) / 16;
      const gx = at(i - 2, j) - at(i + 2, j), gz = at(i, j - 2) - at(i, j + 2), l = Math.hypot(gx, gz) || 1;
      data[k + 2] = gx / l;
      data[k + 3] = gz / l;
      for (let c = 0; c < 4; c++) this.field.half[k + c] = toHalf(data[k + c]!);
    } if (j % 12 === 11) yield; }
  }
}

/** Depth, distance and direction at a place, between the nodes; null outside the field. */
export function shoreAt(f: ShoreField, x: number, z: number): { depth: number; distance: number; toX: number; toZ: number } | null {
  const u = (x - f.x0) / f.cell, v = (z - f.z0) / f.cell, i = Math.floor(u), j = Math.floor(v);
  if (i < 0 || j < 0 || i >= f.size - 1 || j >= f.size - 1) return null;
  const a = u - i, b = v - j, k = (j * f.size + i) * 4, r = f.size * 4;
  const m = (c: number) => (f.data[k + c]! * (1 - a) + f.data[k + 4 + c]! * a) * (1 - b) + (f.data[k + r + c]! * (1 - a) + f.data[k + r + 4 + c]! * a) * b;
  return { depth: m(0), distance: m(1), toX: m(2), toZ: m(3) };
}

/** The nearest point of the waterline within `reach` m, for the sound of the surf. */
export function nearestShore(f: ShoreField, x: number, z: number, reach = 160): { x: number; z: number; distance: number } | null {
  if (!f.shore) return null;
  const ci = Math.round((x - f.x0) / f.cell), cj = Math.round((z - f.z0) / f.cell), r = Math.ceil(reach / f.cell);
  let best = reach * reach, at: { x: number; z: number; distance: number } | null = null;
  for (let j = Math.max(0, cj - r); j <= Math.min(f.size - 1, cj + r); j++) for (let i = Math.max(0, ci - r); i <= Math.min(f.size - 1, ci + r); i++) {
    const d = f.data[(j * f.size + i) * 4 + 1]!;
    if (d <= 0 || d > f.cell * 1.6) continue;
    const px = f.x0 + i * f.cell, pz = f.z0 + j * f.cell, q = (px - x) ** 2 + (pz - z) ** 2;
    if (q < best) { best = q; at = { x: px, z: pz, distance: Math.sqrt(q) }; }
  }
  return at;
}

// ---------- bodies of water a game names ----------

export interface WaterBodyInput {
  kind: "sea" | "lake" | "river" | "pool";
  name?: string;
  /** Surface at rest, m. A river's path may give its own. */
  level: number;
  /** A lake's or pool's edge: corners, or a circle. The ground hides what lies beyond the bank. The sea has none: it is everywhere below its level. */
  outline?: readonly (readonly [number, number])[] | { x: number; z: number; r: number };
  /** A river's middle, downstream: x, z and, where it falls, the level there. */
  path?: readonly (readonly [number, number, number?])[];
  /** A river's width, m. */
  width?: number;
  /** A river's speed, m/s. */
  flow?: number;
  /**
   * For a river whose bed the game has not cut into its ground: the water follows the ground from
   * bank to bank and looks this deep, m, in the middle. `level` is then its height over the ground.
   */
  drape?: number;
  shallow?: string;
  deep?: string;
}

export interface BodyShape {
  bounds: [number, number, number, number];
  /** x, y, z per vertex. */
  positions: Float32Array;
  /** Depth of the water under each vertex. */
  depth: Float32Array;
  /** Which way and how fast the water there moves, m/s. */
  flow: Float32Array;
  indices: Uint32Array;
}

export function bodyBounds(b: WaterBodyInput): [number, number, number, number] {
  if (b.path) {
    const w = (b.width ?? 6) / 2, xs = b.path.map((p) => p[0]), zs = b.path.map((p) => p[1]);
    return [Math.min(...xs) - w, Math.min(...zs) - w, Math.max(...xs) + w, Math.max(...zs) + w];
  }
  const o = b.outline;
  if (!o) return [-Infinity, -Infinity, Infinity, Infinity];
  if ("r" in o) return [o.x - o.r, o.z - o.r, o.x + o.r, o.z + o.r];
  const xs = o.map((p) => p[0]), zs = o.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}

export function insideOutline(o: NonNullable<WaterBodyInput["outline"]>, x: number, z: number): boolean {
  if ("r" in o) return Math.hypot(x - o.x, z - o.z) <= o.r;
  let inside = false;
  for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
    const a = o[i]!, b = o[j]!;
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** The nearest place on a river's middle: how far to the side, its level and its heading. */
export function alongRiver(b: WaterBodyInput, x: number, z: number): { side: number; level: number; fx: number; fz: number } | null {
  let best = Infinity, out: { side: number; level: number; fx: number; fz: number } | null = null;
  const p = b.path!;
  for (let i = 0; i + 1 < p.length; i++) {
    const a = p[i]!, c = p[i + 1]!, dx = c[0] - a[0], dz = c[1] - a[1], l2 = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)), d = Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
    if (d < best) {
      const l = Math.sqrt(l2), y0 = a[2] ?? b.level, y1 = c[2] ?? b.level;
      best = d;
      out = { side: d, level: y0 + (y1 - y0) * t, fx: dx / l, fz: dz / l };
    }
  }
  return out;
}

/** The surface of a lake, pool or river as a mesh, a part at a time. Finished when it returns a shape. */
export const shapeBody = (b: WaterBodyInput, height: (x: number, z: number) => number, cells = 64): Generator<void, BodyShape, void> => shapeParts(b, height, cells);

function* shapeParts(b: WaterBodyInput, height: (x: number, z: number) => number, cells: number): Generator<void, BodyShape, void> {
  const bounds = bodyBounds(b), pos: number[] = [], depth: number[] = [], flow: number[] = [], idx: number[] = [];
  const add = (x: number, y: number, z: number, fx = 0, fz = 0, deep = y - height(x, z)) => { pos.push(x, y, z); depth.push(deep); flow.push(fx, fz); return depth.length - 1; };
  if (b.path) {
    const w = (b.width ?? 6) / 2, speed = b.flow ?? 1.2, across = 6, p = b.path, rows: { x: number; z: number; y: number }[] = [];
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i]!, c = p[i + 1]!, n = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / Math.max(2, w * 0.7)));
      for (let k = i ? 1 : 0; k <= n; k++) { const t = k / n, y0 = a[2] ?? b.level; rows.push({ x: a[0] + (c[0] - a[0]) * t, z: a[1] + (c[1] - a[1]) * t, y: y0 + ((c[2] ?? b.level) - y0) * t }); }
    }
    for (let r = 0; r < rows.length; r++) {
      const q = rows[r]!, e = rows[Math.min(r + 1, rows.length - 1)]!, s = rows[Math.max(0, r - 1)]!, l = Math.hypot(e.x - s.x, e.z - s.z) || 1, fx = (e.x - s.x) / l, fz = (e.z - s.z) / l;
      for (let a = 0; a <= across; a++) {
        const u = (a / across) * 2 - 1, still = 1 - 0.6 * u * u;
        const x = q.x - fz * w * u, z = q.z + fx * w * u, rim = 1 - u * u * u * u;
        const v = b.drape ? add(x, height(x, z) + b.level * rim, z, fx * speed * still, fz * speed * still, b.drape * (1 - u * u)) : add(x, q.y, z, fx * speed * still, fz * speed * still);
        if (r && a) idx.push(v - across - 2, v - 1, v - across - 1, v - across - 1, v - 1, v);
      }
      if (r % 8 === 7) yield;
    }
    // Which way a triangle faces depends on the turn of the path: make every one face up.
    for (let i = 0; i < idx.length; i += 3) {
      const [a, c, d] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3];
      if ((pos[c + 2]! - pos[a + 2]!) * (pos[d]! - pos[a]!) - (pos[c]! - pos[a]!) * (pos[d + 2]! - pos[a + 2]!) < 0) [idx[i + 1], idx[i + 2]] = [idx[i + 2]!, idx[i + 1]!];
    }
  } else {
    const [x0, z0, x1, z1] = bounds, n = Math.max(4, Math.min(cells, Math.ceil(Math.max(x1 - x0, z1 - z0) / 1.2))), sx = (x1 - x0) / n, sz = (z1 - z0) / n, o = b.outline;
    const vert = new Int32Array((n + 1) * (n + 1)).fill(-1), inside = new Uint8Array((n + 1) * (n + 1));
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) inside[j * (n + 1) + i] = !o || insideOutline(o, x0 + i * sx, z0 + j * sz) ? 1 : 0;
      if (j % 8 === 7) yield;
    }
    const v = (i: number, j: number) => { const k = j * (n + 1) + i; return vert[k]! < 0 ? (vert[k] = add(x0 + i * sx, b.level, z0 + j * sz)) : vert[k]!; };
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * (n + 1) + i;
        if (!(inside[k] || inside[k + 1] || inside[k + n + 1] || inside[k + n + 2])) continue;
        const a = v(i, j), c = v(i + 1, j), d = v(i, j + 1), e = v(i + 1, j + 1);
        idx.push(a, d, c, c, d, e);
      }
      yield;
    }
  }
  return { bounds, positions: new Float32Array(pos), depth: new Float32Array(depth), flow: new Float32Array(flow), indices: new Uint32Array(idx) };
}
