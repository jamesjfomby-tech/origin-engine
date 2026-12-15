import type {
  ExecutionContext,
  ExecutionStrategy,
  ResourceCost,
  ValidationResult,
} from "../../core/src/types.ts";

export interface TerrainOutput {
  strategyId: string;
  coverage: number;
  spacing: number;
}

function base(id: string, version: string, predict: (context: ExecutionContext) => ResourceCost, spacing: number, coverage = 1): ExecutionStrategy<unknown, TerrainOutput> {
  return {
    id,
    version,
    subsystem: "terrain",
    supports: () => true,
    predictCost: predict,
    async prepare() {},
    execute: () => ({ strategyId: id, coverage, spacing }),
    validate: (output): ValidationResult => {
      const visual = output.coverage >= 0.999;
      return {
        ok: visual,
        visualIntegrity: visual,
        gameplayCorrect: true,
        reasons: visual ? ["Ground coverage held."] : ["Missing ground. Visual integrity contract failed."],
      };
    },
    dispose() {},
  };
}

export function builtinTerrainStrategies(): ExecutionStrategy<unknown, TerrainOutput>[] {
  return [
    base("terrain.tiles", "1.0.0", (context) => ({
      cpuMs: context.workload === "idle" || context.workload === "walk" ? 0.4 : 1.3,
      gpuMs: 0.35,
      memoryMb: 28,
      bandwidthMb: context.workload === "flight" ? 1.8 : 0.4,
      energy: 0.22,
    }), 4),
    base("terrain.worker", "1.0.0", (context) => ({
      cpuMs: context.workload === "mounted" ? 0.42 : 0.95,
      gpuMs: 0.5,
      memoryMb: 36,
      bandwidthMb: 0.7,
      energy: 0.28,
    }), 3),
    base("terrain.clipmap", "1.0.0", (context) => ({
      cpuMs: context.workload === "flight" ? 0.38 : 1.2,
      gpuMs: context.workload === "flight" ? 0.55 : 1.05,
      memoryMb: 48,
      bandwidthMb: 0.8,
      energy: 0.3,
    }), 2),
  ];
}

/** Intentionally illegal. Tests prove it cannot win selection. */
export function holeStrategy(): ExecutionStrategy<unknown, TerrainOutput> {
  return base("terrain.holes", "0.0.1", () => ({
    cpuMs: 0.05,
    gpuMs: 0.05,
    memoryMb: 1,
    bandwidthMb: 0.1,
    energy: 0.01,
  }), 8, 0.4);
}
