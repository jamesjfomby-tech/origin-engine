import type {
  EngineContext,
  EngineService,
  FrameBudgets,
  FrameContext,
  ServiceHealth,
  ServiceMetrics,
} from "../../core/src/types.ts";

export interface WorkRequest {
  id: string;
  essential: boolean;
  cpuMs: number;
  gpuMs: number;
  uploadMb: number;
  memoryMb: number;
  bandwidthMb: number;
}

export interface WorkGrant extends WorkRequest {
  grantedCpuMs: number;
  starved: boolean;
}

export interface GuaranteeRequest {
  id: string;
  essential: boolean;
  cpuMs: number;
}

export interface GuaranteeResult {
  id: string;
  capMs: number | null;
  grantedMs: number;
  fellBack: boolean;
}

/** Non-essential work is clamped to its cap. Essential work is never cut. */
export function enforceGuarantee(
  requests: readonly GuaranteeRequest[],
  caps: Readonly<Record<string, number>>,
): GuaranteeResult[] {
  return requests.map((request) => {
    const cap = caps[request.id];
    const capped = cap !== undefined && !request.essential && request.cpuMs > cap;
    return {
      id: request.id,
      capMs: cap ?? null,
      grantedMs: capped ? cap! : request.cpuMs,
      fellBack: capped,
    };
  });
}
export function allocate(requests: readonly WorkRequest[], budget: FrameBudgets): WorkGrant[] {
  const grants: WorkGrant[] = [];
  let used = 0;
  for (const request of requests) {
    if (!request.essential) continue;
    grants.push({ ...request, grantedCpuMs: request.cpuMs, starved: false });
    used += request.cpuMs;
  }
  const left = Math.max(0, budget.cpuMs - used);
  const optional = requests.filter((request) => !request.essential);
  const demand = optional.reduce((sum, request) => sum + request.cpuMs, 0);
  for (const request of optional) {
    const share = demand > 0 ? (request.cpuMs / demand) * left : 0;
    const grantedCpuMs = Math.min(request.cpuMs, share);
    grants.push({ ...request, grantedCpuMs, starved: grantedCpuMs + 1e-6 < request.cpuMs });
  }
  return grants;
}

export class SchedulerService implements EngineService {
  readonly id = "scheduler";
  readonly dependencies = ["observability"] as const;
  pacingLevel = 0;
  thermal = 0;
  private caps = new Map<string, number>();
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "scheduler",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.2,
    invocations: 0,
  };

  budgetsFor(targetFPS: number, pacingLevel: number): FrameBudgets {
    const frame = 1000 / Math.max(1, targetFPS);
    const relief = 1 + pacingLevel * 0.08;
    return {
      cpuMs: Math.min(4, frame * 0.28) * relief,
      gpuMs: 4 * relief,
      uploadMb: 1,
      memoryMb: 64,
      bandwidthMb: 2,
    };
  }

  guarantee(id: string, capMs: number): void {
    this.caps.set(id, capMs);
  }

  capMap(): Record<string, number> {
    return Object.fromEntries(this.caps);
  }

  /** Thermal pressure raises pacing. It does not authorize dropping coverage. */
  setThermal(value: number): void {
    const next = Math.max(0, Math.min(1, value));
    if (next >= 0.75 && this.thermal < 0.75) this.pacingLevel = Math.min(6, this.pacingLevel + 1);
    else if (next < 0.4 && this.thermal >= 0.75 && this.pacingLevel > 0) this.pacingLevel -= 1;
    this.thermal = next;
  }
  noteFrame(frameMs: number, budgetMs: number): void {
    if (frameMs > budgetMs * 1.15) this.pacingLevel = Math.min(6, this.pacingLevel + 1);
    else if (frameMs < budgetMs * 0.7 && this.pacingLevel > 0 && this.thermal < 0.75) this.pacingLevel -= 1;
  }

  async initialize(_context: EngineContext): Promise<void> {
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
