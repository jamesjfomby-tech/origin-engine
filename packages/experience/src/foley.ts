/**
 * Sounds for games (slice 64): what the world's own movement sounds like, in terms a game has.
 * The game says who moved where and on what; this module keeps count of strides, picks the sound,
 * and hands it to SpatialAudio, which places it. No audio file is used.
 *
 *  - Feet and hooves strike when the ground covered says so, not on a timer, and sound like what
 *    they strike. A hoofbeat has a body thump and a click, so a small speaker plays it too.
 *  - Somebody far away is not tracked: nothing is computed for a step that cannot be heard.
 *  - A herd is its nearest hooves, one by one, and a rumble for the rest that grows as it nears.
 */
import { surfSound, SurfEmitter } from "./surf.ts";
import type { Listener, SoundDef, SpatialAudio, SynthContext, Vec3 } from "./spatial.ts";

export const SURFACES = ["grass", "dirt", "stone", "gravel", "sand", "snow", "wood", "metal", "water"] as const;
export type SoundSurface = (typeof SURFACES)[number];

/** Filter, its width, length in s, loudness; and for a hoof, how hard the click is. */
const GROUND: Record<SoundSurface, [number, number, number, number, number]> = {
  grass: [700, 0.7, 0.09, 0.5, 0.22], dirt: [420, 0.8, 0.08, 0.6, 0.35], stone: [1500, 1.6, 0.05, 0.6, 1], gravel: [2300, 0.6, 0.11, 0.55, 0.6], sand: [900, 0.5, 0.13, 0.4, 0.12],
  snow: [1250, 0.8, 0.16, 0.45, 0.1], wood: [520, 2.6, 0.07, 0.8, 0.8], metal: [2100, 5, 0.12, 0.5, 1], water: [1000, 0.6, 0.22, 0.65, 0.2],
};

function noise(s: SynthContext, dur: number, type: string, f: number, q: number, peak: number, delay = 0, to = f): void {
  const { ctx, out } = s, at = s.at + delay, src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = s.noise;
  src.playbackRate.value = 0.85 + s.random() * 0.3;
  filter.type = type;
  filter.frequency.setValueAtTime(f, at);
  if (to !== f) filter.frequency.linearRampToValueAtTime(to, at + dur);
  filter.Q.value = q;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + Math.min(0.008, dur / 4));
  g.gain.linearRampToValueAtTime(0, at + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(out);
  src.start(at, s.random() * 0.5);
  src.stop(at + dur + 0.05);
}

function tone(s: SynthContext, dur: number, from: number, to: number, peak: number, type = "sine", delay = 0): void {
  const { ctx, out } = s, at = s.at + delay, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(from, at);
  o.frequency.linearRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + Math.min(0.015, dur / 3));
  g.gain.linearRampToValueAtTime(0, at + dur);
  o.connect(g);
  g.connect(out);
  o.start(at);
  o.stop(at + dur + 0.05);
}

export type CreatureVoice = "small" | "beast" | "giant";
export type SpellSound = "fire" | "frost" | "storm" | "nature" | "light" | "shadow";
const SPELLS: Record<SpellSound, [string, number, number, number, number, string]> = {
  // noise filter, from, to, tone from, to, its wave
  fire: ["lowpass", 900, 300, 150, 70, "sawtooth"], frost: ["highpass", 3200, 5200, 1900, 2600, "triangle"], storm: ["bandpass", 2600, 500, 95, 45, "sawtooth"],
  nature: ["bandpass", 1100, 1700, 330, 440, "triangle"], light: ["bandpass", 3600, 4200, 880, 1320, "sine"], shadow: ["lowpass", 420, 160, 190, 80, "triangle"],
};

