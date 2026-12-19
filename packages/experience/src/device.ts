/**
 * Zero-settings first launch (spec 24.1, slice 41).
 *
 *  - deviceClass(): a coarse class from capability signals (form factor and performance
 *    tier). It never stores the GPU string, core count or screen size, only the class, so a
 *    profile cannot identify a player.
 *  - startingProfile(): the best known start for that class: the player's own saved level,
 *    then a signed collective prior when the player opted in, then built-in defaults.
 *  - Calibrator: hidden calibration that runs during loading screens. It warms up each
 *    detail level once (shader compilation), then measures a few synchronised probe frames
 *    per level and picks the richest level that fits the frame target with headroom.
 *    It never runs during gameplay frames.
 *
 * A detail ladder is the game's list of optional-detail levels, richest first. Level
 * changes never touch essential content (ground coverage, gameplay geometry).
 */
import { platform } from "../../core/src/platform.ts";
import { verifyText } from "../../intelligence/src/signing.ts";

export interface DeviceSignals {
  /** Unmasked renderer string, when the browser exposes it. Read, classified, discarded. */
  gpu?: string;
  cores?: number;
  memoryGB?: number;
  screen?: { width: number; height: number; dpr: number };
  touch?: boolean;
  /** null when there is no battery (desktop), true/false on battery devices. */
  charging?: boolean | null;
  batteryLevel?: number | null;
}

export type GpuTier = "software" | "low" | "mid" | "high";

export function gpuTier(gpu: string | undefined): GpuTier {
  const g = (gpu ?? "").toLowerCase();
  if (!g) return "mid";
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(g)) return "software";
  if (/rtx|radeon rx|radeon pro|apple m[1-9] (pro|max|ultra)|geforce gtx 1[06-9]|gtx 2|arc a7/.test(g)) return "high";
  if (/mali-[gt][0-7]\d\b|adreno \(tm\) [1-5]\d\d|powervr|intel\(r\) hd|gma|mali-4/.test(g)) return "low";
  return "mid";
}

export type FormFactor = "mobile" | "tablet" | "laptop" | "desktop";

export function formFactor(s: DeviceSignals): FormFactor {
  const shortSide = s.screen ? Math.min(s.screen.width, s.screen.height) : 1080;
  if (s.touch && shortSide < 600) return "mobile";
  if (s.touch) return "tablet";
  if (s.charging !== undefined && s.charging !== null) return "laptop";
  return "desktop";
}

/** Coarse performance tier from GPU, cores and memory together. */
export function performanceTier(s: DeviceSignals): GpuTier {
  const g = gpuTier(s.gpu);
  if (g === "software") return "software";
  const cores = s.cores ?? 4;
  const mem = s.memoryGB ?? 4;
  let score = g === "high" ? 2 : g === "mid" ? 1 : 0;
  if (cores >= 8 && mem >= 8) score += 0.5;
  if (cores <= 4 || mem <= 2) score -= 0.5;
  return score >= 2 ? "high" : score >= 1 ? "mid" : "low";
}

/** For example "laptop-mid". At most 16 classes, by design. */
export function deviceClass(s: DeviceSignals): string {
  return `${formFactor(s)}-${performanceTier(s)}`;
}

/** Read the signals the configured platform offers. Missing APIs simply leave a field empty. */
export async function readSignals(gl?: { getExtension(n: string): any; getParameter(p: number): any } | null): Promise<DeviceSignals> {
  const nav: any = platform().navigator ?? {};
  const scr = platform().screen;
  const out: DeviceSignals = {
    cores: nav.hardwareConcurrency,
    memoryGB: nav.deviceMemory,
    touch: (nav.maxTouchPoints ?? 0) > 0,
    screen: scr ? { width: scr.width, height: scr.height, dpr: scr.dpr } : undefined,
    charging: null,
    batteryLevel: null,
  };
  try {
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    if (ext) out.gpu = String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL));
  } catch {
    // Not exposed: the tier falls back to "mid".
  }
  try {
    if (nav.getBattery) {
      const b = await nav.getBattery();
      // A desktop reports charging with a full battery forever; treat that as no battery.
      const noBattery = b.charging && b.level === 1 && b.chargingTime === 0 && b.dischargingTime === Infinity;
      out.charging = noBattery ? null : !!b.charging;
      out.batteryLevel = noBattery ? null : b.level;
    }
  } catch {
    // No Battery API.
  }
  return out;
}

/** Built-in default start for a tier on a ladder of `length` levels (0 = richest). */
export function defaultLevel(tier: GpuTier, length: number): number {
  const at = { high: 0, mid: 0.34, low: 0.67, software: 1 }[tier];
  return Math.min(length - 1, Math.round(at * (length - 1)));
}

export interface SignedPrior {
  deviceClass: string;
  level: number;
  version: number;
  signature: string;
}

export const priorBody = (p: Omit<SignedPrior, "signature">) => `prior|${p.deviceClass}|${p.level}|${p.version}`;

export interface StartProfile {
  deviceClass: string;
  level: number;
  source: "own" | "collective" | "defaults";
  reason: string;
}

