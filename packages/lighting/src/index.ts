import { moonAt, type MoonState } from "./moon.ts";
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export type Weather = "clear" | "rain" | "storm";

export interface LightPlan {
  key: number;
  fog: number;
  shadows: "cached" | "dynamic";
  readable: boolean;
}

/** Weather may dim the scene. Combat readability never drops below 0.5. */
export function lightPlan(weather: Weather, dynamicShadows: boolean): LightPlan {
  const requested = weather === "storm" ? 0.35 : weather === "rain" ? 0.62 : 1;
  const key = Math.max(0.5, requested);
  return {
    key,
    fog: weather === "clear" ? 0.04 : weather === "rain" ? 0.18 : 0.28,
    shadows: dynamicShadows ? "dynamic" : "cached",
    readable: key >= 0.5,
  };
}

export class LightingService implements EngineService {
  readonly id = "lighting";
  readonly dependencies = ["observability"] as const;
  weather: Weather = "clear";
  dynamicShadows = false;
  plan: LightPlan = lightPlan("clear", false);
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "lighting",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.4,
    invocations: 0,
  };

  async initialize(): Promise<void> {
    this.plan = lightPlan(this.weather, this.dynamicShadows);
    this.health = { status: "healthy" };
  }

  setWeather(weather: Weather): void {
    this.weather = weather;
    this.plan = lightPlan(weather, this.dynamicShadows);
  }

  update(frame: FrameContext): void {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.02;
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    return { ...this.metrics };
  }

  async dispose(): Promise<void> {
    this.health = { status: "disposed" };
  }
}

/**
 * Time of day (slice 47): where the sun is and what the sky, fog and lights look like at an
 * hour. Colours are interpolated between night, twilight, golden hour and day by the sun's
 * elevation. At night a moon becomes the key light. The total light on a lit surface never
 * falls under half of golden hour's, so the scene stays readable (the rule weather follows).
 */
export interface SkyState {
  hour: number;
  /** Sun elevation in degrees (negative below the horizon). */
  elevation: number;
  /** Unit vector from the scene towards the key light (sun by day, moon by night). */
  keyDirection: [number, number, number];
  /** Unit vector towards the sun, for the sun disc (it may be below the horizon). */
  sunDirection: [number, number, number];
  key: { color: string; intensity: number; moon: boolean };
  hemi: { sky: string; ground: string; intensity: number };
  fog: string;
  sky: { top: string; mid: string; horizon: string };
  /** Light on a lit surface relative to golden hour (key + hemisphere). */
  light: number;
  /** The moon of this night, when the game keeps its cycle (see moon.ts). */
  moon?: MoonState;
  /** Cloud cover, 0 to 1, when weather is on it (overcast() in weather.ts). Hides the sun's disc. */
  cloud?: number;
}

interface SkyKey {
  elevation: number;
  key: [string, number];
  hemi: [string, string, number];
  fog: string;
  sky: [string, string, string];
}

/** Golden hour matches the voxel showcase's original evening look. */
const SKY_KEYS: SkyKey[] = [
  { elevation: -12, key: ["#9db4ff", 1.4], hemi: ["#3a4a80", "#161a2a", 1.6], fog: "#1d2238", sky: ["#070a1c", "#151c3d", "#283058"] },
  { elevation: -3, key: ["#c7a0d8", 1.4], hemi: ["#7a6aa8", "#2a2238", 1.9], fog: "#6a4c78", sky: ["#141032", "#4a2f66", "#c0708a"] },
  { elevation: 8, key: ["#ffb27a", 2.8], hemi: ["#ffd2b0", "#3a2a4a", 2.6], fog: "#e39a7a", sky: ["#2a1d4d", "#a2588a", "#ffb08a"] },
  { elevation: 30, key: ["#fff1dd", 3.2], hemi: ["#cfe3ff", "#4a4030", 2.2], fog: "#b9cde0", sky: ["#3d6fb6", "#86acd8", "#d6e4ee"] },
];
const GOLDEN = SKY_KEYS[2]!.key[1] + SKY_KEYS[2]!.hemi[2];

function hex(h: string): [number, number, number] {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
function mixHex(a: string, b: string, t: number): string {
  const x = hex(a), y = hex(b);
  return "#" + x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, "0")).join("");
}

/**
 * Sun elevation peaks at `peak` degrees at noon; the sun rises at 6 and sets at 18. With `moon`, the
 * phase of the cycle, nights are lit by the moon as it stands: bright and silver under a full one,
 * dark and even without one, and never under the floor.
 */
