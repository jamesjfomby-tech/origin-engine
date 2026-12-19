import assert from "node:assert/strict";
import test from "node:test";
import { VoxelCollision, applyEdits, editedHeight, expectedGroundMask, makeVoxelField } from "../packages/voxel/src/field.ts";
import { ChunkMesher, fieldFor, meshChunk } from "../packages/voxel/src/mesh.ts";
import { VoxelWorld, type VoxelChunk } from "../packages/voxel/src/world.ts";
import { TypicalVoxelStreamer } from "../packages/voxel/src/baseline.ts";
import { runJob, type GenerationJob } from "../packages/workers/src/jobs.ts";
import { GenerationPool, type WorkerLike } from "../packages/workers/src/pool.ts";

const SPEC = { seed: 7 };
const F = makeVoxelField(SPEC);

class LoopWorker implements WorkerLike {
  onmessage: ((e: { data: any }) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  terminated = false;
  private mode: (job: GenerationJob) => "ok" | "throw" | "crash";
  constructor(mode: (job: GenerationJob) => "ok" | "throw" | "crash" = () => "ok") {
    this.mode = mode;
  }
  postMessage(job: any): void {
    const copy = structuredClone(job) as GenerationJob;
    setImmediate(() => {
      if (this.terminated) return;
      const m = this.mode(copy);
      if (m === "crash") return this.onerror?.({ message: "worker crashed" });
      if (m === "throw") return this.onmessage?.({ data: { kind: "error", id: copy.id, message: "bad job" } });
      const { result, transfer } = runJob(copy);
      this.onmessage?.({ data: structuredClone(result, { transfer }) });
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}
const settle = () => new Promise((r) => setImmediate(r));

test("the field is solid below the ground, air above it, and edits carve and build", () => {
  const h = F.height(10, 20);
  const c = new VoxelCollision(F);
  assert.ok(c.solidAt(10, h - 1, 20));
  assert.ok(!c.solidAt(10, h + 1, 20));
  assert.ok(Math.abs(c.groundY(10, 20)! - h) < 0.1, "ground height matches the column");
  // Dig a pit and build a pillar; collision is exact at once, with no mesh involved.
  const dug = new VoxelCollision(F, [{ x: 10, y: h, z: 20, r: 3, op: "remove" }]);
  assert.ok(!dug.solidAt(10, h - 1, 20), "the pit is air");
  assert.ok(Math.abs(dug.groundY(10, 20)! - (h - 3)) < 0.2, "standing in the pit, the floor is 3 below");
  const built = new VoxelCollision(F, [{ x: 10, y: h + 4, z: 20, r: 2, op: "add" }]);
  assert.ok(built.solidAt(10, h + 4, 20));
  assert.ok(Math.abs(built.groundY(10, 20)! - (h + 6)) < 0.2, "standing on the built sphere");
  assert.equal(applyEdits(5, 0, 0, 0, []), 5);
});

test("caves exist below the surface and never break through it except at entrances", () => {
  let cave = 0, samples = 0;
  for (let x = -400; x < 400; x += 7) {
    for (let z = -400; z < 400; z += 7) {
      const h = F.height(x, z);
      for (let d = 8; d < 36; d += 4) {
        samples++;
        if (F.base(x, h - d, z, h) < 0) cave++;
      }
    }
  }
  assert.ok(cave / samples > 0.01 && cave / samples < 0.4, `cave share ${(cave / samples).toFixed(3)}`);
});

test("surface-nets vertices sit on the surface, normals face out, and empty chunks are empty", () => {
  const h = F.height(0, 0);
  const m = meshChunk(SPEC, { level: 0, cx: 0, cy: Math.floor(h / 16), cz: 0, cells: 16, voxel: 1 }, []);
  assert.ok(m.count > 100 && m.indices.length > m.count, "a surface chunk has a mesh");
  let off = 0, upward = 0;
  for (let i = 0; i < m.count; i++) {
    const x = m.positions[i * 3]!, y = m.positions[i * 3 + 1]!, z = m.positions[i * 3 + 2]!;
    off = Math.max(off, Math.abs(F.base(x, y, z, F.height(x, z))));
    if (y > F.height(x, z) - 2 && m.normals[i * 3 + 1]! > 0.3) upward++;
  }
  assert.ok(off < 1, `vertices within one voxel of the surface (worst ${off.toFixed(2)})`);
  assert.ok(upward > m.count * 0.5, "top-surface normals point up");
  // Triangle winding agrees with the normals (faces point out of the ground).
  let agree = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
    const p = (k: number, j: number) => m.positions[k * 3 + j]!;
    const u = [p(b, 0) - p(a, 0), p(b, 1) - p(a, 1), p(b, 2) - p(a, 2)];
    const w = [p(c, 0) - p(a, 0), p(c, 1) - p(a, 1), p(c, 2) - p(a, 2)];
    const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    if (n[0]! * m.normals[a * 3]! + n[1]! * m.normals[a * 3 + 1]! + n[2]! * m.normals[a * 3 + 2]! > 0) agree++;
  }
  assert.ok(agree / (m.indices.length / 3) > 0.97, "winding faces outward");
  assert.equal(meshChunk(SPEC, { level: 0, cx: 0, cy: 40, cz: 0, cells: 16, voxel: 1 }, []).count, 0, "sky chunk is empty");
});

test("a chunk built in slabs across frames is identical to one built at once", () => {
  const job = { level: 1, cx: 3, cy: Math.floor(F.height(100, 0) / 32), cz: 0, cells: 16, voxel: 2 };
  const whole = meshChunk(SPEC, job, []);
  // An injected clock that moves 1 ms per read, so the split does not depend on the machine (spec 25.3).
  let t = 0;
  const now = () => ++t;
  const estimate = ChunkMesher.meshEstimateMs;
  const m = new ChunkMesher(fieldFor(SPEC), job, [], now);
  let steps = 0;
  while (!m.step(now() + 3)) steps++;
  ChunkMesher.meshEstimateMs = estimate;
  assert.ok(steps >= 6, `the build was spread over several steps (${steps})`);
  assert.deepEqual(m.result!.positions, whole.positions);
  assert.deepEqual(m.result!.indices, whole.indices);
});

test("neighbouring chunks overlap by one voxel with identical geometry, so seams cannot open", () => {
  const cy = Math.floor(F.height(16, 0) / 16);
  const a = meshChunk(SPEC, { level: 0, cx: 0, cy, cz: 0, cells: 16, voxel: 1 }, []);
  const b = meshChunk(SPEC, { level: 0, cx: 1, cy, cz: 0, cells: 16, voxel: 1 }, []);
  const inB = new Set<string>();
  for (let i = 0; i < b.count; i++) inB.add(`${b.positions[i * 3]},${b.positions[i * 3 + 1]},${b.positions[i * 3 + 2]}`);
  let shared = 0, seam = 0;
  for (let i = 0; i < a.count; i++) {
    const x = a.positions[i * 3]!;
    if (x < 15 || x > 17) continue;
    seam++;
    if (inB.has(`${x},${a.positions[i * 3 + 1]},${a.positions[i * 3 + 2]}`)) shared++;
  }
  assert.ok(seam > 5 && shared === seam, `${shared}/${seam} seam vertices are identical in both chunks`);
});

function settleWorld(w: VoxelWorld, x: number, y: number, z: number, maxFrames = 4000): { frames: number; firstLevels: number[] } {
  const firstLevels: number[] = [];
  let frames = 0;
  while (frames < maxFrames) {
    const before = new Set([...w.chunks.values()].filter((c) => c.mesh).map((c) => c.key));
    w.update(x, y, z, { ms: 3 });
    frames++;
    for (const c of w.chunks.values()) if (c.mesh && !before.has(c.key) && firstLevels.length < 12) firstLevels.push(c.level);
    if (w.stats.ready === w.stats.desired && w.stats.stale === 0) break;
  }
  return { frames, firstLevels };
}

test("the voxel clipmap builds coarsest first and covers everything before adding detail", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 4, radius: 2 });
  const { firstLevels } = settleWorld(w, 0, F.height(0, 0) + 5, 0);
  assert.equal(firstLevels[0], 3, "the first chunk built is a top-level chunk");
  const firstFine = firstLevels.findIndex((l) => l < 3);
  assert.ok(firstLevels.slice(0, firstFine).every((l) => l === 3), "all of the first-built chunks are coarse");
  assert.equal(w.stats.ready, w.stats.desired);
  assert.equal(w.stats.uncovered, 0);
  assert.ok(w.coverSquare(), "the impostor hole is set once the top level is complete");
  // Hidden only when fully replaced: every hidden built chunk has all its surface children built.
  const hidden = [...w.chunks.values()].filter((c) => c.mesh && !c.visible);
  assert.ok(hidden.length > 0 && hidden.every((c) => c.level > 0));
});

