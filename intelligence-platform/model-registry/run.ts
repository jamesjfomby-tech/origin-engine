import { builtinTerrainStrategies } from "../../packages/terrain/src/strategies.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

export async function run(): Promise<FolderResult> {
  const ids = builtinTerrainStrategies().map((strategy) => strategy.id);
  return {
    name: "model-registry",
    ok: ids.includes("terrain.tiles") && ids.includes("terrain.clipmap") && !ids.includes("terrain.holes"),
    detail: ids.join(" "),
  };
}
