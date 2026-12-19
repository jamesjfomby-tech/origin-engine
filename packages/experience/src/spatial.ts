/**
 * Spatial audio: sounds placed in the world, mixed through a fixed pool of voices
 * (spec slice 38, "audio (spatial, pooled)").
 *
 * The game says where a sound is; this module decides what the player hears:
 *  - Distance: an inverse distance law with a reference distance and a hard range, so a
 *    sound past its range costs nothing.
 *  - Direction: positions are turned into the listener's frame each frame and fed to a
 *    PannerNode (HRTF where the browser offers it). Without a PannerNode a StereoPannerNode
 *    pans left and right; without that, sound is still heard, centred.
 *  - Occlusion: a caller-supplied line-of-sight test (the voxel raycast in the showcase)
 *    muffles and lowers sounds behind terrain. Rays are rationed per frame; an emitter keeps
 *    its last answer until its turn comes again.
 *  - Pooling: at most `voices` emitters are heard at once, chosen by how loud each would be
 *    at the listener times its priority. The rest are virtual: tracked, but costing no audio
 *    nodes. A looping emitter that wins a voice back resumes with a short fade; a one-shot
 *    that cannot get a voice when it starts is dropped and counted.
 *  - Budget: when the per-frame mixing cost stays over budget, the voice cap steps down
 *    (optional detail), with the reason recorded; it steps back up once there is room.
 *    `pinVoices()` fixes the cap and `reset()` undoes every adaptive choice.
 *
 * Sound never decides gameplay and can never break it: with no audio device every call is a
 * silent no-op that still keeps the mix bookkeeping (so it can be measured and tested), and
 * a failing synth, panner or occlusion test is caught, counted and reported through health.
 */

import { platform } from "../../core/src/platform.ts";
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/contracts.ts";
import type { AudioContextLike } from "./ambience.ts";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** The player's ears. Forward is (-sin yaw, 0, -cos yaw), as for a camera with rotation.y = yaw. */
export interface Listener extends Vec3 {
  yaw: number;
}

interface ParamLike {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  setTargetAtTime(v: number, t: number, k: number): unknown;
}

interface NodeLike {
  connect(target: unknown): unknown;
  disconnect?(target?: unknown): unknown;
}

/** The extra node types spatial audio may use. Both are optional: older engines lack them. */
export interface SpatialContextLike extends AudioContextLike {
  createPanner?(): NodeLike & {
    panningModel: string;
    distanceModel: string;
    refDistance: number;
    rolloffFactor: number;
    maxDistance: number;
    positionX?: ParamLike;
    positionY?: ParamLike;
    positionZ?: ParamLike;
    setPosition?(x: number, y: number, z: number): unknown;
  };
  createStereoPanner?(): NodeLike & { pan: ParamLike };
}

/** Where a sound's nodes go, and when it starts. Returned `stop` ends a looping sound. */
export interface SynthContext {
  ctx: SpatialContextLike;
  out: NodeLike;
  at: number;
  random: () => number;
  noise: unknown;
}
export type Synth = (s: SynthContext) => { stop(at: number): void } | void;

export interface SoundDef {
  synth: Synth;
  /** Distance at which the sound plays at its own volume (metres). */
  ref?: number;
  /** Past this the sound is silent and virtual (metres). */
  range?: number;
  /** Multiplies loudness when choosing who gets a voice. */
  priority?: number;
  /** Length of a one-shot in seconds, for bookkeeping. Ignored for loops. */
  duration?: number;
  loop?: boolean;
}

export interface SpatialOptions {
  /** Creates or returns the audio context. Default: the browser's AudioContext, if any. */
  context?: () => SpatialContextLike | null;
  /** Where the mix goes. Default: the context's destination. */
  output?: () => unknown;
  sounds: Record<string, SoundDef>;
  /** Most emitters heard at once. */
  voices?: number;
  /** Fewest voices adaptation may leave. */
  minVoices?: number;
  /** Line of sight between two points: true when something solid is in between. */
  occluded?: (from: Vec3, to: Vec3) => boolean;
  /** Occlusion tests allowed per update. */
  raysPerFrame?: number;
  /** Mixing cost the module aims to stay under, per frame (ms). */
  budgetMs?: number;
  /** Loudness below which an emitter is not worth a voice (0 to 1). */
  audibleBelow?: number;
  volume?: number;
  random?: () => number;
  now?: () => number;
}

