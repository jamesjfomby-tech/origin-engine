/**
 * Weather on screen (slice 47): what the weather is at a moment, and what it does to the light.
 *
 *  - WeatherCycle is a pure function of time: fronts of rain, snow, hail, storm or fog with soft
 *    edges, in a repeating cycle. Everyone with the same clock sees the same weather, and what it
 *    leaves behind (wet ground, lying snow, flood water) comes from the same clock, not from
 *    frames drawn.
 *  - weatherLook() turns that into light, fog and rain opacity, and holds the slice 14 promise:
 *    at combat range, light × what the fog lets through × what is falling lets through never
 *    falls under 0.5. When the weather would break it, the light is raised to pay for it.
 *  - overcast() puts the look on a SkyState, so every consumer of the sky (lights, fog, water,
 *    post-processing) follows the weather without knowing about it.
 *
 * Weather is presentation: it never touches movement, collision or the ground that is drawn.
 */
import type { SkyState, Weather } from "./index.ts";

export type WeatherKind = Weather | "drizzle" | "downpour" | "hail" | "sleet" | "snow" | "blizzard" | "fog";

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
  snow: number;
  hail: number;
  /** Rain too heavy to soak in: it fills the hollows. */
  pour: number;
  /** Wind beyond a storm's own (a blizzard). */
  gust: number;
  /** How wet surfaces are: lags the rain both ways. */
  wet: number;
  /** Snow (or a thin layer of hailstones) lying on the ground; it melts after. */
  cover: number;
  /** How full flash floods have filled the hollows; they drain after. */
  flood: number;
  /** Horizontal wind that slants the rain, m/s. */
  wind: [number, number];
  /** Lightning, 0 to 1: at most one short flash in any 3 seconds. */
  flash: number;
}

const FIELDS = ["rain", "storm", "snow", "hail", "pour", "gust", "fog", "cloud"] as const;
type Amounts = Record<(typeof FIELDS)[number], number>;
const NONE: Amounts = { rain: 0, storm: 0, snow: 0, hail: 0, pour: 0, gust: 0, fog: 0, cloud: 0 };
const FULL: Record<WeatherFront["kind"], Amounts> = {
  drizzle: { ...NONE, rain: 0.2, fog: 0.3, cloud: 0.6 },
  rain: { ...NONE, rain: 0.55, fog: 0.25, cloud: 0.75 },
  downpour: { ...NONE, rain: 1, pour: 1, fog: 0.6, cloud: 0.95 },
  /** A thunderstorm. */
  storm: { ...NONE, rain: 1, storm: 1, pour: 0.6, fog: 0.5, cloud: 1 },
  hail: { ...NONE, rain: 0.25, hail: 1, fog: 0.25, cloud: 0.9 },
  sleet: { ...NONE, rain: 0.35, snow: 0.45, fog: 0.4, cloud: 0.85 },
  snow: { ...NONE, snow: 0.6, fog: 0.4, cloud: 0.7 },
  blizzard: { ...NONE, snow: 1, gust: 1, fog: 0.9, cloud: 0.9 },
  fog: { ...NONE, fog: 1, cloud: 0.5 },
};
/** When fronts overlap, the one later in this list names the weather if both are near full. */
const SEVERITY: WeatherKind[] = ["fog", "drizzle", "rain", "snow", "sleet", "hail", "downpour", "storm", "blizzard"];
/** Seconds for surfaces to soak (at full rain) and to dry. */
const SOAK = 5;
const DRY = 14;
/** Seconds for snow to lie and to melt (at a steady rate, faster in rain), and for hollows to fill and to drain. */
const LIE = 7;
const MELT = 14;
const FILL = 9;
const DRAIN = 20;
/** The most ground a fall of hail whitens. */
const HAIL_COVER = 0.35;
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

