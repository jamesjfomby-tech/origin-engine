import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { runJob, type GenerationJob } from "../packages/workers/src/jobs.ts";
import { GenerationPool, type WorkerLike } from "../packages/workers/src/pool.ts";
import { HorizonLadder } from "../packages/terrain/src/horizon.ts";
import { makeSurface } from "../packages/terrain/src/surface.ts";
import { GrassField, bladeMatrices } from "../packages/vegetation/src/field.ts";

const SPEC = { seed: 7 };
const S = makeSurface(SPEC);
const settle = () => new Promise((r) => setImmediate(r));

/** Runs jobs on the next turn of the event loop, cloning and transferring like a real worker. */
class LoopWorker implements WorkerLike {
  onmessage: ((e: { data: any }) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  terminated = false;
  handled = 0;
  private behave: (job: GenerationJob, n: number) => "ok" | "crash" | "hang" | "throw";
  constructor(behave: (job: GenerationJob, n: number) => "ok" | "crash" | "hang" | "throw" = () => "ok") {
    this.behave = behave;
  }
  postMessage(job: any): void {
    const copy = structuredClone(job) as GenerationJob;
    const n = ++this.handled;
    setImmediate(() => {
      if (this.terminated) return;
      const mode = this.behave(copy, n);
      if (mode === "hang") return;
      if (mode === "crash") return this.onerror?.({ message: "worker crashed" });
      if (mode === "throw") return this.onmessage?.({ data: { kind: "error", id: copy.id, message: "bad job" } });
      const { result, transfer } = runJob(copy);
      this.onmessage?.({ data: structuredClone(result, { transfer }) });
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}

test("a worker-built ladder level is identical to the main-thread level", () => {
  const ladder = new HorizonLadder(-260, 0, { height: S.height, color: S.color, levels: 4, gridCells: 16, baseSpacing: 2 });
  for (const d of ladder.displayed) {
    const { result, transfer } = runJob({ kind: "ladder", id: 1, surface: SPEC, level: d.level, cx: d.cx, cz: d.cz, gridCells: 16, spacing: d.spacing });
    assert.equal(result.kind, "ladder");
    if (result.kind !== "ladder") return;
    assert.deepEqual(result.positions, d.positions);
    assert.deepEqual(result.colors, d.colors);
    assert.deepEqual(result.normals, d.normals);
    assert.equal(transfer.length, 3);
  }
});

test("a worker-built grass cell is identical to the main-thread cell and carries instance data", () => {
  const field = new GrassField({ height: S.height, density: S.density, cellSize: 12, bladesPerCell: 240, seed: 7 });
  const cell = field.generateCell(-22, 3);
  const { result } = runJob({ kind: "grass", id: 2, surface: SPEC, cx: -22, cz: 3, cellSize: 12, bladesPerCell: 240, seed: 7, tints: [[1, 1, 1]] });
  if (result.kind !== "grass") throw new Error("wrong kind");
  assert.equal(result.count, cell.count);
  assert.deepEqual(result.blades, cell.blades);
  assert.deepEqual(result.matrices, bladeMatrices(cell.blades, cell.count));
  assert.equal(result.tints!.length, cell.count * 3);
});

function walk(ladder: HorizonLadder, field: GrassField, frames: number, speed: number, budget: { verts: number; cells: number }, after?: () => Promise<void>) {
  return (async () => {
    let holes = 0;
    let checks = 0;
    let x = -260;
    let z = 0;
    for (let f = 0; f < frames; f++) {
      z -= speed / 60;
      ladder.update(x, z, { maxVertices: budget.verts });
      field.update(x, z, { maxCells: budget.cells }, 0, -speed);
      if (after) await after();
      for (let a = 0; a < 16; a++) {
        const r = ladder.horizon() * 0.98;
        checks++;
        if (!ladder.covers(x + Math.cos(a) * r, z + Math.sin(a) * r)) holes++;
      }
    }
    return { holes, checks };
  })();
}

test("ladder and grass on a worker pool keep every rule and lose no coverage", async () => {
  const pool = new GenerationPool({ size: 2, spawn: () => new LoopWorker() });
  const ladder = new HorizonLadder(-260, 0, { height: S.height, color: S.color, levels: 5, gridCells: 32, builder: pool.ladderBuilder(SPEC) });
  const field = new GrassField({ height: S.height, density: S.density, cellSize: 12, radius: 48, bladesPerCell: 60, seed: 7, builder: pool.grassBuilder(SPEC, 12, 7) });
  const { holes, checks } = await walk(ladder, field, 600, 60, { verts: 300, cells: 2 }, settle);
  assert.equal(holes, 0, `${holes} holes in ${checks} checks at 60 m/s`);
  assert.ok(ladder.verticesOffThread > 0 && ladder.verticesOffThread === ladder.verticesBuilt - 5 * 33 * 33, "after start-up every level was built off the main thread");
  assert.ok(field.generatedOffThread > 0);
  // Stop and let the field fill: worker-built cells match main-thread cells exactly.
  for (let i = 0; i < 80; i++) {
    field.update(-260, -600, { maxCells: 4 });
    await settle();
  }
  assert.equal(field.coverage(-260, -600), 1);
  const ref = new GrassField({ height: S.height, density: S.density, cellSize: 12, radius: 48, bladesPerCell: 60, seed: 7 });
  for (const c of field.cells.values()) assert.deepEqual(c.blades, ref.generateCell(c.cx, c.cz).blades);
  assert.equal(pool.stats.crashes, 0);
});

test("with no workers available the pool is unhealthy and generation stays on the main thread", async () => {
  const pool = new GenerationPool({ size: 2 }); // no spawn function: like a browser without Worker
  assert.equal(pool.healthy, false);
  assert.equal(pool.events[0]!.kind, "unavailable");
  const broken = new GenerationPool({ size: 1, spawn: () => { throw new Error("blocked by policy"); } });
  assert.equal(broken.healthy, false);
  assert.equal(broken.events[0]!.kind, "spawn-failed");
  const ladder = new HorizonLadder(-260, 0, { height: S.height, color: S.color, levels: 4, gridCells: 16, builder: pool.ladderBuilder(SPEC) });
  const field = new GrassField({ height: S.height, density: S.density, cellSize: 12, radius: 36, bladesPerCell: 40, seed: 7, builder: pool.grassBuilder(SPEC, 12, 7) });
  const { holes } = await walk(ladder, field, 200, 30, { verts: 200, cells: 2 });
  assert.equal(holes, 0);
  assert.equal(ladder.verticesOffThread, 0);
  assert.ok(field.generatedOffThread === 0 && field.stats().generatedTotal > 0);
});

test("crashed and hung workers are replaced; when none are left the main thread finishes the work", async () => {
  // Every worker crashes on its second job. Two respawns, then the pool gives up.
  let spawned = 0;
  const pool = new GenerationPool({ size: 1, maxRespawns: 2, spawn: () => (spawned++, new LoopWorker((_j, n) => (n >= 2 ? "crash" : "ok"))) });
  const ladder = new HorizonLadder(-260, 0, { height: S.height, color: S.color, levels: 4, gridCells: 16, builder: pool.ladderBuilder(SPEC) });
  const field = new GrassField({ height: S.height, density: S.density, cellSize: 12, radius: 36, bladesPerCell: 40, seed: 7, builder: pool.grassBuilder(SPEC, 12, 7) });
  const { holes } = await walk(ladder, field, 300, 40, { verts: 400, cells: 2 }, settle);
  assert.equal(holes, 0, "the ladder never went blank while workers died");
  assert.equal(spawned, 3);
  assert.equal(pool.healthy, false);
  assert.ok(pool.stats.crashes >= 3 && pool.events.some((e) => e.kind === "crash"));
  for (let i = 0; i < 60; i++) field.update(-260, -200, { maxCells: 4 });
  assert.equal(field.coverage(-260, -200), 1, "cells lost with the workers were rebuilt on the main thread");

  // A worker that stops answering is terminated after the timeout and its job retried.
  const hung = new LoopWorker(() => "hang");
  const healthy = new LoopWorker();
  const workers = [hung, healthy];
  const p2 = new GenerationPool({ size: 1, timeoutMs: 1, maxRespawns: 1, spawn: () => workers.shift()! });
  p2.submit({ kind: "grass", surface: SPEC, cx: 0, cz: 0, cellSize: 12, bladesPerCell: 10, seed: 7 });
  await settle();
  await new Promise((r) => setTimeout(r, 5));
  p2.tick();
  await settle();
  assert.ok(hung.terminated);
  assert.equal(p2.events[0]!.kind, "timeout");
  assert.equal(p2.take("grass").length, 1, "the retried job completed on the replacement");

  // A job that throws inside a worker is retried once, then handed back as failed.
  const p3 = new GenerationPool({ size: 1, spawn: () => new LoopWorker(() => "throw") });
  p3.submit({ kind: "grass", surface: SPEC, cx: 0, cz: 0, cellSize: 12, bladesPerCell: 10, seed: 7 });
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(p3.takeLost("grass").length, 1);
  assert.equal(p3.stats.retried, 1);
});

test("grass built at an old density or for a cell now out of range is not kept", async () => {
  const pool = new GenerationPool({ size: 1, spawn: () => new LoopWorker() });
  const field = new GrassField({ height: () => 0, cellSize: 10, radius: 20, bladesPerCell: 50, seed: 1, builder: pool.grassBuilder(SPEC, 10, 1) });
  field.update(0, 0, { maxCells: 3 });
  field.setBladesPerCell(25);
  await settle();
  field.update(0, 0, { maxCells: 0 });
  assert.equal(field.cells.size, 0, "results at the old density were requeued, not kept");
  for (let i = 0; i < 30; i++) {
    field.update(0, 0, { maxCells: 4 });
    await settle();
  }
  assert.equal(field.coverage(0, 0), 1);
  assert.ok([...field.cells.values()].every((c) => c.count <= 25));
  field.update(1000, 0, { maxCells: 2 }); // request near the new spot, then leave
  await settle();
  field.update(5000, 0, { maxCells: 0 });
  assert.ok([...field.cells.values()].every((c) => Math.abs(c.cx * 10 - 5000) < 100));
});

test("the browser kit runs as a real worker thread and transfers its buffers", async () => {
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "tools/build-browser/main.ts"]);
  const kit = readFileSync("dist/origin-engine.browser.js", "utf8");
  const code = `
    const { parentPort, workerData } = require("node:worker_threads");
    (0, eval)(workerData.kit);
    const scope = { postMessage: (m, t) => parentPort.postMessage(m, t) };
    Object.defineProperty(scope, "onmessage", { set(fn) { parentPort.on("message", (data) => fn({ data })); } });
    globalThis.OriginEngineKit.installWorker(scope);`;
  const threads: Worker[] = [];
  const spawn = (): WorkerLike => {
    const w = new Worker(code, { eval: true, workerData: { kit } });
    threads.push(w);
    const like: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage: (m, t) => w.postMessage(m, t),
      terminate: () => void w.terminate(),
    };
    w.on("message", (data) => like.onmessage?.({ data }));
    w.on("error", (e) => like.onerror?.(e));
    return like;
  };
  const pool = new GenerationPool({ size: 2, spawn });
  try {
    pool.submit({ kind: "ladder", surface: SPEC, level: 2, cx: 64, cz: -32, gridCells: 16, spacing: 8 });
    pool.submit({ kind: "grass", surface: SPEC, cx: -22, cz: 3, cellSize: 12, bladesPerCell: 240, seed: 7, tints: [[1, 0, 0]] });
    const deadline = Date.now() + 10000; // timing: deadline
    while (pool.pending && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    const [level] = pool.take("ladder");
    const [cell] = pool.take("grass");
    assert.ok(level && cell, "both jobs came back from real threads");
    const ref = runJob({ kind: "ladder", id: 0, surface: SPEC, level: 2, cx: 64, cz: -32, gridCells: 16, spacing: 8 }).result;
    if (ref.kind !== "ladder") throw new Error("wrong kind");
    assert.deepEqual(level!.positions, ref.positions);
    assert.ok(cell!.count > 0 && cell!.matrices!.length === cell!.count * 16);
    assert.ok(typeof (kit as string) === "string" && kit.includes("kit.source"));
  } finally {
    pool.terminate();
    await Promise.all(threads.map((t) => t.terminate()));
  }
});
