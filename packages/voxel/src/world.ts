/**
 * VoxelWorld: a voxel clipmap that applies the horizon-ladder rules to chunks.
 *
 * Levels 0..levels−1. Level L has voxels of baseVoxel × 2^L and chunks of `cells` voxels, and
 * wants the chunks within `radius` chunks of the traveler (horizontally) whose height range
 * can hold the surface. Rules, the same ones that keep the heightfield horizon whole:
 *
 *  1. Coarsest first. A chunk whose area nothing covers yet is built before anything else,
 *     coarse levels before fine ones, so the distance is never blank.
 *  2. Swap only when complete. A coarse chunk is hidden only when every child that holds
 *     surface is built. A chunk that leaves its level's range stays drawn until the coarser
 *     chunk over it is built. The top level moves as a whole: its old region stays until
 *     the new one is complete.
 *  3. Edits never open a hole. An edited chunk keeps its old mesh on screen until the new
 *     one is built. Collision reads the field directly (VoxelCollision) and is exact at once.
 *  4. Budgeted. On the main thread, meshing runs in slabs inside a per-frame time budget.
 *     With a worker builder, whole chunks are meshed elsewhere and only integrated here.
 *     If the workers fail, their chunks are built on the main thread instead.
 *
 * Beyond the top level, a horizon impostor (a HorizonLadder over the field's column height)
 * draws the far distance; `coverSquare()` is the region the voxel levels cover, where the
 * impostor is not drawn.
 */
import { editsInBox, type VoxelEdit, type VoxelSpec } from "./field.ts";
import { ChunkMesher, fieldFor, type ChunkJobSpec, type ChunkMesh } from "./mesh.ts";

export interface VoxelChunkJob extends ChunkJobSpec {
  spec: VoxelSpec;
  edits: VoxelEdit[];
  version: number;
}

export interface VoxelChunkResult extends ChunkJobSpec, ChunkMesh {
  version: number;
  ms: number;
}

/** Builds whole chunks elsewhere (packages/workers). */
export interface VoxelBuilder {
  readonly healthy: boolean;
  readonly inflight: number;
  request(job: VoxelChunkJob, priority: number): void;
  collect(): VoxelChunkResult[];
  /** Jobs that could not be built off-thread. */
  failed(): VoxelChunkJob[];
  cancel?(keep: (job: VoxelChunkJob) => boolean): void;
}

/**
 * Chunks built on an earlier visit (packages/cache). The world asks it first, for every chunk
 * and whoever would build it; what it does not have is built as usual.
 */
export interface VoxelChunkStore {
  /** Starts fetching a stored chunk. False, at once, when there is none. */
  recall(job: VoxelChunkJob): boolean;
  /** Fetched chunks, checked; stops after about `ms` of work and keeps the rest for the next call. */
  collect(ms: number): VoxelChunkResult[];
  /** Recalled chunks that turned out to be unusable: build them. */
  missed(): VoxelChunkJob[];
  /** Keeps a chunk that was just built. */
  remember(job: VoxelChunkJob, mesh: ChunkMesh): void;
}

export interface VoxelWorldOptions {
  spec: VoxelSpec;
  levels?: number;
  cells?: number;
  baseVoxel?: number;
  radius?: number;
  builder?: VoxelBuilder;
  store?: VoxelChunkStore;
  /** Importance of a point (≥ 0, 1 = normal). Higher is built sooner. See AttentionMap. */
  attention?: (x: number, y: number, z: number) => number;
  /**
   * The clock (ms) that update() budgets and main-thread builds are measured against. Real
   * time unless a test injects one, so a result does not depend on the machine (spec 25.3).
   */
  now?: () => number;
}

export interface VoxelBudget {
  /** Main-thread meshing time this frame. */
  ms: number;
  /** Chunks a worker builder may hold at once. */
  maxInFlight?: number;
}

