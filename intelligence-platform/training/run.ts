import { LocalLearner } from "../../packages/intelligence/src/index.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

export async function run(): Promise<FolderResult> {
  const learner = new LocalLearner();
  learner.observe({ workload: "walk", strategyId: "terrain.worker", frameMs: 5, qualityOk: false });
  learner.observe({ workload: "walk", strategyId: "terrain.worker", frameMs: 5, qualityOk: true });
  return {
    name: "training",
    ok: learner.history().length === 1 && learner.recommend("walk", ["terrain.worker"]) === null,
    detail: "one accepted local sample, no network, no recommendation before three samples",
  };
}