export function skyAt(hour: number, options: { peak?: number; azimuth?: number; moon?: number } = {}): SkyState {
  const h = ((hour % 24) + 24) % 24;
  const peak = options.peak ?? 62;
  // The sun travels from east (+x) through south to west (−x); `azimuth` turns that path.
  const a = ((h - 6) / 12) * Math.PI;
  const elevation = Math.sin(a) * peak;
  const el = (elevation * Math.PI) / 180;
  const turn = options.azimuth ?? 0;
  const across = Math.cos(a);
  const sx = across * Math.cos(turn) - 0.45 * Math.sin(turn);
  const sz = -0.45 * Math.cos(turn) - across * Math.sin(turn);
  const flat = Math.hypot(sx, sz) || 1;
  const sun: [number, number, number] = [(sx / flat) * Math.cos(el), Math.sin(el), (sz / flat) * Math.cos(el)];

  let i = 0;
  while (i < SKY_KEYS.length - 2 && elevation > SKY_KEYS[i + 1]!.elevation) i++;
  const k0 = SKY_KEYS[i]!, k1 = SKY_KEYS[i + 1]!;
  let t = (elevation - k0.elevation) / (k1.elevation - k0.elevation);
  t = Math.max(0, Math.min(1, t));
  t = t * t * (3 - 2 * t);
  const lerp = (x: number, y: number) => x + (y - x) * t;

  // The key light is the sun, held at least 4° up so shadows stay finite. Below the horizon
  // it is the moon, opposite the sun and at least 25° up. Between −1° and −14° it swings from
  // one to the other through the zenith, so shadows turn instead of jumping.
  const f = Math.hypot(sun[0], sun[2]) || 1;
  const at = (deg: number, sign: number): [number, number, number] => {
    const r = (deg * Math.PI) / 180;
    return [((sign * sun[0]) / f) * Math.cos(r), Math.sin(r), ((sign * sun[2]) / f) * Math.cos(r)];
  };
  const sunKey = at(Math.max(4, elevation), 1);
  const usual = at(Math.max(25, -elevation), -1), m = options.moon === undefined ? undefined : moonAt(h, options.moon, options);
  // Below the horizon the moon lights nothing: what little there is comes from where it always did.
  let risen = m ? Math.max(0, Math.min(1, (m.elevation - 3) / 15)) : 0;
  risen = risen * risen * (3 - 2 * risen);
  const high = Math.sin(Math.max(12, m?.elevation ?? 0) * Math.PI / 180), across2 = m ? Math.hypot(m.direction[0], m.direction[2]) || 1 : 1;
  let w = Math.max(0, Math.min(1, (-1 - elevation) / 13));
  w = w * w * (3 - 2 * w);
  const up: [number, number, number] = [0, 1, 0];
  const mixv = (p: [number, number, number], q: [number, number, number], u: number): [number, number, number] => {
    const v: [number, number, number] = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const moonKey = m && risen > 0 ? mixv(usual, [(m.direction[0] / across2) * Math.sqrt(1 - high * high), high, (m.direction[2] / across2) * Math.sqrt(1 - high * high)], risen) : usual;
  const keyDirection = w <= 0 ? sunKey : w >= 1 ? moonKey : w < 0.5 ? mixv(sunKey, up, w * 2) : mixv(up, moonKey, w * 2 - 1);
  const moon = w >= 0.5;
  let keyIntensity = lerp(k0.key[1], k1.key[1]);
  let hemiIntensity = lerp(k0.hemi[2], k1.hemi[2]);
  if (m) {
    // By the dark of the moon the sky itself gives the light: flat, and just above the floor.
    keyIntensity += (0.5 + 2.3 * m.light - keyIntensity) * w;
    hemiIntensity += (2.25 - 0.25 * m.light - hemiIntensity) * w;
  }
  // Starlight: without a bright moon the night sky itself is a paler blue, so the ground keeps the light a
  // plain night had. `light` counts intensities; what an eye sees is their colour too.
  const star = m ? w * (1 - 0.75 * m.light * Math.min(1, Math.max(0, m.elevation / 40))) : 0;
  return {
    hour: h,
    elevation,
    keyDirection,
    sunDirection: sun,
    key: { color: mixHex(k0.key[0], k1.key[0], t), intensity: keyIntensity, moon },
    hemi: { sky: mixHex(mixHex(k0.hemi[0], k1.hemi[0], t), "#7f97d6", star), ground: mixHex(mixHex(k0.hemi[1], k1.hemi[1], t), "#46527a", star), intensity: hemiIntensity },
    fog: mixHex(k0.fog, k1.fog, t),
    sky: { top: mixHex(k0.sky[0], k1.sky[0], t), mid: mixHex(k0.sky[1], k1.sky[1], t), horizon: mixHex(k0.sky[2], k1.sky[2], t) },
    light: (keyIntensity + hemiIntensity) / GOLDEN,
    ...(m ? { moon: m } : {}),
  };
}
