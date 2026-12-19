/**
 * Browser benchmark harness. Runs the showcase route in Chromium through Playwright and
 * writes what it measured to benchmarks/browser/<label>.json.
 *
 *   npm run bench:browser -- --label webgl2-main [--backend webgl2] [--exec main|workers]
 *        [--ctl adaptive|rule|static] [--throttle] [--budget tight|medium|loose]
 *        [--viewport 1280x720] [--headed] [--raw]
 *
 * Reported per run: FPS, P50/P95/P99 frame time, frames over 50 ms (stalls), main-thread
 * streaming time per side, ground coverage measured from rendered pixels per side, near-grass
 * coverage, grass fill time after each stop, and the intelligence overhead per frame.
 *
 * The tour is stepped at a fixed 1/60 s per frame, so every run covers the identical route
 * whatever the frame rate. Frame times are the real intervals between animation frames.
 * The JSON records the browser, GPU string and CPU, because a number without its machine
 * is not evidence. Needs `npm run build:browser` first.
 */
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve, dirname, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import os from "node:os";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

export interface BenchOptions {
  label: string;
  backend: string;
  exec: string;
  ctl: string;
  /** off | on (slow device all route) | mid (device slows from the Fly phase on) */
  throttle: string;
  budget: string;
  viewport: [number, number];
  headed: boolean;
  raw: boolean;
  timeoutMs: number;
  /** full (default) or short: every phase at 40% length, for the CI performance gate. */
  route: string;
  /** Page to load, relative to the repository (default dist/showcase.html). */
  page: string;
  /** Directory for the result JSON (default benchmarks/browser). */
  out: string;
}

export function parseArgs(argv: string[]): BenchOptions {
  const get = (name: string, fallback: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1]! : fallback;
  };
  const [w, h] = get("viewport", "1280x720").split("x").map(Number);
  const o: BenchOptions = {
    label: get("label", ""),
    backend: get("backend", "webgl2"),
    exec: get("exec", "main"),
    ctl: get("ctl", "adaptive"),
    throttle: argv.includes("--throttle") ? (argv[argv.indexOf("--throttle") + 1] === "mid" ? "mid" : "on") : "off",
    budget: get("budget", "tight"),
    viewport: [w || 1280, h || 720],
    headed: argv.includes("--headed"),
    raw: argv.includes("--raw"),
    timeoutMs: Number(get("timeout", "900000")),
    route: get("route", "full"),
    page: get("page", "dist/showcase.html"),
    out: get("out", "benchmarks/browser"),
  };
  if (!o.label) o.label = [o.backend, o.exec, o.ctl, o.budget, o.throttle !== "off" ? `throttle-${o.throttle}` : ""].filter(Boolean).join("-");
  return o;
}

// ---------- statistics ----------
export function quantile(sorted: readonly number[], q: number): number {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i]!;
}
const r3 = (v: number) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
export function describe(values: readonly number[]) {
  const s = [...values].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return { n: s.length, mean: r3(sum / (s.length || 1)), p50: r3(quantile(s, 0.5)), p95: r3(quantile(s, 0.95)), p99: r3(quantile(s, 0.99)), max: r3(s[s.length - 1] ?? NaN), min: r3(s[0] ?? NaN) };
}

/** Section 14: how well the grass controller kept detail inside its budget. */
export function controlSummary(raw: any) {
  const windows: [number, number, number, number][] = raw.rec.windows ?? [];
  if (!windows.length) return {};
  // Only windows with grass on screen say anything about the controller.
  const active = windows.filter((w) => w[3] > 0);
  const detail: number[] = raw.rec.detail ?? [];
  return {
    budgetMs: raw.grassBudgetMs,
    throttle: raw.throttleMode,
    windows: active.length,
    overrunShare: r3(active.filter((w) => w[2]).length / (active.length || 1)),
    costMs: describe(active.map((w) => w[1])),
    detail: r3(detail.reduce((a, b) => a + b, 0) / (detail.length || 1)),
    switches: windows.reduce((n, w, i) => n + (i && w[0] !== windows[i - 1]![0] ? 1 : 0), 0),
  };
}

