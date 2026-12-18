/**
 * Weather on screen (slice 47): what the weather is at a moment, and what it does to the light.
 *
 *  - WeatherCycle is a pure function of time: fronts of rain, storm or fog with soft edges, in a
 *    repeating cycle. Everyone with the same clock sees the same weather, and wetness (surfaces
 *    soak while it rains and dry after) comes from the same clock, not from frames drawn.
 *  - weatherLook() turns that into light, fog and rain opacity, and holds the slice 14 promise:
 *    at combat range, light × what the fog lets through × what the rain lets through never falls
 *    under 0.5. When fog or rain would break it, the light is raised to pay for it.
 *  - overcast() puts the look on a SkyState, so every consumer of the sky (lights, fog, water,
 *    post-processing) follows the weather without knowing about it.
 *
 * Weather is presentation: it never touches movement, collision or the ground that is drawn.
 */
import type { SkyState, Weather } from "./index.ts";

export type WeatherKind = Weather | "fog";

export interface WeatherFront {
  kind: Exclude<WeatherKind, "clear">;
  /** Seconds into the cycle. */
  from: number;
  to: number;
  /** Seconds to build up and to fade, inside [from, to]. */
  fade: number;
}

export interface WeatherState {
  /** The strongest weather now ("clear" when nothing reaches a tenth). */
  kind: WeatherKind;
  /** All 0 to 1. */
  rain: number;
  storm: number;
  fog: number;
  cloud: number;
  /** How wet surfaces are: lags the rain both ways. */
  wet: number;
  /** Horizontal wind that slants the rain, m/s. */
  wind: [number, number];
  /** Lightning, 0 to 1: at most one short flash in any 3 seconds. */
  flash: number;
}

const FULL: Record<WeatherFront["kind"], { rain: number; storm: number; fog: number; cloud: number }> = {
  rain: { rain: 0.55, storm: 0, fog: 0.25, cloud: 0.75 },
  storm: { rain: 1, storm: 1, fog: 0.5, cloud: 1 },
  fog: { rain: 0, storm: 0, fog: 1, cloud: 0.5 },
};
/** Seconds for surfaces to soak (at full rain) and to dry. */
const SOAK = 5;
const DRY = 18;
/** One possible lightning strike per slot, in its first part, so two are always over 3 s apart. */
const STRIKE_SLOT = 7;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};
function hash(n: number, seed: number): number {
  let h = Math.imul(n | 0, 374761393) ^ Math.imul(seed | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** One kind of weather at full strength, soaked through: what a player's menu choice shows. */
export function steadyWeather(kind: WeatherKind, t = 0, seed = 7): WeatherState {
  const f = kind === "clear" ? { rain: 0, storm: 0, fog: 0, cloud: 0 } : FULL[kind];
  return { kind, ...f, wet: f.rain > 0 ? 1 : 0, wind: windAt(t, f.storm), flash: flashAt(t, f.storm, seed) };
}

function windAt(t: number, storm: number): [number, number] {
  const speed = 1.5 + 4.5 * storm;
  return [speed * (0.8 + 0.2 * Math.sin(t * 0.31)), speed * (0.35 + 0.15 * Math.sin(t * 0.23 + 1))];
}

/** Start of the strike in slot n, in seconds. */
const strikeAt = (n: number, seed: number) => (n + hash(n, seed) * 0.5) * STRIKE_SLOT;

function flashAt(t: number, storm: number, seed: number): number {
  if (storm < 0.5) return 0;
  const dt = t - strikeAt(Math.floor(t / STRIKE_SLOT), seed);
  if (dt < 0 || dt > 0.6) return 0;
  return storm * (dt < 0.05 ? dt / 0.05 : Math.exp(-(dt - 0.05) / 0.12));
}

export class WeatherCycle {
  readonly fronts: readonly WeatherFront[];
  /** Cycle length, s. */
  readonly length: number;
  readonly seed: number;
  private wetness: Float32Array;

  constructor(fronts: WeatherFront[], length: number, seed = 7) {
    if (!(length > 0)) throw new Error("a weather cycle needs a positive length");
    for (const f of fronts) {
      if (!(f.from >= 0 && f.to <= length && f.to - f.from >= 2 * f.fade && f.fade > 0)) {
        throw new Error(`${f.kind} front ${f.from}–${f.to} s does not fit the ${length} s cycle with ${f.fade} s fades`);
      }
    }
    this.fronts = fronts;
    this.length = length;
    this.seed = seed;
    // Wetness at tenths of a second. The second pass starts from where the first ended, so the
    // table joins up with itself across the cycle.
    const n = Math.ceil(length * 10);
    this.wetness = new Float32Array(n + 1);
    let w = 0;
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i <= n; i++) {
        this.wetness[i] = w;
        if (i === n) break;
        const rain = this.amounts((i + 0.5) / 10).rain;
        w += rain > 0.02 ? ((1 - w) * rain * 0.1) / SOAK : (-w * 0.1) / DRY;
      }
    }
  }

  private amounts(t: number): { rain: number; storm: number; fog: number; cloud: number } {
    const out = { rain: 0, storm: 0, fog: 0, cloud: 0 };
    for (const f of this.fronts) {
      const e = Math.min(smooth((t - f.from) / f.fade), smooth((f.to - t) / f.fade));
      if (e <= 0) continue;
      const a = FULL[f.kind];
      for (const k of ["rain", "storm", "fog", "cloud"] as const) out[k] = Math.max(out[k], a[k] * e);
    }
    return out;
  }

  /** The weather `seconds` after the cycle's start (any time, before or after). */
  at(seconds: number): WeatherState {
    const t = ((seconds % this.length) + this.length) % this.length;
    const a = this.amounts(t);
    const i = t * 10, k = Math.floor(i);
    const wet = this.wetness[k]! + (this.wetness[Math.min(k + 1, this.wetness.length - 1)]! - this.wetness[k]!) * (i - k);
    const kind: WeatherKind = a.storm > 0.5 ? "storm" : a.rain > 0.1 ? "rain" : a.fog > 0.1 ? "fog" : "clear";
    return { kind, ...a, wet, wind: windAt(t, a.storm), flash: flashAt(t, a.storm, this.seed) };
  }
}

