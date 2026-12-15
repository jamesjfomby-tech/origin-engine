import type { FolderResult } from "../../tools/lib/result.ts";
import { assignDetail } from "../../packages/entities/src/crowd.ts";

export async function run(): Promise<FolderResult> {
  const assigned = assignDetail(
    [
      { id: "far", distance: 120, selected: false },
      { id: "target", distance: 40, selected: true },
      { id: "near", distance: 8, selected: false },
    ],
    1,
  );
  const target = assigned.find((agent) => agent.id === "target");
  return {
    name: "crowds",
    ok: target?.detail === "full",
    detail: assigned.map((agent) => `${agent.id}:${agent.detail}`).join(" "),
  };
}
