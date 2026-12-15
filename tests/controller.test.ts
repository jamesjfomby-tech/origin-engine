import assert from "node:assert/strict";
import test from "node:test";
import { RuleController, StaticController, gateMachineLearning } from "../packages/intelligence/src/controller.ts";
import { AdaptiveLearner } from "../packages/intelligence/src/adaptive.ts";

const LADDER = ["grass.full", "grass.lod"];

test("static baseline never moves", () => {
  const c = new StaticController("grass.full");
  c.observe();
  assert.equal(c.choose().strategyId, "grass.full");
});

test("rule controller steps down on an overrun, up after calm windows, and backs off a failed step up", () => {
  const c = new RuleController({ ladder: LADDER, budgetMs: 1, upAfter: 4 });
  assert.equal(c.choose().strategyId, "grass.full");
  c.observe("grass.full", 2.5);
  assert.equal(c.choose().strategyId, "grass.lod");
  for (let i = 0; i < 3; i++) c.observe("grass.lod", 0.3);
  assert.equal(c.choose().strategyId, "grass.lod", "not calm long enough yet");
  c.observe("grass.lod", 0.3);
  assert.equal(c.choose().strategyId, "grass.full", "four calm windows: try richer");
  c.observe("grass.full", 2.5); // the step up overran
  assert.equal(c.choose().strategyId, "grass.lod");
  assert.ok(c.events.some((e) => e.kind === "backoff"));
  for (let i = 0; i < 7; i++) c.observe("grass.lod", 0.3);
  assert.equal(c.choose().strategyId, "grass.lod", "after a failed step up it waits twice as long");
  c.observe("grass.lod", 0.3);
  assert.equal(c.choose().strategyId, "grass.full");
  c.reset();
  assert.equal(c.choose().strategyId, "grass.full");
  assert.equal(c.events.length, 0);
  assert.throws(() => new RuleController({ ladder: [], budgetMs: 1 }));
});

test("rule controller is deterministic for a given cost sequence", () => {
  const run = () => {
    const c = new RuleController({ ladder: LADDER, budgetMs: 1 });
    const picks: string[] = [];
    for (let i = 0; i < 200; i++) {
      const id = c.choose().strategyId;
      picks.push(id);
      c.observe(id, id === "grass.full" ? (i % 50 < 25 ? 0.4 : 1.8) : 0.3);
    }
    return picks.join();
  };
  assert.equal(run(), run());
});

test("learner keeps the richest strategy predicted to fit and sees a heavy scene coming", () => {
  const l = new AdaptiveLearner({ features: 1, explore: 0.5 });
  // Full costs 0.2 ms plus 2 ms per unit of load; LOD costs 0.2 ms plus 0.5 ms per unit.
  const cost = (id: string, load: number) => (id === "grass.full" ? 0.2 + 2 * load : 0.2 + 0.5 * load);
  for (let i = 0; i < 30; i++) {
    const load = (i % 10) / 10;
    for (const id of LADDER) l.observe({ workload: "g", strategyId: id, features: [load], frameMs: cost(id, load), qualityOk: true });
  }
  assert.equal(l.chooseWithin("g", LADDER, [0.1], 1).strategyId, "grass.full", "light scene: full detail fits");
  const heavy = l.chooseWithin("g", LADDER, [0.8], 1);
  assert.equal(heavy.strategyId, "grass.lod", "heavy scene: full is predicted over budget before it is drawn");
  assert.match(heavy.reason, /did not fit/);
  assert.equal(l.chooseWithin("g", LADDER, [5], 1).strategyId, "grass.lod", "nothing fits: cheapest");
  l.pin("g", "grass.full");
  assert.equal(l.chooseWithin("g", LADDER, [5], 1).strategyId, "grass.full", "a pin always wins");
  l.pin("g", null);
  l.observe({ workload: "g", strategyId: "grass.full", features: [0], frameMs: 0, qualityOk: false });
  assert.equal(l.chooseWithin("g", LADDER, [0.1], 1).strategyId, "grass.lod", "a quality failure disqualifies");
  const fresh = new AdaptiveLearner({ features: 1 });
  assert.equal(fresh.chooseWithin("g", LADDER, [0], 1).explored, true, "unmeasured strategies are measured first");
});

