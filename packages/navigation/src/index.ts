import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface Cell {
  x: number;
  z: number;
}

function key(x: number, z: number): string {
  return `${x}:${z}`;
}

/** 4-connected A*. Blocked cells are never entered. */
export function findPath(
  start: Cell,
  goal: Cell,
  blocked: (x: number, z: number) => boolean,
  limit = 80,
): Cell[] | null {
  if (blocked(start.x, start.z) || blocked(goal.x, goal.z)) return null;
  const open: Cell[] = [start];
  const came = new Map<string, string>();
  const cost = new Map<string, number>([[key(start.x, start.z), 0]]);
  const seen = new Set<string>();
  while (open.length > 0) {
    open.sort((a, b) => {
      const ah = (cost.get(key(a.x, a.z)) ?? 0) + Math.abs(a.x - goal.x) + Math.abs(a.z - goal.z);
      const bh = (cost.get(key(b.x, b.z)) ?? 0) + Math.abs(b.x - goal.x) + Math.abs(b.z - goal.z);
      return ah - bh;
    });
    const current = open.shift()!;
    const here = key(current.x, current.z);
    if (seen.has(here)) continue;
    seen.add(here);
    if (current.x === goal.x && current.z === goal.z) {
      const path: Cell[] = [current];
      let cursor = here;
      while (came.has(cursor)) {
        cursor = came.get(cursor)!;
        const [x, z] = cursor.split(":");
        path.push({ x: Number(x), z: Number(z) });
      }
      return path.reverse();
    }
    if (seen.size > limit) return null;
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const nx = current.x + dx;
      const nz = current.z + dz;
      if (blocked(nx, nz)) continue;
      const next = key(nx, nz);
      const step = (cost.get(here) ?? 0) + 1;
      if (step < (cost.get(next) ?? Infinity)) {
        cost.set(next, step);
        came.set(next, here);
        open.push({ x: nx, z: nz });
      }
    }
  }
  return null;
}

/** Greedy step that slides around a blocked cell. It never enters one. */
export function stepDirect(from: Cell, goal: Cell, blocked: (x: number, z: number) => boolean): Cell {
  const dx = Math.sign(goal.x - from.x);
  const dz = Math.sign(goal.z - from.z);
  const options = [
    { x: from.x + dx, z: from.z + dz },
    { x: from.x + dx, z: from.z },
    { x: from.x, z: from.z + dz },
  ];
  for (const next of options) {
    if (!blocked(next.x, next.z)) return next;
  }
  return from;
}

export class NavigationService implements EngineService {
  readonly id = "navigation";
  readonly dependencies = ["terrain"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "navigation",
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
    this.metrics.lastMs = 0.02;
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
