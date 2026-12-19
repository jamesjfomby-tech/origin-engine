/**
 * Moving lights (slice 47): camp fires, lanterns, spells and sparks, as data. No drawing here; the
 * renderer (packages/renderer/src/lights.ts) puts the result on every lit surface.
 *
 *  - A game says each frame which lights there are (set) and what flashed (flash). The field picks
 *    the ones that matter most to the viewer, up to the level's cap, and eases the rest out, so a
 *    light never pops. A light not set for a frame goes out the same way.
 *  - The picked lights are sorted into a grid of 4 m columns around the viewer. A pixel reads only
 *    its own column's list, the strongest first, so its cost follows how many lights reach it and
 *    not how many there are. The grid lies in the world, so the mirrored view in a lake uses it too.
 *  - A few lights may cast shadows. A place is handed over only while its shadow is faded out.
 *  - Flicker is a formula of the clock. It never goes dark, and flash lights start at most three
 *    times a second, so nothing strobes.
 */
import { hexToLinear } from "../../terrain/src/surface.ts";

export interface LightKind {
  name: string;
  color: string;
  /** Strength in candela, on the scale where the moon is about 1.4. */
  power: number;
  /** Reaches nothing beyond this, m. */
  radius: number;
  /** Depth of the flicker, 0 to 0.35 of the strength, and how fast it goes. */
  flicker: number;
  pace: number;
  /** How far the source wanders, m: what makes a fire's shadows dance. */
  sway: number;
  /** Who is kept when there is no room: the higher. */
  weight: number;
  /** May cast shadows. */
  casts: boolean;
  /** Gets no brighter closer than this, m: for a light held at arm's length. Not for lights that cast. */
  soft?: number;
  /** Above 0: a flash, gone after this many seconds. */
  life?: number;
}

/** The lights the showcase uses. A game adds its own rows. */
export const LIGHT_KINDS: readonly LightKind[] = [
  { name: "camp fire", color: "#ff8a3c", power: 30, radius: 17, flicker: 0.28, pace: 1, sway: 0.05, weight: 4, casts: true },
  { name: "lantern", color: "#ffbe6a", power: 8, radius: 10, flicker: 0.06, pace: 0.7, sway: 0, weight: 1, casts: true },
  { name: "carried lantern", color: "#ffc888", power: 6, radius: 9, flicker: 0.05, pace: 0.8, sway: 0, weight: 1.5, casts: false, soft: 1.7 },
  { name: "spell", color: "#6fa4ff", power: 16, radius: 12, flicker: 0.12, pace: 2, sway: 0, weight: 3, casts: true },
  { name: "spell burst", color: "#8fb8ff", power: 34, radius: 15, flicker: 0, pace: 1, sway: 0, weight: 5, casts: false, life: 0.55 },
  { name: "spark", color: "#ffd09a", power: 9, radius: 7, flicker: 0, pace: 1, sway: 0, weight: 2, casts: false, life: 0.2 },
];

/** Lights of a town (slice 66). */
export const ZONE_LIGHTS: readonly LightKind[] = [
  { name: "window", color: "#ffb45e", power: 5, radius: 8, flicker: 0.02, pace: 0.4, sway: 0, weight: 0.8, casts: false, soft: 0.8 },
  { name: "street lantern", color: "#ffc27a", power: 11, radius: 13, flicker: 0.04, pace: 0.6, sway: 0, weight: 1.2, casts: true },
  { name: "forge", color: "#ff7a2e", power: 40, radius: 20, flicker: 0.22, pace: 0.9, sway: 0.04, weight: 4, casts: true },
  { name: "glow", color: "#7fe8ff", power: 7, radius: 11, flicker: 0.03, pace: 0.25, sway: 0, weight: 1, casts: false, soft: 1 },
  { name: "game", color: "#ffffff", power: 1, radius: 10, flicker: 0, pace: 1, sway: 0, weight: 1.5, casts: false },
];

export interface LightLevel {
  name: string;
  /** Most lights at once. */
  lights: number;
  /** Most that one 4 m column lists. */
  perCell: number;
  /** Lights that cast shadows, their map size in texels, and one of them is redrawn every how many frames. */
  shadows: number;
  size: number;
  every: number;
}

export const MAX_LIGHTS = 64;
export const LIGHT_CELL = 4;
export const LIGHT_GRID = 64;
export const CELL_LIGHTS = 8;
/** Most lights that can cast shadows at any level. */
export const MAX_SHADOW_LIGHTS = 2;
/** Shadows of lights further away than this are not worth drawing, m. */
const SHADOW_RANGE = 45;
/** Flash lights started in any one second, at most. */
export const MAX_FLASHES = 3;
const FADE = 0.25;
const PAD = 0.3;
const EXTENT = (LIGHT_GRID / 2 - 1) * LIGHT_CELL;

