/**
 * GrassField: grass that stays resident.
 *
 * The failure this removes: grass that only fills in after the player stops, sometimes
 * taking tens of seconds. That happens when a field is rebuilt around the player, the
 * rebuild queue is restarted on every move, and cells are generated in a fixed scan order.
 *
 * Here grass lives in world-anchored cells. A cell is generated once, from its world
 * coordinates only, and kept while it is in range. The fill queue is re-ordered nearest
 * first each update but never thrown away, so moving never costs work already done, and
 * a cell that is still wanted is never cancelled. Work is capped by a cell count and/or a
 * millisecond budget, so the frame is protected.
 */

export interface GrassCell {
  key: string;
  cx: number;
  cz: number;
  /** Packed blades: x, y, z, scale, phase (5 floats each). */
  blades: Float32Array;
  count: number;
  /** Increments every time the field's resident set changes; renderers can diff on it. */
  born: number;
  /**
   * Optional per-blade instance transforms (16 floats each, column-major), filled by a
   * worker so the renderer does not build them on the main thread. See bladeMatrices().
   */
  matrices?: Float32Array;
  /** Optional per-blade linear RGB tint (3 floats each). See bladeTints(). */
  tints?: Float32Array;
}

export interface GrassFieldOptions {
  cellSize?: number;
  /** World-space radius kept filled around the traveler. */
  radius?: number;
  bladesPerCell?: number;
  /** Extra distance before an out-of-range cell is evicted (prevents thrash at the edge). */
  hysteresis?: number;
  seed?: number;
  height: (x: number, z: number) => number;
  /** Return 0 to leave a spot bare (roads, rock, water). Default: always grow. */
  density?: (x: number, z: number) => number;
  /** Generates cells off the main thread (see packages/workers). Optional. */
  builder?: GrassBuilder;
}

/**
 * Something that generates cells elsewhere (a worker pool). The field still decides which
 * cells to fill and in what order, spends the same cell budget per frame, and keeps a cell
 * only if it is still in range and was built at the current density when it arrives. Cells
 * a builder loses, or every cell once it is unhealthy, go back to the main-thread queue.
 */
export interface GrassBuilder {
  readonly healthy: boolean;
  request(cx: number, cz: number, bladesPerCell: number, priority?: number): void;
  collect(): { cx: number; cz: number; bladesPerCell: number; blades: Float32Array; count: number; matrices?: Float32Array; tints?: Float32Array }[];
  failed(): { cx: number; cz: number }[];
}

export interface FillBudget {
  maxCells?: number;
  maxMs?: number;
}

export interface FieldStats {
  resident: number;
  wanted: number;
  queued: number;
  /** Cells handed to a builder and not yet back. */
  inflight: number;
  generatedThisUpdate: number;
  generatedTotal: number;
  evictedTotal: number;
  coverage: number;
}

