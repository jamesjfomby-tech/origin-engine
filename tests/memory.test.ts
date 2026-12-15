import assert from "node:assert/strict";
import test from "node:test";
import { AdaptiveLearner } from "../packages/intelligence/src/adaptive.ts";
import { LearnerMemory, zoneWorkload, type KeyValueStore } from "../packages/intelligence/src/memory.ts";
import { generateSigningKeys } from "../packages/intelligence/src/signing.ts";

class MapStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

const ids = ["veg.full", "veg.lod"];
const cost = (id: string, load: number) => (id === "veg.full" ? 1.5 + 9 * load : 4.5 + 1.2 * load);

function train(learner: AdaptiveLearner, workload: string, steps: number, costFn = cost) {
  for (let t = 0; t < steps; t++) {
    const load = 0.5 + 0.48 * Math.sin(t / 30);
    const c = learner.choose(workload, ids, [load]);
    learner.observe({ workload, strategyId: c.strategyId, features: [load], frameMs: costFn(c.strategyId, load), qualityOk: true });
  }
}

test("a restarted learner picks the right strategy at once instead of re-measuring", async () => {
  const keys = await generateSigningKeys();
  const store = new MapStore();
  const memory = new LearnerMemory(store, keys);
  const first = new AdaptiveLearner({ features: 1 });
  train(first, "walk", 400);
  first.observe({ workload: "walk", strategyId: "veg.cull-near", features: [0.5], frameMs: 0.4, qualityOk: false });
  await memory.save(first, "desktop");

  const second = new AdaptiveLearner({ features: 1 });
  const loaded = await memory.load(second, "desktop");
  assert.equal(loaded.applied, true, loaded.reason);
  for (const load of [0.1, 0.9]) {
    const c = second.choose("walk", ids, [load]);
    assert.notEqual(c.reason.startsWith("Measuring"), true);
    const best = cost("veg.full", load) < cost("veg.lod", load) ? "veg.full" : "veg.lod";
    assert.equal(c.strategyId, best, `load ${load}`);
  }
  // Quality bans are remembered too.
  assert.equal(second.isBanned("walk", "veg.cull-near"), true);
  // A fresh learner, by contrast, has to measure first.
  assert.ok(new AdaptiveLearner({ features: 1 }).choose("walk", ids, [0.5]).reason.startsWith("Measuring"));
});

test("remembered knowledge is corrected when the device has changed", async () => {
  const keys = await generateSigningKeys();
  const memory = new LearnerMemory(new MapStore(), keys);
  const first = new AdaptiveLearner({ features: 1 });
  train(first, "walk", 400);
  await memory.save(first, "desktop");
  const second = new AdaptiveLearner({ features: 1 });
  await memory.load(second, "desktop");
  // Now full grass costs three times as much (a new driver, a hotter device).
  const changed = (id: string, load: number) => (id === "veg.full" ? 3 : 1) * cost(id, load);
  let lateFull = 0;
  for (let t = 0; t < 300; t++) {
    const load = 0.2;
    const c = second.choose("walk", ids, [load]);
    second.observe({ workload: "walk", strategyId: c.strategyId, features: [load], frameMs: changed(c.strategyId, load), qualityOk: true });
    if (t >= 150 && c.strategyId === "veg.full") lateFull++;
  }
  assert.ok(lateFull < 10, `still choosing the now-slower strategy ${lateFull} times`);
});

test("tampered, foreign, corrupted or missing memory is refused and play starts fresh", async () => {
  const keys = await generateSigningKeys();
  const store = new MapStore();
  const memory = new LearnerMemory(store, keys);
  const learner = new AdaptiveLearner({ features: 1 });
  train(learner, "walk", 100);
  await memory.save(learner, "desktop");

  // Missing
  assert.equal((await memory.load(new AdaptiveLearner({ features: 1 }), "mobile")).applied, false);
  // Tampered weights
  const saved = JSON.parse(store.getItem("origin.learner.desktop")!);
  saved.state.models[0].w[0] = -100;
  store.setItem("origin.learner.desktop", JSON.stringify(saved));
  const tampered = await memory.load(new AdaptiveLearner({ features: 1 }), "desktop");
  assert.equal(tampered.applied, false);
  assert.match(tampered.reason, /does not verify/);
  // Signed by another device
  const other = new LearnerMemory(store, await generateSigningKeys());
  await other.save(learner, "desktop");
  assert.equal((await memory.load(new AdaptiveLearner({ features: 1 }), "desktop")).applied, false);
  // Corrupted text
  store.setItem("origin.learner.desktop", "{not json");
  const corrupted = await memory.load(new AdaptiveLearner({ features: 1 }), "desktop");
  assert.equal(corrupted.applied, false);
  assert.match(corrupted.reason, /corrupted/);
  // Wrong feature count
  await memory.save(learner, "desktop");
  const mismatch = await memory.load(new AdaptiveLearner({ features: 3 }), "desktop");
  assert.equal(mismatch.applied, false);
  // Forget
  await memory.forget("desktop");
  assert.equal((await memory.load(new AdaptiveLearner({ features: 1 }), "desktop")).applied, false);
});

test("zones are learned and remembered separately on the same device", async () => {
  const keys = await generateSigningKeys();
  const memory = new LearnerMemory(new MapStore(), keys);
  const learner = new AdaptiveLearner({ features: 1, explore: 0 });
  const city = zoneWorkload("capital", "walk");
  const meadow = zoneWorkload("meadow", "walk");
  // In the city full grass is cheap (little grass); in the meadow it is expensive.
  train(learner, city, 200, (id) => (id === "veg.full" ? 1 : 3));
  train(learner, meadow, 200, (id) => (id === "veg.full" ? 6 : 2));
  await memory.save(learner, "laptop");
  const next = new AdaptiveLearner({ features: 1, explore: 0 });
  await memory.load(next, "laptop");
  assert.equal(next.choose(city, ids, [0.5]).strategyId, "veg.full");
  assert.equal(next.choose(meadow, ids, [0.5]).strategyId, "veg.lod");
});
