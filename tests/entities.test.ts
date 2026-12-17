import assert from "node:assert/strict";
import test from "node:test";
import { EntityService, EntityWorld, entityIndex } from "../packages/entities/src/world.ts";

import { budgetMs } from "./support/timing.ts";
interface Pos { x: number; y: number }
interface Vel { x: number; y: number }

function setup(o: ConstructorParameters<typeof EntityWorld>[0] = {}) {
  const w = new EntityWorld(o);
  const isVec = (v: any) => (v && Number.isFinite(v.x) && Number.isFinite(v.y) ? null : "not a finite vector");
  const Pos = w.component<Pos>("pos", { create: () => ({ x: 0, y: 0 }), validate: isVec });
  const Vel = w.component<Vel>("vel", { create: () => ({ x: 0, y: 0 }), validate: isVec });
  const Sleep = w.component<true>("sleep", { create: () => true, validate: (v) => (v === true ? null : "must be true") });
  const Mesh = w.component<{ slot: number }>("mesh", { create: () => ({ slot: -1 }), saved: false });
  return { w, Pos, Vel, Sleep, Mesh };
}

test("spawn, get, add, remove, destroy, and stale handles never reach a reused slot", () => {
  const { w, Pos, Vel } = setup();
  const a = w.spawn([Pos, { x: 1, y: 2 }]);
  assert.deepEqual(w.get(a, Pos), { x: 1, y: 2 });
  assert.equal(w.has(a, Vel), false);
  w.add(a, Vel, { x: 3, y: 0 });
  assert.equal(w.has(a, Vel), true);
  w.remove(a, Vel);
  assert.equal(w.has(a, Vel), false);
  assert.equal(w.size, 1);
  assert.equal(w.destroy(a), true);
  assert.equal(w.destroy(a), false, "twice is a no-op");
  const b = w.spawn([Pos, { x: 9, y: 9 }]);
  assert.equal(entityIndex(b), entityIndex(a), "the slot is reused");
  assert.notEqual(b, a);
  assert.equal(w.get(a, Pos), undefined, "the old handle does not see the new entity");
  w.add(a, Vel); // ignored
  assert.equal(w.has(b, Vel), false);
});

test("queries match all, exclude none, and walk the smallest set", () => {
  const { w, Pos, Vel, Sleep } = setup();
  const moving = [w.spawn([Pos], [Vel]), w.spawn([Pos], [Vel])];
  w.spawn([Pos]);
  const asleep = w.spawn([Pos], [Vel], [Sleep]);
  for (let i = 0; i < 100; i++) w.spawn([Pos]);
  assert.deepEqual(w.query([Pos, Vel]).sort(), [...moving, asleep].sort());
  assert.deepEqual(w.query([Pos, Vel], [Sleep]).sort(), moving.sort());
  let visited = 0;
  w.each([Pos, Vel], (_e, p: Pos, v: Vel) => { visited++; assert.ok(p && v); });
  assert.equal(visited, 3);
  assert.throws(() => w.each([], () => {}), /at least one component/);
});

test("changes made while iterating are applied after the system, never during", () => {
  const { w, Pos, Vel } = setup();
  for (let i = 0; i < 10; i++) w.spawn([Pos, { x: i, y: 0 }], [Vel]);
  let seen = 0;
  w.addSystem({
    name: "split", stage: "fixed",
    run(world) {
      world.each([Pos, Vel], (e, p: Pos) => {
        seen++;
        if (p.x % 2 === 0) world.destroy(e);
        else world.spawn([Pos, { x: p.x + 100, y: 0 }], [Vel]);
        world.remove(e, Vel);
      });
    },
  });
  w.step(1 / 30);
  assert.equal(seen, 10, "every entity visited once, none skipped by a swap");
  assert.equal(w.size, 10, "5 destroyed, 5 spawned");
  assert.equal(w.query([Pos, Vel]).length, 5, "only the new ones still move");
});

test("fixed step: logic runs at a set rate whatever the frame rate, and long frames are capped", () => {
  const { w } = setup({ fixedStep: 0.1, maxStepsPerFrame: 3 });
  let runs = 0, frames = 0;
  w.addSystem({ name: "logic", stage: "fixed", run: () => { runs++; } });
  w.addSystem({ name: "draw", stage: "frame", run: () => { frames++; } });
  for (let i = 0; i < 10; i++) w.step(0.05);
  assert.equal(runs, 5);
  assert.equal(frames, 10);
  w.step(2); // a two-second hitch
  assert.equal(runs, 8, "at most three steps in one frame");
  assert.ok(Math.abs(w.droppedTime - 1.7) < 1e-9, `dropped ${w.droppedTime}`);
  w.step(NaN); w.step(-1);
  assert.equal(runs, 8, "bad time is ignored");
});

