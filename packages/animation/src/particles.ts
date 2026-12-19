/**
 * Particles (slices 16 and 47): what dust, dirt, sparks, smoke, spray and fire are, and how many
 * of them a frame may hold. No drawing here: the renderer (packages/renderer/src/particles.ts)
 * turns these records into pixels.
 *
 *  - Nothing is simulated. A particle's whole flight is fixed the moment it is born (start,
 *    velocity, wind, when it meets the ground), so where it is at any time is one formula,
 *    `particleAt`, and the GPU can work it out alone. A living particle costs no processor time
 *    and no upload; only a new one is written, once.
 *  - The number alive never passes the level's cap, and the bursts in flight come from the capped
 *    EffectPool. What does not fit is trimmed, taken from something less important, or refused,
 *    and each is counted.
 *  - An important effect (a hit on your target) always shows at least its smallest readable number.
 *  - Presentation only: nothing here moves, hides or hits anything.
 */
import { EffectPool } from "./index.ts";

export interface EffectKind {
  name: string;
  /** soft: a lit puff; chunk: a lump that lands and lies; streak: drawn along its path. */
  shape: "soft" | "chunk" | "streak";
  /** Particles in one burst at full share, and the fewest that still read as this effect. */
  count: number;
  least: number;
  /** Seconds alive, shortest and longest. */
  life: [number, number];
  /** Radius at birth and at the end, m. */
  size: [number, number];
  /** Speed along the burst's direction, and any way at all, m/s. */
  speed: [number, number];
  spread: number;
  /** Radius of the place it starts in, m. */
  from: number;
  /** m/s², down (negative rises). */
  gravity: number;
  /** How fast the air stops it, 1/s. */
  drag: number;
  /** Share of the wind it takes on. */
  wind: number;
  /** Colour at birth and at the end. */
  color: [string, string];
  alpha: number;
  /** 0: lit like the world and covers what is behind; above 0: gives off light, this bright. */
  glow: number;
  /** Not started further away than this, m (important ones always are). */
  range: number;
  /** Who gives way when there is no room: the lower. */
  weight: number;
  /** Stops at the ground. */
  lands?: boolean;
}

/** The effects the showcase uses. A game adds its own rows; the renderer reads the table. */
export const EFFECTS: readonly EffectKind[] = [
  { name: "dirt", shape: "chunk", count: 70, least: 10, life: [1.2, 3], size: [0.045, 0.03], speed: [2, 6], spread: 2.2, from: 0.9, gravity: 9.8, drag: 0.3, wind: 0.02, color: ["#6b4a2c", "#5a3e26"], alpha: 1, glow: 0, range: 90, weight: 4, lands: true },
  { name: "dust", shape: "soft", count: 22, least: 4, life: [0.8, 2.2], size: [0.2, 1.05], speed: [0.2, 1.1], spread: 0.9, from: 0.8, gravity: -0.12, drag: 1.6, wind: 0.5, color: ["#a8946c", "#bcae8c"], alpha: 0.2, glow: 0, range: 120, weight: 2 },
  { name: "hoof dust", shape: "soft", count: 5, least: 1, life: [0.5, 1.4], size: [0.1, 0.5], speed: [0.2, 0.8], spread: 0.45, from: 0.15, gravity: -0.1, drag: 2, wind: 0.5, color: ["#b59a72", "#c9b594"], alpha: 0.3, glow: 0, range: 70, weight: 1 },
  { name: "snow puff", shape: "soft", count: 18, least: 3, life: [0.6, 1.6], size: [0.12, 0.6], speed: [0.5, 2], spread: 1, from: 0.5, gravity: 1.4, drag: 2.2, wind: 0.8, color: ["#eef3f8", "#f8fbff"], alpha: 0.5, glow: 0, range: 90, weight: 2 },
  { name: "splash", shape: "streak", count: 34, least: 6, life: [0.35, 0.9], size: [0.018, 0.012], speed: [1.5, 4], spread: 1.3, from: 0.3, gravity: 9.8, drag: 0.2, wind: 0.05, color: ["#d8e8f2", "#eef6fb"], alpha: 0.75, glow: 0, range: 80, weight: 3, lands: true },
  { name: "spark", shape: "streak", count: 44, least: 8, life: [0.2, 0.65], size: [0.016, 0.005], speed: [1.5, 6], spread: 4, from: 0.06, gravity: 9.8, drag: 0.9, wind: 0, color: ["#ffd79a", "#ff5a14"], alpha: 1, glow: 7, range: 120, weight: 8, lands: true },
  { name: "flame", shape: "soft", count: 1, least: 1, life: [0.4, 0.95], size: [0.34, 0.08], speed: [0.7, 1.4], spread: 0.2, from: 0.2, gravity: -2.4, drag: 0.8, wind: 0.2, color: ["#ffb04a", "#ff3406"], alpha: 0.5, glow: 2.4, range: 220, weight: 6 },
  { name: "ember", shape: "streak", count: 1, least: 1, life: [1, 2.8], size: [0.013, 0.005], speed: [0.8, 2], spread: 0.5, from: 0.2, gravity: -0.6, drag: 0.7, wind: 0.7, color: ["#ffb050", "#ff3a08"], alpha: 1, glow: 5, range: 90, weight: 3 },
  { name: "smoke", shape: "soft", count: 1, least: 1, life: [2.5, 5], size: [0.22, 1.5], speed: [0.6, 1.1], spread: 0.16, from: 0.15, gravity: -0.35, drag: 0.35, wind: 0.6, color: ["#5c5853", "#9c9a97"], alpha: 0.22, glow: 0, range: 320, weight: 3 },
  { name: "mist", shape: "soft", count: 1, least: 1, life: [1.4, 3.4], size: [0.5, 2.1], speed: [0.4, 1.4], spread: 0.8, from: 1.6, gravity: 0.1, drag: 0.9, wind: 0.5, color: ["#e4eef4", "#f2f7fa"], alpha: 0.2, glow: 0, range: 420, weight: 3 },
  { name: "leaf", shape: "chunk", count: 1, least: 1, life: [5, 9], size: [0.035, 0.035], speed: [0, 0.2], spread: 0.35, from: 2, gravity: 1.3, drag: 1.6, wind: 0.9, color: ["#7d8a34", "#a07a2c"], alpha: 1, glow: 0, range: 60, weight: 1, lands: true },
];

