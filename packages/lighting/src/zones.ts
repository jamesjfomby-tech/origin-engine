/**
 * Look zones (slice 66): a place with a look of its own. A zone says what it adds to the hour and
 * the weather — colours of light and haze, how far one sees, the finish of the picture, a storm
 * that never leaves, small lights, smoke and sparks, a sign in the sky. No drawing here.
 *
 *  - A zone has an outline and an edge. Its share rises smoothly from 0 at the outside of the edge
 *    to 1 at the outline, and everything it changes follows that share, so walking in never cuts. A
 *    jump into a zone drifts there within about a second.
 *  - Where zones overlap their shares never add up to more than 1.
 *  - A zone may darken, colour and fog the world only so far: limits here hold whatever a game
 *    asks, and haze goes through weatherLook(), which keeps combat readable.
 */
import { Air, type AirInput } from "./air.ts";
import type { SkyState } from "./index.ts";
import type { WeatherState } from "./weather.ts";

export interface LookGrade {
  /** 1 leaves the picture as it is. Held to 0.8–1.3. */
  exposure?: number;
  saturation?: number;
  contrast?: number;
  /** Multiplies the finished colour; each channel held to 0.75–1.3. */
  tint?: readonly [number, number, number];
  /** Glow around bright things, against the usual (1). Held to 0–4. */
  bloom?: number;
  /** Haze in the finish, against the usual (1). Held to 0–2. */
  haze?: number;
}

/** When a light burns: always, or from dusk to dawn (and by day where the place is dark). */
export type LightHours = "always" | "night";

export interface LookLight {
  /** A row of the light table (LIGHT_KINDS, ZONE_LIGHTS or the game's own). */
  kind: string;
  x: number; y: number; z: number;
  amount?: number;
  /** Its own colour and reach (m) in place of the kind's. */
  color?: string;
  radius?: number;
  when?: LightHours;
}

export interface LookEmitter {
  /** A row of the effect table (EFFECTS, ZONE_EFFECTS or the game's own). */
  effect: string;
  x: number; y: number; z: number;
  /** Particles a second at full detail. */
  rate: number;
  scale?: number;
  tint?: readonly [number, number, number];
  when?: LightHours;
}

/** A glowing sign that turns in the sky over a place. */
export interface LookSigil {
  x: number; z: number;
  /** Above the ground there, m. */
  height: number;
  radius: number;
  color: string;
  /** Turns a minute. */
  turns?: number;
  strength?: number;
}

export interface LookZone {
  name: string;
  x: number; z: number;
  /** A circle's outline, m; or `distance` for any other: metres to the outline, negative inside. */
  radius?: number;
  distance?: (x: number, z: number) => number;
  /** Width of the blend outside the outline, m. Default 80. */
  edge?: number;
  air?: Pick<AirInput, "palette" | "strength" | "nightLight" | "cave" | "caveColor" | "caveLight">;
  /** How far one sees, against the usual: 0.5 halves the distances. Held to 0.15–1.5. */
  sight?: number;
  grade?: LookGrade;
  /** The least of each kind of weather that always hangs here. */
  weather?: Partial<Pick<WeatherState, "cloud" | "storm" | "fog">>;
  lights?: readonly LookLight[];
  emitters?: readonly LookEmitter[];
  sigil?: LookSigil;
}

const smooth = (t: number) => { const c = t < 0 ? 0 : t > 1 ? 1 : t; return c * c * (3 - 2 * c); };
const hold = (v: number | undefined, a: number, b: number) => (v === undefined || !Number.isFinite(v) ? 1 : Math.min(b, Math.max(a, v)));
const FLAT = { exposure: 1, saturation: 1, contrast: 1, r: 1, g: 1, b: 1, bloom: 1, haze: 1, sight: 1, cloud: 0, storm: 0, fog: 0 };
type Mix = typeof FLAT;
const NAMES = Object.keys(FLAT) as (keyof Mix)[];

function wants(z: LookZone): Mix {
  const g = z.grade ?? {}, w = z.weather ?? {}, t = g.tint ?? [1, 1, 1], part = (v?: number) => Math.min(1, Math.max(0, v ?? 0));
  return {
    exposure: hold(g.exposure, 0.8, 1.3), saturation: hold(g.saturation, 0.6, 1.4), contrast: hold(g.contrast, 0.85, 1.2),
    r: hold(t[0], 0.75, 1.3), g: hold(t[1], 0.75, 1.3), b: hold(t[2], 0.75, 1.3), bloom: hold(g.bloom, 0, 4), haze: hold(g.haze, 0, 2),
    sight: hold(z.sight, 0.15, 1.5), cloud: part(w.cloud), storm: part(w.storm), fog: part(w.fog),
  };
}

