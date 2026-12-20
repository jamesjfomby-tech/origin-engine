/**
 * The air of a place (slice 60): what a game adds to the hour and the weather. A region's own
 * colours, the dark of a cave, the open sea. The game sets targets; the air drifts there, so
 * walking over a border or into a cave never cuts.
 */
import type { SkyState } from "./index.ts";
import { skyAt } from "./index.ts";

export interface AirPalette {
  top: string;
  mid: string;
  horizon: string;
  fog: string;
  /** Sunlight and the light of the sky on what faces up and down. */
  sun: string;
  sky: string;
  ground: string;
}

export interface AirInput {
  /** The region's midday colours; other hours are tinted as these differ from the engine's midday. Null: the engine's own. */
  palette?: Partial<AirPalette> | null;
  /** How much of the palette shows, 0 to 1. */
  strength?: number;
  /** 1 deep inside a cave: no sky, no sun, near haze. */
  cave?: number;
  /** The colour of the cave's haze, and how bright its own light is against the engine's least (1). */
  caveColor?: string;
  caveLight?: number;
  /** How bright the night's sky light is against the engine's (1): for a game's brightness setting, or a darker land. */
  nightLight?: number;
  /** 1 on open water: more haze in the distance and a paler horizon. */
  sea?: number;
}

const KEYS = ["top", "mid", "horizon", "fog", "sun", "sky", "ground"] as const;
const rgb = (h: string): [number, number, number] => {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const hex = (c: readonly number[]) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
const NOON = skyAt(12);
const BASE: AirPalette = { top: NOON.sky.top, mid: NOON.sky.mid, horizon: NOON.sky.horizon, fog: NOON.fog, sun: NOON.key.color, sky: NOON.hemi.sky, ground: NOON.hemi.ground };
const full = (h: string) => (/^#[0-9a-f]{6}$/i.test(h) ? h : h.length === 4 ? "#" + [...h.slice(1)].map((c) => c + c).join("") : "#808080");

export class Air {
  cave = 0;
  sea = 0;
  caveLight = 1;
  nightLight = 1;
  /** Seconds to drift most of the way to what was set. */
  drift = 0.9;
  /** Ratio of the region's colours to the engine's midday, per palette entry and channel. */
  private tint = new Float64Array(21).fill(1);
  private to = { tint: new Float64Array(21).fill(1), cave: 0, sea: 0, caveLight: 1, nightLight: 1, dark: rgb("#12161b") };
  private dark = rgb("#12161b");
  private fresh = true;

  set(input: AirInput): void {
    const c = (v: number) => Math.min(1, Math.max(0, v)), to = this.to;
    if (input.palette !== undefined) {
      const k = c(input.strength ?? 1);
      KEYS.forEach((name, i) => {
        const own = rgb(full(input.palette?.[name] ?? BASE[name])), base = rgb(BASE[name]);
        for (let j = 0; j < 3; j++) to.tint[i * 3 + j] = 1 + (own[j]! / Math.max(1, base[j]!) - 1) * k;
      });
    }
    if (input.cave !== undefined) to.cave = c(input.cave);
    if (input.sea !== undefined) to.sea = c(input.sea);
    if (input.caveLight !== undefined) to.caveLight = Math.max(0.2, input.caveLight);
    if (input.nightLight !== undefined) to.nightLight = Math.max(0.2, input.nightLight);
    if (input.caveColor !== undefined) to.dark = rgb(full(input.caveColor));
  }

  /** Be there at once: after a teleport, behind a loading screen. */
  snap(): void {
    this.fresh = true;
  }

  frame(dt: number): void {
    const k = this.fresh ? 1 : 1 - Math.exp(-Math.max(0, dt) / this.drift), to = this.to;
    this.fresh = false;
    for (let i = 0; i < 21; i++) this.tint[i] = this.tint[i]! + (to.tint[i]! - this.tint[i]!) * k;
    for (let i = 0; i < 3; i++) this.dark[i] = this.dark[i]! + (to.dark[i]! - this.dark[i]!) * k;
    this.cave += (to.cave - this.cave) * k;
    this.sea += (to.sea - this.sea) * k;
    this.caveLight += (to.caveLight - this.caveLight) * k;
    this.nightLight += (to.nightLight - this.nightLight) * k;
  }

  /** The sky of this place. */
  apply(s: SkyState): SkyState {
    const cave = this.cave;
    const at = (i: number, color: string, dark: number) => {
      const c = rgb(color);
      return hex(c.map((v, j) => {
        const tinted = Math.min(255, v * this.tint[i * 3 + j]!);
        return tinted + (this.dark[j]! - tinted) * dark;
      }));
    };
    const dark = Math.min(1, Math.max(0, (4 - s.elevation) / 10)), open = s.hemi.intensity * (1 + (this.nightLight - 1) * dark);
    const total = s.key.intensity + s.hemi.intensity;
    // More of the same blue would paint pale ground blue: what is added is nearer to white.
    const pale = (color: string) => { const c = rgb(color), k = dark * Math.min(0.6, Math.max(0, this.nightLight - 1) * 0.45), l = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722; return hex(c.map((v) => v + (l - v) * k)); };
    return {
      ...s,
      sky: { top: at(0, s.sky.top, cave), mid: at(1, s.sky.mid, cave), horizon: at(2, s.sky.horizon, cave) },
      fog: at(3, s.fog, cave),
      key: { ...s.key, color: at(4, s.key.color, 0), intensity: s.key.intensity * (1 - cave) },
      // Under the ground the sun does not reach; what is left is the least light the engine allows, times the game's own.
      hemi: { sky: pale(at(5, s.hemi.sky, cave * 0.3)), ground: at(6, s.hemi.ground, cave * 0.3), intensity: open + (Math.min(total, 1.5) * this.caveLight - open) * cave },
    };
  }

  /** Haze distances here: near in a cave, a little nearer over open water. */
  haze(near: number, far: number, cave: { near: number; far: number }): { near: number; far: number } {
    const k = 1 - 0.2 * this.sea, mix = (a: number, b: number) => a * Math.pow(b / a, this.cave);
    return { near: mix(Math.max(1, near * k), cave.near), far: mix(far * k, cave.far) };
  }
}

/** One sky towards another, colour by colour: k = 1 is there. */
export function blendSky(a: SkyState, b: SkyState, k: number): SkyState {
  if (k >= 1) return b;
  const c = (x: string, y: string) => {
    const p = rgb(x), q = rgb(y);
    // At least one step of 255 towards the goal, or the last few would never come.
    return hex(p.map((v, i) => { const d = q[i]! - v, s = d * k; return Math.abs(s) < 1 ? v + Math.sign(d) * Math.min(1, Math.abs(d)) : v + s; }));
  };
  const n = (x: number, y: number) => x + (y - x) * k;
  const dir = (p: readonly number[], q: readonly number[]): [number, number, number] => {
    const v = [n(p[0]!, q[0]!), n(p[1]!, q[1]!), n(p[2]!, q[2]!)], l = Math.hypot(...v);
    return l < 1e-3 ? [q[0]!, q[1]!, q[2]!] : [v[0]! / l, v[1]! / l, v[2]! / l];
  };
  return {
    hour: b.hour, elevation: n(a.elevation, b.elevation), keyDirection: dir(a.keyDirection, b.keyDirection), sunDirection: dir(a.sunDirection, b.sunDirection),
    key: { color: c(a.key.color, b.key.color), intensity: n(a.key.intensity, b.key.intensity), moon: b.key.moon },
    hemi: { sky: c(a.hemi.sky, b.hemi.sky), ground: c(a.hemi.ground, b.hemi.ground), intensity: n(a.hemi.intensity, b.hemi.intensity) },
    fog: c(a.fog, b.fog), sky: { top: c(a.sky.top, b.sky.top), mid: c(a.sky.mid, b.sky.mid), horizon: c(a.sky.horizon, b.sky.horizon) },
    light: n(a.light, b.light), cloud: n(a.cloud ?? 0, b.cloud ?? 0), ...(b.moon ? { moon: b.moon } : {}),
  };
}
