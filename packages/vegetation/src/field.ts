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
}

export interface FillBudget {
  maxCells?: number;
  maxMs?: number;
}

export interface FieldStats {
  resident: number;
  wanted: number;
  queued: number;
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
  private generatedTotal = 0;
  private evictedTotal = 0;
  private born = 0;
  private lastStats: FieldStats = {
    resident: 0, wanted: 0, queued: 0, generatedThisUpdate: 0, generatedTotal: 0, evictedTotal: 0, coverage: 0,
  };

  constructor(options: GrassFieldOptions) {
    this.cellSize = options.cellSize ?? 16;
    this.radius = options.radius ?? 96;
    this.bladesPerCell = options.bladesPerCell ?? 160;
    this.hysteresis = options.hysteresis ?? this.cellSize * 1.5;
    this.seed = options.seed ?? 1;
    this.height = options.height;
    this.density = options.density ?? (() => 1);
  }

  static key(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  /** Deterministic: depends only on the cell's world coordinates, seed and blade count. */
  generateCell(cx: number, cz: number): GrassCell {
    const s = this.cellSize;
    const out = new Float32Array(this.bladesPerCell * 5);
    let count = 0;
    for (let i = 0; i < this.bladesPerCell; i++) {
      const x = (cx + hash3(cx, cz, i * 3, this.seed)) * s;
      const z = (cz + hash3(cx, cz, i * 3 + 1, this.seed)) * s;
      const r = hash3(cx, cz, i * 3 + 2, this.seed);
      if (r > this.density(x, z)) continue;
      const o = count * 5;
      out[o] = x;
      out[o + 1] = this.height(x, z);
      out[o + 2] = z;
      out[o + 3] = 0.6 + r * 0.8;
      out[o + 4] = r * Math.PI * 2;
      count++;
    }
    return { key: GrassField.key(cx, cz), cx, cz, blades: out.subarray(0, count * 5), count, born: ++this.born };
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
    const wanted = this.wantedAround(x, z, this.radius);
    for (const cell of wanted) {
      if (!this.cells.has(cell.key) && !this.queued.has(cell.key)) {
        this.queued.add(cell.key);
        this.queue.push({ key: cell.key, cx: cell.cx, cz: cell.cz });
      }
    }
    // Drop queued work only when it has truly left range; never restart the queue.
    const keepR2 = (this.radius + this.hysteresis) ** 2;
    const dist2 = (cx: number, cz: number, px: number, pz: number) =>
      ((cx + 0.5) * s - px) ** 2 + ((cz + 0.5) * s - pz) ** 2;
    this.queue = this.queue.filter((q) => {
      const keep = dist2(q.cx, q.cz, x, z) <= keepR2;
      if (!keep) this.queued.delete(q.key);
      return keep;
    });
    this.queue.sort((a, b) => dist2(b.cx, b.cz, ax, az) - dist2(a.cx, a.cz, ax, az)); // nearest last → pop()
    let made = 0;
    const maxCells = budget.maxCells ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    while (this.queue.length && made < maxCells) {
      if (made > 0 && now() - start >= maxMs) break;
      const next = this.queue.pop()!;
      this.queued.delete(next.key);
      this.cells.set(next.key, this.generateCell(next.cx, next.cz));
      made++;
    }
    for (const [key, cell] of this.cells) {
      if (dist2(cell.cx, cell.cz, x, z) > keepR2) {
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
      generatedThisUpdate: made,
      generatedTotal: this.generatedTotal,
      evictedTotal: this.evictedTotal,
      coverage: wanted.length ? ready / wanted.length : 1,
    };
    return this.lastStats;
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