/** What hangs over a town (slice 66). With EFFECTS they fill the sixteen kinds a field can hold. */
export const ZONE_EFFECTS: readonly EffectKind[] = [
  { name: "chimney smoke", shape: "soft", count: 1, least: 1, life: [5, 9], size: [0.18, 1.7], speed: [0.5, 0.9], spread: 0.1, from: 0.1, gravity: -0.22, drag: 0.3, wind: 0.55, color: ["#8d8984", "#c4c3c1"], alpha: 0.2, glow: 0, range: 240, weight: 2 },
  { name: "steam", shape: "soft", count: 1, least: 1, life: [1.6, 4.2], size: [0.16, 1.5], speed: [0.9, 2], spread: 0.2, from: 0.08, gravity: -0.4, drag: 0.9, wind: 0.4, color: ["#f2f1ec", "#ffffff"], alpha: 0.26, glow: 0, range: 190, weight: 2 },
  { name: "spore", shape: "soft", count: 1, least: 1, life: [6, 12], size: [0.028, 0.02], speed: [0.05, 0.25], spread: 0.3, from: 4, gravity: -0.02, drag: 0.6, wind: 0.25, color: ["#a0fff0", "#b28cff"], alpha: 0.8, glow: 2.2, range: 60, weight: 1 },
  { name: "mote", shape: "soft", count: 1, least: 1, life: [5, 10], size: [0.014, 0.012], speed: [0.05, 0.2], spread: 0.25, from: 5, gravity: 0.01, drag: 0.6, wind: 0.3, color: ["#ffe9b0", "#ffd98a"], alpha: 0.55, glow: 1.1, range: 45, weight: 1 },
  { name: "ground mist", shape: "soft", count: 1, least: 1, life: [7, 14], size: [1.4, 4.2], speed: [0.05, 0.25], spread: 0.4, from: 6, gravity: 0, drag: 0.7, wind: 0.35, color: ["#cfd9da", "#dfe7e8"], alpha: 0.085, glow: 0, range: 170, weight: 2 },
];

export interface ParticleLevel {
  name: string;
  /** Most alive at once. */
  cap: number;
  /** Share of each effect's particles. */
  share: number;
  /** Share of each effect's distance. */
  range: number;
  /** Most bursts in flight at once. */
  bursts: number;
}

