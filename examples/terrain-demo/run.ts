import type { FolderResult } from "../../tools/lib/result.ts";
import { sampleHeight } from "../../packages/terrain/src/index.ts";

export async function run(): Promise<FolderResult> {
  const samples = [0, 4, 8].map((z) => sampleHeight(0, z, 35));
  return {
    name: "terrain-demo",
    ok: samples.every((height) => Number.isFinite(height)),
    detail: samples.map((height) => height.toFixed(2)).join(" "),
  };
}
