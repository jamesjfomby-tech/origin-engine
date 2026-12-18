/**
 * Surface materials (slice 47): what grass, straw, soil, rock, snow and bark look like close up,
 * as data, and the textures made from it. No drawing here: the renderer
 * (packages/renderer/src/surfaces.ts) puts them on the ground.
 *
 *  - A texture is detail, not colour. Its colour channels are ratios around 1 and average exactly
 *    1, so the world's own colours (vertex colours, shared by every level of detail) decide what a
 *    place looks like and the detail fades into them with distance, with no seam.
 *  - Every texture is made from a recipe and a size, the same on any thread, and repeats without
 *    an edge. Nothing is downloaded.
 *  - SurfaceLibrary streams a whole set at one size. The set in use stays until every layer of the
 *    next one is ready, so no surface is ever without its texture while sizes change.
 *  - Where each material lies follows the same height bands as the vertex colours
 *    (packages/terrain/src/surface.ts) and the depth of a cut below the original ground.
 */
import { SURFACE_BANDS, surfaceWave } from "../../terrain/src/surface.ts";

export interface SurfaceMaterial {
  name: string;
  /** Metres one repeat covers. */
  tile: number;
  /** Height between the lowest and highest point of the relief, m. */
  relief: number;
  /** 0 mirror, 1 chalk: the average; the recipe varies it. */
  roughness: number;
  recipe: "blades" | "soil" | "rock" | "snow" | "bark";
  /** For blades: how many, how long (share of the tile) and how much bare ground shows. */
  blades?: { count: number; length: [number, number]; bare: number };
}

/**
 * The layers, in the order the renderer stacks them. A game passes its own table to SurfaceLibrary:
 * the first five lie on the ground (turf, dry turf, soil, rock, snow), any after them are for props,
 * asked for by name.
 */
export const SURFACE_MATERIALS: readonly SurfaceMaterial[] = [
  { name: "grass", tile: 1.7, relief: 0.05, roughness: 0.82, recipe: "blades", blades: { count: 3000, length: [0.05, 0.13], bare: 0.45 } },
  { name: "straw", tile: 1.9, relief: 0.04, roughness: 0.88, recipe: "blades", blades: { count: 1500, length: [0.06, 0.15], bare: 0.8 } },
  { name: "soil", tile: 1.5, relief: 0.05, roughness: 0.95, recipe: "soil" },
  { name: "rock", tile: 3.4, relief: 0.2, roughness: 0.78, recipe: "rock" },
  { name: "snow", tile: 2.2, relief: 0.03, roughness: 0.62, recipe: "snow" },
  { name: "bark", tile: 0.6, relief: 0.02, roughness: 0.9, recipe: "bark" },
];

/** How deep a cut is when turf gives way to soil, and soil to rock, m. */
export const SURFACE_DEPTHS = { soil: [0.35, 0.95], rock: [5, 10] } as const;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease01 = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Share of grass, straw, soil, rock and snow at a point `depth` metres below the original ground. Sums to 1. */
export function surfaceWeights(x: number, y: number, z: number, depth = 0): [number, number, number, number, number] {
  const n = surfaceWave(x, z), band = (b: readonly [number, number]) => clamp01((y + b[0] + n) / b[1]);
  const gold = band(SURFACE_BANDS.gold), high = band(SURFACE_BANDS.rock), white = band(SURFACE_BANDS.snow);
  let grass = 1 - gold, straw = gold, soil = 0, rock = 0, snow = 0;
  const over = (k: number) => { grass *= 1 - k; straw *= 1 - k; soil *= 1 - k; rock *= 1 - k; snow *= 1 - k; };
  over(high); rock += high;
  over(white); snow += white;
  const cut = ease01(...SURFACE_DEPTHS.soil, depth), deep = ease01(...SURFACE_DEPTHS.rock, depth);
  over(cut); soil += cut;
  over(deep); rock += deep;
  return [grass, straw, soil, rock, snow];
}

