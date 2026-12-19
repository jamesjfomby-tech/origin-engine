/**
 * The plants between the blades (slice 58): flowers, ferns, reeds, shrubs, litter and whatever else
 * a game names, on the same rules as the resident grass and the trees: world-anchored cells, made
 * once from their coordinates, nearest first, never reshuffled, in workers where there are any.
 *
 * Where they grow comes from one of two places:
 *  - a list of species (FloraSpecies), each growing in patches of its own over the surface;
 *  - the game's surface module: flora(cx, cz) hands over every plant of a cell.
 * Either way a cell holds numbers only, so a worker and the page make the same bytes.
 */
import type { FloraSite } from "../../terrain/src/surface.ts";
import { PlantField, type PlantBuilder, type PlantSkips } from "./plants.ts";

/** Floats per plant: species, x, y, z, width, height, depth, yaw, phase, r, g, b, range, flags, flex, slope x, slope z. */
export const FLORA_STRIDE = 17;
export const FLORA_WET = 1, FLORA_GLOW = 2;

/** A species that grows by itself. Plain data: it is sent to the workers. */
export interface FloraSpecies {
  name: string;
  /** Plants in a 16 m cell where it grows fully. */
  perCell: number;
  /** Height range, m. */
  height: [number, number];
  /** Width as a share of the height. Default 0.6. */
  width?: number;
  /** Linear RGB colours, one picked per plant. Default: the model's own. */
  colors?: [number, number, number][];
  /** Size of its patches, m, and roughly the share of the land they cover. */
  patch?: number;
  cover?: number;
  /** Drawn to this distance, m. */
  range?: number;
  /** How far it bends in the wind: 0 is a rock. */
  flex?: number;
}

export interface FloraRecipe {
  cellSize: number;
  seed: number;
  species: readonly FloraSpecies[];
  /** Names the numbers in a cell stand for: the species above, or the game's. */
  names: readonly string[];
  height: (x: number, z: number) => number;
  /** 0 to 1: where the meadow grows at all. */
  density: (x: number, z: number) => number;
  sites?: ((cx: number, cz: number) => readonly FloraSite[]) | null;
}

function hash(x: number, z: number, i: number, seed: number): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(i | 0, 1103515245) ^ Math.imul(seed | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
const fade = (t: number) => t * t * (3 - 2 * t);
function noise(x: number, z: number, seed: number): number {
  const xi = Math.floor(x), zi = Math.floor(z), fx = fade(x - xi), fz = fade(z - zi);
  const a = hash(xi, zi, 0, seed), b = hash(xi + 1, zi, 0, seed), c = hash(xi, zi + 1, 0, seed), d = hash(xi + 1, zi + 1, 0, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

/** The plants of one cell. Depends only on the cell, the seed and the ground. */
export function generateFlora(cx: number, cz: number, o: FloraRecipe): { plants: Float32Array; count: number; skipped: PlantSkips } {
  const out: number[] = [], s = o.cellSize, skipped = { excluded: 0, edited: 0, steep: 0 };
  if (o.sites) {
    for (const p of o.sites(cx, cz)) {
      const k = o.names.indexOf(p.species);
      if (k < 0) throw new Error(`The game's flora() names "${p.species}", which is not one of its species: ${o.names.join(", ")}.`);
      const c = p.color ?? [1, 1, 1];
      out.push(
        k, p.x, p.y ?? o.height(p.x, p.z), p.z, p.width, p.height, p.depth ?? p.width, p.yaw ?? 0, p.phase ?? 0, c[0], c[1], c[2],
        p.range ?? 60, (p.wetOnly ? FLORA_WET : 0) + (p.glow ? FLORA_GLOW : 0), p.flex ?? 1, p.slopeX ?? 0, p.slopeZ ?? 0,
      );
    }
    return { plants: new Float32Array(out), count: out.length / FLORA_STRIDE, skipped };
  }
  const share = (s * s) / 256;
  o.species.forEach((sp, j) => {
    const k = o.names.indexOf(sp.name), seed = o.seed + 101 * (j + 1), n = Math.round(sp.perCell * share), cover = sp.cover ?? 0.35, size = sp.patch ?? 22;
    for (let i = 0; i < n; i++) {
      const x = (cx + hash(cx, cz, i * 5, seed)) * s, z = (cz + hash(cx, cz, i * 5 + 1, seed)) * s;
      // Patches with soft edges: noise above a threshold set by `cover`.
      const p = fade(Math.min(1, Math.max(0, (noise(x / size, z / size, seed) - (0.72 - 0.55 * cover)) / 0.14)));
      if (hash(cx, cz, i * 5 + 2, seed) >= p) continue;
      if (hash(cx, cz, i * 5 + 3, seed) >= o.density(x, z)) { skipped.excluded++; continue; }
      const f = hash(cx, cz, i * 5 + 4, seed), h = sp.height[0] + (sp.height[1] - sp.height[0]) * f, w = h * (sp.width ?? 0.6);
      const c = sp.colors?.[Math.floor(hash(cz, cx, i, seed) * sp.colors.length)] ?? [1, 1, 1];
      out.push(
        k, x, o.height(x, z), z, w, h, w, hash(cz, cx, i + 7000, seed) * Math.PI * 2, hash(cz, cx, i + 9000, seed), c[0]!, c[1]!, c[2]!,
        sp.range ?? 60, 0, sp.flex ?? 1, o.height(x + 0.5, z) - o.height(x - 0.5, z), o.height(x, z + 0.5) - o.height(x, z - 0.5),
      );
    }
  });
  return { plants: new Float32Array(out), count: out.length / FLORA_STRIDE, skipped };
}

/** The same resident cells as the trees', holding FLORA_STRIDE floats per plant. */
export class FloraField extends PlantField {
  readonly names: readonly string[];
  private recipe: FloraRecipe;

  constructor(recipe: FloraRecipe, radius = 80, builder?: PlantBuilder) {
    super({ forest: { seed: recipe.seed }, height: recipe.height, cellSize: recipe.cellSize, radius, builder });
    this.recipe = recipe;
    this.names = recipe.names;
  }

  protected override generate(cx: number, cz: number): { plants: Float32Array; count: number; skipped: PlantSkips } {
    return generateFlora(cx, cz, this.recipe);
  }
}

/** The film's meadow. Heights in m, colours linear. */
export const MEADOW_FLORA: readonly FloraSpecies[] = [
  { name: "sunflower", perCell: 9, height: [1.1, 1.9], width: 0.5, patch: 34, cover: 0.2, range: 95, flex: 0.5 },
  { name: "lupine", perCell: 42, height: [0.5, 0.95], width: 0.45, patch: 20, cover: 0.32, range: 60, flex: 0.8, colors: [[0.16, 0.09, 0.5], [0.3, 0.1, 0.46], [0.5, 0.16, 0.36]] },
  { name: "poppy", perCell: 52, height: [0.32, 0.6], width: 0.55, patch: 16, cover: 0.3, range: 50, flex: 1, colors: [[0.66, 0.045, 0.02], [0.75, 0.11, 0.02]] },
  { name: "yarrow", perCell: 38, height: [0.35, 0.65], width: 0.6, patch: 18, cover: 0.34, range: 50, flex: 0.8, colors: [[0.75, 0.72, 0.6], [0.72, 0.5, 0.1]] },
  { name: "fern", perCell: 14, height: [0.4, 0.75], width: 1.3, patch: 14, cover: 0.2, range: 60, flex: 0.6 },
  { name: "bush", perCell: 2, height: [0.7, 1.3], width: 1.25, patch: 30, cover: 0.25, range: 80, flex: 0.2 },
];
