import type {
  EngineContext,
  EngineService,
  FrameContext,
  ServiceHealth,
  ServiceMetrics,
  WorkloadClass,
} from "../../core/src/types.ts";

export interface LearningSample {
  workload: WorkloadClass | string;
  strategyId: string;
  frameMs: number;
  qualityOk: boolean;
}

/**
 * Device-local history. Recommendations require at least three accepted
 * samples and never override a caller pin. No network. No runtime noise.
 */
export class LocalLearner implements EngineService {
  readonly id = "intelligence";
  readonly dependencies = ["observability"] as const;
  enabled = false;
  private samples: LearningSample[] = [];
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "intelligence",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.25,
    invocations: 0,
  };

  observe(sample: LearningSample): void {
    if (!sample.qualityOk) return;
    this.samples.push(sample);
    if (this.samples.length > 400) this.samples.shift();
  }

  history(): LearningSample[] {
    return this.samples.map((sample) => ({ ...sample }));
  }

  recommend(workload: string, allowed: readonly string[]): string | null {
    const grouped = new Map<string, number[]>();
    for (const sample of this.samples) {
      if (sample.workload !== workload || !allowed.includes(sample.strategyId)) continue;
      const list = grouped.get(sample.strategyId) ?? [];
      list.push(sample.frameMs);
      grouped.set(sample.strategyId, list);
    }
    let best: string | null = null;
    let bestMean = Infinity;
    for (const [id, list] of grouped) {
      if (list.length < 3) continue;
      const mean = list.reduce((sum, value) => sum + value, 0) / list.length;
      if (mean < bestMean) {
        bestMean = mean;
        best = id;
      }
    }
    return best;
  }

  confidence(workload: string): number {
    const count = this.samples.filter((sample) => sample.workload === workload).length;
    if (count === 0) return 0.5;
    return Math.max(0.55, Math.min(0.96, 0.55 + count * 0.015));
  }

  /** Negative means the learned choice is faster than the named baseline. */
  improvementVsBaseline(baselineId: string): { delta: number } {
    const workloads = new Set(this.samples.map((sample) => sample.workload));
    const deltas: number[] = [];
    for (const workload of workloads) {
      const allowed = [
        ...new Set(
          this.samples.filter((sample) => sample.workload === workload).map((sample) => sample.strategyId),
        ),
      ];
      const chosen = this.recommend(workload, allowed);
      const baseline = this.samples.filter(
        (sample) => sample.workload === workload && sample.strategyId === baselineId,
      );
      if (!chosen || !baseline.length) continue;
      const mean = (id: string) => {
        const list = this.samples
          .filter((sample) => sample.workload === workload && sample.strategyId === id)
          .map((sample) => sample.frameMs);
        return list.reduce((sum, value) => sum + value, 0) / list.length;
      };
      deltas.push(mean(chosen) - mean(baselineId));
    }
    const delta = deltas.length ? deltas.reduce((sum, value) => sum + value, 0) / deltas.length : 0;
    return { delta };
  }

  async initialize(context: EngineContext): Promise<void> {
    this.enabled = context.config.localLearning && context.config.optimization === "adaptive";
    this.health = { status: "healthy" };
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
