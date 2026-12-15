import type { FolderResult } from "../lib/result.ts";
import { run as camera } from "../../benchmarks/camera-rotation/run.ts";
import { run as crowds } from "../../benchmarks/crowds/run.ts";
import { run as memory } from "../../benchmarks/memory/run.ts";
import { run as multiplayer } from "../../benchmarks/multiplayer/run.ts";
import { run as recovery } from "../../benchmarks/recovery/run.ts";
import { run as terrain } from "../../benchmarks/terrain/run.ts";
import { run as traversal } from "../../benchmarks/traversal/run.ts";
import { run as vegetation } from "../../benchmarks/vegetation/run.ts";

export async function run(): Promise<FolderResult> {
  const results = await Promise.all([
    traversal(),
    camera(),
    terrain(),
    vegetation(),
    crowds(),
    multiplayer(),
    memory(),
    recovery(),
  ]);
  const failed = results.filter((item) => !item.ok);
  return {
    name: "benchmark-runner",
    ok: failed.length === 0,
    detail: results.map((item) => `${item.name}:${item.ok ? "ok" : "fail"}`).join(" "),
  };
}
