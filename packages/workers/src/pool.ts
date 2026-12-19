/**
 * GenerationPool: terrain and grass generation in Web Workers.
 *
 * The main thread only posts small job descriptions and receives finished Float32Arrays
 * whose buffers are transferred, not copied. Rules:
 *  - Jobs queue on the main thread in priority order and each worker holds at most a few
 *    in flight, so the queue can still be reordered or trimmed as the traveler moves.
 *  - A worker that throws, crashes or stops answering (timeout) is terminated and its jobs
 *    are retried once on another worker. A worker is respawned at most twice.
 *  - When no worker is left, or Workers do not exist at all, the pool reports `healthy =
 *    false` and hands every unfinished job back as failed. HorizonLadder and GrassField
 *    then build on the main thread, inside their budgets, exactly as before.
 *  - Time spent in the pool's message handler is counted (`handlerMs`), because it is
 *    main-thread streaming time too.
 *
 * Where the page is cross-origin isolated the pool can ask for results in shared memory
 * (`shared: true`), which both threads see, instead of buffers handed over. It falls back to
 * transfers by itself: the results are the same either way.
 */
import type { GenerationJob, GenerationResult, GrassJob, GrassResult, LadderJob, LadderKind, LadderResult, MaskJob, PlantsJob, FloraJob, ShoreJob, ShoreResult, PlantsResult, SurfaceJob, VoxelJob, VoxelResult } from "./jobs.ts";
import { editedHeight, expectedGroundMask, type RayCamera, type VoxelEdit, type VoxelSpec } from "../../voxel/src/field.ts";
import { fieldFor } from "../../voxel/src/mesh.ts";
import type { VoxelChunkJob } from "../../voxel/src/world.ts";
import type { BakedSurface, SurfaceMaterial } from "../../materials/src/surfaces.ts";
import type { WorldSpec } from "../../terrain/src/surface.ts";
import type { ForestSpec } from "../../vegetation/src/plants.ts";

export interface WorkerLike {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  onmessage: ((event: { data: any }) => void) | null;
  onerror: ((event: any) => void) | null;
  terminate(): void;
}

export interface PoolOptions {
  size?: number;
  /** Creates one worker. Throwing (or no Worker at all) leaves the pool unhealthy. */
  spawn?: () => WorkerLike;
  maxInFlight?: number;
  timeoutMs?: number;
  maxRespawns?: number;
  /** Ask for results in shared memory. Ignored where the page is not cross-origin isolated. */
  shared?: boolean;
}

interface Slot {
  worker: WorkerLike | null;
  inflight: Map<number, { job: GenerationJob; at: number }>;
  respawns: number;
}

const clock = () => (globalThis.performance ? performance.now() : Date.now());

/** Browsers give shared memory only to cross-origin isolated pages; Node always does. */
const canShare = (): boolean => typeof (globalThis as any).SharedArrayBuffer === "function" && (globalThis as any).crossOriginIsolated !== false;
const inShared = (r: object): boolean => {
  for (const k in r) { const v = (r as any)[k]; if (ArrayBuffer.isView(v)) return !(v.buffer instanceof ArrayBuffer); }
  return false;
};

export class GenerationPool {
  readonly size: number;
  readonly maxInFlight: number;
  readonly timeoutMs: number;
  readonly maxRespawns: number;
  /** Results are asked for in shared memory. */
  readonly shared: boolean;
  private spawn?: () => WorkerLike;
  private slots: Slot[] = [];
  private queue: { job: GenerationJob; priority: number; tries: number }[] = [];
  private tries = new Map<number, number>();
  private inbox: GenerationResult[] = [];
  private lost: GenerationJob[] = [];
  private nextId = 1;
  private waiters = new Map<number, (mask: Uint8Array) => void>();
  readonly stats = { submitted: 0, completed: 0, retried: 0, failed: 0, crashes: 0, respawned: 0, workerMs: 0, handlerMs: 0, /** Results that came in shared memory. */ shared: 0 };
  readonly events: { kind: "crash" | "timeout" | "error" | "spawn-failed" | "unavailable"; detail: string }[] = [];

