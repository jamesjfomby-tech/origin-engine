import type {
  EngineService,
  FrameContext,
  ServiceHealth,
  ServiceMetrics,
  TravelerPose,
} from "../../core/src/types.ts";

/** Deterministic value noise. Continuous in world space — no tile-local UVs. */
export function sampleHeight(x: number, z: number, seed = 1): number {
  const continental = ridge(x * 0.0017, z * 0.0017, seed) * 42;
  const hills = ridge(x * 0.008, z * 0.008, seed + 19) * 8;
  const detail = ridge(x * 0.03, z * 0.03, seed + 41) * 1.4;
  const basin = Math.sin(x * 0.002 + seed) * Math.cos(z * 0.0016) * 3;
  return continental + hills + detail + basin;
}

function ridge(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const tx = smooth(x - x0);
  const tz = smooth(z - z0);
  const a = hash(x0, z0, seed);
  const b = hash(x0 + 1, z0, seed);
  const c = hash(x0, z0 + 1, seed);
  const d = hash(x0 + 1, z0 + 1, seed);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), tz) * 2 - 1;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hash(x: number, z: number, seed: number): number {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export interface TerrainMesh {
  generation: number;
  cx: number;
  cz: number;
  spacing: number;
  radius: number;
  strategyId: string;
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  covers(x: number, z: number): boolean;
}

export interface TerrainBuild {
  strategyId: string;
  spacing: number;
  radius: number;
}

const STRATEGIES: Record<string, TerrainBuild> = {
  "terrain.tiles": { strategyId: "terrain.tiles", spacing: 5, radius: 150 },
  "terrain.worker": { strategyId: "terrain.worker", spacing: 4, radius: 176 },
  "terrain.clipmap": { strategyId: "terrain.clipmap", spacing: 3, radius: 198 },
};

export function buildTerrain(
  centerX: number,
  centerZ: number,
  strategyId: string,
  seed: number,
  generation: number,
  colorAt: (x: number, height: number, z: number) => [number, number, number],
): TerrainMesh {
  const spec = STRATEGIES[strategyId] ?? STRATEGIES["terrain.clipmap"]!;
  const snap = spec.spacing;
  const cx = Math.round(centerX / snap) * snap;
  const cz = Math.round(centerZ / snap) * snap;
  const cells = Math.ceil((spec.radius * 2) / spec.spacing);
  const stride = cells + 1;
  const positions = new Float32Array(stride * stride * 3);
  const colors = new Float32Array(stride * stride * 3);
  let vertex = 0;
  for (let row = 0; row < stride; row++) {
    for (let col = 0; col < stride; col++) {
      const x = cx + (col - cells / 2) * spec.spacing;
      const z = cz + (row - cells / 2) * spec.spacing;
      const y = sampleHeight(x, z, seed);
      positions[vertex * 3] = x;
      positions[vertex * 3 + 1] = y;
      positions[vertex * 3 + 2] = z;
      const [r, g, b] = colorAt(x, y, z);
      colors[vertex * 3] = r;
      colors[vertex * 3 + 1] = g;
      colors[vertex * 3 + 2] = b;
      vertex += 1;
    }
  }
  const indices = new Uint32Array(cells * cells * 6);
  let index = 0;
  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      const i = row * stride + col;
      indices[index++] = i;
      indices[index++] = i + stride;
      indices[index++] = i + 1;
      indices[index++] = i + 1;
      indices[index++] = i + stride;
      indices[index++] = i + stride + 1;
    }
  }
  const radius = (cells / 2) * spec.spacing;
  return {
    generation,
    cx,
    cz,
    spacing: spec.spacing,
    radius,
    strategyId: spec.strategyId,
    positions,
    colors,
    indices,
    covers(x: number, z: number) {
      return Math.abs(x - cx) <= radius && Math.abs(z - cz) <= radius;
    },
  };
}

export function coverageAlong(
  points: readonly { x: number; z: number }[],
  meshFor: (x: number, z: number) => TerrainMesh,
): number {
  if (!points.length) return 1;
  let hit = 0;
  for (const point of points) {
    const mesh = meshFor(point.x, point.z);
    const finite = Number.isFinite(sampleHeight(point.x, point.z));
    if (finite && mesh.covers(point.x, point.z)) hit += 1;
  }
  return hit / points.length;
}

export class TerrainService implements EngineService {
  readonly id = "terrain";
  readonly dependencies = ["observability"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "terrain",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 2,
    invocations: 0,
  };
  seed = 35;
  strategyId = "terrain.clipmap";
  pose: TravelerPose = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, vx: 0, vz: 0 };
  mesh: TerrainMesh | null = null;
  private generation = 0;
  colorAt: (x: number, height: number, z: number) => [number, number, number] = (_x, height) => {
    const t = Math.max(0, Math.min(1, (height + 8) / 48));
    return [0.28 + t * 0.35, 0.34 + (1 - t) * 0.25, 0.18];
  };

  async initialize(): Promise<void> {
    this.rebuild(true);
    this.health = { status: "healthy" };
  }

  setStrategy(id: string): void {
    if (this.strategyId === id) return;
    this.strategyId = id;
    this.rebuild(true);
  }

  setPose(pose: TravelerPose): void {
    this.pose = pose;
  }

  heightAt(x: number, z: number): number {
    return sampleHeight(x, z, this.seed);
  }

  private rebuild(force: boolean): void {
    const snap = (STRATEGIES[this.strategyId] ?? STRATEGIES["terrain.clipmap"]!).spacing;
    const cx = Math.round(this.pose.x / snap) * snap;
    const cz = Math.round(this.pose.z / snap) * snap;
    if (!force && this.mesh && this.mesh.cx === cx && this.mesh.cz === cz && this.mesh.strategyId === this.strategyId) {
      return;
    }
    const next = buildTerrain(this.pose.x, this.pose.z, this.strategyId, this.seed, this.generation + 1, this.colorAt);
    this.generation = next.generation;
    this.mesh = next;
  }

  update(frame: FrameContext): void {
    const start = globalThis.performance?.now?.() ?? Date.now();
    this.rebuild(false);
    const ms = (globalThis.performance?.now?.() ?? Date.now()) - start;
    frame.signal.throwIfAborted?.();
    this.metrics.invocations += 1;
    this.metrics.lastMs = ms;
    this.metrics.avgMs =
      (this.metrics.avgMs * (this.metrics.invocations - 1) + ms) / this.metrics.invocations;
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    return { ...this.metrics };
  }

  async dispose(): Promise<void> {
    this.mesh = null;
    this.health = { status: "disposed" };
  }
}
