import { OriginEngine } from "../../packages/core/src/index.ts";
import type { FolderResult } from "../lib/result.ts";

export async function run(): Promise<FolderResult> {
  const engine = await OriginEngine.create({
    targetFPS: 60,
    optimization: "off",
    visualIntegrity: "strict",
    localLearning: false,
    collectiveLearning: false,
  });
  try {
    await engine.loadWorld({ name: "Canopyrest", seed: 35 });
    engine.setPose({ x: 2, y: 0, z: 12, yaw: 0.4, speed: 6, vx: 1, vz: -6 });
    engine.step(1 / 60);
    const capture = engine.captureFrame();
    const replay = engine.replay(capture);
    return {
      name: "replay-inspector",
      ok: replay.coverage === 1 && replay.strategyId === capture.strategyId,
      detail: `frame ${capture.frame} replayed as ${replay.strategyId} with coverage ${replay.coverage}`,
    };
  } finally {
    await engine.dispose();
  }
}
