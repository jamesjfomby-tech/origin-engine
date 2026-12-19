/**
 * Moment awareness and game-event readiness (spec 24.3, slice 43).
 *
 *  - A moment is what the player is doing. Games declare it through the SDK, or the engine
 *    infers it from workload. Each moment has a priority profile: combat favours
 *    responsiveness, exploration favours scenery, crowds and raids favour stability, menus
 *    save power, cinematics favour fidelity.
 *  - EventReadiness prepares for a game event before the player arrives (teleport chosen,
 *    boss arena ahead, entering a city, raid start). It runs the readiness gate from slice
 *    09 in order: residency (build the destination), collision (the destination has ground
 *    to stand on), shaders (warm-up), then budget (reserve headroom for arrival). Arrival
 *    is allowed only when every phase is done; a game may still force it, and that is
 *    recorded.
 *  - PreparationPacer keeps a preparation on time. When the destination is built inside a
 *    per-frame time budget (on the main thread) and its progress so far says it will not be
 *    ready by the expected arrival, the budget grows, but only into the frame's measured
 *    headroom, so the frame target still holds. Detail is never reduced to make the
 *    deadline, and every change of budget is recorded with its reason.
 */

export type Moment = "combat" | "exploration" | "crowd" | "raid" | "menu" | "cinematic" | "travel";

export interface MomentProfile {
  /** Frame target in ms. */
  targetMs: number;
  /** Share of the target the adaptive controller may plan to use. Lower = more stable. */
  headroom: number;
  /** Detail bias in ladder steps: negative = richer, positive = lighter. */
  detailBias: number;
  /** Input-to-photon budget, ms (combat). */
  latencyMs?: number;
  /** Optional frame cap to save power (menus). */
  capFps?: number;
  summary: string;
}

export const MOMENT_PROFILES: Record<Moment, MomentProfile> = {
  combat: { targetMs: 16.7, headroom: 0.7, detailBias: 1, latencyMs: 50, summary: "Responsiveness and readability first." },
  exploration: { targetMs: 16.7, headroom: 0.85, detailBias: -1, summary: "Scenery and view distance first." },
  crowd: { targetMs: 16.7, headroom: 0.7, detailBias: 1, summary: "Stability first with many characters." },
  raid: { targetMs: 16.7, headroom: 0.65, detailBias: 1, latencyMs: 60, summary: "Stability and input first under heavy load." },
  menu: { targetMs: 33.3, headroom: 0.9, detailBias: 0, capFps: 30, summary: "Save power: the world is paused behind the menu." },
  cinematic: { targetMs: 33.3, headroom: 0.9, detailBias: -2, summary: "Fidelity first; steady 30 FPS is fine." },
  travel: { targetMs: 16.7, headroom: 0.8, detailBias: 0, summary: "Balanced; streaming is busiest." },
};

export interface WorkloadSignals {
  enemiesNear?: number;
  characters?: number;
  /** Traveler speed, world units per second. */
  speed?: number;
  uiOpen?: boolean;
  cinematic?: boolean;
}

export class MomentTracker {
  private declared: { moment: Moment; until: number } | null = null;
  private inferred: Moment = "exploration";
  private candidate: Moment = "exploration";
  private candidateSince = 0;
  /** An inferred change must hold this long before it is adopted (no flicker). */
  holdMs = 1500;
  readonly history: { t: number; moment: Moment; source: "declared" | "inferred" }[] = [];

  /** SDK: the game says what is happening, optionally for a limited time. */
  declare(moment: Moment, t: number, durationMs = Infinity): void {
    this.declared = { moment, until: t + durationMs };
    this.history.push({ t, moment, source: "declared" });
  }

  clear(t: number): void {
    this.declared = null;
    this.history.push({ t, moment: this.inferred, source: "inferred" });
  }

