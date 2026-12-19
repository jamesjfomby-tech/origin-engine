/**
 * The section 14 comparison, measured in the browser.
 *
 *   npm run bench:section14 [-- --exec workers] [--resume] [--prefix name-]
 *
 * --resume reuses runs whose JSON is already in benchmarks/browser (after an interruption).
 * --prefix writes every file under a prefix (m1-s14-*.json, m1-section14.json), so a run on
 * another machine is kept beside the decision the build uses instead of replacing it.
 *
 * Runs the showcase route with each grass controller (static baseline, deterministic rule
 * controller, adaptive learner) on three device scenarios: a normal device, a slow device
 * for the whole route, and a device that slows down halfway (drift). Every controller has
 * the same goal: the most grass detail whose measured cost fits the 1 ms vegetation budget.
 *
 * Writes benchmarks/browser/section14.json: per-run results, improvement against the static
 * baseline, and the gate's decision on whether machine learning stays on for this workload.
 * The browser build embeds that decision, so the showcase runs the controller that won.
 */
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, run } from "./main.ts";
import { gateMachineLearning, type ControllerResult } from "../../packages/intelligence/src/controller.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const base = parseArgs(process.argv.slice(2));
const pi = process.argv.indexOf("--prefix");
const prefix = pi >= 0 ? (process.argv[pi + 1] ?? "") : "";
const SCENARIOS = [
  { name: "normal device", throttle: "off" },
  { name: "slow device", throttle: "on" },
  { name: "device slows mid-route", throttle: "mid" },
] as const;
const CONTROLLERS = ["static", "rule", "adaptive"] as const;

const results: Record<string, Record<string, any>> = {};
let env: unknown = null;
for (const sc of SCENARIOS) {
  results[sc.name] = {};
  for (const ctl of CONTROLLERS) {
    const label = `${prefix}s14-${sc.throttle}-${ctl}`;
    const file = join(root, "benchmarks/browser", `${label}.json`);
    const r = process.argv.includes("--resume") && existsSync(file) ? JSON.parse(await readFile(file, "utf8")) : await run({ ...base, label, ctl, throttle: sc.throttle });
    env = r.env;
    const s = r.summary;
    const i = s.intelligence as any;
    results[sc.name]![ctl] = {
      label,
      overrunShare: i.overrunShare,
      detail: i.detail,
      grassCostMs: i.costMs,
      switches: i.switches,
      meanFrameMs: s.frameMs.mean,
      p95FrameMs: s.frameMs.p95,
      overheadMs: i.amortizedMsPerFrame,
      decisionMs: i.decisionMs,
    };
    console.log(`${sc.name} / ${ctl}: overruns ${(i.overrunShare * 100).toFixed(1)}%, detail ${(i.detail * 100).toFixed(1)}%, frame P95 ${s.frameMs.p95} ms, overhead ${i.amortizedMsPerFrame} ms/frame`);
  }
}

const asResult = (x: any): ControllerResult => ({ overrunShare: x.overrunShare, detail: x.detail, meanFrameMs: x.meanFrameMs, overheadMs: x.overheadMs });
const decision = gateMachineLearning(SCENARIOS.map((sc) => ({ name: sc.name, adaptive: asResult(results[sc.name]!.adaptive), rule: asResult(results[sc.name]!.rule) })));
const vsStatic = Object.fromEntries(
  SCENARIOS.map((sc) => {
    const r = results[sc.name]!;
    const d = (k: string) => ({
      overrunShareChange: +(r[k].overrunShare - r.static.overrunShare).toFixed(3),
      detailChange: +(r[k].detail - r.static.detail).toFixed(3),
    });
    return [sc.name, { rule: d("rule"), adaptive: d("adaptive") }];
  }),
);
const out = {
  date: new Date().toISOString(),
  workload: "grass drawing (grass.full / grass.lod)",
  goal: "Most grass detail whose cost (grass upkeep + Origin render CPU time) fits a 1 ms budget",
  env,
  exec: base.exec,
  scenarios: results,
  versusStatic: vsStatic,
  decision: { grass: decision },
};
await writeFile(join(root, "benchmarks/browser", `${prefix}section14.json`), JSON.stringify(out, null, 2) + "\n");
console.log(`Decision for grass: ${decision.controller} (${decision.machineLearning ? "machine learning on" : "machine learning off"}). ${decision.reason}`);
