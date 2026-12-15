import type { FolderResult } from "../../tools/lib/result.ts";
import { filterInputs, reconcile } from "../../packages/networking/src/index.ts";

export async function run(): Promise<FolderResult> {
  const kept = filterInputs(
    [
      { seq: 1, tick: 2, ax: 1, az: 0 },
      { seq: 2, tick: 3, ax: 0, az: -1 },
    ],
    1,
    () => 0,
  );
  const fixed = reconcile({ tick: 2, x: 4, z: -2, vx: 0, vz: 0 }, [{ seq: 2, tick: 2, ax: 0, az: 0 }], 1);
  return {
    name: "multiplayer-demo",
    ok: kept.length === 0 && fixed.x === 4 && fixed.z === -2,
    detail: `loss kept ${kept.length} inputs, authority reconciled to ${fixed.x},${fixed.z}`,
  };
}
