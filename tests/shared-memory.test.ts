/** Results in shared memory, and the transfers they fall back to (slice 49, spec section 25.2). */
import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { installWorker, runJob, shareResult } from "../packages/workers/src/jobs.ts";
import { GenerationPool, type PoolOptions, type WorkerLike } from "../packages/workers/src/pool.ts";

const VOXEL = { kind: "voxel" as const, spec: { seed: 7 }, level: 0, cx: 1, cy: 0, cz: -2, cells: 16, voxel: 1, version: 0, edits: [] };
const JOBS = [VOXEL, { kind: "ladder" as const, surface: { seed: 7 }, level: 2, cx: 64, cz: -32, gridCells: 16, spacing: 8 }];
const strip = ({ id: _, ms: __, ...r }: any) => r;

/** Real threads running the engine's own worker code. */
async function answers(options: PoolOptions) {
  const threads: Worker[] = [];
  const code = `import { parentPort } from "node:worker_threads";
    import { installWorker } from ${JSON.stringify(new URL("../packages/workers/src/jobs.ts", import.meta.url).href)};
    const scope = { postMessage: (m, t) => parentPort.postMessage(m, t) };
    Object.defineProperty(scope, "onmessage", { set(fn) { parentPort.on("message", (data) => fn({ data })); } });
    installWorker(scope);`;
  const pool = new GenerationPool({ size: 2, timeoutMs: 20000, ...options, spawn: () => {
    const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { execArgv: ["--experimental-strip-types", "--no-warnings", "--import", new URL("./setup/platform.ts", import.meta.url).href] });
    threads.push(w);
    const like: WorkerLike = { onmessage: null, onerror: null, postMessage: (m, t) => w.postMessage(m, t), terminate: () => void w.terminate() };
    w.on("message", (data) => like.onmessage?.({ data }));
    w.on("error", (e) => like.onerror?.(e));
    return like;
  } });
  try {
    for (const j of JOBS) pool.submit(j);
    const deadline = Date.now() + 20000; // timing: deadline
    while (pool.pending && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    return { pool, results: [...pool.take("voxel"), ...pool.take("ladder")] };
  } finally {
    pool.terminate();
    await Promise.all(threads.map((t) => t.terminate()));
  }
}

test("shared and transferred results from real threads are the same as a build on this one", async () => {
  const want = JOBS.map((j) => strip(runJob({ ...j, id: 0 }).result));
  for (const shared of [true, false]) {
    const { pool, results } = await answers({ shared });
    assert.deepEqual(results.map(strip), want);
    assert.equal(pool.stats.shared, shared ? 2 : 0);
    for (const r of results) assert.equal(r.positions.buffer instanceof SharedArrayBuffer, shared);
    if (shared) assert.equal((results[0] as any).indices.buffer, results[0]!.positions.buffer, "one block holds all of a result's arrays");
  }
});

test("a page that is not cross-origin isolated gets transfers, whatever was asked", () => {
  const g = globalThis as any, had = Object.getOwnPropertyDescriptor(g, "crossOriginIsolated");
  Object.defineProperty(g, "crossOriginIsolated", { value: false, configurable: true });
  try {
    const sent: any[] = [];
    const pool = new GenerationPool({ size: 1, shared: true, spawn: () => ({ onmessage: null, onerror: null, postMessage: (m) => sent.push(m), terminate() {} }) });
    assert.equal(pool.shared, false);
    pool.submit(VOXEL);
    assert.equal("shared" in sent[0], false);
  } finally {
    if (had) Object.defineProperty(g, "crossOriginIsolated", had); else delete g.crossOriginIsolated;
  }
});

test("a worker with no shared memory, or no room for more, transfers the result instead", () => {
  const g = globalThis as any, real = g.SharedArrayBuffer;
  const { result } = runJob({ ...VOXEL, id: 3 });
  for (const broken of [undefined, class { constructor() { throw new RangeError("out of memory"); } }]) {
    g.SharedArrayBuffer = broken;
    try {
      assert.equal(shareResult(result), null);
      let got: any[] = [];
      const scope: any = { postMessage: (m: any, t: any[]) => { got = [m, t]; } };
      installWorker(scope);
      scope.onmessage({ data: { ...VOXEL, id: 3, shared: true } });
      assert.equal(got[1].length, 5, "five buffers handed over");
      assert.deepEqual(strip(got[0]), strip(result));
    } finally { g.SharedArrayBuffer = real; }
  }
});
