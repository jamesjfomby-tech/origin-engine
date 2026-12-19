/**
 * Idle-time preparation (spec section 25.2): when frames have measured time to spare and the
 * ground around the player is finished, the place they are likely to be next is built ahead.
 *
 * The caller names the likely places (where the player is heading comes first, then what the
 * game knows: a waypoint, a camp, the last teleport). One is prepared at a time. Rules:
 *  - The present comes first. While anything near the player is still being built, or a game
 *    event is being prepared (slice 43), nothing is started and what was started stops.
 *  - Only measured headroom counts: the smallest over the last frames, not the average. Below
 *    `minHeadroomMs` preparation stops; it resumes only after a calm stretch.
 *  - It never asks for more frame time than the streaming budget already allows; it uses what
 *    the budget leaves over.
 *  - Every start and stop is logged with its reason, `enabled = false` turns it off, and
 *    `reset()` forgets everything.
 */
export interface LikelyPlace {
  id: string;
  x: number;
  y: number;
  z: number;
  /** Why this place is likely, for the log. */
  why: string;
}

export interface IdleHooks {
  prepare(id: string, x: number, y: number, z: number): void;
  cancel(id: string): void;
  /** Share of a place that is built, 0 to 1. Asked at most every `checkEvery` frames. */
  readiness(x: number, y: number, z: number): number;
}

export interface IdleFrame {
  t: number;
  /** Frame time left over, ms: the target minus the work measured last frame. */
  headroomMs: number;
  /** Building near the player, or preparing an event: anything that comes first. */
  busy: string | null;
  places: readonly LikelyPlace[];
}

export class IdlePreparation {
  enabled = true;
  readonly log: { t: number; id: string; what: "start" | "done" | "stop"; reason: string }[] = [];
  readonly stats = { started: 0, finished: 0, stopped: 0, activeFrames: 0 };
  readonly minHeadroomMs: number;
  readonly calmFrames: number;
  readonly checkEvery: number;
  private hooks: IdleHooks;
  private active: LikelyPlace | null = null;
  private calm = 0;
  private sinceCheck = 0;
  /** Finished places kept in memory, and what they cost, newest last. */
  private kept: LikelyPlace[] = [];
  readonly keep: number;

  constructor(hooks: IdleHooks, options: { minHeadroomMs?: number; calmFrames?: number; checkEvery?: number; keep?: number } = {}) {
    this.hooks = hooks;
    this.minHeadroomMs = options.minHeadroomMs ?? 4;
    this.calmFrames = options.calmFrames ?? 30;
    this.checkEvery = options.checkEvery ?? 10;
    this.keep = options.keep ?? 1;
  }

  get preparing(): string | null {
    return this.active?.id ?? null;
  }

  /** Once a frame. */
  step(f: IdleFrame): void {
    if (!this.enabled) return void (this.active && this.stop(f.t, "Turned off."));
    const tight = f.headroomMs < this.minHeadroomMs;
    this.calm = tight || f.busy ? 0 : this.calm + 1;
    if (this.active) {
      if (tight) return this.stop(f.t, `Only ${f.headroomMs.toFixed(1)} ms of the frame to spare.`);
      if (f.busy) return this.stop(f.t, f.busy);
      this.stats.activeFrames++;
      if (++this.sinceCheck < this.checkEvery) return;
      this.sinceCheck = 0;
      const a = this.active;
      if (this.hooks.readiness(a.x, a.y, a.z) >= 1) {
        this.active = null;
        this.stats.finished++;
        this.note(f.t, a.id, "done", "Built ahead.");
        this.kept = this.kept.filter((k) => k.id !== a.id);
        this.kept.push(a);
        while (this.kept.length > this.keep) this.hooks.cancel(this.kept.shift()!.id);
      } else if (!f.places.some((p) => p.id === a.id)) this.stop(f.t, "No longer likely.");
      return;
    }
    if (this.calm < this.calmFrames || ++this.sinceCheck < this.checkEvery) return;
    this.sinceCheck = 0;
    for (const p of f.places) {
      if (this.hooks.readiness(p.x, p.y, p.z) >= 1) continue;
      this.active = { ...p };
      this.hooks.prepare(p.id, p.x, p.y, p.z);
      this.stats.started++;
      this.note(f.t, p.id, "start", `${p.why} ${f.headroomMs.toFixed(1)} ms of the frame to spare.`);
      return;
    }
  }

  reset(): void {
    if (this.active) this.hooks.cancel(this.active.id);
    for (const k of this.kept) this.hooks.cancel(k.id);
    this.active = null;
    this.kept = [];
    this.calm = this.sinceCheck = 0;
  }

  private stop(t: number, reason: string): void {
    const a = this.active!;
    this.active = null;
    this.calm = 0;
    this.stats.stopped++;
    this.hooks.cancel(a.id);
    this.note(t, a.id, "stop", reason);
  }

  private note(t: number, id: string, what: "start" | "done" | "stop", reason: string): void {
    this.log.push({ t, id, what, reason });
    if (this.log.length > 100) this.log.shift();
  }
}

/** Where a traveler will be in `seconds`, when they are going anywhere. */
export function placeAhead(x: number, y: number, z: number, vx: number, vz: number, seconds = 6, minSpeed = 2, maxDistance = 400): LikelyPlace | null {
  const speed = Math.hypot(vx, vz);
  if (speed < minSpeed) return null;
  const d = Math.min(maxDistance, speed * seconds) / speed;
  return { id: "ahead", x: x + vx * d, y, z: z + vz * d, why: `Heading there at ${speed.toFixed(0)} m/s.` };
}