  constructor(options: PoolOptions = {}) {
    this.size = Math.max(1, options.size ?? 2);
    this.maxInFlight = options.maxInFlight ?? 2;
    this.timeoutMs = options.timeoutMs ?? 4000;
    this.maxRespawns = options.maxRespawns ?? 2;
    this.spawn = options.spawn;
    this.shared = !!options.shared && canShare();
    for (let i = 0; i < this.size; i++) {
      const slot: Slot = { worker: null, inflight: new Map(), respawns: 0 };
      this.slots.push(slot);
      this.start(slot);
    }
    if (!this.healthy) this.events.push({ kind: "unavailable", detail: "No worker could be started. Generation stays on the main thread." });
  }

  /** A pool whose workers run the browser kit. Unhealthy (not throwing) where Workers are missing. */
  static browser(source: string | undefined, options: Omit<PoolOptions, "spawn"> = {}): GenerationPool {
    const W = (globalThis as any).Worker;
    const blob = (globalThis as any).Blob;
    const url = (globalThis as any).URL;
    if (!W || !blob || !url?.createObjectURL || !source) return new GenerationPool({ ...options, spawn: undefined });
    const href = url.createObjectURL(new blob([source], { type: "text/javascript" }));
    return new GenerationPool({ ...options, spawn: () => new W(href) });
  }

  get healthy(): boolean {
    return this.slots.some((s) => s.worker);
  }

  get workersAlive(): number {
    return this.slots.filter((s) => s.worker).length;
  }

  get pending(): number {
    return this.queue.length + this.slots.reduce((n, s) => n + s.inflight.size, 0);
  }

  private start(slot: Slot): void {
    if (!this.spawn) return;
    try {
      const w = this.spawn();
      w.onmessage = (event) => this.receive(slot, w, event.data);
      w.onerror = (event) => {
        event?.preventDefault?.();
        this.fail(slot, w, "crash", String(event?.message ?? event ?? "worker error"));
      };
      slot.worker = w;
    } catch (error) {
      slot.worker = null;
      this.events.push({ kind: "spawn-failed", detail: (error as Error).message });
    }
  }

  private receive(slot: Slot, w: WorkerLike, data: GenerationResult | { kind: "error"; id: number; message: string }): void {
    const t0 = clock();
    if (slot.worker !== w) return; // a terminated worker's late message
    const entry = slot.inflight.get(data.id);
    slot.inflight.delete(data.id);
    if (data.kind === "error") {
      this.events.push({ kind: "error", detail: data.message });
      if (entry) this.retryOrLose(entry.job);
    } else {
      this.stats.completed++;
      if (entry?.job.shared && inShared(data)) this.stats.shared++;
      this.stats.workerMs += data.ms;
      this.tries.delete(data.id);
      const waiter = data.kind === "mask" ? this.waiters.get(data.id) : undefined;
      if (waiter) {
        this.waiters.delete(data.id);
        waiter((data as { mask: Uint8Array }).mask);
      } else this.inbox.push(data);
    }
    this.dispatch();
    this.stats.handlerMs += clock() - t0;
  }

  private fail(slot: Slot, w: WorkerLike, kind: "crash" | "timeout", detail: string): void {
    if (slot.worker !== w) return;
    this.stats.crashes++;
    this.events.push({ kind, detail });
    try {
      w.terminate();
    } catch {
      // Already gone.
    }
    slot.worker = null;
    const jobs = [...slot.inflight.values()].map((e) => e.job);
    slot.inflight.clear();
    if (slot.respawns < this.maxRespawns) {
      slot.respawns++;
      this.stats.respawned++;
      this.start(slot);
    }
    for (const job of jobs) this.retryOrLose(job);
    if (!this.healthy) {
      for (const q of this.queue) this.lose(q.job);
      this.queue.length = 0;
    }
    this.dispatch();
  }

  private retryOrLose(job: GenerationJob): void {
    const n = (this.tries.get(job.id) ?? 0) + 1;
    this.tries.set(job.id, n);
    if (n <= 1 && this.healthy) {
      this.stats.retried++;
      this.queue.unshift({ job, priority: -Infinity, tries: n });
    } else this.lose(job);
  }

