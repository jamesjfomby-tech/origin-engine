/**
 * The world cache (slice 49, spec section 25.2): what an earlier visit built is reused, bit for
 * bit; anything corrupt or stale is made again; no fault of the storage reaches the world.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { BlobStore } from "../packages/core/src/platform.ts";
import { packEntry, unpackEntry } from "../packages/cache/src/entry.ts";
import { WorldCache, type WorldCacheOptions } from "../packages/cache/src/cache.ts";
import { CachedChunks, CachedSurfaces, chunkCacheKey } from "../packages/cache/src/stores.ts";
import { VoxelWorld, type VoxelBuilder, type VoxelChunkJob } from "../packages/voxel/src/world.ts";
import { meshChunk } from "../packages/voxel/src/mesh.ts";
import { bakeSurface, SURFACE_MATERIALS, SurfaceLibrary, type SurfaceMaterial } from "../packages/materials/src/surfaces.ts";

const SPEC = { seed: 7 };

/** Storage in memory that outlives a cache, as a disk outlives a visit, and can be told to fail. */
class Disk {
  data = new Map<string, ArrayBuffer>();
  meta = new Map<string, { bytes: number; used: number }>();
  fail: { get?: Error; put?: Error } = {};
  silent = false;
  closed = 0;
  open = (): Promise<BlobStore> => Promise.resolve({
    entries: async () => [...this.meta].map(([key, m]) => ({ key, ...m })),
    get: (keys) => (this.silent ? new Promise(() => {}) : this.fail.get ? Promise.reject(this.fail.get) : Promise.resolve(keys.map((k) => this.data.get(k)?.slice(0) ?? null))),
    put: async (items) => {
      if (this.fail.put) throw this.fail.put;
      for (const i of items) { this.data.set(i.key, i.data.slice(0)); this.meta.set(i.key, { bytes: i.data.byteLength, used: i.used }); }
    },
    touch: async (items) => { for (const i of items) this.meta.set(i.key, { bytes: i.bytes, used: i.used }); },
    remove: async (keys) => { for (const k of keys) { this.data.delete(k); this.meta.delete(k); } },
    clear: async () => { this.data.clear(); this.meta.clear(); },
    close: () => { this.closed++; },
  });
}

const settle = () => new Promise<void>((r) => setImmediate(r));
let time = 0;
const now = () => time;

async function openCache(disk: Disk, options: Partial<WorldCacheOptions> = {}) {
  const cache = new WorldCache({ engine: "e1", now, writeBytes: 1e9, ...options });
  await cache.open(disk.open);
  return cache;
}

/** A worker stand-in that builds at once and counts. */
class Builder implements VoxelBuilder {
  healthy = true;
  built = 0;
  jobs: VoxelChunkJob[] = [];
  get inflight() { return this.jobs.length; }
  request(job: VoxelChunkJob) { this.jobs.push(job); }
  collect() { return this.jobs.splice(0).map((j) => { this.built++; return { ...j, ...meshChunk(j.spec, j, j.edits) }; }); }
  failed() { return []; }
}

function newWorld(cache: WorldCache, builder?: VoxelBuilder) {
  return new VoxelWorld({ spec: SPEC, levels: 3, cells: 16, radius: 1, builder, store: new CachedChunks(cache, now), now });
}

async function fill(world: VoxelWorld, cache: WorldCache, frames = 400) {
  for (let i = 0; i < frames; i++) {
    world.update(0, 0, 0, { ms: 5 });
    cache.tick();
    await settle();
    if (world.stats.desired && world.stats.ready === world.stats.desired && !world.stats.stale) break;
  }
  for (let i = 0; i < 3; i++) { cache.tick(); await settle(); }
  assert.equal(world.stats.ready, world.stats.desired, "the world is whole");
  assert.equal(world.stats.uncovered, 0);
}

function sameMeshes(a: VoxelWorld, b: VoxelWorld) {
  assert.equal(a.chunks.size, b.chunks.size);
  for (const [k, c] of a.chunks) {
    const d = b.chunks.get(k)!;
    for (const part of ["positions", "normals", "colors", "depths", "indices"] as const) assert.deepEqual(d.mesh![part], c.mesh![part], `${k} ${part}`);
    assert.equal(d.mesh!.count, c.mesh!.count);
  }
}

