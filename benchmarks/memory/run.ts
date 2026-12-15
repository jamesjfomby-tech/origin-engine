import type { FolderResult } from "../../tools/lib/result.ts";
import { ResidencyCache } from "../../packages/assets/src/index.ts";

export async function run(): Promise<FolderResult> {
  const cache = new ResidencyCache(100);
  cache.retain("ground", 80, true);
  cache.retain("props", 80, false);
  return {
    name: "memory",
    ok: cache.has("ground") && cache.bytes() <= 100,
    detail: `${cache.bytes()} bytes resident, evicted ${cache.evicted.join(",") || "none"}`,
  };
}