export function summarize(raw: any) {
  const rec = raw.rec;
  const frames: number[] = rec.frameMs;
  const f = describe(frames);
  const meanFrame = frames.reduce((a, b) => a + b, 0) / (frames.length || 1);
  const over = (xs: number[], limit: number) => xs.filter((v) => v > limit).length;
  const learnSum = rec.learnerMs.reduce((a: number, b: number) => a + b, 0);
  const choiceTotal = Object.values(rec.choices as Record<string, number>).reduce((a, b) => a + b, 0) || 1;
  const coverage = (xs: number[]) => ({ ...describe(xs), holeSamples: xs.filter((v) => v < 0.995).length });
  return {
    frames: frames.length,
    fps: r3(1000 / meanFrame),
    frameMs: f,
    // From each frame's start to the end of its work on the main thread (the vsync cap hides this in frameMs).
    frameWorkMs: rec.workMs?.length ? describe(rec.workMs) : undefined,
    stallsOver50ms: over(frames, 50),
    framesOver16_67ms: over(frames, 16.67),
    framesOver25ms: over(frames, 25),
    mainThreadStreamingMs: {
      typical: { ...describe(rec.streamMsL), framesOver2ms: over(rec.streamMsL, 2) },
      origin: { ...describe(rec.streamMsR), framesOver2ms: over(rec.streamMsR, 2) },
      originBreakdown: rec.genMsR ? { generation: describe(rec.genMsR), workerMessages: describe(rec.handlerMsR) } : undefined,
      noiseFloor: rec.noiseMs ? { ...describe(rec.noiseMs), framesOver2ms: over(rec.noiseMs, 2) } : undefined,
    },
    groundCoverage: { typical: coverage(rec.groundL), origin: coverage(rec.groundR) },
    nearGrassCoverage: { typical: describe(rec.grassL), origin: describe(rec.grassR) },
    grassFillSecondsAfterStop: { typical: rec.fillL, origin: rec.fillR },
    blankSeconds: { ground: raw.groundBlankSeconds, grass: raw.grassBlankSeconds },
    intelligence: {
      controller: raw.controller ?? "adaptive",
      amortizedMsPerFrame: r3(learnSum / (frames.length || 1)),
      decisionMs: describe(rec.learnerMs.filter((v: number) => v > 0)),
      choiceShare: Object.fromEntries(Object.entries(rec.choices as Record<string, number>).map(([k, v]) => [k, r3(v / choiceTotal)])),
      ...controlSummary(raw),
    },
    workers: raw.workers,
    // JS heap sampled once a second (Chromium only; absent elsewhere).
    memory: rec.heapMB?.length ? { heapMB: describe(rec.heapMB), heapGrowthMB: r3(rec.heapMB[rec.heapMB.length - 1] - rec.heapMB[0]) } : undefined,
  };
}

