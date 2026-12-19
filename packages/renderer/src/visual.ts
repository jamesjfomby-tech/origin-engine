/**
 * Adaptive visual quality (spec 23.4, slice 47): the levels of each optional effect and the
 * rules that move them. Nothing here draws; the three.js side (look.ts) applies a level.
 *
 *  - Every effect is optional detail (section 1). Its levels run richest first, and the last
 *    level is the cheapest the effect has (often off). No level may change ground, terrain,
 *    dungeon geometry or gameplay: effects only change how the same surfaces are lit and
 *    shaded, so the coverage probe must read the same at every level (measured).
 *  - VisualQuality follows the zero-settings governor (section 24). The governor already
 *    measures frame cost, waits for a masking moment (slice 42) and records why it moved, so
 *    an effect changes only when the governor's level changes, in the same masked frame, and
 *    the effect's log carries the governor's reason. Each effect maps governor levels to its
 *    own levels, so a device the governor runs richer gets richer effects.
 *  - A pin holds an effect at a level whatever the governor does; reset() removes every pin
 *    and returns each effect to the governor's mapping.
 *  - GpuTimer measures what a draw costs on the GPU (EXT_disjoint_timer_query_webgl2), so
 *    each level's cost is measured rather than inferred from a vsync-locked frame time.
 */

export interface EffectLevel {
  /** Short name for logs and menus. */
  name: string;
}

export interface ShadowLevel extends EffectLevel {
  /** Cascades of the sun's shadow map; 0 is off. */
  cascades: number;
  /** Shadow map size per cascade, texels. */
  size: number;
  /** How far from the camera shadows are drawn, m. */
  far: number;
  /** Softer, wider shadow filtering at the richest levels. */
  soft: boolean;
}

/** Sun shadows, richest first. The last level is off: lighting stays, shadows go. */
export const SHADOW_LEVELS: ShadowLevel[] = [
  { name: "4 cascades, 2048", cascades: 4, size: 2048, far: 420, soft: true },
  { name: "3 cascades, 2048", cascades: 3, size: 2048, far: 300, soft: true },
  { name: "2 cascades, 1024", cascades: 2, size: 1024, far: 200, soft: false },
  { name: "1 cascade, 1024", cascades: 1, size: 1024, far: 110, soft: false },
  { name: "off", cascades: 0, size: 0, far: 0, soft: false },
];

export interface PostLevel extends EffectLevel {
  /** Draw the scene into an HDR target and finish it with tone mapping and grading; false is "off". */
  on: boolean;
  /** Bloom mip levels below half resolution; 0 is no bloom. */
  bloom: number;
  /** Ambient occlusion samples per pixel at half resolution; 0 is no AO. */
  ao: number;
  /** Distant blur from a quarter-resolution copy. Near ground stays sharp (gameplay). */
  dof: boolean;
  /** Aerial perspective toward the sky colour, with a glow around the sun. */
  haze: boolean;
  /** Multisampling of the scene target. */
  samples: number;
}

/**
 * Post-processing, richest first. One shader family (post.ts) with a switch per feature, so a
 * level is a set of switches, not another shader. The last level is off: the scene is drawn
 * straight to the screen as before. Every level keeps every surface: haze is capped and AO only
 * darkens, so ground contrast stays (measured from rendered pixels in the showcase).
 */
export const POST_LEVELS: PostLevel[] = [
  { name: "full: bloom, AO, depth of field, haze", on: true, bloom: 5, ao: 12, dof: true, haze: true, samples: 4 },
  { name: "bloom, AO, haze", on: true, bloom: 4, ao: 6, dof: false, haze: true, samples: 4 },
  { name: "bloom and haze", on: true, bloom: 3, ao: 0, dof: false, haze: true, samples: 4 },
  { name: "tone mapping and haze", on: true, bloom: 0, ao: 0, dof: false, haze: true, samples: 2 },
  { name: "off", on: false, bloom: 0, ao: 0, dof: false, haze: false, samples: 0 },
];

export interface WaterLevel extends EffectLevel {
  /** What the surface reflects: everything (a mirrored render), sky and far land only, or the sky gradient. */
  reflect: "all" | "far" | "sky";
  /** Size of the reflection and refraction targets relative to the view. */
  scale: number;
  /** See the lakebed bent by the waves (a render of the scene under the surface); otherwise see-through by depth. */
  refract: boolean;
  /** Wave detail in the surface normal: 0 is flat. */
  waves: 0 | 1 | 2;
}

