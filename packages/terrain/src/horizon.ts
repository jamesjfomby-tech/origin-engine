/**
 * HorizonLadder: a distance that is never blank.
 *
 * The failure this removes: far terrain that is missing for a while because chunks out of
 * range are unloaded before their replacements exist, and the far end of a scan-order
 * queue is reached last.
 *
 * The ladder is a set of nested square grids (a geometry clipmap). Every level has the
 * same vertex count; each one is twice as wide and half as detailed as the one inside it.
 * Rules:
 *  1. The coarsest level is built synchronously at start-up. It is essential and is never
 *     removed, so there is always ground to the horizon.
 *  2. A level that has to move is rebuilt into a pending buffer, a few rows per update,
 *     inside a vertex and/or millisecond budget. The old grid keeps drawing until the new
 *     one is complete, then the two swap. Nothing is unloaded before its replacement.
 *  3. Work that is still useful is never thrown away. If the traveler moves again while a
 *     level is rebuilding, that rebuild finishes first.
 *  4. The coarsest level goes first when it has to move; after that the most out-of-date
 *     level goes first, so detail follows the traveler.
 *  5. A place the traveler is about to jump to can be staged: its levels are built while the
 *     old ones still draw, and all swap in together on arrival. After a jump nobody announced,
 *     the horizon and one nearer level are built at once: a long frame, but never blank ground.
 */

export interface LadderOptions {
  levels?: number;
  /** Quads per side of each level. Even. */
  gridCells?: number;
  baseSpacing?: number;
  height: (x: number, z: number) => number;
  color?: (x: number, y: number, z: number) => [number, number, number];
  /** Builds whole levels off the main thread (see packages/workers). Optional. */
  builder?: LadderBuilder;
}

/**
 * Something that builds a complete level elsewhere (a worker pool). The ladder keeps every
 * rule: it asks coarsest first, spends the same vertex budget per frame as the main-thread
 * path, swaps a level only when its finished grid arrives, and if the builder stops being
 * healthy or loses a job, the ladder builds that level itself.
 */
export interface LadderBuilder {
  readonly healthy: boolean;
  request(level: number, cx: number, cz: number, spacing: number, gridCells: number, levels: number): void;
  collect(): { level: number; cx: number; cz: number; positions: Float32Array; colors: Float32Array; normals: Float32Array }[];
  failed(): { level: number; cx: number; cz: number }[];
}

export interface LadderBudget {
  maxVertices?: number;
  maxMs?: number;
}

export interface LadderLevel {
  level: number;
  spacing: number;
  half: number;
  cx: number;
  cz: number;
  positions: Float32Array;
  colors: Float32Array;
  /** Unit normals, computed from the finished grid, so renderers never recompute them. */
  normals: Float32Array;
  /** Bumps when a new grid is swapped in. Renderers re-upload when it changes. */
  version: number;
}

interface Pending {
  cx: number;
  cz: number;
  row: number;
  /** Handed to the builder; its rows are not filled here. */
  requested?: boolean;
  positions: Float32Array;
  colors: Float32Array;
  normals: Float32Array;
}

/**
 * Normals of a finished (stride x stride) grid from neighbouring heights, one-sided at the
 * edges. Shared by the main-thread path and the worker so both produce identical output.
 */
export function gridNormals(positions: Float32Array, stride: number, spacing: number, out: Float32Array): Float32Array {
  for (let r = 0; r < stride; r++) {
    const r0 = r > 0 ? r - 1 : r;
    const r1 = r < stride - 1 ? r + 1 : r;
    for (let c = 0; c < stride; c++) {
      const c0 = c > 0 ? c - 1 : c;
      const c1 = c < stride - 1 ? c + 1 : c;
      const dx = (positions[(r * stride + c1) * 3 + 1]! - positions[(r * stride + c0) * 3 + 1]!) / ((c1 - c0) * spacing);
      const dz = (positions[(r1 * stride + c) * 3 + 1]! - positions[(r0 * stride + c) * 3 + 1]!) / ((r1 - r0) * spacing);
      const inv = 1 / Math.hypot(dx, 1, dz);
      const i = (r * stride + c) * 3;
      out[i] = -dx * inv;
      out[i + 1] = inv;
      out[i + 2] = -dz * inv;
    }
  }
  return out;
}