export interface VoxelChunk extends ChunkJobSpec {
  key: string;
  mesh: ChunkMesh | null;
  /** Edit version of the displayed mesh, and the version wanted. */
  version: number;
  want: number;
  /** Bumped whenever `mesh` is replaced, for renderers. */
  revision: number;
  desired: boolean;
  visible: boolean;
  building: ChunkMesher | null;
  buildingVersion: number;
  requested: number; // edit version requested from the builder, or −1
  mainOnly: boolean;
  /** Edit version the store was last asked for, and the one it is fetching (−1: none). */
  asked: number;
  recalling: number;
  /** The job a worker is building, so its result is stored under exactly what it was made from. */
  sent: VoxelChunkJob | null;
  /** Edits this chunk does not show yet: [edit version, update count when it landed]. */
  pendingEdits?: [number, number][];
  /**
   * A rebuilt mesh for a drawn chunk, held until every drawn chunk sharing its edits has one
   * too, so an edit appears on all of them in the same frame (no seam between a new pit wall
   * and a neighbour's old surface). `since` is the update it was staged in.
   */
  staged?: { mesh: ChunkMesh; version: number; since: number } | null;
}

export interface VoxelStats {
  desired: number;
  ready: number;
  visible: number;
  uncovered: number;
  /** Level-0 chunks near the traveler whose area has no mesh at any level. */
  missingNear: number;
  stale: number;
  /** Drawn chunks still showing a mesh from before an edit: what the player sees lag behind. */
  staleVisible: number;
  /** Updates since the oldest edit a drawn chunk does not show yet (0 when none). */
  staleVisibleAge: number;
  builtMain: number;
  builtOffThread: number;
  /** Chunks that came from the store instead of being built. */
  recalled: number;
  /** Edited meshes swapped in together, and swaps forced after waiting maxStageUpdates for a group. */
  editSwaps: number;
  forcedEditSwaps: number;
  inflight: number;
  lastMs: number;
}

const clock = () => (globalThis.performance ? performance.now() : Date.now());
export const chunkKey = (level: number, cx: number, cy: number, cz: number) => `${level}:${cx}:${cy}:${cz}`;

interface Focus {
  id: string;
  x: number;
  y: number;
  z: number;
}

export class VoxelWorld {
  readonly spec: VoxelSpec;
  readonly levels: number;
  readonly cells: number;
  readonly baseVoxel: number;
  readonly radius: number;
  builder?: VoxelBuilder;
  store?: VoxelChunkStore;
  attention?: (x: number, y: number, z: number) => number;
  readonly chunks = new Map<string, VoxelChunk>();
  edits: VoxelEdit[] = [];
  editVersion = 0;
  /** Calls to update(), the clock for edit lag. */
  updates = 0;
  /**
   * Updates a staged edit mesh waits for the rest of its group before it is swapped in
   * anyway (digging that never pauses would otherwise hold a group back for good).
   */
  maxStageUpdates = 180;
  readonly stats: VoxelStats = { desired: 0, ready: 0, visible: 0, uncovered: 0, missingNear: 0, stale: 0, staleVisible: 0, staleVisibleAge: 0, builtMain: 0, builtOffThread: 0, recalled: 0, editSwaps: 0, forcedEditSwaps: 0, inflight: 0, lastMs: 0 };
  private field;
  private columnBounds = new Map<string, [number, number]>();
  private focus: Focus = { id: "traveler", x: 0, y: 0, z: 0 };
  private prepared = new Map<string, Focus>();
  private topRegion: [number, number] | null = null;
  private want = new Map<string, ChunkJobSpec>();
  /** What the wanted set was made from, as numbers: comparing them allocates nothing. */
  private wantSig: number[] = [];
  private nextSig: number[] = [];
  /** The last update had nothing left to do: until something changes, neither has the next. */
  private settled = false;
  private wantedColumns = new Set<string>();
  /**
   * Finest level drawn away from protected points (0 = all detail). Optional detail: a
   * coarser level still covers everything, so the ground stays complete.
   */
  minLevel = 0;
  /** Points whose surroundings keep every level (player, targets), radius in world units. */
  protect: { x: number; z: number; r: number }[] = [];
  private dirty = true;

  /** See VoxelWorldOptions.now. */
  private now: () => number;

  constructor(options: VoxelWorldOptions) {
    this.spec = options.spec;
    this.levels = options.levels ?? 5;
    this.cells = options.cells ?? 16;
    this.baseVoxel = options.baseVoxel ?? 1;
    this.radius = options.radius ?? 2;
    this.builder = options.builder;
    this.store = options.store;
    this.now = options.now ?? clock;
    this.attention = options.attention;
    this.field = fieldFor(this.spec);
  }

  voxel(level: number): number {
    return this.baseVoxel * 2 ** level;
  }