  private lose(job: GenerationJob): void {
    this.stats.failed++;
    this.tries.delete(job.id);
    const waiter = job.kind === "mask" ? this.waiters.get(job.id) : undefined;
    if (waiter && job.kind === "mask") {
      this.waiters.delete(job.id);
      waiter(expectedGroundMask(editedHeight(fieldFor(job.spec), job.edits ?? []), job.camera, job.width, job.rows, job.maxDistance));
      return;
    }
    this.lost.push(job);
  }

  /** Queue a job. Lower priority runs first. Returns the job id. */
  submit(job: Omit<LadderJobInput, "id"> | Omit<GrassJob, "id"> | Omit<PlantsJob, "id"> | Omit<FloraJob, "id"> | Omit<ShoreJob, "id"> | Omit<VoxelJob, "id"> | Omit<MaskJob, "id"> | Omit<SurfaceJob, "id">, priority = 0): number {
    const full = { ...job, id: this.nextId++, ...(this.shared ? { shared: true } : {}) } as GenerationJob;
    this.stats.submitted++;
    if (!this.healthy) {
      this.lose(full);
      return full.id;
    }
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.priority > priority) i--;
    this.queue.splice(i, 0, { job: full, priority, tries: 0 });
    this.dispatch();
    return full.id;
  }

  private dispatch(): void {
    while (this.queue.length) {
      let best: Slot | null = null;
      for (const s of this.slots) {
        if (!s.worker || s.inflight.size >= this.maxInFlight) continue;
        if (!best || s.inflight.size < best.inflight.size) best = s;
      }
      if (!best) return;
      const { job } = this.queue.shift()!;
      best.inflight.set(job.id, { job, at: clock() });
      try {
        best.worker!.postMessage(job);
      } catch (error) {
        this.fail(best, best.worker!, "crash", (error as Error).message);
      }
    }
  }

  /** Check for workers that stopped answering. Call once per frame. */
  tick(): void {
    const t = clock();
    for (const s of this.slots) {
      if (!s.worker) continue;
      for (const e of s.inflight.values()) {
        if (t - e.at > this.timeoutMs) {
          this.fail(s, s.worker, "timeout", `A job waited ${Math.round(t - e.at)} ms.`);
          break;
        }
      }
    }
    this.dispatch();
  }

  /** Remove queued (not yet running) jobs the caller no longer wants. */
  cancel(keep: (job: GenerationJob) => boolean): number {
    const before = this.queue.length;
    this.queue = this.queue.filter((q) => keep(q.job));
    return before - this.queue.length;
  }

  /** Finished results of a kind, optionally only those `mine` accepts (by job id). */
  take<K extends GenerationResult["kind"]>(kind: K, mine?: (id: number) => boolean): Extract<GenerationResult, { kind: K }>[] {
    const out: any[] = [];
    this.inbox = this.inbox.filter((r) => (r.kind === kind && (!mine || mine(r.id)) ? (out.push(r), false) : true));
    return out;
  }

  takeLost<K extends GenerationJob["kind"]>(kind: K, mine?: (id: number) => boolean): Extract<GenerationJob, { kind: K }>[] {
    const out: any[] = [];
    this.lost = this.lost.filter((j) => (j.kind === kind && (!mine || mine(j.id)) ? (out.push(j), false) : true));
    return out;
  }

  /** Builder for HorizonLadder({ builder }). */
  ladderBuilder(surface: WorldSpec): LadderBuilderAdapter {
    return new LadderBuilderAdapter(this, surface);
  }

  /** Builder for the far forest's ladder: the same shell canopyShell() makes here. A pool serves one canopy. */
  canopyBuilder(surface: WorldSpec, forest?: ForestSpec): LadderBuilderAdapter {
    return new LadderBuilderAdapter(this, surface, { kind: "canopy", forest });
  }

  /** Builder for GrassField({ builder }). Pass a tint palette to get instance data too. */
  grassBuilder(surface: WorldSpec, cellSize: number, seed: number, tints?: number[][], tufts = false): GrassBuilderAdapter {
    return new GrassBuilderAdapter(this, surface, cellSize, seed, tints, tufts);
  }

  /** Builder for PlantField({ builder }). Give the field the same forest, cell size and counts. */
  plantBuilder(surface: WorldSpec, recipe: Pick<PlantsJob, "cellSize" | "perCell" | "kinds"> & { forest: ForestSpec }): PlantBuilderAdapter {
    return new PlantBuilderAdapter(this, surface, recipe);
  }

  /** Builder for WavesView({ build }): the sea's shore, ahead of grass and plants. */
  shoreBuilder(surface: WorldSpec): ShoreBuilderAdapter {
    return new ShoreBuilderAdapter(this, surface);
  }

  /** Builder for FloraField({ builder }). */
  floraBuilder(surface: WorldSpec, recipe: Pick<FloraJob, "cellSize" | "seed" | "species" | "names">): FloraBuilderAdapter {
    return new FloraBuilderAdapter(this, surface, recipe);
  }

  /**
   * Coverage expectation for a camera, computed in a worker (queued ahead of everything) or,
   * with no worker, on this thread. Resolves to a mask with row 0 at the bottom.
   */
  expectMask(spec: VoxelSpec, camera: RayCamera, width: number, rows: number, maxDistance: number, edits: readonly VoxelEdit[] = []): Promise<Uint8Array> {
    if (!this.healthy) return Promise.resolve(expectedGroundMask(editedHeight(fieldFor(spec), edits), camera, width, rows, maxDistance));
    const id = this.submit({ kind: "mask", spec, camera, width, rows, maxDistance, edits: [...edits] }, -1e9);
    return new Promise((resolve) => this.waiters.set(id, resolve));
  }

  /** Builder for VoxelWorld({ builder }). */
  voxelBuilder(): VoxelBuilderAdapter {
    return new VoxelBuilderAdapter(this);
  }

  /** Builder for SurfaceLibrary: material textures, behind all geometry in the queue. */
  surfaceBuilder(): SurfaceBuilderAdapter {
    return new SurfaceBuilderAdapter(this);
  }

  terminate(): void {
    for (const s of this.slots) {
      s.worker?.terminate();
      s.worker = null;
      s.inflight.clear();
    }
    this.queue.length = 0;
  }
}

