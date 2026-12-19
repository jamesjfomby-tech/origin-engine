/**
 * The sound of the shore (slice 62): one emitter that stays at the nearest water's edge and swells
 * with each wave, through SpatialAudio like every other sound in the world.
 */
import type { SoundDef, SpatialAudio } from "./spatial.ts";

/** Breaking waves: filtered noise, a deep part and a hiss. No audio file. */
export function surfSound(): SoundDef {
  return {
    loop: true, ref: 14, range: 170, priority: 2,
    synth: (s) => {
      const { ctx, out, at } = s;
      const parts = ([["lowpass", 420, 0.5], ["bandpass", 2400, 0.12]] as const).map(([type, hz, peak], i) => {
        const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
        src.buffer = s.noise;
        src.loop = true;
        src.playbackRate.value = 0.7 + 0.2 * i + s.random() * 0.1;
        f.type = type;
        f.frequency.value = hz;
        f.Q.value = 0.6;
        g.gain.value = peak;
        src.connect(f);
        f.connect(g);
        g.connect(out);
        src.start(at, s.random() * 0.5);
        return src;
      });
      return { stop: (t: number) => { for (const p of parts) p.stop(t); } };
    },
  };
}

export class SurfEmitter {
  private audio: SpatialAudio;
  private sound: string;
  private id = -1;
  private loud = 0;

  constructor(audio: SpatialAudio, sound = "surf") {
    this.audio = audio;
    this.sound = sound;
  }

  /** Each frame, with WavesView.surf() at the listener. Null: no shore in hearing. */
  update(at: { x: number; y: number; z: number; strength: number } | null): void {
    if (!at) {
      if (this.id >= 0) this.audio.remove(this.id);
      this.id = -1;
      return;
    }
    if (this.id < 0) this.id = this.audio.loop(this.sound, at, at.strength);
    this.audio.move(this.id, at.x, at.y, at.z);
    if (Math.abs(at.strength - this.loud) > 0.02) this.audio.setVolume(this.id, (this.loud = at.strength));
  }

  dispose(): void {
    this.update(null);
  }
}
