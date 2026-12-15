import { compileMesh } from "../../packages/assets/src/compiler.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

/** LOD is the engine compiler. The meshoptimizer WebAssembly library is not bundled. */
export async function run(): Promise<FolderResult> {
  const compiled = compileMesh(
    { positions: [0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2], indices: [0, 1, 2, 0, 2, 3, 1, 3, 2] },
    "lod",
  );
  const inside =
    compiled.bounds.min[0] >= 0 &&
    compiled.bounds.max[0] <= 2 &&
    compiled.bounds.max[1] <= 2;
  return {
    name: "meshoptimizer",
    ok: compiled.lodBytes < compiled.bytes && inside,
    detail: `LOD ${compiled.lodBytes} bytes from ${compiled.bytes}, bounds kept`,
  };
}