test("a second visit reads the ground back, bit for bit, and builds none of it", async () => {
  for (const kind of ["workers", "main thread"]) {
    const disk = new Disk(), b1 = kind === "workers" ? new Builder() : undefined, b2 = b1 && new Builder();
    const c1 = await openCache(disk), first = newWorld(c1, b1);
    await fill(first, c1);
    assert.equal(first.stats.recalled, 0);
    assert.equal(c1.entries, first.stats.desired, kind);
    const c2 = await openCache(disk), second = newWorld(c2, b2);
    await fill(second, c2);
    assert.equal(second.stats.recalled, second.stats.desired, kind);
    assert.equal(second.stats.builtMain + second.stats.builtOffThread, 0, kind);
    sameMeshes(first, second);
  }
});

test("stored chunks do not wait for the workers' queue", async () => {
  const disk = new Disk(), c1 = await openCache(disk);
  await fill(newWorld(c1, new Builder()), c1);
  const c2 = await openCache(disk), w = newWorld(c2, new Builder());
  let frames = 0;
  while (w.stats.ready < w.stats.desired || !w.stats.desired) {
    w.update(0, 0, 0, { ms: 5, maxInFlight: 1 });
    c2.tick();
    await settle();
    assert.ok(++frames < 10, `${w.stats.ready} of ${w.stats.desired} after ${frames} frames`);
  }
});

test("what arrives together is taken in over several frames, within the budget's share", async () => {
  const disk = new Disk(), c1 = await openCache(disk);
  await fill(newWorld(c1, new Builder()), c1);
  const c2 = await openCache(disk), w = newWorld(c2, new Builder());
  w.update(0, 0, 0, { ms: 0.5 });
  c2.tick();
  await settle();
  let frames = 0, before = 0;
  while (w.stats.ready < w.stats.desired) {
    w.update(0, 0, 0, { ms: 0.5 });
    let bytes = 0, largest = 0;
    for (const c of w.chunks.values()) if (c.mesh) { const n = c.mesh.positions.buffer.byteLength; bytes += n; largest = Math.max(largest, n); }
    assert.ok(bytes - before <= 0.5 * 400e3 + largest, `${bytes - before} bytes in one frame`);
    before = bytes;
    assert.ok(++frames < 500);
  }
  assert.ok(frames > 3, `${frames} frames`);
});