export interface EmitterInfo {
  id: number;
  sound: string;
  x: number;
  y: number;
  z: number;
  /** Loudness at the listener (0 to 1) after distance and occlusion. */
  heard: number;
  voiced: boolean;
  occluded: boolean;
}

export interface SpatialStats {
  emitters: number;
  voiced: number;
  virtual: number;
  started: number;
  /** One-shots that never got a voice (the sum of the two below). */
  dropped: number;
  /** ...because they were out of range, too quiet or too muffled to hear at the listener. */
  droppedQuiet: number;
  /** ...because louder sounds held every voice. */
  droppedOutranked: number;
  /** Voices taken from a quieter emitter for a louder one. */
  stolen: number;
  resumed: number;
  rays: number;
  errors: number;
  lastError: string;
  lastMs: number;
  maxMs: number;
  totalMs: number;
  updates: number;
  /** Which way audio is placed: "hrtf", "equalpower", "stereo", "centre" or "silent". */
  panning: string;
}

export interface SpatialDecision {
  at: number;
  voices: number;
  reason: string;
}

interface Voice {
  gain: NodeLike & { gain: ParamLike };
  filter: NodeLike & { frequency: ParamLike };
  panner: ReturnType<NonNullable<SpatialContextLike["createPanner"]>> | null;
  stereo: (NodeLike & { pan: ParamLike }) | null;
  source: NodeLike | null;
  stop: ((at: number) => void) | null;
  owner: Emitter | null;
  /** Context time the voice is free again (after its release fade). */
  freeAt: number;
}

interface Emitter {
  id: number;
  sound: string;
  def: SoundDef;
  x: number;
  y: number;
  z: number;
  volume: number;
  loop: boolean;
  /** Context-independent clock (seconds) at which a one-shot is over. */
  endsAt: number;
  started: boolean;
  voice: Voice | null;
  heard: number;
  occluded: boolean;
  occlusion: number;
  rayAt: number;
  removed: boolean;
}

const OCCLUDED_GAIN = 0.35;
const OPEN_CUTOFF = 18000;
const OCCLUDED_CUTOFF = 700;
const FADE = 0.06;

/** Loudness of a sound at distance d: 1 inside ref, falling as ref/d, 0 past range. */
export function distanceGain(d: number, ref = 4, range = 80): number {
  if (!(d < range)) return 0;
  // Fade the last 20% of the range to zero so a sound never stops with a click.
  const edge = d > range * 0.8 ? (range - d) / (range * 0.2) : 1;
  return (d <= ref ? 1 : ref / d) * edge;
}

/** A world point in the listener's frame: x right, y up, z behind (Web Audio's convention). */
export function toListener(l: Listener, p: Vec3): Vec3 {
  const dx = p.x - l.x, dy = p.y - l.y, dz = p.z - l.z;
  const c = Math.cos(l.yaw), s = Math.sin(l.yaw);
  // right = (cos, 0, -sin), forward = (-sin, 0, -cos); behind = -forward.
  return { x: dx * c - dz * s, y: dy, z: dx * s + dz * c };
}

/** Left-right pan in [-1, 1] for a point in the listener's frame. */
export function stereoPan(local: Vec3): number {
  const h = Math.hypot(local.x, local.z);
  return h < 1e-6 ? 0 : Math.max(-1, Math.min(1, local.x / h));
}

function defaultContext(): SpatialContextLike | null {
  try {
    return (platform().audioContext?.() as SpatialContextLike | null) ?? null;
  } catch {
    return null;
  }
}