function hash3(x: number, z: number, i: number, seed: number): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(i | 0, 1103515245) ^ Math.imul(seed | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

const now = () => (globalThis.performance ? performance.now() : Date.now());

/**
 * Blades of one world cell. Depends only on the cell's coordinates, size, seed and blade
 * count, so the main thread and a worker produce identical cells.
 */
export function generateGrassBlades(
  cx: number,
  cz: number,
  cellSize: number,
  bladesPerCell: number,
  seed: number,
  height: (x: number, z: number) => number,
  density: (x: number, z: number) => number,
): { blades: Float32Array; count: number } {
  const s = cellSize;
  const out = new Float32Array(bladesPerCell * 5);
  let count = 0;
  for (let i = 0; i < bladesPerCell; i++) {
    const x = (cx + hash3(cx, cz, i * 3, seed)) * s;
    const z = (cz + hash3(cx, cz, i * 3 + 1, seed)) * s;
    const r = hash3(cx, cz, i * 3 + 2, seed);
    if (r > density(x, z)) continue;
    const o = count * 5;
    out[o] = x;
    out[o + 1] = height(x, z);
    out[o + 2] = z;
    out[o + 3] = 0.6 + r * 0.8;
    out[o + 4] = r * Math.PI * 2;
    count++;
  }
  return { blades: out.slice(0, count * 5), count };
}

/** Per-blade tint chosen from a small palette by blade phase (linear RGB triples). */
export function bladeTints(blades: Float32Array, count: number, palette: readonly (readonly number[])[], out = new Float32Array(count * 3)): Float32Array {
  const n = palette.length;
  for (let i = 0; i < count; i++) {
    const t = palette[Math.min(n - 1, ((blades[i * 5 + 4]! * n) / (Math.PI * 2)) | 0)]!;
    out[i * 3] = t[0]!;
    out[i * 3 + 1] = t[1]!;
    out[i * 3 + 2] = t[2]!;
  }
  return out;
}

/**
 * Instance transforms for packed blades: rotation by phase about Y, width and height from
 * scale, translation to the blade root. 16 floats per blade, column-major (three.js order).
 */
export function bladeMatrices(blades: Float32Array, count: number, out = new Float32Array(count * 16)): Float32Array {
  for (let i = 0; i < count; i++) {
    const b = i * 5;
    const sc = blades[b + 3]!;
    const ph = blades[b + 4]!;
    const cs = Math.cos(ph);
    const sn = Math.sin(ph);
    const w = 0.13 * sc;
    const h = 0.55 * sc + 0.25;
    const o = i * 16;
    out[o] = cs * w; out[o + 1] = 0; out[o + 2] = -sn * w; out[o + 3] = 0;
    out[o + 4] = 0; out[o + 5] = h; out[o + 6] = 0; out[o + 7] = 0;
    out[o + 8] = sn * w; out[o + 9] = 0; out[o + 10] = cs * w; out[o + 11] = 0;
    out[o + 12] = blades[b]!; out[o + 13] = blades[b + 1]! - 0.05; out[o + 14] = blades[b + 2]!; out[o + 15] = 1;
  }
  return out;
}

export class GrassField {
  readonly cellSize: number;
  radius: number;
  bladesPerCell: number;
  readonly hysteresis: number;
  readonly seed: number;
  private height: (x: number, z: number) => number;
  private density: (x: number, z: number) => number;
  readonly cells = new Map<string, GrassCell>();
  private queue: { key: string; cx: number; cz: number }[] = [];
  private queued = new Set<string>();
  private inflight = new Map<string, { cx: number; cz: number }>();
  builder?: GrassBuilder;
  generatedOffThread = 0;
  private generatedTotal = 0;
  private evictedTotal = 0;
  private born = 0;
  /** A place the traveler is about to jump to: its cells are made and kept as well. */
  private staged: { x: number; z: number; radius: number } | null = null;
  private lastStats: FieldStats = {
    resident: 0, wanted: 0, queued: 0, inflight: 0, generatedThisUpdate: 0, generatedTotal: 0, evictedTotal: 0, coverage: 0,
  };

  constructor(options: GrassFieldOptions) {
    this.cellSize = options.cellSize ?? 16;
    this.radius = options.radius ?? 96;
    this.bladesPerCell = options.bladesPerCell ?? 160;
    this.hysteresis = options.hysteresis ?? this.cellSize * 1.5;
    this.seed = options.seed ?? 1;
    this.height = options.height;
    this.density = options.density ?? (() => 1);
    this.builder = options.builder;
  }

  static key(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  /** Deterministic: depends only on the cell's world coordinates, seed and blade count. */
  generateCell(cx: number, cz: number): GrassCell {
    const { blades, count } = generateGrassBlades(cx, cz, this.cellSize, this.bladesPerCell, this.seed, this.height, this.density);
    return { key: GrassField.key(cx, cz), cx, cz, blades, count, born: ++this.born };
  }

  private wantedAround(x: number, z: number, radius: number): { key: string; cx: number; cz: number; d2: number }[] {
    const s = this.cellSize;
    const r = Math.ceil(radius / s);
    const ox = Math.floor(x / s);
    const oz = Math.floor(z / s);
    const list: { key: string; cx: number; cz: number; d2: number }[] = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = ox + dx;
        const cz = oz + dz;
        const mx = (cx + 0.5) * s - x;
        const mz = (cz + 0.5) * s - z;
        const d2 = mx * mx + mz * mz;
        if (d2 <= (radius + s * 0.71) ** 2) list.push({ key: GrassField.key(cx, cz), cx, cz, d2 });
      }
    }
    return list;
  }

  /** Make (and keep) the cells within `radius` of another place too, behind the ones around the traveler. */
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

  /**
   * Keep the field filled around (x, z). Returns stats for this update.
   * vx/vz (optional) bias the order toward where the traveler is heading.
   */
  update(x: number, z: number, budget: FillBudget = { maxCells: 4 }, vx = 0, vz = 0): FieldStats {
    const start = now();
    const s = this.cellSize;
    // Look ahead: order by distance to a point slightly in front of the traveler.
    const lead = Math.min(1.5, Math.hypot(vx, vz) * 0.08);
    const ax = x + vx * lead;
    const az = z + vz * lead;
    const wanted = this.wantedAround(x, z, this.radius), st = this.staged;
    if (st && Math.hypot(st.x - x, st.z - z) < this.cellSize) this.staged = null; // arrived
    const also = this.staged ? this.wantedAround(st!.x, st!.z, st!.radius) : [];
    const offThread = !!this.builder?.healthy;
    let made = 0;
    if (this.builder) made += this.integrate(x, z);
    if (!offThread && this.inflight.size) {
      // The builder stopped: everything it held goes back to the main-thread queue.
      for (const [key, c] of this.inflight) this.enqueue(key, c.cx, c.cz);
      this.inflight.clear();
    }
    for (const cell of also.length ? wanted.concat(also) : wanted) {
      if (!this.cells.has(cell.key) && !this.queued.has(cell.key) && !this.inflight.has(cell.key)) {
        this.queued.add(cell.key);
        this.queue.push({ key: cell.key, cx: cell.cx, cz: cell.cz });
      }
    }
    // Drop queued work only when it has truly left range; never restart the queue.
    const keepR2 = (this.radius + this.hysteresis) ** 2;
    const kept = (cx: number, cz: number) => dist2(cx, cz, x, z) <= keepR2 || (!!this.staged && dist2(cx, cz, st!.x, st!.z) <= (st!.radius + this.hysteresis) ** 2);
    const dist2 = (cx: number, cz: number, px: number, pz: number) =>
      ((cx + 0.5) * s - px) ** 2 + ((cz + 0.5) * s - pz) ** 2;
    this.queue = this.queue.filter((q) => {
      const keep = kept(q.cx, q.cz);
      if (!keep) this.queued.delete(q.key);
      return keep;
    });
    this.queue.sort((a, b) => dist2(b.cx, b.cz, ax, az) - dist2(a.cx, a.cz, ax, az)); // nearest last → pop()
    const maxCells = budget.maxCells ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    let started = 0;
    while (this.queue.length && started < maxCells) {
      if (started > 0 && now() - start >= maxMs) break;
      const next = this.queue.pop()!;
      this.queued.delete(next.key);
      if (offThread) {
        this.inflight.set(next.key, { cx: next.cx, cz: next.cz });
        this.builder!.request(next.cx, next.cz, this.bladesPerCell, dist2(next.cx, next.cz, ax, az));
      } else {
        this.cells.set(next.key, this.generateCell(next.cx, next.cz));
        made++;
      }
      started++;
    }
    for (const [key, cell] of this.cells) {
      if (!kept(cell.cx, cell.cz)) {
        this.cells.delete(key);
        this.evictedTotal++;
      }
    }
    this.generatedTotal += made;
    let ready = 0;
    for (const cell of wanted) if (this.cells.has(cell.key)) ready++;
    this.lastStats = {
      resident: this.cells.size,
      wanted: wanted.length,
      queued: this.queue.length,
      inflight: this.inflight.size,
      generatedThisUpdate: made,
      generatedTotal: this.generatedTotal,
      evictedTotal: this.evictedTotal,
      coverage: wanted.length ? ready / wanted.length : 1,
    };
    return this.lastStats;
  }

  private enqueue(key: string, cx: number, cz: number): void {
    if (this.queued.has(key)) return;
    this.queued.add(key);
    this.queue.push({ key, cx, cz });
  }

  /** Take finished cells from the builder. Returns cells made resident. */
  private integrate(x: number, z: number): number {
    const b = this.builder!;
    const s = this.cellSize;
    const keepR2 = (this.radius + this.hysteresis) ** 2;
    let made = 0;
    const requeue = (cx: number, cz: number) => this.enqueue(GrassField.key(cx, cz), cx, cz);
    for (const r of b.collect()) {
      const key = GrassField.key(r.cx, r.cz);
      if (!this.inflight.delete(key)) continue; // abandoned when the builder failed
      const far = (px: number, pz: number, r2: number) => ((r.cx + 0.5) * s - px) ** 2 + ((r.cz + 0.5) * s - pz) ** 2 > r2, st = this.staged;
      if (far(x, z, keepR2) && !(st && !far(st.x, st.z, (st.radius + this.hysteresis) ** 2))) continue;
      if (r.bladesPerCell !== this.bladesPerCell) {
        requeue(r.cx, r.cz);
        continue;
      }
      const cell: GrassCell = { key, cx: r.cx, cz: r.cz, blades: r.blades, count: r.count, born: ++this.born };
      if (r.matrices) cell.matrices = r.matrices;
      if (r.tints) cell.tints = r.tints;
      this.cells.set(key, cell);
      this.generatedOffThread++;
      made++;
    }
    for (const f of b.failed()) {
      if (this.inflight.delete(GrassField.key(f.cx, f.cz))) requeue(f.cx, f.cz);
    }
    return made;
  }

  /** Fraction of wanted cells within `radius` of (x, z) that are resident. */
  coverage(x: number, z: number, radius = this.radius): number {
    const wanted = this.wantedAround(x, z, radius);
    if (!wanted.length) return 1;
    let ready = 0;
    for (const cell of wanted) if (this.cells.has(cell.key)) ready++;
    return ready / wanted.length;
  }

  stats(): FieldStats {
    return { ...this.lastStats };
  }

  /** Change blade density. Existing cells stay drawn until their replacement is generated. */
  setBladesPerCell(count: number): void {
    if (count === this.bladesPerCell) return;
    this.bladesPerCell = count;
    for (const cell of this.cells.values()) {
      if (!this.queued.has(cell.key)) {
        this.queued.add(cell.key);
        this.queue.push({ key: cell.key, cx: cell.cx, cz: cell.cz });
      }
    }
  }
}

