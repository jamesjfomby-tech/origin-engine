import assert from "node:assert/strict";
import test from "node:test";
import { Calibrator, defaultLevel, deviceClass, gpuTier, priorBody, startingProfile } from "../packages/experience/src/device.ts";
import { AttentionMap, ChangeMasker, perceptualScore } from "../packages/experience/src/perceptual.ts";
import { EventReadiness, MomentTracker, PreparationPacer } from "../packages/experience/src/moments.ts";
import { ThermalEstimator, ZoneMemory, gridZone, powerTarget } from "../packages/experience/src/zones.ts";
import { ZeroSettings } from "../packages/experience/src/governor.ts";
import { generateSigningKeys, signText } from "../packages/intelligence/src/signing.ts";
import { VoxelWorld } from "../packages/voxel/src/world.ts";
import { VoxelCollision, makeVoxelField } from "../packages/voxel/src/field.ts";

import { budgetMs } from "./support/timing.ts";
class MapStore {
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

test("device classes are coarse and never carry the GPU string", () => {
  assert.equal(gpuTier("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)"), "software");
  assert.equal(gpuTier("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)"), "high");
  assert.equal(gpuTier("Mali-G52"), "low");
  assert.equal(gpuTier(undefined), "mid");
  const laptop = deviceClass({ gpu: "Intel(R) Iris(R) Xe Graphics", cores: 8, memoryGB: 8, charging: true });
  assert.equal(laptop, "laptop-mid");
  assert.equal(deviceClass({ gpu: "Adreno (TM) 740", touch: true, screen: { width: 412, height: 915, dpr: 3 }, cores: 8, memoryGB: 8 }), "mobile-mid");
  assert.equal(deviceClass({ gpu: "NVIDIA GeForce RTX 3080", cores: 16, memoryGB: 32, charging: null }), "desktop-high");
  const classes = new Set<string>();
  for (const f of [{}, { touch: true, screen: { width: 400, height: 800, dpr: 2 } }, { touch: true }, { charging: false }])
    for (const g of ["SwiftShader", "Mali-400", "Intel Iris", "RTX 4090"])
      for (const cores of [2, 4, 8, 16]) classes.add(deviceClass({ ...f, gpu: g, cores, memoryGB: cores }));
  assert.ok(classes.size <= 16, `${classes.size} classes`);
  assert.ok([...classes].every((c) => /^[a-z]+-[a-z]+$/.test(c)));
});

test("the starting profile prefers own, then a verified opted-in prior, then defaults", async () => {
  const pub = await generateSigningKeys();
  const prior = { deviceClass: "laptop-mid", level: 1, version: 3 };
  const signed = { ...prior, signature: await signText(priorBody(prior), pub.privateKey) };
  assert.equal((await startingProfile("laptop-mid", 5, { own: 2 })).source, "own");
  const c = await startingProfile("laptop-mid", 5, { collective: { optIn: true, prior: signed, publisherKey: pub.publicKey } });
  assert.deepEqual([c.source, c.level], ["collective", 1]);
  const off = await startingProfile("laptop-mid", 5, { collective: { optIn: false, prior: signed, publisherKey: pub.publicKey } });
  assert.equal(off.source, "defaults");
  assert.match(off.reason, /not opted in/);
  const forged = await startingProfile("laptop-mid", 5, { collective: { optIn: true, prior: { ...signed, level: 0 }, publisherKey: pub.publicKey } });
  assert.equal(forged.source, "defaults");
  assert.match(forged.reason, /does not verify/);
  assert.equal((await startingProfile("laptop-mid", 5, { own: 9 })).source, "defaults", "an out-of-range save is not trusted");
  assert.equal(defaultLevel("software", 5), 4);
  assert.equal(defaultLevel("high", 5), 0);
});

test("hidden calibration warms each level up, then picks the richest level that fits", () => {
  // Level k costs 20 − 3k ms in the worst view; the target with headroom is 16.7 × 0.8 = 13.4.
  const calls: number[] = [];
  const views = [(l: number) => (calls.push(l), 20 - 3 * l), (l: number) => 18 - 3 * l];
  const cal = new Calibrator({ length: 5, start: 1, targetMs: 16.7, probes: views, frames: 3 });
  while (!cal.step()) {}
  const r = cal.result();
  assert.equal(r.level, 3, r.reason);
  assert.deepEqual(r.costs.slice(1, 4), [17, 14, 11]);
  // One unmeasured warm-up frame per level per view, then three measured.
  assert.equal(r.frames, 3 * 2 * 4);
  // A fast device walks richer from the start and stops at the top.
  const fast = new Calibrator({ length: 5, start: 2, targetMs: 16.7, probes: [() => 4] });
  while (!fast.step()) {}
  assert.equal(fast.result().level, 0);
  // Nothing fits: the lightest level, with the reason.
  const slow = new Calibrator({ length: 3, start: 0, targetMs: 16.7, probes: [() => 40] });
  while (!slow.step()) {}
  assert.equal(slow.result().level, 2);
  assert.match(slow.result().reason, /No level fit/);
});

test("the perceptual score puts consistency and completeness ahead of detail", () => {
  const smooth = perceptualScore({ p95: 16, p99: 17, targetMs: 16.7, coverage: 1, detail: 0.4 });
  const pretty = perceptualScore({ p95: 30, p99: 45, targetMs: 16.7, coverage: 1, detail: 1 });
  const holes = perceptualScore({ p95: 16, p99: 17, targetMs: 16.7, coverage: 0.9, detail: 1 });
  assert.ok(smooth > pretty, `${smooth.toFixed(1)} > ${pretty.toFixed(1)}`);
  assert.ok(smooth > holes, "missing ground costs more than lower detail");
});

test("changes wait for a masking moment, go one step at a time, and never flip quickly", () => {
  const m = new ChangeMasker(2, { minFlipMs: 10000, maxWaitMs: 1500 });
  m.propose(0, 0, "calm");
  assert.equal(m.frame({ t: 100, angularSpeed: 0.1 }), null, "no change while the camera is still");
  const a = m.frame({ t: 200, angularSpeed: 2 });
  assert.deepEqual([a?.from, a?.to, a?.maskedBy], [2, 1, "turn"]);
  assert.equal(m.frame({ t: 300, angularSpeed: 2 })?.to, 0, "second step on a later masked frame");
  // A reversal inside 10 s is refused even when masked.
  m.propose(1, 400, "overrun");
  assert.equal(m.frame({ t: 500, cut: true }), null);
  assert.equal(m.frame({ t: 10400, cut: true })?.to, 1, "allowed after the interval");
  // An urgent downgrade is not held hostage by a still camera.
  const u = new ChangeMasker(0, { maxWaitMs: 1500 });
  u.propose(1, 0, "overrun", true);
  assert.equal(u.frame({ t: 1000 }), null);
  assert.equal(u.frame({ t: 1600 })?.maskedBy, "urgent");
  // Loading screens take the whole change at once.
  const l = new ChangeMasker(4);
  l.propose(0, 0, "calibrated");
  assert.equal(l.frame({ t: 1, loading: true })?.to, 0);
  assert.equal(m.flipsWithin(10000), 0);
});

test("attention protects the player, targets and the screen centre over the periphery", () => {
  const a = new AttentionMap();
  a.targets = [{ x: 0, y: 0, z: 0, weight: 3, radius: 10 }];
  a.camera = { x: 0, y: 5, z: 0, fx: 0, fy: 0, fz: -1 };
  assert.equal(a.importance(2, 0, 2), 3);
  assert.ok(a.importance(0, 5, -100) > a.importance(100, 5, 0), "centre of screen beats the side");
  assert.ok(a.importance(0, 5, 100) < 1, "behind the camera is periphery");
});

test("moments are declared or inferred, without flicker, and set the priority profile", () => {
  const m = new MomentTracker();
  m.observe(0, { enemiesNear: 3 });
  assert.equal(m.current.moment, "exploration", "must hold before switching");
  m.observe(2000, { enemiesNear: 3 });
  assert.equal(m.current.moment, "combat");
  assert.ok(m.profile.latencyMs! <= 50);
  m.observe(2100, { uiOpen: true });
  assert.equal(m.current.moment, "menu", "menus apply at once");
  assert.equal(m.profile.capFps, 30);
  m.declare("cinematic", 3000, 5000);
  m.observe(3100, { enemiesNear: 10 });
  assert.equal(m.current.moment, "cinematic", "a declaration wins over inference");
  m.observe(8100, { enemiesNear: 10 });
  assert.equal(m.current.source, "inferred", "a timed declaration ends");
});

test("a teleport is prepared through every readiness phase before arrival", () => {
  const F = makeVoxelField({ seed: 7 });
  const w = new VoxelWorld({ spec: { seed: 7 }, levels: 3, radius: 2 });
  const col = new VoxelCollision(F);
  let reserved = 0;
  const gate = new EventReadiness({
    prepare: (e) => w.prepare(e.id, e.x, e.y, e.z),
    residency: (e) => w.readiness(e.x, e.y, e.z),
    groundAt: (e) => col.groundY(e.x, e.z),
    warmShaders: () => true,
    reserve: () => reserved++,
    release: (e) => (reserved--, w.cancelPrepare(e.id)),
  });
  const dest = { id: "tp", kind: "teleport", x: 700, y: F.height(700, 300) + 2, z: 300, at: 3000 };
  gate.schedule(dest, 0);
  let t = 0;
  while (!gate.canArrive("tp") && t < 60000) {
    w.update(0, 40, 0, { ms: 3 });
    gate.tick(t);
    t += 16;
  }
  assert.ok(gate.canArrive("tp"));
  assert.deepEqual(gate.log.map((l) => l.phase), ["scheduled", "residency", "collision", "shaders", "budget", "ready"]);
  assert.equal(reserved, 1);
  const arrived = gate.arrive("tp", t);
  assert.ok(arrived.ready && Math.abs(arrived.ground! - F.height(700, 300)) < 0.2);
  assert.equal(reserved, 0, "headroom released on arrival");
  w.update(dest.x, dest.y, dest.z, { ms: 0 });
  assert.equal(w.stats.missingNear, 0, "nothing missing on the first frame there");
});

test("a destination ready after its expected arrival says so, not a negative lead", () => {
  const gate = new EventReadiness({ prepare() {}, residency: () => 1, groundAt: () => 0 });
  gate.schedule({ id: "late", kind: "teleport", x: 0, y: 0, z: 0, at: 1000 }, 0);
  for (const t of [3000, 3016, 3032, 3048]) gate.tick(t);
  const ready = gate.log.find((l) => l.phase === "ready")!;
  assert.equal(ready.detail, "Ready 2048 ms after the expected arrival.");
});

test("the preparation pacer grows the build budget only as far as the deadline needs and the frame allows", () => {
  // A build that completes 0.0005 of the destination per budget ms: 2,000 budget ms in all.
  const run = (headroomMs: number, at: number) => {
    const pace = new PreparationPacer();
    let done = 0, t = 0, maxMs = 0;
    const budgets: number[] = [];
    while (done < 1 && t < 60000) {
      const ms = pace.budget({ t, at, progress: done, baseMs: 1.2, headroomMs, frameMs: 16.7 });
      budgets.push(ms);
      maxMs = Math.max(maxMs, ms);
      done = Math.min(1, done + ms * 0.0005);
      t += 16.7;
    }
    pace.budget({ t, at, progress: done, baseMs: 1.2, headroomMs, frameMs: 16.7 }); // the frame it is built
    return { t, maxMs, budgets, pace };
  };
  // At 1.2 ms a frame the build needs about 28 s.
  const slow = run(0, 3000);
  assert.ok(slow.t > 25000, `no headroom: the budget stays at 1.2 ms (${slow.t.toFixed(0)} ms)`);
  assert.equal(slow.maxMs, 1.2, "never past the usual budget without headroom");
  assert.equal(slow.pace.decisions.length, 0);

  // With 13 ms of spare frame time (4 ms kept back), up to 10.2 ms a frame is allowed.
  const fast = run(13, 15000);
  assert.ok(fast.t <= 15000, `a reachable deadline is met (${fast.t.toFixed(0)} ms)`);
  assert.ok(fast.maxMs <= 1.2 + 13 - 4 + 1e-9, "never past the headroom less the margin");
  assert.ok(fast.maxMs < 5, `only what the deadline needs (${fast.maxMs.toFixed(2)} ms)`);
  assert.match(fast.pace.decisions[0]!.reason, /Behind schedule/);

  const tight = run(13, 3000);
  assert.equal(tight.maxMs, 1.2 + 13 - 4, "an unreachable deadline gets the whole allowance");
  assert.ok(tight.t < slow.t / 4, `and still arrives far sooner (${tight.t.toFixed(0)} vs ${slow.t.toFixed(0)} ms)`);
  assert.match(tight.pace.decisions[0]!.reason, /held to 10.2 ms by the frame's headroom/);
  assert.match(tight.pace.decisions.at(-1)!.reason, /^Back to 1.2 ms: Destination built/);

  // An on-schedule build is left alone.
  const easy = run(13, 60000);
  assert.ok(easy.budgets.every((b) => b === 1.2));
});

test("a main-thread teleport build with a pacer is ready sooner on a real voxel world", () => {
  const F = makeVoxelField({ seed: 7 });
  const dest = { id: "tp", kind: "teleport", x: 700, y: F.height(700, 300) + 2, z: 300, at: 0 };
  // Budget spent counts as time: each frame is 16 ms, the build may use ms of it.
  const prepare = (pace: PreparationPacer | null, at: number) => {
    const w = new VoxelWorld({ spec: { seed: 7 }, levels: 3, radius: 2 });
    const e = { ...dest, at };
    w.prepare("tp", e.x, e.y, e.z);
    let frames = 0, spent = 0;
    while (w.readiness(e.x, e.y, e.z) < 1 && frames < 20000) {
      const ms = pace ? pace.budget({ t: frames * 16, at, progress: w.readiness(e.x, e.y, e.z), baseMs: 0.5, headroomMs: 12, frameMs: 16 }) : 0.5;
      w.update(0, 40, 0, { ms });
      spent += ms;
      frames++;
    }
    return { frames, spent };
  };
  const base = prepare(null, 0);
  const pace = new PreparationPacer();
  const paced = prepare(pace, Math.round((base.frames * 16) / 3));
  assert.ok(paced.frames < base.frames / 2, `paced build ready in ${paced.frames} frames vs ${base.frames}`);
  assert.ok(pace.peakMs <= 0.5 + 12 - 4 + 1e-9);
  assert.ok(pace.decisions.length >= 1);
});

test("zone memory is signed, bounded, refuses tampering, and sync is opt-in", async () => {
  const keys = await generateSigningKeys();
  const store = new MapStore();
  const z = new ZoneMemory("laptop-mid", 3);
  for (const name of ["a", "b", "c", "d"]) z.record(name, 2, 20);
  assert.equal(Object.keys(z.state.zones).length, 3, "bounded");
  assert.equal(z.get("a"), null, "least recently visited dropped first");
  await z.save(store, keys.privateKey);
  const again = new ZoneMemory("laptop-mid", 3);
  assert.ok((await again.load(store, keys.publicKey)).ok);
  assert.equal(again.arrivalLevel("d"), 2);
  const text = store.getItem("origin.zones.laptop-mid")!;
  store.setItem("origin.zones.laptop-mid", text.replace('"level":2', '"level":0'));
  const tampered = new ZoneMemory("laptop-mid", 3);
  assert.match((await tampered.load(store, keys.publicKey)).reason, /does not verify/);
  assert.equal(tampered.arrivalLevel("d"), null, "a refused save changes nothing");
  assert.match((await new ZoneMemory("mobile-low").load(store, keys.publicKey)).reason, /No zones/);
  assert.equal(await z.exportForSync(false, keys.privateKey), null, "no export without opt-in");
  const bundle = (await z.exportForSync(true, keys.privateKey))!;
  assert.deepEqual(Object.keys(bundle.state).sort(), ["clock", "deviceClass", "format", "version", "zones"], "performance data only");
  assert.match((await new ZoneMemory("laptop-mid").importFromSync(false, bundle, keys.publicKey)).reason, /not opted in/);
  await z.forget(store);
  assert.equal(store.getItem("origin.zones.laptop-mid"), null);
  assert.equal(gridZone(513, -1), "1,-1");
});

test("a throttling device is detected and held at a steady 30 FPS; battery prefers efficiency", () => {
  const th = new ThermalEstimator(0.25, 30000);
  for (let t = 0; t < 20000; t += 1000) th.observe(t, 2, 10);
  for (let t = 20000; t < 49000; t += 1000) th.observe(t, 2, 14);
  assert.ok(!th.warm, "not yet held long enough");
  th.observe(51000, 2, 14);
  assert.ok(th.warm);
  const base = { targetMs: 16.7, headroom: 0.8 };
  assert.equal(powerTarget(base, { charging: null, level: null }, true).targetMs, 33.3);
  assert.equal(powerTarget(base, { charging: false, level: 0.1 }, false).targetMs, 33.3);
  assert.equal(powerTarget(base, { charging: false, level: 0.8 }, false).headroom, 0.7);
  assert.equal(powerTarget(base, { charging: null, level: null }, false).targetMs, 16.7);
  th.observe(60000, 2, 10);
  assert.ok(th.warm, "one quick reading does not cool it");
  for (let t = 61000; t < 64000; t += 1000) th.observe(t, 2, 10);
  assert.ok(!th.warm, "cools when cost returns");
});

test("ZeroSettings steps down on overrun, up when calm, follows moments, and pre-adjusts for a remembered zone", () => {
  const zones = new ZoneMemory("laptop-mid");
  const g = new ZeroSettings({ length: 5, start: 1, zones, settleMs: 2000 });
  let t = 0;
  const run = (n: number, work: number, extra: Partial<Parameters<ZeroSettings["frame"]>[0]> = {}) => {
    for (let i = 0; i < n; i++) {
      t += 16.7;
      g.frame({ t, frameMs: work > 16.7 ? work : 16.7, workMs: work, angularSpeed: i % 30 === 0 ? 2 : 0, zone: "0,0", ...extra });
    }
  };
  run(120, 25);
  assert.ok(g.level > 1, `overrun stepped down to ${g.level}`);
  const low = g.level;
  run(2000, 3);
  assert.ok(g.level < low, "calm stepped back up");
  // Remembered: zone 1,0 is heavy (level 4). Before arrival the governor moves toward it.
  zones.record("1,0", 4, 30);
  const before = g.level;
  run(200, 3, { nextZone: { zone: "1,0", etaMs: 2000 } });
  assert.ok(g.level > before, `pre-adjusted from ${before} to ${g.level} before entering`);
  assert.ok(g.masker.log.every((r) => r.maskedBy !== "immediate"));
  assert.equal(g.masker.flipsWithin(10000), 0, "no quick reversals");
  // A combat moment biases lighter.
  const l0 = g.level;
  run(200, 3, { workload: { enemiesNear: 3 } });
  assert.ok(g.events.some((e) => e.kind === "moment" && e.detail.startsWith("combat")));
  assert.ok(g.level >= l0);
});

test("a zone's settled level is remembered for the next visit", () => {
  const zones = new ZoneMemory("desktop-high");
  const g = new ZeroSettings({ length: 4, start: 2, zones, settleMs: 1000 });
  for (let i = 0; i < 300; i++) g.frame({ t: i * 16.7, frameMs: 16.7, workMs: 9, zone: "5,5" });
  assert.equal(zones.arrivalLevel("5,5"), g.level);
});

test("heat is detected from fixed work slowing down, not from a heavier scene", async () => {
  const { referenceKernel } = await import("../packages/experience/src/zones.ts");
  const ms = referenceKernel();
  assert.ok(ms > 0 && ms < budgetMs(50)); // a real cost: scaled like every budget (spec 25.3)
  const g = new ZeroSettings({ length: 5, start: 2, thermal: new ThermalEstimator(0.25, 5000) });
  let t = 0;
  // The scene gets twice as heavy; the reference kernel stays at 0.2 ms: not warm.
  for (let i = 0; i < 1200; i++) g.frame({ t: (t += 16.7), frameMs: 16.7, workMs: i < 600 ? 6 : 12, zone: "a", referenceMs: i % 12 ? undefined : 0.2 });
  assert.ok(!g.thermal.warm);
  // The kernel slows by 60% and stays slow: warm, and the target becomes 30 FPS.
  for (let i = 0; i < 1200; i++) g.frame({ t: (t += 16.7), frameMs: 16.7, workMs: 6, zone: "a", referenceMs: i % 12 ? undefined : 0.32 });
  assert.ok(g.thermal.warm);
  g.frame({ t: (t += 16.7), frameMs: 16.7, workMs: 6, zone: "a" });
  assert.equal(g.target.targetMs, 33.3);
});

test("thermal estimate ignores timer-quantized noise but catches sustained slowdown with quiet readings mixed in", async () => {
  const { referenceRepeat, referenceKernel } = await import("../packages/experience/src/zones.ts");
  const repeat = referenceRepeat(1);
  assert.ok(repeat >= 1 && referenceKernel(repeat) >= 0.5);
  // A 1 ms kernel on a 0.1 ms timer reads 1.0-1.2 ms, with a pause (2-3x) now and then.
  // Several seeds, ten minutes each: never warm.
  for (const start of [3, 11, 97, 1234]) {
    const quiet = new ThermalEstimator(0.25, 8000);
    let seed = start;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let t = 0; t < 600000; t += 200) {
      const tick = 1 + Math.floor(rnd() * 3) * 0.1;
      quiet.observe(t, -1, rnd() < 0.08 ? tick * (2 + rnd()) : tick);
    }
    assert.ok(!quiet.warm, `timer noise and pauses are not heat (seed ${start})`);
  }
  // Sustained 1.6x slowdown with one fast reading in five: warm within hold + window.
  const hot = new ThermalEstimator(0.25, 8000);
  for (let t = 0; t < 10000; t += 200) hot.observe(t, -1, 1.0);
  let warmAt = -1;
  for (let i = 0, t = 10000; t < 30000; t += 200, i++) {
    hot.observe(t, -1, i % 5 === 4 ? 1.0 : 1.6);
    if (hot.warm && warmAt < 0) warmAt = t;
  }
  assert.ok(warmAt > 0 && warmAt - 10000 <= 8000 + 1000, `warm after ${warmAt - 10000} ms`);
});

test("ZeroSettings treats a game's own frame cap as on time, and still reacts when the cap is missed", () => {
  const play = (frameMs: number, frameLimitMs?: number) => {
    const g = new ZeroSettings({ length: 5, start: 0 });
    for (let i = 0; i < 900; i++) g.frame({ t: i * frameMs, frameMs, workMs: 6, frameLimitMs, zone: "a" });
    return g;
  };
  assert.equal(play(33.4, 1000 / 30).level, 0, "a steady 30 FPS cap keeps full detail");
  assert.ok(play(33.4).level > 0, "without a cap the same frames are slow");
  assert.ok(play(60, 1000 / 30).level > 0, "missing the cap lowers detail");
  assert.equal(play(8.3, 1000 / 120).target.targetMs, 16.7, "a faster cap does not tighten the target");
});

test("ZeroSettings keeps reacting after a change found no moment to hide in", () => {
  const still = (g: ZeroSettings, from: number, seconds: number, frameMs: number, workMs: number, angularSpeed = 0) => {
    let t = from;
    for (const end = from + seconds * 1000; t < end; t += frameMs) g.frame({ t, frameMs, workMs, angularSpeed, zone: "a" });
    return t;
  };
  // Just over budget with the camera still: the step is proposed, waits, and expires.
  const g = new ZeroSettings({ length: 5, start: 0 });
  let t = still(g, 0, 60, 16.7, 15);
  assert.equal(g.level, 0, "a small overrun never changes detail in plain view");
  t = still(g, t, 10, 45, 15);
  assert.ok(g.level > 0, "real slowness still lowers detail after the proposal expired");

  // Real slowness while a gentle proposal is still waiting makes it urgent.
  const w = new ZeroSettings({ length: 5, start: 0 });
  t = still(w, 0, 3, 16.7, 15);
  assert.equal(w.level, 0);
  still(w, t, 4, 45, 15);
  assert.ok(w.level > 0, "a waiting proposal becomes urgent");

  // Slowness while a richer step is waiting drops that step and goes lighter.
  const r = new ZeroSettings({ length: 5, start: 2 });
  t = still(r, 0, 3, 16.7, 4);
  assert.equal(r.level, 2);
  still(r, t, 8, 45, 15);
  assert.ok(r.level > 2, "a waiting richer step does not block a lighter one");

  // And an expired richer step is tried again once the player turns.
  const u = new ZeroSettings({ length: 5, start: 2 });
  t = still(u, 0, 60, 16.7, 4);
  assert.equal(u.level, 2);
  still(u, t, 60, 16.7, 4, 2);
  assert.ok(u.level < 2, "richer detail is still reached later");
});