/**
 * Fill rows [from, to) of a ladder grid centred on (cx, cz). The single source of truth for
 * ladder vertices: HorizonLadder uses it row by row, the worker uses it for a whole level.
 */
export function fillLadderRows(
  grid: { cx: number; cz: number; positions: Float32Array; colors: Float32Array },
  level: number,
  gridCells: number,
  spacing: number,
  from: number,
  to: number,
  height: (x: number, z: number) => number,
  color: (x: number, y: number, z: number) => [number, number, number],
): void {
  const stride = gridCells + 1;
  const n2 = gridCells / 2;
  // Outer levels sit a little lower so the finer level inside always wins the depth test.
  const sink = level * 0.04 * spacing;
  for (let r = from; r < to; r++) {
    for (let c = 0; c < stride; c++) {
      const x = grid.cx + (c - n2) * spacing;
      const z = grid.cz + (r - n2) * spacing;
      const y = height(x, z);
      const i = (r * stride + c) * 3;
      grid.positions[i] = x;
      grid.positions[i + 1] = y - sink;
      grid.positions[i + 2] = z;
      const [cr, cg, cb] = color(x, y, z);
      grid.colors[i] = cr;
      grid.colors[i + 1] = cg;
      grid.colors[i + 2] = cb;
    }
  }
}

const now = () => (globalThis.performance ? performance.now() : Date.now());

/** Returned when nothing was swapped in. */
const NONE: number[] = [];

export class HorizonLadder {
  readonly levels: number;
  readonly gridCells: number;
  readonly baseSpacing: number;
  readonly stride: number;
  readonly indices: Uint32Array;
  readonly displayed: LadderLevel[] = [];
  private pending: (Pending | null)[] = [];
  private height: (x: number, z: number) => number;
  private color: (x: number, y: number, z: number) => [number, number, number];
  swaps = 0;
  verticesBuilt = 0;
  /** Vertices built off the main thread (included in verticesBuilt). */
  verticesOffThread = 0;
  builder?: LadderBuilder;
  private credit = 0;
  private staged: { x: number; z: number; levels: Pending[] } | null = null;
  /** Jumps that nobody announced, so ground had to be built inside one update. */
  surprised = 0;