interface Lit {
  id: string;
  kind: LightKind;
  color: [number, number, number];
  x: number; y: number; z: number;
  /** Its own reach, m; the kind's unless the game gave one. */
  radius: number;
  amount: number;
  seed: number;
  seen: number;
  born: number;
  important: boolean;
  score: number;
  /** From the viewer, m. */
  d: number;
  /** 0 out, 1 fully on. Only lights above 0 hold a row. */
  shown: number;
  row: number;
  /** Where it was when the grid was made. */
  gx: number; gz: number;
}

export interface ShadowPlace {
  /** Row of the light here, or -1. */
  row: number;
  /** Shadow strength, 0 to 1. */
  strength: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const finite = Number.isFinite;

/** Strength over time, around 1: three slow waves that never line up, never below 1 - 1.2 × depth. */
export function flickerAt(kind: LightKind, t: number, seed: number): number {
  if (!kind.flicker) return 1;
  const s = t * kind.pace + seed * 17.3;
  return 1 + kind.flicker * (0.5 * Math.sin(s * 7.1) + 0.4 * Math.sin(s * 12.7 + 1.3) + 0.3 * Math.sin(s * 19.9 + seed * 5));
}

export class LightField {
  readonly kinds: readonly LightKind[];
  /** Two RGBA texels per row: place and radius; colour times strength, then -1 or -2 for the first or second shadow place, or the kind's `soft`. */
  readonly data = new Float32Array(MAX_LIGHTS * 8);
  /** Per column, up to eight row numbers plus one, strongest first; 0 ends the list. */
  readonly grid = new Uint8Array(LIGHT_GRID * LIGHT_GRID * CELL_LIGHTS);
  /** World x and z of the grid's corner. */
  readonly origin: [number, number] = [0, 0];
  /** The grid changed in the last update. */
  gridChanged = false;
  places: ShadowPlace[] = [];
  /** 0 in daylight, 1 at night. Under the sun a lantern's shadow cannot be seen, so none is drawn. */
  night = 1;
  readonly stats = { known: 0, shown: 0, reaching: 0, waiting: 0, crowded: 0, flashes: 0, heldFlashes: 0, invalid: 0, gridBuilds: 0 };
  private level: LightLevel;
  private lights = new Map<string, Lit>();
  private rows: (Lit | null)[] = new Array(MAX_LIGHTS).fill(null);
  private strength = new Float32Array(LIGHT_GRID * LIGHT_GRID * CELL_LIGHTS);
  private holders: (Lit | null)[] = [];
  private flashTimes: number[] = [];
  /** Kept between frames, so a frame allocates nothing. */
  private order: Lit[] = [];
  private best: Lit[] = [];
  private worth = new Float64Array(MAX_SHADOW_LIGHTS);
  private flashId = 0;
  private tick = 0;
  private now = 0;
  private stale = true;

  constructor(level: LightLevel, kinds: readonly LightKind[] = LIGHT_KINDS) {
    this.kinds = kinds;
    this.level = level;
    this.setLevel(level);
  }

  setLevel(level: LightLevel): void {
    this.level = level;
    this.stale = true;
    const n = Math.max(0, Math.min(MAX_SHADOW_LIGHTS, level.shadows));
    while (this.places.length < n) { this.places.push({ row: -1, strength: 0 }); this.holders.push(null); }
    this.places.length = this.holders.length = n;
  }

  private kind(name: string): LightKind {
    for (let i = 0; i < this.kinds.length; i++) if (this.kinds[i]!.name === name) return this.kinds[i]!;
    throw new Error(`There is no light called "${name}".`);
  }

  /** This light is here this frame. Call every frame it burns; `amount` scales its strength, `own` gives it a colour (linear) and a reach of its own. */
  set(id: string, kind: string, x: number, y: number, z: number, amount = 1, important = false, own?: { color?: readonly [number, number, number]; radius?: number }): void {
    const k = this.kind(kind);
    if (!finite(x) || !finite(y) || !finite(z) || !finite(amount)) { this.stats.invalid++; return; }
    let l = this.lights.get(id);
    if (!l || l.kind !== k) {
      let h = 7;
      for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
      if (l && l.row >= 0) this.rows[l.row] = null;
      l = { id, kind: k, color: hexToLinear(k.color), radius: k.radius, x, y, z, amount: 0, seed: (h % 997) / 997, seen: 0, born: this.now, important, score: 0, d: 0, shown: 0, row: -1, gx: 1e9, gz: 1e9 };
      this.lights.set(id, l);
      this.stale = true;
    }
    if (own?.color) for (let a = 0; a < 3; a++) l.color[a] = own.color[a]!;
    if (own?.radius && finite(own.radius)) l.radius = Math.min(40, Math.max(1, own.radius));
    l.x = x; l.y = y; l.z = z; l.amount = Math.max(0, amount); l.important = important; l.seen = this.tick + 1;
  }