test("a fast traveler never sees a hole: nothing near is missing at any frame", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 4, radius: 2 });
  settleWorld(w, 0, 50, 0);
  let worstUncovered = 0, worstMissing = 0;
  for (let i = 0; i < 1500; i++) {
    const x = i * 1.2, z = i * 0.4; // 72 m/s at 60 Hz
    w.update(x, F.height(x, z) + 3, z, { ms: 1 });
    worstUncovered = Math.max(worstUncovered, w.stats.uncovered);
    worstMissing = Math.max(worstMissing, w.stats.missingNear);
  }
  assert.equal(worstUncovered, 0);
  assert.equal(worstMissing, 0);
});

test("the usual streaming pattern leaves holes under the same budget", () => {
  const t = new TypicalVoxelStreamer({ spec: SPEC, viewChunks: 6 });
  let worstMissing = 0;
  for (let i = 0; i < 600; i++) {
    const x = i * 1.2, z = i * 0.4;
    t.update(x, 0, z, { ms: 1 });
    if (i > 300) worstMissing = Math.max(worstMissing, t.stats.desired - t.stats.ready);
  }
  assert.ok(worstMissing > 0, "chunks ahead of the traveler are missing");
  const near = [...t.chunks.values()].find((c) => c.mesh)!;
  const s = 32;
  t.edit({ x: (near.cx + 0.5) * s, y: (near.cy + 0.5) * s, z: (near.cz + 0.5) * s, r: 2, op: "remove" });
  assert.ok(!t.chunks.get(near.key)?.mesh, "an edit throws the old mesh away: a hole until it is rebuilt");
});

