/**
 * Herds (slice 63): animals that graze together, and now and then run.
 *
 * Where a herd is, and every animal in it, is a function of the seed and the time alone. Nothing is
 * simulated or sent: every player with the same clock sees the same herd on the same ground, and a
 * herd costs nothing until somebody is near.
 *
 * A herd has places it goes to in turn. It grazes at one, sets off at a walk, gallops the rest and
 * spreads out again. On the way each animal keeps its own distance behind the leader and its own
 * place to the side, and both drift.
 */
export interface HerdSpec {
  /** The middle of its range. */
  x: number;
  z: number;
  /** How far from the middle it goes, m. */
  range?: number;
  count?: number;
  seed?: number;
  /** Seconds it stays at a place. */
  graze?: number;
  /** Gallop, m/s. */
  speed?: number;
  /** May the herd be here? Water, walls and steep ground say no; its places and the way between them are chosen so. */
  open?: (x: number, z: number) => boolean;
  /** Give the places yourself instead: the herd goes round them. */
  places?: readonly (readonly [number, number])[];
}

export interface HerdAnimal {
  x: number;
  z: number;
  yaw: number;
  /** m/s now. */
  speed: number;
  /** Metres it has run since the herd last set off; gaits follow this, so feet do not slide. */
  run: number;
  scale: number;
  /** 0 to 1, its own: for a coat. */
  coat: number;
}

