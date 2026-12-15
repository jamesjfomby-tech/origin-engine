import type {
  EngineContext,
  EngineService,
  ExecutionContext,
  ExecutionStrategy,
  FrameContext,
  ResourceCost,
  ServiceHealth,
  ServiceMetrics,
  StrategyDecision,
} from "../../core/src/types.ts";

/** Weights from the master spec. Hard constraints are not in this table. */
export const OBJECTIVE_WEIGHTS = {
  frameConsistency: 0.3,
  visualQuality: 0.25,
  inputResponsiveness: 0.2,
  resourceEfficiency: 0.15,
  energyEfficiency: 0.1,
} as const;

export function scoreStrategy(cost: ResourceCost, qualified: boolean): number {
  if (!qualified) return Number.NEGATIVE_INFINITY;
  const frame = 1 / (1 + cost.cpuMs * 0.35 + cost.gpuMs * 0.45);
  const input = 1 / (1 + cost.cpuMs * 0.5);
  const resources = 1 / (1 + cost.memoryMb * 0.02 + cost.bandwidthMb * 0.15);
  const energy = 1 / (1 + cost.energy * 1.4 + cost.gpuMs * 0.2);
  return (
    OBJECTIVE_WEIGHTS.frameConsistency * frame +
    OBJECTIVE_WEIGHTS.visualQuality * 1 +
    OBJECTIVE_WEIGHTS.inputResponsiveness * input +
    OBJECTIVE_WEIGHTS.resourceEfficiency * resources +
    OBJECTIVE_WEIGHTS.energyEfficiency * energy
  );
}

export class StrategyRegistry implements EngineService {
  readonly id = "strategies";
  readonly dependencies = ["observability"] as const;
  private items: ExecutionStrategy<unknown, unknown>[] = [];
  private pins = new Map<string, string>();
  private active = new Map<string, string>();
  decisions: StrategyDecision[] = [];
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "strategies",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.2,
    invocations: 0,
  };

  register<I, O>(strategy: ExecutionStrategy<I, O>): void {
    if (this.items.some((item) => item.id === strategy.id)) {
      throw new Error(`Strategy already registered: ${strategy.id}`);
    }
    this.items.push(strategy as ExecutionStrategy<unknown, unknown>);
  }

  pin(subsystem: string, strategyId: string | null): void {
    if (strategyId === null) this.pins.delete(subsystem);
    else this.pins.set(subsystem, strategyId);
  }

  list(subsystem: string): ExecutionStrategy<unknown, unknown>[] {
    return this.items.filter((item) => item.subsystem === subsystem);
  }

  activeId(subsystem: string): string | null {
    return this.active.get(subsystem) ?? null;
  }

  activeMap(): Record<string, string> {
    return Object.fromEntries(this.active);
  }

  select(subsystem: string, context: ExecutionContext, _options?: { probe?: boolean }): StrategyDecision {
    const disqualified: { id: string; reasons: string[] }[] = [];
    const scored: { id: string; score: number }[] = [];
    for (const strategy of this.list(subsystem)) {
      if (!strategy.supports(context)) {
        disqualified.push({ id: strategy.id, reasons: ["Unsupported in this context."] });
        continue;
      }
      const output = strategy.execute(undefined);
      const validation = strategy.validate(output);
      if (!validation.ok || !validation.visualIntegrity || !validation.gameplayCorrect) {
        disqualified.push({ id: strategy.id, reasons: validation.reasons });
        continue;
      }
      scored.push({ id: strategy.id, score: scoreStrategy(strategy.predictCost(context), true) });
    }
    scored.sort((a, b) => b.score - a.score);
    const pin = this.pins.get(subsystem);
    const pinnedOk = pin !== undefined && scored.some((item) => item.id === pin);
    const chosenId = pinnedOk ? pin! : (scored[0]?.id ?? "none");
    const previousId = this.active.get(subsystem) ?? null;
    this.active.set(subsystem, chosenId);
    const decision: StrategyDecision = {
      subsystem,
      chosenId,
      previousId,
      explanation: pinnedOk
        ? `Pinned ${chosenId}. Reproduces the requested configuration.`
        : `Selected ${chosenId} for the ${context.workload} workload.`,
      reversible: true,
      disqualified,
      score: scored.find((item) => item.id === chosenId)?.score ?? 0,
      frame: 0,
    };
    this.decisions.push(decision);
    if (this.decisions.length > 32) this.decisions.shift();
    return decision;
  }

  async initialize(_context: EngineContext): Promise<void> {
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
    for (const strategy of this.items) strategy.dispose();
    this.health = { status: "disposed" };
  }
}