test("an edit keeps the old mesh on screen until the new one is built, and collision is exact at once", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 3, radius: 2 });
  const y = F.height(4, 4);
  settleWorld(w, 4, y + 3, 4);
  const near = [...w.chunks.values()].filter((c) => c.level === 0 && c.mesh && c.mesh.count > 0 && c.cx === 0 && c.cz === 0);
  assert.ok(near.length);
  const revs = new Map(near.map((c) => [c.key, c.revision]));
  w.edit({ x: 4, y, z: 4, r: 3, op: "remove" });
  const col = new VoxelCollision(F, w.edits);
  assert.ok(!col.solidAt(4, y - 1, 4), "collision sees the pit before any mesh is rebuilt");
  w.update(4, y + 3, 4, { ms: 0 });
  assert.ok(w.stats.stale > 0, "affected chunks are marked stale");
  for (const c of near) assert.ok(w.chunks.get(c.key)!.mesh, "the old mesh stays while stale");
  settleWorld(w, 4, y + 3, 4);
  assert.equal(w.stats.stale, 0);
  assert.ok(near.some((c) => w.chunks.get(c.key)!.revision > revs.get(c.key)!), "the edited chunk was replaced");
});

test("preparing a destination builds it before arrival, and readiness reaches 1", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 3, radius: 2 });
  settleWorld(w, 0, 50, 0);
  const dest = { x: 900, z: -700 };
  const dy = F.height(dest.x, dest.z) + 3;
  assert.ok(w.readiness(dest.x, dy, dest.z) < 0.5);
  w.prepare("teleport", dest.x, dy, dest.z);
  let frames = 0;
  while (w.readiness(dest.x, dy, dest.z) < 1 && frames < 3000) {
    w.update(0, 50, 0, { ms: 3 });
    frames++;
  }
  assert.equal(w.readiness(dest.x, dy, dest.z), 1, `ready after ${frames} frames`);
  // Arrive: nothing at the destination is missing on the first frame there.
  w.cancelPrepare("teleport");
  w.update(dest.x, dy, dest.z, { ms: 0 });
  assert.equal(w.stats.missingNear, 0);
});

