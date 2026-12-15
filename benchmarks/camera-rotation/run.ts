import type { FolderResult } from "../../tools/lib/result.ts";
import { measuredWalk } from "../../tools/benchmark-runner/harness.ts";

export async function run(): Promise<FolderResult> {
  const result = await measuredWalk(16, (i) => ({
    x: 0,
    y: 0,
    z: 20,
    yaw: i * 0.4,
    speed: 0,
    vx: 0,
    vz: 0,
  }));
  return {
    name: "camera-rotation",
    ok: result.coverage === 1,
    detail: `yaw sweep stays covered (${result.coverage}) in ${result.ms.toFixed(1)} ms`,
  };
}
