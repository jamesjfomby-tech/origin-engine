/**
 * Player, device and zone memory with power and thermal awareness (spec 24.4, slice 44).
 *
 *  - ZoneMemory remembers, per device class and per world zone, the detail level that
 *    settled there and the frame-time P99 it held ("this city is heavy on this laptop").
 *    Before the traveler enters a zone, the remembered level is proposed, so the engine
 *    adjusts before arrival instead of after a drop. Saves are signed (Ed25519), versioned
 *    and bounded (least recently visited zones are dropped first).
 *  - PowerPolicy chooses the frame target: on battery it prefers efficiency; when the
 *    device runs warm (ThermalEstimator), it holds a steady 30 FPS instead of reaching 60
 *    and throttling.
 *  - Sync is opt-in, carries only performance profiles, and verifies signatures on import.
 *  - A player can forget everything at any time.
 *
 * Learner state (AdaptiveLearner) is remembered by LearnerMemory (packages/intelligence);
 * this module remembers zones and settings.
 */
import { signText, verifyText } from "../../intelligence/src/signing.ts";
import type { KeyValueStore } from "../../intelligence/src/memory.ts";

export interface ZoneRecord {
  /** Settled detail level (0 = richest). */
  level: number;
  /** Frame-time P99 while settled, ms. */
  p99: number;
  visits: number;
  /** Logical clock of the last visit, for bounded eviction. */
  seen: number;
}

export interface ZoneState {
  format: "origin.zones";
  version: 1;
  deviceClass: string;
  clock: number;
  zones: Record<string, ZoneRecord>;
}

export interface SignedZones {
  state: ZoneState;
  signature: string;
}