/** The distance readability is promised at, m. */
export const COMBAT_RANGE = 40;

export interface WeatherLook {
  /** Multiplies the light on surfaces. */
  light: number;
  fogNear: number;
  fogFar: number;
  /** Opacity of a rain streak. */
  rainOpacity: number;
  /** Light × fog transmission × rain transmission at COMBAT_RANGE. Never under 0.5. */
  readability: number;
}

/** Share of a linear fog's light that survives at a distance. */
export function fogTransmission(near: number, far: number, distance: number): number {
  return 1 - clamp01((distance - near) / Math.max(1e-6, far - near));
}

export function weatherLook(w: WeatherState, clear: { fogNear: number; fogFar: number }): WeatherLook {
  // Thick fog closes to 320 m, starting 15 m out; amounts in between move by ratio.
  const far = clear.fogFar * Math.pow(Math.min(1, 320 / clear.fogFar), w.fog);
  const near = Math.min(far - 1, clear.fogNear * Math.pow(Math.min(1, 15 / clear.fogNear), w.fog));
  const through = fogTransmission(near, far, COMBAT_RANGE) * (1 - 0.12 * w.rain);
  const wanted = 1 - 0.3 * w.cloud - 0.25 * w.storm;
  const light = Math.max(wanted, Math.min(1, (0.5 + 1e-9) / through));
  return { light, fogNear: near, fogFar: far, rainOpacity: 0.34 * (0.6 + 0.4 * w.rain), readability: light * through };
}

const channel = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
/** Towards a slightly blue grey of the same brightness, then dimmed. */
function grey(color: string, amount: number, dim = 1): string {
  const v = parseInt(color.slice(1), 16);
  const c = [(v >> 16) & 255, (v >> 8) & 255, v & 255] as const;
  const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  const g = [l * 0.95, l, l * 1.07];
  return "#" + c.map((x, i) => channel((x + (g[i]! - x) * amount) * dim)).join("");
}

/**
 * The sky under this weather. Clouds take the sun's share of the light and give it to the sky,
 * so shadows fade rather than vanish. The total follows look.light but never goes under half of
 * golden hour's, at any hour (skyAt's own rule).
 */
export function overcast(sky: SkyState, w: WeatherState, look: WeatherLook): SkyState {
  if (w.cloud <= 0 && w.fog <= 0) return sky;
  const light = Math.max(look.light, Math.min(1, 0.5 / sky.light));
  const total = (sky.key.intensity + sky.hemi.intensity) * light;
  const key = sky.key.intensity * light * (1 - 0.65 * w.cloud);
  const c = 0.85 * w.cloud, dim = 1 - 0.3 * w.cloud;
  return {
    ...sky,
    key: { ...sky.key, color: grey(sky.key.color, c), intensity: key },
    hemi: { sky: grey(sky.hemi.sky, c), ground: grey(sky.hemi.ground, c * 0.6), intensity: total - key },
    fog: grey(sky.fog, c, dim),
    sky: { top: grey(sky.sky.top, c, dim), mid: grey(sky.sky.mid, c, dim), horizon: grey(sky.sky.horizon, c, dim) },
    light: sky.light * light,
    cloud: w.cloud,
  };
}
