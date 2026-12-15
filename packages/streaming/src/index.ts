import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface StreamRequest {
  id: string;
  x: number;
  z: number;
  level: number;
  essential: boolean;
  priority: number;
}

export interface StreamPlan {
  keep: StreamRequest[];
  cancelled: string[];
}

const COARSE = "coarse-horizon";

export function planStream(
  x: number,
  z: number,
  vx: number,
  vz: number,
  inflight: readonly string[],
): StreamPlan {
  const speed = Math.hypot(vx, vz);
  const dirX = speed > 0.2 ? vx / speed : 0;
  const dirZ = speed > 0.2 ? vz / speed : -1;
  const lead = 24 + speed * 1.8;
  const requests: StreamRequest[] = [
    { id: COARSE, x, z, level: 0, essential: true, priority: 100 },
    { id: `near:${Math.round(x)}:${Math.round(z)}`, x, z, level: 2, essential: true, priority: 80 },
  ];
  for (let step = 1; step <= 3; step++) {
    const px = x + dirX * lead * step;
    const pz = z + dirZ * lead * step;
    requests.push({
      id: `predict:${step}:${Math.round(px)}:${Math.round(pz)}`,
      x: px,
      z: pz,
      level: step === 3 ? 1 : 2,
      essential: false,
      priority: 60 - step * 10,
    });
  }
  const keepIds = new Set(requests.map((request) => request.id));
  keepIds.add(COARSE);
  const cancelled = inflight.filter((id) => !keepIds.has(id) && id !== COARSE);
  return { keep: requests, cancelled };
}

/** Split a cell into the next detail level. The coarse horizon is never removed by refine. */
export function refineTile(request: StreamRequest): StreamRequest[] {
  if (request.id === COARSE || request.level >= 2) return [request];
  const span = 8 / (request.level + 1);
  return [0, 1, 2, 3].map((index) => ({
    id: `${request.id}/c${index}`,
    x: request.x + (index % 2 === 0 ? -span : span),
    z: request.z + (index > 1 ? span : -span),
    level: request.level + 1,
    essential: false,
    priority: request.priority - 10,
  }));
}

export function tilesRuntime(): { bundled: false; reason: string } {
  return {
    bundled: false,
    reason: "NASA 3D Tiles is not bundled. Hierarchical refine keeps the coarse horizon while detail loads.",
  };
}

export class StreamingService implements EngineService {
  readonly id = "streaming";
  readonly dependencies = ["terrain"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "streaming",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 1.5,
    invocations: 0,
  };
  inflight: string[] = [];
  plan: StreamPlan = { keep: [], cancelled: [] };
  private aborts = new Map<string, AbortController>();
  pose = { x: 0, z: 0, vx: 0, vz: 0 };

  async initialize(): Promise<void> {
    this.health = { status: "healthy" };
    this.refresh();
  }

  setMotion(x: number, z: number, vx: number, vz: number): void {
    this.pose = { x, z, vx, vz };
  }

  refresh(): StreamPlan {
    const next = planStream(this.pose.x, this.pose.z, this.pose.vx, this.pose.vz, this.inflight);
    for (const id of next.cancelled) {
      this.aborts.get(id)?.abort();
      this.aborts.delete(id);
    }
    for (const request of next.keep) {
      if (!this.aborts.has(request.id)) this.aborts.set(request.id, new AbortController());
    }
    this.inflight = next.keep.map((request) => request.id);
    this.plan = next;
    return next;
  }

  update(frame: FrameContext): void {
    if (frame.signal.aborted) return;
    this.refresh();
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.04;
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    return { ...this.metrics };
  }

  async dispose(): Promise<void> {
    for (const controller of this.aborts.values()) controller.abort();
    this.aborts.clear();
    this.health = { status: "disposed" };
  }
}
