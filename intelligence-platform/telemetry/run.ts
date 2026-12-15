import type { FolderResult } from "../../tools/lib/result.ts";
import { telemetryPayload } from "../../packages/sdk/src/index.ts";

export async function run(): Promise<FolderResult> {
  const quiet = telemetryPayload(false, { x: 3, z: 4 });
  const shared = telemetryPayload(true, { x: 3, z: 4 });
  return {
    name: "telemetry",
    ok: quiet === null && shared?.x === 3,
    detail: quiet === null ? "no payload without consent" : "consent was ignored",
  };
}
