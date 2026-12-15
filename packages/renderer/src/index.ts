import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface ShaderUse {
  id: string;
  stallMs: number;
  warm: boolean;
}

/**
 * Tracks first-use shader stalls and clears them once a variant is warmed.
 * This build records the stall; it does not invoke a GPU compiler.
 */
export class ShaderLibrary implements EngineService {
  readonly id = "shaders";
  readonly dependencies = ["observability"] as const;
  private known = new Set<string>();
  private warmIds = new Set<string>();
  stalls = 0;
  stallMs = 0;
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "shaders",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.2,
    invocations: 0,
  };

  register(id: string): void {
    this.known.add(id);
  }

  discover(materials: readonly { shader: string }[]): string[] {
    const found: string[] = [];
    for (const material of materials) {
      if (!this.known.has(material.shader)) {
        this.known.add(material.shader);
        found.push(material.shader);
      }
    }
    return found;
  }

  warm(ids: readonly string[]): void {
    for (const id of ids) {
      if (!this.known.has(id)) throw new Error(`Unknown shader variant: ${id}`);
      this.warmIds.add(id);
    }
  }

  use(id: string): ShaderUse {
    if (!this.known.has(id)) throw new Error(`Unknown shader variant: ${id}`);
    const warm = this.warmIds.has(id);
    const stallMs = warm ? 0 : 8;
    if (!warm) {
      this.stalls += 1;
      this.stallMs += stallMs;
      this.warmIds.add(id);
    }
    this.metrics.lastMs = stallMs;
    return { id, stallMs, warm };
  }

  async initialize(): Promise<void> {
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
