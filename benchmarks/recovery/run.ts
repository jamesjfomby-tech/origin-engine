import type { FolderResult } from "../../tools/lib/result.ts";
import { recover } from "../../packages/recovery/src/index.ts";

export async function run(): Promise<FolderResult> {
  const result = recover("memory", true);
  return {
    name: "recovery",
    ok: result.ok && result.progressionCommitted,
    detail: result.action,
  };
}
