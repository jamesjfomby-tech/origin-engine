/**
 * Ambience: procedural sound for the player's surroundings (spec slice 38, audio).
 *
 * Every sound is synthesised with the Web Audio API from oscillators and one shared noise
 * buffer, so there are no audio files to download and nothing is loaded from the network.
 *
 * Layers follow the scene, not a script: footsteps and hoofbeats from ground speed, wind from
 * speed and height, a flight drone once airborne, rain, hail and thunder from the weather, snow
 * that crunches and water that splashes underfoot, birds
 * on calm clear days. One-shot sounds (digging, a teleport) are triggered by the game.
 *
 * Rules:
 *  - Sound starts only from a user gesture (start()), as browsers require.
 *  - No audio device, or a context that refuses to start, makes every call a silent no-op.
 *    Sound can never break the game.
 *  - Mute is a pin: once muted, nothing plays until unmuted.
 *  - Randomness is injectable, so tests are deterministic.
 */
import { platform } from "../../core/src/platform.ts";

/** The parts of an AudioParam this module uses. */
interface ParamLike {
  value: number;
  setValueAtTime(v: number, t: number): unknown;
  linearRampToValueAtTime(v: number, t: number): unknown;
  setTargetAtTime(v: number, t: number, k: number): unknown;
}

interface NodeLike {
  connect(target: unknown): unknown;
  disconnect?(): unknown;
}

/** The parts of a BaseAudioContext this module uses. */
export interface AudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: unknown;
  state?: string;
  resume?(): Promise<unknown> | unknown;
  close?(): Promise<unknown> | unknown;
  createGain(): NodeLike & { gain: ParamLike };
  createOscillator(): NodeLike & { type: string; frequency: ParamLike; detune: ParamLike; start(t?: number): unknown; stop(t?: number): unknown };
  createBiquadFilter(): NodeLike & { type: string; frequency: ParamLike; Q: ParamLike };
  createBufferSource(): NodeLike & { buffer: unknown; loop: boolean; playbackRate: ParamLike; start(t?: number, offset?: number): unknown; stop(t?: number): unknown };
  createBuffer(channels: number, length: number, rate: number): { getChannelData(c: number): Float32Array };
}

export type Weather = "clear" | "drizzle" | "rain" | "downpour" | "storm" | "hail" | "sleet" | "snow" | "blizzard" | "fog";
export type Surface = "grass" | "dirt" | "stone" | "snow" | "water";

export interface AmbienceState {
  /** Ground speed in m/s. */
  speed: number;
  /** Height above the ground in metres. */
  altitude: number;
  weather?: Weather;
  surface?: Surface;
  /** 1 at full day, 0 at night. Birds only sing in daylight. */
  daylight?: number;
}

export interface AmbienceOptions {
  /** Creates the audio context. Defaults to the browser's AudioContext, if any. */
  context?: () => AudioContextLike | null;
  /** Master volume, 0 to 1. */
  volume?: number;
  /** Random source in [0, 1). */
  random?: () => number;
}

export interface AmbienceStats {
  steps: number;
  /** Of the steps and hoofbeats, those on snow and in water. */
  crunches: number;
  splashes: number;
  hailHits: number;
  hoofbeats: number;
  drips: number;
  thunders: number;
  chirps: number;
  oneShots: number;
}

const GROUNDED = 4; // metres: below this the player is on foot or mounted
const STEP_FILTER: Record<Surface, { f: number; q: number }> = {
  grass: { f: 1700, q: 0.6 },
  dirt: { f: 900, q: 0.8 },
  stone: { f: 2600, q: 1.4 },
  // The packed part of a step in snow, and the body of one in shallow water; update() adds the rest.
  snow: { f: 480, q: 0.7 },
  water: { f: 650, q: 0.5 },
};
/** Loudness of the rain bed, drips a second and hailstones a second, per weather. */
const FALLING: Partial<Record<Weather, { rain: number; drips?: number; hail?: number }>> = {
  drizzle: { rain: 0.2, drips: 2 },
  rain: { rain: 0.5, drips: 6 },
  downpour: { rain: 1, drips: 18 },
  storm: { rain: 0.9, drips: 14 },
  hail: { rain: 0.3, drips: 3, hail: 26 },
  sleet: { rain: 0.3, drips: 4, hail: 5 },
};

function defaultContext(): AudioContextLike | null {
  try {
    return (platform().audioContext?.() as AudioContextLike | null) ?? null;
  } catch {
    return null;
  }
}

/** Seconds between footfalls at a ground speed (walking slows the cadence, running speeds it). */
export function stepInterval(speed: number): number {
  if (speed <= 0.3) return Infinity;
  if (speed > 12) return Math.max(0.17, 0.34 - (speed - 12) * 0.006); // hoofbeats
  return Math.min(0.62, Math.max(0.3, 0.66 - speed * 0.05));
}