export class SpatialAudio {
  readonly stats: SpatialStats = { emitters: 0, voiced: 0, virtual: 0, started: 0, dropped: 0, droppedQuiet: 0, droppedOutranked: 0, stolen: 0, resumed: 0, rays: 0, errors: 0, lastError: "", lastMs: 0, maxMs: 0, totalMs: 0, updates: 0, panning: "silent" };
  readonly decisions: SpatialDecision[] = [];
  private sounds: Record<string, SoundDef>;
  private makeContext: () => SpatialContextLike | null;
  private makeOutput: (() => unknown) | null;
  private occludedTest: ((from: Vec3, to: Vec3) => boolean) | null;
  private random: () => number;
  private now: () => number;
  private ctx: SpatialContextLike | null = null;
  private master: (NodeLike & { gain: ParamLike }) | null = null;
  private noise: unknown = null;
  private pool: Voice[] = [];
  private emitters = new Map<number, Emitter>();
  private nextId = 1;
  private clock = 0;
  private listener: Listener = { x: 0, y: 0, z: 0, yaw: 0 };
  readonly maxVoices: number;
  private cap: number;
  private minVoices: number;
  private pinned: number | null = null;
  private overBudget = 0;
  private underBudget = 0;
  private rayCursor = 0;
  private volume: number;
  private isMuted = false;
  readonly raysPerFrame: number;
  readonly budgetMs: number;
  readonly audibleBelow: number;

  constructor(options: SpatialOptions) {
    this.sounds = options.sounds;
    this.makeContext = options.context ?? defaultContext;
    this.makeOutput = options.output ?? null;
    this.occludedTest = options.occluded ?? null;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? (() => (globalThis.performance ? performance.now() : Date.now()));
    this.maxVoices = Math.max(1, options.voices ?? 16);
    this.cap = this.maxVoices;
    this.minVoices = Math.max(1, Math.min(this.maxVoices, options.minVoices ?? 6));
    this.raysPerFrame = Math.max(0, options.raysPerFrame ?? 6);
    this.budgetMs = options.budgetMs ?? 0.3;
    this.audibleBelow = options.audibleBelow ?? 0.01;
    this.volume = options.volume ?? 0.8;
  }

  /** True once an audio context is running. Without one the mix is still kept, silently. */
  get enabled(): boolean {
    return this.ctx !== null;
  }

  get voiceCap(): number {
    return this.cap;
  }

  get muted(): boolean {
    return this.isMuted;
  }

  /** Call from a user gesture (or once a shared context exists). False means: silent. */
  start(): boolean {
    if (this.ctx) return true;
    let ctx: SpatialContextLike | null = null;
    try {
      ctx = this.makeContext();
      if (!ctx) return false;
      // resume() may reject (an offline context, a page without a gesture): that is not an error.
      const resumed = ctx.resume?.() as Promise<unknown> | undefined;
      if (resumed && typeof resumed.catch === "function") resumed.catch(() => {});
      const master = ctx.createGain();
      master.gain.value = this.isMuted ? 0 : this.volume;
      master.connect(this.makeOutput?.() ?? ctx.destination);
      const len = Math.floor(ctx.sampleRate);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = this.random() * 2 - 1;
      this.noise = buf;
      this.master = master;
      this.ctx = ctx;
      this.pool = [];
      // A few spare voices cover the ones still fading out after a steal.
      for (let i = 0; i < this.maxVoices + 4; i++) this.pool.push(this.makeVoice(ctx, master));
      const p = this.pool[0]!;
      this.stats.panning = p.panner ? p.panner.panningModel.toLowerCase() : p.stereo ? "stereo" : "centre";
      return true;
    } catch (e) {
      this.fail(e);
      this.ctx = null;
      this.master = null;
      this.pool = [];
      this.stats.panning = "silent";
      return false;
    }
  }

