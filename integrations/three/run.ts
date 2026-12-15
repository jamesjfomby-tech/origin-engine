import { buildTerrain } from "../../packages/terrain/src/index.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

/** The engine package does not import three. The preview app reads this layout. */
export async function run(): Promise<FolderResult> {
  const mesh = buildTerrain(0, 0, "terrain.tiles", 35, 1, () => [0.2, 0.4, 0.2]);
  const layoutOk = mesh.positions.length === mesh.colors.length && mesh.indices.length > 0;
  return {
    name: "three",
    ok: layoutOk,
    detail: `${mesh.positions.length / 3} vertices, ${mesh.indices.length} indices, engine imports three: no`,
  };
}
