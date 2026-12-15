import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";
import { sampleHeight } from "../../terrain/src/index.ts";

export interface GrassInstance {
  x: number;
  y: number;
  z: number;
  scale: number;
}

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Instance buffer: x, y, z, scale, wind phase. Suitable for a GPU instanced draw. */
export function packInstances(instances: readonly GrassInstance[]): Float32Array {
  const out = new Float32Array(instances.length * 5);
  for (let i = 0; i < instances.length; i++) {
    const blade = instances[i]!;
    out[i * 5] = blade.x;
    out[i * 5 + 1] = blade.y;
    out[i * 5 + 2] = blade.z;
    out[i * 5 + 3] = blade.scale;
    out[i * 5 + 4] = hash(blade.x * 12.1 + blade.z) * Math.PI * 2;
  }
  return out;
}

export function windOffset(phase: number, time: number): number {
  return Math.sin(time * 1.7 + phase) * 0.15;
}

export function splitImpostors(
  instances: readonly GrassInstance[],
  originX: number,
  originZ: number,
  range: number,
): { clusters: GrassInstance[]; impostors: GrassInstance[] } {
  const clusters: GrassInstance[] = [];
  const impostors: GrassInstance[] = [];
  for (const blade of instances) {
    if (Math.hypot(blade.x - originX, blade.z - originZ) > range) impostors.push(blade);
    else clusters.push(blade);
  }
  return { clusters, impostors };
}

export class VegetationService implements EngineService {
  readonly id = "vegetation";
  readonly dependencies = ["materials"] as const;
  seed = 1;
  density = 4;
  instances: GrassInstance[] = [];
  private anchor = { x: 0, z: 0 };
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "vegetation",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 1,
    invocations: 0,
  };

  async initialize(): Promise<void> {
    this.rebuild(0, 0);
    this.health = { status: "healthy" };
  }

  setDensity(density: number): void {
    this.density = density;
    this.rebuild(this.anchor.x, this.anchor.z);
  }

  warp(x: number, z: number): void {
    this.rebuild(x, z);
  }

  private rebuild(x: number, z: number): void {
    this.anchor = { x, z };
    const step = Math.max(2, 8 - this.density);
    const span = 28;
    const next: GrassInstance[] = [];
    for (let iz = -span; iz <= span; iz += step) {
      for (let ix = -span; ix <= span; ix += step) {
        const n = hash(this.seed + ix * 13.1 + iz * 17.3 + x * 0.01 + z * 0.02);
        if (n < 0.4) continue;
        const wx = x + ix + (n - 0.5) * step * 0.3;
        const wz = z + iz + (hash(n * 9.2) - 0.5) * step * 0.3;
        next.push({ x: wx, y: sampleHeight(wx, wz, this.seed), z: wz, scale: 0.7 + n });
      }
    }
    this.instances = next;
  }

  pack(): Float32Array {
    return packInstances(this.instances);
  }

  update(frame: FrameContext): void {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.05;
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    return { ...this.metrics };
  }

  async dispose(): Promise<void> {
    this.instances = [];
    this.health = { status: "disposed" };
  }
}