// ---------- static server ----------
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
/** `isolated` sends the two headers that make a page cross-origin isolated (shared memory). */
export function serve(isolated = false): Promise<{ url: string; close: () => void }> {
  const server = createServer(async (req, res) => {
    const path = normalize(join(root, decodeURIComponent((req.url ?? "/").split("?")[0]!)));
    if (!path.startsWith(root)) {
      res.statusCode = 403;
      return res.end();
    }
    try {
      const body = await readFile(path);
      if (isolated) {
        res.setHeader("cross-origin-opener-policy", "same-origin");
        res.setHeader("cross-origin-embedder-policy", "require-corp");
      }
      res.setHeader("content-type", TYPES[extname(path)] ?? "application/octet-stream");
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  return new Promise((ok) =>
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as any).port;
      ok({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    }),
  );
}

export async function run(o: BenchOptions) {
  if (!existsSync(join(root, o.page))) throw new Error(`${o.page} is missing. Run npm run build:browser first.`);
  let chromium: any;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    throw new Error("Playwright is not available. Install it (npm i -D playwright && npx playwright install chromium) to run browser benchmarks.");
  }
  const { url, close } = await serve();
  const browser = await chromium.launch({
    headless: !o.headed,
    // Full Chromium, not the headless shell, which renders WebGL with SwiftShader. On macOS, ANGLE is pinned to Metal.
    channel: "chromium",
    args: ["--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--enable-precise-memory-info", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", ...(os.platform() === "darwin" ? ["--use-angle=metal"] : [])],
  });
  try {
    const page = await browser.newPage({ viewport: { width: o.viewport[0], height: o.viewport[1] } });
    const errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    page.on("console", (m: any) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 500));
    });
    const q = new URLSearchParams({ bench: "1", backend: o.backend, exec: o.exec, ctl: o.ctl, budget: o.budget });
    if (o.throttle !== "off") q.set("throttle", o.throttle === "mid" ? "mid" : "1");
    if (o.route !== "full") q.set("route", o.route);
    const started = Date.now();
    await page.goto(`${url}/${o.page}?${q}`);
    await page.waitForFunction(() => (window as any).__originBench, null, { timeout: o.timeoutMs, polling: 1000 });
    const raw = await page.evaluate(() => (window as any).__originBench);
    if (raw.error) throw new Error(`The showcase could not run: ${raw.error}`);
    const env = {
      browser: `Chromium ${browser.version()}`,
      headless: !o.headed,
      gpu: raw.renderer,
      softwareRendering: /swiftshader|llvmpipe|software/i.test(String(raw.renderer)),
      cpu: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      platform: `${os.platform()} ${os.release()}`,
      node: process.version,
      wallSeconds: Math.round((Date.now() - started) / 1000),
    };
    const result = {
      label: o.label,
      date: new Date().toISOString(),
      engine: raw.version,
      params: { page: o.page, route: raw.route ?? "full", requestedBackend: o.backend, backend: raw.backend, backendReason: raw.backendReason, exec: raw.exec ?? o.exec, controller: raw.controller ?? o.ctl, budget: raw.budget, throttle: raw.throttle, viewport: raw.viewport },
      env,
      summary: summarize(raw),
      consoleErrors: errors.filter((e) => !/GPU stall due to ReadPixels/.test(e)),
      ...(o.raw ? { raw: raw.rec } : {}),
    };
    const dir = resolve(root, o.out);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${o.label}.json`), JSON.stringify(result, null, 2) + "\n");
    return result;
  } finally {
    await browser.close();
    close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = parseArgs(process.argv.slice(2));
  const r = await run(o);
  const s = r.summary;
  console.log(`${r.label}: ${r.params.backend} (${r.env.gpu}), ${s.frames} frames`);
  console.log(`  FPS ${s.fps}  P95 ${s.frameMs.p95} ms  P99 ${s.frameMs.p99} ms  stalls>50ms ${s.stallsOver50ms}`);
  console.log(`  main-thread streaming P95/max  typical ${s.mainThreadStreamingMs.typical.p95}/${s.mainThreadStreamingMs.typical.max} ms  origin ${s.mainThreadStreamingMs.origin.p95}/${s.mainThreadStreamingMs.origin.max} ms`);
  console.log(`  ground coverage min  typical ${s.groundCoverage.typical.min}  origin ${s.groundCoverage.origin.min}`);
  console.log(`  intelligence ${s.intelligence.amortizedMsPerFrame} ms/frame amortized`);
  if (s.memory) console.log(`  JS heap peak ${s.memory.heapMB.max} MB, growth ${s.memory.heapGrowthMB} MB`);
  console.log(`  wrote ${o.out}/${r.label}.json`);
}
