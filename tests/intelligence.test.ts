import assert from "node:assert/strict";
import test from "node:test";
import { AdaptiveLearner } from "../packages/intelligence/src/adaptive.ts";
import { LocalLearner } from "../packages/intelligence/src/index.ts";
import {
  acceptPolicySecure,
  generateSigningKeys,
  signPolicySecure,
  signProfile,
  verifyProfile,
} from "../packages/intelligence/src/signing.ts";

// A deterministic noise source so the suite is repeatable.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Two strategies whose costs cross as the scene gets busier.
const cost = (id: string, load: number) => (id === "veg.full" ? 1.5 + 9 * load : 4.5 + 1.2 * load);

test("adaptive learner beats the averaging learner and both static choices when load varies", () => {
  const rand = rng(7);
  const adaptive = new AdaptiveLearner({ features: 1 });
  const local = new LocalLearner();
  local.enabled = true;
  const ids = ["veg.full", "veg.lod"];
  let adaptiveTotal = 0;
  let localTotal = 0;
  let fullTotal = 0;
  let lodTotal = 0;
  let localPick = ids[0]!;
  for (let t = 0; t < 2000; t++) {
    const load = 0.5 + 0.48 * Math.sin(t / 60); // calm meadows and crowded fights
    const noise = () => (rand() - 0.5) * 0.4;
    const choice = adaptive.choose("walk", ids, [load]);
    const ms = cost(choice.strategyId, load) + noise();
    adaptive.observe({ workload: "walk", strategyId: choice.strategyId, features: [load], frameMs: ms, qualityOk: true });
    if (t >= 200) adaptiveTotal += ms;
    // Averaging learner: explore round-robin until it has 3 each, then follow recommend().
    const rec = local.recommend("walk", ids);
    localPick = rec ?? ids[t % 2]!;
    const lms = cost(localPick, load) + noise();
    local.observe({ workload: "walk", strategyId: localPick, frameMs: lms, qualityOk: true });
    if (t >= 200) {
      localTotal += lms;
      fullTotal += cost("veg.full", load);
      lodTotal += cost("veg.lod", load);
    }
  }
  const best = Math.min(localTotal, fullTotal, lodTotal);
  console.log(
    `mean ms — adaptive ${(adaptiveTotal / 1800).toFixed(2)}, averaging ${(localTotal / 1800).toFixed(2)}, ` +
      `always full ${(fullTotal / 1800).toFixed(2)}, always lod ${(lodTotal / 1800).toFixed(2)}`,
  );
  assert.ok(adaptiveTotal < best * 0.92, `adaptive ${adaptiveTotal} vs best other ${best}`);
});

test("adaptive learner notices drift and switches", () => {
  const rand = rng(11);
  const learner = new AdaptiveLearner({ features: 1 });
  const ids = ["terrain.tiles", "terrain.clipmap"];
  const base = (id: string) => (id === "terrain.tiles" ? 2 : 4);
  let switchedAt = -1;
  for (let t = 0; t < 900; t++) {
    const throttled = t >= 400; // the device heats up and tiles get expensive
    const c = learner.choose("mounted", ids, [0.5]);
    const ms = base(c.strategyId) * (throttled && c.strategyId === "terrain.tiles" ? 3 : 1) + (rand() - 0.5) * 0.2;
    learner.observe({ workload: "mounted", strategyId: c.strategyId, features: [0.5], frameMs: ms, qualityOk: true });
    if (t < 400 && t > 50) assert.equal(c.strategyId, "terrain.tiles");
    if (throttled && switchedAt < 0 && c.strategyId === "terrain.clipmap") {
      // Must stay switched.
      let stays = 0;
      for (let k = 0; k < 20; k++) {
        const again = learner.choose("mounted", ids, [0.5]);
        if (again.strategyId === "terrain.clipmap") stays++;
        const m2 = base(again.strategyId) * (again.strategyId === "terrain.tiles" ? 3 : 1);
        learner.observe({ workload: "mounted", strategyId: again.strategyId, features: [0.5], frameMs: m2, qualityOk: true });
      }
      if (stays >= 18) switchedAt = t;
    }
  }
  assert.ok(switchedAt > 0 && switchedAt < 460, `switched at ${switchedAt}`);
  assert.ok(learner.events.some((e) => e.kind === "drift"));
});

test("quality failures disqualify, pins win, and the frame limit refuses a regression", () => {
  const learner = new AdaptiveLearner({ features: 1, limitMs: 16.7 });
  learner.observe({ workload: "walk", strategyId: "veg.cull-near", features: [0.2], frameMs: 0.5, qualityOk: false });
  for (let i = 0; i < 5; i++) {
    learner.observe({ workload: "walk", strategyId: "veg.lod", features: [0.2], frameMs: 3, qualityOk: true });
    learner.observe({ workload: "walk", strategyId: "veg.full", features: [0.2], frameMs: 4, qualityOk: true });
  }
  const c = learner.choose("walk", ["veg.cull-near", "veg.lod", "veg.full"], [0.2]);
  assert.notEqual(c.strategyId, "veg.cull-near");
  assert.equal(c.strategyId, "veg.lod");
  learner.pin("walk", "veg.full");
  assert.equal(learner.choose("walk", ["veg.lod", "veg.full"], [0.2]).strategyId, "veg.full");
  learner.pin("walk", null);
  const heavy = new AdaptiveLearner({ features: 1, limitMs: 16.7, explore: 0 });
  for (let i = 0; i < 6; i++) {
    heavy.observe({ workload: "crowd", strategyId: "ai.full", features: [1], frameMs: 30, qualityOk: true });
    heavy.observe({ workload: "crowd", strategyId: "ai.tiered", features: [1], frameMs: 12, qualityOk: true });
  }
  assert.equal(heavy.choose("crowd", ["ai.full", "ai.tiered"], [1], "ai.tiered").strategyId, "ai.tiered");
});

test("Ed25519 signatures accept genuine policies and profiles and refuse forgeries", async () => {
  const keys = await generateSigningKeys();
  const other = await generateSigningKeys();
  const policy = await signPolicySecure("0.5.0", "terrain.tiles", keys.privateKey);
  assert.equal((await acceptPolicySecure(policy, keys.publicKey, true)).applied, true);
  assert.equal((await acceptPolicySecure(policy, keys.publicKey, false)).applied, false);
  assert.equal((await acceptPolicySecure({ ...policy, strategyId: "veg.cull-near" }, keys.publicKey, true)).applied, false);
  assert.equal((await acceptPolicySecure(policy, other.publicKey, true)).applied, false);
  const records = [{ workload: "walk", strategyId: "veg.lod", frameMs: 3.2, qualityOk: true }];
  const profile = await signProfile("desktop", records, keys.privateKey);
  assert.equal((await verifyProfile(profile, keys.publicKey, "desktop")).ok, true);
  assert.equal((await verifyProfile(profile, keys.publicKey, "mobile")).ok, false);
  const forged = { ...profile, records: [{ ...records[0]!, frameMs: 0.1 }] };
  assert.equal((await verifyProfile(forged, keys.publicKey, "desktop")).ok, false);
});
