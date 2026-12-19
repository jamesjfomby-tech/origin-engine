/**
 * CI performance gate (spec section 25.3, slice 50). Compares the head of a pull request
 * with its base, both run on the same runner, and fails on a regression beyond the limits
 * in limits.json: P95 or P99 frame time, P95 main-thread work per frame, stalls over 50 ms, ground coverage (the Origin
 * side, measured from rendered pixels), and JS heap.
 *
 *   node --experimental-strip-types tools/perf-gate/gate.ts --base a.json,b.json --head c.json,d.json
 *        [--limits tools/perf-gate/limits.json] [--expect-fail] [--summary out.md] [--json out.json]
 *
 * With several runs a side, each metric takes the side's best run, so one noisy run on a
 * shared machine cannot fail a change, while a real regression shows in every run.
 * --expect-fail inverts the exit code: the canary (a build with a deliberately injected
 * regression) must be caught, or the gate itself is broken.
 */
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

export interface Limits {
  frameP95: { relative: number; absoluteMs: number };
  frameP99: { relative: number; absoluteMs: number };
  frameWorkP95: { relative: number; absoluteMs: number };
  stalls: { relative: number; absolute: number };
  coverageDrop: number;
  heapPeak: { relative: number; absoluteMB: number };
  heapGrowth: { absoluteMB: number };
}

export interface Check {
  metric: string;
  base: number | null;
  head: number | null;
  limit: number | null;
  pass: boolean;
  note: string;
}

export interface GateResult {
  pass: boolean;
  checks: Check[];
  env: { gpu: string; softwareRendering: boolean; cpu: string; runs: { base: number; head: number }; route: string };
}

type Run = any;
const best = (runs: Run[], pick: (r: Run) => number | undefined, lowerIsBetter = true): number | null => {
  const xs = runs.map(pick).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!xs.length) return null;
  return lowerIsBetter ? Math.min(...xs) : Math.max(...xs);
};
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Compare head runs with base runs. Pure: the unit tests feed it deliberate regressions. */
export function compareRuns(base: Run[], head: Run[], limits: Limits): GateResult {
  if (!base.length || !head.length) throw new Error("the gate needs at least one base run and one head run");
  const checks: Check[] = [];
  const upper = (metric: string, pick: (r: Run) => number | undefined, rel: number, abs: number, unit: string) => {
    const b = best(base, pick);
    const h = best(head, pick);
    if (b === null || h === null) {
      checks.push({ metric, base: b, head: h, limit: null, pass: false, note: `${metric} missing from a run: the gate cannot judge it` });
      return;
    }
    const limit = r2(b * (1 + rel) + abs);
    checks.push({ metric, base: r2(b), head: r2(h), limit, pass: h <= limit, note: `head must stay at or under base × ${1 + rel} + ${abs} ${unit}` });
  };
  upper("frame P95 (ms)", (r) => r.summary?.frameMs?.p95, limits.frameP95.relative, limits.frameP95.absoluteMs, "ms");
  upper("frame P99 (ms)", (r) => r.summary?.frameMs?.p99, limits.frameP99.relative, limits.frameP99.absoluteMs, "ms");
  // The work inside a frame: a machine capped by vsync hides added work in the frame interval.
  upper("frame work P95 (ms)", (r) => r.summary?.frameWorkMs?.p95, limits.frameWorkP95.relative, limits.frameWorkP95.absoluteMs, "ms");
  upper("stalls over 50 ms", (r) => r.summary?.stallsOver50ms, limits.stalls.relative, limits.stalls.absolute, "");
  // Coverage: essential content, so a drop beyond measurement noise fails, however fast.
  const cb = best(base, (r) => r.summary?.groundCoverage?.origin?.min, false);
  const ch = best(head, (r) => r.summary?.groundCoverage?.origin?.min, false);
  if (cb === null || ch === null) checks.push({ metric: "ground coverage min (Origin)", base: cb, head: ch, limit: null, pass: false, note: "coverage missing from a run" });
  else {
    const limit = Math.round((cb - limits.coverageDrop) * 10000) / 10000;
    checks.push({ metric: "ground coverage min (Origin)", base: cb, head: ch, limit, pass: ch >= limit, note: `head must stay at or above base − ${limits.coverageDrop}` });
  }
  const heap = (r: Run) => r.summary?.memory?.heapMB?.max;
  if (base.some(heap) && head.some(heap)) {
    upper("JS heap peak (MB)", heap, limits.heapPeak.relative, limits.heapPeak.absoluteMB, "MB");
    const gb = best(base, (r) => r.summary?.memory?.heapGrowthMB);
    const gh = best(head, (r) => r.summary?.memory?.heapGrowthMB);
    if (gb !== null && gh !== null) {
      const limit = r2(Math.max(gb, 0) + limits.heapGrowth.absoluteMB);
      checks.push({ metric: "JS heap growth over the route (MB)", base: r2(gb), head: r2(gh), limit, pass: gh <= limit, note: `head must stay within ${limits.heapGrowth.absoluteMB} MB of base` });
    }
  } else {
    checks.push({ metric: "JS heap", base: null, head: null, limit: null, pass: true, note: "not reported by this browser; not judged" });
  }
  const errs = head.flatMap((r) => r.consoleErrors ?? []);
  checks.push({ metric: "console errors (head)", base: null, head: errs.length, limit: 0, pass: errs.length === 0, note: errs.slice(0, 3).join(" | ") || "none" });
  const e = head[0]?.env ?? {};
  return {
    pass: checks.every((c) => c.pass),
    checks,
    env: { gpu: String(e.gpu ?? "unknown"), softwareRendering: !!e.softwareRendering, cpu: String(e.cpu ?? "unknown"), runs: { base: base.length, head: head.length }, route: String(head[0]?.params?.route ?? "full") },
  };
}

/** A Markdown report for the job summary and the pull request. */
export function report(r: GateResult, title = "Performance gate"): string {
  const fmt = (v: number | null) => (v === null ? "–" : String(v));
  const rows = r.checks.map((c) => `| ${c.pass ? "pass" : "**FAIL**"} | ${c.metric} | ${fmt(c.base)} | ${fmt(c.head)} | ${fmt(c.limit)} | ${c.note} |`);
  return [
    `### ${title}: ${r.pass ? "pass" : "FAIL"}`,
    "",
    `Measured on ${r.env.gpu}${r.env.softwareRendering ? " (software rendering, not a reference device)" : ""}, ${r.env.cpu}; ${r.env.runs.base} base and ${r.env.runs.head} head runs of the ${r.env.route} showcase route, best run per side.`,
    "",
    "| Result | Metric | Base | Head | Limit | Rule |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const get = (n: string, f = "") => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1]! : f;
  };
  const load = (list: string) => list.split(",").filter(Boolean).map((p) => JSON.parse(readFileSync(p, "utf8")));
  const limits = JSON.parse(readFileSync(get("limits", new URL("./limits.json", import.meta.url).pathname), "utf8")) as Limits;
  const expectFail = argv.includes("--expect-fail");
  const r = compareRuns(load(get("base")), load(get("head")), limits);
  const md = report(r, get("title", expectFail ? "Gate canary (a deliberate regression must fail)" : "Performance gate"));
  console.log(md);
  if (get("summary")) appendFileSync(get("summary"), md + "\n");
  if (get("json")) writeFileSync(get("json"), JSON.stringify(r, null, 2) + "\n");
  if (expectFail) {
    if (r.pass) {
      console.error("The canary passed the gate: the gate did not catch a deliberate regression.");
      process.exit(1);
    }
    console.log("The canary was caught, as it must be.");
  } else if (!r.pass) process.exit(1);
}
