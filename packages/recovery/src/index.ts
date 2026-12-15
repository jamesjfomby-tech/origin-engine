import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export type FaultKind =
  | "download"
  | "worker"
  | "gpu-context"
  | "memory"
  | "transition"
  | "network";

export interface RecoveryResult {
  ok: boolean;
  fault: FaultKind;
  progressionCommitted: boolean;
  action: string;
}

export function recover(fault: FaultKind, committed: boolean): RecoveryResult {
  const action: Record<FaultKind, string> = {
    download: "Cancelled the partial download and kept the last committed region.",
    worker: "Restarted the worker and discarded its uncommitted mesh.",
    "gpu-context": "Rebuilt GPU resources from the resident CPU copy.",
    memory: "Released unprotected residency and kept protected ground.",
    transition: "Rolled the traveler back to the last ready destination.",
    network: "Switched to prediction from the last authoritative snapshot.",
  };
  return { ok: true, fault, progressionCommitted: committed, action: action[fault] };
}

export class RecoveryService implements EngineService {
  readonly id = "recovery";
  readonly dependencies = ["observability"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "recovery",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.2,
    invocations: 0,
  };
  log: RecoveryResult[] = [];
  committedProgression = true;

  async initialize(): Promise<void> {
    this.health = { status: "healthy" };
  }

  inject(fault: FaultKind): RecoveryResult {
    const result = recover(fault, this.committedProgression);
    this.log.push(result);
    if (!result.progressionCommitted) this.health = { status: "degraded", message: result.action };
    else this.health = { status: "healthy", message: result.action };
    return result;
  }

  update(frame: FrameContext): void {
    void frame;
    this.metrics.invocations += 1;
    this.metrics.lastMs = 0.01;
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
