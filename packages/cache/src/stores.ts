/**
 * What the world cache keeps: voxel chunk meshes and material textures. Each key names
 * everything the result depends on; the generators' code is in the cache's engine id.
 *
 * Collision, digs and progression never read the cache: they use the field itself.
 */
import type { BakedSurface, SurfaceBuilder, SurfaceMaterial } from "../../materials/src/surfaces.ts";
import type { ChunkMesh } from "../../voxel/src/mesh.ts";
import type { VoxelChunkJob, VoxelChunkResult, VoxelChunkStore } from "../../voxel/src/world.ts";
import type { CacheInbox, WorldCache } from "./cache.ts";
import { hashHex, type Packed } from "./entry.ts";

const specs = new WeakMap<object, string>();
const placeOf = (j: VoxelChunkJob) => `m/${j.level}:${j.cx}:${j.cy}:${j.cz}`;

/** A chunk's key: the world, the place and size, and the edits that reach it, in order. */
export function chunkCacheKey(job: VoxelChunkJob): string {
  let spec = specs.get(job.spec);
  if (!spec) specs.set(job.spec, (spec = hashHex(JSON.stringify(job.spec))));
  const edits = job.edits.length ? hashHex(job.edits.map((e) => `${e.op},${e.x},${e.y},${e.z},${e.r}`).join(";")) : "0";
  return `${placeOf(job)}/${job.cells}x${job.voxel}/${spec}/${edits}`;
}

function meshFrom(a: Packed[]): ChunkMesh | null {
  const [positions, normals, colors, depths, indices] = a;
  if (a.length !== 5 || !(positions instanceof Float32Array) || !(normals instanceof Float32Array) || !(colors instanceof Float32Array) || !(depths instanceof Float32Array) || !(indices instanceof Uint32Array)) return null;
  const count = depths.length;
  if (positions.length !== count * 3 || normals.length !== count * 3 || colors.length !== count * 3 || indices.length % 3) return null;
  return { positions, normals, colors, depths, indices, count };
}

/** Every chunk handed out is uploaded in the same frame: about this much fits in a millisecond. */
const BYTES_PER_MS = 400e3;

/** Voxel chunks for VoxelWorld({ store }). */
export class CachedChunks implements VoxelChunkStore {
  private cache: WorldCache;
  private now: () => number;
  private inbox: CacheInbox = { arrived: [], missed: [] };
  private asked = new Map<string, VoxelChunkJob>();
  private bad: VoxelChunkJob[] = [];

  constructor(cache: WorldCache, now: () => number = () => performance.now()) {
    this.cache = cache;
    this.now = now;
  }

  recall(job: VoxelChunkJob): boolean {
    const key = chunkCacheKey(job);
    if (!this.cache.recall(key, this.inbox)) return false;
    this.asked.set(key, job);
    return true;
  }

  collect(ms: number): VoxelChunkResult[] {
    const out: VoxelChunkResult[] = [], t0 = this.now(), q = this.inbox.arrived;
    let i = 0, bytes = 0;
    while (i < q.length && (i === 0 || (this.now() - t0 < ms && bytes < ms * BYTES_PER_MS))) {
      const { key, data } = q[i++]!, job = this.asked.get(key);
      this.asked.delete(key);
      bytes += data.byteLength;
      if (!job) continue;
      const arrays = this.cache.unpack(key, data), mesh = arrays && meshFrom(arrays);
      if (arrays && !mesh) this.cache.reject(key);
      if (mesh) out.push({ level: job.level, cx: job.cx, cy: job.cy, cz: job.cz, cells: job.cells, voxel: job.voxel, version: job.version, ...mesh, ms: 0 });
      else this.bad.push(job);
    }
    q.splice(0, i);
    return out;
  }

  missed(): VoxelChunkJob[] {
    const out = this.bad;
    this.bad = [];
    for (const key of this.inbox.missed.splice(0)) {
      const job = this.asked.get(key);
      this.asked.delete(key);
      if (job) out.push(job);
    }
    return out;
  }

  remember(job: VoxelChunkJob, m: ChunkMesh): void {
    if (this.cache.ready) this.cache.remember(chunkCacheKey(job), [m.positions, m.normals, m.colors, m.depths, m.indices], placeOf(job));
  }
}

/** Material textures: stands in front of the worker that makes them. */
export class CachedSurfaces implements SurfaceBuilder {
  private cache: WorldCache;
  private inner: SurfaceBuilder;
  private inbox: CacheInbox = { arrived: [], missed: [] };
  private jobs = new Map<string, { key: string; material: SurfaceMaterial; size: number }>();
  private specs = new WeakMap<SurfaceMaterial, string>();

  constructor(cache: WorldCache, inner: SurfaceBuilder) {
    this.cache = cache;
    this.inner = inner;
  }

  get healthy(): boolean {
    return this.inner.healthy;
  }

  request(material: SurfaceMaterial, size: number): void {
    let spec = this.specs.get(material);
    if (!spec) this.specs.set(material, (spec = hashHex(JSON.stringify(material))));
    const key = `t/${size}/${spec}`;
    this.jobs.set(key, { key, material, size });
    if (!this.cache.recall(key, this.inbox)) this.inner.request(material, size);
  }

  collect(): BakedSurface[] {
    const out = this.inner.collect();
    for (const s of out) {
      for (const j of this.jobs.values()) {
        if (j.material.name !== s.name || j.size !== s.size) continue;
        this.cache.remember(j.key, [s.albedo, s.detail]);
        this.jobs.delete(j.key);
        break;
      }
    }
    // One stored layer a call: a full set is several megabytes.
    const next = this.inbox.arrived.shift();
    if (next) {
      const j = this.jobs.get(next.key);
      const arrays = j && this.cache.unpack(next.key, next.data);
      const [albedo, detail] = arrays ?? [];
      if (j && albedo instanceof Uint8Array && detail instanceof Uint8Array && albedo.length === j.size * j.size * 4 && detail.length === albedo.length) {
        this.jobs.delete(next.key);
        out.push({ name: j.material.name, size: j.size, albedo, detail });
      } else if (j) {
        if (arrays) this.cache.reject(next.key);
        this.inner.request(j.material, j.size);
      }
    }
    for (const key of this.inbox.missed.splice(0)) {
      const j = this.jobs.get(key);
      if (j) this.inner.request(j.material, j.size);
    }
    return out;
  }

  failed(): { name: string; size: number }[] {
    return this.inner.failed();
  }
}
