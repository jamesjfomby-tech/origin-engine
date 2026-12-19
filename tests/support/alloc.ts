/**
 * Counts what a piece of per-frame code allocates (spec section 25.2). The collector is run
 * first and kept from running meanwhile by staying well inside the young generation; a batch
 * it ran in is thrown away. The result is the smallest of several batches, per call, because
 * other work in the process can only add to a batch.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

export function bytesPerCall(call: (i: number) => void, options: { warm?: number; calls?: number; batches?: number } = {}): number {
  const { warm = 3000, calls = 100, batches = 20 } = options;
  let i = 0, least = Infinity;
  for (; i < warm; i++) call(i); // until it is compiled and its pools are full
  for (let b = 0; b < batches; b++) {
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let k = 0; k < calls; k++) call(i++);
    const used = process.memoryUsage().heapUsed - before;
    if (used >= 0) least = Math.min(least, used / calls);
  }
  return least;
}

/** What measuring itself adds, so a limit can be told from noise. */
export const floorBytes = (): number => bytesPerCall(() => {});
