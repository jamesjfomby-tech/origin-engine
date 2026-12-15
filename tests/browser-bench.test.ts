import assert from "node:assert/strict";
import test from "node:test";
import { describe, parseArgs, quantile, summarize } from "../tools/browser-bench/main.ts";

test("bench quantiles use the nearest-rank definition", () => {
  const xs = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(quantile(xs, 0.5), 50);
  assert.equal(quantile(xs, 0.95), 95);
  assert.equal(quantile(xs, 0.99), 99);
  assert.ok(Number.isNaN(quantile([], 0.5)));
  assert.deepEqual(describe([3, 1, 2]).max, 3);
});

test("bench summary counts stalls, streaming over budget and coverage holes", () => {
  const frameMs = [...Array(98).fill(16), 60, 120];
  const raw = {
    rec: {
      frameMs,
      streamMsL: [0.5, 2.5, 3],
      streamMsR: [0.1, 0.2, 0.3],
      learnerMs: [0, 0.2, 0],
      groundL: [1, 0.9, 1],
      groundR: [1, 1, 1],
      grassL: [0, 0.5],
      grassR: [1, 1],
      fillL: [3.2],
      fillR: [0],
      choices: { "grass.full": 3, "grass.lod": 1 },
    },
    groundBlankSeconds: { typical: 1, origin: 0 },
    grassBlankSeconds: { typical: 2, origin: 0 },
  };
  const s = summarize(raw);
  assert.equal(s.stallsOver50ms, 2);
  assert.equal(s.frameMs.p99, 60);
  assert.equal(s.mainThreadStreamingMs.typical.framesOver2ms, 2);
  assert.equal(s.mainThreadStreamingMs.origin.framesOver2ms, 0);
  assert.equal(s.groundCoverage.typical.holeSamples, 1);
  assert.equal(s.groundCoverage.origin.holeSamples, 0);
  assert.equal(s.intelligence.choiceShare["grass.full"], 0.75);
  assert.ok(Math.abs(s.intelligence.amortizedMsPerFrame! - 0.002) < 1e-9);
});

test("bench arguments name the run after its settings", () => {
  const o = parseArgs(["--backend", "webgpu", "--exec", "workers", "--throttle"]);
  assert.equal(o.label, "webgpu-workers-adaptive-tight-throttle-on");
  assert.equal(parseArgs(["--throttle", "mid"]).throttle, "mid");
  assert.equal(parseArgs([]).throttle, "off");
  assert.deepEqual(o.viewport, [1280, 720]);
  assert.equal(parseArgs(["--label", "x", "--viewport", "800x600"]).viewport[0], 800);
});
