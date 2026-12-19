/**
 * ZeroSettings: the one place that decides the optional-detail level, so a player never
 * needs a settings menu (spec 24). Each frame it combines:
 *
 *  - the frame-time rule (measured cost against the target, step down on overrun, step up
 *    after calm windows, back off after a failed step up),
 *  - the moment's profile (24.3): target, headroom and detail bias,
 *  - power and thermal state (24.4): battery and a warm device lower the target to a
 *    steady 30 FPS instead of throttling,
 *  - zone memory (24.4): the level remembered for the zone ahead is proposed before
 *    arrival, and the settled level is remembered on leaving,
 *  - the change masker (24.2): every change waits for a moment the player will not notice,
 *    one step at a time, with no quick reversals.
 *
 * Optional detail only: the ladder never contains essential content, so every level keeps
 * the ground complete. Every change is logged with its reason, and reset() undoes learning.
 */
import { ChangeMasker, type ChangeRecord, type MaskerOptions } from "./perceptual.ts";
import { MOMENT_PROFILES, MomentTracker, type Moment, type WorkloadSignals } from "./moments.ts";
import { ThermalEstimator, powerTarget, type PowerState, type ZoneMemory } from "./zones.ts";

export interface GovernorOptions {
  /** Ladder length, richest (0) first. */
  length: number;
  /** Starting level (from startingProfile or the Calibrator). */
  start: number;
  zones?: ZoneMemory;
  masker?: MaskerOptions;
  /** Frames per measurement window. */
  window?: number;
  /** Calm windows before a step richer. */
  upAfter?: number;
  /** Time in a zone without level changes before its level is remembered. */
  settleMs?: number;
  thermal?: ThermalEstimator;
}

export interface FrameInput {
  t: number;
  /** Time since the previous frame (requestAnimationFrame delta), ms. */
  frameMs: number;
  /** CPU time spent on this frame's work, ms. */
  workMs: number;
  /** Shortest frame the game allows (its frame cap), ms. The target is never faster than this. */
  frameLimitMs?: number;
  angularSpeed?: number;
  cut?: boolean;
  loading?: boolean;
  ui?: boolean;
  zone: string;
  /** The zone the traveler is heading into and when it will arrive. */
  nextZone?: { zone: string; etaMs: number } | null;
  power?: PowerState;
  /** Timing of referenceKernel() this frame, if it ran. Drives heat detection. */
  referenceMs?: number;
  workload?: WorkloadSignals;
}

export class ZeroSettings {
  readonly options: Required<Omit<GovernorOptions, "zones" | "masker" | "thermal">>;
  readonly masker: ChangeMasker;
  readonly moments = new MomentTracker();
  readonly thermal: ThermalEstimator;
  zones?: ZoneMemory;
  /** The level the rule wants, before moment bias and masking. */
  private ruled: number;
  private costs: number[] = [];
  private calm = 0;
  private wait: number;
  private justStepped = false;
  private moment: Moment = "exploration";
  private zone = "";
  private zoneFrames: number[] = [];
  private zoneSettledAt = 0;
  private preparedZone: string | null = null;
  target = { targetMs: 16.7, headroom: 0.8, reason: "" };
  readonly events: { t: number; kind: string; detail: string }[] = [];

  constructor(options: GovernorOptions) {
    this.options = { window: 12, upAfter: 8, settleMs: 8000, ...options };
    this.masker = new ChangeMasker(options.start, options.masker);
    this.thermal = options.thermal ?? new ThermalEstimator();
    this.zones = options.zones;
    this.ruled = options.start;
    this.wait = this.options.upAfter;
  }

  get level(): number {
    return this.masker.level;
  }

  private clamp(l: number): number {
    return Math.max(0, Math.min(this.options.length - 1, l));
  }

  private note(t: number, kind: string, detail: string): void {
    this.events.push({ t, kind, detail });
    if (this.events.length > 200) this.events.splice(0, this.events.length - 200);
  }