  constructor(x: number, z: number, options: LadderOptions) {
    this.levels = options.levels ?? 6;
    this.gridCells = options.gridCells ?? 64;
    if (this.gridCells % 2) throw new Error("gridCells must be even");
    this.baseSpacing = options.baseSpacing ?? 2;
    this.height = options.height;
    this.color = options.color ?? (() => [0.3, 0.5, 0.3]);
    this.builder = options.builder;
    this.stride = this.gridCells + 1;
    const n = this.gridCells;
    this.indices = new Uint32Array(n * n * 6);
    let k = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const i = r * this.stride + c;
        this.indices[k++] = i;
        this.indices[k++] = i + this.stride;
        this.indices[k++] = i + 1;
        this.indices[k++] = i + 1;
        this.indices[k++] = i + this.stride;
        this.indices[k++] = i + this.stride + 1;
      }
    }
    // Every level starts built so the first frame is whole. Coarsest first: it is essential.
    for (let l = this.levels - 1; l >= 0; l--) {
      const [cx, cz] = this.target(l, x, z);
      const p = this.allocate(cx, cz);
      this.fillRows(l, p, this.stride);
      this.displayed[l] = this.toLevel(l, p, 1);
      this.pending[l] = null;
    }
  }

  spacing(level: number): number {
    return this.baseSpacing * 2 ** level;
  }

  /** Half-width of a level's grid in world units. */
  half(level: number): number {
    return (this.gridCells / 2) * this.spacing(level);
  }

  /** Radius around the traveler that is guaranteed covered by the coarsest level. */
  horizon(): number {
    const top = this.levels - 1;
    return this.half(top) - 2 * this.spacing(top);
  }

  private target(level: number, x: number, z: number): [number, number] {
    const snap = this.spacing(level) * 2;
    return [Math.round(x / snap) * snap, Math.round(z / snap) * snap];
  }

  private allocate(cx: number, cz: number): Pending {
    const count = this.stride * this.stride;
    return {
      cx,
      cz,
      row: 0,
      positions: new Float32Array(count * 3),
      colors: new Float32Array(count * 3),
      normals: new Float32Array(count * 3),
    };
  }

  private fillRows(level: number, p: Pending, rows: number): number {
    const to = Math.min(this.stride, p.row + rows);
    const done = to - p.row;
    fillLadderRows(p, level, this.gridCells, this.spacing(level), p.row, to, this.height, this.color);
    p.row = to;
    this.verticesBuilt += done * this.stride;
    if (p.row === this.stride) gridNormals(p.positions, this.stride, this.spacing(level), p.normals);
    return done;
  }

  private toLevel(level: number, p: Pending, version: number): LadderLevel {
    return {
      level,
      spacing: this.spacing(level),
      half: this.half(level),
      cx: p.cx,
      cz: p.cz,
      positions: p.positions,
      colors: p.colors,
      normals: p.normals,
      version,
    };
  }

  /** Build every level around a place the traveler is about to jump to. The displayed ground stays. */
  stage(x: number, z: number): void {
    if (this.staged && Math.hypot(this.staged.x - x, this.staged.z - z) < this.half(0) / 2) return;
    const levels: Pending[] = [];
    for (let l = 0; l < this.levels; l++) levels[l] = this.allocate(...this.target(l, x, z));
    this.staged = { x, z, levels };
  }

  unstage(): void {
    this.staged = null;
  }

  get hasStaged(): boolean {
    return !!this.staged;
  }

  /** How much of the staged place is built, 0 to 1. 1 when nothing is staged. */
  stagedShare(): number {
    if (!this.staged) return 1;
    let done = 0;
    for (const p of this.staged.levels) if (p.row === this.stride) done++;
    return done / this.levels;
  }

  /** Staged levels are extra: workers take them all at once, or this thread builds rows for `maxMs`. */
  private advanceStage(maxMs: number): void {
    const s = this.staged!, start = now(), b = this.builder;
    for (let l = this.levels - 1; l >= 0; l--) {
      const p = s.levels[l]!;
      if (p.row === this.stride) continue;
      if (b?.healthy) {
        if (!p.requested) b.request(l, p.cx, p.cz, this.spacing(l), this.gridCells, this.levels);
        p.requested = true;
        continue;
      }
      p.requested = false;
      while (p.row < this.stride) {
        this.fillRows(l, p, 1);
        if (now() - start >= maxMs) return;
      }
    }
  }

  /** After a jump: what was staged here swaps in as one; what is missing is built now or next. */
  private arrive(x: number, z: number): number[] {
    const swapped: number[] = [];
    const show = (l: number, p: Pending) => {
      this.displayed[l] = this.toLevel(l, p, this.displayed[l]!.version + 1);
      this.pending[l] = null;
      this.swaps++;
      swapped.push(l);
    };
    const s = this.staged;
    if (s && Math.hypot(s.x - x, s.z - z) < this.half(0) / 2) {
      s.levels.forEach((p, l) => {
        if (p.row === this.stride) show(l, p);
        else this.pending[l] = p;
      });
      this.staged = null;
    }
    if (!this.covers(x, z)) {
      this.surprised++;
      for (const l of new Set([this.levels - 1, Math.min(2, this.levels - 1)])) {
        const p = this.allocate(...this.target(l, x, z));
        this.fillRows(l, p, this.stride);
        show(l, p);
      }
    }
    return swapped;
  }

  /** Advance rebuilds inside the budget. Returns the levels swapped in during this call. */
  update(x: number, z: number, budget: LadderBudget = { maxVertices: 4096 }): number[] {
    const near = this.displayed[0]!;
    let arrived = NONE;
    if (Math.abs(x - near.cx) > near.half || Math.abs(z - near.cz) > near.half) arrived = this.arrive(x, z);
    const swapped = this.advance(x, z, budget);
    if (this.staged) this.advanceStage(Math.min(1, budget.maxMs ?? 1));
    return arrived.length ? arrived.concat(swapped) : swapped;
  }

  private advance(x: number, z: number, budget: LadderBudget): number[] {
    const start = now();
    const maxV = budget.maxVertices ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    let spent = 0;
    // Start rebuilds for levels whose snapped centre moved (unless one is already running).
    for (let l = 0; l < this.levels; l++) {
      if (this.pending[l]) continue;
      const snap = this.spacing(l) * 2, cx = Math.round(x / snap) * snap, cz = Math.round(z / snap) * snap;
      const d = this.displayed[l]!;
      if (cx !== d.cx || cz !== d.cz) this.pending[l] = this.allocate(cx, cz);
    }
    let waiting = 0;
    for (let l = 0; l < this.levels; l++) if (this.pending[l]) waiting++;
    if (!waiting && !(this.staged && this.builder?.healthy)) {
      // Nothing to build; the vertex budget still accrues, as it does below.
      const verts = this.stride * this.stride;
      if (this.builder?.healthy) this.credit = Math.min(this.credit + maxV, Math.max(maxV, verts * 2));
      return NONE;
    }
    const swapped: number[] = [];
    // The coarsest level is essential: when it must move, it goes first, so the horizon
    // margin is never used up. The rest go most out-of-date first, in their own grid steps.
    const top = this.levels - 1;
    const order = [...Array(this.levels).keys()]
      .filter((l) => this.pending[l])
      .sort((a, b) => (a === top ? -1 : b === top ? 1 : this.staleness(b, x, z) - this.staleness(a, x, z)));
    if (this.builder?.healthy) return this.updateOffThread(order, maxV, swapped);
    for (const l of order) {
      const p = this.pending[l]!;
      p.requested = false; // a builder that died leaves its levels to the main thread
      while (p.row < this.stride) {
        if (spent + this.stride > maxV) return swapped;
        if (spent > 0 && now() - start >= maxMs) return swapped;
        this.fillRows(l, p, 1);
        spent += this.stride;
      }
      this.displayed[l] = this.toLevel(l, p, this.displayed[l]!.version + 1);
      this.pending[l] = null;
      this.swaps++;
      swapped.push(l);
    }
    return swapped;
  }

  /**
   * Off-thread path: integrate finished levels, hand back lost ones, then request levels in
   * priority order as the per-frame vertex budget accrues (unspent budget carries over, so
   * a level larger than one frame's budget is requested once enough has built up). The same
   * vertex budget as the main-thread path, so coverage is comparable; only where the work
   * runs differs.
   */
  private updateOffThread(order: number[], maxV: number, swapped: number[]): number[] {
    const b = this.builder!;
    const levelVerts = this.stride * this.stride;
    for (const r of b.collect()) {
      const mine = (p?: Pending | null) => !!p?.requested && p.row < this.stride && p.cx === r.cx && p.cz === r.cz;
      const s = this.staged?.levels[r.level], here = mine(this.pending[r.level]), p = here ? this.pending[r.level]! : s;
      if (!p || !mine(p)) continue;
      p.positions = r.positions;
      p.colors = r.colors;
      p.normals = r.normals;
      p.row = this.stride;
      if (!here) {
        this.verticesBuilt += levelVerts;
        this.verticesOffThread += levelVerts;
        continue;
      }
      this.displayed[r.level] = this.toLevel(r.level, p, this.displayed[r.level]!.version + 1);
      this.pending[r.level] = null;
      this.swaps++;
      this.verticesBuilt += levelVerts;
      this.verticesOffThread += levelVerts;
      swapped.push(r.level);
    }
    for (const f of b.failed()) {
      const p = this.pending[f.level];
      if (p && p.cx === f.cx && p.cz === f.cz) p.requested = false;
      const s = this.staged?.levels[f.level];
      if (s && s.cx === f.cx && s.cz === f.cz) s.requested = false;
    }
    this.credit = Math.min(this.credit + maxV, Math.max(maxV, levelVerts * 2));
    for (const l of order) {
      const p = this.pending[l];
      if (!p || p.requested) continue;
      if (this.credit < levelVerts) break;
      if (!b.healthy) break;
      b.request(l, p.cx, p.cz, this.spacing(l), this.gridCells, this.levels);
      p.requested = true;
      this.credit -= levelVerts;
    }
    return swapped;
  }

  private staleness(level: number, x: number, z: number): number {
    const d = this.displayed[level]!;
    return Math.hypot(d.cx - x, d.cz - z) / this.spacing(level);
  }

  /** True if some displayed level covers the point. */
  covers(x: number, z: number): boolean {
    for (const d of this.displayed) {
      if (Math.abs(x - d.cx) <= d.half && Math.abs(z - d.cz) <= d.half) return true;
    }
    return false;
  }

  /** Finest displayed level covering a point (lower is more detailed), or -1. */
  detailAt(x: number, z: number): number {
    for (const d of this.displayed) {
      if (Math.abs(x - d.cx) <= d.half && Math.abs(z - d.cz) <= d.half) return d.level;
    }
    return -1;
  }

  pendingLevels(): number[] {
    return this.pending.map((p, l) => (p ? l : -1)).filter((l) => l >= 0);
  }
}