export interface BurstOptions {
  /** More or fewer than the table says. */
  amount?: number;
  /** Larger or smaller. */
  scale?: number;
  /** Which way it goes; up when left out. */
  direction?: readonly [number, number, number];
  /** Multiplies the colour. */
  tint?: readonly [number, number, number];
  wind?: readonly [number, number];
  /** Ground height, for what lands. Without it, things land at the height they started at. */
  ground?: (x: number, z: number) => number;
  /** Always shown, if only in its smallest readable number, however far away or full. */
  important?: boolean;
}

/** Floats per particle: place and birth; velocity and life; wind, land time and ground; kind, size, tint, seed. */
export const PARTICLE_FLOATS = 16;
/** Slots uploaded together: small, since a frame usually has only a few new particles. */
export const PARTICLE_BLOCK = 8;

const num = Number.isFinite;

/** Where a particle is at `age` seconds, the same formula the vertex shader has. Returns its velocity too. */
export function particleAt(data: ArrayLike<number>, slot: number, kinds: readonly EffectKind[], now: number, out: number[]): boolean {
  const o = slot * PARTICLE_FLOATS, age = now - data[o + 3]!, life = data[o + 7]!;
  if (!(life > 0) || age < 0 || age >= life) return false;
  const k = kinds[data[o + 12]!]!, t = Math.min(age, data[o + 10]!), d = k.drag, e = Math.exp(-d * t), f = (1 - e) / d;
  const fall = -k.gravity / d, wx = data[o + 8]!, wz = data[o + 9]!;
  const vx = data[o + 4]!, vy = data[o + 5]!, vz = data[o + 6]!;
  out[0] = data[o]! + wx * t + (vx - wx) * f;
  out[1] = data[o + 1]! + fall * t + (vy - fall) * f;
  out[2] = data[o + 2]! + wz * t + (vz - wz) * f;
  const moving = age <= data[o + 10]! ? 1 : 0;
  out[3] = moving * (wx + (vx - wx) * e);
  out[4] = moving * (fall + (vy - fall) * e);
  out[5] = moving * (wz + (vz - wz) * e);
  out[6] = age / life;
  return true;
}

