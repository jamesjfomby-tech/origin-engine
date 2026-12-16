/**
 * Perceptual quality objective and unnoticeable changes (spec 24.2, slice 42).
 *
 *  - perceptualScore(): ranks what players perceive. Frame consistency (P95, P99) and
 *    input latency first, then visual completeness, then detail. Average FPS is not in it.
 *  - ChangeMasker: holds a detail change until the player is unlikely to see it (fast camera
 *    turn, a cut, a loading screen, a UI transition), applies it one step at a time, and
 *    refuses to reverse direction within `minFlipMs`. A downgrade the frame needs right now
 *    (sustained overrun) is applied after `maxWaitMs` even unmasked, because a stutter is
 *    more visible than a step in detail. Every change is recorded with its reason.
 *  - AttentionMap: importance of a point for building and keeping detail: the player,
 *    current targets, enemies and interactive objects, and the screen centre. Periphery and
 *    distance are reduced first.
 */

export interface PerceptualWindow {
  p95: number;
  p99: number;
  targetMs: number;
  /** Input-to-photon latency estimate, ms. Optional. */
  latencyMs?: number;
  /** Visual completeness 0–1 (pixel coverage). */
  coverage: number;
  /** Optional detail 0–1 (1 = richest level). */
  detail: number;
}

/**
 * Higher is better, in [0, 100]. Weights: consistency 45, latency 15, completeness 30,
 * detail 10. Completeness under 99% is penalised hard: it is essential content.
 */
export function perceptualScore(w: PerceptualWindow): number {
  const over = (v: number) => Math.max(0, v / w.targetMs - 1);
  const consistency = Math.max(0, 1 - 0.6 * over(w.p95) - 0.4 * over(w.p99));
  const latency = w.latencyMs === undefined ? consistency : Math.max(0, 1 - Math.max(0, w.latencyMs - 2 * w.targetMs) / (4 * w.targetMs));
  const completeness = w.coverage >= 0.99 ? 1 : Math.max(0, 1 - (0.99 - w.coverage) * 20);
  return 45 * consistency + 15 * latency + 30 * completeness + 10 * Math.max(0, Math.min(1, w.detail));
}

export interface MaskContext {
  /** Time in ms. */
  t: number;
  /** Camera turn rate, radians per second. */
  angularSpeed?: number;
  cut?: boolean;
  loading?: boolean;
  ui?: boolean;
}

export interface ChangeRecord {
  t: number;
  from: number;
  to: number;
  maskedBy: "turn" | "cut" | "loading" | "ui" | "urgent" | "immediate";
  reason: string;
}

export interface MaskerOptions {
  /** A turn faster than this hides a change (rad/s). */
  turnSpeed?: number;
  /** No reversal of direction sooner than this after the last change. */
  minFlipMs?: number;
  /** An urgent downgrade waits at most this long for a masking moment. */
  maxWaitMs?: number;
  /** Non-urgent changes wait at most this long, then are dropped and proposed again later. */
  maxHoldMs?: number;
}

export class ChangeMasker {
  readonly options: Required<MaskerOptions>;
  level: number;
  readonly log: ChangeRecord[] = [];
  private target: number;
  private reason = "";
  private urgent = false;
  private since = 0;
  private lastChange = -Infinity;
  private lastDirection = 0;

  constructor(level: number, options: MaskerOptions = {}) {
    this.options = { turnSpeed: 1.2, minFlipMs: 10000, maxWaitMs: 1500, maxHoldMs: 20000, ...options };
    this.level = level;
    this.target = level;
  }

  get pending(): number | null {
    return this.target === this.level ? null : this.target;
  }

  /** Ask for a level (higher index = less detail). `urgent` only matters for downgrades. */
  propose(level: number, t: number, reason: string, urgent = false): void {
    if (level === this.target) {
      if (urgent && level > this.level) this.urgent = true;
      return;
    }
    this.target = level;
    this.reason = reason;
    this.urgent = urgent && level > this.level;
    this.since = t;
  }

  /** Apply a change now, without masking: loading screens and the first frame. */
  set(level: number, t: number, reason: string): void {
    if (level !== this.level) this.log.push({ t, from: this.level, to: level, maskedBy: "immediate", reason });
    this.level = this.target = level;
    this.lastChange = t;
    this.lastDirection = 0;
  }

  /** Call every frame. Returns the change applied this frame, if any. */
  frame(ctx: MaskContext): ChangeRecord | null {
    if (this.target === this.level) return null;
    const dir = Math.sign(this.target - this.level);
    const waited = ctx.t - this.since;
    // Hysteresis: never reverse direction quickly, masked or not.
    if (this.lastDirection && dir !== this.lastDirection && ctx.t - this.lastChange < this.options.minFlipMs) return null;
    let by: ChangeRecord["maskedBy"] | null = null;
    if (ctx.loading) by = "loading";
    else if (ctx.cut) by = "cut";
    else if (ctx.ui) by = "ui";
    else if ((ctx.angularSpeed ?? 0) >= this.options.turnSpeed) by = "turn";
    else if (this.urgent && waited >= this.options.maxWaitMs) by = "urgent";
    if (!by) {
      if (!this.urgent && waited > this.options.maxHoldMs) this.target = this.level; // drop; it will be proposed again
      return null;
    }
    // Loading screens can take the whole change; otherwise one step at a time.
    const to = by === "loading" ? this.target : this.level + dir;
    const rec: ChangeRecord = { t: ctx.t, from: this.level, to, maskedBy: by, reason: this.reason };
    this.level = to;
    this.lastChange = ctx.t;
    this.lastDirection = dir;
    this.since = ctx.t;
    if (this.level === this.target) this.urgent = false;
    this.log.push(rec);
    return rec;
  }

  /** Direction reversals closer together than `windowMs` (the 24.2 acceptance check). */
  flipsWithin(windowMs: number): number {
    let n = 0;
    let prevDir = 0, prevT = -Infinity;
    for (const r of this.log) {
      const d = Math.sign(r.to - r.from);
      if (prevDir && d !== prevDir && r.t - prevT < windowMs) n++;
      prevDir = d;
      prevT = r.t;
    }
    return n;
  }
}

export interface AttentionTarget {
  x: number;
  y: number;
  z: number;
  /** 1 = normal, 3 = the player character. */
  weight: number;
  /** Radius of full importance, world units. */
  radius: number;
}

export class AttentionMap {
  targets: AttentionTarget[] = [];
  camera: { x: number; y: number; z: number; fx: number; fy: number; fz: number } | null = null;
  /** Half-angle of the protected screen centre, radians. */
  centreAngle = 0.35;

  /** Importance of a point, ≥ 0.25. Player and targets dominate; then the screen centre; then distance. */
  importance(x: number, y: number, z: number): number {
    let v = 0.25;
    for (const t of this.targets) {
      const d = Math.hypot(x - t.x, y - t.y, z - t.z);
      v = Math.max(v, t.weight * (d <= t.radius ? 1 : t.radius / d));
    }
    const c = this.camera;
    if (c) {
      const dx = x - c.x, dy = y - c.y, dz = z - c.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const cos = (dx * c.fx + dy * c.fy + dz * c.fz) / d;
      if (cos >= Math.cos(this.centreAngle)) v = Math.max(v, 1.5 * Math.min(1, 200 / d));
      else if (cos > 0) v = Math.max(v, 0.6 * Math.min(1, 200 / d));
    }
    return v;
  }

  /** Points whose detail must not be reduced (player and weighted targets). */
  protectedPoints(minWeight = 1): AttentionTarget[] {
    return this.targets.filter((t) => t.weight >= minWeight);
  }
}