/**
 * The typical pattern, kept only as a benchmark baseline. Do not ship it.
 * Fixed-size chunks in a view radius; chunks that leave range are unloaded at once;
 * missing chunks are queued in scan order and built inside the same vertex budget.
 */
export class ChunkStreamer {
  readonly chunkSize: number;
  readonly resolution: number;
  readonly viewChunks: number;
  readonly loaded = new Map<string, { cx: number; cz: number; positions: Float32Array; colors: Float32Array }>();
  private queue: { cx: number; cz: number; key: string }[] = [];
  private queued = new Set<string>();
  private height: (x: number, z: number) => number;
  private color: (x: number, y: number, z: number) => [number, number, number];
  verticesBuilt = 0;
  private credit = 0;

  constructor(options: {
    chunkSize?: number;
    resolution?: number;
    viewChunks?: number;
    height: (x: number, z: number) => number;
    color?: (x: number, y: number, z: number) => [number, number, number];
  }) {
    this.chunkSize = options.chunkSize ?? 64;
    this.resolution = options.resolution ?? 4;
    this.viewChunks = options.viewChunks ?? 8;
    this.height = options.height;
    this.color = options.color ?? (() => [0.3, 0.5, 0.3]);
  }

  get side(): number {
    return Math.round(this.chunkSize / this.resolution) + 1;
  }