  /** A short light at a moment: a blow, a burst. Returns false when held back (three a second). */
  flash(kind: string, x: number, y: number, z: number, amount = 1, important = false): boolean {
    const k = this.kind(kind);
    if (!k.life) throw new Error(`"${kind}" is not a flash.`);
    if (!finite(x) || !finite(y) || !finite(z) || !finite(amount)) { this.stats.invalid++; return false; }
    this.flashTimes = this.flashTimes.filter((t) => this.now - t < 1 && t <= this.now);
    if (this.flashTimes.length >= MAX_FLASHES) { this.stats.heldFlashes++; return false; }
    this.flashTimes.push(this.now);
    this.stats.flashes++;
    this.set(`flash ${this.flashId++}`, kind, x, y, z, amount, important);
    return true;
  }

  /** Pick, ease and sort. `now` in seconds. Call once a frame, after set and flash. */
  update(now: number, dt: number, x: number, y: number, z: number): void {
    const level = this.level, cap = Math.min(MAX_LIGHTS, level.lights), step = dt / FADE;
    this.tick++;
    this.now = now;
    this.gridChanged = false;
    const order = this.order;
    let n = 0;
    for (const l of this.lights.values()) {
      const life = l.kind.life;
      const over = life ? now - l.born >= life || now < l.born : l.seen < this.tick;
      if (over) l.amount = life ? 0 : l.amount;
      const d = Math.sqrt((l.x - x) ** 2 + (l.y - y) ** 2 + (l.z - z) ** 2);
      l.d = d;
      const gone = over || l.amount <= 0 || d > EXTENT;
      // How bright it is, seen from here; a light already shown is kept a little longer.
      l.score = gone ? 0 : (l.kind.power * l.amount * l.kind.weight * (l.important ? 8 : 1) * (l.shown > 0 ? 1.25 : 1)) / (1 + (d / l.radius) ** 2);
      if (gone && l.shown <= 0 && over) { this.lights.delete(l.id); continue; }
      if (life && over) { l.shown = 0; this.drop(l); this.lights.delete(l.id); continue; }
      order[n++] = l;
    }
    if (order.length !== n) order.length = n;
    // Shorter than a sort() for a few dozen, and nothing is allocated.
    for (let i = 1; i < n; i++) {
      const l = order[i]!;
      let k = i - 1;
      for (; k >= 0 && (l.score > order[k]!.score || (l.score === order[k]!.score && l.id < order[k]!.id)); k--) order[k + 1] = order[k]!;
      order[k + 1] = l;
    }
    let held = 0, waiting = 0;
    for (let i = 0; i < this.rows.length; i++) if (this.rows[i]) held++;
    for (let i = order.length - 1; i >= 0; i--) {
      const l = order[i]!;
      if (i < cap && l.score > 0) continue;
      if (l.shown > 0) l.shown = Math.max(0, l.shown - step);
      if (l.shown <= 0 && l.row >= 0) { this.drop(l); held--; }
      if (l.score > 0) waiting++;
    }
    for (let i = 0; i < Math.min(cap, order.length); i++) {
      const l = order[i]!;
      if (l.score <= 0) break;
      if (l.row < 0) {
        if (held >= cap) { waiting++; continue; } // a place frees when the light leaving it has faded
        l.row = this.rows.indexOf(null);
        this.rows[l.row] = l;
        held++;
        this.stale = true;
      }
      l.shown = l.kind.life ? 1 : Math.min(1, l.shown + step);
    }
    this.givePlaces(order, step);

    // Rows for the shader.
    const D = this.data;
    let shown = 0;
    for (let i = 0; i < MAX_LIGHTS; i++) {
      const l = this.rows[i], o = i * 8;
      if (!l) { D.fill(0, o, o + 8); continue; }
      shown++;
      const k = l.kind, t = now + l.seed * 50, age = now - l.born;
      const d = Math.sqrt((l.x - x) ** 2 + (l.z - z) ** 2), edge = clamp01((EXTENT - d) / 16);
      const pulse = k.life ? clamp01(age / 0.03) * (1 - clamp01(age / k.life)) ** 2 : flickerAt(k, now, l.seed);
      const s = k.power * l.amount * l.shown * l.shown * (3 - 2 * l.shown) * edge * pulse;
      D[o] = l.x + k.sway * Math.sin(t * 8.3); D[o + 1] = l.y + k.sway * Math.sin(t * 11.9); D[o + 2] = l.z + k.sway * Math.cos(t * 9.7); D[o + 3] = l.radius;
      for (let a = 0; a < 3; a++) D[o + 4 + a] = l.color[a]! * s;
      const place = this.holders.indexOf(l);
      D[o + 7] = place >= 0 ? -1 - place : k.soft ?? 0;
      if (Math.sqrt((l.x - l.gx) ** 2 + (l.z - l.gz) ** 2) > PAD - k.sway * 1.5) this.stale = true;
    }
    const ox = (Math.floor(x / LIGHT_CELL) - LIGHT_GRID / 2) * LIGHT_CELL, oz = (Math.floor(z / LIGHT_CELL) - LIGHT_GRID / 2) * LIGHT_CELL;
    if (ox !== this.origin[0] || oz !== this.origin[1]) this.stale = true;
    this.origin[0] = ox; this.origin[1] = oz;
    if (this.stale) this.build();
    const st = this.stats;
    st.known = this.lights.size; st.shown = shown; st.waiting = waiting;
  }

