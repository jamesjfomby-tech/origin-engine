import type { FolderResult } from "../../tools/lib/result.ts";
import { measuredWalk } from "../../tools/benchmark-runner/harness.ts";

export async function run(): Promise<FolderResult> {
  const result = await measuredWalk(24, (i) => ({
    x: i * 0.4,
    y: 0,
    z: 40 - i,
    yaw: 0,
    speed: 12,
    vx: 6,
    vz: -12,
  }));
  return {
    name: "traversal",
    ok: result.coverage === 1,
    detail: `${result.ms.toFixed(1)} ms across 24 steps, coverage ${result.coverage}, ${result.strategy}`,
  };
}
