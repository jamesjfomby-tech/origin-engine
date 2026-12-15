import type { FolderResult } from "../../tools/lib/result.ts";
import { commitQuest, onDisconnect, selectInterest } from "../../packages/networking/src/index.ts";

export async function run(): Promise<FolderResult> {
  const seen = selectInterest({ x: 0, z: 0 }, [{ id: "a", x: 2, z: 2 }, { id: "b", x: 80, z: 0 }], 10);
  const kept = onDisconnect(commitQuest({ quests: {} }, "gate"));
  return {
    name: "multiplayer",
    ok: seen.length === 1 && kept.quests.gate === "done",
    detail: `interest ${seen.length}, quest ${kept.quests.gate} after disconnect`,
  };
}