export class LookZones {
  readonly zones: readonly LookZone[];
  /** What applies now. */
  readonly now: Mix = { ...FLAT };
  /** The colours of the strongest zone here, at its share. */
  readonly air = new Air();
  /** Each zone's share here, in the order of `zones`. */
  readonly shares: Float32Array;
  /** The strongest zone here, or null outside all of them. */
  zone: LookZone | null = null;
  private wants: Mix[];
  private fresh = true;

  constructor(zones: readonly LookZone[]) {
    for (const z of zones) if (!z.distance && !(z.radius! >= 0)) throw new Error(`Look zone "${z.name}" needs a radius or a distance().`);
    this.zones = zones;
    this.shares = new Float32Array(zones.length);
    this.wants = zones.map(wants);
  }

  /** How much of zone `i` there is at a place, 0 to 1, before others are weighed in. */
  share(i: number, x: number, z: number): number {
    const a = this.zones[i]!, d = a.distance ? a.distance(x, z) : Math.hypot(x - a.x, z - a.z) - a.radius!;
    return smooth(1 - d / Math.max(1, a.edge ?? 80));
  }

  /** After a jump: be there at once instead of drifting. */
  snap(): void {
    this.fresh = true;
  }

  frame(dt: number, x: number, z: number): void {
    const s = this.shares, n = this.now;
    let sum = 0, best = -1;
    for (let i = 0; i < s.length; i++) {
      s[i] = this.share(i, x, z);
      sum += s[i]!;
      if (s[i]! > 0 && (best < 0 || s[i]! > s[best]!)) best = i;
    }
    if (sum > 1) for (let i = 0; i < s.length; i++) s[i] = s[i]! / sum;
    const k = this.fresh ? 1 : 1 - Math.exp(-Math.max(0, dt) / 0.5);
    for (const name of NAMES) {
      let to = FLAT[name];
      for (let i = 0; i < s.length; i++) if (s[i]! > 0) to += (this.wants[i]![name] - FLAT[name]) * s[i]!;
      n[name] += (to - n[name]) * k;
      if (Math.abs(to - n[name]) < 1e-4) n[name] = to;
    }
    this.zone = best < 0 ? null : this.zones[best]!;
    const a = this.zone?.air, share = best < 0 ? 0 : s[best]!;
    this.air.set({
      palette: a?.palette ?? null, strength: (a?.strength ?? 1) * share, cave: (a?.cave ?? 0) * share,
      caveColor: a?.caveColor, caveLight: 1 + ((a?.caveLight ?? 1) - 1) * share, nightLight: 1 + ((a?.nightLight ?? 1) - 1) * share,
    });
    this.air.drift = 0.5;
    if (this.fresh) this.air.snap();
    this.air.frame(dt);
    this.fresh = false;
  }

  /** The hour's sky as it is here. */
  sky(s: SkyState): SkyState {
    return this.air.apply(s);
  }

  /** The weather as it is here: never less than what always hangs over the place. */
  weather(w: WeatherState): WeatherState {
    const n = this.now;
    if (n.cloud < 1e-3 && n.storm < 1e-3 && n.fog < 1e-3) return w;
    return { ...w, cloud: Math.max(w.cloud, n.cloud), storm: Math.max(w.storm, n.storm), fog: Math.max(w.fog, n.fog) };
  }

  /** The nearest of a zone's sites to a place, nearest first, within reach, at most `most`. */
  static near<S extends { x: number; y: number; z: number }>(sites: readonly S[], x: number, z: number, reach: number, most: number): S[] {
    const out: { s: S; d: number }[] = [];
    for (const s of sites) {
      const d = (s.x - x) ** 2 + (s.z - z) ** 2;
      if (d <= reach * reach) out.push({ s, d });
    }
    return out.sort((a, b) => a.d - b.d).slice(0, most).map((o) => o.s);
  }
}

/** How strongly a light of this kind of hours burns under a sky: windows fade in over dusk. */
export function burning(when: LightHours | undefined, sky: SkyState, cave = 0): number {
  if (when !== "night") return 1;
  return Math.max(cave, smooth((7 - sky.elevation) / 9), 0.75 * smooth(((sky.cloud ?? 0) - 0.6) / 0.4));
}