  private makeVoice(ctx: SpatialContextLike, master: NodeLike): Voice {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = OPEN_CUTOFF;
    filter.Q.value = 0.5;
    gain.connect(filter);
    let panner: Voice["panner"] = null;
    let stereo: Voice["stereo"] = null;
    try {
      if (ctx.createPanner) {
        panner = ctx.createPanner();
        panner.panningModel = "HRTF";
        // Distance is applied by this module's own gain, so the panner only places the sound.
        panner.distanceModel = "linear";
        panner.refDistance = 1;
        panner.maxDistance = 1e4;
        panner.rolloffFactor = 0;
      }
    } catch {
      panner = null;
    }
    if (!panner && ctx.createStereoPanner) {
      try {
        stereo = ctx.createStereoPanner();
      } catch {
        stereo = null;
      }
    }
    const place = panner ?? stereo;
    if (place) {
      filter.connect(place);
      place.connect(master);
    } else filter.connect(master);
    return { gain, filter, panner, stereo, source: null, stop: null, owner: null, freeAt: 0 };
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.1);
  }

  /** Play a sound once at a point. Returns its id, or 0 if the sound is unknown. */
  play(sound: string, at: Vec3, volume = 1): number {
    const def = this.sounds[sound];
    if (!def) return 0;
    const e = this.add(sound, def, at, volume, false);
    e.endsAt = this.clock + (def.duration ?? 1);
    return e.id;
  }

  /** Start a looping sound at a point. Move it with move(); stop it with remove(). */
  loop(sound: string, at: Vec3, volume = 1): number {
    const def = this.sounds[sound];
    if (!def) return 0;
    return this.add(sound, def, at, volume, true).id;
  }

  private add(sound: string, def: SoundDef, at: Vec3, volume: number, loop: boolean): Emitter {
    const e: Emitter = { id: this.nextId++, sound, def, x: at.x, y: at.y, z: at.z, volume, loop, endsAt: Infinity, started: false, voice: null, heard: 0, occluded: false, occlusion: 0, rayAt: -1, removed: false };
    this.emitters.set(e.id, e);
    return e;
  }

  move(id: number, x: number, y: number, z: number): void {
    const e = this.emitters.get(id);
    if (e) { e.x = x; e.y = y; e.z = z; }
  }

  /** How loud an emitter is at its own distance; a loop can swell and sink. */
  setVolume(id: number, volume: number): void {
    const e = this.emitters.get(id);
    if (e) e.volume = Math.max(0, volume);
  }

  remove(id: number): void {
    const e = this.emitters.get(id);
    if (!e) return;
    e.removed = true;
    this.release(e);
    this.emitters.delete(id);
  }

  /** Fix the voice cap (a pin); adaptation leaves it alone until reset(). */
  pinVoices(n: number): void {
    this.pinned = Math.max(1, Math.min(this.maxVoices, Math.round(n)));
    this.setCap(this.pinned, "Pinned by the game or player.");
  }

  /** Undo every adaptive choice and any pin. */
  reset(): void {
    this.pinned = null;
    this.overBudget = this.underBudget = 0;
    this.setCap(this.maxVoices, "Reset: back to the full voice count.");
  }

  private setCap(n: number, reason: string): void {
    if (n === this.cap) return;
    this.cap = n;
    this.decisions.push({ at: this.stats.updates, voices: n, reason });
    if (this.decisions.length > 50) this.decisions.shift();
  }

  /** Follow the listener and re-mix. Safe every frame with or without audio. */
  update(listener: Listener, dt: number): void {
    const t0 = this.now();
    this.listener = listener;
    this.clock += Math.max(0, dt);
    try {
      this.mix();
    } catch (e) {
      this.fail(e);
    }
    const ms = this.now() - t0;
    this.stats.lastMs = ms;
    this.stats.maxMs = Math.max(this.stats.maxMs, ms);
    this.stats.totalMs += ms;
    this.stats.updates++;
    this.adapt(ms);
  }

  private adapt(ms: number): void {
    if (this.pinned !== null) return;
    if (ms > this.budgetMs) { this.overBudget++; this.underBudget = 0; } else { this.underBudget++; this.overBudget = 0; }
    if (this.overBudget >= 30 && this.cap > this.minVoices) {
      this.setCap(Math.max(this.minVoices, this.cap - 2), `Mixing took over ${this.budgetMs} ms for 30 frames in a row: fewer voices (the quietest sounds go virtual).`);
      this.overBudget = 0;
    } else if (this.underBudget >= 300 && this.cap < this.maxVoices) {
      this.setCap(Math.min(this.maxVoices, this.cap + 2), "Five seconds under budget: a voice pair back.");
      this.underBudget = 0;
    }
  }

  private mix(): void {
    const l = this.listener;
    const list: Emitter[] = [];
    for (const e of this.emitters.values()) {
      if (!e.loop && this.clock >= e.endsAt) {
        this.release(e);
        this.emitters.delete(e.id);
        continue;
      }
      list.push(e);
    }

    // Occlusion: a few rays a frame. Sounds never tested go first (a one-shot is judged
    // before it starts), then the rest in turn; each keeps its last answer meanwhile.
    if (this.occludedTest && this.raysPerFrame > 0 && list.length) {
      let budget = this.raysPerFrame;
      const n = list.length;
      const test = (e: Emitter) => {
        const d = Math.hypot(e.x - l.x, e.y - l.y, e.z - l.z);
        if (distanceGain(d, e.def.ref, e.def.range) === 0) return;
        try {
          e.occluded = this.occludedTest!(l, e);
        } catch (err) {
          this.fail(err);
          e.occluded = false;
        }
        e.rayAt = this.clock;
        this.stats.rays++;
        budget--;
      };
      for (const e of list) if (budget > 0 && e.rayAt < 0) test(e);
      for (let k = 0; k < n && budget > 0; k++) {
        const e = list[(this.rayCursor + k) % n]!;
        if (e.rayAt !== this.clock) test(e);
      }
      this.rayCursor = (this.rayCursor + this.raysPerFrame) % Math.max(1, n);
    }

    for (const e of list) {
      const d = Math.hypot(e.x - l.x, e.y - l.y, e.z - l.z);
      // A sound not yet heard takes its occlusion at once; a playing one glides, so a ray
      // flipping at an edge does not click.
      const target = e.occluded ? 1 : 0;
      e.occlusion = e.started ? e.occlusion + (target - e.occlusion) * 0.3 : target;
      e.heard = e.volume * distanceGain(d, e.def.ref, e.def.range) * (1 - (1 - OCCLUDED_GAIN) * e.occlusion);
    }

    // Who gets a voice: loudest (times priority) first, up to the cap.
    const ranked = list.filter((e) => e.heard >= this.audibleBelow).sort((a, b) => b.heard * (b.def.priority ?? 1) - a.heard * (a.def.priority ?? 1));
    const audible = new Set(ranked);
    const winners = new Set(ranked.slice(0, this.cap));
    for (const e of list) {
      if (e.voice && !winners.has(e)) {
        this.release(e);
        if (audible.has(e)) this.stats.stolen++;
      }
    }
    for (const e of ranked) {
      if (!winners.has(e)) continue;
      if (!e.voice) this.acquire(e);
      if (e.voice) this.place(e.voice, e);
    }
    // A one-shot that did not get a voice in its first mix is dropped: it would start late.
    for (const e of list) {
      if (!e.loop && !e.started && !e.voice) {
        this.stats.dropped++;
        if (audible.has(e)) this.stats.droppedOutranked++; else this.stats.droppedQuiet++;
        this.emitters.delete(e.id);
      }
    }

    let voiced = 0;
    for (const e of this.emitters.values()) if (e.voice) voiced++;
    this.stats.emitters = this.emitters.size;
    this.stats.voiced = voiced;
    this.stats.virtual = this.emitters.size - voiced;
  }

  private acquire(e: Emitter): void {
    if (!this.ctx) {
      // Silent mode keeps the same bookkeeping: a placeholder voice per winner.
      e.voice = { gain: null as never, filter: null as never, panner: null, stereo: null, source: null, stop: null, owner: e, freeAt: 0 };
      if (e.started) this.stats.resumed++; else this.stats.started++;
      e.started = true;
      return;
    }
    const now = this.ctx.currentTime;
    // A free voice, or failing that the one closest to finishing its fade-out: cutting a
    // 60 ms fade short is better than losing the sound that wants it.
    let v: Voice | null = null;
    for (const p of this.pool) if (!p.owner && (!v || p.freeAt < v.freeAt)) v = p;
    if (!v) return;
    try {
      const r = e.def.synth({ ctx: this.ctx, out: v.gain, at: now, random: this.random, noise: this.noise });
      v.stop = r ? (t: number) => r.stop(t) : null;
    } catch (err) {
      this.fail(err);
      return;
    }
    v.owner = e;
    e.voice = v;
    v.gain.gain.setValueAtTime(0, now);
    if (e.started) this.stats.resumed++; else this.stats.started++;
    e.started = true;
  }

  private place(v: Voice, e: Emitter): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    v.gain.gain.setTargetAtTime(e.heard, now, 0.03);
    v.filter.frequency.setTargetAtTime(OPEN_CUTOFF + (OCCLUDED_CUTOFF - OPEN_CUTOFF) * e.occlusion, now, 0.05);
    const local = toListener(this.listener, e);
    try {
      if (v.panner) {
        if (v.panner.positionX && v.panner.positionY && v.panner.positionZ) {
          v.panner.positionX.setTargetAtTime(local.x, now, 0.02);
          v.panner.positionY.setTargetAtTime(local.y, now, 0.02);
          v.panner.positionZ.setTargetAtTime(local.z, now, 0.02);
        } else v.panner.setPosition?.(local.x, local.y, local.z);
      } else if (v.stereo) v.stereo.pan.setTargetAtTime(stereoPan(local), now, 0.02);
    } catch (err) {
      this.fail(err);
    }
  }

  private release(e: Emitter): void {
    const v = e.voice;
    e.voice = null;
    if (!v || !this.ctx || !v.gain) return;
    const now = this.ctx.currentTime;
    try {
      v.gain.gain.setTargetAtTime(0, now, FADE / 3);
      v.stop?.(now + FADE);
    } catch (err) {
      this.fail(err);
    }
    v.stop = null;
    v.owner = null;
    v.freeAt = now + FADE;
  }

  private fail(e: unknown): void {
    this.stats.errors++;
    this.stats.lastError = e instanceof Error ? e.message : String(e);
  }

  /** What is playing, for overlays and tests. */
  inspect(): EmitterInfo[] {
    return [...this.emitters.values()].map((e) => ({ id: e.id, sound: e.sound, x: e.x, y: e.y, z: e.z, heard: e.heard, voiced: !!e.voice, occluded: e.occluded }));
  }

  dispose(): void {
    for (const e of this.emitters.values()) this.release(e);
    this.emitters.clear();
    try {
      this.master?.disconnect?.();
    } catch {
      // Already gone.
    }
    this.ctx = null;
    this.master = null;
    this.pool = [];
    this.stats.panning = "silent";
  }
}