type LadderJobInput = (LadderJob | LadderJob<"canopy">) & { shared?: boolean };

export class LadderBuilderAdapter {
  private pool: GenerationPool;
  private surface: WorldSpec;
  private of: { kind: LadderKind; forest?: ForestSpec };
  constructor(pool: GenerationPool, surface: WorldSpec, of: { kind: LadderKind; forest?: ForestSpec } = { kind: "ladder" }) {
    this.pool = pool;
    this.surface = surface;
    this.of = of;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  /** Coarser levels get a lower (earlier) priority than finer ones and than grass. */
  request(level: number, cx: number, cz: number, spacing: number, gridCells: number, levels: number): void {
    this.pool.submit({ ...this.of, surface: this.surface, level, cx, cz, gridCells, spacing }, (this.of.kind === "ladder" ? -100 : -50) - (levels - level));
  }
  collect(): LadderResult[] {
    return this.pool.take(this.of.kind);
  }
  failed(): { level: number; cx: number; cz: number }[] {
    return this.pool.takeLost(this.of.kind);
  }
}

export class GrassBuilderAdapter {
  private pool: GenerationPool;
  private surface: WorldSpec;
  private cellSize: number;
  private seed: number;
  private tints?: number[][];
  private tufts: boolean;
  constructor(pool: GenerationPool, surface: WorldSpec, cellSize: number, seed: number, tints?: number[][], tufts = false) {
    this.tufts = tufts;
    this.pool = pool;
    this.surface = surface;
    this.cellSize = cellSize;
    this.seed = seed;
    this.tints = tints;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  request(cx: number, cz: number, bladesPerCell: number, priority = 0): void {
    this.pool.submit({ kind: "grass", surface: this.surface, cx, cz, cellSize: this.cellSize, bladesPerCell, seed: this.seed, tints: this.tints, ...(this.tufts ? { tufts: true } : {}) }, priority);
  }
  collect(): GrassResult[] {
    return this.pool.take("grass");
  }
  failed(): { cx: number; cz: number }[] {
    return this.pool.takeLost("grass");
  }
}

export class PlantBuilderAdapter {
  private pool: GenerationPool;
  private surface: WorldSpec;
  private recipe: Pick<PlantsJob, "cellSize" | "perCell" | "forest" | "kinds">;
  constructor(pool: GenerationPool, surface: WorldSpec, recipe: Pick<PlantsJob, "cellSize" | "perCell" | "forest" | "kinds">) {
    this.pool = pool;
    this.surface = surface;
    this.recipe = recipe;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  request(cx: number, cz: number, priority: number): void {
    this.pool.submit({ kind: "plants", surface: this.surface, cx, cz, ...this.recipe }, priority);
  }
  collect(): PlantsResult[] {
    return this.pool.take("plants");
  }
  failed(): { cx: number; cz: number }[] {
    return this.pool.takeLost("plants");
  }
}

export class ShoreBuilderAdapter {
  private pool: GenerationPool;
  private surface: WorldSpec;
  constructor(pool: GenerationPool, surface: WorldSpec) {
    this.pool = pool;
    this.surface = surface;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  request(at: Pick<ShoreJob, "x0" | "z0" | "cell" | "size" | "level">): void {
    this.pool.submit({ kind: "shore", surface: this.surface, ...at }, -60);
  }
  collect(): ShoreResult[] {
    return this.pool.take("shore");
  }
  failed(): unknown[] {
    return this.pool.takeLost("shore");
  }
}

export class FloraBuilderAdapter {
  private pool: GenerationPool;
  private surface: WorldSpec;
  private recipe: Pick<FloraJob, "cellSize" | "seed" | "species" | "names">;
  constructor(pool: GenerationPool, surface: WorldSpec, recipe: Pick<FloraJob, "cellSize" | "seed" | "species" | "names">) {
    this.pool = pool;
    this.surface = surface;
    this.recipe = recipe;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  request(cx: number, cz: number, priority: number): void {
    this.pool.submit({ kind: "flora", surface: this.surface, cx, cz, ...this.recipe }, priority);
  }
  collect(): PlantsResult<"flora">[] {
    return this.pool.take("flora");
  }
  failed(): { cx: number; cz: number }[] {
    return this.pool.takeLost("flora");
  }
}

export class SurfaceBuilderAdapter {
  private pool: GenerationPool;
  constructor(pool: GenerationPool) {
    this.pool = pool;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  request(material: SurfaceMaterial, size: number): void {
    this.pool.submit({ kind: "surface", material, size }, 1e6);
  }
  collect(): BakedSurface[] {
    return this.pool.take("surface");
  }
  failed(): { name: string; size: number }[] {
    return this.pool.takeLost("surface").map((j) => ({ name: j.material.name, size: j.size }));
  }
}

/** Meshes voxel chunks in the pool's workers. Tracks its own jobs in flight. */
export class VoxelBuilderAdapter {
  private pool: GenerationPool;
  private ids = new Set<number>();
  constructor(pool: GenerationPool) {
    this.pool = pool;
  }
  get healthy(): boolean {
    return this.pool.healthy;
  }
  get inflight(): number {
    return this.ids.size;
  }
  /** Lower priority runs first. Voxel chunks queue behind horizon levels. */
  request(job: VoxelChunkJob, priority: number): void {
    this.ids.add(this.pool.submit({ ...job, kind: "voxel" }, priority));
  }
  collect(): VoxelResult[] {
    // Several voxel worlds can share a pool: each adapter takes only its own jobs.
    const out = this.pool.take("voxel", (id) => this.ids.has(id));
    for (const r of out) this.ids.delete(r.id);
    return out;
  }
  failed(): VoxelJob[] {
    const out = this.pool.takeLost("voxel", (id) => this.ids.has(id));
    for (const j of out) this.ids.delete(j.id);
    return out;
  }
  cancel(keep: (job: VoxelChunkJob) => boolean): void {
    this.pool.cancel((j) => {
      if (j.kind !== "voxel" || keep(j)) return true;
      this.ids.delete(j.id);
      return false;
    });
  }
}