/**
 * Instances for tufts in place of single blades (slice 58): each "blade" of a cell is a small clump,
 * 0.3 to 0.6 m high, in the colour of the ground it stands on, so a meadow has no seam where its
 * blades end. Built by a worker or by the page, the same either way.
 */
export function tuftInstances(
  blades: Float32Array, count: number, color: (x: number, y: number, z: number) => [number, number, number], palette: readonly (readonly number[])[],
): { matrices: Float32Array; tints: Float32Array } {
  const m = new Float32Array(count * 16), t = new Float32Array(count * 3), n = palette.length;
  for (let i = 0; i < count; i++) {
    const b = i * 5, x = blades[b]!, y = blades[b + 1]!, z = blades[b + 2]!, k = (blades[b + 3]! - 0.6) / 0.8, turn = blades[b + 4]! * 5.7;
    const w = 0.72 + 0.45 * k, h = 0.26 + 0.3 * k * k + 0.05 * Math.sin(x * 0.23 + z * 0.17), c = Math.cos(turn) * w, s = Math.sin(turn) * w, o = i * 16;
    m[o] = c; m[o + 2] = -s; m[o + 5] = h; m[o + 8] = s; m[o + 10] = c; m[o + 12] = x; m[o + 13] = y - 0.02; m[o + 14] = z; m[o + 15] = 1;
    const g = color(x, y, z), p = palette[Math.min(n - 1, Math.floor(k * n))]!, light = 1.5 + 0.35 * k;
    for (let j = 0; j < 3; j++) t[i * 3 + j] = g[j]! * light * 0.72 + p[j]! * 0.28;
  }
  return { matrices: m, tints: t };
}
