/**
 * The CI performance gate (spec section 25.3, slice 50): its comparison is fed deliberate
 * regressions in frame time, stalls, coverage and memory, and noise it must tolerate.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compareRuns, report, type Limits } from "../tools/perf-gate/gate.ts";
import { inject } from "../tools/perf-gate/canary.ts";

const limits = JSON.parse(readFileSync(new URL("../tools/perf-gate/limits.json", import.meta.url), "utf8")) as Limits;

function run(o: { p95?: number; p99?: number; work?: number; stalls?: number; cov?: number; heap?: number; growth?: number; errors?: string[] } = {}) {
  return {
    params: { route: "short" },
    env: { gpu: "ANGLE (SwiftShader)", softwareRendering: true, cpu: "test cpu" },
    summary: {
      frameMs: { p95: o.p95 ?? 40, p99: o.p99 ?? 55 },
      frameWorkMs: { p95: o.work ?? 6 },
      stallsOver50ms: o.stalls ?? 4,
      groundCoverage: { origin: { min: o.cov ?? 1 } },
      memory: o.heap === undefined && o.growth === undefined ? { heapMB: { max: 60 }, heapGrowthMB: 3 } : { heapMB: { max: o.heap ?? 60 }, heapGrowthMB: o.growth ?? 3 },
    },
    consoleErrors: o.errors ?? [],
  };
}
const failed = (r: ReturnType<typeof compareRuns>) => r.checks.filter((c) => !c.pass).map((c) => c.metric);

test("the gate passes an unchanged build and tolerates run-to-run noise within the limits", () => {
  assert.equal(compareRuns([run()], [run()], limits).pass, true);
  const noisy = compareRuns([run()], [run({ p95: 44.5, p99: 62, work: 7.5, stalls: 6, cov: 0.999, heap: 66, growth: 9 })], limits);
  assert.deepEqual(failed(noisy), []);
});

test("the gate fails a regression in P95 or P99 frame time", () => {
  assert.deepEqual(failed(compareRuns([run()], [run({ p95: 46 })], limits)), ["frame P95 (ms)"]);
  assert.deepEqual(failed(compareRuns([run()], [run({ p99: 66 })], limits)), ["frame P99 (ms)"]);
});

test("the gate fails added work inside a frame even when vsync hides it in the frame interval", () => {
  const capped = (work: number) => run({ p95: 16.7, p99: 16.8, work });
  assert.equal(compareRuns([capped(3)], [capped(3.6)], limits).pass, true, "noise within 15% + 1 ms");
  assert.deepEqual(failed(compareRuns([capped(3)], [capped(11)], limits)), ["frame work P95 (ms)"]);
});

test("the gate fails more stalls, any real drop in ground coverage, and memory growth", () => {
  assert.deepEqual(failed(compareRuns([run()], [run({ stalls: 8 })], limits)), ["stalls over 50 ms"]);
  assert.deepEqual(failed(compareRuns([run()], [run({ cov: 0.99 })], limits)), ["ground coverage min (Origin)"]);
  assert.deepEqual(failed(compareRuns([run()], [run({ heap: 80 })], limits)), ["JS heap peak (MB)"]);
  assert.deepEqual(failed(compareRuns([run()], [run({ growth: 25 })], limits)), ["JS heap growth over the route (MB)"]);
  assert.deepEqual(failed(compareRuns([run()], [run({ errors: ["TypeError: x"] })], limits)), ["console errors (head)"]);
});

test("with several runs a side, one noisy run cannot fail a change, but a real regression fails every run", () => {
  const oneNoisy = compareRuns([run(), run()], [run({ p95: 70, p99: 90 }), run()], limits);
  assert.equal(oneNoisy.pass, true);
  const real = compareRuns([run(), run({ p95: 41 })], [run({ p95: 52 }), run({ p95: 50 })], limits);
  assert.deepEqual(failed(real), ["frame P95 (ms)"]);
});

test("a metric missing from a run fails rather than passing unjudged", () => {
  const broken = run();
  (broken.summary as any).frameMs = {};
  assert.ok(failed(compareRuns([run()], [broken], limits)).includes("frame P95 (ms)"));
  assert.throws(() => compareRuns([], [run()], limits), /at least one base run/);
});

test("the report names the hardware and says when it is software rendering", () => {
  const md = report(compareRuns([run()], [run({ p95: 60 })], limits));
  assert.match(md, /FAIL/);
  assert.match(md, /software rendering, not a reference device/);
  assert.match(md, /\| \*\*FAIL\*\* \| frame P95 \(ms\) \| 40 \| 60 \| 45 \|/);
});

test("the canary goes first in <head>, before the page's own scripts", () => {
  const page = '<!DOCTYPE html><html><head><meta charset="utf-8"><script>window.app=1</script></head></html>';
  for (const kind of ["frame", "coverage"]) {
    const out = inject(page, kind);
    assert.ok(out.indexOf(`gate canary: ${kind}`) < out.indexOf("window.app=1"));
    assert.ok(out.startsWith('<!DOCTYPE html><html><head><script>'));
  }
  assert.throws(() => inject(page, "nope"), /unknown canary/);
});

test("the dashboard records each gate result once per commit and draws a self-contained page", async () => {
  const { appendHistory, dashboard, referenceRows } = await import("../tools/perf-gate/dashboard.ts");
  const head = { env: { gpu: "SwiftShader", softwareRendering: true }, summary: { frameMs: { p95: 40, p99: 55 }, frameWorkMs: { p95: 6 }, stallsOver50ms: 2, groundCoverage: { origin: { min: 1 } }, memory: { heapMB: { max: 60 } } } };
  let h = appendHistory([], { pass: true }, head, "abc1234", "2026-12-17T00:00:00Z");
  h = appendHistory(h, { pass: false }, head, "abc1234", "2026-12-17T01:00:00Z");
  assert.equal(h.length, 1, "a rerun of one commit replaces its entry");
  assert.equal(h[0]!.pass, false);
  assert.equal(h[0]!.workP95, 6);
  h = appendHistory(h, { pass: true }, head, "def5678");
  const rows = referenceRows();
  assert.ok(rows.some((r) => r.kind === "voxel") && rows.some((r) => r.kind === "showcase"), "reads the committed results");
  assert.ok(rows.every((r) => r.gpu), "every reference row names its renderer");
  const html = dashboard(h, rows);
  assert.ok(!/<script|https?:\/\//i.test(html), "no scripts and nothing from a network");
  assert.match(html, /<b>FAIL<\/b>/);
  assert.match(html, /software rendering/);
  assert.match(html, /Apple M1 Max/);
});