  chunkSize(level: number): number {
    return this.cells * this.voxel(level);
  }

  /** [x0, z0, x1, z1] the voxel levels cover completely, or null before the top level is built. */
  coverSquare(): [number, number, number, number] | null {
    if (!this.topRegion) return null;
    const s = this.chunkSize(this.levels - 1);
    const [cx, cz] = this.topRegion;
    return [(cx - this.radius) * s, (cz - this.radius) * s, (cx + this.radius + 1) * s, (cz + this.radius + 1) * s];
  }

  private bounds(level: number, cx: number, cz: number): [number, number] {
    const k = `${level}:${cx}:${cz}`;
    let b = this.columnBounds.get(k);
    if (!b) {
      const s = this.chunkSize(level);
      const v = this.voxel(level);
      b = this.field.bounds(cx * s - v, cz * s - v, (cx + 1) * s + v, (cz + 1) * s + v);
      this.columnBounds.set(k, b);
      if (this.columnBounds.size > 20000) this.columnBounds.clear();
    }
    let [lo, hi] = b;
    if (this.edits.length) {
      const s = this.chunkSize(level);
      for (const e of editsInBox(this.edits, [cx * s, -1e9, cz * s], [(cx + 1) * s, 1e9, (cz + 1) * s])) {
        if (e.op === "add") hi = Math.max(hi, e.y + e.r);
        else lo = Math.min(lo, e.y - e.r);
      }
    }
    return [lo, hi];
  }

  /**
   * Chunk range [cx0, cx1, cz0, cz1] a level covers around a focus. The top level covers
   * ±radius chunks. Every finer level covers exactly the children of the 3 × 3 parent chunks
   * around the focus, so levels nest on chunk boundaries: a coarse chunk is either fully
   * replaced by its children or not at all, and the levels form clean rings.
   */
  region(level: number, f: { x: number; z: number }): [number, number, number, number] {
    const top = this.levels - 1;
    if (level === top) {
      const s = this.chunkSize(top);
      const cx = Math.floor(f.x / s), cz = Math.floor(f.z / s);
      return [cx - this.radius, cx + this.radius, cz - this.radius, cz + this.radius];
    }
    const s = this.chunkSize(level + 1);
    const px = Math.floor(f.x / s), pz = Math.floor(f.z / s);
    return [2 * (px - 1), 2 * (px + 1) + 1, 2 * (pz - 1), 2 * (pz + 1) + 1];
  }