test("worker-built chunks are identical, and failed workers fall back to the main thread", async () => {
  const job = { level: 0, cx: 1, cy: Math.floor(F.height(20, 4) / 16), cz: 0, cells: 16, voxel: 1 };
  const { result } = runJob({ kind: "voxel", id: 1, spec: SPEC, edits: [], version: 0, ...job });
  if (result.kind !== "voxel") throw new Error("wrong kind");
  assert.deepEqual(result.positions, meshChunk(SPEC, job, []).positions);

  const pool = new GenerationPool({ size: 2, spawn: () => new LoopWorker() });
  const w = new VoxelWorld({ spec: SPEC, levels: 3, radius: 2, builder: pool.voxelBuilder() });
  for (let i = 0; i < 400 && (i < 2 || w.stats.ready < w.stats.desired); i++) {
    w.update(0, 50, 0, { ms: 1 });
    pool.tick();
    await settle();
  }
  assert.equal(w.stats.ready, w.stats.desired);
  assert.equal(w.stats.builtMain, 0, "all built off the main thread");
  assert.ok(w.stats.builtOffThread > 0);

  // Every worker throws on voxel jobs: the chunks are built here instead.
  const bad = new GenerationPool({ size: 1, spawn: () => new LoopWorker((j) => (j.kind === "voxel" ? "throw" : "ok")) });
  const w2 = new VoxelWorld({ spec: SPEC, levels: 2, radius: 1, builder: bad.voxelBuilder() });
  for (let i = 0; i < 600 && (w2.stats.ready < w2.stats.desired || i < 2); i++) {
    w2.update(0, 50, 0, { ms: 2 });
    bad.tick();
    await settle();
  }
  assert.equal(w2.stats.ready, w2.stats.desired);
  assert.ok(w2.stats.builtMain > 0 && w2.stats.builtOffThread === 0);

  // No workers at all.
  const none = new GenerationPool({ size: 1 });
  const w3 = new VoxelWorld({ spec: SPEC, levels: 2, radius: 1, builder: none.voxelBuilder() });
  settleWorld(w3, 0, 50, 0);
  assert.equal(w3.stats.ready, w3.stats.desired);
});

test("the coverage expectation sees ground below the horizon and sky above it", async () => {
  const h = F.height(0, 0);
  const down = { origin: [0, h + 10, 0] as [number, number, number], right: [1, 0, 0] as [number, number, number], up: [0, 0, -1] as [number, number, number], back: [0, 1, 0] as [number, number, number], tanY: 0.4, aspect: 1.5 };
  assert.ok(expectedGroundMask(F.height, down, 24, 16, 1500).every((v) => v === 1), "looking straight down: all ground");
  const upward = { ...down, up: [0, 0, 1] as [number, number, number], back: [0, -1, 0] as [number, number, number] };
  assert.ok(expectedGroundMask(F.height, upward, 24, 16, 1500).every((v) => v === 0), "looking straight up: all sky");
  // The pool computes it off-thread and returns the same mask; with no workers, here.
  const pool = new GenerationPool({ size: 1, spawn: () => new LoopWorker() });
  const level = { ...down, back: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] };
  const ref = expectedGroundMask(F.height, level, 24, 16, 1500);
  const p = pool.expectMask(SPEC, level, 24, 16, 1500);
  await settle();
  assert.deepEqual(await p, ref);
  assert.deepEqual(await new GenerationPool({ size: 1 }).expectMask(SPEC, level, 24, 16, 1500), ref);
});

test("a camera standing in a dug pit is judged against the pit, not the unedited surface", async () => {
  const x = 40, z = -30, h = F.height(x, z);
  const pit = [{ op: "remove" as const, x, y: h - 1, z, r: 3 }];
  const col = new VoxelCollision(F, pit);
  const floor = col.groundY(x, z)!;
  assert.ok(floor < h - 2.5, "the pit is dug");
  // Eye 1.8 m above the pit floor, below the original surface, looking up and out.
  const eye = floor + 1.8;
  assert.ok(eye < h);
  const cam = { origin: [x, eye, z] as [number, number, number], right: [1, 0, 0] as [number, number, number], up: [0, 0.6, -0.8] as [number, number, number], back: [0, -0.8, -0.6] as [number, number, number], tanY: 0.4, aspect: 1.5 };
  const plain = expectedGroundMask(F.height, cam, 24, 16, 1500);
  const edited = expectedGroundMask(editedHeight(F, pit), cam, 24, 16, 1500);
  const ground = (m: Uint8Array) => m.reduce((a, v) => a + v, 0);
  assert.equal(ground(plain), plain.length, "the unedited surface claims every pixel, sky included");
  assert.ok(ground(edited) < plain.length * 0.6, `sky is expected above the pit (${ground(edited)} of ${edited.length})`);
  assert.ok(ground(edited) > 0, "the pit wall is expected");
  // Far from any edit the edited height is the field's own; the pool passes edits to its worker.
  assert.equal(editedHeight(F, pit)(x + 50, z), F.height(x + 50, z));
  // Builds are optional detail: they never raise the expected surface.
  const build = [{ op: "add" as const, x, y: h + 2, z, r: 2 }];
  assert.equal(editedHeight(F, build)(x, z), h);
  const pool = new GenerationPool({ size: 1, spawn: () => new LoopWorker() });
  const p = pool.expectMask(SPEC, cam, 24, 16, 1500, pit);
  await settle();
  assert.deepEqual(await p, edited);
});

