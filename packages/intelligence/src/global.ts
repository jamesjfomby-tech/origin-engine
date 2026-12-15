/** Reject a local win that would push the whole frame past the configured limit. */
export function guardPlan(currentMs: number, candidateMs: number, limitMs: number): { accept: boolean; reason: string } {
  if (candidateMs > limitMs && candidateMs > currentMs) {
    return { accept: false, reason: `Candidate ${candidateMs.toFixed(2)} ms exceeds the ${limitMs.toFixed(2)} ms limit.` };
  }
  return { accept: true, reason: `Candidate ${candidateMs.toFixed(2)} ms stays inside the frame limit.` };
}