/** The engine service around SpatialAudio. Optional: the game runs the same without it. */
export class SpatialAudioService implements EngineService {
  readonly id = "spatial-audio";
  readonly essential = false;
  private disposed = false;
  private errorsSeen = 0;
  private lastErrorUpdate = -1;

  readonly audio: SpatialAudio;
  private listener: () => Listener;

  constructor(audio: SpatialAudio, listener: () => Listener) {
    this.audio = audio;
    this.listener = listener;
  }

  async initialize(): Promise<void> {}

  update(frame?: FrameContext): void {
    if (this.disposed) return;
    this.audio.update(this.listener(), frame?.delta ?? 1 / 60);
    if (this.audio.stats.errors !== this.errorsSeen) {
      this.errorsSeen = this.audio.stats.errors;
      this.lastErrorUpdate = this.audio.stats.updates;
    }
  }

  getHealth(): ServiceHealth {
    if (this.disposed) return { status: "disposed" };
    const s = this.audio.stats;
    if (this.lastErrorUpdate >= 0 && s.updates - this.lastErrorUpdate < 300) return { status: "degraded", message: `Sound error: ${s.lastError}` };
    if (!this.audio.enabled) return { status: "degraded", message: "No audio device or not started: silent, mixing still tracked." };
    if (this.audio.voiceCap < this.audio.maxVoices) return { status: "degraded", message: `Voice cap lowered to ${this.audio.voiceCap}: ${this.audio.decisions.at(-1)?.reason ?? ""}` };
    return { status: "healthy" };
  }