test("hidden chunks are exactly those fully replaced by built children", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 3, radius: 2 });
  settleWorld(w, 30, 40, -20);
  const key = (c: VoxelChunk) => c.key;
  for (const c of w.chunks.values()) {
    if (!c.mesh || c.visible) continue;
    for (let i = 0; i < 8; i++) {
      const k = `${c.level - 1}:${c.cx * 2 + (i & 1)}:${c.cy * 2 + ((i >> 1) & 1)}:${c.cz * 2 + ((i >> 2) & 1)}`;
      const child = w.chunks.get(k);
      if (child) assert.ok(child.mesh, `${key(c)} hidden while child ${k} is unbuilt`);
    }
  }
});

test("reducing detail drops the finest levels in the periphery only, and the ground stays complete", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 4, radius: 2 });
  settleWorld(w, 0, 50, 0);
  const full = w.stats.desired;
  w.minLevel = 2;
  w.protect = [{ x: 0, z: 0, r: 10 }];
  settleWorld(w, 0, 50, 0);
  assert.ok(w.stats.desired < full * 0.7, `${w.stats.desired} chunks wanted instead of ${full}`);
  const fine = [...w.chunks.values()].filter((c) => c.level < 2 && c.desired);
  assert.ok(fine.length > 0, "fine chunks stay around the protected player");
  assert.ok(fine.every((c) => Math.abs((c.cx + 0.5) * c.cells * c.voxel) < 60 && Math.abs((c.cz + 0.5) * c.cells * c.voxel) < 60));
  assert.equal(w.stats.uncovered, 0);
  assert.equal(w.stats.missingNear, 0);
  // Coarse chunks over the dropped detail are drawn again (no chunk hidden without built children).
  for (const c of w.chunks.values()) if (c.mesh && !c.visible) assert.ok(c.level >= 1);
  w.minLevel = 0;
  settleWorld(w, 0, 50, 0);
  assert.equal(w.stats.desired, full, "reversible");
});

test("two voxel worlds sharing one worker pool each get only their own chunks", async () => {
  const pool = new GenerationPool({ size: 2, spawn: () => new LoopWorker() });
  const a = new VoxelWorld({ spec: SPEC, levels: 2, radius: 1, builder: pool.voxelBuilder() });
  const b = new TypicalVoxelStreamer({ spec: SPEC, viewChunks: 2, voxel: 2, builder: pool.voxelBuilder() });
  for (let i = 0; i < 400; i++) {
    a.update(0, 50, 0, { ms: 1 });
    b.update(0, 50, 0, { ms: 1 });
    pool.tick();
    await settle();
    if (i > 2 && a.stats.ready === a.stats.desired && b.stats.ready === b.stats.desired) break;
  }
  assert.equal(a.stats.ready, a.stats.desired);
  assert.equal(b.stats.ready, b.stats.desired);
  for (const c of a.chunks.values()) assert.equal(c.mesh && c.mesh.count ? Math.round((c.mesh.positions[0]! - c.cx * c.cells * c.voxel) / c.voxel) >= -1 : true, true);
  for (const c of b.chunks.values()) if (c.mesh?.count) assert.ok(Math.abs(c.mesh.positions[0]! - c.cx * 32) <= 34, "a baseline chunk holds its own mesh");
});