  update(x: number, z: number, budget: LadderBudget = { maxVertices: 4096 }): void {
    const ox = Math.floor(x / this.chunkSize);
    const oz = Math.floor(z / this.chunkSize);
    const v = this.viewChunks;
    for (const [key, c] of this.loaded) {
      if (Math.abs(c.cx - ox) > v || Math.abs(c.cz - oz) > v) this.loaded.delete(key);
    }
    this.queue = this.queue.filter((q) => {
      const keep = Math.abs(q.cx - ox) <= v && Math.abs(q.cz - oz) <= v;
      if (!keep) this.queued.delete(q.key);
      return keep;
    });
    for (let dz = -v; dz <= v; dz++) {
      for (let dx = -v; dx <= v; dx++) {
        const cx = ox + dx;
        const cz = oz + dz;
        const key = `${cx},${cz}`;
        if (!this.loaded.has(key) && !this.queued.has(key)) {
          this.queued.add(key);
          this.queue.push({ cx, cz, key });
        }
      }
    }
    // Same budget as the ladder: unspent vertex budget carries over, so a chunk larger than
    // one frame's budget is built once enough has accrued. Neither side gets extra work.
    const start = now();
    const maxV = budget.maxVertices ?? Infinity;
    const maxMs = budget.maxMs ?? Infinity;
    const per = this.side * this.side;
    this.credit = Math.min(this.credit + maxV, Math.max(per * 4, maxV));
    let built = 0;
    while (this.queue.length && this.credit >= per) {
      if (built > 0 && now() - start >= maxMs) break;
      const q = this.queue.shift()!;
      this.queued.delete(q.key);
      this.loaded.set(q.key, this.build(q.cx, q.cz));
      this.credit -= per;
      built++;
    }
    if (!this.queue.length) this.credit = Math.min(this.credit, per);
  }

  private build(cx: number, cz: number) {
    const n = this.side;
    const positions = new Float32Array(n * n * 3);
    const colors = new Float32Array(n * n * 3);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = cx * this.chunkSize + c * this.resolution;
        const z = cz * this.chunkSize + r * this.resolution;
        const y = this.height(x, z);
        const i = (r * n + c) * 3;
        positions[i] = x;
        positions[i + 1] = y;
        positions[i + 2] = z;
        const [cr, cg, cb] = this.color(x, y, z);
        colors[i] = cr;
        colors[i + 1] = cg;
        colors[i + 2] = cb;
      }
    }
    this.verticesBuilt += n * n;
    return { cx, cz, positions, colors };
  }

  covers(x: number, z: number): boolean {
    return this.loaded.has(`${Math.floor(x / this.chunkSize)},${Math.floor(z / this.chunkSize)}`);
  }
}