  /** Infer from workload when nothing is declared. */
  observe(t: number, s: WorkloadSignals): void {
    if (this.declared && t >= this.declared.until) this.clear(t);
    let m: Moment = "exploration";
    if (s.cinematic) m = "cinematic";
    else if (s.uiOpen) m = "menu";
    else if ((s.enemiesNear ?? 0) >= 8) m = "raid";
    else if ((s.enemiesNear ?? 0) >= 1) m = "combat";
    else if ((s.characters ?? 0) >= 40) m = "crowd";
    else if ((s.speed ?? 0) >= 25) m = "travel";
    if (m !== this.candidate) {
      this.candidate = m;
      this.candidateSince = t;
    }
    // Menus and cinematics apply at once; the rest must hold to avoid flicker.
    const immediate = m === "menu" || m === "cinematic";
    if (m !== this.inferred && (immediate || t - this.candidateSince >= this.holdMs)) {
      this.inferred = m;
      if (!this.declared) this.history.push({ t, moment: m, source: "inferred" });
    }
  }

  get current(): { moment: Moment; source: "declared" | "inferred" } {
    return this.declared ? { moment: this.declared.moment, source: "declared" } : { moment: this.inferred, source: "inferred" };
  }

  get profile(): MomentProfile {
    return MOMENT_PROFILES[this.current.moment];
  }
}

export type GamePhase = "scheduled" | "residency" | "collision" | "shaders" | "budget" | "ready" | "arrived" | "cancelled";

export interface GameEvent {
  id: string;
  kind: "teleport" | "boss-arena" | "city" | "raid" | string;
  x: number;
  y: number;
  z: number;
  /** When the player is expected to arrive (ms). */
  at: number;
}

/** What the readiness gate needs from the world and renderer. */
export interface ReadinessHooks {
  /** Start building the destination. */
  prepare(e: GameEvent): void;
  /** Share of the destination built, 0–1. */
  residency(e: GameEvent): number;
  /** Is there solid ground at the destination? Read from collision, not from a mesh. */
  groundAt(e: GameEvent): number | null;
  /** Compile what the destination draws. Returns true when done. */
  warmShaders?(e: GameEvent): boolean;
  /** Hold headroom for arrival (e.g. one detail step lighter), and release it. */
  reserve?(e: GameEvent): void;
  release?(e: GameEvent): void;
}

export class EventReadiness {
  readonly hooks: ReadinessHooks;
  readonly events = new Map<string, { event: GameEvent; phase: GamePhase; readyAt: number | null; ground: number | null }>();
  readonly log: { t: number; id: string; phase: GamePhase; detail: string }[] = [];

  constructor(hooks: ReadinessHooks) {
    this.hooks = hooks;
  }

  schedule(e: GameEvent, t: number): void {
    this.events.set(e.id, { event: e, phase: "scheduled", readyAt: null, ground: null });
    this.log.push({ t, id: e.id, phase: "scheduled", detail: `${e.kind} at (${Math.round(e.x)}, ${Math.round(e.z)})` });
    this.hooks.prepare(e);
    this.set(e.id, "residency", t, "Building the destination.");
  }

  private set(id: string, phase: GamePhase, t: number, detail: string): void {
    const s = this.events.get(id)!;
    s.phase = phase;
    this.log.push({ t, id, phase, detail });
  }

  /** Advance every event at most one phase. Call once per frame. */
  tick(t: number): void {
    for (const [id, s] of this.events) {
      const e = s.event;
      if (s.phase === "residency" && this.hooks.residency(e) >= 1) this.set(id, "collision", t, "Destination built.");
      else if (s.phase === "collision") {
        s.ground = this.hooks.groundAt(e);
        if (s.ground !== null) this.set(id, "shaders", t, `Ground at y ${s.ground.toFixed(1)}.`);
      } else if (s.phase === "shaders" && (this.hooks.warmShaders?.(e) ?? true)) {
        this.hooks.reserve?.(e);
        this.set(id, "budget", t, "Headroom reserved for arrival.");
      } else if (s.phase === "budget") {
        s.readyAt = t;
        const early = Math.round(e.at - t);
        this.set(id, "ready", t, early >= 0 ? `Ready ${early} ms before the expected arrival.` : `Ready ${-early} ms after the expected arrival.`);
      }
    }
  }

  canArrive(id: string): boolean {
    return this.events.get(id)?.phase === "ready";
  }

  /** The player arrives. Returns whether the destination was ready. */
  arrive(id: string, t: number): { ready: boolean; ground: number | null } {
    const s = this.events.get(id);
    if (!s) return { ready: false, ground: null };
    const ready = s.phase === "ready";
    this.set(id, "arrived", t, ready ? "Arrived ready." : `Arrived before ready (phase ${s.phase}).`);
    this.hooks.release?.(s.event);
    this.events.delete(id);
    return { ready, ground: s.ground };
  }

