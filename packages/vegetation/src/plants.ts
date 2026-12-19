/**
 * Trees, bushes and ferns (slice 47), on the same rules as the resident grass (field.ts):
 * world-anchored cells, generated once from their world coordinates and the seed, kept while
 * in range, filled nearest first from a queue that is never restarted, within a budget. A warp
 * or a teleport therefore cannot reshuffle a forest: the same cell always holds the same plants.
 *
 *  - Where plants grow comes from one forest density field (forestDensity). The near plants and
 *    the distant canopy (canopyShell) both read it, so the forest at range is the same forest
 *    the player walks into, never an empty hillside beyond the last model.
 *  - Plants are optional detail: they never collide and never change movement. They do follow
 *    the world's content: nothing grows where `exclude` says (water), on steep ground (trees),
 *    or where the ground was dug or built on; invalidate() regrows the cells an edit touched.
 */

import type { PlantSite } from "../../terrain/src/surface.ts";

export const PLANT_KINDS = ["conifer", "broadleaf", "bush", "fern"] as const;
export type PlantKind = (typeof PLANT_KINDS)[number];

/** Floats per plant in a cell: kind, x, y, z, scale, yaw, phase. */
export const PLANT_STRIDE = 7;

export interface ForestSpec {
  seed: number;
  /** Size of a forest patch, m. */
  scale?: number;
  /** Trees thin out between these altitudes (rock and snow above). */
  treeLine?: [number, number];
}

const fade = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => fade(clamp01((v - a) / (b - a)));