  private drop(l: Lit): void {
    if (l.row < 0) return;
    const place = this.holders.indexOf(l);
    if (place >= 0) { this.holders[place] = null; this.places[place]!.row = -1; this.places[place]!.strength = 0; }
    this.rows[l.row] = null;
    l.row = -1;
    this.stale = true;
  }

  private givePlaces(order: Lit[], step: number): void {
    const n = this.places.length;
    if (!n) return;
    // The best few, strongest first; one already holding a place is preferred by 40%.
    const best = this.best, worth = this.worth;
    let m = 0;
    if (this.night >= 0.15) for (let i = 0; i < order.length; i++) {
      const l = order[i]!;
      if (l.row < 0 || !l.kind.casts || l.score <= 0 || l.d >= SHADOW_RANGE) continue;
      const w = l.score * (this.holders.includes(l) ? 1.4 : 1);
      if (m === n && w <= worth[m - 1]!) continue;
      let k = m < n ? m++ : m - 1;
      for (; k > 0 && worth[k - 1]! < w; k--) { worth[k] = worth[k - 1]!; best[k] = best[k - 1]!; }
      worth[k] = w; best[k] = l;
    }
    if (best.length !== m) best.length = m;
    for (let i = 0; i < n; i++) {
      const p = this.places[i]!, h = this.holders[i];
      if (h && best.includes(h)) p.strength = Math.min(1, p.strength + step);
      else if (h) {
        p.strength = Math.max(0, p.strength - step);
        if (p.strength <= 0) { this.holders[i] = null; p.row = -1; }
      }
      if (!this.holders[i]) {
        let next: Lit | null = null;
        for (let k = 0; k < m && !next; k++) if (!this.holders.includes(best[k]!)) next = best[k]!;
        if (next) { this.holders[i] = next; p.row = next.row; p.strength = 0; }
      }
    }
  }

  /** List each light in the columns it reaches. */
  private build(): void {
    const g = this.grid, s = this.strength, per = Math.max(0, Math.min(CELL_LIGHTS, this.level.perCell)), [ox, oz] = this.origin;
    g.fill(0); s.fill(0);
    let crowded = 0, reaching = 0;
    for (const l of this.rows) {
      if (!l) continue;
      l.gx = l.x; l.gz = l.z;
      const r = l.radius + PAD, peak = l.kind.power * l.amount;
      const x0 = Math.max(0, Math.floor((l.x - r - ox) / LIGHT_CELL)), x1 = Math.min(LIGHT_GRID - 1, Math.floor((l.x + r - ox) / LIGHT_CELL));
      const z0 = Math.max(0, Math.floor((l.z - r - oz) / LIGHT_CELL)), z1 = Math.min(LIGHT_GRID - 1, Math.floor((l.z + r - oz) / LIGHT_CELL));
      for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
        const ax = ox + cx * LIGHT_CELL, az = oz + cz * LIGHT_CELL;
        const dx = Math.max(ax - l.x, 0, l.x - ax - LIGHT_CELL), dz = Math.max(az - l.z, 0, l.z - az - LIGHT_CELL), d2 = dx * dx + dz * dz;
        if (d2 > r * r) continue;
        const c = (cz * LIGHT_GRID + cx) * CELL_LIGHTS, v = (peak / (1 + d2)) * (1 - d2 / (r * r)) ** 2 + 1e-9;
        reaching++;
        if (per === 0 || s[c + per - 1]! > 0) crowded++;
        if (per === 0 || v <= s[c + per - 1]!) continue;
        let i = per - 1;
        for (; i > 0 && s[c + i - 1]! < v; i--) { s[c + i] = s[c + i - 1]!; g[c + i] = g[c + i - 1]!; }
        s[c + i] = v; g[c + i] = l.row + 1;
      }
    }
    this.stale = false;
    this.gridChanged = true;
    this.stats.crowded = crowded;
    this.stats.reaching = reaching;
    this.stats.gridBuilds++;
  }
}