export interface BakedSurface {
  name: string;
  size: number;
  /** RGBA8: colour ratio / 2 in RGB (128 is 1), height in A. */
  albedo: Uint8Array;
  /** RGBA8: normal x and y (0.5 is flat), roughness, openness to the sky. */
  detail: Uint8Array;
}

/** A repeatable random sequence from 0 to 1. */
function sequence(seed: number): () => number {
  let s = (seed * 0x9e3779b1) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lattice = (x: number, y: number, seed: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const wrap = (v: number, n: number) => ((v % n) + n) % n;

/** Smooth noise, 0 to 1, that repeats every `nx` by `ny` cells. */
function tiled(x: number, y: number, nx: number, ny: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const x0 = wrap(ix, nx), x1 = wrap(ix + 1, nx), y0 = wrap(iy, ny), y1 = wrap(iy + 1, ny);
  const a = lattice(x0, y0, seed), b = lattice(x1, y0, seed), c = lattice(x0, y1, seed), d = lattice(x1, y1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function layers(u: number, v: number, cells: number, octaves: number, seed: number): number {
  let sum = 0, amp = 0.5, total = 0;
  for (let o = 0; o < octaves; o++, cells *= 2, amp *= 0.5) { sum += amp * tiled(u * cells, v * cells, cells, cells, seed + o); total += amp; }
  return sum / total;
}
/** Distance to the nearest and second nearest scattered point, in cells, and which point it was. */
function stones(u: number, v: number, n: number, seed: number, out: [number, number, number]): void {
  const x = u * n, y = v * n, ix = Math.floor(x), iy = Math.floor(y);
  let a = 9, b = 9, id = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const cx = wrap(ix + dx, n), cy = wrap(iy + dy, n);
    const d = Math.hypot(ix + dx + lattice(cx, cy, seed) - x, iy + dy + lattice(cx, cy, seed + 1) - y);
    if (d < a) { b = a; a = d; id = lattice(cx, cy, seed + 2); } else if (d < b) b = d;
  }
  out[0] = a; out[1] = b; out[2] = id;
}

/** Make one material's textures at a size (a power of two). Pure: the same on any thread. */
export function bakeSurface(m: SurfaceMaterial, size: number): BakedSurface {
  if (!(size >= 8 && size <= 1024 && (size & (size - 1)) === 0)) throw new Error(`A surface texture must be a power of two from 8 to 1024, not ${size}.`);
  // Drawn at twice the size and averaged down, up to the largest, so a small set is a smaller picture of the same thing.
  // Blades have hard edges, so they get the extra size at the largest set too.
  const R = Math.max(size, Math.min(m.recipe === "blades" ? 1024 : 512, size * 2)), n = R * R;
  const h = new Float32Array(n), col = new Float32Array(n * 3).fill(1), rough = new Float32Array(n).fill(m.roughness);
  const seed = [...m.name].reduce((s, c) => s * 31 + c.charCodeAt(0), 7) & 0xffff;
  const set = (i: number, r: number, g: number, b: number) => { col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b; };
  const cell: [number, number, number] = [0, 0, 0];
  if (m.recipe === "blades") blades(m, R, seed, h, col, rough);
  else for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    const i = y * R + x, u = (x + 0.5) / R, v = (y + 0.5) / R;
    if (m.recipe === "soil") {
      const lump = layers(u, v, 6, 5, seed), grain = tiled(u * 120, v * 120, 120, 120, seed + 9);
      let height = 0.15 + lump * 0.45 + grain * 0.06, t = 0.55 + lump * 0.8 + (grain - 0.5) * 0.25;
      let warm = 1;
      for (const [cells, share] of [[11, 0.42], [26, 0.5]] as const) {
        stones(u, v, cells, seed + cells, cell);
        const radius = 0.16 + 0.3 * cell[2], inside = 1 - cell[0] / radius;
        if (cell[2] > 1 - share && inside > 0) {
          const dome = Math.sqrt(Math.min(1, inside * 1.6));
          height = Math.max(height, 0.35 + dome * (11 / cells) * 0.6);
          t = 0.85 + 0.75 * (cell[2] - 0.5) * 2 * 0.6 + 0.25 * dome;
          warm = 0.35;
          rough[i] = m.roughness - 0.22 * dome;
        }
      }
      h[i] = height;
      set(i, t * (1 + 0.1 * warm), t, t * (1.12 - 0.22 * warm));
    } else if (m.recipe === "rock") {
      // Broken faces of several sizes, not one net of cracks: the cells are pulled out of shape and
      // most of their edges are only steps, with an open crack here and there.
      const bx = layers(u, v, 4, 5, seed) - 0.5, by = layers(u, v, 4, 5, seed + 300) - 0.5;
      const mass = layers(u + bx * 0.2, v + by * 0.2, 4, 6, seed + 20), grain = layers(u, v, 48, 3, seed + 80);
      let face = 0, open = 1;
      for (const [cells, share] of [[3, 0.5], [7, 0.32], [15, 0.18]] as const) {
        stones(u + bx * 0.5, v + by * 0.35, cells, seed + cells, cell);
        const tilt = cell[2] + (lattice(Math.floor(cell[2] * 997), cells, seed) - 0.5) * cell[0];
        face += share * tilt * ease01(0, 0.12, cell[1] - cell[0]);
        const split = ease01(0.55, 0.8, tiled(u * 5, v * 5, 5, 5, seed + cells * 3));
        open = Math.min(open, 1 - split * (1 - ease01(0, 0.07, cell[1] - cell[0])));
      }
      h[i] = clamp01((0.1 + 0.4 * mass + 0.45 * face + 0.1 * grain) * (0.55 + 0.45 * open));
      const t = (0.35 + 0.6 * mass + 0.4 * face + 0.35 * (grain - 0.5)) * (0.6 + 0.4 * open);
      set(i, t * (1 + 0.1 * bx), t, t * (1 - 0.1 * bx));
      rough[i] = m.roughness + 0.25 * (0.5 - face) + 0.15 * (grain - 0.5);
    } else if (m.recipe === "snow") {
      const soft = layers(u, v, 3, 4, seed), grain = tiled(u * 160, v * 160, 160, 160, seed + 9);
      h[i] = 0.2 + 0.7 * soft + 0.08 * grain;
      const t = 0.93 + 0.1 * soft + 0.06 * (grain - 0.5);
      set(i, t * 0.99, t, t * 1.015);
      rough[i] = m.roughness + 0.2 * (grain - 0.5);
    } else {
      // Bark: long ridges along v that split and join.
      const sway = layers(u, v, 3, 3, seed) * 0.5;
      const ridge = 1 - Math.abs(tiled(u * 14 + sway * 2, v * 3, 14, 3, seed + 3) * 2 - 1), fine = tiled(u * 60 + sway * 6, v * 9, 60, 9, seed + 5);
      h[i] = clamp01(ridge * 0.75 + fine * 0.25);
      const t = 0.4 + 0.85 * ridge + 0.35 * (fine - 0.5);
      set(i, t * 1.04, t, t * 0.94);
      rough[i] = m.roughness + 0.08 * (1 - ridge);
    }
  }
  return finish(m, R, size, h, col, rough);
}

/** Many short bent blades laid over each other, each lit a little differently. */
function blades(m: SurfaceMaterial, R: number, seed: number, h: Float32Array, col: Float32Array, rough: Float32Array): void {
  const spec = m.blades!, rnd = sequence(seed);
  for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    const i = y * R + x, g = layers((x + 0.5) / R, (y + 0.5) / R, 8, 4, seed);
    h[i] = g * 0.18;
    const t = spec.bare * (0.6 + 0.8 * g);
    col[i * 3] = t * 1.12; col[i * 3 + 1] = t; col[i * 3 + 2] = t * 0.95;
    rough[i] = 0.95;
  }
  for (let b = 0; b < spec.count; b++) {
    let x = rnd(), y = rnd(), a = rnd() * Math.PI * 2;
    const len = spec.length[0] + (spec.length[1] - spec.length[0]) * rnd(), bend = (rnd() - 0.5) * 1.6, wide = (0.0035 + 0.003 * rnd()) * R;
    const light = 0.75 + 0.6 * rnd(), dry = rnd(), top = 0.35 + 0.6 * (b / spec.count) * (0.7 + 0.3 * rnd());
    const steps = Math.max(2, Math.ceil(len * R));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, w = wide * (1 - t * t) * 0.5 + 0.35, rise = 0.2 + (top - 0.2) * Math.sin(Math.min(1, t * 1.3) * Math.PI * 0.6);
      const cx = x * R, cy = y * R, x0 = Math.floor(cx - w), x1 = Math.ceil(cx + w), y0 = Math.floor(cy - w), y1 = Math.ceil(cy + w);
      for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
        const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
        if (d > w + 0.2) continue;
        const i = wrap(py, R) * R + wrap(px, R), z = rise - 0.06 * (d / (w + 0.2)) ** 2;
        if (z <= h[i]!) continue;
        h[i] = z;
        const k = light * (0.5 + 0.7 * t) * (1 - 0.15 * (d / (w + 0.2)));
        col[i * 3] = k * (0.94 + 0.3 * dry * dry); col[i * 3 + 1] = k * 1.02; col[i * 3 + 2] = k * (0.92 - 0.15 * dry);
        rough[i] = m.roughness - 0.1 * t;
      }
      a += bend / steps;
      x += (Math.cos(a) * len) / steps; y += (Math.sin(a) * len) / steps;
    }
  }
}

