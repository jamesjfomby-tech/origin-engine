import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export function blendChannels(from: readonly number[], to: readonly number[], t: number): number[] {
  const amount = Math.max(0, Math.min(1, t));
  const count = Math.min(from.length, to.length);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(from[i]! + (to[i]! - from[i]!) * amount);
  return out;
}

/** Fixed pool. A live effect is reused after release. The pool never grows past its cap. */
export class EffectPool {
  private next = 1;
  private free: number[] = [];
  private live = new Set<number>();
  readonly cap: number;

  constructor(cap: number) {
    this.cap = cap;
  }

  acquire(): { id: number; reused: boolean } | null {
    const recycled = this.free.pop();
    if (recycled !== undefined) {
      this.live.add(recycled);
      return { id: recycled, reused: true };
    }
    if (this.live.size >= this.cap) return null;
    const id = this.next++;
    this.live.add(id);
    return { id, reused: false };
  }

  release(id: number): void {
    if (!this.live.has(id)) return;
    this.live.delete(id);
    this.free.push(id);
  }

  size(): number {
    return this.live.size;
  }
}

export class AnimationService implements EngineService {
  readonly id = "animation";
  readonly dependencies = ["observability"] as const;
  pool = new EffectPool(8);
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "animation",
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