/**
 * Water, richest first. There is no "off": lakes are world content, so the cheapest level still
 * draws every lake at its level with its depth colour and soft shore, reflecting the sky.
 */
export const WATER_LEVELS: WaterLevel[] = [
  { name: "reflections and refraction", reflect: "all", scale: 0.5, refract: true, waves: 2 },
  { name: "reflections of sky and far land", reflect: "far", scale: 0.35, refract: false, waves: 2 },
  { name: "sky reflection, waves", reflect: "sky", scale: 0, refract: false, waves: 1 },
  { name: "sky reflection, calm", reflect: "sky", scale: 0, refract: false, waves: 0 },
];

export interface WaveLevel extends EffectLevel {
  /** The sea's mesh: points around each ring, and rings from the player to the haze. */
  segments: number;
  rings: number;
  /** Open waves added up; 0 is flat water. */
  waves: number;
  /** Surf, crests and lace on the sand. */
  foam: boolean;
  /** Ripples and the sun's glitter. */
  fine: boolean;
}

/** Waves, richest first. Every level has the same water in the same places. */
export const WAVE_LEVELS: WaveLevel[] = [
  { name: "five waves, foam, glints", segments: 160, rings: 120, waves: 5, foam: true, fine: true },
  { name: "four waves, foam, glints", segments: 128, rings: 96, waves: 4, foam: true, fine: true },
  { name: "three waves, foam", segments: 96, rings: 72, waves: 3, foam: true, fine: false },
  { name: "two waves", segments: 64, rings: 48, waves: 2, foam: false, fine: false },
  { name: "flat", segments: 48, rings: 24, waves: 0, foam: false, fine: false },
];

export interface SkyLevel extends EffectLevel {
  /** Octaves of noise in the clouds; 0 is a clear gradient. */
  octaves: number;
  /** Clouds bright on the side of the sun. */
  lit: boolean;
  stars: boolean;
  flies: boolean;
}

/** The sky, richest first. There is no "off": the last level is the gradient of the hour with the sun and moon. */
export const SKY_LEVELS: SkyLevel[] = [
  { name: "lit clouds, fine", octaves: 5, lit: true, stars: true, flies: true },
  { name: "lit clouds", octaves: 4, lit: true, stars: true, flies: true },
  { name: "soft clouds", octaves: 3, lit: false, stars: true, flies: true },
  { name: "soft clouds, no stars", octaves: 2, lit: false, stars: false, flies: false },
  { name: "gradient", octaves: 0, lit: false, stars: false, flies: false },
];

export interface PlantLevel extends EffectLevel {
  /** How far each kind is drawn as a model, m. Beyond the trees' radius the canopy shell takes over. */
  trees: number;
  bushes: number;
  ferns: number;
  /** Trees nearer than this use the detailed model. */
  detail: number;
  /** Beyond this a tree is a picture of itself, where the backend can make one; else the simple model goes on. */
  simple?: number;
}

/**
 * Trees, bushes and ferns, richest first. Every level keeps the forest: beyond the trees' radius
 * the canopy shell draws it as one surface, so a lower level moves where models end, never
 * where the forest ends.
 */
export const PLANT_LEVELS: PlantLevel[] = [
  { name: "trees to 320 m, ferns", trees: 320, bushes: 140, ferns: 70, detail: 90, simple: 170 },
  { name: "trees to 240 m, ferns", trees: 240, bushes: 110, ferns: 50, detail: 70, simple: 130 },
  { name: "trees to 180 m", trees: 180, bushes: 80, ferns: 0, detail: 50, simple: 95 },
  { name: "trees to 130 m", trees: 130, bushes: 50, ferns: 0, detail: 30, simple: 60 },
];

export interface FloraLevel extends EffectLevel {
  /** Share of the meadow's plants drawn, 0 to 1. */
  keep: number;
  /** Their distances, as a share of the richest. */
  reach: number;
}

/** Flowers, ferns, shrubs and litter, richest first. The film drew 35% of its meadow on phones. */
export const FLORA_LEVELS: FloraLevel[] = [
  { name: "every flower", keep: 1, reach: 1 },
  { name: "80% of the flowers", keep: 0.8, reach: 0.9 },
  { name: "55% of the flowers", keep: 0.55, reach: 0.75 },
  { name: "35% of the flowers", keep: 0.35, reach: 0.6 },
];

