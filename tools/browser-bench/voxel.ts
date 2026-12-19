/**
 * Voxel and zero-settings benchmark (slices 36, 41–44). Drives dist/voxel.html in
 * Chromium twice in one browser profile: visit 1 starts with no memory, visit 2 starts
 * from what visit 1 learned (signed zone memory in localStorage, key in IndexedDB).
 * Writes benchmarks/browser/<label>.json.
 *
 *   npm run bench:voxel -- [--label voxel-workers] [--exec workers|main] [--warm] [--backend webgl2] [--visits 2] [--weather cold] [--cache off]
 */
import { mkdir, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { describe, quantile, serve } from "./main.ts";
import { perceptualScore } from "../../packages/experience/src/perceptual.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const PHASES_V1 = ["Walk", "Dig", "Gallop", "Teleport", "Combat", "Fly", "Land", "Menu"];
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface VoxelBenchOptions {
  label: string;
  exec: "workers" | "main";
  backend: string;
  warm: boolean;
  /** The link the Together phase starts on (slice 20). */
  net: "good" | "bad";
  /** Which lap of the two-lap weather cycle the visits play: thunderstorm and fog, or hail and snow. */
  weather: "warm" | "cold";
  visits: number;
  /** "off" leaves the world cache out, so every visit builds everything (slice 49). */
  cache: "on" | "off";
  idle: "on" | "off";
  shared: "on" | "off";
  viewport: [number, number];
  timeoutMs: number;
}

export function parseVoxelArgs(argv: string[]): VoxelBenchOptions {
  const get = (k: string, d: string) => {
    const i = argv.indexOf(`--${k}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1]!.startsWith("--") ? argv[i + 1]! : d;
  };
  const exec = get("exec", "workers") === "main" ? "main" : "workers";
  const warm = argv.includes("--warm");
  return {
    exec,
    warm,
    net: get("net", "good") === "bad" ? "bad" : "good",
    weather: get("weather", "warm") === "cold" ? "cold" : "warm",
    backend: get("backend", "webgl2"),
    cache: get("cache", "on") === "off" ? "off" : "on",
    idle: get("idle", "on") === "off" ? "off" : "on",
    shared: get("shared", "off") === "on" ? "on" : "off",
    visits: Math.max(1, Number(get("visits", "2"))),
    label: get("label", `voxel-${exec}${warm ? "-warm" : ""}`),
    viewport: [1280, 720],
    timeoutMs: Number(get("timeout", "900000")),
  };
}

/** Summary of one visit's raw record. Every level in the output is 1-based (L1 is the richest). */
/**
 * Slice 47 vegetation: the share of the view that is forest, per distance band, summed over the
 * tour's samples by phase, for Origin (models and canopy) and the baseline (models to 180 m).
 */
function summarizePlants(p: any) {
  if (!p) return null;
  const bands: number[] = p.bands;
  const byPhase: Record<string, { o: number[][]; l: number[][] }> = {};
  for (const s of p.tour ?? []) {
    const e = (byPhase[s.phase] ??= { o: bands.slice(1).map(() => [0, 0]), l: bands.slice(1).map(() => [0, 0]) });
    s.o.forEach(([n, v]: number[], i: number) => { e.o[i]![0]! += n!; e.o[i]![1]! += v!; });
    s.l.forEach(([n, v]: number[], i: number) => { e.l[i]![0]! += n!; e.l[i]![1]! += v!; });
  }
  const share = (a: number[][]) => a.map(([n, v]) => (n ? +(v! / n!).toFixed(3) : null));
  const sm = [...(p.streamMs ?? [])].sort((a: number, b: number) => a - b);
  return {
    ...p, tour: undefined, samples: (p.tour ?? []).length,
    streamMs: sm.length ? { p50: quantile(sm, 0.5), p95: quantile(sm, 0.95), max: sm[sm.length - 1] } : null,
    tourShares: Object.fromEntries(Object.entries(byPhase).map(([k, v]) => [k, { origin: share(v.o), baseline: share(v.l) }])),
  };
}

/** Slice 47: the shadow sweep as measured, and GPU time per shadow level during the tour. */
function summarizeFx(fx: any) {
  const q = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    return s.length ? { n: s.length, p50: quantile(s, 0.5), p95: quantile(s, 0.95), p99: quantile(s, 0.99), max: s[s.length - 1] } : null;
  };
  const byLevel: Record<string, number[]> = {};
  const byPost: Record<string, number[]> = {};
  const byWater: Record<string, number[]> = {};
  for (const [level, ms, post, water] of fx.gpu.origin as [number, number, number?, number?][]) {
    (byLevel[`level${level}`] ??= []).push(ms);
    if (post !== undefined) (byPost[`level${post}`] ??= []).push(ms);
    if (water !== undefined) (byWater[`level${water}`] ??= []).push(ms);
  }
  return {
    mode: fx.mode, reason: fx.reason, gpuTimer: fx.gpuTimer, disjoint: fx.disjoint, dropped: fx.dropped,
    sweep: fx.sweep,
    tourGpuMs: {
      baseline: q(fx.gpu.baseline),
      originByShadowLevel: Object.fromEntries(Object.entries(byLevel).map(([k, v]) => [k, q(v)])),
      originByPostLevel: Object.fromEntries(Object.entries(byPost).map(([k, v]) => [k, q(v)])),
      originByWaterLevel: Object.fromEntries(Object.entries(byWater).map(([k, v]) => [k, q(v)])),
    },
    post: fx.post ?? null,
    water: fx.water ?? null,
    plants: summarizePlants(fx.plants),
    weather: fx.weather ?? null,
    characters: fx.characters ? { ...fx.characters, msOrigin: describe(fx.characters.msOrigin), msBaseline: describe(fx.characters.msBaseline), tour: undefined, byPhase: charactersByPhase(fx.characters.tour) } : null,
    lights: fx.lights ? { ...fx.lights, msOrigin: describe(fx.lights.msOrigin), msBaseline: describe(fx.lights.msBaseline), tour: undefined, byPhase: lightsByPhase(fx.lights.tour) } : null,
    materials: fx.materials ? { ...fx.materials, msFrame: describe(fx.materials.msFrame) } : null,
    particles: fx.particles ? { ...fx.particles, msEvents: describe(fx.particles.msEvents), msOrigin: describe(fx.particles.msOrigin), msBaseline: describe(fx.particles.msBaseline), tour: undefined, byPhase: particlesByPhase(fx.particles.tour) } : null,
    warm: fx.warm ?? null, resetFrameMs: fx.resetFrameMs, audioStartMs: fx.audioStartMs, rebuilt: fx.rebuilt, unadoptedMax: fx.unadoptedMax, changes: fx.changes, now: fx.now, sky: fx.sky,
  };
}

export function summarizeVisit(raw: any) {
  const rec = raw.rec;
  const PHASES: string[] = raw.phases ?? PHASES_V1;
  const frames: number[] = rec.frameMs;
  const sorted = [...frames].sort((a, b) => a - b);
  const over = (a: number[], v: number) => a.filter((x) => x > v).length;
  const cov = (pairs: [number, number][]) => {
    const v = pairs.map((p) => p[1]);
    const byPhase: Record<string, number> = {};
    for (const [f, c] of pairs) {
      const name = PHASES[rec.phase[f] ?? 0]!;
      byPhase[name] = Math.min(byPhase[name] ?? 1, c);
    }
    return { ...describe(v), mean: r3(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length)), shareAtLeast995: r3(v.filter((x) => x >= 0.995).length / Math.max(1, v.length)), minByPhase: byPhase };
  };
  // 24.1: first interactive minute. A tuning stall is a frame over 50 ms within two frames
  // of a detail change.
  const minute = Math.min(frames.length, 3600);
  const changeFrames = new Set<number>();
  for (let i = 1; i < rec.level.length; i++) if (rec.level[i] !== rec.level[i - 1]) changeFrames.add(i);
  let tuningStalls = 0;
  for (let i = 0; i < minute; i++) if (frames[i]! > 50 && (changeFrames.has(i) || changeFrames.has(i - 1) || changeFrames.has(i - 2))) tuningStalls++;
  const byLevel: Record<string, number[]> = {};
  rec.level.forEach((l: number, i: number) => (byLevel[l] ??= []).push(rec.workMs[i]));
  const levelCost = Object.fromEntries(Object.entries(byLevel).map(([l, v]) => [`level${+l + 1}`, { frames: v.length, workMsP50: r3(quantile([...v].sort((a, b) => a - b), 0.5)) }]));
  const lastLevels = rec.level.slice(-600);
  const settled = [...lastLevels].sort((a: number, b: number) => a - b)[Math.floor(lastLevels.length / 2)];
  const changes: any[] = raw.changes;
  const maskedBy: Record<string, number> = {};
  for (const c of changes) maskedBy[c.maskedBy] = (maskedBy[c.maskedBy] ?? 0) + 1;
  const p95 = quantile(sorted, 0.95), p99 = quantile(sorted, 0.99);
  const groundR = rec.groundR.map((p: [number, number]) => p[1]);
  const detail = rec.level.reduce((a: number, l: number) => a + (1 - l / 4), 0) / Math.max(1, rec.level.length);
  const zones = (rec.zones as any[]).map((z) => {
    const s = [...z.frames].sort((a: number, b: number) => a - b);
    return { zone: z.zone, remembered: z.remembered === null ? null : z.remembered + 1, level: z.level + 1, arrivalP99: s.length ? r3(quantile(s, 0.99)) : null, frames: s.length };
  });
  return {
    frames: frames.length,
    fps: r3(1000 / (frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length))),
    frameMs: describe(frames),
    stallsOver50ms: over(frames, 50),
    // Where each long frame fell, to tell a tuning or compile hitch from a streaming one.
    stallFrames: frames.flatMap((ms, i) => (ms > 50 ? [{ frame: i, ms: r3(ms), phase: PHASES[rec.phase[i] ?? 0], level: rec.level[i] }] : [])),
    mainThreadStreamingMs: {
      typical: { ...describe(rec.streamMsL), framesOver2ms: over(rec.streamMsL, 2) },
      origin: { ...describe(rec.streamMsR), framesOver2ms: over(rec.streamMsR, 2), workerMessages: describe(rec.handlerMs) },
    },
    groundCoverage: { typical: cov(rec.groundL), origin: cov(rec.groundR) },
    nearChunksMissing: {
      typical: { max: Math.max(0, ...rec.missingL), framesWithAny: rec.missingL.filter((v: number) => v > 0).length },
      origin: { max: Math.max(0, ...rec.missingR), framesWithAny: rec.missingR.filter((v: number) => v > 0).length },
    },
    edits: rec.edits.length,
    // Every origin-side sample under 0.99, with what was known when it was taken.
    groundDips: rec.dips ?? [],
    // Samples where an edit was in view, and those with any hole pixel within 2 m of one.
    // See-through: the hole pixel's ray crosses 1 m or more of solid ground after the expected hit.
    holesNearEdits: { samplesWithEditInView: rec.editSamples ?? 0, samplesWithHoles: (rec.editHoles ?? []).length, samplesSeeThrough: (rec.editHoles ?? []).filter((h: any) => h.seeThrough > 0).length, maxPixels: Math.max(0, ...(rec.editHoles ?? []).map((h: any) => h.pixels)), maxSeeThroughPixels: Math.max(0, ...(rec.editHoles ?? []).map((h: any) => h.seeThrough ?? 0)), editSwaps: raw.editSwaps ?? null, samples: rec.editHoles ?? [] },
    // Edit to render. visible: frames until no drawn origin chunk showed a pre-edit mesh;
    // all: until no chunk at any level waited on the edit. Each entry: [edit frame, frames, phase].
    // Each frame: frames since the oldest edit a drawn origin chunk does not show yet
    // (a steady stream of edits does not add up here, unlike editLag below).
    staleAgeFrames: (() => {
      const a: number[] = rec.staleAge ?? [];
      const on = a.filter((v) => v > 0);
      return { framesWithStale: on.length, ...describe(on.length ? on : [0]), over10: a.filter((v) => v > 10).length, over30: a.filter((v) => v > 30).length };
    })(),
    editLag: {
      visible: { ...describe((rec.editLagVisibleFrames ?? []).map((e: any[]) => e[1])), entries: rec.editLagVisibleFrames ?? [] },
      all: { ...describe((rec.editLagFrames ?? []).map((e: any[]) => e[1])), entries: rec.editLagFrames ?? [] },
    },
    // Slice 38: input mapping. The bench fires a fixed key pattern through the real DOM path;
    // input never drives the route, so the rest of the visit is unchanged.
    // Slice 38 save and load: the tour's edits saved to localStorage (a bench-only prefix,
    // cleared at the start of each visit) at every phase, each save loaded back and compared.
    save: raw.save ? (() => {
      const s: any[] = rec.saves ?? [];
      return { saves: s.length, failed: s.filter((x) => !x.ok).length, roundTripsMatching: s.filter((x) => x.same).length, saveMs: describe(s.map((x) => x.ms)), loadMs: describe(s.map((x) => x.loadMs)), maxBytes: Math.max(0, ...s.map((x) => x.bytes)), maxEdits: Math.max(0, ...s.map((x) => x.edits)), health: raw.save.health };
    })() : null,
    // Slice 38 entities: a herd of 120 on the voxel ground, logic at 30 Hz.
    entities: raw.entities ? { frameMs: describe(rec.entMs ?? []), ...raw.entities } : null,
    // Slice 38 spatial audio: herd calls, hooves and bells and the tour's digs, placed in the
    // world, 16 voices, voxel occlusion; plus an offline render checked from its samples.
    spatial: raw.spatial ? { frameMs: describe(rec.spaMs ?? []), ...raw.spatial } : null,
    slice47: raw.fx ? summarizeFx(raw.fx) : null,
    slice38: raw.input ? {
      sampleMs: describe(rec.inputMs ?? []),
      events: raw.input.events,
      latencyMsMax: r3(raw.input.maxLatencyMs),
      forcedReleases: raw.input.forcedReleases,
      dropped: raw.input.dropped,
      health: raw.input.health,
      // The UI layer: handling input and drawing the menu, every frame. The tour's Menu phase
      // opens the real menu, and the bench's W presses move focus through it.
      ui: raw.ui ? {
        frameMs: describe(rec.uiMs ?? []),
        menuFrameMs: describe(rec.uiMenuMs?.length ? rec.uiMenuMs : [0]),
        renders: raw.ui.renders,
        maxRenderMs: r3(raw.ui.maxRenderMs),
        steps: raw.ui.actions,
        errors: raw.ui.errors,
        hasView: raw.ui.hasView,
      } : null,
    } : null,
    slice41: {
      deviceClass: raw.deviceClass,
      start: { ...raw.calibration.start, level: raw.calibration.start.level + 1 },
      calibration: { level: raw.calibration.level + 1, costsMs: raw.calibration.costs.map((c: number | null) => (c === null ? null : r3(c))), probeFrames: raw.calibration.frames, loadMs: raw.calibration.loadMs, reason: raw.calibration.reason },
      firstMinute: { frames: minute, over50ms: over(frames.slice(0, minute), 50), tuningStalls },
      settledLevel: settled + 1,
      workMsByLevel: levelCost,
    },
    slice42: {
      changes: changes.length,
      maskedBy,
      quickReversals10s: raw.flips10s,
      perceptualScore: r3(perceptualScore({ p95, p99, targetMs: 16.7, coverage: groundR.length ? Math.min(...groundR) : 1, detail })),
    },
    slice43: {
      moments: raw.moments,
      teleports: (raw.teleports as any[]).map((t) => ({
        waitAfterCastMs: t.waitMs,
        readyAtMs: raw.gate.find((g: any) => g.id === t.e.id && g.phase === "ready")?.t - t.scheduledAt,
        // Every chunk of the destination built, at all levels, and who made them.
        completeAtMs: t.readyMs ?? null,
        built: t.built ?? null,
        castMs: t.e.at - t.scheduledAt,
        framesAfterArrival: t.after.length,
        over50msAfterArrival: t.after.filter((v: number) => v > 50).length,
        p99AfterArrival: t.after.length ? quantile([...t.after].sort((a: number, b: number) => a - b), 0.99) : null,
        nearChunksMissingAfterArrival: { typical: t.missingL, origin: t.missingR },
        // Main-thread build budget while the destination was prepared (the pacer's share).
        peakBudgetMs: t.peakBudgetMs ?? null,
        extraBudgetMs: t.extraBudgetMs ?? null,
      })),
      // Frames of the cast itself: a bigger build budget must still fit the frame.
      castFrameMs: (() => {
        const i = PHASES.indexOf("Teleport");
        const v = (rec.frameMs as number[]).filter((_, f) => rec.phase[f] === i).sort((a, b) => a - b);
        return v.length ? { n: v.length, p95: quantile(v, 0.95), p99: quantile(v, 0.99), max: v[v.length - 1], over20ms: v.filter((x) => x > 20).length } : null;
      })(),
      pace: raw.pace,
      gate: raw.gate,
    },
    slice44: {
      zonesVisited: zones,
      zonesLearned: Object.fromEntries(Object.entries(raw.zonesLearned as Record<string, { level: number }>).map(([k, v]) => [k, { ...v, level: v.level + 1 }])),
      memory: raw.memory,
      targetsMs: [...new Set(rec.targetMs)],
      warmFrames: rec.warmMs.filter((v: number) => v > 0).length,
      events: (raw.events as any[]).filter((e) => e.kind !== "remember"),
    },
    slice20: raw.net ? summarizeNet(raw, PHASES) : null,
    profile: raw.profile ?? null,
    idle: raw.idle ? { ...raw.idle, groundReady: readyByPhase(raw.rec.near ?? []) } : null,
    slice49: raw.cache ? { ...raw.cache, groundReadyMs: raw.calibration.residentMs, loadMs: raw.calibration.loadMs, surfaceWaitMs: raw.fx?.materials?.waitMs ?? null } : null,
    pool: raw.pool,
    streamingSpikesOver4ms: rec.spikes,
  };
}

/** Share of the ground wanted around the camera that was built, per phase, sampled every 6th frame. */
function readyByPhase(near: [string, number][]) {
  const by: Record<string, { samples: number; unfinished: number; mean: number; min: number }> = {};
  for (const [phase, r] of near) {
    const b = (by[phase] ??= { samples: 0, unfinished: 0, mean: 0, min: 1 });
    b.samples++; b.mean += r; b.min = Math.min(b.min, r);
    if (r < 1) b.unfinished++;
  }
  for (const b of Object.values(by)) b.mean = +(b.mean / b.samples).toFixed(4);
  return by;
}

/** Slice 20 in the showcase: the Together phase, per visit to it, and its frame cost next to Land. */
function summarizeNet(raw: any, phases: string[]) {
  const rec = raw.rec;
  const together = phases.indexOf("Together"), land = phases.indexOf("Land");
  const framesIn = (i: number) => rec.frameMs.filter((_: number, f: number) => rec.phase[f] === i);
  const covIn = (pairs: [number, number][], i: number) => {
    const v = pairs.filter(([f]) => rec.phase[f] === i).map((p) => p[1]);
    return v.length ? Math.min(...v) : null;
  };
  return {
    startLink: raw.net.mode,
    visits: raw.net.laps,
    frameMs: { together: describe(framesIn(together)), land: describe(framesIn(land)) },
    groundCoverageMin: { together: { typical: covIn(rec.groundL, together), origin: covIn(rec.groundR, together) } },
    /** Camera eye height above the unedited surface: below 0 the camera stands in a dug pit. */
    eyeAboveUneditedSurfaceM: rec.eyeAboveSurface?.length ? { min: Math.min(...rec.eyeAboveSurface.map((p: number[]) => p[1])), probes: rec.eyeAboveSurface.length } : null,
    decisions: raw.net.log,
  };
}

/** 24.4 acceptance: on a second visit, arrival P99 in a zone is no worse than visit 1's settled P99 there. */
export function compareVisits(first: ReturnType<typeof summarizeVisit>, second: ReturnType<typeof summarizeVisit>) {
  const learned = first.slice44.zonesLearned as Record<string, { p99: number; level: number }>;
  const rows = second.slice44.zonesVisited
    .filter((z) => z.zone !== "*" && learned[z.zone] && z.arrivalP99 !== null && z.frames >= 30)
    .map((z) => {
      const firstArrival = first.slice44.zonesVisited.find((f) => f.zone === z.zone);
      return {
        zone: z.zone,
        visit1ArrivalP99: firstArrival?.arrivalP99 ?? null,
        visit1SettledP99: r3(learned[z.zone]!.p99),
        visit2ArrivalP99: z.arrivalP99,
        visit2StartLevel: z.level,
        remembered: z.remembered,
        pass: z.arrivalP99! <= learned[z.zone]!.p99 * 1.001,
      };
    });
  return { zones: rows, passed: rows.filter((r) => r.pass).length, of: rows.length, startLevel: { visit1: first.slice41.start, visit2: second.slice41.start } };
}

/** Particles drawn and bytes uploaded (Origin, baseline), averaged over each phase of the tour. */
function particlesByPhase(rows: [string, number, number, number, number][]) {
  const by: Record<string, number[][]> = {};
  for (const [phase, ...v] of rows ?? []) (by[phase] ??= []).push(v);
  return Object.fromEntries(Object.entries(by).map(([p, v]) => {
    const mean = (i: number) => Math.round(v.reduce((n, r) => n + r[i]!, 0) / v.length);
    return [p, { origin: mean(0), baseline: mean(1), originBytes: mean(2), baselineBytes: mean(3) }];
  }));
}

/** Moving lights shown, shadows cast, crowded columns and bytes uploaded, averaged over each phase of the tour. */
function lightsByPhase(rows: [string, number, number, number, number][]) {
  const by: Record<string, number[][]> = {};
  for (const [phase, ...v] of rows ?? []) (by[phase] ??= []).push(v);
  return Object.fromEntries(Object.entries(by).map(([p, v]) => {
    const mean = (i: number) => +(v.reduce((n, r) => n + r[i]!, 0) / v.length).toFixed(1);
    return [p, { shown: mean(0), shadows: mean(1), crowded: mean(2), bytes: Math.round(mean(3)) }];
  }));
}

/** Characters drawn, detailed and posed (Origin, baseline), averaged over each phase of the tour. */
function charactersByPhase(rows: [string, number, number, number, number][]) {
  const by: Record<string, number[][]> = {};
  for (const [phase, ...v] of rows ?? []) (by[phase] ??= []).push(v);
  return Object.fromEntries(Object.entries(by).map(([p, v]) => {
    const mean = (i: number) => +(v.reduce((n, r) => n + r[i]!, 0) / v.length).toFixed(1);
    return [p, { drawn: mean(0), detailed: mean(1), posed: mean(2), baselinePosed: mean(3) }];
  }));
}

export async function runVoxel(o: VoxelBenchOptions) {
  if (!existsSync(join(root, "dist/voxel.html"))) throw new Error("dist/voxel.html is missing. Run npm run build:browser first.");
  const { chromium } = require("playwright");
  const { url, close } = await serve(o.shared === "on");
  const profile = join(os.tmpdir(), `origin-voxel-bench-${process.pid}`);
  await rm(profile, { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    viewport: { width: o.viewport[0], height: o.viewport[1] },
    // Full Chromium, not the headless shell, which renders WebGL with SwiftShader. On macOS, ANGLE is pinned to Metal.
    channel: "chromium",
    // Audio may start without a click, so spatial audio runs (and is measured) on a real context.
    args: ["--autoplay-policy=no-user-gesture-required", "--enable-unsafe-webgpu", "--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", ...(os.platform() === "darwin" ? ["--use-angle=metal"] : [])],
  });
  const visits: any[] = [];
  let browserVersion = "unknown";
  const errors: string[] = [];
  const started = Date.now();
  try {
    for (let v = 0; v < o.visits; v++) {
      const page = await context.newPage();
      page.on("pageerror", (e: Error) => errors.push(`visit ${v + 1}: ${e.message}`));
      // A failed request's console line does not say which resource it was: record that too.
      page.on("response", (r: any) => { if (r.status() >= 400) errors.push(`visit ${v + 1}: HTTP ${r.status()} ${new URL(r.url()).pathname}`); });
      page.on("console", (m: any) => {
        if (m.type() === "error" && !/GPU stall due to ReadPixels/.test(m.text())) errors.push(`visit ${v + 1}: ${m.text().slice(0, 300)}`);
      });
      const q = new URLSearchParams({ bench: "1", memory: "1", exec: o.exec, backend: o.backend });
      if (o.warm) q.set("warm", "1");
      if (o.cache === "off") q.set("cache", "off");
      if (o.idle === "off") q.set("idle", "off");
      if (o.shared === "on") q.set("shared", "on");
      if (o.net === "bad") q.set("net", "bad");
      if (o.weather === "cold") q.set("weather", "cold");
      await page.goto(`${url}/dist/voxel.html?${q}`);
      try {
        await page.waitForFunction(() => (window as any).__originBench, null, { timeout: o.timeoutMs, polling: 1000 });
      } catch (e) {
        throw new Error(`visit ${v + 1} did not finish: ${(e as Error).message}. Page errors: ${errors.join(" | ") || "none"}`);
      }
      const raw = await page.evaluate(() => (window as any).__originBench);
      if (raw.error) throw new Error(`The voxel showcase could not run: ${raw.error}`);
      if (v === 0) browserVersion = String((await (await context.newCDPSession(page)).send("Browser.getVersion")).product).split("/")[1] ?? "unknown";
      visits.push(raw);
      await page.close();
    }
  } finally {
    await context.close();
    close();
    await rm(profile, { recursive: true, force: true });
  }
  const summaries = visits.map(summarizeVisit);
  const first = visits[0];
  const result = {
    label: o.label,
    date: new Date().toISOString(),
    engine: first.version,
    params: { backend: first.backend, backendReason: first.backendReason, exec: first.exec, warm: o.warm, net: o.net, cache: o.cache, idle: o.idle, shared: o.shared, visits: o.visits, viewport: first.viewport },
    env: {
      browser: `Chromium ${browserVersion} (Playwright), headless`,
      gpu: first.renderer,
      softwareRendering: /swiftshader|llvmpipe|software/i.test(String(first.renderer)),
      cpu: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      platform: `${os.platform()} ${os.release()}`,
      node: process.version,
      wallSeconds: Math.round((Date.now() - started) / 1000),
    },
    visits: summaries,
    secondVisit: summaries.length > 1 ? compareVisits(summaries[0]!, summaries[1]!) : null,
    consoleErrors: errors,
  };
  await mkdir(join(root, "benchmarks/browser"), { recursive: true });
  await writeFile(join(root, `benchmarks/browser/${o.label}.json`), JSON.stringify(result, null, 2) + "\n");
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const o = parseVoxelArgs(process.argv.slice(2));
  const r = await runVoxel(o);
  for (const [i, s] of r.visits.entries()) {
    console.log(`visit ${i + 1}: ${s.frames} frames, FPS ${s.fps}, P95 ${s.frameMs.p95} P99 ${s.frameMs.p99}, stalls>50 ${s.stallsOver50ms}${s.stallFrames.length ? " " + JSON.stringify(s.stallFrames) : ""}`);
    console.log(`  ground min typical ${s.groundCoverage.typical.min} origin ${s.groundCoverage.origin.min}; near missing max typical ${s.nearChunksMissing.typical.max} origin ${s.nearChunksMissing.origin.max}`);
    const hn = s.holesNearEdits, st = hn.samples.filter((h: any) => h.seeThrough > 0);
    console.log(`  holes near edits: see-through in ${hn.samplesSeeThrough} of ${hn.samplesWithEditInView} samples (max ${hn.maxSeeThroughPixels} px)${st.length ? " " + JSON.stringify(st.slice(0, 6).map((h: any) => [h.phase, h.frame, h.seeThrough, h.coverage, h.sinceEditFrames])) : ""}; grazing only in ${hn.samplesWithHoles - hn.samplesSeeThrough} (max ${hn.maxPixels} px); edit swaps ${JSON.stringify(hn.editSwaps)}`);
    console.log(`  streaming P95/max typical ${s.mainThreadStreamingMs.typical.p95}/${s.mainThreadStreamingMs.typical.max} origin ${s.mainThreadStreamingMs.origin.p95}/${s.mainThreadStreamingMs.origin.max}`);
    if (s.slice38) console.log(`  input sample P95/max ${s.slice38.sampleMs.p95}/${s.slice38.sampleMs.max} ms over ${s.slice38.events} events, latency max ${s.slice38.latencyMsMax} ms, ${s.slice38.health.status}`);
    if (s.slice47) {
      const f = s.slice47;
      const sw = (f.sweep ?? []).map((x: any) => `${x.view}/${x.level}: gpu ${x.gpuMs?.p50 ?? "-"} ms, first ${x.firstFrameMs} ms, cov ${x.coverage}`).join("; ");
      const tl = Object.entries(f.tourGpuMs.originByShadowLevel).map(([k, v]: [string, any]) => `${k} ${v.n} frames p50/p95 ${v.p50}/${v.p95}`).join(", ");
      console.log(`  shadows ${f.mode}, timer ${f.gpuTimer}, unadopted max ${f.unadoptedMax}, changes ${f.changes.length}, reset frame ${f.resetFrameMs} ms, audio start ${f.audioStartMs} ms; sweep ${sw}`);
      console.log(`  tour gpu: baseline p50/p95 ${f.tourGpuMs.baseline?.p50}/${f.tourGpuMs.baseline?.p95} ms; origin ${tl}`);
      if (f.post) {
        const ps = (f.post.sweep ?? []).map((x: any) => `${x.view}/${x.level}: gpu ${x.gpuMs?.p50 ?? "-"} ms, first ${x.firstFrameMs} ms, cov ${x.coverage}, contrast ${x.contrastVsOff}`).join("; ");
        const pl = Object.entries(f.tourGpuMs.originByPostLevel).map(([k, v]: [string, any]) => `${k} ${v.n} frames p50/p95 ${v.p50}/${v.p95}`).join(", ");
        console.log(`  post ${f.post.mode} (hdr ${f.post.hdr}, ${f.post.compiled} programs): ${f.post.reason}; warm while loading ${JSON.stringify((f.warm ?? []).map((w: any) => w.ms))} ms`);
        console.log(`  post sweep ${ps}`);
        for (const r of f.post.aoCheck ?? []) console.log(`  ao check ${r.view}/${r.level}: flat ground darkened by at most ${r.flatWorst}/255 over ${r.flatMarked} of the view; foot of a box ${r.cornerDarkest}/255`);
        console.log(`  tour gpu by post level: ${pl}`);
      }
      if (f.characters) {
        const c = f.characters;
        console.log(`  characters ${c.mode}${c.reason ? ` (${c.reason})` : ""}: animate mean/P95/max origin ${c.msOrigin.mean}/${c.msOrigin.p95}/${c.msOrigin.max} ms, baseline ${c.msBaseline.mean}/${c.msBaseline.p95}/${c.msBaseline.max} ms; by phase ${JSON.stringify(c.byPhase)}`);
        if (c.models) console.log(`  character models: ${c.models.loaded} of ${c.models.of} in use, read in ${c.models.readMs} ms${c.models.reasons.length ? `; ${c.models.reasons.join(" ")}` : ""}`);
        for (const [what, sweep] of [["models", c.sweep], ["procedural", c.sweepRigs]] as const) for (const r of sweep?.rows ?? []) console.log(`  crowd sweep, ${what}, ${r.level}: gpu ${r.gpuMs?.p50 ?? "-"}/${r.gpuMs?.p95 ?? "-"} (none ${sweep.noneGpuMs?.p50 ?? "-"}/${sweep.noneGpuMs?.p95 ?? "-"}) ms, animate ${r.cpuMs?.p50}/${r.cpuMs?.p95} ms, posed ${r.posed} and ${r.baked} baked of ${r.drawn}, ${Math.round(r.bytes / 1024)} KB sent, ${r.draws} draws, ${r.triangles} triangles, pixels ${r.pixels}, first ${r.firstFrameMs} ms, cov ${r.coverage}`);
      }
      if (f.lights) {
        const c = f.lights;
        console.log(`  lights ${c.mode}${c.reason ? ` (${c.reason})` : ""}: ${c.materials} materials, frame mean/P95/max origin ${c.msOrigin.mean}/${c.msOrigin.p95}/${c.msOrigin.max} ms, baseline ${c.msBaseline.mean}/${c.msBaseline.p95}/${c.msBaseline.max} ms; ${JSON.stringify(c.stats)}; by phase ${JSON.stringify(c.byPhase)}`);
        for (const r of c.sweep?.rows ?? []) console.log(`  light sweep ${r.level}: gpu ${r.gpuMs?.p50 ?? "-"}/${r.gpuMs?.p95 ?? "-"} ms, frame ${r.cpuMs?.p50}/${r.cpuMs?.p95} ms, shown ${r.shown}, crowded ${r.crowded} of ${r.reaching}, brightened ${r.brightened}, darkened ${r.darkened}, in shadow ${r.shadowed}, gain ${r.meanGain}, first ${r.firstFrameMs} ms, cov ${r.coverage}`);
      }
      if (f.materials) {
        const c = f.materials;
        console.log(`  materials ${c.mode}${c.reason ? ` (${c.reason})` : ""}: ${c.texels} texels, ${(c.bytes / 1e6).toFixed(1)} MB, frame mean/P95/max ${c.msFrame.mean}/${c.msFrame.p95}/${c.msFrame.max} ms, frames without textures ${c.untexturedFrames}, waited ${c.waitMs} ms while loading; ${JSON.stringify(c.stats)}`);
        for (const r of c.sweep?.rows ?? []) console.log(`  material sweep ${r.view} ${r.level}: gpu ${r.gpuMs?.p50 ?? "-"}/${r.gpuMs?.p95 ?? "-"} ms, fine contrast ${r.fineContrast}, colour shift ${r.colourShift}, ${(r.bytes / 1e6).toFixed(1)} MB, made in ${r.bakeMs} ms, ready after ${r.readyMs} ms, first ${r.firstFrameMs} ms, cov ${r.coverage}`);
      }
      if (f.particles) {
        const c = f.particles;
        console.log(`  particles ${c.mode}${c.reason ? ` (${c.reason})` : ""}: events mean/P95/max ${c.msEvents.mean}/${c.msEvents.p95}/${c.msEvents.max} ms (both halves), frame origin ${c.msOrigin.mean}/${c.msOrigin.p95}/${c.msOrigin.max} ms, baseline ${c.msBaseline.mean}/${c.msBaseline.p95}/${c.msBaseline.max} ms; origin ${JSON.stringify(c.origin)}; by phase ${JSON.stringify(c.byPhase)}`);
        for (const r of c.sweep?.rows ?? []) console.log(`  particle sweep ${r.level}: gpu ${r.gpuMs?.p50 ?? "-"} (none ${c.sweep.noneGpuMs?.p50 ?? "-"}) ms, frame ${r.cpuMs?.mean}/${r.cpuMs?.p95} ms, alive ${r.alive}, ${r.bytesPerFrame} bytes a frame, pixels ${r.pixels}, target contrast ${r.targetContrast}, first ${r.firstFrameMs} ms, cov ${r.coverage}, ${JSON.stringify(r.stats)}`);
      }
      if (f.weather) {
        const w = f.weather;
        console.log(`  weather ${w.mode}${w.reason ? ` (${w.reason})` : ""}: frames ${JSON.stringify(w.frames)}; least readability ${w.minReadability}; origin ${JSON.stringify(w.stats)}`);
        if (w.floods) console.log(`  floods ${JSON.stringify(w.floods)}; underfoot ${JSON.stringify(w.underfoot)}`);
        for (const r of w.sweep?.rows ?? []) console.log(`  weather sweep ${r.kind}/${r.level}: gpu ${r.gpuMs?.p50 ?? "-"} p95 ${r.gpuMs?.p95 ?? "-"} ms, first ${r.firstFrameMs} ms, drops ${r.drops}+${r.splashes} flakes ${r.flakes} stones ${r.stones}, weather pixels ${r.rainPixels}, readable ${r.readable} (promised ${r.promised}), cov ${r.coverage}`);
      }
      if (f.plants) {
        const p = f.plants;
        console.log(`  plants: fill ${p.fillMs} ms, stream p50/p95/max ${p.streamMs?.p50}/${p.streamMs?.p95}/${p.streamMs?.max} ms; field ${JSON.stringify(p.field)}; origin instances ${JSON.stringify(p.origin.instances)} writes ${p.origin.writes}; baseline ${JSON.stringify(p.baseline.instances)}`);
        console.log(`  forest share by band ${JSON.stringify(p.bands)} on the tour (${p.samples} samples): ${Object.entries(p.tourShares).map(([k, v]: [string, any]) => `${k} O ${JSON.stringify(v.origin)} L ${JSON.stringify(v.baseline)}`).join("; ")}`);
        for (const r of p.sweep?.rows ?? []) console.log(`  plant sweep ${r.view}/${r.level}: gpu ${r.gpuMs?.p50 ?? "-"} ms, first ${r.firstFrameMs ?? "-"} ms, cov ${r.coverage ?? "-"}, instances ${JSON.stringify(r.instances)}, shares ${JSON.stringify(r.shares)}`);
      }
      if (f.water) {
        const w = f.water;
        const ws = (w.sweep?.rows ?? []).map((x: any) => `${x.view}/${x.level}: gpu ${x.gpuMs?.p50 ?? "-"} ms, first ${x.firstFrameMs} ms, cov ${x.coverage}, footprint ${x.footprint}`).join("; ");
        console.log(`  water ${w.mode} (${w.compiled} programs, built in ${w.buildMs} ms): ${w.bodies.map((b: any) => `${b.name} ${Math.round(b.area / 1e4)} ha`).join(", ")}; cascades ${JSON.stringify(w.cascades)}; notes ${JSON.stringify(w.notes)}; renders ${JSON.stringify(w.stats)}; frames under water ${w.wetFrames} ${JSON.stringify(w.wetPhases ?? {})}`);
        console.log(`  water sweep (shore x ${w.sweep?.shore}) ${ws}`);
        console.log(`  tour gpu by water level: ${Object.entries(f.tourGpuMs.originByWaterLevel).map(([k, v]: [string, any]) => `${k} ${v.n} frames p50/p95 ${v.p50}/${v.p95}`).join(", ")}`);
      }
    }
    if (s.spatial) console.log(`  spatial ${s.spatial.panning} on a ${s.spatial.context?.state ?? "missing"} context: frame mean/P95/max ${s.spatial.frameMs.mean}/${s.spatial.frameMs.p95}/${s.spatial.frameMs.max} ms, started ${s.spatial.started}, dropped ${s.spatial.droppedQuiet} too quiet and ${s.spatial.droppedOutranked} outranked, stolen ${s.spatial.stolen}, rays ${s.spatial.rays}, errors ${s.spatial.errors}, cap ${s.spatial.cap}, check ${s.spatial.check ? (s.spatial.check.ok ? "passed" : "FAILED") + " " + JSON.stringify(s.spatial.check) : "missing"}`);
    if (s.entities) console.log(`  entities ${s.entities.count} at tick ${s.entities.tick}: frame mean/P95/max ${s.entities.frameMs.mean}/${s.entities.frameMs.p95}/${s.entities.frameMs.max} ms, fell ${s.entities.herd.fell}, relocated ${s.entities.herd.relocated}, failures ${s.entities.systems.reduce((n: number, x: any) => n + x.failures, 0)}, round trip ${s.entities.roundTrip.same ? "identical" : "DIFFERENT"} (${s.entities.snapshotBytes} bytes)`);
    if (s.save) console.log(`  save ${s.save.saves} saves (${s.save.failed} failed, ${s.save.roundTripsMatching} round-trips match), save P95/max ${s.save.saveMs.p95}/${s.save.saveMs.max} ms, load max ${s.save.loadMs.max} ms, up to ${s.save.maxEdits} edits in ${s.save.maxBytes} bytes`);
    if (s.slice38?.ui) console.log(`  ui mean/P95/max ${s.slice38.ui.frameMs.mean}/${s.slice38.ui.frameMs.p95}/${s.slice38.ui.frameMs.max} ms, ${s.slice38.ui.renders} renders (max ${s.slice38.ui.maxRenderMs} ms), ${s.slice38.ui.steps} steps, ${s.slice38.ui.errors} errors`);
    console.log(`  start ${s.slice41.start.source} L${s.slice41.start.level}, calibrated L${s.slice41.calibration.level}, settled L${s.slice41.settledLevel}, changes ${s.slice42.changes} ${JSON.stringify(s.slice42.maskedBy)}`);
  }
  for (const [i, s] of r.visits.entries()) {
    if (s.idle) console.log(`  idle preparation ${s.idle.enabled ? "on" : "off"}: started ${s.idle.started}, finished ${s.idle.finished}, stopped ${s.idle.stopped}; samples with unfinished ground / all, least built: ${Object.entries(s.idle.groundReady).map(([k, b]: any) => `${k} ${b.unfinished}/${b.samples} ${b.min}`).join(", ")}`);
    const pr = s.profile;
    if (pr) console.log(`  profile over ${pr.frames} frames, ${r3(pr.total.mean)} ms a frame (profiling itself ${pr.overheadMs.toFixed(4)} ms): ${pr.rows.map((x: any) => `${x.system} ${r3(x.mean)}/${r3(x.p95)}`).join(", ")} (mean/P95 ms)`);
    const c = s.slice49;
    if (c) console.log(`  world cache ${c.state}${c.reason ? ` (${c.reason})` : ""}: ${c.atStart.entries} entries at start, ground ready ${c.groundReadyMs} ms, load ${c.loadMs} ms; chunks recalled ${c.ground.recalled}, workers ${c.ground.workers}, main ${c.ground.main}; stats ${JSON.stringify(c.stats)}; teleport ${JSON.stringify(s.slice43.teleports.map((t: any) => [t.readyAtMs, t.completeAtMs, t.built]))}`);
    const n = s.slice20?.visits?.at(-1);
    if (n) console.log(`visit ${i + 1} Together: sent ${n.visible.min}-${n.visible.max} of ${n.others}, RTT P95 ${n.rttMs.p95} ms, corrections ${n.corrections}, edits ${n.edits.committed} committed / ${n.edits.rendered} drawn, refused ${JSON.stringify(n.edits.rejected)}, reconnect ${JSON.stringify(n.reconnect)}, frame P95 ${s.slice20!.frameMs.together.p95} (Land ${s.slice20!.frameMs.land.p95})`);
  }
  if (r.secondVisit) console.log(`second visit: ${r.secondVisit.passed}/${r.secondVisit.of} zones arrive at or under visit 1's settled P99`);
  console.log(`wrote benchmarks/browser/${r.label}.json; console errors: ${r.consoleErrors.length}`);
}
