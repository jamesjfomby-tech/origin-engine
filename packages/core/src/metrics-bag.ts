import type { ServiceHealth, ServiceMetrics } from "./contracts.ts";

export class MetricBag {
  lastMs = 0;
  avgMs = 0;
  invocations = 0;
  status: ServiceHealth["status"] = "starting";
  message?: string;

  sample(ms: number) {
    this.invocations += 1;
    this.lastMs = ms;
    this.avgMs = this.avgMs + (ms - this.avgMs) / this.invocations;
  }

  health(): ServiceHealth {
    return { status: this.status, message: this.message };
  }

  metrics(id: string, budgetMs: number): ServiceMetrics {
    return {
      id,
      lastMs: this.lastMs,
      avgMs: this.avgMs,
      budgetMs,
      invocations: this.invocations,
    };
  }
}

export function timeSync<T>(bag: MetricBag, fn: () => T): T {
  const start = globalThis.performance?.now?.() ?? Date.now();
  try {
    return fn();
  } finally {
    const end = globalThis.performance?.now?.() ?? Date.now();
    bag.sample(end - start);
  }
}
