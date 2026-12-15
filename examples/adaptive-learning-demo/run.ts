import { LocalLearner } from "../../packages/intelligence/src/index.ts";
import { guardPlan } from "../../packages/intelligence/src/global.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

export async function run(): Promise<FolderResult> {
  const learner = new LocalLearner();
  learner.enabled = true;
  for (let i = 0; i < 3; i++) learner.observe({ workload: "walk", strategyId: "terrain.tiles", frameMs: 4, qualityOk: true });
  for (let i = 0; i < 3; i++) learner.observe({ workload: "walk", strategyId: "terrain.clipmap", frameMs: 9, qualityOk: true });
  const choice = learner.recommend("walk", ["terrain.tiles", "terrain.clipmap"]);
  const refused = guardPlan(8, 40, 16.7);
  return {
    name: "adaptive-learning-demo",
    ok: choice === "terrain.tiles" && !refused.accept,
    detail: `local choice ${choice}; ${refused.reason}`,
  };
}