/** Every sound GameSounds asks for. Spread into SpatialAudio's `sounds`, with a game's own beside or over them. */
export function gameSounds(): Record<string, SoundDef> {
  const out: Record<string, SoundDef> = {};
  for (const k of SURFACES) {
    const [f, q, dur, loud, click] = GROUND[k];
    out[`step ${k}`] = { duration: 0.3, ref: 2.5, range: 34, synth: (s) => {
      noise(s, dur * (0.9 + s.random() * 0.3), "bandpass", f * (0.85 + s.random() * 0.3), q, loud);
      tone(s, 0.05, 120, 70, 0.16);
      if (k === "water") noise(s, 0.18, "bandpass", 2200, 1, 0.2, 0.05, 1200);
    } };
    out[`hoof ${k}`] = { duration: 0.35, ref: 6, range: 90, priority: 1.5, synth: (s) => {
      // The body of the beat, felt on headphones, and a click that a phone's speaker can play.
      tone(s, 0.11, 105 + s.random() * 14, 46, 0.75);
      noise(s, dur * 1.1, "bandpass", f * 0.7, q, loud * 0.8);
      noise(s, 0.022, "bandpass", 1900 + s.random() * 500, 2.2, 0.16 + 0.5 * click, 0.004);
      if (k === "water") noise(s, 0.24, "bandpass", 2000, 0.8, 0.35, 0.03, 900);
    } };
  }
  out["herd rumble"] = { loop: true, ref: 22, range: 260, priority: 2.5, synth: (s) => {
    const { ctx, out: to, at } = s, made = ([[75, 0.9, 0.9, 0.55], [150, 0.8, 0.35, 0.9], [900, 0.6, 0.05, 1.15]] as const).map(([hz, q, peak, rate]) => {
      const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      src.buffer = s.noise; src.loop = true; src.playbackRate.value = rate;
      f.type = hz > 500 ? "bandpass" : "lowpass"; f.frequency.value = hz; f.Q.value = q; g.gain.value = peak;
      src.connect(f); f.connect(g); g.connect(to);
      src.start(at, s.random() * 0.4);
      return src;
    });
    // The beat of many gallops at once: never quite even.
    const beat = ctx.createOscillator(), deep = ctx.createGain();
    beat.type = "triangle"; beat.frequency.value = 6.7; deep.gain.value = 0.25;
    const amp = ctx.createGain(); amp.gain.value = 0.25;
    beat.connect(deep); deep.connect(amp.gain);
    const low = ctx.createOscillator(); low.frequency.value = 52; low.connect(amp); amp.connect(to);
    beat.start(at); low.start(at);
    return { stop: (t) => { for (const x of [...made, beat, low]) x.stop(t); } };
  } };
  for (const [size, base, dur, ref, range] of [["small", 620, 0.35, 4, 50], ["beast", 170, 0.8, 8, 110], ["giant", 62, 1.6, 18, 260]] as const)
    out[`voice ${size}`] = { duration: dur + 0.2, ref, range, priority: 2, synth: (s) => {
      const f = base * (0.9 + s.random() * 0.2);
      tone(s, dur, f, f * 0.72, 0.35, "sawtooth"); tone(s, dur, f * 1.51, f, 0.14, "triangle");
      noise(s, dur * 0.9, "bandpass", f * 4, 1.1, 0.25, 0, f * 2.4);
    } };
  for (const [school, [type, from, to, a, b, wave]] of Object.entries(SPELLS)) {
    out[`cast ${school}`] = { duration: 0.8, ref: 5, range: 70, priority: 2, synth: (s) => { noise(s, 0.55, type, from * 0.7, 0.8, 0.2, 0, to * 1.3); tone(s, 0.5, a * 0.8, b > a ? b : a, 0.14, wave); } };
    out[`hit ${school}`] = { duration: 0.9, ref: 7, range: 100, priority: 3, synth: (s) => { noise(s, 0.4, type, from, 0.7, 0.6, 0, to); tone(s, 0.45, a, b, 0.3, wave); tone(s, 0.16, 110, 48, 0.45); } };
  }
  out.surf = surfSound();
  return out;
}

export interface Mover extends Vec3 {
  id: string | number;
  /** What it walks on; a game that leaves it out gets the ground() of GameSounds. */
  surface?: SoundSurface;
  hooves?: boolean;
  /** Metres between two footfalls. Default: 0.75 for feet; for hooves by their speed. */
  stride?: number;
  /** Loudness of this one: armour, weight, sneaking. 1 is a person in boots. */
  weight?: number;
  /** Not touching the ground: flying, jumping, swimming under water. */
  silent?: boolean;
}

interface Walk { x: number; z: number; gone: number; beat: number; seen: number; speed: number }
/** When the four hooves land in one stride, 0 to 1: at a walk one by one, at a gallop in a bunch. */
const WALK_BEATS = [0, 0.25, 0.5, 0.75], TROT_BEATS = [0, 0.03, 0.5, 0.53], GALLOP_BEATS = [0, 0.1, 0.27, 0.37];

export class GameSounds {
  readonly stats = { steps: 0, hooves: 0, followed: 0 };
  private audio: SpatialAudio;
  private ground: (x: number, z: number) => SoundSurface;
  private walks = new Map<string | number, Walk>();
  private herds = new Map<string | number, { id: number; loud: number }>();
  private shore: SurfEmitter;
  private tick = 0;

  constructor(audio: SpatialAudio, options: { /** What lies at a place. Default grass. */ ground?: (x: number, z: number) => SoundSurface } = {}) {
    this.audio = audio;
    this.ground = options.ground ?? (() => "grass");
    this.shore = new SurfEmitter(audio);
  }

