/**
 * Surface: a world's ground described as plain data.
 *
 * Height, ground colour and grass density used to be closures written by the game. A
 * closure cannot be sent to a Web Worker, so the world is described by a small serializable
 * spec instead, and the same functions are rebuilt from it on whichever thread needs them.
 * Main thread and worker therefore produce identical vertices and blades.
 */
import { sampleHeight } from "./index.ts";

export interface SurfaceSpec {
  seed: number;
  /** sRGB hex colours by altitude band. */
  palette?: { low: string; mid: string; gold: string; rock: string; snow: string };
  /** Grass grows fully below sparseAbove, at sparseDensity up to bareAbove, and not above it. */
  grass?: { sparseAbove: number; bareAbove: number; sparseDensity: number };
}

export const DEFAULT_PALETTE = { low: "#3f6b34", mid: "#7c8f3e", gold: "#b39a52", rock: "#6d5c66", snow: "#e9e2ea" };
export const DEFAULT_GRASS = { sparseAbove: 12, bareAbove: 20, sparseDensity: 0.4 };

/** sRGB hex to linear RGB, the space renderers expect for vertex colours. */
export function hexToLinear(hex: string): [number, number, number] {
  const v = parseInt(hex.replace("#", ""), 16);
  const ch = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return [ch((v >> 16) & 255), ch((v >> 8) & 255), ch(v & 255)];
}

/** Height bands of the ground's colours and materials: offset and width, m. Colour and texture share them. */
export const SURFACE_BANDS = { mid: [18, 26], gold: [-4, 14], rock: [-18, 10], snow: [-32, 8] } as const;
/** Moves the bands up and down across the land, so no line follows a height exactly. */
export const surfaceWave = (x: number, z: number) => Math.sin(x * 0.05 + z * 0.031) * 2 + Math.sin(x * 0.17 - z * 0.13);

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function surfaceHeight(spec: SurfaceSpec): (x: number, z: number) => number {
  const seed = spec.seed;
  return (x, z) => sampleHeight(x, z, seed);
}

export function surfaceColor(spec: SurfaceSpec): (x: number, y: number, z: number) => [number, number, number] {
  const p = spec.palette ?? DEFAULT_PALETTE;
  const low = hexToLinear(p.low);
  const mid = hexToLinear(p.mid);
  const gold = hexToLinear(p.gold);
  const rock = hexToLinear(p.rock);
  const snow = hexToLinear(p.snow);
  return (x, y, z) => {
    const n = surfaceWave(x, z), B = SURFACE_BANDS;
    const t1 = clamp01((y + B.mid[0] + n) / B.mid[1]);
    const t2 = clamp01((y + B.gold[0] + n) / B.gold[1]);
    const t3 = clamp01((y + B.rock[0] + n) / B.rock[1]);
    const t4 = clamp01((y + B.snow[0] + n) / B.snow[1]);
    const out: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      let c = low[i]! + (mid[i]! - low[i]!) * t1;
      c += (gold[i]! - c) * t2;
      c += (rock[i]! - c) * t3;
      c += (snow[i]! - c) * t4;
      out[i] = c;
    }
    return out;
  };
}

export function surfaceGrassDensity(spec: SurfaceSpec): (x: number, z: number) => number {
  const g = spec.grass ?? DEFAULT_GRASS;
  const height = surfaceHeight(spec);
  return (x, z) => {
    const y = height(x, z);
    return y > g.bareAbove ? 0 : y > g.sparseAbove ? g.sparseDensity : 1;
  };
}

export function makeSurface(spec: SurfaceSpec) {
  return { spec, height: surfaceHeight(spec), color: surfaceColor(spec), density: surfaceGrassDensity(spec) };
}

/** One plant a game places itself. `kind` is a plant kind of the engine ("conifer", "broadleaf", "bush", "fern"). */
export interface PlantSite {
  kind: string;
  x: number;
  z: number;
  /** Ground height; asked of the surface when left out. */
  y?: number;
  /** Height, m. */
  scale: number;
  yaw?: number;
  phase?: number;
}

