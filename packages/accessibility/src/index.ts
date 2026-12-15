import type { EngineService, FrameContext } from "../../core/src/contracts.ts";
import { MetricBag, timeSync } from "../../core/src/metrics-bag.ts";

export interface AccessSettings {
  left: string;
  right: string;
  oneHanded: boolean;
  motionScale: number;
  uiScale: number;
  reducedMotion: boolean;
}

const DEFAULTS: AccessSettings = {
  left: "KeyA",
  right: "KeyD",
  oneHanded: false,
  motionScale: 1,
  uiScale: 1,
  reducedMotion: false,
};

export class AccessibilityService implements EngineService {
  readonly id = "accessibility";
  readonly essential = true;
  private bag = new MetricBag();
  private settings: AccessSettings = { ...DEFAULTS };

  async initialize(): Promise<void> {
    this.bag.status = "healthy";
  }

  configure(patch: Partial<AccessSettings>) {
    const next = { ...this.settings, ...patch };
    if (!(next.motionScale > 0 && next.motionScale <= 1)) {
      throw new Error("motionScale must be in (0, 1].");
    }
    if (!(next.uiScale >= 1 && next.uiScale <= 1.6)) {
      throw new Error("uiScale must be in [1, 1.6].");
    }
    this.settings = next;
  }

  current(): AccessSettings {
    return this.settings;
  }

  turnRate(base: number): number {
    const scale = this.settings.reducedMotion ? Math.min(this.settings.motionScale, 0.55) : this.settings.motionScale;
    return base * scale;
  }

  update(frame: FrameContext): void {
    timeSync(this.bag, () => {
      void frame;
    });
  }

  getHealth() {
    return this.bag.health();
  }

  getMetrics() {
    return this.bag.metrics(this.id, 0.05);
  }

  async dispose() {
    this.bag.status = "disposed";
  }
}

export function stepCamera(
  state: { yaw: number; pitch: number },
  input: { yaw: number; pitch: number },
  dt: number,
  motionScale: number,
): { yaw: number; pitch: number } {
  const pitch = state.pitch + input.pitch * motionScale * dt;
  return {
    yaw: state.yaw + input.yaw * motionScale * dt,
    pitch: Math.max(-0.8, Math.min(0.8, pitch)),
  };
}

export function steer(settings: AccessSettings, keys: ReadonlySet<string>): number {
  if (settings.oneHanded) {
    if (keys.has("KeyA")) return 1;
    if (keys.has("KeyW")) return -1;
    return 0;
  }
  return (keys.has(settings.left) ? 1 : 0) - (keys.has(settings.right) ? 1 : 0);
}

export function combatCue(reducedMotion: boolean, hostile: boolean): "none" | "banner" | "motion" {
  if (!hostile) return "none";
  return reducedMotion ? "banner" : "motion";
}