/** Target loudness of each continuous layer for a state (0 to 1, before master volume). */
export function layerLevels(s: AmbienceState): { wind: number; flight: number; rain: number } {
  const air = Math.min(1, Math.max(0, (s.altitude - GROUNDED) / 60));
  const wind = Math.min(1, 0.08 + s.speed / 140 + air * 0.35 + (s.weather === "blizzard" ? 0.5 : 0));
  const flight = air * Math.min(1, s.speed / 60);
  const rain = FALLING[s.weather ?? "clear"]?.rain ?? 0;
  return { wind, flight, rain };
}

export class Ambience {
  private makeContext: () => AudioContextLike | null;
  private random: () => number;
  private volume: number;
  private ctx: AudioContextLike | null = null;
  private master: (NodeLike & { gain: ParamLike }) | null = null;
  private noise: { getChannelData(c: number): Float32Array } | null = null;
  private wind: { gain: ParamLike; filter: { frequency: ParamLike } } | null = null;
  private flight: { gain: ParamLike; oscs: { frequency: ParamLike }[] } | null = null;
  private rain: { gain: ParamLike } | null = null;
  private stepClock = 0;
  private dripClock = 0;
  private hailClock = 0;
  private thunderClock = 0;
  private chirpClock = 0;
  private isMuted = false;
  readonly stats: AmbienceStats = { steps: 0, crunches: 0, splashes: 0, hailHits: 0, hoofbeats: 0, drips: 0, thunders: 0, chirps: 0, oneShots: 0 };

  constructor(options: AmbienceOptions = {}) {
    this.makeContext = options.context ?? defaultContext;
    this.random = options.random ?? Math.random;
    this.volume = options.volume ?? 0.7;
  }

  get enabled(): boolean {
    return this.ctx !== null;
  }

  get muted(): boolean {
    return this.isMuted;
  }

  /** The running context, so spatial sound can share it (null when silent). */
  get audioContext(): AudioContextLike | null {
    return this.ctx;
  }

  /** The master bus: sounds routed here follow mute and volume. */
  get output(): unknown {
    return this.master;
  }

