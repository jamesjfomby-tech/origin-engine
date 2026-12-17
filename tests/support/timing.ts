/**
 * Timing rules for tests (spec section 25.3): a test gives the same result on a slow
 * continuous-integration runner as on a fast machine.
 *
 *  - Adaptive decisions (budgets, caps, governors) read an injected clock, never the real one.
 *  - A real cost check uses budgetMs(limit): the limit as written holds on the reference
 *    machine and is scaled by how much slower this machine runs a fixed reference kernel.
 *    It is never scaled below the written limit, so a fast machine is held to it exactly.
 *
 * Every real-clock read in a test carries a `// timing:` note saying which kind it is
 * (tests/timing-rules.test.ts checks): budget, lower-bound (a busy wait that a slower
 * machine only lengthens) or deadline (a timeout on waiting for something).
 */
import { referenceKernel } from "../../packages/experience/src/zones.ts";

/** referenceKernel(10), best of 9, on the reference machine: Apple M1 Max, Node 25.9 (0.56–0.58 ms over three runs). */
export const REFERENCE_KERNEL_MS = 0.57;

let factor: number | null = null;

/** How many times slower than the reference machine this one runs the kernel (at least 1). */
export function speedFactor(): number {
  if (factor === null) {
    let best = Infinity;
    for (let i = 0; i < 9; i++) best = Math.min(best, referenceKernel(10));
    factor = Math.max(1, best / REFERENCE_KERNEL_MS);
  }
  return factor;
}

/** A cost limit written for the reference machine, scaled to this one. */
export function budgetMs(limit: number): number {
  return limit * speedFactor();
}