/**
 * The best known start: own saved level, then an opted-in signed collective prior, then
 * defaults. Every refusal is explained; a bad source falls through to the next one.
 */
export async function startingProfile(
  cls: string,
  length: number,
  sources: {
    own?: number | null;
    collective?: { optIn: boolean; prior: SignedPrior | null; publisherKey: string } | null;
  } = {},
): Promise<StartProfile> {
  const notes: string[] = [];
  const valid = (l: unknown): l is number => typeof l === "number" && Number.isInteger(l) && l >= 0 && l < length;
  if (sources.own !== undefined && sources.own !== null) {
    if (valid(sources.own)) return { deviceClass: cls, level: sources.own, source: "own", reason: `Your saved setting for ${cls}.` };
    notes.push("Saved setting was out of range.");
  }
  const c = sources.collective;
  if (c?.optIn && c.prior) {
    const p = c.prior;
    if (p.deviceClass !== cls) notes.push(`Collective prior is for ${p.deviceClass}.`);
    else if (!valid(p.level)) notes.push("Collective prior was out of range.");
    else if (!(await verifyText(priorBody(p), p.signature, c.publisherKey))) notes.push("Collective prior signature does not verify.");
    else return { deviceClass: cls, level: p.level, source: "collective", reason: `Signed collective prior v${p.version} for ${cls}.` };
  } else if (c && !c.optIn) notes.push("Collective priors are off (not opted in).");
  const tier = cls.split("-")[1] as GpuTier;
  const level = defaultLevel(tier in { high: 1, mid: 1, low: 1, software: 1 } ? tier : "mid", length);
  return { deviceClass: cls, level, source: "defaults", reason: [`Built-in default for ${cls}.`, ...notes].join(" ") };
}

export interface CalibrationOptions {
  /** Ladder length (levels richest first). */
  length: number;
  start: number;
  /** Frame target in ms (16.7 for 60 FPS). */
  targetMs: number;
  /** Fraction of the target a level may use. */
  headroom?: number;
  /** Measured frames per probe view per level (after one warm-up frame). */
  frames?: number;
  /** Probe views. Each renders one synchronised frame at a level and returns its cost in ms. */
  probes: ((level: number) => number)[];
}

export interface CalibrationResult {
  level: number;
  costs: (number | null)[];
  frames: number;
  reason: string;
}

/**
 * Runs one probe frame per step() so a loading screen can call it between its own frames.
 * Starts at the profile's level, then walks richer while the level fits and poorer while it
 * does not. Cost per level is the worst probe view's median.
 */
export class Calibrator {
  readonly options: Required<CalibrationOptions>;
  readonly costs: (number | null)[];
  private level: number;
  private samples: number[][] = [];
  private view = 0;
  private warm = new Set<number>();
  private direction: -1 | 0 | 1 = 0;
  private best: number | null = null;
  frames = 0;
  done = false;

  constructor(options: CalibrationOptions) {
    this.options = { headroom: 0.8, frames: 3, ...options };
    this.costs = new Array(options.length).fill(null);
    this.level = Math.max(0, Math.min(options.length - 1, options.start));
  }

  private fits(cost: number): boolean {
    return cost <= this.options.targetMs * this.options.headroom;
  }

  /** One probe frame. Returns true when calibration is finished. */
  step(): boolean {
    if (this.done) return true;
    const { probes, frames, length } = this.options;
    const probe = probes[this.view]!;
    const key = this.level * 100 + this.view;
    this.frames++;
    if (!this.warm.has(key)) {
      // First frame at a level and view compiles shaders and uploads buffers: not measured.
      probe(this.level);
      this.warm.add(key);
      return false;
    }
    const ms = probe(this.level);
    (this.samples[this.view] ??= []).push(ms);
    if (this.samples[this.view]!.length < frames) return false;
    this.view++;
    if (this.view < probes.length) return false;
    // Level measured: worst view's median.
    const cost = Math.max(...this.samples.map((s) => [...s].sort((a, b) => a - b)[Math.floor(s.length / 2)]!));
    this.costs[this.level] = cost;
    this.samples = [];
    this.view = 0;
    const ok = this.fits(cost);
    if (this.direction === 0) this.direction = ok ? -1 : 1;
    if (ok) this.best = this.best === null ? this.level : Math.min(this.best, this.level);
    const next = this.level + this.direction;
    const stop = this.direction === -1 ? !ok || next < 0 : ok || next >= length;
    if (stop) {
      this.done = true;
      return true;
    }
    this.level = next;
    return false;
  }

  result(): CalibrationResult {
    const last = this.options.length - 1;
    const level = this.best ?? last;
    const c = this.costs[level];
    const reason =
      this.best === null
        ? `No level fit ${(this.options.targetMs * this.options.headroom).toFixed(1)} ms; starting at the lightest.`
        : `Level ${level + 1} of ${this.options.length} measured ${c!.toFixed(1)} ms, within ${(this.options.targetMs * this.options.headroom).toFixed(1)} ms.`;
    return { level, costs: this.costs.slice(), frames: this.frames, reason };
  }
}