  getMetrics(): ServiceMetrics {
    const s = this.audio.stats;
    return { id: this.id, lastMs: s.lastMs, avgMs: s.updates ? s.totalMs / s.updates : 0, budgetMs: this.audio.budgetMs, invocations: s.updates };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.audio.dispose();
  }
}

function burst(s: SynthContext, dur: number, type: string, f: number, q: number, peak: number, sweepTo?: number, delay = 0): void {
  const { ctx, out, random } = s;
  const at = s.at + delay;
  const src = ctx.createBufferSource();
  src.buffer = s.noise;
  src.playbackRate.value = 0.8 + random() * 0.4;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(f, at);
  if (sweepTo) filter.frequency.linearRampToValueAtTime(sweepTo, at + dur);
  filter.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + Math.min(0.012, dur / 4));
  g.gain.linearRampToValueAtTime(0, at + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(out);
  src.start(at, random() * 0.5);
  src.stop(at + dur + 0.05);
}

function glide(s: SynthContext, dur: number, from: number, to: number, peak: number, type = "sine", delay = 0): void {
  const { ctx, out } = s;
  const at = s.at + delay;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, at);
  o.frequency.linearRampToValueAtTime(to, at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + Math.min(0.04, dur / 3));
  g.gain.linearRampToValueAtTime(0, at + dur);
  o.connect(g);
  g.connect(out);
  o.start(at);
  o.stop(at + dur + 0.05);
}

