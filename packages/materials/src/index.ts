import { sampleHeight } from "../../terrain/src/index.ts";
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface BiomeWeights {
  forest: number;
  coast: number;
  highland: number;
  road: number;
}

/** Global coordinates only. Weights are continuous and sum to 1. */
export function biomeWeights(x: number, z: number, seed = 1): BiomeWeights {
  const height = sampleHeight(x, z, seed);
  const moisture = (Math.sin(x * 0.004 + seed) * Math.cos(z * 0.0037) + 1) / 2;
  const coast = clamp01(1 - (height + 6) / 10) * (0.35 + moisture * 0.2);
  const highland = clamp01((height - 10) / 22);
  const road = Math.exp(-((z - Math.sin(x * 0.01) * 18) ** 2) / 80);
  let forest = clamp01(1 - coast - highland * 0.65) * (0.45 + moisture * 0.55);
  const sum = forest + coast + highland + road;
  return {
    forest: forest / sum,
    coast: coast / sum,
    highland: highland / sum,
    road: road / sum,
  };
}

export function biomeColor(x: number, height: number, z: number, seed = 1): [number, number, number] {
  const weights = biomeWeights(x, z, seed);
  const forest: [number, number, number] = [0.24, 0.4, 0.22];
  const coast: [number, number, number] = [0.72, 0.66, 0.42];
  const highland: [number, number, number] = [0.45, 0.42, 0.36];
  const road: [number, number, number] = [0.32, 0.28, 0.22];
  const mix = (index: 0 | 1 | 2) =>
    forest[index] * weights.forest +
    coast[index] * weights.coast +
    highland[index] * weights.highland +
    road[index] * weights.road;
  void height;
  return [mix(0), mix(1), mix(2)];
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export class MaterialsService implements EngineService {
  readonly id = "materials";
  readonly dependencies = ["terrain"] as const;
  seed = 1;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "materials",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.4,
    invocations: 0,
  };

  async initialize(): Promise<void> {
    this.health = { status: "healthy" };
  }

  update(frame: FrameContext): void {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.03;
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