const hash = (n: number, k: number) => {
  let h = Math.imul(n | 0, 374761393) ^ Math.imul((k | 0) + 1013, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const smooth = (t: number) => { const c = t < 0 ? 0 : t > 1 ? 1 : t; return c * c * (3 - 2 * c); };

interface Leg { from: [number, number]; to: [number, number]; bend: [number, number]; length: number; start: number; rides: number }

export class Herd {
  readonly count: number;
  readonly animals: HerdAnimal[];
  readonly places: [number, number][];
  /** Seconds to go round all its places once. */
  readonly round: number;
  /** m/s at full gallop. */
  readonly speed: number;
  /** Where the herd is and how fast, for its sound. */
  readonly middle = { x: 0, z: 0, speed: 0, running: 0 };
  private legs: Leg[] = [];
  private seed: number;
  private graze: number;

  constructor(s: HerdSpec) {
    const seed = (this.seed = s.seed ?? 1), range = s.range ?? 220, open = s.open ?? (() => true);
    this.count = Math.max(1, Math.round(s.count ?? 18));
    this.speed = s.speed ?? 12;
    this.graze = s.graze ?? 45;
    this.places = (s.places ?? []).map((p) => [p[0], p[1]]);
    const way = (a: readonly number[], b: readonly number[], bend: readonly number[]) => { for (let t = 0; t <= 1; t += 0.05) { const [x, z] = curve(a, b, bend, t); if (!open(x, z)) return false; } return true; };
    const bendOf = (a: readonly number[], b: readonly number[], i: number): [number, number] => { const k = (hash(i, seed + 5) - 0.5) * 0.5; return [(a[0]! + b[0]!) / 2 - (b[1]! - a[1]!) * k, (a[1]! + b[1]!) / 2 + (b[0]! - a[0]!) * k]; };
    for (let i = 0; !s.places && this.places.length < 5 && i < 240; i++) {
      const a = hash(i, seed) * Math.PI * 2, r = Math.sqrt(hash(i, seed + 1)) * range, p: [number, number] = [s.x + Math.cos(a) * r, s.z + Math.sin(a) * r], last = this.places.at(-1);
      if (!open(p[0], p[1]) || (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < range * 0.55)) continue;
      if (last && !way(last, p, bendOf(last, p, this.places.length - 1))) continue;
      this.places.push(p);
    }
    if (!this.places.length) this.places.push([s.x, s.z]);
    const n = this.places.length;
    let at = 0;
    // Round and back the way it came, so every stretch is one that was found open.
    const order = s.places ? [...this.places.keys()] : [...this.places.keys(), ...[...this.places.keys()].reverse().slice(1, -1)];
    for (let i = 0; n > 1 && i < order.length; i++) {
      const a = order[i]!, b = order[(i + 1) % order.length]!, from = this.places[a]!, to = this.places[b]!, bend = bendOf(this.places[Math.min(a, b)]!, this.places[Math.max(a, b)]!, Math.min(a, b));
      let length = 0;
      for (let k = 0; k < 24; k++) { const p = curve(from, to, bend, k / 24), q = curve(from, to, bend, (k + 1) / 24); length += Math.hypot(q[0] - p[0], q[1] - p[1]); }
      const start = at + this.graze * (0.7 + 0.6 * hash(i, seed + 9)), rides = length / this.speed + 5;
      this.legs.push({ from, to, bend, length, start, rides });
      at = start + rides;
    }
    this.round = Math.max(1, at);
    this.animals = Array.from({ length: this.count }, (_, i) => ({ x: s.x, z: s.z, yaw: 0, speed: 0, run: 0, scale: 0.9 + hash(i, seed + 20) * 0.2, coat: hash(i, seed + 21) }));
  }

  /** Put every animal where it is at `seconds`. Returns them. */
  at(seconds: number): HerdAnimal[] {
    const t = ((seconds % this.round) + this.round) % this.round, m = this.middle;
    let i = this.legs.findIndex((l) => t < l.start + l.rides);
    if (i < 0) i = 0;
    const leg = this.legs[i];
    m.x = m.z = m.speed = m.running = 0;
    for (let k = 0; k < this.count; k++) {
      const a = this.animals[k]!, h = (n: number) => hash(k, this.seed + n);
      // Its spot while the herd grazes, round the place they stand at, and a slow step now and then.
      const angle = h(30) * Math.PI * 2, r = (3 + 13 * Math.sqrt(h(31))) * Math.sqrt(this.count / 18);
      // One that stands looks about: another way every nine seconds or so, turning as it does.
      const looks = Math.max(1, Math.round(this.round / 9)), look = (t / this.round) * looks + h(32), at = Math.floor(look), way = (n: number) => (h(33) + (hash(k, n % looks) - 0.5) * 0.35) * Math.PI * 2, turn = smooth((look - at) * 5), stands = way(at) * turn + way(at + looks - 1) * (1 - turn);
      const spot = (p: readonly number[], n: number): [number, number] => [p[0]! + Math.cos(angle + n) * r, p[1]! + Math.sin(angle + n) * r];
      if (!leg) {
        const [x, z] = spot(this.places[0]!, 0);
        Object.assign(a, { x, z, yaw: stands, speed: 0, run: 0 });
      } else {
        // Each sets off a moment after the one before and keeps its distance.
        const late = (k / this.count) * 2.6 + h(34) * 0.5, side = (h(35) - 0.5) * (5 + this.count * 0.28);
        const pose = (time: number): [number, number, number] => {
          const u = time - leg.start - late, whole = leg.rides - 3.4, w = Math.max(0, Math.min(1, u / whole)), go = ease(w);
          const [x, z] = curve(leg.from, leg.to, leg.bend, go), [nx, nz] = curve(leg.from, leg.to, leg.bend, Math.min(1, go + 0.01)), [px, pz] = curve(leg.from, leg.to, leg.bend, Math.max(0, go - 0.01)), l = Math.hypot(nx - px, nz - pz) || 1;
          const drift = side + Math.sin(time * 0.35 + h(36) * 9) * 1.1, gather = smooth(w / 0.16) * smooth((1 - w) / 0.16);
          const [ax, az] = spot(leg.from, i), [bx, bz] = spot(leg.to, (i + 1) % this.legs.length), s = smooth((w - 0.35) / 0.3), ox = (ax - leg.from[0]) * (1 - s) + (bx - leg.to[0]) * s, oz = (az - leg.from[1]) * (1 - s) + (bz - leg.to[1]) * s;
          return [x + ox * (1 - gather) + (-(nz - pz) / l) * drift * gather, z + oz * (1 - gather) + ((nx - px) / l) * drift * gather, go * leg.length];
        };
        const [x, z, run] = pose(t), [x0, z0] = pose(t - 0.05), dx = x - x0, dz = z - z0, speed = Math.hypot(dx, dz) / 0.05;
        a.x = x; a.z = z; a.run = run; a.speed = speed;
        // It faces where it goes, and turns that way as it sets off.
        const go = smooth(speed / 2), l = Math.hypot(dx, dz) || 1;
        a.yaw = Math.atan2((dx / l) * go + Math.sin(stands) * (1 - go), (dz / l) * go + Math.cos(stands) * (1 - go));
      }
      m.x += a.x / this.count; m.z += a.z / this.count; m.speed += a.speed / this.count;
      if (a.speed > 4) m.running += 1 / this.count;
    }
    return this.animals;
  }
}

/** Walks off, gathers speed, runs, and slows down at the end. */
function ease(w: number): number {
  const a = 0.16, v = 1 / (1 - a);
  return w < a ? (v * w * w) / (2 * a) : w > 1 - a ? 1 - (v * (1 - w) * (1 - w)) / (2 * a) : v * (w - a / 2);
}

function curve(a: readonly number[], b: readonly number[], c: readonly number[], t: number): [number, number] {
  const u = 1 - t;
  return [u * u * a[0]! + 2 * u * t * c[0]! + t * t * b[0]!, u * u * a[1]! + 2 * u * t * c[1]! + t * t * b[1]!];
}
