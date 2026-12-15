import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export type Weather = "clear" | "rain" | "storm";

export interface LightPlan {
  key: number;
  fog: number;
  shadows: "cached" | "dynamic";
  readable: boolean;
}

/** Weather may dim the scene. Combat readability never drops below 0.5. */
export function lightPlan(weather: Weather, dynamicShadows: boolean): LightPlan {
  const requested = weather === "storm" ? 0.35 : weather === "rain" ? 0.62 : 1;
  const key = Math.max(0.5, requested);
  return {
    key,
    fog: weather === "clear" ? 0.04 : weather === "rain" ? 0.18 : 0.28,
    shadows: dynamicShadows ? "dynamic" : "cached",
    readable: key >= 0.5,
  };
}

export class LightingService implements EngineService {
  readonly id = "lighting";
  readonly dependencies = ["observability"] as const;
  weather: Weather = "clear";
  dynamicShadows = false;
  plan: LightPlan = lightPlan("clear", false);
  private health: ServiceHealth = { status: "starting" };
  private metrics: ServiceMetrics = {
    id: "lighting",
    lastMs: 0,
    avgMs: 0,
    budgetMs: 0.4,
    invocations: 0,
  };

  async initialize(): Promise<void> {
    this.plan = lightPlan(this.weather, this.dynamicShadows);
    this.health = { status: "healthy" };
  }

  setWeather(weather: Weather): void {
    this.weather = weather;
    this.plan = lightPlan(weather, this.dynamicShadows);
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
