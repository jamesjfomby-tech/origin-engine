/**
 * FrameProfiler: what each system costs, every frame (spec section 25.2).
 *
 * A frame is one line of time cut into pieces: `start()`, then `lap(system)` after each piece
 * of work charges the time since the last cut to that system, and `end()` closes the frame and
 * charges what nobody claimed to "other". So the systems always add up to the frame.
 *
 * It is always on: everything lives in arrays made once, nothing is allocated per frame, and
 * one lap is one clock read and two additions. `overheadMs()` measures that on this device.
 * Numbers are read with `rows()`, and `record()` hands a frame to the metrics store.
 */
import type { MetricsApi } from "../../core/src/types.ts";

export interface ProfileRow {
  system: string;
  mean: number;
  p50: number;
  p95: number;
  max: number;
  /** Share of all the time measured, 0 to 1. */
  share: number;
}

/** Metrics that keep frames: MetricsStore. */
export type FrameMetrics = Pick<MetricsApi, "record"> & { beginFrame(frame: number): void; endFrame(frame: number): void };

export class FrameProfiler {
  readonly systems: readonly string[];
  readonly frames: number;
  /** Frames recorded since the start (not only those still held). */
  count = 0;
  private ms: Float32Array;
  private totals: Float32Array;
  private at = 0;
  private from = 0;
  private cut = 0;
  private open = false;
  private now: () => number;

  /** `systems` in drawing order; "other" is added. Holds the last `frames` frames. */
  constructor(systems: readonly string[], options: { frames?: number; now?: () => number } = {}) {
    if (!systems.length || new Set(systems).size !== systems.length) throw new Error("a profiler needs system names, each once");
    this.systems = [...systems, "other"];
    this.frames = Math.max(1, options.frames ?? 240);
    this.now = options.now ?? (() => performance.now());
    this.ms = new Float32Array(this.frames * this.systems.length);
    this.totals = new Float32Array(this.frames);
  }

  /** The number `lap` takes for a system. Look it up once, outside the frame. */
  id(system: string): number {
    const i = this.systems.indexOf(system);
    if (i < 0) throw new Error(`the profiler has no system "${system}"`);
    return i;
  }

  start(): void {
    const n = this.systems.length;
    this.ms.fill(0, this.at * n, (this.at + 1) * n);
    this.from = this.cut = this.now();
    this.open = true;
  }

  /** Charges the time since the last cut to a system. Outside a frame it does nothing. */
  lap(id: number): void {
    if (!this.open) return;
    const t = this.now();
    this.ms[this.at * this.systems.length + id]! += t - this.cut;
    this.cut = t;
  }

  /** Moves time already charged in this frame from one system to another: a part measured on its own. */
  move(from: number, to: number, ms: number): void {
    if (!this.open) return;
    const row = this.at * this.systems.length, part = Math.min(Math.max(0, ms), this.ms[row + from]!);
    this.ms[row + from]! -= part;
    this.ms[row + to]! += part;
  }

  /** Closes the frame. Returns its time, ms. */
  end(): number {
    if (!this.open) return 0;
    this.lap(this.systems.length - 1);
    this.open = false;
    const total = this.cut - this.from;
    this.totals[this.at] = total;
    this.at = (this.at + 1) % this.frames;
    this.count++;
    return total;
  }

  get held(): number {
    return Math.min(this.count, this.frames);
  }

  /** One system's time in the last closed frame. */
  last(id: number): number {
    if (!this.count) return 0;
    return this.ms[((this.at + this.frames - 1) % this.frames) * this.systems.length + id]!;
  }

  /** Every system over the frames held, dearest first. Allocates: for a panel or a report, not a hot path. */
  rows(): ProfileRow[] {
    const n = this.held, k = this.systems.length;
    if (!n) return [];
    let all = 0;
    for (let f = 0; f < n; f++) all += this.totals[f]!;
    return this.systems.map((system, s) => {
      const v = new Float32Array(n);
      let sum = 0;
      for (let f = 0; f < n; f++) sum += v[f] = this.ms[f * k + s]!;
      return { system, ...quantiles(v), mean: sum / n, share: all > 0 ? sum / all : 0 };
    }).sort((a, b) => b.mean - a.mean);
  }

  /** The whole frame, over the frames held. */
  total(): Omit<ProfileRow, "system" | "share"> {
    const v = this.totals.slice(0, this.held);
    let sum = 0;
    for (const x of v) sum += x;
    return { mean: v.length ? sum / v.length : 0, ...quantiles(v) };
  }

  /** Writes the last closed frame into the metrics, where diagnose() and Studio read it. */
  record(metrics: FrameMetrics, frame: number): void {
    metrics.beginFrame(frame);
    for (let s = 0; s < this.systems.length; s++) metrics.record(this.systems[s]!, "frame", this.last(s), frame);
    metrics.endFrame(frame);
  }

  /** What profiling one frame with a lap per system costs here, ms. Uses a profiler of its own. */
  overheadMs(repeat = 200): number {
    const p = new FrameProfiler(this.systems.slice(0, -1), { frames: 1, now: this.now });
    const t0 = this.now();
    for (let i = 0; i < repeat; i++) {
      p.start();
      for (let s = 0; s < this.systems.length - 1; s++) p.lap(s);
      p.end();
    }
    return (this.now() - t0) / repeat;
  }

  reset(): void {
    this.at = this.count = 0;
    this.open = false;
  }
}

function quantiles(v: Float32Array): { p50: number; p95: number; max: number } {
  if (!v.length) return { p50: 0, p95: 0, max: 0 };
  v.sort();
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))]!;
  return { p50: q(0.5), p95: q(0.95), max: v[v.length - 1]! };
}

/** The same rows from frames already in the metrics store, whoever recorded them. */
export function profileMetrics(frames: readonly { totalMs: number; services: Record<string, number> }[]): ProfileRow[] {
  const ids = new Set(frames.flatMap((f) => Object.keys(f.services)));
  const all = frames.reduce((n, f) => n + f.totalMs, 0);
  return [...ids].map((system) => {
    const v = Float32Array.from(frames, (f) => f.services[system] ?? 0);
    let sum = 0;
    for (const x of v) sum += x;
    return { system, ...quantiles(v), mean: sum / v.length, share: all > 0 ? sum / all : 0 };
  }).sort((a, b) => b.mean - a.mean);
}