/**
 * Procedural sounds for a world with animals, digging and teleports: no audio files.
 * Games can use these as they are or as examples for their own.
 */
export function natureSounds(): Record<string, SoundDef> {
  return {
    // An animal's call: a short, slightly rough downward glide.
    call: {
      duration: 0.7, ref: 5, range: 70,
      synth: (s) => {
        const base = 260 + s.random() * 160;
        glide(s, 0.55, base, base * 0.78, 0.35, "sawtooth");
        glide(s, 0.55, base * 2, base * 1.6, 0.12, "triangle");
      },
    },
    // Hooves on soft ground: two dull thumps.
    hoof: {
      duration: 0.25, ref: 3, range: 40,
      synth: (s) => {
        burst(s, 0.08, "lowpass", 220, 0.9, 0.6);
        burst(s, 0.06, "lowpass", 300, 0.9, 0.4, undefined, 0.07);
      },
    },
    // Earth breaking where a dig lands.
    dig: {
      duration: 0.5, ref: 6, range: 120, priority: 3,
      synth: (s) => { for (let i = 0; i < 3; i++) burst(s, 0.12, "lowpass", 700 + s.random() * 300, 0.7, 0.7, undefined, i * 0.09); },
    },
    // A shimmer where someone arrives.
    arrive: {
      duration: 0.8, ref: 8, range: 200, priority: 4,
      synth: (s) => { burst(s, 0.6, "bandpass", 3000, 0.8, 0.3, 500); glide(s, 0.5, 1400, 700, 0.1); },
    },
    // A bell worn by a lead animal: two partials, struck about once a second.
    bell: {
      loop: true, ref: 4, range: 60, priority: 1.5,
      synth: (s) => {
        const { ctx, out, at } = s;
        const amp = ctx.createGain();
        amp.gain.value = 0;
        amp.connect(out);
        const lfo = ctx.createOscillator();
        lfo.type = "sawtooth";
        lfo.frequency.value = 0.9 + s.random() * 0.5;
        const depth = ctx.createGain();
        depth.gain.value = -0.12;
        lfo.connect(depth);
        depth.connect(amp.gain);
        const pitch = 1100 + s.random() * 500;
        const oscs = [1, 2.76].map((m) => {
          const o = ctx.createOscillator();
          o.type = "sine";
          o.frequency.value = pitch * m;
          o.connect(amp);
          o.start(at);
          return o;
        });
        amp.gain.setValueAtTime(0.12, at);
        lfo.start(at);
        return { stop: (t: number) => { for (const o of [...oscs, lfo]) o.stop(t); } };
      },
    },
  };
}
