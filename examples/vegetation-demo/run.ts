import type { FolderResult } from "../../tools/lib/result.ts";
import { splitImpostors } from "../../packages/vegetation/src/index.ts";

export async function run(): Promise<FolderResult> {
  const split = splitImpostors(
    [
      { x: 0, y: 0, z: 0, scale: 1 },
      { x: 40, y: 0, z: 0, scale: 1 },
    ],
    0,
    0,
    16,
  );
  return {
    name: "vegetation-demo",
    ok: split.clusters.length === 1 && split.impostors.length === 1,
    detail: `${split.clusters.length} near, ${split.impostors.length} impostors`,
  };
}
