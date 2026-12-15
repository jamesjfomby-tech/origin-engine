import type { FolderResult } from "../../tools/lib/result.ts";
import { packInstances, windOffset } from "../../packages/vegetation/src/index.ts";

export async function run(): Promise<FolderResult> {
  const packed = packInstances([
    { x: 1, y: 0, z: 2, scale: 1 },
    { x: 3, y: 0, z: 4, scale: 1.2 },
  ]);
  const wind = windOffset(0.2, 1);
  return {
    name: "vegetation",
    ok: packed.length === 10 && Number.isFinite(wind),
    detail: `${packed.length / 5} instances packed, wind offset ${wind.toFixed(3)}`,
  };
}