export interface CharacterLevel extends EffectLevel {
  /** Detailed model, posed every frame with feet on the ground, to this distance and number. */
  near: number;
  maxNear: number;
  /** Simple model beyond; posed every 2nd frame to `mid`, every 4th to `far`, every 8th after. */
  mid: number;
  far: number;
}

/**
 * People and animals, richest first. No level hides anyone: a lower one draws the simple model
 * sooner and poses distant characters less often. Where they stand is the same at every level.
 */
export const CHARACTER_LEVELS: CharacterLevel[] = [
  { name: "detailed to 45 m", near: 45, maxNear: 64, mid: 90, far: 160 },
  { name: "detailed to 30 m", near: 30, maxNear: 40, mid: 60, far: 120 },
  { name: "detailed to 18 m", near: 18, maxNear: 20, mid: 40, far: 80 },
  { name: "detailed to 10 m", near: 10, maxNear: 10, mid: 20, far: 50 },
];

/** A game's own characters, drawn from baked poses (slice 63). No level hides anyone. */
export interface BakedLevel extends EffectLevel {
  /** Every piece of the model to this distance, for so many at most; its larger pieces beyond. */
  near: number;
  maxNear: number;
  /** Feet follow the slope to this distance. */
  feet: number;
}
export const BAKED_LEVELS: BakedLevel[] = [
  { name: "whole to 70 m", near: 70, maxNear: 90, feet: 120 },
  { name: "whole to 45 m", near: 45, maxNear: 60, feet: 80 },
  { name: "whole to 25 m", near: 25, maxNear: 30, feet: 45 },
  { name: "whole to 12 m", near: 12, maxNear: 12, feet: 25 },
];

/**
 * Moving lights, richest first. Never off: a camp fire lights its surroundings on every device.
 * What drops is how many burn at once and how many cast shadows (the shadow-casting light budget).
 */
export const LIGHT_LEVELS: (EffectLevel & { lights: number; perCell: number; shadows: number; size: number; every: number })[] = [
  { name: "64 lights, 2 cast shadows", lights: 64, perCell: 8, shadows: 2, size: 512, every: 1 },
  { name: "48 lights, 1 casts shadows", lights: 48, perCell: 8, shadows: 1, size: 512, every: 1 },
  { name: "32 lights, 1 casts soft shadows", lights: 32, perCell: 6, shadows: 1, size: 256, every: 2 },
  { name: "16 lights, no shadows from them", lights: 16, perCell: 6, shadows: 0, size: 256, every: 2 },
];

export interface SurfaceLevel extends EffectLevel {
  /** Texels across each material's texture. */
  size: number;
  /** Relief catches the light. */
  relief: boolean;
  /** A second, larger reading of the same texture hides the repeat. */
  broad: boolean;
  /** Where close detail has faded into the ground's own colour, m. */
  reach: number;
  anisotropy: number;
}

/**
 * Surface materials, richest first. Every level keeps a texture on every surface; a lower one is
 * softer, flatter and nearer. All are one shader with different numbers, so a change never compiles.
 */
export const SURFACE_LEVELS: SurfaceLevel[] = [
  { name: "512 texels, relief", size: 512, relief: true, broad: true, reach: 160, anisotropy: 8 },
  { name: "256 texels, relief", size: 256, relief: true, broad: true, reach: 110, anisotropy: 4 },
  { name: "128 texels, relief", size: 128, relief: true, broad: false, reach: 80, anisotropy: 2 },
  { name: "64 texels, flat", size: 64, relief: false, broad: false, reach: 60, anisotropy: 1 },
];

export interface ParticleViewLevel extends EffectLevel {
  /** Most particles alive, the share of each effect drawn, the share of its distance, and the most bursts at once. */
  cap: number;
  share: number;
  range: number;
  bursts: number;
}

/**
 * Particles, richest first: fewer of each, sooner left out in the distance. The last level still
 * shows every effect near the player, and an important one (a hit) always reads.
 */
export const PARTICLE_LEVELS: ParticleViewLevel[] = [
  { name: "up to 4,096 particles", cap: 4096, share: 1, range: 1, bursts: 64 },
  { name: "up to 2,048 particles", cap: 2048, share: 0.6, range: 0.8, bursts: 48 },
  { name: "up to 1,024 particles", cap: 1024, share: 0.35, range: 0.6, bursts: 32 },
  { name: "up to 384 particles", cap: 384, share: 0.18, range: 0.4, bursts: 16 },
];

