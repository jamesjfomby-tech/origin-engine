import type { FolderResult } from "../../tools/lib/result.ts";
import { buildTerrain, coverageAlong, sampleHeight } from "../../packages/terrain/src/index.ts";

export async function run(): Promise<FolderResult> {
  const points = Array.from({ length: 8 }, (_, i) => ({ x: i * 2, z: 40 - i * 3 }));
  const coverage = coverageAlong(points, (x, z) =>
    buildTerrain(x, z, "terrain.tiles", 35, 1, () => [0.3, 0.5, 0.2]),
  );
  const a = sampleHeight(0, 0, 35);
  const b = sampleHeight(0.5, 0, 35);
  const continuous = Number.isFinite(a) && Number.isFinite(b);
  return {
    name: "terrain",
    ok: coverage === 1 && continuous,
    detail: `route coverage ${coverage}, height ${a.toFixed(2)} to ${b.toFixed(2)}`,
  };
}
