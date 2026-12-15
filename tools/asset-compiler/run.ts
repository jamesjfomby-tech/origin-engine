import type { FolderResult } from "../lib/result.ts";
import { compileMesh } from "../../packages/assets/src/compiler.ts";

export async function run(): Promise<FolderResult> {
  const compiled = compileMesh(
    {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      indices: [0, 1, 2, 0, 2, 3],
    },
    "canopyrest",
  );
  return {
    name: "asset-compiler",
    ok: compiled.lodBytes < compiled.bytes && compiled.lodIndices.length === 3,
    detail: `${compiled.bytes} bytes to ${compiled.lodBytes} bytes inside the source bounds`,
  };
}