/** One low plant, stone or fallen leaf a game places itself (slice 58). `species` is one of its flora names. */
export interface FloraSite {
  species: string;
  x: number;
  z: number;
  y?: number;
  /** Size, m: the model is about one unit wide, high and deep. */
  width: number;
  height: number;
  depth?: number;
  yaw?: number;
  /** 0 to 1: sets it apart from its neighbours; the highest go first at a lower detail level. */
  phase?: number;
  /** Linear RGB, multiplied with the model's own. */
  color?: readonly [number, number, number];
  /** Drawn to this distance, m. */
  range?: number;
  /** Only there when the ground is wet. */
  wetOnly?: boolean;
  /** Shines at night. */
  glow?: boolean;
  /** 0 stands still in the wind. */
  flex?: number;
  /** Rise of the ground per metre, so a wide plant lies on a slope. */
  slopeX?: number;
  slopeZ?: number;
}

/**
 * A game's own ground, as a plain ES module (slice 54): the game's terrain code, not a spec of
 * ours. The same module is imported by the page and by the game's worker, and every function
 * must depend only on its arguments, so both threads make the same bytes.
 */
export interface GameSurface {
  height(x: number, z: number): number;
  /** Linear RGB of the ground at a point. */
  color(x: number, y: number, z: number): [number, number, number];
  /** How densely a species grows, 0 (bare) to 1. Asked for "grass", "bush", "fern" and, for the far forest, "tree" and, with sheds, "deciduous": the share of its trees that lose their leaves. Default: 1 for grass, 0 for the rest. */
  density?(species: string, x: number, z: number): number;
  /** Linear RGB of the far forest, for a game whose trees are not green. Red above half of green is read as trees that shed. Default: by the share of deciduous trees. */
  canopy?(x: number, z: number): readonly [number, number, number];
  /** True when density() answers for "deciduous". */
  sheds?: boolean;
  /** The trees of one cell, placed by the game. Cells are the plant field's cells. */
  trees?(cx: number, cz: number): readonly PlantSite[];
  /** Everything of one meadow cell but the blades, placed by the game. Cells are the meadow's cells. */
  flora?(cx: number, cz: number): readonly FloraSite[];
}

/** Names a game surface in a job: a module cannot be sent to a worker, its name can. */
export interface GameSurfaceRef {
  game: string;
}

/** What a generation job needs to know about the ground. */
export type WorldSpec = SurfaceSpec | GameSurfaceRef;

export interface ResolvedSurface {
  height(x: number, z: number): number;
  color(x: number, y: number, z: number): [number, number, number];
  /** Grass. */
  density(x: number, z: number): number;
  species(name: string, x: number, z: number): number;
  trees: ((cx: number, cz: number) => readonly PlantSite[]) | null;
  flora: ((cx: number, cz: number) => readonly FloraSite[]) | null;
  sheds: boolean;
  canopy: ((x: number, z: number) => readonly [number, number, number]) | null;
}

/** A game module with its defaults filled in. Throws with the missing name if it is not a surface. */
export function gameSurface(module: GameSurface): ResolvedSurface {
  for (const name of ["height", "color"] as const) if (typeof module?.[name] !== "function") throw new Error(`The game surface has no ${name}() function.`);
  const species = (name: string, x: number, z: number) => (module.density ? module.density(name, x, z) : name === "grass" ? 1 : 0);
  return {
    height: (x, z) => module.height(x, z),
    color: (x, y, z) => module.color(x, y, z),
    density: (x, z) => species("grass", x, z),
    species,
    trees: module.trees ? (cx, cz) => module.trees!(cx, cz) : null,
    sheds: !!module.sheds && !!module.density,
    canopy: module.canopy ? (x, z) => module.canopy!(x, z) : null,
    flora: module.flora ? (cx, cz) => module.flora!(cx, cz) : null,
  };
}