  /** Call once per frame. Returns the change applied this frame, if any. */
  frame(f: FrameInput): ChangeRecord | null {
    // Moment and target.
    this.moments.observe(f.t, f.workload ?? {});
    const m = this.moments.current.moment;
    const profile = this.moments.profile;
    const prevTarget = this.target.targetMs;
    this.target = powerTarget(profile, f.power ?? { charging: null, level: null }, this.thermal.warm);
    if (f.frameLimitMs !== undefined && f.frameLimitMs > this.target.targetMs) {
      this.target = { ...this.target, targetMs: f.frameLimitMs, reason: `${this.target.reason} The game caps frames at ${f.frameLimitMs.toFixed(1)} ms.` };
    }
    if (this.target.targetMs !== prevTarget) this.note(f.t, "target", `${this.target.targetMs.toFixed(1)} ms: ${this.target.reason}`);
    if (m !== this.moment) {
      const before = MOMENT_PROFILES[this.moment].detailBias;
      this.moment = m;
      const shift = profile.detailBias - before;
      if (shift) this.ruled = this.clamp(this.ruled + shift);
      this.note(f.t, "moment", `${m}: ${profile.summary}`);
      this.masker.propose(this.ruled, f.t, `Moment is ${m}: ${profile.summary}`, shift > 0);
    }

    // Heat: the same fixed work getting slower (not the scene getting heavier).
    if (f.referenceMs !== undefined) this.thermal.observe(f.t, -1, f.referenceMs);

    // Frame-time rule over windows. A frame that missed its slot counts at its full
    // length; otherwise the CPU work is the cost (vsync hides headroom in the delta).
    const cost = f.frameMs > this.target.targetMs * 1.15 ? f.frameMs : f.workMs;
    this.costs.push(cost);
    if (this.costs.length >= this.options.window) {
      const sorted = [...this.costs].sort((a, b) => a - b);
      const c = sorted[Math.floor(sorted.length / 2)]!;
      this.costs.length = 0;
      const budget = this.target.targetMs * this.target.headroom;
      // The masker dropped a proposal that found no moment to hide in: follow it, or the rule
      // would wait for that change forever and stop reacting.
      if (this.ruled !== this.level && this.masker.pending === null) {
        this.ruled = this.level;
        this.justStepped = false;
      }
      if (c > budget && this.ruled < this.level) {
        // Over budget while a richer step waits: give that step up.
        this.ruled = this.level;
        this.justStepped = false;
      } else if (c > this.target.targetMs && this.ruled > this.level) {
        // A lighter step was waiting politely, and frames now miss the target: it is urgent.
        this.masker.propose(this.ruled, f.t, `Frames cost ${c.toFixed(1)} ms, over the ${this.target.targetMs.toFixed(1)} ms target.`, true);
      }
      if (c > budget && this.level === this.ruled) {
        if (this.justStepped) {
          this.wait = Math.min(128, this.wait * 2);
          this.note(f.t, "backoff", `Step richer did not fit; next try after ${this.wait} calm windows.`);
        }
        this.calm = 0;
        if (this.ruled < this.options.length - 1) {
          this.ruled++;
          this.masker.propose(this.ruled, f.t, `Frames cost ${c.toFixed(1)} ms, over ${budget.toFixed(1)} ms.`, c > this.target.targetMs);
        }
        this.justStepped = false;
      } else if (c <= budget * 0.6) {
        this.calm++;
        if (this.calm >= this.wait && this.ruled > 0 && this.level === this.ruled) {
          this.ruled--;
          this.calm = 0;
          this.justStepped = true;
          this.masker.propose(this.ruled, f.t, `Calm for ${this.wait} windows at ${c.toFixed(1)} ms; trying richer detail.`);
        } else this.justStepped = false;
      } else {
        this.calm = 0;
        this.justStepped = false;
      }
    }

    // Zones: adjust before arrival, remember on settling.
    if (this.zones && f.nextZone && f.nextZone.zone !== this.zone && f.nextZone.etaMs < 3000 && this.preparedZone !== f.nextZone.zone) {
      const remembered = this.zones.arrivalLevel(f.nextZone.zone);
      this.preparedZone = f.nextZone.zone;
      if (remembered !== null && remembered !== this.ruled) {
        this.ruled = this.clamp(remembered);
        this.masker.propose(this.ruled, f.t, `Entering zone ${f.nextZone.zone}: remembered level ${remembered + 1} for this device.`, remembered > this.level);
        this.note(f.t, "zone", `Pre-adjusting for zone ${f.nextZone.zone} in ${Math.round(f.nextZone.etaMs)} ms.`);
      }
    }
    if (f.zone !== this.zone) {
      this.zone = f.zone;
      this.zoneFrames = [];
      this.zoneSettledAt = f.t;
      this.preparedZone = null;
    }
    this.zoneFrames.push(f.frameMs);
    if (this.zoneFrames.length > 3600) this.zoneFrames.splice(0, 600);

    const rec = this.masker.frame({ t: f.t, angularSpeed: f.angularSpeed, cut: f.cut, loading: f.loading, ui: f.ui });
    if (rec) {
      this.zoneSettledAt = f.t;
      this.zoneFrames = [];
    } else if (this.zones && f.t - this.zoneSettledAt >= this.options.settleMs && this.zoneFrames.length >= 60) {
      const s = [...this.zoneFrames].sort((a, b) => a - b);
      this.zones.record(this.zone, this.level, s[Math.floor(0.99 * (s.length - 1))]!);
      this.zoneSettledAt = f.t;
      this.note(f.t, "remember", `Zone ${this.zone}: level ${this.level + 1} settled.`);
    }
    return rec;
  }

  /** Forget learned zones and go back to the given level (player control, section 1). */
  reset(level: number, t: number): void {
    this.ruled = this.clamp(level);
    this.masker.set(this.ruled, t, "Reset by the player.");
    this.calm = 0;
    this.wait = this.options.upAfter;
    void this.zones?.forget();
  }
}