/** Average down, make the colour ratios average 1, and work out normals and openness from the relief. */
function finish(m: SurfaceMaterial, R: number, size: number, h0: Float32Array, c0: Float32Array, r0: Float32Array): BakedSurface {
  const f = R / size, n = size * size, h = new Float32Array(n), c = new Float32Array(n * 3), r = new Float32Array(n), k = 1 / (f * f);
  for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
    const i = y * R + x, j = Math.floor(y / f) * size + Math.floor(x / f);
    h[j] = h[j]! + h0[i]! * k; r[j] = r[j]! + r0[i]! * k;
    for (let a = 0; a < 3; a++) c[j * 3 + a] = c[j * 3 + a]! + c0[i * 3 + a]! * k;
  }
  // Twice: holding a ratio under 2 moves the average a little.
  for (let pass = 0; pass < 2; pass++) for (let a = 0; a < 3; a++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += c[i * 3 + a]!;
    const g = n / sum;
    for (let i = 0; i < n; i++) c[i * 3 + a] = Math.min(1.99, c[i * 3 + a]! * g);
  }
  // A wide average of the height: what lies below its surroundings sees less sky.
  const wide = Math.max(1, Math.round(size / 40)), soft = blurred(blurred(h, size, wide, true), size, wide, false);
  const albedo = new Uint8Array(n * 4), detail = new Uint8Array(n * 4), slope = m.relief / ((2 * m.tile) / size);
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, at = (dx: number, dy: number) => h[wrap(y + dy, size) * size + wrap(x + dx, size)]!;
    const nx = (at(-1, 0) - at(1, 0)) * slope, ny = (at(0, -1) - at(0, 1)) * slope, l = 1 / Math.hypot(nx, ny, 1);
    for (let a = 0; a < 3; a++) albedo[i * 4 + a] = byte(c[i * 3 + a]! / 2);
    albedo[i * 4 + 3] = byte(h[i]!);
    detail[i * 4] = byte(nx * l * 0.5 + 0.5); detail[i * 4 + 1] = byte(ny * l * 0.5 + 0.5);
    detail[i * 4 + 2] = byte(clamp01(r[i]!)); detail[i * 4 + 3] = byte(clamp01(1 - 1.6 * Math.max(0, soft[i]! - h[i]!)));
  }
  return { name: m.name, size, albedo, detail };
}