/** One kind of weather at full strength, with all it leaves behind: what a menu choice shows. */
export function steadyWeather(kind: WeatherKind, t = 0, seed = 7): WeatherState {
  const f = kind === "clear" ? NONE : FULL[kind];
  return {
    kind, ...f,
    wet: f.rain > 0 ? 1 : f.snow > 0 ? 0.3 : 0,
    cover: f.snow > 0 ? (f.rain > 0 ? 0.45 : 1) : f.hail > 0 ? HAIL_COVER : 0,
    flood: f.pour,
    wind: windAt(t, Math.max(f.storm, f.gust)), flash: flashAt(t, f.storm, seed),
  };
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
  /** wet, cover and flood at each tenth of a second. */
  private left: Float32Array;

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
    // What the weather leaves behind, at tenths of a second. Each pass starts from where the last
    // ended, so the table joins up with itself across the cycle.
    const n = Math.ceil(length * 10);
    this.left = new Float32Array((n + 1) * 3);
    let wet = 0, cover = 0, flood = 0;
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i <= n; i++) {
        this.left.set([wet, cover, flood], i * 3);
        if (i === n) break;
        const a = this.amounts((i + 0.5) / 10).a;
        const falling = a.snow > 0.02 || a.hail > 0.02;
        // Melting snow wets the ground too.
        const water = a.rain + 0.4 * a.hail + (cover > 0 && !falling ? 0.5 : 0.1 * a.snow);
        wet += water > 0.02 ? ((1 - wet) * Math.min(1, water) * 0.1) / SOAK : (-wet * 0.1) / DRY;
        cover += falling
          ? ((1 - cover) * a.snow * 0.1) / LIE + (Math.max(0, HAIL_COVER - cover) * a.hail * 0.1) / LIE
          : -Math.min(cover, ((1 + 2 * a.rain) * 0.1) / MELT);
        flood += a.pour > 0.02 ? ((1 - flood) * a.pour * 0.1) / FILL : (-flood * 0.1) / DRAIN;
      }
    }
  }

  private amounts(t: number): { a: Amounts; kind: WeatherKind } {
    const a = { ...NONE };
    let kind: WeatherKind = "clear", best = 0;
    for (const f of this.fronts) {
      const e = Math.min(smooth((t - f.from) / f.fade), smooth((f.to - t) / f.fade));
      if (e <= 0) continue;
      for (const k of FIELDS) a[k] = Math.max(a[k], FULL[f.kind][k] * e);
      const weight = e + 0.05 * SEVERITY.indexOf(f.kind);
      if (e > 0.1 && weight > best) {
        best = weight;
        kind = f.kind;
      }
    }
    return { a, kind };
  }

  /** The weather `seconds` after the cycle's start (any time, before or after). */
  at(seconds: number): WeatherState {
    const t = ((seconds % this.length) + this.length) % this.length;
    const { a, kind } = this.amounts(t);
    const i = t * 10, k = Math.floor(i), last = this.left.length / 3 - 1;
    const left = (c: number) => {
      const x = this.left[k * 3 + c]!;
      return x + (this.left[Math.min(k + 1, last) * 3 + c]! - x) * (i - k);
    };
    return { kind, ...a, wet: left(0), cover: left(1), flood: left(2), wind: windAt(t, Math.max(a.storm, a.gust)), flash: flashAt(t, a.storm, this.seed) };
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
  /** Light × what fog and whatever is falling let through at COMBAT_RANGE. Never under 0.5. */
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
  const through = fogTransmission(near, far, COMBAT_RANGE) * (1 - 0.12 * w.rain - 0.16 * w.snow - 0.1 * w.hail);
  const wanted = 1 - 0.3 * w.cloud - 0.25 * w.storm;
  const light = Math.max(wanted, Math.min(1, (0.5 + 1e-9) / through));
  return { light, fogNear: near, fogFar: far, rainOpacity: 0.34 * (0.6 + 0.4 * w.rain) * (1 + 0.35 * w.pour), readability: light * through };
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