// Folded quads near sharp edits: one triangle of the split faced inward and was culled,
// leaving see-through holes beside a dug shaft and in a built ball (benchmarks showed
// origin ground coverage 0.984 at the same frame of every visit). These are the tour's edits.
test("meshes near stacked digs and a built ball have no inward-facing triangles that open holes", () => {
  const edits = [
    { x: -262.503, y: 8.013, z: -64.537, r: 2.6, op: "remove" },
    { x: -262.514, y: 5.421, z: -64.682, r: 2.6, op: "remove" },
    { x: -262.514, y: 2.827, z: -64.685, r: 2.6, op: "remove" },
    { x: -262.724, y: 10.006, z: -67.678, r: 2.2, op: "add" },
  ] as const;
  let tris = 0, inward = 0;
  for (const cy of [-1, 0]) {
    const m = meshChunk(SPEC, { level: 0, cx: -17, cy, cz: -5, cells: 16, voxel: 1 }, edits as any);
    const P = m.positions, N = m.normals, I = m.indices;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t]!, b = I[t + 1]!, c = I[t + 2]!;
      const ux = P[b * 3]! - P[a * 3]!, uy = P[b * 3 + 1]! - P[a * 3 + 1]!, uz = P[b * 3 + 2]! - P[a * 3 + 2]!;
      const wx = P[c * 3]! - P[a * 3]!, wy = P[c * 3 + 1]! - P[a * 3 + 1]!, wz = P[c * 3 + 2]! - P[a * 3 + 2]!;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const d = nx * (N[a * 3]! + N[b * 3]! + N[c * 3]!) + ny * (N[a * 3 + 1]! + N[b * 3 + 1]! + N[c * 3 + 1]!) + nz * (N[a * 3 + 2]! + N[b * 3 + 2]! + N[c * 3 + 2]!);
      tris++;
      if (d < 0) inward++;
    }
  }
  assert.ok(tris > 1000);
  // Before the fix: 17. What remains is one quad folded whichever way it is split; it is
  // emitted both ways, so each half has a triangle that faces out.
  assert.ok(inward <= 2, `${inward} inward-facing triangles`);
});

// The rebuild gap: collision has an edit at once, but a drawn chunk keeps its pre-edit mesh
// until rebuilt. A player standing in a fresh pit sees that old surface from below, where it
// draws nothing (benchmarks: 0.597 ground coverage with 7 drawn chunks still pre-edit, and
// edits that took up to 226 frames to reach the screen while new terrain was queued ahead).
test("drawn chunks waiting on an edit are requested first, even past the in-flight cap", () => {
  const requests: { key: string; level: number; p: number }[] = [];
  let outstanding: { job: any }[] = [];
  const builder = {
    healthy: true,
    get inflight() { return outstanding.length; },
    request(job: any, p: number) { requests.push({ key: `${job.level}:${job.cx}:${job.cy}:${job.cz}`, level: job.level, p }); outstanding.push({ job }); },
    collect() {
      const done = outstanding.map(({ job }) => ({ ...meshChunk(SPEC, job, job.edits), level: job.level, cx: job.cx, cy: job.cy, cz: job.cz, version: job.version }));
      outstanding = [];
      return done as any;
    },
    failed: () => [],
  };
  const w = new VoxelWorld({ spec: SPEC, levels: 3, radius: 2, builder });
  const y = F.height(4, 4);
  for (let i = 0; i < 400; i++) { w.update(4, y + 3, 4, { ms: 0, maxInFlight: 6 }); if (w.stats.ready === w.stats.desired) break; }
  assert.equal(w.stats.ready, w.stats.desired, "settled");
  // Move one level-1 chunk over: new fine chunks are wanted, already covered by coarser ones.
  // Fill the cap with them without finishing any (the builder holds them).
  const hold = builder.collect;
  builder.collect = () => [];
  w.update(40, y + 3, 4, { ms: 0, maxInFlight: 2 });
  assert.ok(builder.inflight >= 2, "the cap is full of ordinary requests");
  const before = requests.length;
  w.edit({ x: 40, y, z: 4, r: 3, op: "remove" });
  w.update(40, y + 3, 4, { ms: 0, maxInFlight: 2 });
  const after = requests.slice(before);
  const drawnStale = [...w.chunks.values()].filter((c) => c.visible && c.mesh && c.version < c.want);
  assert.ok(drawnStale.length > 0, "the dig touches drawn chunks");
  for (const c of drawnStale) assert.ok(after.some((r) => r.key === c.key), `drawn edited chunk ${c.key} requested despite the full cap`);
  const ordinary = requests.slice(0, before).filter((r) => r.p > -1e5);
  for (const r of after.filter((r) => drawnStale.some((c) => c.key === r.key))) {
    assert.ok(ordinary.every((o) => r.p < o.p), "edited chunks queue ahead of ordinary chunks");
    assert.ok(r.p > -1e6 + 3e4, "but behind ground nothing covers yet");
  }
  builder.collect = hold;
  for (let i = 0; i < 50 && w.stats.staleVisible > 0; i++) w.update(40, y + 3, 4, { ms: 0, maxInFlight: 2 });
  assert.equal(w.stats.staleVisible, 0, "the pit is drawn");
});