  /** Call from a click or key handler. Returns false (and stays silent) if audio is unavailable. */
  start(): boolean {
    if (this.ctx) {
      try {
        void this.ctx.resume?.();
      } catch {
        // A context that cannot resume stays silent; the game carries on.
      }
      return true;
    }
    let ctx: AudioContextLike | null = null;
    try {
      ctx = this.makeContext();
      if (!ctx) return false;
      void ctx.resume?.();
      this.build(ctx);
      this.ctx = ctx;
      this.thunderClock = 6 + this.random() * 8;
      this.chirpClock = 1 + this.random() * 3;
      return true;
    } catch {
      this.ctx = null;
      this.master = null;
      try {
        void ctx?.close?.();
      } catch {
        // Nothing more to release.
      }
      return false;
    }
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.15);
  }

  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    if (!this.isMuted) this.setMuted(false);
  }

  private build(ctx: AudioContextLike): void {
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    master.gain.setTargetAtTime(this.isMuted ? 0 : this.volume, ctx.currentTime, 0.6);
    this.master = master;
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = this.random() * 2 - 1;
    this.noise = buf;

    const loop = (type: string, f: number, q: number) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = f;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      src.start(0, this.random() * 1.5);
      return { gain: gain.gain, filter };
    };
    this.wind = loop("bandpass", 380, 0.5);
    this.rain = { gain: loop("highpass", 2600, 0.3).gain };

    const flightGain = ctx.createGain();
    flightGain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 420;
    lp.Q.value = 0.7;
    lp.connect(flightGain);
    flightGain.connect(master);
    const oscs = [55, 82.5, 110.3].map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 2 ? "triangle" : "sawtooth";
      o.frequency.value = f;
      o.detune.value = (i - 1) * 7;
      const g = ctx.createGain();
      g.gain.value = i === 2 ? 0.25 : 0.5;
      o.connect(g);
      g.connect(lp);
      o.start();
      return o;
    });
    this.flight = { gain: flightGain.gain, oscs };
  }

  /** What a footfall disturbs: snow crystals breaking one after another, or water thrown up. */
  private underfoot(now: number, surface: Surface | undefined, loud: number): void {
    if (surface === "snow") {
      for (let i = 0; i < 5; i++) this.burst(now + 0.02 + i * 0.024 + this.random() * 0.01, 0.018, "bandpass", 1500 + this.random() * 1700, 2.2, (0.2 - i * 0.025) * loud);
      this.stats.crunches++;
    } else if (surface === "water") {
      this.burst(now + 0.01, 0.22, "bandpass", 1100, 0.8, 0.3 * loud, 420);
      for (let i = 0; i < 3; i++) this.burst(now + 0.09 + this.random() * 0.14, 0.03, "bandpass", 2200 + this.random() * 1800, 4, 0.07 * loud);
      this.stats.splashes++;
    }
  }

  /** Short filtered noise burst: footsteps, hoofbeats, rain drips, digging, thunder. */
  private burst(at: number, dur: number, type: string, f: number, q: number, peak: number, sweepTo?: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.8 + this.random() * 0.4;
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
    g.connect(this.master);
    src.start(at, this.random() * 1.5);
    src.stop(at + dur + 0.05);
  }

  /** Sine with a pitch glide: bird calls, the teleport shimmer. */
  private tone(at: number, dur: number, from: number, to: number, peak: number, type = "sine"): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, at);
    o.frequency.linearRampToValueAtTime(to, at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + Math.min(0.03, dur / 3));
    g.gain.linearRampToValueAtTime(0, at + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  /** Advance by dt seconds and follow the scene. Safe to call every frame, with or without audio. */
  update(s: AmbienceState, dt: number): void {
    if (!this.ctx || dt <= 0) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const lv = layerLevels(s);
    const weather = s.weather ?? "clear";
    this.wind!.gain.setTargetAtTime(lv.wind * 0.22, now, 0.4);
    this.wind!.filter.frequency.setTargetAtTime(300 + s.speed * 6 + Math.min(400, s.altitude * 2), now, 0.5);
    this.flight!.gain.setTargetAtTime(lv.flight * 0.12, now, 0.6);
    const pitch = 1 + Math.min(0.6, s.speed / 160);
    this.flight!.oscs.forEach((o, i) => o.frequency.setTargetAtTime([55, 82.5, 110.3][i]! * pitch, now, 0.8));
    this.rain!.gain.setTargetAtTime(lv.rain * 0.16, now, 0.8);
    if (this.isMuted) return;

    // Footsteps and hoofbeats, only on the ground.
    if (s.altitude < GROUNDED && s.speed > 0.3) {
      this.stepClock += dt;
      const every = stepInterval(s.speed);
      while (this.stepClock >= every) {
        this.stepClock -= every;
        if (s.speed > 12) {
          this.burst(now, 0.09, "lowpass", 240, 0.9, 0.5);
          this.burst(now + 0.07, 0.06, "lowpass", 320, 0.9, 0.3);
          this.underfoot(now, s.surface, 0.7);
          this.stats.hoofbeats++;
        } else {
          const sf = STEP_FILTER[s.surface ?? "grass"];
          this.burst(now, (s.surface === "snow" ? 0.15 : 0.075) + this.random() * 0.03, "bandpass", sf.f * (0.85 + this.random() * 0.3), sf.q, 0.35);
          this.underfoot(now, s.surface, 1);
          this.stats.steps++;
        }
      }
    } else this.stepClock = 0;

    // Rain drips and thunder.
    const fall = FALLING[weather];
    if (fall?.drips) {
      this.dripClock += dt * fall.drips;
      while (this.dripClock >= 1) {
        this.dripClock -= 1;
        this.burst(now + this.random() * 0.05, 0.02, "bandpass", 3000 + this.random() * 3000, 3, 0.05);
        this.stats.drips++;
      }
    }
    if (fall?.hail) {
      // Hailstones: short hard ticks, high and dry.
      this.hailClock += dt * fall.hail;
      while (this.hailClock >= 1) {
        this.hailClock -= 1;
        this.burst(now + this.random() * 0.05, 0.012, "bandpass", 1800 + this.random() * 2800, 6, 0.07 + this.random() * 0.06);
        this.stats.hailHits++;
      }
    }
    if (weather === "storm") {
      this.thunderClock -= dt;
      if (this.thunderClock <= 0) {
        this.thunderClock = 8 + this.random() * 12;
        this.burst(now, 3.2, "lowpass", 260, 0.8, 0.9, 60);
        this.stats.thunders++;
      }
    }

    // Birds: calm, clear, low, in daylight.
    const day = s.daylight ?? 1;
    if (weather === "clear" && day > 0.5 && s.altitude < GROUNDED && s.speed < 8) {
      this.chirpClock -= dt;
      if (this.chirpClock <= 0) {
        this.chirpClock = 2 + this.random() * 4;
        const base = 2400 + this.random() * 1800;
        const n = 2 + Math.floor(this.random() * 3);
        for (let i = 0; i < n; i++) this.tone(now + i * 0.11, 0.08, base, base * (1.15 + this.random() * 0.2), 0.04);
        this.stats.chirps++;
      }
    }
  }

  /** One-shot sounds the game triggers. */
  trigger(name: "dig" | "teleport" | "thunder" | "arrive"): void {
    if (!this.ctx || this.isMuted) return;
    const now = this.ctx.currentTime;
    if (name === "dig") {
      for (let i = 0; i < 3; i++) this.burst(now + i * 0.09, 0.12, "lowpass", 700 + this.random() * 300, 0.7, 0.45);
    } else if (name === "teleport") {
      this.tone(now, 1.6, 320, 1280, 0.08);
      this.tone(now + 0.05, 1.6, 480, 1920, 0.05, "triangle");
      this.burst(now, 1.6, "bandpass", 400, 1.2, 0.12, 3200);
    } else if (name === "arrive") {
      this.burst(now, 0.6, "bandpass", 3000, 0.8, 0.2, 500);
      this.tone(now, 0.5, 1400, 700, 0.05);
    } else {
      this.burst(now, 3.2, "lowpass", 260, 0.8, 0.9, 60);
      this.stats.thunders++;
    }
    this.stats.oneShots++;
  }

  dispose(): void {
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    try {
      void ctx?.close?.();
    } catch {
      // Already closed.
    }
  }
}