/** Square zones of `size` world units, named by grid cell. Games may name their own. */
export function gridZone(x: number, z: number, size = 512): string {
  return `${Math.floor(x / size)},${Math.floor(z / size)}`;
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

const zonesBody = (s: ZoneState) => `zones|${canonical(s)}`;

export class ZoneMemory {
  readonly deviceClass: string;
  readonly maxZones: number;
  state: ZoneState;

  constructor(deviceClass: string, maxZones = 64) {
    this.deviceClass = deviceClass;
    this.maxZones = maxZones;
    this.state = { format: "origin.zones", version: 1, deviceClass, clock: 0, zones: {} };
  }

  get(zone: string): ZoneRecord | null {
    return this.state.zones[zone] ?? null;
  }

  /** Record a settled level and P99 for a zone. Keeps a running blend across visits. */
  record(zone: string, level: number, p99: number): void {
    const s = this.state;
    s.clock++;
    const prev = s.zones[zone];
    s.zones[zone] = prev
      ? { level, p99: prev.p99 * 0.5 + p99 * 0.5, visits: prev.visits + 1, seen: s.clock }
      : { level, p99, visits: 1, seen: s.clock };
    this.trim();
  }

  /** Bounded size: drop the least recently visited zones. */
  private trim(): void {
    const s = this.state;
    const names = Object.keys(s.zones);
    if (names.length <= this.maxZones) return;
    names.sort((a, b) => s.zones[a]!.seen - s.zones[b]!.seen);
    for (const n of names.slice(0, names.length - this.maxZones)) delete s.zones[n];
  }

  /** The level to use on arrival in a zone, if one was learned. */
  arrivalLevel(zone: string): number | null {
    return this.state.zones[zone]?.level ?? null;
  }

  async sign(privateKey: CryptoKey): Promise<SignedZones> {
    const state = JSON.parse(JSON.stringify(this.state)) as ZoneState;
    return { state, signature: await signText(zonesBody(state), privateKey) };
  }

  /** Accept a signed state for this device class. Refusals leave memory unchanged. */
  async accept(signed: SignedZones, publicKey: string): Promise<{ ok: boolean; reason: string }> {
    const s = signed?.state;
    if (!s || s.format !== "origin.zones" || s.version !== 1 || typeof signed.signature !== "string") return { ok: false, reason: "Zone memory is malformed or from another version." };
    if (s.deviceClass !== this.deviceClass) return { ok: false, reason: `Zone memory is for ${s.deviceClass}, this device is ${this.deviceClass}.` };
    if (!(await verifyText(zonesBody(s), signed.signature, publicKey))) return { ok: false, reason: "Zone memory signature does not verify." };
    for (const r of Object.values(s.zones)) {
      if (!r || !Number.isInteger(r.level) || r.level < 0 || !Number.isFinite(r.p99)) return { ok: false, reason: "Zone memory has an invalid record." };
    }
    this.state = s;
    // A save from a larger bound is trimmed to this one.
    this.trim();
    return { ok: true, reason: `Remembered ${Object.keys(s.zones).length} zones on this ${this.deviceClass}.` };
  }

  async save(store: KeyValueStore, privateKey: CryptoKey): Promise<number> {
    const text = JSON.stringify(await this.sign(privateKey));
    await store.setItem(`origin.zones.${this.deviceClass}`, text);
    return text.length;
  }

  async load(store: KeyValueStore, publicKey: string): Promise<{ ok: boolean; reason: string }> {
    let text: string | null;
    try {
      text = await store.getItem(`origin.zones.${this.deviceClass}`);
    } catch {
      return { ok: false, reason: "Memory store unavailable." };
    }
    if (!text) return { ok: false, reason: "No zones remembered on this device yet." };
    try {
      return await this.accept(JSON.parse(text), publicKey);
    } catch {
      return { ok: false, reason: "Zone memory is corrupted." };
    }
  }

  /** Forget every zone on this device (player control). */
  async forget(store?: KeyValueStore): Promise<void> {
    this.state = { format: "origin.zones", version: 1, deviceClass: this.deviceClass, clock: 0, zones: {} };
    if (store?.removeItem) await store.removeItem(`origin.zones.${this.deviceClass}`);
  }

  /**
   * Opt-in sync: a signed bundle with performance profiles only. Refused without opt-in.
   * The bundle holds zone names, levels and P99s, nothing else.
   */
  async exportForSync(optIn: boolean, privateKey: CryptoKey): Promise<SignedZones | null> {
    if (!optIn) return null;
    return this.sign(privateKey);
  }

  async importFromSync(optIn: boolean, bundle: SignedZones, publicKey: string): Promise<{ ok: boolean; reason: string }> {
    if (!optIn) return { ok: false, reason: "Sync is off (not opted in)." };
    return this.accept(bundle, publicKey);
  }
}

/**
 * A fixed piece of CPU work, timed. A throttling device runs it slower; a heavier scene
 * does not, so its timing separates heat from workload. About 0.1–0.3 ms on a laptop.
 */
let kernelSink = 0;
export function referenceKernel(repeat = 1): number {
  const t0 = globalThis.performance ? performance.now() : Date.now();
  let acc = 0;
  for (let r = 0; r < repeat; r++) for (let i = 1; i < 60000; i++) acc += Math.sqrt(i) * 1.0000001;
  kernelSink = acc;
  return (globalThis.performance ? performance.now() : Date.now()) - t0;
}
export const kernelResult = () => kernelSink;

/**
 * Watches the cost of the same work over time. A device that throttles runs the same work
 * slower and slower; when the cost of a key (a reference kernel, or one level of detail on
 * a fixed scene) stays `rise` above its settled cost for `holdMs`, the device is warm. It
 * cools when the cost returns. Feed it work whose size does not change with the scene.
 */
export class ThermalEstimator {
  readonly rise: number;
  readonly holdMs: number;
  /** Readings per decision: the median of the last `samples` is compared, never one reading. */
  readonly samples: number;
  private baseline = new Map<number, number>();
  private recent = new Map<number, { t: number; ms: number }[]>();
  private warmSince: number | null = null;
  warm = false;

  constructor(rise = 0.25, holdMs = 30000, samples = 5) {
    this.rise = rise;
    this.holdMs = holdMs;
    this.samples = Math.max(1, samples);
  }

  /** Report one timing of the same work at a key (a level, or -1 for the reference kernel). */
  observe(t: number, level: number, costMs: number): void {
    let r = this.recent.get(level);
    if (!r) this.recent.set(level, (r = []));
    r.push({ t, ms: costMs });
    if (r.length > this.samples) r.shift();
    // Timers are coarse and single readings jump (a timer tick, a pause), so decisions use
    // the median of recent readings.
    if (r.length < Math.min(this.samples, 3)) return;
    const sorted = r.map((x) => x.ms).sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1]!;
    const b = this.baseline.get(level);
    if (b === undefined) {
      this.baseline.set(level, median);
      return;
    }
    // The baseline follows improvements only, so slow drift up is not absorbed.
    if (median < b) this.baseline.set(level, b * 0.9 + median * 0.1);
    const limit = b * (1 + this.rise);
    if (median > limit) {
      // The streak began with the oldest slow reading still in the window.
      this.warmSince ??= r.find((x) => x.ms > limit)?.t ?? t;
      if (t - this.warmSince >= this.holdMs) this.warm = true;
    } else {
      this.warmSince = null;
      if (median <= b * (1 + this.rise / 2)) this.warm = false;
    }
  }
}

/**
 * Repeat count that makes `referenceKernel` take at least `minMs`, so its timing is well
 * above the browser's timer resolution (often 0.1 ms). Uses the fastest of a few runs.
 */
export function referenceRepeat(minMs = 1): number {
  let best = Infinity;
  for (let i = 0; i < 5; i++) best = Math.min(best, referenceKernel(1));
  return Math.max(1, Math.ceil(minMs / Math.max(best, 0.02)));
}

export interface PowerState {
  /** null: no battery (mains). */
  charging: boolean | null;
  level: number | null;
}

/**
 * Frame target from power and thermal state:
 *  - warm device: steady 30 FPS (33.3 ms) rather than 60 then throttling;
 *  - on battery below 20%: 30 FPS to save power;
 *  - on battery otherwise: 60 FPS with more headroom (efficiency);
 *  - mains: the moment's own target.
 */
export function powerTarget(base: { targetMs: number; headroom: number }, power: PowerState, warm: boolean): { targetMs: number; headroom: number; reason: string } {
  if (warm) return { targetMs: Math.max(base.targetMs, 33.3), headroom: Math.min(base.headroom, 0.8), reason: "Device is warm: holding a steady 30 FPS." };
  if (power.charging === false && (power.level ?? 1) < 0.2) return { targetMs: Math.max(base.targetMs, 33.3), headroom: base.headroom, reason: "Battery low: 30 FPS to save power." };
  if (power.charging === false) return { targetMs: base.targetMs, headroom: Math.min(base.headroom, 0.7), reason: "On battery: extra headroom for efficiency." };
  return { ...base, reason: "On mains power." };
}