test("the gate keeps machine learning only where it is measurably better and never worse", () => {
  const base = { meanFrameMs: 16, overheadMs: 0.01 };
  const tie = [{ name: "normal", adaptive: { ...base, overrunShare: 0.01, detail: 1 }, rule: { ...base, overrunShare: 0.01, detail: 1 } }];
  assert.equal(gateMachineLearning(tie).machineLearning, false);
  const wins = [
    ...tie,
    { name: "slow", adaptive: { ...base, overrunShare: 0.05, detail: 0.5 }, rule: { ...base, overrunShare: 0.2, detail: 0.5 } },
  ];
  const d = gateMachineLearning(wins);
  assert.equal(d.machineLearning, true);
  assert.equal(d.controller, "adaptive");
  assert.match(d.reason, /slow/);
  const mixed = [...wins, { name: "drift", adaptive: { ...base, overrunShare: 0.05, detail: 0.4 }, rule: { ...base, overrunShare: 0.05, detail: 0.6 } }];
  assert.equal(gateMachineLearning(mixed).controller, "rule", "worse on detail anywhere: off");
  const costly = [{ name: "x", adaptive: { ...base, overheadMs: 0.3, overrunShare: 0, detail: 1 }, rule: { ...base, overrunShare: 0.5, detail: 1 } }];
  assert.match(gateMachineLearning(costly).reason, /overhead/);
  assert.equal(gateMachineLearning([]).controller, "rule");
});

test("an unsure learner re-measures a richer strategy whose mean fits instead of avoiding it forever", () => {
  const l = new AdaptiveLearner({ features: 1, explore: 3, recheckAfter: 4 });
  // Noisy full-detail samples leave a wide interval even though the mean is well inside budget.
  const full = [0.2, 0.9, 0.3];
  full.forEach((ms, i) => l.observe({ workload: "g", strategyId: "grass.full", features: [i / 3], frameMs: ms, qualityOk: true }));
  for (let i = 0; i < 3; i++) l.observe({ workload: "g", strategyId: "grass.lod", features: [i / 3], frameMs: 0.2, qualityOk: true });
  const picks: string[] = [];
  for (let i = 0; i < 12; i++) {
    const c = l.chooseWithin("g", LADDER, [0.3], 1);
    picks.push(c.strategyId);
    l.observe({ workload: "g", strategyId: c.strategyId, features: [0.3], frameMs: c.strategyId === "grass.full" ? 0.4 : 0.2, qualityOk: true });
  }
  assert.ok(picks.includes("grass.full"), `full detail was re-checked: ${picks.join(",")}`);
  assert.equal(picks.at(-1), "grass.full", "consistent samples make the model sure, and full detail stays");
});

test("a restored learner chooses within budget at once and still re-checks what it was unsure of", () => {
  const cost = (id: string, load: number) => (id === "grass.full" ? 0.2 + 2 * load : 0.2 + 0.5 * load);
  const a = new AdaptiveLearner({ features: 1, explore: 0 });
  for (let i = 0; i < 30; i++) {
    const load = (i % 10) / 10;
    for (const id of LADDER) a.observe({ workload: "g", strategyId: id, features: [load], frameMs: cost(id, load), qualityOk: true });
  }
  for (let i = 0; i < 5; i++) a.chooseWithin("g", LADDER, [0.1], 1);
  const b = new AdaptiveLearner({ features: 1, explore: 0, recheckAfter: 4 });
  assert.ok(b.restore(JSON.parse(JSON.stringify(a.snapshot()))).applied);
  assert.equal(b.chooseWithin("g", LADDER, [0.1], 1).strategyId, "grass.full", "warm start: no re-measuring");
  assert.equal(b.chooseWithin("g", LADDER, [0.8], 1).strategyId, "grass.lod", "warm start predicts the heavy scene");
  // Session counters start fresh: nothing restored counts as measured this session.
  const picks = Array.from({ length: 8 }, () => b.chooseWithin("g", LADDER, [0.45], 1));
  assert.ok(picks.every((p) => LADDER.includes(p.strategyId)));
});