test("a key names the world, the place, the size and the edits that reach the chunk", () => {
  const job: VoxelChunkJob = { spec: SPEC, edits: [], version: 0, level: 1, cx: 2, cy: 0, cz: -3, cells: 16, voxel: 2 };
  const e = { x: 1, y: 2, z: 3, r: 2, op: "remove" as const }, f = { ...e, op: "add" as const };
  const keys = [job, { ...job, spec: { seed: 8 } }, { ...job, spec: { seed: 7, caves: null } }, { ...job, level: 0 }, { ...job, cx: 3 }, { ...job, cy: 1 }, { ...job, cz: 3 }, { ...job, cells: 8 }, { ...job, voxel: 1 },
    { ...job, edits: [e] }, { ...job, edits: [f] }, { ...job, edits: [e, f] }, { ...job, edits: [f, e] }, { ...job, edits: [{ ...e, r: 2.5 }] }].map(chunkCacheKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(chunkCacheKey({ ...job, version: 9 }), keys[0], "the same content is the same chunk, whatever its edit count");
});

test("digs on a later visit are never shown as the uncut ground, and come back when loaded again", async () => {
  const disk = new Disk(), c1 = await openCache(disk), first = newWorld(c1, new Builder());
  await fill(first, c1);
  const y = 0, edit = { x: 4, y, z: 4, r: 6, op: "remove" as const };
  first.edit(edit);
  await fill(first, c1);
  // A saved game loads its edits before anything is built.
  const c2 = await openCache(disk), second = newWorld(c2, new Builder());
  second.edit(edit);
  await fill(second, c2);
  assert.equal(second.stats.recalled, second.stats.desired);
  sameMeshes(first, second);
  // The same world with no digs gets uncut ground.
  const c3 = await openCache(disk), third = newWorld(c3, new Builder()), plain = new VoxelWorld({ spec: SPEC, levels: 3, cells: 16, radius: 1, builder: new Builder(), now });
  await fill(third, c3);
  for (let i = 0; i < 50; i++) plain.update(0, 0, 0, { ms: 5 });
  sameMeshes(plain, third);
});

test("a dig while its chunk is being read shows the dig", async () => {
  const disk = new Disk(), c1 = await openCache(disk);
  await fill(newWorld(c1, new Builder()), c1);
  const c2 = await openCache(disk), w = newWorld(c2, new Builder()), edit = { x: 4, y: 0, z: 4, r: 6, op: "remove" as const };
  w.update(0, 0, 0, { ms: 5 });
  c2.tick();
  w.edit(edit);
  await fill(w, c2);
  const plain = new VoxelWorld({ spec: SPEC, levels: 3, cells: 16, radius: 1, builder: new Builder(), now });
  plain.edit(edit);
  for (let i = 0; i < 50; i++) plain.update(0, 0, 0, { ms: 5 });
  sameMeshes(plain, w);
});

test("every damaged entry is found, removed and built again, never drawn", async () => {
  const disk = new Disk(), c1 = await openCache(disk), first = newWorld(c1, new Builder());
  await fill(first, c1);
  const keys = [...disk.data.keys()];
  keys.forEach((k, i) => {
    const d = disk.data.get(k)!, bytes = new Uint8Array(d);
    if (i % 5 === 0) bytes[(i * 7919) % bytes.length]! ^= 1 << i % 8; // one bit
    else if (i % 5 === 1) disk.data.set(k, d.slice(0, d.byteLength >> 1)); // cut short
    else if (i % 5 === 2) disk.data.set(k, disk.data.get(keys[(i + 1) % keys.length]!)!.slice(0)); // another chunk's
    else if (i % 5 === 3) disk.data.set(k, new ArrayBuffer(0));
    else disk.data.delete(k); // gone, though the list still names it
  });
  const c2 = await openCache(disk), b = new Builder(), second = newWorld(c2, b);
  await fill(second, c2);
  assert.equal(second.stats.recalled, 0);
  assert.equal(b.built, second.stats.desired);
  assert.equal(c2.stats.corrupt + c2.stats.gone, keys.length);
  sameMeshes(first, second);
  // What was built again is good on the next visit.
  const c3 = await openCache(disk), third = newWorld(c3, new Builder());
  await fill(third, c3);
  assert.equal(third.stats.recalled, third.stats.desired);
});

test("any single changed bit in an entry is caught", () => {
  const data = packEntry("e/k", [new Float32Array([1.5, -2, 0]), new Uint8Array([9, 8, 7, 6, 5]), new Uint32Array(0)]);
  const [a, b, c] = unpackEntry("e/k", data)!;
  assert.deepEqual([[...a!], [...b!], c!.length], [[1.5, -2, 0], [9, 8, 7, 6, 5], 0]);
  assert.equal(unpackEntry("e/other", data), null);
  for (let bit = 0; bit < data.byteLength * 8; bit++) {
    const d = data.slice(0);
    new Uint8Array(d)[bit >> 3]! ^= 1 << (bit & 7);
    assert.equal(unpackEntry("e/k", d), null, `bit ${bit}`);
  }
  for (let n = 0; n < data.byteLength; n++) assert.equal(unpackEntry("e/k", data.slice(0, n)), null, `${n} bytes`);
});

test("entries from another version of the generators are removed, not used", async () => {
  const disk = new Disk(), c1 = await openCache(disk);
  await fill(newWorld(c1, new Builder()), c1);
  const n = disk.data.size, c2 = await openCache(disk, { engine: "e2" }), w = newWorld(c2, new Builder());
  await settle();
  assert.equal(c2.stats.stale, n);
  assert.equal(disk.data.size, 0);
  await fill(w, c2);
  assert.equal(w.stats.recalled, 0);
});

test("without storage, or with storage that refuses or hangs, the world builds as before and says why", async () => {
  const cases: [string, (() => Promise<BlobStore>) | undefined, RegExp][] = [
    ["missing", undefined, /no storage/],
    ["refused", () => Promise.reject(new Error("denied")), /denied/],
    ["throws", () => { throw new Error("SecurityError"); }, /SecurityError/],
    ["hangs", () => new Promise(() => {}), /did not answer/],
  ];
  for (const [name, storage, why] of cases) {
    const cache = new WorldCache({ engine: "e1", now });
    assert.equal(await cache.open(storage, 5), false, name);
    assert.match(cache.reason, why);
    const w = newWorld(cache, new Builder());
    await fill(w, cache);
    assert.equal(w.stats.recalled, 0);
  }
});

test("storage that fails or stops answering in play costs a rebuild, then is left alone", async () => {
  const disk = new Disk(), c1 = await openCache(disk);
  await fill(newWorld(c1, new Builder()), c1);

  disk.fail.get = new Error("read error");
  const c2 = await openCache(disk), w2 = newWorld(c2, new Builder());
  await fill(w2, c2);
  assert.equal(w2.stats.recalled, 0);
  assert.ok(c2.stats.failures > 0);

  disk.fail = {};
  disk.silent = true;
  const c3 = await openCache(disk), w3 = newWorld(c3, new Builder());
  w3.update(0, 0, 0, { ms: 5 });
  c3.tick();
  await settle();
  w3.update(0, 0, 0, { ms: 5 });
  assert.equal(w3.stats.ready, 0, "still waiting");
  time += 2000;
  await fill(w3, c3);
  assert.equal(w3.stats.recalled, 0);
  for (let i = 0; i < 3 && c3.ready; i++) { c3.recall([...disk.meta.keys()][i]!.slice(3), { arrived: [], missed: [] }); c3.tick(); time += 2000; c3.tick(); }
  assert.equal(c3.state, "off");
  assert.match(c3.reason, /stopped answering/);
});

test("a full browser stops new entries and keeps reading old ones", async () => {
  const disk = new Disk(), c1 = await openCache(disk);
  await fill(newWorld(c1, new Builder()), c1);
  disk.fail.put = Object.assign(new Error("quota"), { name: "QuotaExceededError" });
  const c2 = await openCache(disk), w = newWorld(c2, new Builder());
  await fill(w, c2);
  w.edit({ x: 4, y: 0, z: 4, r: 6, op: "remove" });
  await fill(w, c2);
  assert.ok(c2.ready);
  assert.match(c2.reason, /no more room/);
  assert.ok(w.stats.recalled > 0);
});

test("the size limit holds, the longest unused goes first, and this visit's entries stay", async () => {
  const disk = new Disk(), arrays = [new Uint8Array(1000)], size = packEntry("e1/a0", arrays).byteLength;
  const visit = async (keys: string[], maxBytes: number) => {
    const c = await openCache(disk, { maxBytes }), inbox = { arrived: [] as { key: string; data: ArrayBuffer }[], missed: [] as string[] };
    for (const k of keys) if (!c.recall(k, inbox)) c.remember(k, arrays);
    for (let i = 0; i < 4; i++) { c.tick(); await settle(); for (const a of inbox.arrived.splice(0)) assert.ok(c.unpack(a.key, a.data)); }
    assert.ok(c.bytes <= maxBytes);
    assert.equal(c.bytes, [...disk.data.values()].reduce((n, d) => n + d.byteLength, 0));
    return c;
  };
  await visit(["a0", "a1", "a2"], size * 10);
  await visit(["a0", "b0"], size * 10);
  const c = await visit(["c0", "c1"], size * 4.3);
  assert.equal(c.stats.evicted, 2);
  assert.deepEqual([...disk.data.keys()].sort(), ["e1/a0", "e1/b0", "e1/c0", "e1/c1"]);
  const full = await visit(["d0", "d1", "d2", "d3", "d4"], size * 4.3);
  assert.ok(full.stats.refused > 0);
  assert.match(full.reason, /full/);
});

test("only so much is written per frame, and emptying the cache empties the disk", async () => {
  const disk = new Disk(), c = await openCache(disk, { writeBytes: 5000 });
  for (let i = 0; i < 12; i++) c.remember(`k${i}`, [new Uint8Array(2000)]);
  c.tick();
  await settle();
  assert.equal(disk.data.size, 2);
  for (let i = 0; i < 6; i++) { c.tick(); await settle(); }
  assert.equal(disk.data.size, 12);
  assert.equal(await c.clear(), true);
  assert.equal(disk.data.size + c.entries + c.bytes, 0);
});

test("textures are read back as they were made, and a damaged one is made again", async () => {
  const disk = new Disk();
  const maker = () => { const q: [SurfaceMaterial, number][] = []; return { healthy: true, made: 0, request(m: SurfaceMaterial, s: number) { q.push([m, s]); }, collect() { return q.splice(0).map(([m, s]) => { this.made++; return bakeSurface(m, s); }); }, failed: () => [] }; };
  const visit = async () => {
    const c = await openCache(disk), inner = maker(), lib = new SurfaceLibrary(SURFACE_MATERIALS, new CachedSurfaces(c, inner));
    lib.want(32);
    for (let i = 0; i < 20; i++) { lib.tick(); c.tick(); await settle(); }
    return { set: lib.set!, made: inner.made };
  };
  const n = SURFACE_MATERIALS.length, first = await visit();
  assert.equal(first.made, n);
  const second = await visit();
  assert.equal(second.made, 0);
  assert.deepEqual(second.set, first.set);
  new Uint8Array(disk.data.values().next().value!)[300]! ^= 4;
  const third = await visit();
  assert.equal(third.made, 1);
  assert.deepEqual(third.set, first.set);
});
