import type { FolderResult } from "../lib/result.ts";
import { measuredWalk } from "../benchmark-runner/harness.ts";

export async function run(): Promise<FolderResult> {
  const result = await measuredWalk(12, (i) => ({
    x: 0,
    y: 0,
    z: 30 - i,
    yaw: 0,
    speed: 8,
    vx: 0,
    vz: -8,
  }));
  return {
    name: "profiler",
    ok: result.coverage === 1 && result.ms < 500,
    detail: `12 frames in ${result.ms.toFixed(1)} ms, coverage ${result.coverage}`,
  };
}
