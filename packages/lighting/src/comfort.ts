/**
 * Rules for everyone's eyes (slice 69): calmer motion, flashes within the photosensitivity limit, a floor
 * under the night, and signal colours that stay apart for colour-blind players. Pure, apart from the
 * flash limiter, which remembers the last second.
 */
export interface Comfort {
  /** Camera sway, swaying plants, particles and screen effects are calmed. */
  reducedMotion: boolean;
  /** 0 to 1: the brightest a flash of lightning may be. */
  flash: number;
  /** Light on a lit surface relative to golden hour, at least: 0.5 is the engine's own floor. */
  nightFloor: number;
}
export const COMFORT: Readonly<Comfort> = { reducedMotion: false, flash: 1, nightFloor: 0.5 };

/** At most three flashes in any second, the limit of WCAG 2.2 (2.3.1). A fourth does not show. */
export class FlashLimit {
  private starts: number[] = [];
  private last = 0;
  private shown = false;

  /** The flash as it may be shown at `seconds`. */
  at(seconds: number, flash: number, most = 1): number {
    if (seconds < this.last) this.starts.length = 0;
    this.last = seconds;
    if (!(flash > 0.02)) { this.shown = false; return 0; }
    while (this.starts.length && seconds - this.starts[0]! >= 1) this.starts.shift();
    if (!this.shown) {
      if (this.starts.length >= 3) return 0;
      this.starts.push(seconds);
      this.shown = true;
    }
    return Math.min(flash, Math.max(0, most));
  }
}

/** How much of something that moves is left with reduced motion. */
export const CALM = { wind: 0.2, particles: 0.35, gust: 0 } as const;

type RGB = [number, number, number];
export type Sight = "full" | "protanopia" | "deuteranopia" | "tritanopia";
/** Viénot, Brettel and Mollon (1999) for red and green, and a matching plane for blue; linear RGB. */
const SEEN: Record<Exclude<Sight, "full">, number[]> = {
  protanopia: [0.11238, 0.88762, 0, 0.11238, 0.88762, 0, 0.00401, -0.00401, 1],
  deuteranopia: [0.29275, 0.70725, 0, 0.29275, 0.70725, 0, -0.02234, 0.02234, 1],
  tritanopia: [1, 0.1446, -0.1446, 0, 0.8592, 0.1408, 0, 0.8592, 0.1408],
};
const linear = (hex: string): RGB => [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as RGB;

/** A colour as this eye sees it, linear RGB. */
export function seenAs(hex: string, sight: Sight): RGB {
  const c = linear(hex);
  if (sight === "full") return c;
  const m = SEEN[sight];
  return [0, 1, 2].map((r) => Math.min(1, Math.max(0, m[r * 3]! * c[0] + m[r * 3 + 1]! * c[1] + m[r * 3 + 2]! * c[2]))) as RGB;
}
function lab(c: RGB): RGB {
  const f = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  const x = f((0.4124 * c[0] + 0.3576 * c[1] + 0.1805 * c[2]) / 0.9505), y = f(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]), z = f((0.0193 * c[0] + 0.1192 * c[1] + 0.9505 * c[2]) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
/** How far apart two colours are for the eye that tells them apart worst (CIE76: 2 is just visible, 20 is plain). */
export function apart(a: string, b: string, sights: readonly Sight[] = ["full", "protanopia", "deuteranopia", "tritanopia"]): number {
  return Math.min(...sights.map((s) => { const p = lab(seenAs(a, s)), q = lab(seenAs(b, s)); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }));
}
/** Signals in a fight, told apart by every eye. They differ in lightness as well as in hue. */
export const SIGNALS = { danger: "#d1490c", warning: "#ffd23f", friend: "#1f4fb0", heal: "#2fa58a", neutral: "#f5f3ea" } as const;
/** Pairs of a game's own signal colours that some eye cannot tell apart. Empty: all is well. */
export function confusing(colors: Readonly<Record<string, string>>, least = 20): { a: string; b: string; apart: number }[] {
  const names = Object.keys(colors), out: { a: string; b: string; apart: number }[] = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const d = apart(colors[names[i]!]!, colors[names[j]!]!);
    if (d < least) out.push({ a: names[i]!, b: names[j]!, apart: +d.toFixed(1) });
  }
  return out;
}

/** 0 to 1: how well a fight reads under everything that covers it. The rule of slice 14, for all of it together: never under 0.5. */
export function combatReadability(o: { light: number; weather?: number; haze?: number; bloom?: number; snow?: number }): number {
  const light = Math.min(1, o.light / 0.5), cover = 1 - 0.12 * Math.min(1, (o.bloom ?? 0) / 4) - 0.1 * Math.min(1, (o.haze ?? 0) / 2) - 0.08 * Math.min(1, o.snow ?? 0);
  return light * Math.min(1, o.weather ?? 1) * cover;
}
