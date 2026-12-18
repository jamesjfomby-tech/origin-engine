/**
 * The usual voxel streaming pattern, kept only as a benchmark baseline.
 *
 * One level of detail, chunks within a fixed view distance, nearest first, unloaded as soon
 * as they leave the view distance, and an edited chunk's mesh is thrown away and rebuilt.
 * It uses the same mesher and the same per-frame budget as VoxelWorld, so the difference
 * on screen comes from the streaming rules alone: blank distance beyond the view distance,
 * holes ahead of a moving traveler, and a flash of missing ground after each edit.
 */
import { editsInBox, type VoxelEdit, type VoxelSpec } from "./field.ts";
import { ChunkMesher, fieldFor, type ChunkMesh } from "./mesh.ts";
import { chunkKey, type VoxelBudget, type VoxelBuilder, type VoxelChunk } from "./world.ts";

export class TypicalVoxelStreamer {
  readonly spec: VoxelSpec;
  readonly cells: number;
  readonly voxel: number;
  readonly viewChunks: number;
  builder?: VoxelBuilder;
  readonly chunks = new Map<string, VoxelChunk>();
  edits: VoxelEdit[] = [];
  editVersion = 0;
  readonly stats = { desired: 0, ready: 0, missingNear: 0, lastMs: 0 };
  private field;
  private bounds = new Map<string, [number, number]>();

  constructor(options: { spec: VoxelSpec; cells?: number; voxel?: number; viewChunks?: number; builder?: VoxelBuilder }) {
    this.spec = options.spec;
    this.cells = options.cells ?? 16;
    this.voxel = options.voxel ?? 2;
    this.viewChunks = options.viewChunks ?? 8;
    this.builder = options.builder;
    this.field = fieldFor(this.spec);
  }

  get size(): number {
    return this.cells * this.voxel;
  }

  edit(e: VoxelEdit): void {
    this.edits = [...this.edits, { ...e }];
    this.editVersion++;
    const s = this.size;
    for (const [k, c] of this.chunks) {
      if (editsInBox([e], [c.cx * s, c.cy * s, c.cz * s], [(c.cx + 1) * s, (c.cy + 1) * s, (c.cz + 1) * s], 2 * this.voxel).length) {
        // The usual pattern: discard the mesh and rebuild from scratch.
        this.chunks.delete(k);
      }
    }
  }

  update(x: number, _y: number, z: number, budget: VoxelBudget = { ms: 1.5 }): void {
    const t0 = performance.now();
    const deadline = t0 + budget.ms;
    const s = this.size;
    const v = this.voxel;
    const cx0 = Math.floor(x / s), cz0 = Math.floor(z / s);
    const r = this.viewChunks;
    const want = new Set<string>();
    const todo: { k: string; cx: number; cy: number; cz: number; d: number }[] = [];
    for (let cz = cz0 - r; cz <= cz0 + r; cz++) {
      for (let cx = cx0 - r; cx <= cx0 + r; cx++) {
        if ((cx - cx0) ** 2 + (cz - cz0) ** 2 > r * r) continue;
        const bk = `${cx}:${cz}`;
        let b = this.bounds.get(bk);
        if (!b) this.bounds.set(bk, (b = this.field.bounds(cx * s - v, cz * s - v, (cx + 1) * s + v, (cz + 1) * s + v)));
        let [lo, hi] = b;
        for (const e of editsInBox(this.edits, [cx * s, -1e9, cz * s], [(cx + 1) * s, 1e9, (cz + 1) * s])) {
          if (e.op === "add") hi = Math.max(hi, e.y + e.r);
          else lo = Math.min(lo, e.y - e.r);
        }
        for (let cy = Math.floor((lo - v) / s); cy <= Math.floor((hi + v) / s); cy++) {
          const k = chunkKey(0, cx, cy, cz);
          want.add(k);
          if (!this.chunks.get(k)?.mesh) todo.push({ k, cx, cy, cz, d: (cx - cx0) ** 2 + (cz - cz0) ** 2 });
        }
      }
    }
    // Unload as soon as a chunk leaves the view distance.
    for (const k of this.chunks.keys()) if (!want.has(k)) this.chunks.delete(k);
    todo.sort((a, b) => a.d - b.d);
    const get = (t: (typeof todo)[number]) => {
      let c = this.chunks.get(t.k);
      if (!c) {
        c = { key: t.k, level: 0, cx: t.cx, cy: t.cy, cz: t.cz, cells: this.cells, voxel: v, mesh: null, version: -1, want: this.editVersion, revision: 0, desired: true, visible: false, building: null, buildingVersion: -1, requested: -1, mainOnly: false, asked: -1, recalling: -1, sent: null };
        this.chunks.set(t.k, c);
      }
      return c;
    };
    const install = (c: VoxelChunk, m: ChunkMesh) => {
      c.mesh = m;
      c.revision++;
      c.visible = true;
    };
    if (this.builder?.healthy) {
      for (const r of this.builder.collect()) {
        const c = this.chunks.get(chunkKey(0, r.cx, r.cy, r.cz));
        if (c && r.version === this.editVersion) install(c, r);
        else if (c) c.requested = -1;
      }
      for (const j of this.builder.failed()) {
        const c = this.chunks.get(chunkKey(0, j.cx, j.cy, j.cz));
        if (c) c.mainOnly = true;
      }
      let inflight = this.builder.inflight;
      for (const t of todo) {
        if (inflight >= (budget.maxInFlight ?? 6)) break;
        const c = get(t);
        if (c.mainOnly || c.requested === this.editVersion) continue;
        const e = editsInBox(this.edits, [t.cx * s, t.cy * s, t.cz * s], [(t.cx + 1) * s, (t.cy + 1) * s, (t.cz + 1) * s], 2 * v);
        this.builder.request({ spec: this.spec, edits: e, version: this.editVersion, level: 0, cx: t.cx, cy: t.cy, cz: t.cz, cells: this.cells, voxel: v }, t.d);
        c.requested = this.editVersion;
        inflight++;
      }
    }
    for (const t of todo) {
      if (performance.now() >= deadline) break;
      const c = get(t);
      if (this.builder?.healthy && !c.mainOnly) continue;
      if (!c.building) c.building = new ChunkMesher(this.field, c, this.edits);
      if (c.building.step(deadline)) {
        install(c, c.building.result!);
        c.building = null;
      }
    }
    let ready = 0;
    for (const c of this.chunks.values()) if (c.mesh) ready++;
    // Chunks within two chunks of the traveler that hold no mesh yet: visible holes.
    let missingNear = 0;
    for (const t of todo) if (t.d <= 4 && !this.chunks.get(t.k)?.mesh) missingNear++;
    this.stats.missingNear = missingNear;
    this.stats.desired = want.size;
    this.stats.ready = ready;
    this.stats.lastMs = performance.now() - t0;
  }

  drawn(): VoxelChunk[] {
    return [...this.chunks.values()].filter((c) => c.mesh);
  }
}
