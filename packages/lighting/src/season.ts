/**
 * Seasons (slice 61): the game says which season it is, as a name, a point in its year or a mix,
 * and everything that shows one reads the same numbers. Pure functions of their arguments.
 *
 *  - A mix may lie between seasons, so a year turns without a cut.
 *  - The season limits the weather: snow falls as rain while it is warm, and a thunderstorm in
 *    deep winter is a blizzard. Amounts change, never the clock, so nobody's weather jumps.
 */
import type { WeatherState } from "./weather.ts";

export type Season = "spring" | "summer" | "autumn" | "winter";
/** Shares of the four seasons; they add up to 1. */
export type SeasonMix = Record<Season, number>;
export const SEASONS: readonly Season[] = ["spring", "summer", "autumn", "winter"];

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** A season by name, by the point in the year (0 is the first day of spring, 1 the next), or as a mix. */
export function seasonMix(season: Season | number | Partial<SeasonMix>, turn = 0.35): SeasonMix {
  const mix: SeasonMix = { spring: 0, summer: 0, autumn: 0, winter: 0 };
  if (typeof season === "string") {
    if (!(season in mix)) throw new Error(`There is no season called "${season}".`);
    mix[season] = 1;
  } else if (typeof season === "number") {
    // Each season turns into the next over the last `turn` of it.
    const q = (((season % 1) + 1) % 1) * 4, i = Math.floor(q) % 4, t = smooth(1 - turn, 1, q - Math.floor(q));
    mix[SEASONS[i]!] = 1 - t;
    mix[SEASONS[(i + 1) % 4]!] = t;
  } else {
    let sum = 0;
    for (const s of SEASONS) sum += mix[s] = Math.max(0, season[s] ?? 0);
    if (!(sum > 0)) mix.summer = sum = 1;
    for (const s of SEASONS) mix[s] /= sum;
  }
  return mix;
}

/**
 * What winter is like somewhere (slice 67). "lasting": snow comes early, builds up and lies until spring;
 * "passing": it falls now and then and is gone within a day; "none": a desert's cold, dry winter.
 * `height` is how far the place stands above its valley, 0 to 1: snow comes earlier there and stays longer.
 */
export interface Climate { winter: "lasting" | "passing" | "none"; height?: number }

export interface SeasonLook {
  /** For ForestLook.set(). Petals and turning leaves come first, then the branches are bare. */
  forest: { blossom: number; autumn: number; bare: number; snow: number };
  /** Multiplies the meadow's colours, linear RGB. */
  meadow: [number, number, number];
  /** Flowers and herbs, 0 to 1: they are gone in winter. */
  growth: number;
  /** Snow that lies whatever the weather has left, 0 to 1. */
  cover: number;
  /** 0 in summer to 1 in winter: decides between rain and snow. */
  cold: number;
  /** It never snows here, however cold it gets. */
  dry?: boolean;
  /** Leaves on their way down, 0 to 1. */
  falling: number;
}

const MEADOW: Record<Season, [number, number, number]> = { spring: [0.95, 1.08, 0.85], summer: [1, 1, 1], autumn: [1.35, 0.92, 0.55], winter: [0.95, 0.88, 0.75] };

/** `snowy`: how much snow lies in the depth of this place's winter, 0 to 1. */
export function seasonLook(m: SeasonMix, snowy = 0.6, climate?: Climate): SeasonLook {
  const meadow: [number, number, number] = [0, 0, 0];
  for (const s of SEASONS) for (let i = 0; i < 3; i++) meadow[i] = meadow[i]! + MEADOW[s][i]! * m[s];
  const up = Math.min(1, Math.max(0, climate?.height ?? 0));
  const cover = climate?.winter === "passing" || climate?.winter === "none" ? 0
    : climate ? Math.min(1, 0.75 + 0.25 * up) * smooth(0.12 - 0.1 * up, 0.8 - 0.25 * up, m.winter) : snowy * smooth(0.45, 1, m.winter);
  const dry = climate?.winter === "none";
  return {
    // What grows in a desert keeps its leaves: it only fades a little in autumn.
    forest: dry ? { blossom: 0.15 * m.spring, autumn: 0.15 * m.autumn, bare: 0, snow: 0 } : { blossom: 0.5 * m.spring, autumn: Math.min(1, m.autumn + m.winter), bare: smooth(0.15, 0.85, m.winter), snow: cover },
    meadow, cover, growth: 1 - smooth(0.2, 0.8, m.winter) - 0.45 * m.autumn * (1 - m.winter), cold: Math.min(1, m.winter + (0.25 + 0.3 * up) * (m.autumn + m.spring)),
    falling: dry ? 0 : smooth(0.3, 0.9, m.autumn), ...(dry ? { dry: true } : {}),
  };
}

/** The same weather as this season can have it. */
export function seasonalWeather(w: WeatherState, look: SeasonLook): WeatherState {
  // A desert keeps its cold dry: nothing falls but the rare summer rain.
  if (look.dry) return { ...w, kind: w.snow > 0.05 ? "clear" : w.kind, snow: 0, hail: 0, cover: 0, wet: w.wet * 0.5, flood: 0, rain: w.rain * (1 - smooth(0.4, 0.75, look.cold)) };
  const freeze = smooth(0.4, 0.75, look.cold);
  const snow = Math.max(w.snow * freeze, w.rain * freeze * 0.9, w.storm * freeze);
  const rain = Math.max(w.rain * (1 - freeze), w.snow * (1 - freeze) * 0.9), storm = w.storm * (1 - freeze), gust = Math.max(w.gust, w.storm * freeze);
  const cover = Math.max(look.cover, w.cover * (w.hail > 0.1 ? Math.max(freeze, 0.35) : freeze));
  let kind = w.kind;
  if (freeze > 0.5) kind = ({ storm: "blizzard", downpour: "snow", rain: "snow", drizzle: "snow" } as Record<string, WeatherState["kind"]>)[kind] ?? kind;
  else kind = ({ blizzard: "storm", snow: "rain", sleet: "rain" } as Record<string, WeatherState["kind"]>)[kind] ?? kind;
  return { ...w, kind, rain, snow, storm, gust, cover, pour: w.pour * (1 - freeze), flood: w.flood * (1 - freeze), wet: Math.max(w.wet * (1 - 0.7 * freeze), w.cover * (1 - freeze) * 0.8), flash: w.flash * (1 - freeze) };
}