/** How much of a covering particle to keep at p so the target stays readable from the eye: 1 away from the line of sight, `floor` on it. */
export function clearSight(p: readonly number[], eye: readonly number[], target: readonly number[], radius: number, floor = 0.15): number {
  if (!(radius > 0)) return 1;
  const a = [target[0]! - eye[0]!, target[1]! - eye[1]!, target[2]! - eye[2]!], b = [p[0]! - eye[0]!, p[1]! - eye[1]!, p[2]! - eye[2]!];
  const l = a[0]! * a[0]! + a[1]! * a[1]! + a[2]! * a[2]! || 1;
  const t = Math.max(0, Math.min(1, (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / l));
  const d = Math.hypot(b[0]! - a[0]! * t, b[1]! - a[1]! * t, b[2]! - a[2]! * t), q = Math.max(0, Math.min(1, (d / radius - 0.5) * 2));
  return floor + (1 - floor) * q * q * (3 - 2 * q);
}

export class ParticleField {
  readonly kinds: readonly EffectKind[];
  readonly capacity: number;
  readonly data: Float32Array;
  readonly pool: EffectPool;
  level: ParticleLevel;
  /** One mark per PARTICLE_BLOCK slots: that block holds something new and must be uploaded. */
  readonly dirty: Uint8Array;
  /** One past the last slot in use. */
  high = 0;
  alive = 0;
  /** The clock of the last `advance`, seconds. */
  now = 0;
  readonly stats = { born: 0, bursts: 0, peak: 0, trimmed: 0, taken: 0, tooFar: 0, refused: 0, invalid: 0 };
  private byName = new Map<string, number>();
  private ends: Float64Array;
  private weights: Float32Array;
  private free: number[] = [];
  private flights: { id: number; end: number; weight: number }[] = [];
  private owed = new Map<string | number, number>();
  private eye = [0, 0, 0];
  private s = 0x2f6e2b1;

  constructor(level: ParticleLevel, kinds: readonly EffectKind[] = EFFECTS, capacity = 4096) {
    if (!kinds.length || kinds.length > 16) throw new Error("a particle field needs 1 to 16 kinds of effect");
    this.kinds = kinds;
    this.level = level;
    this.capacity = capacity;
    this.data = new Float32Array(capacity * PARTICLE_FLOATS);
    this.dirty = new Uint8Array(Math.ceil(capacity / PARTICLE_BLOCK));
    this.ends = new Float64Array(capacity);
    this.weights = new Float32Array(capacity);
    for (let i = capacity - 1; i >= 0; i--) this.free.push(i);
    kinds.forEach((k, i) => this.byName.set(k.name, i));
    this.pool = new EffectPool(64);
  }

  private random(): number {
    this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0;
    return this.s / 4294967296;
  }

  /** Once a frame, before anything is started: the time, where the camera is, and who has ended. */
  advance(now: number, x: number, y: number, z: number): void {
    // Time went back (a new session): nothing alive has a place in it.
    if (now < this.now - 0.5) this.clear();
    this.now = now;
    this.eye[0] = x; this.eye[1] = y; this.eye[2] = z;
    let high = 0;
    for (let i = 0; i < this.high; i++) {
      if (this.ends[i]! === 0) continue;
      if (this.ends[i]! <= now) { this.ends[i] = 0; this.free.push(i); this.alive--; }
      else high = i + 1;
    }
    this.high = high;
    for (let i = this.flights.length - 1; i >= 0; i--) if (this.flights[i]!.end <= now) {
      this.pool.release(this.flights[i]!.id);
      this.flights.splice(i, 1);
    }
  }

  clear(): void {
    this.ends.fill(0);
    this.free.length = 0;
    for (let i = this.capacity - 1; i >= 0; i--) this.free.push(i);
    this.data.fill(0);
    this.dirty.fill(1);
    this.alive = this.high = 0;
    for (const f of this.flights) this.pool.release(f.id);
    this.flights.length = 0;
    this.owed.clear();
  }

  /** A slot for something this important, or -1. */
  private slot(weight: number): number {
    if (this.alive < Math.min(this.level.cap, this.capacity) && this.free.length) { this.alive++; return this.free.pop()!; }
    // Full: the least important one below this, and of those the one that would end first.
    let best = -1;
    for (let i = 0; i < this.high; i++) {
      if (this.ends[i]! === 0 || this.weights[i]! >= weight) continue;
      if (best < 0 || this.weights[i]! < this.weights[best]! || (this.weights[i]! === this.weights[best]! && this.ends[i]! < this.ends[best]!)) best = i;
    }
    if (best >= 0) this.stats.taken++;
    return best;
  }

  /** Start an effect once. Returns how many particles it got. */
  burst(name: string, x: number, y: number, z: number, options: BurstOptions = {}): number {
    return this.start(name, x, y, z, options, true);
  }

  /** Keep an effect going: `rate` particles a second at full share. Call every frame with the same id. */
  stream(id: string | number, name: string, x: number, y: number, z: number, rate: number, dt: number, options: BurstOptions = {}): number {
    const owed = Math.min(8, (this.owed.get(id) ?? this.random()) + Math.max(0, num(rate * dt) ? rate * dt : 0) * this.level.share);
    const n = Math.floor(owed);
    this.owed.set(id, owed - n);
    return n > 0 ? this.start(name, x, y, z, { ...options, amount: n }, false) : 0;
  }

  private start(name: string, x: number, y: number, z: number, o: BurstOptions, pooled: boolean): number {
    const st = this.stats, kind = this.byName.get(name);
    const scale = o.scale ?? 1, amount = o.amount ?? 1;
    if (kind === undefined || !num(x + y + z + scale + amount) || !(scale > 0) || !(amount > 0)) { st.invalid++; return 0; }
    const k = this.kinds[kind]!, level = this.level;
    const d = Math.hypot(x - this.eye[0]!, y - this.eye[1]!, z - this.eye[2]!), range = k.range * level.range;
    if (d > range && !o.important) { st.tooFar++; return 0; }
    // Fewer in the far half of its range, where each covers a few pixels.
    const far = d > range * 0.5 ? Math.max(0.35, 1 - d / range) : 1;
    const want = pooled ? Math.max(k.least, Math.round(k.count * amount * level.share * far)) : amount;
    const weight = k.weight + (o.important ? 100 : 0), end = this.now + k.life[1];
    if (pooled && !this.admit(weight, end)) { st.refused++; return 0; }
    const [dx, dy, dz] = o.direction ?? [0, 1, 0], wind = o.wind ?? [0, 0], wx = (num(wind[0]) ? wind[0] : 0) * k.wind, wz = (num(wind[1]) ? wind[1] : 0) * k.wind;
    const height = (px: number, pz: number) => { const h = o.ground ? o.ground(px, pz) : y; return num(h) ? h : y; };
    // The ground as a slope through the burst's place: exact enough over a few metres, three reads in all.
    const reach = 2, h0 = height(x, z), sx = k.lands || k.shape === "soft" ? (height(x + reach, z) - h0) / reach : 0, sz = k.lands || k.shape === "soft" ? (height(x, z + reach) - h0) / reach : 0;
    const tint = o.tint ?? [1, 1, 1], pack = (v: number) => Math.max(0, Math.min(255, Math.round(Math.sqrt(Math.max(0, Math.min(4, v)) / 4) * 255)));
    const packed = pack(tint[0]) * 65536 + pack(tint[1]) * 256 + pack(tint[2]);
    const a = this.data;
    let made = 0;
    for (; made < want; made++) {
      const i = this.slot(weight);
      if (i < 0) { st.trimmed += want - made; break; }
      const q = i * PARTICLE_FLOATS, r = () => this.random() * 2 - 1;
      const ang = this.random() * Math.PI * 2, rad = Math.sqrt(this.random()) * k.from * scale, ox = Math.cos(ang) * rad, oz = Math.sin(ang) * rad;
      const px = x + ox, py = y + sx * ox + sz * oz, pz = z + oz;
      const v = k.speed[0] + (k.speed[1] - k.speed[0]) * this.random();
      const vx = dx * v + r() * k.spread, vy = dy * v + r() * k.spread * (k.lands ? 0.4 : 1), vz = dz * v + r() * k.spread;
      const life = k.life[0] + (k.life[1] - k.life[0]) * this.random();
      const size = scale * (0.7 + 0.6 * this.random());
      a[q] = px; a[q + 1] = py; a[q + 2] = pz; a[q + 3] = this.now;
      a[q + 4] = vx; a[q + 5] = vy; a[q + 6] = vz; a[q + 7] = life;
      a[q + 8] = wx; a[q + 9] = wz; a[q + 10] = k.lands ? this.landing(k, py, vx, vy, vz, wx, wz, h0 + sx * ox + sz * oz, sx, sz, life, size * k.size[0]) : life;
      a[q + 11] = h0 + sx * ox + sz * oz;
      a[q + 12] = kind; a[q + 13] = size; a[q + 14] = packed; a[q + 15] = this.random();
      this.ends[i] = this.now + life;
      this.weights[i] = weight;
      this.dirty[Math.floor(i / PARTICLE_BLOCK)] = 1;
      if (i >= this.high) this.high = i + 1;
    }
    st.born += made;
    if (pooled) st.bursts++;
    if (this.alive > st.peak) st.peak = this.alive;
    return made;
  }

  /** A place among the bursts in flight; an important one may take a lesser one's. */
  private admit(weight: number, end: number): boolean {
    let got = this.flights.length < this.level.bursts ? this.pool.acquire() : null;
    if (!got) {
      let low = -1;
      this.flights.forEach((f, i) => { if (f.weight < weight && (low < 0 || f.weight < this.flights[low]!.weight)) low = i; });
      if (low < 0) return false;
      // Only its place: particles already in the air finish their flight.
      this.pool.release(this.flights.splice(low, 1)[0]!.id);
      got = this.pool.acquire();
    }
    this.flights.push({ id: got!.id, end, weight });
    return true;
  }

  /** Seconds until it meets the sloping ground, or its whole life. */
  private landing(k: EffectKind, py: number, vx: number, vy: number, vz: number, wx: number, wz: number, g: number, sx: number, sz: number, life: number, r: number): number {
    const fall = -k.gravity / k.drag;
    const above = (t: number) => {
      const f = (1 - Math.exp(-k.drag * t)) / k.drag;
      const x = wx * t + (vx - wx) * f, z = wz * t + (vz - wz) * f;
      return py + fall * t + (vy - fall) * f - (g + sx * x + sz * z) - r * 0.5;
    };
    let lo = 0, hi = life;
    const steps = 12;
    let found = false;
    for (let i = 1; i <= steps; i++) {
      const t = (life * i) / steps;
      if (above(t) < 0) { hi = t; found = true; break; }
      lo = t;
    }
    if (!found) return life;
    for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; if (above(m) < 0) hi = m; else lo = m; }
    return lo;
  }
}
