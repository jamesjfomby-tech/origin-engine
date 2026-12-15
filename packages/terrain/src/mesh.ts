import type { ExecutionContext, ExecutionStrategy, ResourceCost, ValidationResult } from "../../core/src/contracts.ts";
import { sampleHeight } from "./height.ts";

export interface TerrainInput {
  x: number;
  z: number;
  seed: number;
  speed: number;
}

export interface TerrainMesh {
  positions: Float32Array;
  indices: Uint32Array;
  strategyId: string;
  originX: number;
  originZ: number;
  coverage: number;
  radius: number;
  cell: number;
}

export interface GridOptions {
  x: number;
  z: number;
  seed: number;
  cell: number;
  half: number;
  strategyId: string;
  punchHole: boolean;
}

function snap(value: number, cell: number) {
  return Math.round(value / cell) * cell;
}

export function buildGrid(opts: GridOptions): TerrainMesh {
  const originX = snap(opts.x, opts.cell);
  const originZ = snap(opts.z, opts.cell);
  const size = opts.half * 2 + 1;
  const positions = new Float32Array(size * size * 3);
  const present = new Uint8Array(size * size);
  let write = 0;
  const indexOf = new Int32Array(size * size);
  indexOf.fill(-1);

  for (let iz = 0; iz < size; iz++) {
    for (let ix = 0; ix < size; ix++) {
      const wx = originX + (ix - opts.half) * opts.cell;
      const wz = originZ + (iz - opts.half) * opts.cell;
      const hole =
        opts.punchHole && Math.abs(wx - originX) < opts.cell * 2 && Math.abs(wz - originZ) < opts.cell * 2;
      const slot = iz * size + ix;
      if (hole) {
        present[slot] = 0;
        continue;
      }
      present[slot] = 1;
      indexOf[slot] = write;
      positions[write * 3] = wx;
      positions[write * 3 + 1] = sampleHeight(wx, wz, opts.seed);
      positions[write * 3 + 2] = wz;
      write++;
    }
  }

  const quads: number[] = [];
  let covered = 0;
  let samples = 0;
  for (let iz = 0; iz < size - 1; iz++) {
    for (let ix = 0; ix < size - 1; ix++) {
      const a = iz * size + ix;
      const b = a + 1;
      const c = a + size;
      const d = c + 1;
      samples++;
      if (present[a] && present[b] && present[c] && present[d]) {
        covered++;
        const ia = indexOf[a]!;
        const ib = indexOf[b]!;
        const ic = indexOf[c]!;
        const id = indexOf[d]!;
        quads.push(ia, ic, ib, ib, ic, id);
      }
    }
  }

  return {
    positions: positions.slice(0, write * 3),
    indices: Uint32Array.from(quads),
    strategyId: opts.strategyId,
    originX,
    originZ,
    coverage: samples === 0 ? 0 : covered / samples,
    radius: opts.half * opts.cell,
    cell: opts.cell,
  };
}

export function validateMesh(mesh: TerrainMesh): ValidationResult {
  const reasons: string[] = [];
  const finite = mesh.positions.length >= 12 && mesh.indices.length >= 6;
  if (!finite) reasons.push("Mesh is empty.");
  let heightsOk = true;
  for (let i = 1; i < mesh.positions.length; i += 3) {
    if (!Number.isFinite(mesh.positions[i]!)) {
      heightsOk = false;
      break;
    }
  }
  if (!heightsOk) reasons.push("Non-finite height.");
  const visualIntegrity = finite && heightsOk && mesh.coverage >= 0.999;
  if (!visualIntegrity) reasons.push("Visual quality contract failed.");
  return {
    ok: visualIntegrity,
    reasons,
    visualIntegrity,
    gameplayCorrect: heightsOk && finite,
  };
}

function baseStrategy(
  id: string,
  cell: number,
  half: number,
  punchHole: boolean,
  predict: (context: ExecutionContext) => ResourceCost,
): ExecutionStrategy<TerrainInput, TerrainMesh> {
  return {
    id,
    version: "0.1.0",
    subsystem: "terrain",
    supports() {
      return true;
    },
    predictCost: predict,
    async prepare() {},
    execute(input) {
      return buildGrid({
        x: input.x,
        z: input.z,
        seed: input.seed,
        cell,
        half,
        strategyId: id,
        punchHole,
      });
    },
    validate: validateMesh,
    dispose() {},
  };
}

export function cellSize(strategyId: string): number {
  if (strategyId === "terrain.clipmap") return 2;
  if (strategyId === "terrain.hierarchical") return 4;
  return 8;
}

export function terrainStrategies(): ExecutionStrategy<TerrainInput, TerrainMesh>[] {
  return [
    baseStrategy("terrain.tiles", 8, 16, false, (context) => {
      if (context.workload === "flight") return { cpuMs: 1.35, gpuMs: 0.25, memoryMb: 4, bandwidthMb: 2.4 };
      if (context.workload === "travel") return { cpuMs: 1.25, gpuMs: 0.7, memoryMb: 5, bandwidthMb: 1.6 };
      return { cpuMs: 0.32, gpuMs: 0.22, memoryMb: 3, bandwidthMb: 0.3 };
    }),
    baseStrategy("terrain.hierarchical", 4, 24, false, (context) => {
      if (context.workload === "travel") return { cpuMs: 0.48, gpuMs: 0.36, memoryMb: 6, bandwidthMb: 0.45 };
      if (context.workload === "flight") return { cpuMs: 1.2, gpuMs: 0.8, memoryMb: 8, bandwidthMb: 0.9 };
      return { cpuMs: 1.05, gpuMs: 0.62, memoryMb: 8, bandwidthMb: 0.8 };
    }),
    baseStrategy("terrain.clipmap", 2, 28, false, (context) =>
      context.workload === "flight"
        ? { cpuMs: 0.62, gpuMs: 0.48, memoryMb: 10, bandwidthMb: 0.6 }
        : { cpuMs: 1.45, gpuMs: 0.9, memoryMb: 14, bandwidthMb: 1.2 },
    ),
    baseStrategy("terrain.hole", 8, 16, true, () => ({
      cpuMs: 0.05,
      gpuMs: 0.05,
      memoryMb: 1,
      bandwidthMb: 0.05,
    })),
  ];
}

export function cellKey(mesh: Pick<TerrainMesh, "originX" | "originZ" | "strategyId">) {
  return `${mesh.strategyId}:${mesh.originX}:${mesh.originZ}`;
}