function hash2(x: number, z: number, seed: number): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, z: number, seed: number): number {
  const xi = Math.floor(x), zi = Math.floor(z);
  const fx = fade(x - xi), fz = fade(z - zi);
  const a = hash2(xi, zi, seed), b = hash2(xi + 1, zi, seed), c = hash2(xi, zi + 1, seed), d = hash2(xi + 1, zi + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

/** How forested a place is, 0–1, before altitude. Deterministic in (x, z, seed). */
export function forestNoise(x: number, z: number, spec: ForestSpec): number {
  const s = spec.scale ?? 260;
  const n = 0.7 * valueNoise(x / s, z / s, spec.seed) + 0.3 * valueNoise(x / (s * 0.31), z / (s * 0.31), spec.seed + 17);
  return smooth(0.42, 0.68, n);
}

/** Forest density at a place, with the tree line applied. */
export function forestDensity(x: number, z: number, y: number, spec: ForestSpec): number {
  const [a, b] = spec.treeLine ?? [14, 24];
  return forestNoise(x, z, spec) * (1 - smooth(a, b, y));
}

export interface PlantFieldOptions {
  forest: ForestSpec;
  /** Ground height of the unedited world. */
  height: (x: number, z: number) => number;
  /** Ground height with digs and builds; plants are not placed where it differs from `height`. */
  ground?: (x: number, z: number) => number;
  /** True where nothing may grow (water, roads). */
  exclude?: (x: number, z: number) => boolean;
  cellSize?: number;
  /** Radius kept resident around the traveler, m. */
  radius?: number;
  hysteresis?: number;
  /** Candidates per cell at full density. */
  perCell?: { trees: number; bushes: number; ferns: number };
  /** The game's own trees for a cell. They replace the trees of the forest field. */
  sites?: (cx: number, cz: number) => readonly PlantSite[];
  /** The game's own density of "bush" and "fern", 0 to 1, in place of the forest field's. */
  species?: (name: string, x: number, z: number) => number;
  /** Names a cell's numbers stand for: PLANT_KINDS, then the game's own kinds of tree. */
  kinds?: readonly string[];
  /** Makes cells off the main thread (see packages/workers). Cells an edit touched are still made here. */
  builder?: PlantBuilder;
}

/** Makes plant cells elsewhere. The field keeps its order, its budget and its rules, and takes over what is lost. */
export interface PlantBuilder {
  readonly healthy: boolean;
  request(cx: number, cz: number, priority: number): void;
  collect(): { cx: number; cz: number; plants: Float32Array; count: number; skipped: PlantSkips }[];
  failed(): { cx: number; cz: number }[];
}

export interface PlantSkips {
  excluded: number;
  edited: number;
  steep: number;
}

/** What one cell's plants depend on. */
export type PlantRecipe = Required<Pick<PlantFieldOptions, "forest" | "height" | "cellSize" | "perCell">> & Pick<PlantFieldOptions, "ground" | "exclude" | "sites" | "species" | "kinds">;

export interface PlantCell {
  key: string;
  cx: number;
  cz: number;
  /** PLANT_STRIDE floats per plant. */
  plants: Float32Array;
  count: number;
  /** Increments whenever this cell's contents are (re)made; renderers diff on it. */
  born: number;
}

/**
 * The plants of one cell: depends only on the cell's coordinates, the seed and the ground, so it
 * is the same on every thread and every visit. Reasons a candidate is skipped are counted.
 */
export function generatePlants(cx: number, cz: number, o: PlantRecipe): { plants: Float32Array; count: number; skipped: PlantSkips } {
  const s = o.cellSize;
  const seed = o.forest.seed;
  const out: number[] = [];
  const skipped = { excluded: 0, edited: 0, steep: 0 };
  // A game that places its own trees has decided on slope and exclusions already; only digs remove them.
  for (const t of o.sites?.(cx, cz) ?? []) {
    const names: readonly string[] = o.kinds ?? PLANT_KINDS, kind = names.indexOf(t.kind);
    if (kind < 0) throw new Error(`Unknown plant kind "${t.kind}"; use one of ${names.join(", ")}.`);
    const h = t.y ?? o.height(t.x, t.z), g = o.ground ? o.ground(t.x, t.z) : h;
    if (Math.abs(g - h) > 0.4) { skipped.edited++; continue; }
    out.push(kind, t.x, g - 0.15, t.z, t.scale, t.yaw ?? 0, t.phase ?? 0);
  }
  const candidates: [number, number][] = [[0, o.sites ? 0 : o.perCell.trees], [2, o.perCell.bushes], [3, o.perCell.ferns]];
  for (const [base, n] of candidates) {
    for (let i = 0; i < n; i++) {
      const salt = base * 1000 + i;
      const x = (cx + hash2(cx * 7 + salt, cz, seed + 1)) * s;
      const z = (cz + hash2(cx, cz * 7 + salt, seed + 2)) * s;
      const h = o.height(x, z);
      const f = forestDensity(x, z, h, o.forest);
      const r = hash2(cx * 13 + salt, cz * 13 - salt, seed + 3);
      // Trees grow with the forest; bushes at its edges and scattered in the open; ferns under trees.
      const p = o.species && base !== 0 ? o.species(base === 2 ? "bush" : "fern", x, z) : base === 0 ? f : base === 2 ? 0.1 + 2 * f * (1 - f) : f > 0.4 ? f : 0;
      if (r >= p) continue;
      if (o.exclude?.(x, z)) { skipped.excluded++; continue; }
      const g = o.ground ? o.ground(x, z) : h;
      if (Math.abs(g - h) > 0.4) { skipped.edited++; continue; }
      if (base === 0) {
        const slope = Math.max(Math.abs(o.height(x + 1, z) - o.height(x - 1, z)), Math.abs(o.height(x, z + 1) - o.height(x, z - 1))) / 2;
        if (slope > 0.9) { skipped.steep++; continue; }
      }
      // Conifers take over with altitude; a hash splits the rest.
      const kind = base === 0 ? (hash2(cx + salt, cz - salt, seed + 4) < 0.35 + smooth(0, 16, h) * 0.5 ? 0 : 1) : base;
      const k = hash2(cx - salt, cz + salt, seed + 5);
      const scale = base === 0 ? 8 + 6 * k : base === 2 ? 1.2 + 1.3 * k : 0.6 + 0.6 * k;
      out.push(kind, x, g - 0.15, z, scale, hash2(salt, cx + cz, seed + 6) * Math.PI * 2, hash2(cx, salt, seed + 7) * Math.PI * 2);
    }
  }
  return { plants: new Float32Array(out), count: out.length / PLANT_STRIDE, skipped };
}

export interface PlantStats {
  resident: number;
  wanted: number;
  queued: number;
  made: number;
  madeTotal: number;
  evictedTotal: number;
  regrown: number;
  coverage: number;
  skipped: { excluded: number; edited: number; steep: number };
}

const now = () => performance.now();

export class PlantField {
  readonly cellSize: number;
  radius: number;
  readonly hysteresis: number;
  readonly cells = new Map<string, PlantCell>();
  private o: PlantRecipe;
  builder?: PlantBuilder;
  madeOffThread = 0;
  private inflight = new Map<string, { cx: number; cz: number }>();
  private queue: { key: string; cx: number; cz: number }[] = [];
  private queued = new Set<string>();
  /** Cells an edit touched, made again ahead of everything else. */
  private urgent: { key: string; cx: number; cz: number }[] = [];
  private born = 0;
  private madeTotal = 0;
  private evictedTotal = 0;
  private regrown = 0;
  private skipped = { excluded: 0, edited: 0, steep: 0 };
  private last: PlantStats | null = null;
  private staged: { x: number; z: number; radius: number } | null = null;

  constructor(options: PlantFieldOptions) {
    this.cellSize = options.cellSize ?? 32;
    this.radius = options.radius ?? 320;
    this.hysteresis = options.hysteresis ?? this.cellSize * 1.5;
    this.o = {
      forest: options.forest, height: options.height, ground: options.ground, exclude: options.exclude,
      cellSize: this.cellSize, perCell: options.perCell ?? { trees: 18, bushes: 8, ferns: 20 },
      sites: options.sites, species: options.species, kinds: options.kinds,
    };
    this.builder = options.builder;
  }

  static key(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  generateCell(cx: number, cz: number): PlantCell {
    return this.cell(cx, cz, this.generate(cx, cz));
  }

  /** What grows in a cell. FloraField fills its cells another way. */
  protected generate(cx: number, cz: number): { plants: Float32Array; count: number; skipped: PlantSkips } {
    return generatePlants(cx, cz, this.o);
  }

  /** A worker knows neither the exclude function nor the digs: what they say is applied here. */
  private finish(r: { plants: Float32Array; count: number; skipped: PlantSkips }): { plants: Float32Array; count: number; skipped: PlantSkips } {
    const { exclude, ground, height, sites } = this.o;
    if (!exclude && !ground) return r;
    const p = r.plants, skipped = { ...r.skipped };
    let n = 0;
    for (let i = 0; i < r.count * PLANT_STRIDE; i += PLANT_STRIDE) {
      const x = p[i + 1]!, z = p[i + 3]!;
      // A game's own trees have their exclusions already.
      if (exclude && !(sites && (p[i]! < 2 || p[i]! > 3)) && exclude(x, z)) { skipped.excluded++; continue; }
      if (ground) {
        const g = ground(x, z);
        if (Math.abs(g - height(x, z)) > 0.4) { skipped.edited++; continue; }
        p[i + 2] = g - 0.15;
      }
      if (n !== i) p.copyWithin(n, i, i + PLANT_STRIDE);
      n += PLANT_STRIDE;
    }
    return { plants: n === p.length ? p : p.slice(0, n), count: n / PLANT_STRIDE, skipped };
  }

  private cell(cx: number, cz: number, g: { plants: Float32Array; count: number; skipped: PlantSkips }): PlantCell {
    this.skipped.excluded += g.skipped.excluded;
    this.skipped.edited += g.skipped.edited;
    this.skipped.steep += g.skipped.steep;
    return { key: PlantField.key(cx, cz), cx, cz, plants: g.plants, count: g.count, born: ++this.born };
  }

  private d2(cx: number, cz: number, x: number, z: number): number {
    const s = this.cellSize;
    return ((cx + 0.5) * s - x) ** 2 + ((cz + 0.5) * s - z) ** 2;
  }

  private wanted(x: number, z: number, radius: number): { key: string; cx: number; cz: number }[] {
    const s = this.cellSize, r = Math.ceil(radius / s), ox = Math.floor(x / s), oz = Math.floor(z / s);
    const list = [];
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const cx = ox + dx, cz = oz + dz;
      if (this.d2(cx, cz, x, z) <= (radius + s * 0.71) ** 2) list.push({ key: PlantField.key(cx, cz), cx, cz });
    }
    return list;
  }

  /** Make (and keep) the cells within `radius` of a place the traveler is about to jump to. */
  stage(x: number, z: number, radius = this.radius): void {
    this.staged = { x, z, radius };
  }

  unstage(): void {
    this.staged = null;
  }

  /** How much of the staged place is there, 0 to 1. 1 when nothing is staged. */
  stagedShare(): number {
    return this.staged ? this.coverage(this.staged.x, this.staged.z, this.staged.radius) : 1;
  }

  /** Share of the cells within `radius` of (x, z) that are there. */
  coverage(x: number, z: number, radius = this.radius): number {
    const w = this.wanted(x, z, radius);
    return w.length ? w.filter((c) => this.cells.has(c.key)).length / w.length : 1;
  }

  /** Keep plants resident around (x, z): edited cells first, then nearest first, within the budget. */
  update(x: number, z: number, budget: { maxCells?: number; maxMs?: number } = { maxCells: 6 }): PlantStats {
    const start = now();
    const wanted = this.wanted(x, z, this.radius);
    const b = this.builder, st = this.staged;
    if (st && Math.hypot(st.x - x, st.z - z) < this.cellSize) this.staged = null; // arrived
    const also = this.staged ? this.wanted(st!.x, st!.z, st!.radius) : [];
    const kept = (cx: number, cz: number) => this.d2(cx, cz, x, z) <= (this.radius + this.hysteresis) ** 2 || (!!this.staged && this.d2(cx, cz, st!.x, st!.z) <= (st!.radius + this.hysteresis) ** 2);
    let made = 0;
    if (b) {
      for (const r of b.collect()) {
        // Out of range, or made here meanwhile (an edit, or the builder failed): not needed.
        if (!this.inflight.delete(PlantField.key(r.cx, r.cz)) || !kept(r.cx, r.cz)) continue;
        this.cells.set(PlantField.key(r.cx, r.cz), this.cell(r.cx, r.cz, this.finish(r)));
        this.madeOffThread++;
        made++;
      }
      // What the workers gave up on is made here: asking them again would only lose it again.
      for (const { cx, cz } of b.failed()) {
        const key = PlantField.key(cx, cz);
        if (!this.inflight.delete(key)) continue;
        this.queued.add(key);
        this.urgent.push({ key, cx, cz });
      }
      if (!b.healthy) this.inflight.clear();
    }
    for (const c of also.length ? wanted.concat(also) : wanted) {
      if (!this.cells.has(c.key) && !this.queued.has(c.key) && !this.inflight.has(c.key)) {
        this.queued.add(c.key);
        this.queue.push(c);
      }
    }
    this.queue = this.queue.filter((q) => {
      const k = kept(q.cx, q.cz);
      if (!k) this.queued.delete(q.key);
      return k;
    });
    this.queue.sort((a, b) => this.d2(b.cx, b.cz, x, z) - this.d2(a.cx, a.cz, x, z));
    const maxCells = budget.maxCells ?? Infinity, maxMs = budget.maxMs ?? Infinity;
    let started = 0;
    while (started < maxCells && (this.urgent.length || this.queue.length)) {
      if (started > 0 && now() - start >= maxMs) break;
      const edited = this.urgent.length > 0;
      const next = this.urgent.length ? this.urgent.shift()! : this.queue.pop()!;
      this.queued.delete(next.key);
      if (!kept(next.cx, next.cz)) continue;
      started++;
      if (b?.healthy && !edited) {
        this.inflight.set(next.key, { cx: next.cx, cz: next.cz });
        b.request(next.cx, next.cz, this.d2(next.cx, next.cz, x, z));
        continue;
      }
      this.inflight.delete(next.key);
      this.cells.set(next.key, this.generateCell(next.cx, next.cz));
      made++;
    }
    for (const [key, c] of this.cells) if (!kept(c.cx, c.cz)) { this.cells.delete(key); this.evictedTotal++; }
    this.madeTotal += made;
    let ready = 0;
    for (const c of wanted) if (this.cells.has(c.key)) ready++;
    this.last = {
      resident: this.cells.size, wanted: wanted.length, queued: this.queue.length + this.urgent.length + this.inflight.size, made,
      madeTotal: this.madeTotal, evictedTotal: this.evictedTotal, regrown: this.regrown,
      coverage: wanted.length ? ready / wanted.length : 1, skipped: { ...this.skipped },
    };
    return this.last;
  }

  /**
   * The ground changed within `r` of (x, z) (a dig or a build): the cells it touches are made
   * again, first in the next update. Their old plants stay drawn until then.
   */
  invalidate(x: number, z: number, r: number): number {
    const s = this.cellSize;
    let n = 0;
    for (let cz = Math.floor((z - r) / s); cz <= Math.floor((z + r) / s); cz++) {
      for (let cx = Math.floor((x - r) / s); cx <= Math.floor((x + r) / s); cx++) {
        const key = PlantField.key(cx, cz);
        if (!this.cells.has(key) && !this.inflight.has(key) || this.urgent.some((u) => u.key === key)) continue;
        this.urgent.push({ key, cx, cz });
        this.regrown++;
        n++;
      }
    }
    return n;
  }

  stats(): PlantStats | null {
    return this.last;
  }
}

/**
 * The forest at range as one aggregated volume: a canopy surface over the ground, as tall as the
 * trees where the forest is dense and sunk under the ground where there is none, so its edges
 * come down to the ground like a forest edge. Drawn through a horizon ladder (packages/terrain)
 * beyond the near plants. It is a separate visual surface: the voxel field, collision and the
 * coverage probe never see it.
 */
/** `spec` may be a game's own forest density (0 to 1) in place of the forest field. */
export function canopyShell(spec: ForestSpec | ((x: number, z: number, y: number) => number), height: (x: number, z: number) => number, exclude?: (x: number, z: number) => boolean, top = 11, sheds?: (x: number, z: number) => number, tint?: ((x: number, z: number) => readonly [number, number, number]) | null): {
  height: (x: number, z: number) => number;
  color: (x: number, y: number, z: number) => [number, number, number];
} {
  return {
    height: (x, z) => {
      const h = height(x, z);
      if (exclude?.(x, z)) return h - 3;
      const f = typeof spec === "function" ? spec(x, z, h) : forestDensity(x, z, h, spec);
      return f < 0.08 ? h - 3 : h - 3 + (top + 3) * smooth(0.08, 0.55, f);
    },
    color: (x, _y, z) => {
      if (tint) return tint(x, z) as [number, number, number];
      // Linear RGB, between the conifers' and the broadleaf trees' own colours by how many of each
      // stand here, so the far forest is the near one's colour. The renderer reads the mix back
      // from the ratio of red to green to know which part turns in autumn.
      const v = valueNoise(x / 40, z / 40, (typeof spec === "function" ? 0 : spec.seed) + 31);
      const f = sheds ? clamp01(sheds(x, z)) : typeof spec === "function" ? 0.3 + 0.5 * v : 0.65 - 0.5 * smooth(0, 16, height(x, z));
      const g = 0.066 + (0.14 - 0.066) * f, ratio = 0.022 / 0.066 + (0.067 / 0.14 - 0.022 / 0.066) * f, light = 0.9 + 0.2 * v;
      return [g * ratio * light, g * light, (0.03 + 0.001 * f) * light];
    },
  };
}