function blurred(src: Float32Array, size: number, radius: number, across: boolean): Float32Array {
  const out = new Float32Array(src.length), w = 1 / (2 * radius + 1);
  for (let a = 0; a < size; a++) {
    let sum = 0;
    const at = (b: number) => src[across ? a * size + wrap(b, size) : wrap(b, size) * size + a]!;
    for (let b = -radius; b <= radius; b++) sum += at(b);
    for (let b = 0; b < size; b++) { out[across ? a * size + b : b * size + a] = sum * w; sum += at(b + radius + 1) - at(b - radius); }
  }
  return out;
}

/** Makes layers somewhere else (a worker). GenerationPool.surfaceBuilder() is one. */
export interface SurfaceBuilder {
  readonly healthy: boolean;
  request(material: SurfaceMaterial, size: number): void;
  collect(): BakedSurface[];
  failed(): { name: string; size: number }[];
}

export interface SurfaceSet {
  size: number;
  layers: BakedSurface[];
}

/** Largest set made on the main thread, where a bigger one would be felt. */
export const MAIN_THREAD_SIZE = 64;

export class SurfaceLibrary {
  readonly materials: readonly SurfaceMaterial[];
  /** The newest complete set, or null before the first. */
  set: SurfaceSet | null = null;
  /** Why the set is not the size that was asked for, when it is not. */
  reason = "";
  readonly stats = { sets: 0, baked: 0, bakedHere: 0, failed: 0, dropped: 0, hereMs: 0 };
  builder: SurfaceBuilder | null;
  private wanted = 0;
  private making = 0;
  private done = new Map<string, BakedSurface>();
  private todo: SurfaceMaterial[] = [];
  private now: () => number;