  /** Chunk keys a focus point wants at a level. */
  private wanted(level: number, f: Focus, out: Map<string, ChunkJobSpec>): void {
    const s = this.chunkSize(level);
    const [x0, x1, z0, z1] = this.region(level, f);
    const v = this.voxel(level);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        // Below minLevel, fine detail is kept only around protected points (the player,
        // targets): the periphery is reduced first.
        if (level < this.minLevel && !this.protects(cx * s, cz * s, (cx + 1) * s, (cz + 1) * s)) continue;
        this.wantedColumns.add(`${level}:${cx}:${cz}`);
        const [lo, hi] = this.bounds(level, cx, cz);
        const y0 = Math.floor((lo - v) / s), y1 = Math.floor((hi + v) / s);
        for (let cy = y0; cy <= y1; cy++) out.set(chunkKey(level, cx, cy, cz), { level, cx, cy, cz, cells: this.cells, voxel: v });
      }
    }
  }

  /** The finest level wanted around a chunk's position (0 near protected points). */
  private minLevelNear(c: ChunkJobSpec): number {
    if (this.minLevel === 0) return 0;
    const s = this.chunkSize(c.level);
    return this.protects(c.cx * s, c.cz * s, (c.cx + 1) * s, (c.cz + 1) * s) ? 0 : this.minLevel;
  }

  private protects(x0: number, z0: number, x1: number, z1: number): boolean {
    for (const p of this.protect) {
      const dx = Math.max(x0 - p.x, 0, p.x - x1), dz = Math.max(z0 - p.z, 0, p.z - z1);
      if (dx * dx + dz * dz <= p.r * p.r) return true;
    }
    return false;
  }

  private inRegion(level: number, f: { x: number; z: number }, cx: number, cz: number): boolean {
    const [x0, x1, z0, z1] = this.region(level, f);
    return cx >= x0 && cx <= x1 && cz >= z0 && cz <= z1;
  }

  /** Something else draws this chunk's area: a built coarser chunk, or the horizon impostor. */
  private covered(c: ChunkJobSpec): boolean {
    if (this.ancestorHasMesh(c)) return true;
    const sq = this.coverSquare();
    const s = this.chunkSize(c.level);
    // The impostor is drawn everywhere outside the cover square.
    return !sq || (c.cx + 1) * s <= sq[0] || c.cx * s >= sq[2] || (c.cz + 1) * s <= sq[1] || c.cz * s >= sq[3];
  }

  private ancestorHasMesh(c: ChunkJobSpec): boolean {
    let { level, cx, cy, cz } = c;
    while (level < this.levels - 1) {
      level++;
      cx = Math.floor(cx / 2);
      cy = Math.floor(cy / 2);
      cz = Math.floor(cz / 2);
      const p = this.chunks.get(chunkKey(level, cx, cy, cz));
      if (p?.mesh) return true;
    }
    return false;
  }

  /** Start preparing an area before the traveler gets there (teleport, boss arena, city). */
  prepare(id: string, x: number, y: number, z: number): void {
    this.prepared.set(id, { id, x, y, z });
    this.dirty = true;
  }

  cancelPrepare(id: string): void {
    this.prepared.delete(id);
    this.dirty = true;
  }

  /** Share of the chunks an area wants that are built (1 = ready to arrive). */
  readiness(x: number, y: number, z: number): number {
    const want = new Map<string, ChunkJobSpec>();
    for (let l = 0; l < this.levels; l++) this.wanted(l, { id: "probe", x, y, z }, want);
    let ok = 0;
    for (const k of want.keys()) {
      const c = this.chunks.get(k);
      if (c?.mesh && c.version >= c.want) ok++;
    }
    return want.size ? ok / want.size : 1;
  }

  /** Dig (remove) or build (add) a sphere. Chunks it touches rebuild; their old meshes stay until then. */
  edit(e: VoxelEdit): number {
    this.edits = [...this.edits, { ...e }];
    this.editVersion++;
    for (const c of this.chunks.values()) {
      const s = this.chunkSize(c.level);
      const v = c.voxel * 2;
      if (
        e.x + e.r >= c.cx * s - v && e.x - e.r <= (c.cx + 1) * s + v &&
        e.y + e.r >= c.cy * s - v && e.y - e.r <= (c.cy + 1) * s + v &&
        e.z + e.r >= c.cz * s - v && e.z - e.r <= (c.cz + 1) * s + v
      ) {
        c.want = this.editVersion;
        c.building = null;
        (c.pendingEdits ??= []).push([this.editVersion, this.updates]);
      }
    }
    return this.editVersion;
  }

  private job(c: VoxelChunk): VoxelChunkJob {
    const s = this.chunkSize(c.level);
    const m = 2 * c.voxel;
    const edits = editsInBox(this.edits, [c.cx * s - m, c.cy * s - m, c.cz * s - m], [(c.cx + 1) * s + m, (c.cy + 1) * s + m, (c.cz + 1) * s + m]);
    return { spec: this.spec, edits, version: c.want, level: c.level, cx: c.cx, cy: c.cy, cz: c.cz, cells: c.cells, voxel: c.voxel };
  }

  /** Returns true when the mesh on screen changed. */
  private install(c: VoxelChunk, mesh: ChunkMesh, version: number): boolean {
    if (version < c.version) return false;
    // A drawn chunk catching up with an edit: hold the mesh until its edit group is ready.
    if (c.mesh && c.visible && c.pendingEdits?.some((e) => e[0] <= version)) {
      if (!c.staged || version >= c.staged.version) c.staged = { mesh, version, since: c.staged?.since ?? this.updates };
      return false;
    }
    this.swapIn(c, mesh, version);
    return true;
  }

  private swapIn(c: VoxelChunk, mesh: ChunkMesh, version: number): void {
    c.mesh = mesh;
    c.version = version;
    c.revision++;
    if (c.pendingEdits) c.pendingEdits = c.pendingEdits.filter((e) => e[0] > version);
    if (c.staged && c.staged.version <= version) c.staged = null;
  }

  /** The newest edit version a chunk has a mesh for, drawn or staged. */
  private built(c: VoxelChunk): number {
    return Math.max(c.version, c.staged?.version ?? -1);
  }

  /**
   * Swap staged edit meshes in by group: a staged mesh goes in once every drawn, wanted chunk
   * that also lacks one of the edits it shows has a mesh for that edit as well. Chunks that
   * are no longer drawn need no group. Returns meshes swapped in.
   */
  private commitStaged(): number {
    const staged = [...this.chunks.values()].filter((c) => c.staged);
    if (!staged.length) return 0;
    // Drawn chunks still missing an edit, by edit version.
    const lacking = new Map<number, VoxelChunk[]>();
    for (const c of this.chunks.values()) {
      if (!c.visible || !c.desired || !c.mesh || !c.pendingEdits) continue;
      for (const [v] of c.pendingEdits) {
        let l = lacking.get(v);
        if (!l) lacking.set(v, (l = []));
        l.push(c);
      }
    }
    let n = 0;
    for (const c of staged) {
      const st = c.staged!;
      let ready = !c.visible;
      if (!ready) {
        ready = true;
        for (const [v] of c.pendingEdits ?? []) {
          if (v > st.version) continue;
          if ((lacking.get(v) ?? []).some((o) => this.built(o) < v)) { ready = false; break; }
        }
      }
      const forced = !ready && this.updates - st.since >= this.maxStageUpdates;
      if (!ready && !forced) continue;
      this.swapIn(c, st.mesh, st.version);
      if (forced) this.stats.forcedEditSwaps++;
      else this.stats.editSwaps++;
      n++;
    }
    return n;
  }

  /** Writes what the wanted set depends on, and says whether it differs from last time. */
  private signatureChanged(): boolean {
    const a = this.nextSig, s0 = this.chunkSize(0);
    let n = 0;
    a[n++] = this.editVersion;
    a[n++] = this.minLevel;
    if (this.minLevel > 0) for (let i = 0; i < this.protect.length; i++) {
      const p = this.protect[i]!;
      a[n++] = Math.floor(p.x / s0); a[n++] = Math.floor(p.z / s0); a[n++] = p.r;
    }
    a[n++] = -0.5; // ends the protected points
    n = this.signFocus(this.focus, a, n);
    if (this.prepared.size) for (const f of this.prepared.values()) n = this.signFocus(f, a, n);
    const b = this.wantSig;
    let same = b.length === n;
    for (let i = 0; same && i < n; i++) same = a[i] === b[i];
    if (same) return false;
    a.length = n;
    this.wantSig = a;
    this.nextSig = b;
    return true;
  }

  private signFocus(f: Focus, a: number[], n: number): number {
    for (let l = this.levels - 1; l > 0; l--) {
      const s = this.chunkSize(l);
      a[n++] = Math.floor(f.x / s); a[n++] = Math.floor(f.z / s);
    }
    if (this.levels === 1) { a[n++] = Math.floor(f.x / this.chunkSize(0)); a[n++] = Math.floor(f.z / this.chunkSize(0)); }
    return n;
  }

  /** Advance streaming for a traveler at (x, y, z). Returns chunks whose mesh changed. */
  update(x: number, y: number, z: number, budget: VoxelBudget = { ms: 1.5 }): number {
    const t0 = this.now();
    const deadline = t0 + budget.ms;
    this.updates++;
    this.focus.x = x; this.focus.y = y; this.focus.z = z;
    const top = this.levels - 1;

    // 1. What every focus wants.
    // The wanted set changes only when a region moves, an edit lands or a preparation
    // starts or ends, so it is rebuilt only then.
    const moved = this.signatureChanged();
    if (this.settled && !moved && !this.dirty && !this.builder?.inflight) {
      this.stats.inflight = 0;
      this.stats.lastMs = this.now() - t0;
      return 0;
    }
    this.settled = false;
    const foci = [this.focus, ...this.prepared.values()];
    let dirty = this.dirty;
    if (moved) {
      dirty = true;
      this.want = new Map();
      this.wantedColumns = new Set();
      for (let l = top; l >= 0; l--) for (const f of foci) this.wanted(l, f, this.want);
    }
    const want = this.want;
    for (const c of this.chunks.values()) c.desired = false;
    for (const [k, spec] of want) {
      let c = this.chunks.get(k);
      if (!c) {
        c = { ...spec, key: k, mesh: null, version: -1, want: this.editVersion, revision: 0, desired: true, visible: false, building: null, buildingVersion: -1, requested: -1, mainOnly: false, asked: -1, recalling: -1, sent: null };
        this.chunks.set(k, c);
      }
      c.desired = true;
    }

    // 2. Integrate finished off-thread builds; take back failed ones.
    let changed = 0;
    if (this.store) {
      for (const r of this.store.collect(budget.ms)) {
        const c = this.chunks.get(chunkKey(r.level, r.cx, r.cy, r.cz));
        if (!c) continue;
        if (c.recalling === r.version) c.recalling = -1;
        if (r.version >= c.version) {
          if (this.install(c, r, r.version)) changed++;
          this.stats.recalled++;
        }
      }
      for (const j of this.store.missed()) {
        const c = this.chunks.get(chunkKey(j.level, j.cx, j.cy, j.cz));
        if (c && c.recalling === j.version) c.recalling = -1;
      }
    }
    if (this.builder) {
      for (const r of this.builder.collect()) {
        const c = this.chunks.get(chunkKey(r.level, r.cx, r.cy, r.cz));
        if (!c) continue;
        if (c.requested === r.version) c.requested = -1;
        if (r.version >= c.version) {
          if (c.sent?.version === r.version) {
            this.store?.remember(c.sent, r);
            c.sent = null;
          }
          if (this.install(c, r, r.version)) changed++;
          this.stats.builtOffThread++;
        }
      }
      for (const j of this.builder.failed()) {
        const c = this.chunks.get(chunkKey(j.level, j.cx, j.cy, j.cz));
        if (c && c.requested === j.version) {
          c.requested = -1;
          // A chunk a worker could not build is built here instead, inside the budget.
          c.mainOnly = true;
        }
      }
    }

    // 3. The top level moves as a whole: adopt the new region only when it is complete.
    const sTop = this.chunkSize(top);
    const region: [number, number] = [Math.floor(x / sTop), Math.floor(z / sTop)];
    let topComplete = true;
    for (const [k, spec] of want) {
      if (spec.level !== top || !this.inRegion(top, this.focus, spec.cx, spec.cz)) continue;
      if (!this.chunks.get(k)!.mesh) {
        topComplete = false;
        break;
      }
    }
    if (topComplete && (!this.topRegion || this.topRegion[0] !== region[0] || this.topRegion[1] !== region[1])) {
      this.topRegion = region;
      dirty = true;
    }

    // 4. Drop chunks nothing needs: not wanted, and covered by a coarser built chunk (or, at
    //    the top, outside the region the impostor is cut out of).
    for (const [k, c] of this.chunks) {
      if (c.desired) continue;
      let drop: boolean;
      if (c.level === top) {
        const tr = this.topRegion;
        drop = !tr || Math.abs(c.cx - tr[0]) > this.radius || Math.abs(c.cz - tr[1]) > this.radius;
      } else drop = !c.mesh || this.ancestorHasMesh(c);
      if (drop) {
        this.chunks.delete(k);
        dirty = true;
      }
    }

    // 5. Build: uncovered areas coarse-first; then drawn chunks still showing a pre-edit
    //    mesh, nearest first (collision already has the edit, so a player standing in a fresh
    //    pit would see the old surface from below, which draws nothing); then the rest,
    //    nearest first, weighted by attention.
    const todo: { c: VoxelChunk; p: number; edited: boolean }[] = [];
    for (const c of this.chunks.values()) {
      if (!c.desired || (c.mesh && this.built(c) >= c.want)) continue;
      const s = this.chunkSize(c.level);
      const mx = (c.cx + 0.5) * s, my = (c.cy + 0.5) * s, mz = (c.cz + 0.5) * s;
      let dist = Infinity;
      for (const f of foci) {
        const d = Math.hypot(mx - f.x, my - f.y, mz - f.z) / s + (f === this.focus ? 0 : 4);
        if (d < dist) dist = d;
      }
      // Build order ignores the impostor: voxel chunks with nothing coarser built go first.
      const uncovered = !c.mesh && !this.ancestorHasMesh(c);
      const weight = this.attention ? Math.max(0.05, this.attention(mx, my, mz)) : 1;
      const edited = !!c.mesh && c.visible;
      const p = uncovered ? -1e6 + (top - c.level) * 1e4 + dist : edited ? -5e5 + dist : dist / weight + (c.mesh ? 0.5 : 0);
      todo.push({ c, p, edited });
    }
    todo.sort((a, b) => a.p - b.p);

    if (this.store) {
      // Fetching is cheap and off this thread, so it is not held to the workers' cap.
      for (const { c } of todo) {
        if (c.asked === c.want || c.requested === c.want) continue;
        c.asked = c.want;
        if (this.store.recall(this.job(c))) c.recalling = c.want;
      }
    }
    const offThread = this.builder?.healthy ?? false;
    if (offThread) {
      const cap = budget.maxInFlight ?? 6;
      let inflight = this.builder!.inflight;
      for (const { c, p, edited } of todo) {
        // Edited chunks on screen are few and each one is a visible error: they skip the cap.
        if (inflight >= cap && !edited) continue;
        if (c.mainOnly || c.requested === c.want || c.recalling === c.want) continue;
        const job = this.job(c);
        this.builder!.request(job, p);
        c.sent = this.store ? job : null;
        c.requested = c.want;
        inflight++;
      }
    }
    for (const { c } of todo) {
      if ((offThread && !c.mainOnly) || c.recalling === c.want) continue;
      if (this.now() >= deadline) break;
      if (!c.building || c.buildingVersion !== c.want) {
        c.building = new ChunkMesher(this.field, c, this.job(c).edits, this.now);
        c.buildingVersion = c.want;
      }
      if (c.building.step(deadline)) {
        this.store?.remember(this.job(c), c.building.result!);
        if (this.install(c, c.building.result!, c.buildingVersion)) changed++;
        c.building = null;
        this.stats.builtMain++;
      }
    }
    changed += this.commitStaged();

    if (changed) dirty = true;
    this.dirty = false;
    if (!dirty) {
      this.settled = todo.length === 0;
      this.stats.lastMs = this.now() - t0;
      return 0;
    }
    // 6. Visibility: a chunk is hidden only when every child that holds surface is built
    //    and the children's level covers its whole footprint.
    for (const c of this.chunks.values()) {
      if (!c.mesh) {
        c.visible = false;
        continue;
      }
      c.visible = !(c.desired && c.level > 0 && this.childrenCover(c, want));
    }

    // 7. Stats.
    let ready = 0, visible = 0, uncovered = 0, missingNear = 0, stale = 0;
    for (const [k, spec] of want) {
      const c = this.chunks.get(k)!;
      if (c.mesh) ready++;
      if (c.mesh && c.version < c.want) stale++;
      if (!c.mesh && !this.covered(c)) {
        uncovered++;
        if (spec.level === this.minLevelNear(spec) && this.inRegion(spec.level, this.focus, spec.cx, spec.cz)) missingNear++;
      }
    }
    let staleVisible = 0, staleVisibleAge = 0;
    for (const c of this.chunks.values()) {
      if (!c.visible) continue;
      visible++;
      if (c.version < c.want) {
        staleVisible++;
        const oldest = c.pendingEdits?.[0];
        if (oldest) staleVisibleAge = Math.max(staleVisibleAge, this.updates - oldest[1]);
      }
    }
    Object.assign(this.stats, { desired: want.size, ready, visible, uncovered, missingNear, stale, staleVisible, staleVisibleAge, inflight: this.builder?.inflight ?? 0, lastMs: this.now() - t0 });
    return changed;
  }

  private childrenCover(c: VoxelChunk, want: Map<string, ChunkJobSpec>): boolean {
    const l = c.level - 1;
    for (let dz = 0; dz < 2; dz++) {
      for (let dx = 0; dx < 2; dx++) {
        const cx = c.cx * 2 + dx, cz = c.cz * 2 + dz;
        if (!this.wantedColumns.has(`${l}:${cx}:${cz}`)) return false;
        for (let dy = 0; dy < 2; dy++) {
          const k = chunkKey(l, cx, c.cy * 2 + dy, cz);
          if (!want.has(k)) continue;
          if (!this.chunks.get(k)?.mesh) return false;
        }
      }
    }
    return true;
  }

  /** Visible chunk meshes, for renderers. */
  drawn(): VoxelChunk[] {
    const out: VoxelChunk[] = [];
    for (const c of this.chunks.values()) if (c.visible) out.push(c);
    return out;
  }
}
