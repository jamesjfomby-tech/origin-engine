import { acceptPolicy, signPolicy } from "../../packages/intelligence/src/collective.ts";
import type { FolderResult } from "../../tools/lib/result.ts";

export async function run(): Promise<FolderResult> {
  const signed = signPolicy("1", "terrain.tiles");
  const refused = acceptPolicy(signed, false);
  const broken = acceptPolicy({ ...signed, seal: "00000000" }, true);
  const applied = acceptPolicy(signed, true);
  return {
    name: "policy-distribution",
    ok: !refused.applied && !broken.applied && applied.applied,
    detail: `${refused.reason} ${broken.reason}`,
  };
}