  constructor(materials: readonly SurfaceMaterial[] = SURFACE_MATERIALS, builder: SurfaceBuilder | null = null, now: () => number = () => 0) {
    if (!materials.length) throw new Error("a surface library needs at least one material");
    this.materials = materials;
    this.builder = builder;
    this.now = now;
  }

  get busy(): boolean {
    return this.making > 0;
  }

  /** Ask for a set at this size. The current one stays in use until it is complete. */
  want(size: number): void {
    if (size === this.wanted) return;
    this.wanted = size;
    this.reason = "";
    this.begin(size);
  }

  /** The set is on the GPU: let go of its pixels here. */
  release(): void {
    if (this.set) this.set.layers = [];
  }

  private begin(size: number): void {
    this.done.clear();
    this.todo.length = 0;
    if (this.set?.size === size) { this.making = 0; return; }
    if (this.builder?.healthy) {
      this.making = size;
      for (const m of this.materials) this.builder.request(m, size);
    } else this.here(size, "No worker can make textures");
  }

  private here(size: number, why: string): void {
    const s = Math.min(size, MAIN_THREAD_SIZE);
    if (s < size) this.reason = `${why}, so they are made on the main thread at ${s} texels instead of ${size}.`;
    this.done.clear();
    if (this.set && this.set.size >= s) { this.making = 0; this.todo.length = 0; return; }
    this.making = s;
    this.todo = [...this.materials];
  }

  /** Once a frame: take what is finished; on the main thread make at most `most` layers. True when a new set is complete. */
  tick(most = 1): boolean {
    const b = this.builder;
    if (b) {
      for (const r of b.collect()) {
        this.stats.baked++;
        if (r.size === this.making && !this.todo.length) this.done.set(r.name, r); else this.stats.dropped++;
      }
      for (const f of b.failed()) {
        this.stats.failed++;
        if (f.size === this.making && !this.todo.length) this.here(this.making, "The workers could not make textures");
      }
    }
    for (let i = 0; i < most && this.todo.length; i++) {
      const t0 = this.now(), m = this.todo.shift()!;
      this.done.set(m.name, bakeSurface(m, this.making));
      this.stats.bakedHere++;
      this.stats.hereMs = Math.max(this.stats.hereMs, this.now() - t0);
    }
    if (!this.making || this.done.size < this.materials.length) return false;
    this.set = { size: this.making, layers: this.materials.map((m) => this.done.get(m.name)!) };
    this.stats.sets++;
    this.making = 0;
    this.done.clear();
    return true;
  }
}