test("an edit across chunks appears on every drawn chunk in the same update, so no seam opens", () => {
  // Built a slice at a time on the main thread (the order that showed a one-frame seam in the
  // showcase with workers off), and again with a builder that returns one chunk per update.
  const y = F.height(16, 4);
  // An injected clock (0.01 ms per read), so each update does the same work on any machine
  // (spec 25.3). On a slow CI runner the real clock let two staged swaps be forced.
  let t = 0;
  const now = () => (t += 0.01);
  const estimate = ChunkMesher.meshEstimateMs;
  const runs: [string, () => VoxelWorld][] = [
    ["main thread", () => new VoxelWorld({ spec: SPEC, levels: 3, radius: 2, now })],
    ["one result per update", () => {
      let queue: any[] = [];
      const builder = {
        healthy: true,
        get inflight() { return queue.length; },
        request(job: any) { queue = queue.filter((j) => j.key !== `${job.level}:${job.cx}:${job.cy}:${job.cz}`); queue.push({ ...job, key: `${job.level}:${job.cx}:${job.cy}:${job.cz}` }); },
        collect() { const j = queue.shift(); return j ? [{ ...meshChunk(SPEC, j, j.edits), level: j.level, cx: j.cx, cy: j.cy, cz: j.cz, version: j.version }] as any : []; },
        failed: () => [],
      };
      return new VoxelWorld({ spec: SPEC, levels: 3, radius: 2, builder, now });
    }],
  ];
  for (const [name, make] of runs) {
    const w = make();
    for (let i = 0; i < 2000 && !(w.stats.ready === w.stats.desired && w.stats.desired > 0 && w.stats.inflight === 0); i++) w.update(16, y + 3, 4, { ms: 2, maxInFlight: 6 });
    // A pit on the boundary of two level-0 chunks (16 m apart at 1 m voxels).
    const v = w.edit({ x: 16, y, z: 4, r: 2.6, op: "remove" });
    const touched = [...w.chunks.values()].filter((c) => c.visible && c.want === v);
    assert.ok(touched.length >= 2, `${name}: the dig touches several drawn chunks`);
    let mixed = 0, updates = 0;
    while (touched.some((c) => c.version < v) && updates < 2000) {
      w.update(16, y + 3, 4, { ms: 0.2, maxInFlight: 6 });
      updates++;
      const drawn = touched.filter((c) => c.visible && c.desired);
      const shown = new Set(drawn.map((c) => c.version >= v));
      if (shown.size > 1) mixed++;
    }
    assert.ok(updates > 2, `${name}: the rebuild spans several updates (${updates})`);
    assert.equal(mixed, 0, `${name}: never some drawn chunks with the pit and some without (forced ${w.stats.forcedEditSwaps}, updates ${updates})`);
    assert.ok(touched.every((c) => c.version >= v), `${name}: the pit is drawn`);
    assert.ok(w.stats.editSwaps >= 2 && w.stats.forcedEditSwaps === 0, `${name}: swapped together, none forced`);
  }
  ChunkMesher.meshEstimateMs = estimate;
});

test("staged edit meshes are swapped in anyway after maxStageUpdates, and counted", () => {
  const w = new VoxelWorld({ spec: SPEC, levels: 3, radius: 2 });
  const y = F.height(16, 4);
  settleWorld(w, 16, y + 3, 4);
  w.maxStageUpdates = 3;
  const v = w.edit({ x: 16, y, z: 4, r: 2.6, op: "remove" });
  const touched = [...w.chunks.values()].filter((c) => c.visible && c.want === v);
  // Keep one of the group from ever building (as if it kept being edited).
  const stuck = touched[0]!;
  const real = (w as any).built.bind(w);
  (w as any).built = (c: VoxelChunk) => (c === stuck ? -1 : real(c));
  const origUpdate = w.update.bind(w);
  for (let i = 0; i < 400 && touched.slice(1).some((c) => c.version < v); i++) {
    stuck.want = stuck.version; // never asked to rebuild
    origUpdate(16, y + 3, 4, { ms: 2 });
    stuck.want = v;
  }
  assert.ok(touched.slice(1).every((c) => c.version >= v), "the rest of the group is drawn");
  assert.ok(w.stats.forcedEditSwaps > 0, "and the forced swaps are counted");
});
