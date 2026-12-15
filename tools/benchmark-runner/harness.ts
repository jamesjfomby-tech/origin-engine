import { OriginEngine, type TravelerPose } from "../../packages/core/src/index.ts";

const config = {
  targetFPS: 60,
  optimization: "off" as const,
  visualIntegrity: "strict" as const,
  localLearning: false,
  collectiveLearning: false,
};

export async function measuredWalk(
  frames: number,
  poseAt: (index: number) => TravelerPose,
): Promise<{ ms: number; coverage: number; strategy: string }> {
  const engine = await OriginEngine.create(config);
  try {
    await engine.loadWorld({ name: "Canopyrest", seed: 35 });
    const started = performance.now();
    let coverage = 1;
    for (let i = 0; i < frames; i++) {
      engine.setPose(poseAt(i));
      coverage = Math.min(coverage, engine.step(1 / 60).coverage);
    }
    return {
      ms: performance.now() - started,
      coverage,
      strategy: engine.snapshot().strategies.terrain ?? "none",
    };
  } finally {
    await engine.dispose();
  }
}
