import { OriginEngine } from "../../packages/core/src/index.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

interface GateService {
  prepareDungeon(id: string): { phase: string; enterAllowed: boolean };
  tryEnter(id: string): { allowed: boolean };
}

export async function run(): Promise<FolderResult> {
  const engine = await OriginEngine.create({
    targetFPS: 60,
    optimization: "off",
    visualIntegrity: "strict",
    localLearning: false,
    collectiveLearning: false,
  });
  try {
    await engine.loadWorld({ name: "Canopyrest", seed: 35, dungeons: [{ id: "bellcrypt", rooms: ["gate", "hall"] }] });
    const world = engine.getService<GateService>("world");
    let gate = world.prepareDungeon("bellcrypt");
    while (!gate.enterAllowed && gate.phase !== "failed") gate = world.prepareDungeon("bellcrypt");
    const entry = world.tryEnter("bellcrypt");
    return {
      name: "dungeon-demo",
      ok: gate.phase === "ready" && entry.allowed,
      detail: `${gate.phase}, enter ${entry.allowed}`,
    };
  } finally {
    await engine.dispose();
  }
}
