/** Deterministic height. Same seed and coordinates always return the same ground. */
export function sampleHeight(x: number, z: number, seed: number): number {
  const s = seed * 0.001;
  return (
    Math.sin(x * 0.021 + s) * 7.5 +
    Math.cos(z * 0.018 + s * 1.7) * 6.2 +
    Math.sin((x + z) * 0.009 + 2.1) * 11 +
    Math.cos(x * 0.004 - z * 0.006) * 4
  );
}
