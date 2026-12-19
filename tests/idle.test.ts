/** Idle-time preparation (slice 49, spec section 25.2). */
import assert from "node:assert/strict";
import test from "node:test";
import { IdlePreparation, placeAhead, type LikelyPlace } from "../packages/experience/src/idle.ts";
import { VoxelWorld } from "../packages/voxel/src/world.ts";

const camp: LikelyPlace = { id: "camp", x: 900, y: 0, z: 0, why: "The camp is marked on the map." };
function rig(options = {}) {
  const ready = new Map<number, number>(), calls: string[] = [];
  const idle = new IdlePreparation({ prepare: (id) => calls.push(`+${id}`), cancel: (id) => calls.push(`-${id}`), readiness: (x) => ready.get(x) ?? 0 }, { calmFrames: 5, checkEvery: 1, ...options });
  let t = 0;
  const run = (n: number, f: Partial<Parameters<IdlePreparation["step"]>[0]> = {}) => { for (let i = 0; i < n; i++) idle.step({ t: t++, headroomMs: 8, busy: null, places: [camp], ...f }); };
  return { idle, ready, calls, run };
}

test("it starts only after a calm stretch, finishes, and does not start again", () => {
  const { idle, ready, calls, run } = rig();
  run(4);
  assert.deepEqual(calls, []);
  run(1);
  assert.deepEqual(calls, ["+camp"]);
  run(20);
  ready.set(900, 1);
  run(20);
  assert.deepEqual(calls, ["+camp"], "a finished place is kept");
  assert.equal(idle.stats.finished, 1);
  assert.match(idle.log[0]!.reason, /camp.*8\.0 ms/);
});

test("a tight frame, or anything nearer the player, stops it at once and says why", () => {
  for (const [f, why] of [[{ headroomMs: 1 }, /1\.0 ms/], [{ busy: "The ground here is not finished." }, /not finished/]] as const) {
    const { idle, calls, run } = rig();
    run(8);
    run(1, f);
    assert.deepEqual(calls, ["+camp", "-camp"]);
    assert.match(idle.log.at(-1)!.reason, why);
    run(4);
    assert.equal(calls.length, 2, "not before it has been calm again");
    run(1);
    assert.equal(calls.at(-1), "+camp");
  }
});

test("places that stop being likely are dropped, only a few finished ones are kept, and it can be turned off", () => {
  const { idle, ready, calls, run } = rig();
  run(6);
  run(2, { places: [] });
  assert.deepEqual(calls, ["+camp", "-camp"]);
  ready.set(900, 1); ready.set(5, 0);
  run(8);
  const well = { ...camp, id: "well", x: 5 };
  ready.set(900, 0);
  run(8); ready.set(900, 1); run(2);
  run(8, { places: [well] }); ready.set(5, 1); run(2, { places: [well] });
  assert.equal(calls.at(-1), "-camp", "the older finished place is let go");
  idle.enabled = false;
  run(20, { places: [{ ...camp, x: 77 }] });
  assert.equal(calls.at(-1), "-camp");
  idle.reset();
  assert.equal(calls.at(-1), "-well");
});

test("only a moving traveler has a place ahead, and not further than the limit", () => {
  assert.equal(placeAhead(0, 1, 0, 0.5, 0), null);
  assert.deepEqual([placeAhead(10, 1, 0, 10, 0)!.x, placeAhead(0, 1, 0, 0, -300)!.z], [70, -400]);
});

test("what is built ahead is there on arrival, and the ground here never waits for it", () => {
  const world = new VoxelWorld({ spec: { seed: 7 }, levels: 3, cells: 16, radius: 1, now: () => 0 });
  const idle = new IdlePreparation({ prepare: (i, x, y, z) => world.prepare(i, x, y, z), cancel: (i) => world.cancelPrepare(i), readiness: (x, y, z) => world.readiness(x, y, z) }, { calmFrames: 2, checkEvery: 1 });
  const place = { ...camp, x: 200 };
  for (let i = 0; i < 30; i++) {
    world.update(0, 0, 0, { ms: 1 });
    const s = world.stats;
    idle.step({ t: i, headroomMs: 8, busy: s.ready < s.desired && !idle.preparing ? "building here" : null, places: [place] });
    assert.equal(world.readiness(0, 0, 0), 1);
  }
  assert.equal(idle.stats.finished, 1);
  assert.equal(world.readiness(200, 0, 0), 1);
  world.update(200, 0, 0, { ms: 1 });
  assert.equal(world.stats.ready, world.stats.desired, "nothing left to build on arrival");
});
