import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

interface Entry {
  bytes: number;
  refs: number;
  protected: boolean;
}

/** Bounded cache. Protected assets are never evicted. */
export class ResidencyCache implements EngineService {
  readonly id = "residency";
  readonly dependencies = ["observability"] as const;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "residency",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.4,
    invocations: 0,
  };
  private entries = new Map<string, Entry>();
  budgetBytes: number;
  evicted: string[] = [];

  constructor(budgetBytes = 8 * 1024 * 1024) {
    this.budgetBytes = budgetBytes;
  }

  async initialize(): Promise<void> {
    this.health = { status: "healthy" };
  }

  retain(id: string, bytes: number, protect = false): void {
    const existing = this.entries.get(id);
    if (existing) {
      existing.refs += 1;
      existing.protected = existing.protected || protect;
      existing.bytes = bytes;
      return;
    }
    this.entries.set(id, { bytes, refs: 1, protected: protect });
    this.evictToBudget();
  }

  protect(id: string): void {
    const entry = this.entries.get(id);
    if (entry) entry.protected = true;
  }

  release(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs <= 0 && !entry.protected) this.entries.delete(id);
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  bytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.bytes;
    return total;
  }

  private evictToBudget(): void {
    const victims = [...this.entries.entries()]
      .filter(([, entry]) => !entry.protected)
      .sort((a, b) => a[1].refs - b[1].refs);
    for (const [id, entry] of victims) {
      if (this.bytes() <= this.budgetBytes) break;
      this.entries.delete(id);
      this.evicted.push(id);
      void entry;
    }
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
    this.entries.clear();
    this.health = { status: "disposed" };
  }
}
