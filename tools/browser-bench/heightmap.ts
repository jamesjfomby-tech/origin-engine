/**
 * Height-map benchmark (slices 53 to 55). Drives examples/heightmap in Chromium: a small game with
 * its own renderer, drawn on its own (left) and after OriginHost.adopt() (right), over a fixed
 * route. Writes benchmarks/browser/<label>.json.
 *
 *   npm run bench:heightmap -- [--label heightmap] [--page dist/heightmap.html] [--query "workers=off&kill=1&break=water"]
 *   --shot file.png  saves the first view in place of measuring
 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { describe, serve } from "./main.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

const species = (all: Record<string, number>[]) => (all.length ? Object.fromEntries(Object.keys(all[0]!).map((k) => [k, +(all.reduce((n, s) => n + s[k]!, 0) / all.length).toFixed(5)])) : null);

export function summarizeHeightmap(raw: any) {
  const of = (frames: any[]) => {
    const gaps = frames.map((f) => f.gap).filter((g) => g !== null), pick = (k: string) => frames.map((f) => f[k]).filter((v) => v !== undefined && v !== null);
    const d = describe(gaps);
    return {
      frames: frames.length, fps: d.mean ? +(1000 / d.mean).toFixed(1) : null, frameMs: d, framesOver50ms: gaps.filter((g: number) => g > 50).length,
      /** Main-thread time for each half: what the page spends on updating and drawing it. */
      gameAloneMs: describe(pick("left")), withOriginMs: describe(pick("right")),
      /** OriginHost.frame() and the little the game still updates itself. */
      hostFrameMs: describe(pick("frame")),
      groundCoverage: { gameAlone: describe(pick("groundLeft")), withOrigin: describe(pick("groundRight")) },
      nearGrass: { gameAlone: describe(pick("grassLeft")), withOrigin: describe(pick("grassRight")) },
      /** The meadow's other plants within 30 m, and each species' share of the pixels that show a surface. */
      nearFlora: describe(pick("floraRight")), speciesShare: species(pick("species")),
      drawCalls: describe(pick("calls")), triangles: describe(pick("triangles")),
    };
  };
  const phases = [...new Set(raw.frames.map((f: any) => f.phase))] as string[];
  // Readiness: the first frame after a jump, and frames long enough to feel that made a shader program.
  const jumps = raw.frames.filter((f: any) => f.jumped).map((f: any) => ({ ground: f.groundRight, nearGrass: f.grassRight, withOriginMs: +f.right.toFixed(1), newPrograms: f.programs }));
  const compiles = { framesWithNewPrograms: raw.frames.filter((f: any) => f.programs > 0).length, over8ms: raw.frames.filter((f: any) => f.programs > 0 && f.work > 8).length };
  return { all: of(raw.frames), jumps, compiles, phases: Object.fromEntries(phases.map((p) => [p, of(raw.frames.filter((f: any) => f.phase === p))])) };
}

