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
    const n = Math.sin(x * 0.05 + z * 0.031) * 2 + Math.sin(x * 0.17 - z * 0.13);
    const t1 = clamp01((y + 18 + n) / 26);
    const t2 = clamp01((y - 4 + n) / 14);
    const t3 = clamp01((y - 18 + n) / 10);
    const t4 = clamp01((y - 32 + n) / 8);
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
