import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface EffectIntent {
  id: string;
  readable: boolean;
  cost: number;
}

export interface EffectGrant {
  id: string;
  kept: boolean;
  reason: string;
}

/** Readable combat effects are kept even when the decorative budget is gone. */
export function budgetEffects(effects: readonly EffectIntent[], budget: number): EffectGrant[] {
  const readable = effects.filter((effect) => effect.readable);
  const decorative = effects.filter((effect) => !effect.readable);
  const grants: EffectGrant[] = readable.map((effect) => ({
    id: effect.id,
    kept: true,
    reason: "Combat readability is a hard constraint.",
  }));
  let left = budget;
  for (const effect of decorative) {
    if (effect.cost <= left) {
      left -= effect.cost;
      grants.push({ id: effect.id, kept: true, reason: "Fit the decorative budget." });
    } else {
      grants.push({ id: effect.id, kept: false, reason: "Dropped to keep the frame budget." });
    }
  }
  return grants;
}

const DEFAULTS: EffectIntent[] = [
  { id: "combat", readable: true, cost: 0.4 },
  { id: "dust", readable: false, cost: 0.8 },
  { id: "birds", readable: false, cost: 0.6 },
];

export class EffectBudgetService implements EngineService {
  readonly id = "effects";
  readonly dependencies = ["observability"] as const;
  grants: EffectGrant[] = [];
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "effects",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 1,
    invocations: 0,
  };

  async initialize(): Promise<void> {
    this.grants = budgetEffects(DEFAULTS, 1);
    this.health = { status: "healthy" };
  }

  update(frame: FrameContext): void {
    void frame;
    this.grants = budgetEffects(DEFAULTS, 1);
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
