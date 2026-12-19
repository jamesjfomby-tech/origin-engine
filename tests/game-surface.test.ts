/** A game's own terrain and plants, made in workers from the game's own module (slice 54). */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { registerSurface, runJob, surfaceFor, type GenerationJob } from "../packages/workers/src/jobs.ts";
import { GenerationPool, type WorkerLike } from "../packages/workers/src/pool.ts";
import { HorizonLadder } from "../packages/terrain/src/horizon.ts";
import { GrassField } from "../packages/vegetation/src/field.ts";
import { canopyShell, generatePlants, PlantField, PLANT_STRIDE } from "../packages/vegetation/src/plants.ts";
import * as ground from "../examples/heightmap/surface.js";

const surface = registerSurface("ground", ground), S = surfaceFor(surface);
const forest = { seed: 1 }, perCell = { trees: 0, bushes: 8, ferns: 20 };

/** A thread that runs the same file a game ships as its worker: startWorker({ ground }). */
const thread = (names = "{ ground }") => new Worker(`
  const { parentPort } = require("node:worker_threads");
  globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
  const early = []; parentPort.on("message", (data) => globalThis.onmessage ? globalThis.onmessage({ data }) : early.push(data));
  Promise.all([import(${JSON.stringify(new URL("../packages/workers/src/jobs.ts", import.meta.url).href)}), import(${JSON.stringify(new URL("../examples/heightmap/surface.js", import.meta.url).href)})])
    .then(([{ startWorker }, ground]) => { startWorker(${names}); for (const data of early) globalThis.onmessage({ data }); });`,
  { eval: true, execArgv: ["--experimental-strip-types", "--no-warnings"] });
const spawner = (threads: Worker[], names?: string) => () => {
  const w = thread(names), like: WorkerLike = { onmessage: null, onerror: null, postMessage: (m, t) => w.postMessage(m, t as never), terminate: () => void w.terminate() };
  threads.push(w);
  w.on("message", (data) => like.onmessage?.({ data }));
  w.on("error", (e) => like.onerror?.(e));
  return like;
};
const bytes = (r: any) => {
  const h = createHash("sha256");
  for (const k of Object.keys(r).sort()) if (ArrayBuffer.isView(r[k])) h.update(k).update(new Uint8Array(r[k].buffer, r[k].byteOffset, r[k].byteLength));
  return h.update(JSON.stringify([r.count, r.skipped])).digest("hex");
};

test("a thousand random cells are the same bytes from a worker and from the page", async () => {
  // Seeded, so a failure can be repeated.
  let seed = 20250719;
  const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0) / 4294967296, cell = (n: number) => Math.floor((random() - 0.5) * 2 * n);
  const jobs = Array.from({ length: 1000 }, (_, id): GenerationJob => {
    if (id % 3 === 0) return { kind: id % 2 ? "canopy" : "ladder", id, surface, level: 0, cx: cell(2000), cz: cell(2000), gridCells: 8, spacing: 2 ** (1 + (id % 5)) };
    if (id % 3 === 1) return { kind: "grass", id, surface, cx: cell(150), cz: cell(150), cellSize: 16, bladesPerCell: 60, seed: 4, tints: [[1, 1, 1], [0.8, 0.9, 0.5]] };
    return { kind: "plants", id, surface, cx: cell(75), cz: cell(75), cellSize: ground.TREE_CELL, forest, perCell };
  });
  const w = thread(), got = new Map<number, string>();
  try {
    const all = new Promise<void>((ok, no) => {
      w.on("error", no);
      w.on("message", (r: any) => { if (r.kind === "error") return no(new Error(r.message)); got.set(r.id, bytes(r)); if (got.size === jobs.length) ok(); });
    });
    for (const j of jobs) w.postMessage(j);
    await all;
  } finally {
    await w.terminate();
  }
  let grown = 0;
  for (const j of jobs) {
    const { result } = runJob(j);
    assert.equal(got.get(j.id), bytes(result), `${j.kind} ${JSON.stringify(j)}`);
    if (result.kind === "plants") grown += result.count;
  }
  assert.ok(grown > 500, "the cells are not empty");
});