/** Null when the game has everything back as it was, otherwise what differs. */
export function leftBehind(before: Record<string, unknown>, after: Record<string, unknown>): string[] | null {
  const d = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  return d.length ? d.map((k) => `${k}: ${JSON.stringify(before[k])} became ${JSON.stringify(after[k])}`) : null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n: string, d = "") => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]!; };
  const label = arg("label", "heightmap"), pagePath = arg("page", "dist/heightmap.html"), shot = arg("shot");
  const { chromium } = require("playwright");
  const { url, close } = await serve();
  const browser = await chromium.launch({ channel: "chromium", args: ["--ignore-gpu-blocklist", "--enable-precise-memory-info", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", ...(os.platform() === "darwin" ? ["--use-angle=metal"] : [])] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } }), errors: string[] = [], requests: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message));
    page.on("console", (m: any) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text().slice(0, 600)); });
    page.on("request", (r: any) => { if (!r.url().startsWith(url) && !/^(blob|data):/.test(r.url())) requests.push(r.url()); });
    await page.goto(`${url}/${pagePath}?bench=1&${arg("query")}${shot ? "&shot=1" : ""}`);
    await page.waitForFunction(() => (window as any).__originBench, null, { timeout: 300000, polling: 500 });
    if (shot) await page.screenshot({ path: shot });
    const raw = await page.evaluate(() => (window as any).__originBench);
    if (raw.error) throw new Error(`The showcase could not run: ${raw.error}\n${errors.join("\n")}`);
    if (!shot) {
      const result = {
        label, date: new Date().toISOString(), page: pagePath, query: arg("query"), three: raw.three, viewport: raw.viewport,
        env: { browser: `Chromium ${browser.version()}`, headless: true, gpu: raw.gpu, cpu: os.cpus()[0]?.model, cores: os.cpus().length, platform: `${os.platform()} ${os.release()}`, node: process.version },
        adoptMs: raw.adoptMs, summary: summarizeHeightmap(raw), systems: raw.systems, forest: raw.forest, beach: raw.beach, sky: raw.sky, almanac: raw.almanac, towns: raw.towns, crowd: raw.crowd, crossing: raw.crossing, sounds: raw.sounds, levels: raw.levels, gates: raw.gates, host: raw.report, log: raw.log,
        leftBehindAfterDispose: leftBehind(raw.before, raw.after), networkRequests: requests,
        consoleMessages: [...new Set(errors.filter((e) => !/ReadPixels/.test(e)))],
      };
      await mkdir(join(root, "benchmarks/browser"), { recursive: true });
      await writeFile(join(root, `benchmarks/browser/${label}.json`), `${JSON.stringify(result, null, 2)}\n`);
      const s = result.summary.all;
      console.log(`${label}: ${s.fps} fps, frame P95 ${s.frameMs.p95} ms, over 50 ms ${s.framesOver50ms}; game alone P95 ${s.gameAloneMs.p95}/${s.gameAloneMs.max} ms, with Origin P95 ${s.withOriginMs.p95}/${s.withOriginMs.max} ms`);
      console.log(`  ground coverage min: alone ${s.groundCoverage.gameAlone.min}, with Origin ${s.groundCoverage.withOrigin.min}; near grass min ${s.nearGrass.gameAlone.min} / ${s.nearGrass.withOrigin.min}`);
      if (raw.beach) {
        const f = raw.beach.frames;
        console.log(`  beach: a wave on its way in ${f.filter((x: any) => x.crest > 0.1).length} of ${f.length} frames, runs up to ${Math.max(...f.map((x: any) => x.runUp))} m; height told against drawn: mean ${(f.reduce((a: number, x: any) => a + x.heightError.mean, 0) / f.length).toFixed(4)} m, worst ${Math.max(...f.map((x: any) => x.heightError.worst))} m; GPU ms ${JSON.stringify(raw.beach.gpuMs)}`);
      }
      if (raw.sky) console.log(`  sky: largest step between frames ${raw.sky.largestStep[0].levelsOf255} of 255 (median ${raw.sky.medianStep}), readability at least ${raw.sky.leastReadability}, rainbow ${raw.sky.brightestRainbow}; GPU ms ${JSON.stringify(raw.sky.gpuMs)}`);
      if (raw.almanac) console.log(`  moon: ground ${raw.almanac.nights.map((n: any) => `${n.phase}: ${n.groundBrightness}`).join(", ")}; year: largest step ${raw.almanac.year.largestStep[0].levelsOf255} of 255 (median ${raw.almanac.year.medianStep}); ${JSON.stringify(raw.almanac.year.seasons)}`);
      for (const [n, t] of Object.entries(raw.towns ?? {}) as any) console.log(`  look zone, ${n}: largest step ${t.largestStep.withLook} of 255 (${t.largestStep.without} without); inside ${JSON.stringify(t.inside.withLook)}, without ${JSON.stringify(t.inside.without)}`);
      if (raw.crowd) console.log(`  crowd: ${raw.crowd.animals} animals, ${Object.entries(raw.crowd.levels).map(([n, l]: any) => `${n} ${l.p50Ms}/${l.p95Ms} ms, ${l.draws} draws, GPU ${l.gpuMs} ms`).join("; ")}`);
      for (const [n, c] of Object.entries(raw.crossing ?? {}) as any) console.log(`  herd from left to right (${n}, ${c.panning}, ${c.hooves} hooves), left/right each half second: ${c.halfSeconds.map((h: any) => `${h.left}/${h.right}`).join(" ")}`);
      if (raw.forest) console.log(`  forest 320-2000 m ${(raw.forest.forestShare.from320To2000m * 100).toFixed(1)}% of surfaces; far against near: ${Object.entries(raw.forest.seasons).map(([n, v]: any) => `${n} light x${v.lightRatio}, hue ${v.hueDistance}`).join("; ")}`);
      for (const [n, v] of Object.entries(raw.systems) as any) console.log(`  ${n}: ${(v.pixelsChangedBySwitch * 100).toFixed(1)}% of pixels (noise ${(v.pixelsChangedByNothing * 100).toFixed(1)}%), on again ${v.onAgain}`);
      console.log(`  jumps ${JSON.stringify(result.summary.jumps)}; compiles ${JSON.stringify(result.summary.compiles)}; gates ${JSON.stringify(raw.gates)}; levels ${raw.levels.map((l: any) => `${l.name} ${l.changeMs} ms +${l.newPrograms}`).join(", ")}`);
      console.log(`  left behind: ${result.leftBehindAfterDispose ?? "nothing"}; network ${requests.length}; messages ${result.consoleMessages.join(" | ").slice(0, 1500) || "none"}`);
      for (const l of raw.log) if (!l.on) console.log("  off:", l.system, l.reason);
    }
  } finally {
    await browser.close();
    close();
  }
}
