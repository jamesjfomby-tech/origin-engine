import type { FolderResult } from "../lib/result.ts";
import { auditRoute, imageDelta } from "../../packages/intelligence/src/quality.ts";

export async function run(): Promise<FolderResult> {
  const route = auditRoute([
    { x: 0, z: 0, coverage: 1 },
    { x: 4, z: -8, coverage: 1 },
  ]);
  const same = imageDelta(new Uint8Array([10, 20, 30]), new Uint8Array([10, 20, 30]));
  const hole = auditRoute([{ x: 1, z: 1, coverage: 0 }]);
  return {
    name: "visual-validator",
    ok: route.ok && same === 0 && !hole.ok,
    detail: `clean route delta ${same.toFixed(3)}, hole defects ${hole.defects.length}`,
  };
}