test("the jobs call the game's functions: its heights, colours, bare places and own trees", () => {
  const { result } = runJob({ kind: "ladder", id: 1, surface, level: 0, cx: 4, cz: -6, gridCells: 8, spacing: 2 });
  assert.equal(result.kind, "ladder");
  const [x, y, z] = (result as any).positions;
  assert.equal(y, Math.fround(ground.height(x, z)));
  assert.equal((result as any).colors[0], Math.fround(ground.color(x, ground.height(x, z), z)[0]));
  let trees = 0;
  for (let cx = -6; cx < 6; cx++) for (let cz = -6; cz < 6; cz++) {
    const plants = (runJob({ kind: "plants", id: 1, surface, cx, cz, cellSize: ground.TREE_CELL, forest, perCell }).result as any).plants as Float32Array, sites = ground.trees(cx, cz);
    for (let i = 0; i < sites.length; i++) assert.deepEqual([plants[i * PLANT_STRIDE + 1], plants[i * PLANT_STRIDE + 3], plants[i * PLANT_STRIDE + 4]], [sites[i]!.x, sites[i]!.z, sites[i]!.scale].map(Math.fround));
    trees += sites.length;
    for (let i = sites.length * PLANT_STRIDE; i < plants.length; i += PLANT_STRIDE) assert.ok(plants[i]! >= 2 && ground.density(plants[i] === 2 ? "bush" : "fern", plants[i + 1]!, plants[i + 3]!) > 0, "nothing grows where the game says bare");
  }
  assert.ok(trees > 100);
  const bare = registerSurface("bare", { ...ground, density: () => 0 });
  assert.equal((runJob({ kind: "grass", id: 1, surface: bare, cx: 0, cz: 0, cellSize: 16, bladesPerCell: 60, seed: 4, tints: [[1, 1, 1]] }).result as any).count, 0);
});

test("killing every worker in mid-stream keeps ground, far forest, grass and plants coming from the page", async () => {
  const threads: Worker[] = [], pool = new GenerationPool({ size: 2, spawn: spawner(threads) });
  const ladder = new HorizonLadder(0, 0, { height: S.height, color: S.color, levels: 4, gridCells: 16, baseSpacing: 2, builder: pool.ladderBuilder(surface) });
  const shell = canopyShell((x, z) => S.species("tree", x, z), S.height);
  const canopy = new HorizonLadder(0, 0, { height: shell.height, color: shell.color, levels: 3, gridCells: 16, baseSpacing: 8, builder: pool.canopyBuilder(surface) });
  const grass = new GrassField({ height: S.height, density: S.density, cellSize: 16, bladesPerCell: 40, radius: 48, seed: 4, builder: pool.grassBuilder(surface, 16, 4, [[1, 1, 1]]) });
  const plants = new PlantField({ forest, height: S.height, cellSize: ground.TREE_CELL, radius: 96, perCell, sites: S.trees!, species: S.species, builder: pool.plantBuilder(surface, { forest, cellSize: ground.TREE_CELL, perCell }) });
  const walk = async (from: number, to: number) => {
    for (let x = from; x < to; x += 2) {
      pool.tick();
      ladder.update(x, 0, { maxVertices: 2000 });
      canopy.update(x, 0, { maxVertices: 2000 });
      grass.update(x, 0, { maxCells: 6 });
      plants.update(x, 0, { maxCells: 6 });
      assert.equal(ladder.covers(x, 0) && ladder.covers(x + 100, 40) && canopy.covers(x, 0) && canopy.covers(x + 100, 40), true, `ground and far forest at ${x}`);
      await new Promise((r) => setTimeout(r, 4));
    }
  };
  await Promise.all(threads.map((t) => once(t, "online")));
  await walk(0, 200);
  for (let i = 0; i < 500 && !(canopy.verticesOffThread && plants.madeOffThread && grass.generatedOffThread); i++) { await walk(198, 200); }
  assert.ok(canopy.verticesOffThread > 0 && plants.madeOffThread > 0 && grass.generatedOffThread > 0, "the workers did the work while they lived");
  assert.equal(pool.workersAlive, 2);
  ladder.update(260, 0, { maxVertices: 10 }); grass.update(260, 0, { maxCells: 6 }); plants.update(260, 0, { maxCells: 6 });
  pool.terminate();
  await walk(260, 460);
  for (let i = 0; i < 60; i++) { ladder.update(460, 0, { maxVertices: 4000 }); grass.update(460, 0, { maxCells: 6 }); plants.update(460, 0, { maxCells: 6 }); }
  const s = plants.stats();
  assert.deepEqual([s.coverage, s.queued, grass.coverage(460, 0, 40)], [1, 0, 1]);
});

