export interface CoverageSample {
  x: number;
  z: number;
  coverage: number;
}

export function auditRoute(samples: readonly CoverageSample[]): { ok: boolean; defects: string[] } {
  const defects = samples
    .filter((sample) => sample.coverage < 0.999)
    .map((sample) => `missing terrain at ${sample.x},${sample.z}`);
  return { ok: defects.length === 0, defects };
}

export function imageDelta(left: Uint8Array, right: Uint8Array): number {
  const count = Math.min(left.length, right.length);
  if (count === 0) return 1;
  let total = 0;
  for (let i = 0; i < count; i++) total += Math.abs(left[i]! - right[i]!);
  return total / (count * 255);
}

export interface TraceRow {
  service: string;
  method: string;
  ms: number;
  frame: number;
}

export interface EngineeringAdvice {
  text: string;
  trace: TraceRow;
  reproduction: string;
  comparison: string;
  deploysCode: false;
}

export function advise(rows: readonly TraceRow[], baselineMs: number): EngineeringAdvice | null {
  if (rows.length === 0) return null;
  const trace = rows.reduce((slowest, row) => (row.ms > slowest.ms ? row : slowest));
  return {
    text: `${trace.service}.${trace.method} is the slowest measured method.`,
    trace,
    reproduction: `Replay frame ${trace.frame} and time ${trace.service}.${trace.method}.`,
    comparison: `Measured ${trace.ms.toFixed(2)} ms against a ${baselineMs.toFixed(2)} ms baseline.`,
    deploysCode: false,
  };
}