  /** Everyone who may be heard walking or riding, each frame. Those out of hearing cost one comparison. */
  move(list: Iterable<Mover>, listener: Listener, dt: number): void {
    const tick = ++this.tick;
    let followed = 0;
    for (const m of list) {
      const reach = m.hooves ? 90 : 34;
      if (m.silent || Math.abs(m.x - listener.x) > reach || Math.abs(m.z - listener.z) > reach) { this.walks.delete(m.id); continue; }
      followed++;
      let w = this.walks.get(m.id);
      if (!w) { this.walks.set(m.id, { x: m.x, z: m.z, gone: 0, beat: 0, seen: tick, speed: 0 }); continue; }
      const d = Math.hypot(m.x - w.x, m.z - w.z);
      w.x = m.x; w.z = m.z; w.seen = tick;
      // Further than anyone runs in a frame: it was carried there.
      if (d > Math.max(2, 40 * dt)) { w.gone = 0; continue; }
      w.speed += ((dt > 0 ? d / dt : 0) - w.speed) * 0.2;
      if (w.speed < 0.3) continue;
      const gallop = w.speed > 7, beats = !m.hooves ? null : gallop ? GALLOP_BEATS : w.speed > 3 ? TROT_BEATS : WALK_BEATS;
      const stride = m.stride ?? (beats ? (gallop ? 5.2 : w.speed > 3 ? 2.8 : 1.7) : 0.75), before = w.gone;
      w.gone += d / stride;
      const strike = (volume: number) => this.strike(m, !!m.hooves, volume * (m.weight ?? 1));
      if (!beats) { for (let k = Math.floor(before); k < Math.floor(w.gone); k++) strike(0.35 + Math.min(0.5, w.speed * 0.06)); }
      else for (const b of beats) if (Math.floor(w.gone - b) > Math.floor(before - b)) strike(0.4 + Math.min(0.6, w.speed * 0.05));
      w.gone %= 1000;
    }
    this.stats.followed = followed;
    if (tick % 120 === 0) for (const [id, w] of this.walks) if (tick - w.seen > 120) this.walks.delete(id);
  }

  /** One footfall, for a game that knows its own from its animations. */
  strike(at: Vec3 & { surface?: SoundSurface }, hoof = false, volume = 0.6): void {
    this.audio.play(`${hoof ? "hoof" : "step"} ${at.surface ?? this.ground(at.x, at.z)}`, at, volume);
    if (hoof) this.stats.hooves++; else this.stats.steps++;
  }

  creature(voice: CreatureVoice, at: Vec3, volume = 1): number {
    return this.audio.play(`voice ${voice}`, at, volume);
  }

  spell(school: SpellSound, moment: "cast" | "hit", at: Vec3, volume = 1): number {
    return this.audio.play(`${moment} ${school}`, at, volume);
  }

  /** The shore nearest the listener (WavesView.surf()), each frame; null out of hearing. */
  surf(at: (Vec3 & { strength: number }) | null): void {
    this.shore.update(at);
  }

  /**
   * A herd, each frame: its animals (those within 45 m are heard one by one, the nearest eight of
   * them) and the rumble of all of them where its middle is. `running` is the share that runs.
   */
  herd(id: string | number, animals: readonly Vec3[], middle: Vec3 & { running: number }, listener: Listener, dt: number): void {
    const near: { m: Mover; d: number }[] = [];
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i]!, d = Math.hypot(a.x - listener.x, a.z - listener.z);
      if (d < 45) near.push({ d, m: { id: `${id}:${i}`, x: a.x, y: a.y, z: a.z, hooves: true } });
    }
    near.sort((a, b) => a.d - b.d);
    this.move(near.slice(0, 8).map((n) => n.m), listener, dt);
    const loud = Math.min(1, middle.running * (0.35 + 0.65 * Math.min(1, animals.length / 20)));
    let h = this.herds.get(id);
    if (!h && loud > 0.02) this.herds.set(id, (h = { id: this.audio.loop("herd rumble", middle, 0), loud: 0 }));
    if (!h) return;
    h.loud += (loud - h.loud) * (1 - Math.exp(-dt / 0.8));
    if (h.loud < 0.01 && loud < 0.02) { this.audio.remove(h.id); this.herds.delete(id); return; }
    this.audio.move(h.id, middle.x, middle.y, middle.z);
    this.audio.setVolume(h.id, h.loud);
  }

  /** Forget a herd that is gone. */
  leave(id: string | number): void {
    const h = this.herds.get(id);
    if (h) this.audio.remove(h.id);
    this.herds.delete(id);
  }

  dispose(): void {
    for (const id of [...this.herds.keys()]) this.leave(id);
    this.shore.dispose();
    this.walks.clear();
  }
}