test("a worker that does not have the game's module loses its jobs to the page, not the plants", async () => {
  const threads: Worker[] = [], pool = new GenerationPool({ size: 1, spawn: spawner(threads, "{}") });
  const plants = new PlantField({ forest, height: S.height, cellSize: 32, radius: 64, perCell, sites: S.trees!, species: S.species, builder: pool.plantBuilder(surface, { forest, cellSize: 32, perCell }) });
  try {
    for (let i = 0; i < 1500 && plants.update(0, 0, { maxCells: 6 }).coverage < 1; i++) { pool.tick(); await new Promise((r) => setTimeout(r, 2)); }
    assert.equal(plants.stats().coverage, 1);
    assert.equal(plants.madeOffThread, 0);
  } finally {
    pool.terminate();
  }
  assert.throws(() => surfaceFor({ game: "unknown" }), /not registered/);
  assert.throws(() => registerSurface("broken", {} as never), /no height\(\)/);
  assert.throws(() => generatePlants(0, 0, { forest, height: () => 0, cellSize: 32, perCell, sites: () => [{ kind: "palm", x: 0, z: 0, scale: 5 }] }), /Unknown plant kind "palm"/);
});

test("digs and exclusions reach cells a worker made, the same as cells made here", async () => {
  const dug = (x: number, z: number) => S.height(x, z) - (Math.hypot(x - 10, z - 10) < 45 ? 2 : 0), exclude = (x: number) => x > 40;
  const spec = { seed: 7 }, base = surfaceFor(spec), many = { trees: 18, bushes: 8, ferns: 20 };
  const options = { forest: { seed: 7 }, height: base.height, ground: (x: number, z: number) => dug(x, z) - S.height(x, z) + base.height(x, z), exclude, radius: 64, cellSize: 32, perCell: many };
  const here = new PlantField(options);
  here.update(0, 0, {});
  const done: any[] = [];
  const there = new PlantField({ ...options, builder: { healthy: true, failed: () => [], collect: () => done.splice(0), request: (cx, cz) => void done.push(runJob({ kind: "plants", id: 1, surface: spec, cx, cz, cellSize: 32, forest: { seed: 7 }, perCell: many }).result) } });
  there.update(0, 0, {}); there.update(0, 0, {});
  assert.equal(there.madeOffThread, here.cells.size);
  assert.ok([...here.cells.values()].some((c) => c.count > 0));
  for (const [key, c] of here.cells) {
    const p = there.cells.get(key)!.plants;
    assert.equal(p.length, c.plants.length, key);
    // The dug ground is asked at the worker's 32-bit position: heights agree to a hundredth of a millimetre.
    for (let i = 0; i < p.length; i++) assert.ok(i % PLANT_STRIDE === 2 ? Math.abs(p[i]! - c.plants[i]!) < 1e-4 : p[i] === c.plants[i], `${key} ${i}: ${p[i]} for ${c.plants[i]}`);
  }
  assert.ok(here.skipped.edited > 0 && here.skipped.excluded > 0);
});