test("systems run in order, and events reach later systems and the frame stage", () => {
  const { w } = setup();
  const log: string[] = [];
  w.addSystem({ name: "b", stage: "fixed", order: 2, run: (world) => { log.push(`b saw ${world.read("hit").length}`); } });
  w.addSystem({ name: "a", stage: "fixed", order: 1, run: (world) => { world.emit("hit", 1); log.push("a"); } });
  w.addSystem({ name: "sound", stage: "frame", run: (world) => { log.push(`sound heard ${world.read("hit").length}`); } });
  w.step(2 / 30 + 1e-9);
  assert.deepEqual(log, ["a", "b saw 1", "a", "b saw 1", "sound heard 2"]);
  log.length = 0;
  w.step(0);
  assert.deepEqual(log, ["sound heard 0"], "events last one frame");
  assert.throws(() => w.addSystem({ name: "a", stage: "fixed", run: () => {} }), /already added/);
});

test("the same seed and inputs give the same world; save and load continue identically", () => {
  function run(steps: number, seed: number, from?: unknown) {
    const { w, Pos, Vel } = setup({ seed });
    w.addSystem({ name: "wander", stage: "fixed", run(world) {
      world.each([Pos, Vel], (_e, p: Pos, v: Vel) => { v.x += world.random() - 0.5; v.y += world.random() - 0.5; p.x += v.x; p.y += v.y; });
      if (world.random() < 0.2) world.spawn([Pos], [Vel]);
    } });
    if (from) assert.equal(w.restore(from).ok, true);
    else for (let i = 0; i < 20; i++) w.spawn([Pos, { x: i, y: 0 }], [Vel]);
    for (let i = 0; i < steps; i++) w.step(1 / 30);
    return w;
  }
  const a = run(200, 7), b = run(200, 7);
  assert.deepEqual(a.snapshot(), b.snapshot(), "deterministic");
  assert.notDeepEqual(run(200, 8).snapshot(), a.snapshot());
  // Save at 100 steps, load, run 100 more: the same as 200 straight.
  const half = run(100, 7).snapshot();
  const resumed = run(100, 7, JSON.parse(JSON.stringify(half)));
  assert.deepEqual(resumed.snapshot(), a.snapshot());
});

test("snapshot leaves out unsaved components; restore refuses bad entities with reasons", () => {
  const { w, Pos, Vel, Mesh } = setup();
  const a = w.spawn([Pos, { x: 1, y: 1 }], [Mesh]);
  w.spawn([Mesh]); // presentation only: not saved at all
  const snap = w.snapshot();
  assert.equal(snap.entities.length, 1);
  assert.deepEqual(Object.keys(snap.entities[0]!.c), ["pos"]);
  snap.entities.push(
    { id: 5, c: { pos: { x: "far", y: 0 } } },
    { id: 6, c: { teleporter: {} } },
    { id: 7, c: { vel: { x: 1, y: 2 } } },
    { id: 7 + (1 << 20), c: { vel: { x: 0, y: 0 } } }, // same slot as 7
  );
  const { w: w2, Pos: P2, Vel: V2 } = setup();
  const r = w2.restore(snap);
  assert.equal(r.ok, false);
  assert.equal(r.loaded, 2);
  assert.deepEqual(r.refused.map((x) => x.reason), ["pos: not a finite vector", 'unknown component "teleporter"', "two entities in one slot"]);
  assert.deepEqual(w2.get(a, P2), { x: 1, y: 1 }, "handles survive a save");
  assert.deepEqual(w2.get(7, V2), { x: 1, y: 2 });
  // New entities after a restore never collide with restored ones.
  const fresh = w2.spawn([P2]);
  assert.ok(fresh !== a && fresh !== 7);
  assert.equal(w2.size, 3);
  // Not a snapshot at all: the world is left alone.
  const bad = w2.restore({ hello: 1 });
  assert.equal(bad.ok, false);
  assert.equal(w2.size, 3);
});

