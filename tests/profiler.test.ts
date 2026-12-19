/** The built-in profiler (slice 49, spec section 25.2). */
import assert from "node:assert/strict";
import test from "node:test";
import { FrameProfiler, profileMetrics } from "../packages/observability/src/profiler.ts";
import { diagnose, MetricsStore } from "../packages/observability/src/index.ts";
import { formatStudio, runStudio } from "../tools/developer-studio/studio.ts";

function rig(frames = 4) {
  let t = 100;
  const p = new FrameProfiler(["ground", "people"], { frames, now: () => t });
  const frame = (ground: number, people: number, rest: number) => {
    p.start();
    t += ground; p.lap(p.id("ground"));
    t += people; p.lap(p.id("people"));
    t += rest;
    return p.end();
  };
  return { p, frame };
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-4, `${a} is not ${b}`);

test("every part of a frame is charged to a system, and they add up to the frame", () => {
  const { p, frame } = rig();
  near(frame(2, 1, 0.5), 3.5);
  near(frame(4, 1, 0.5), 5.5);
  const rows = p.rows();
  assert.deepEqual(rows.map((r) => r.system), ["ground", "people", "other"]);
  near(rows[0]!.mean, 3); near(rows[0]!.max, 4); near(rows[0]!.p50, 2);
  near(rows.reduce((n, r) => n + r.mean, 0), p.total().mean);
  near(rows.reduce((n, r) => n + r.share, 0), 1);
  near(p.last(p.id("people")), 1);
});

test("two laps for one system in a frame add up, and a part can be moved to its own system", () => {
  let t = 0;
  const p = new FrameProfiler(["a", "b"], { now: () => t });
  p.start(); t = 1; p.lap(0); t = 3; p.lap(1); t = 6; p.lap(0); p.move(0, 1, 1.5); p.move(0, 1, -5); p.move(0, 1, 0); p.end();
  near(p.last(0), 2.5); near(p.last(1), 3.5);
  p.start(); t = 7; p.lap(0); p.move(0, 1, 99); p.end();
  near(p.last(0), 0); near(p.last(1), 1);
});

test("only the last frames are held, and old ones leave nothing behind", () => {
  const { p, frame } = rig(3);
  frame(1000, 0, 0);
  for (let i = 0; i < 3; i++) frame(1, 2, 0);
  assert.equal(p.held, 3);
  assert.equal(p.count, 4);
  near(p.total().max, 3);
  p.reset();
  assert.deepEqual(p.rows(), []);
  assert.equal(p.total().max, 0);
});

test("misuse is harmless or said at once", () => {
  const p = new FrameProfiler(["a"], { now: () => 1 });
  p.lap(0);
  assert.equal(p.end(), 0);
  assert.equal(p.count, 0);
  assert.throws(() => p.id("nobody"), /nobody/);
  assert.throws(() => new FrameProfiler([]));
  assert.throws(() => new FrameProfiler(["a", "a"]));
});

test("frames reach the metrics, which name the dearest system", () => {
  const { p, frame } = rig(), store = new MetricsStore();
  for (let f = 1; f <= 3; f++) { frame(30, 1, 1); p.record(store, f); }
  const snap = store.snapshot();
  assert.equal(snap.frames.length, 3);
  const d = diagnose(snap, { cpuMs: 10, gpuMs: 10 });
  assert.equal(d.classification, "cpu");
  assert.equal(d.rootService, "ground");
  near(profileMetrics(snap.frames)[0]!.mean, 30);
  assert.deepEqual(profileMetrics([]), []);
});

test("Studio shows the cost per system over the run", async () => {
  const report = await runStudio({ frames: 12 });
  assert.ok(report.profile.length >= report.services.length - 2);
  assert.ok(report.profile.every((r) => r.p50 <= r.p95 && r.p95 <= r.max && r.max >= 0));
  const text = formatStudio(report);
  assert.match(text, /cost per system/);
  assert.ok(text.includes(report.profile[0]!.system));
});