export interface WeatherLevel extends EffectLevel {
  /** Rain streaks in the air around the camera at full rain. */
  drops: number;
  /** Splashes on the ground and water at full rain. */
  splashes: number;
  /** Snowflakes in a blizzard, hailstones in the air, and hailstones bouncing. */
  flakes: number;
  stones: number;
  bounces: number;
  /** Wet ground: 0 darkens, 1 also reflects the sky, 2 adds puddles. */
  sheen: 0 | 1 | 2;
}

/**
 * How weather is drawn, richest first. There is no "off" and no level changes the weather itself:
 * light, fog, wet darkening, lying snow, floods and what is falling are the same world for
 * everyone; a lower level draws fewer streaks, flakes and stones, and plainer wet ground.
 */
export const WEATHER_LEVELS: WeatherLevel[] = [
  { name: "dense rain, splashes, puddles", drops: 7000, splashes: 900, flakes: 8000, stones: 2400, bounces: 700, sheen: 2 },
  { name: "rain, splashes, wet sheen", drops: 4500, splashes: 400, flakes: 5000, stones: 1500, bounces: 350, sheen: 1 },
  { name: "rain, wet sheen", drops: 2500, splashes: 0, flakes: 2800, stones: 800, bounces: 0, sheen: 1 },
  { name: "light rain, darker ground", drops: 1200, splashes: 0, flakes: 1400, stones: 400, bounces: 0, sheen: 0 },
];

export interface EffectSpec<L extends EffectLevel = EffectLevel> {
  id: string;
  label: string;
  levels: L[];
  /** The effect's level at each governor level (governor level 0 is the richest). */
  byGovernor: number[];
}

export interface VisualChange {
  t: number;
  effect: string;
  from: number;
  to: number;
  /** "governor", "pin", "unpin" or "reset". */
  cause: string;
  /** How the change was hidden (the governor's mask), when it followed the governor. */
  maskedBy?: string;
  reason: string;
}

export class VisualQuality {
  readonly effects = new Map<string, EffectSpec>();
  readonly log: VisualChange[] = [];
  private levels = new Map<string, number>();
  private pins = new Map<string, number>();
  private governor: number;
  /** Called with each change, after it is applied and logged. */
  onChange?: (change: VisualChange, spec: EffectSpec) => void;

  constructor(effects: EffectSpec[], governorLevel: number) {
    this.governor = governorLevel;
    for (const e of effects) this.add(e);
  }

  add(spec: EffectSpec): void {
    if (!spec.levels.length) throw new Error(`${spec.id}: an effect needs at least one level`);
    if (!spec.byGovernor.length) throw new Error(`${spec.id}: byGovernor is empty`);
    for (const l of spec.byGovernor) if (!(l >= 0 && l < spec.levels.length)) throw new Error(`${spec.id}: byGovernor names level ${l}, which does not exist`);
    this.effects.set(spec.id, spec);
    this.levels.set(spec.id, this.mapped(spec));
  }

  private mapped(spec: EffectSpec): number {
    const g = Math.max(0, Math.min(spec.byGovernor.length - 1, this.governor));
    return spec.byGovernor[g]!;
  }

  level(id: string): number {
    const l = this.levels.get(id);
    if (l === undefined) throw new Error(`unknown effect ${id}`);
    return l;
  }

  setting<L extends EffectLevel>(id: string): L {
    return this.effects.get(id)!.levels[this.level(id)] as L;
  }

  pinned(id: string): number | null {
    return this.pins.get(id) ?? null;
  }

  private move(id: string, to: number, t: number, cause: string, reason: string, maskedBy?: string): void {
    const from = this.level(id);
    if (from === to) return;
    this.levels.set(id, to);
    const spec = this.effects.get(id)!;
    const change: VisualChange = { t, effect: id, from, to, cause, reason, ...(maskedBy ? { maskedBy } : {}) };
    this.log.push(change);
    if (this.log.length > 500) this.log.splice(0, this.log.length - 500);
    this.onChange?.(change, spec);
  }

  /**
   * The governor's level changed (or was set). Call in the frame the governor applies it,
   * with its reason and mask. Pinned effects stay where they are.
   */
  follow(governorLevel: number, t: number, reason: string, maskedBy?: string): void {
    this.governor = governorLevel;
    for (const [id, spec] of this.effects) {
      if (this.pins.has(id)) continue;
      const to = this.mapped(spec);
      const name = spec.levels[to]!.name;
      this.move(id, to, t, "governor", `${spec.label} ${name}: detail level ${governorLevel + 1}. ${reason}`, maskedBy);
    }
  }

