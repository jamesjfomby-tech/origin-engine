import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";
import { sampleHeight } from "../../terrain/src/index.ts";

export interface Body {
  id: string;
  x: number;
  y: number;
  z: number;
  radius: number;
}

/** Uniform grid. Pairs are returned in id order. */
export function collide(bodies: readonly Body[]): [string, string][] {
  const cell = 2;
  const grid = new Map<string, Body[]>();
  const key = (x: number, z: number) => `${Math.floor(x / cell)}:${Math.floor(z / cell)}`;
  for (const body of bodies) {
    const bucket = key(body.x, body.z);
    const list = grid.get(bucket) ?? [];
    list.push(body);
    grid.set(bucket, list);
  }
  const hits: [string, string][] = [];
  const seen = new Set<string>();
  for (const body of bodies) {
    const cx = Math.floor(body.x / cell);
    const cz = Math.floor(body.z / cell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const other of grid.get(`${cx + dx}:${cz + dz}`) ?? []) {
          if (other.id <= body.id) continue;
          const pair = [body.id, other.id].sort() as [string, string];
          const id = pair.join("|");
          if (seen.has(id)) continue;
          if (Math.hypot(body.x - other.x, body.z - other.z) < body.radius + other.radius) {
            seen.add(id);
            hits.push(pair);
          }
        }
      }
    }
  }
  return hits;
}

export function moveOnHeightfield(
  x: number,
  z: number,
  vx: number,
  vz: number,
  dt: number,
  seed: number,
): { x: number; y: number; z: number } {
  const nx = x + vx * dt;
  const nz = z + vz * dt;
  return { x: nx, y: sampleHeight(nx, nz, seed), z: nz };
}

export class PhysicsService implements EngineService {
  readonly id = "physics";
  readonly dependencies = ["terrain"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "physics",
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
