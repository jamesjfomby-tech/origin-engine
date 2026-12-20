/**
 * The moon through its cycle (slice 68): where it stands, how much of it is lit and how much light it
 * gives. It travels the sun's path, later by its phase: a new moon goes with the sun, a full moon
 * rises as the sun sets, and each night it rises a little later. Pure functions.
 */
const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface MoonState {
  /** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  phase: number;
  /** Degrees above the horizon, negative below it. */
  elevation: number;
  direction: [number, number, number];
  /** Share of the disc that is lit, 0 to 1. */
  lit: number;
  /** What reaches the ground, 0 to 1: the lit share and the height together. */
  light: number;
}

/** The phase on a day of the game, when a cycle lasts `cycle` days. `hour` lets it move through the night as well. */
export function moonPhase(day: number, cycle = 30, hour = 0): number {
  const p = (day + hour / 24) / Math.max(1, cycle);
  return p - Math.floor(p);
}

export function moonAt(hour: number, phase: number, options: { peak?: number; azimuth?: number } = {}): MoonState {
  const p = phase - Math.floor(phase), a = ((hour - 24 * p - 6) / 12) * Math.PI, elevation = Math.sin(a) * (options.peak ?? 62);
  const el = (elevation * Math.PI) / 180, turn = options.azimuth ?? 0, across = Math.cos(a);
  const x = across * Math.cos(turn) - 0.45 * Math.sin(turn), z = -0.45 * Math.cos(turn) - across * Math.sin(turn), flat = Math.hypot(x, z) || 1;
  const lit = (1 - Math.cos(2 * Math.PI * p)) / 2;
  return { phase: p, elevation, direction: [(x / flat) * Math.cos(el), Math.sin(el), (z / flat) * Math.cos(el)], lit, light: Math.pow(lit, 0.8) * smooth(-1, 22, elevation) };
}