  cancel(id: string, t: number): void {
    const s = this.events.get(id);
    if (!s) return;
    this.set(id, "cancelled", t, "Cancelled.");
    this.hooks.release?.(s.event);
    this.events.delete(id);
  }
}

export interface PaceInput {
  /** Now, ms. */
  t: number;
  /** When the player is expected to arrive, ms. */
  at: number;
  /** Share of the destination built, 0–1. */
  progress: number;
  /** The usual per-frame build budget, ms. */
  baseMs: number;
  /** Frame time left over last frame, not counting this build's own time, ms (target minus other work). */
  headroomMs: number;
  /** Frame interval, ms. */
  frameMs: number;
}

export interface PaceDecision {
  t: number;
  ms: number;
  reason: string;
}

/**
 * Sizes the per-frame build budget for one preparation so it is ready by its deadline.
 *
 * It measures how much progress each millisecond of budget has bought since progress first
 * moved, and from that the budget needed per remaining frame. The budget is never below the
 * usual one and never above the usual one plus the frame's headroom (less a safety margin),
 * so a device with no spare time keeps its frame rate and simply waits at arrival.
 */
export class PreparationPacer {
  /** Time kept back from the headroom for drawing and garbage collection, ms. */
  readonly marginMs: number;
  /** Ready this long before arrival, to leave frames for the collision, shader and budget phases. */
  readonly leadMs: number;
  readonly decisions: PaceDecision[] = [];
  private p0 = -1;
  private spent = 0;
  private last = -1;
  private lastMs = 0;
  private raised = false;
  /** Most budget granted in one frame, ms. */
  peakMs = 0;
  /** Budget granted beyond the usual one, ms in total. */
  extraMs = 0;

  constructor(options: { marginMs?: number; leadMs?: number } = {}) {
    this.marginMs = options.marginMs ?? 4;
    this.leadMs = options.leadMs ?? 250;
  }

  /** The budget for this frame. Call once per frame while the preparation is under way. */
  budget(i: PaceInput): number {
    const base = Math.max(0, i.baseMs);
    let ms = base;
    let reason = "";
    if (!(i.progress < 1)) {
      reason = "Destination built.";
    } else if (this.p0 < 0) {
      // Nothing measured yet: progress has not moved, so there is no rate to plan from.
      if (this.last >= 0 && i.progress > this.last) {
        // The budget that bought this first step counts toward the rate.
        this.p0 = this.last;
        this.spent = this.lastMs;
      }
      reason = "Measuring the build rate.";
    } else {
      const done = i.progress - this.p0;
      const rate = this.spent > 0 ? done / this.spent : 0; // progress per budget ms
      const frames = Math.max(1, (i.at - this.leadMs - i.t) / Math.max(1, i.frameMs));
      const need = rate > 0 ? (1 - i.progress) / (rate * frames) : Infinity;
      const cap = base + Math.max(0, i.headroomMs - this.marginMs);
      if (need > base) {
        ms = Math.min(cap, need * 1.2);
        reason = ms >= need ? `Behind schedule: ${need.toFixed(1)} ms a frame needed to be ready on time.`
          : `Behind schedule: ${need === Infinity ? "no progress yet" : need.toFixed(1) + " ms a frame needed"}, held to ${cap.toFixed(1)} ms by the frame's headroom.`;
      } else reason = "On schedule.";
      ms = Math.max(base, ms);
    }
    if (this.p0 >= 0) this.spent += ms;
    this.last = i.progress;
    this.lastMs = ms;
    const raised = ms > base + 1e-9;
    if (raised !== this.raised) {
      this.raised = raised;
      this.decisions.push({ t: i.t, ms: +ms.toFixed(2), reason: raised ? reason : `Back to ${base} ms: ${reason}` });
    }
    if (ms > this.peakMs) this.peakMs = ms;
    this.extraMs += ms - base;
    return ms;
  }

  /** Start over for the next preparation (decisions are kept). */
  reset(): void {
    this.p0 = -1;
    this.spent = 0;
    this.last = -1;
    this.lastMs = 0;
    this.raised = false;
    this.peakMs = 0;
    this.extraMs = 0;
  }
}