  /** Hold an effect at a level whatever the governor does (the player's choice). */
  pin(id: string, level: number, t: number): void {
    const spec = this.effects.get(id);
    if (!spec) throw new Error(`unknown effect ${id}`);
    if (!(level >= 0 && level < spec.levels.length)) throw new Error(`${id} has no level ${level}`);
    this.pins.set(id, level);
    this.move(id, level, t, "pin", `${spec.label} pinned to ${spec.levels[level]!.name}.`);
  }

  unpin(id: string, t: number): void {
    const spec = this.effects.get(id);
    if (!spec || !this.pins.delete(id)) return;
    this.move(id, this.mapped(spec), t, "unpin", `${spec.label} back to automatic: ${spec.levels[this.mapped(spec)]!.name}.`);
  }

  /** Remove every pin; every effect follows the governor again. */
  reset(t: number): void {
    const pinned = [...this.pins.keys()];
    this.pins.clear();
    for (const id of pinned) {
      const spec = this.effects.get(id)!;
      this.move(id, this.mapped(spec), t, "reset", `${spec.label} reset to automatic: ${spec.levels[this.mapped(spec)]!.name}.`);
    }
  }

  /** Where every effect is and why, for a panel or a benchmark. */
  inspect(): { id: string; label: string; level: number; name: string; pinned: boolean; why: string }[] {
    return [...this.effects.values()].map((spec) => {
      const level = this.level(spec.id);
      const last = [...this.log].reverse().find((c) => c.effect === spec.id);
      return { id: spec.id, label: spec.label, level, name: spec.levels[level]!.name, pinned: this.pins.has(spec.id), why: last?.reason ?? `${spec.label} ${spec.levels[level]!.name}: starting detail level ${this.governor + 1}.` };
    });
  }
}

/** The subset of WebGL 2 the timer needs (so it can be tested without a GPU). */
export interface TimerGL {
  getExtension(name: string): any;
  createQuery(): any;
  deleteQuery(q: any): void;
  beginQuery(target: number, q: any): void;
  endQuery(target: number): void;
  getQueryParameter(q: any, pname: number): any;
  getParameter(pname: number): any;
  QUERY_RESULT_AVAILABLE: number;
  QUERY_RESULT: number;
}

/**
 * GPU time of what is drawn between begin() and end(), read a few frames later without
 * stalling. Results from a disjoint period (the GPU was interrupted) are thrown away and
 * counted. Without the extension it reports available = false and measures nothing.
 */
export class GpuTimer {
  readonly available: boolean;
  private gl: TimerGL | null;
  private ext: any;
  private pending: { q: any; tag: string }[] = [];
  private active: { q: any; tag: string } | null = null;
  readonly results: { tag: string; ms: number }[] = [];
  disjoint = 0;
  /** Queries dropped because too many were still waiting (the GPU fell far behind). */
  dropped = 0;

  constructor(gl: TimerGL | null | undefined) {
    this.gl = gl ?? null;
    this.ext = this.gl?.getExtension("EXT_disjoint_timer_query_webgl2") ?? null;
    this.available = !!this.ext;
  }

  begin(tag: string): void {
    if (!this.available || this.active) return;
    if (this.pending.length >= 16) {
      this.dropped++;
      return;
    }
    const q = this.gl!.createQuery();
    this.gl!.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = { q, tag };
  }

  end(): void {
    if (!this.active) return;
    this.gl!.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  /** Collect finished queries, oldest first. Returns how many arrived. */
  poll(): number {
    if (!this.available) return 0;
    const gl = this.gl!;
    let n = 0;
    while (this.pending.length) {
      const p = this.pending[0]!;
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
      const ns = gl.getQueryParameter(p.q, gl.QUERY_RESULT);
      gl.deleteQuery(p.q);
      if (disjoint) {
        this.disjoint++;
        continue;
      }
      this.results.push({ tag: p.tag, ms: ns / 1e6 });
      n++;
    }
    if (this.results.length > 20000) this.results.splice(0, this.results.length - 20000);
    return n;
  }

  /** Results for one tag (and clear them). */
  take(tag: string): number[] {
    const out: number[] = [];
    for (let i = this.results.length - 1; i >= 0; i--) {
      if (this.results[i]!.tag === tag) {
        out.unshift(this.results[i]!.ms);
        this.results.splice(i, 1);
      }
    }
    return out;
  }
}