test("a throwing system is isolated, stopped after repeated failures, and restartable", async () => {
  const { w, Pos } = setup({ maxFailures: 2 });
  w.spawn([Pos]);
  let ok = 0, fail = true;
  w.addSystem({ name: "flaky", stage: "frame", run: () => { if (fail) throw new Error("boom"); } });
  w.addSystem({ name: "steady", stage: "frame", run: () => { ok++; } });
  const svc = new EntityService(w);
  svc.update({ delta: 0 } as any);
  assert.equal(ok, 1, "the other system still ran");
  assert.equal(svc.getHealth().status, "degraded");
  svc.update({ delta: 0 } as any);
  const flaky = w.systemStats.find((s) => s.name === "flaky")!;
  assert.match(flaky.stopped!, /2 failures in a row: boom/);
  assert.equal(svc.getHealth().status, "degraded", "an optional system stopping degrades");
  svc.update({ delta: 0 } as any);
  assert.equal(flaky.runs, 2, "a stopped system no longer runs");
  fail = false;
  assert.equal(w.restart("flaky"), true);
  svc.update({ delta: 0 } as any);
  assert.equal(flaky.failuresInRow, 0);
  assert.equal(svc.getHealth().status, "healthy");
});

test("an essential (logic) system that stops fails the service: it is never silently skipped", () => {
  const { w } = setup({ maxFailures: 1 });
  w.addSystem({ name: "rules", stage: "fixed", run: () => { throw new Error("bad rule"); } });
  const svc = new EntityService(w);
  svc.update({ delta: 1 / 30 } as any);
  const h = svc.getHealth();
  assert.equal(h.status, "failed");
  assert.match(h.message!, /rules/);
});

test("deferred changes from a failing system still apply, so the world stays consistent", () => {
  const { w, Pos } = setup();
  const e = w.spawn([Pos]);
  w.addSystem({ name: "half", stage: "fixed", run: (world) => { world.each([Pos], (x) => { world.destroy(x); }); throw new Error("after destroying"); } });
  w.step(1 / 30);
  assert.equal(w.isAlive(e), false);
  assert.equal(w.query([Pos]).length, 0);
});

test("optional frame systems are thinned when the frame is over budget; essential ones never", () => {
  let t = 0;
  const { w } = setup({ frameBudgetMs: 1, now: () => t });
  let drew = 0, sparkles = 0;
  w.addSystem({ name: "draw", stage: "frame", essential: true, run: () => { drew++; t += 2; } });
  w.addSystem({ name: "sparkles", stage: "frame", run: () => { sparkles++; t += 0.1; } });
  for (let i = 0; i < 5; i++) w.step(1 / 60);
  assert.equal(drew, 5);
  assert.equal(sparkles, 0);
  const s = w.systemStats.find((x) => x.name === "sparkles")!;
  assert.equal(s.thinned, 5);
  assert.match(w.thinLog.at(-1)!.reason, /used 2.00 ms of 1 ms/);
});

test("10,000 entities: a moving query and a fixed step stay inside a frame budget", () => {
  const { w, Pos, Vel, Sleep } = setup();
  for (let i = 0; i < 10000; i++) {
    const e = w.spawn([Pos, { x: i, y: 0 }], [Vel, { x: 1, y: 0.5 }]);
    if (i % 4 === 0) w.add(e, Sleep, true);
  }
  w.addSystem({ name: "move", stage: "fixed", run: (world, dt) => { world.each([Pos, Vel], (_e, p: Pos, v: Vel) => { p.x += v.x * dt; p.y += v.y * dt; }, [Sleep]); } });
  let best = Infinity;
  // timing: budget
  for (let i = 0; i < 20; i++) { const t0 = performance.now(); w.step(1 / 30); best = Math.min(best, performance.now() - t0); }
  assert.ok(best < budgetMs(4), `${best.toFixed(2)} ms for 7,500 moving entities (budget ${budgetMs(4).toFixed(1)})`);
  // Save and load all 10,000: best of three, since parallel test files only add time.
  let roundTrip = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now(); // timing: budget
    const snap = JSON.stringify(w.snapshot());
    const { w: w2 } = setup();
    const r = w2.restore(JSON.parse(snap));
    roundTrip = Math.min(roundTrip, performance.now() - t0);
    assert.equal(r.loaded, 10000);
  }
  assert.ok(roundTrip < budgetMs(200), `${roundTrip.toFixed(1)} ms to save and load 10,000 (budget ${budgetMs(200).toFixed(0)})`);
});
