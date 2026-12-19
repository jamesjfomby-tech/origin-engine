import assert from "node:assert/strict";
import test from "node:test";
import { SaveService, SaveStore, checksum, type SaveBackend, type SaveSchema } from "../packages/experience/src/save.ts";

import { budgetMs } from "./support/timing.ts";
/** An in-memory store that can be told to fail, or to cut a write short like a crash would. */
function memory() {
  const m = new Map<string, string>();
  const ctl = { failWrites: false, failReads: false, truncateNext: 0, writes: 0, quota: Infinity };
  const backend: SaveBackend & { m: Map<string, string> } = {
    m,
    getItem: (k) => { if (ctl.failReads) throw new Error("read error"); return m.get(k) ?? null; },
    setItem: (k, v) => {
      ctl.writes++;
      if (ctl.failWrites) throw new Error("QuotaExceededError");
      if (v.length > ctl.quota) throw new Error("QuotaExceededError");
      if (ctl.truncateNext) { m.set(k, v.slice(0, ctl.truncateNext)); ctl.truncateNext = 0; throw new Error("crashed mid-write"); }
      m.set(k, v);
    },
    removeItem: (k) => { m.delete(k); },
  };
  return { backend, ctl };
}

interface V3 { name: string; edits: { x: number; op: "add" | "remove" }[]; look: number }

/** Version 1 had `player` and digs as numbers; 2 renamed player to name; 3 made edits objects and added look. */
const schema: SaveSchema<V3> = {
  id: "world",
  version: 3,
  defaults: () => ({ name: "new", edits: [], look: 1 }),
  validate: (d: any) => {
    if (!d || typeof d.name !== "string") return "name is missing";
    if (!Array.isArray(d.edits) || !d.edits.every((e: any) => typeof e?.x === "number" && (e.op === "add" || e.op === "remove"))) return "edits are malformed";
    if (!(d.look > 0)) return "look speed is out of range";
    return null;
  },
  migrate: {
    1: (d) => ({ name: d.player, digs: d.digs }),
    2: (d) => ({ name: d.name, edits: d.digs.map((x: number) => ({ x, op: "remove" })), look: 1 }),
  },
};

function envelope(version: number, data: unknown, seq = 1, id = "world") {
  return JSON.stringify({ format: "origin-save", schema: id, version, seq, savedAt: 1, check: checksum(JSON.stringify(data)), data });
}

test("save then load round-trips, and a fresh store reads it", async () => {
  const { backend } = memory();
  const a = new SaveStore(schema, backend);
  const first = await a.load();
  assert.equal(first.source, "defaults");
  assert.equal(first.reason, "No save yet.");
  const r = await a.save({ name: "Ada", edits: [{ x: 1, op: "add" }], look: 1.4 });
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.bytes > 0);
  const b = new SaveStore(schema, backend);
  const l = await b.load();
  assert.equal(l.source, "save");
  assert.deepEqual(l.data, { name: "Ada", edits: [{ x: 1, op: "add" }], look: 1.4 });
});

test("old saves are migrated one version at a time, without touching the stored copy", async () => {
  const { backend } = memory();
  const v1 = envelope(1, { player: "Bo", digs: [3, 4] });
  backend.m.set("origin.save.world.auto.a", v1);
  const s = new SaveStore(schema, backend);
  const l = await s.load();
  assert.equal(l.ok, true);
  assert.equal(l.migrated, true);
  assert.equal(l.fromVersion, 1);
  assert.deepEqual(l.data, { name: "Bo", edits: [{ x: 3, op: "remove" }, { x: 4, op: "remove" }], look: 1 });
  assert.equal(backend.m.get("origin.save.world.auto.a"), v1, "loading never rewrites the save");
  // Saving writes the new version into the other generation; the old one stays as a backup.
  await s.save(l.data);
  assert.equal(backend.m.get("origin.save.world.auto.a"), v1);
  assert.equal(JSON.parse(backend.m.get("origin.save.world.auto.b")!).version, 3);
});

test("a schema without every migration step is refused up front", () => {
  assert.throws(() => new SaveStore({ ...schema, migrate: { 1: (d: any) => d } }, memory().backend), /no migration from version 2 to 3/);
});

test("saves alternate between two generations, so the last good save always survives", async () => {
  const { backend, ctl } = memory();
  const s = new SaveStore(schema, backend);
  await s.save({ name: "one", edits: [], look: 1 });
  await s.save({ name: "two", edits: [], look: 1 });
  assert.equal(JSON.parse(backend.m.get("origin.save.world.auto.a")!).data.name, "one");
  assert.equal(JSON.parse(backend.m.get("origin.save.world.auto.b")!).data.name, "two");
  // A crash cuts the third write short: it lands on "one"'s generation, never on "two".
  ctl.truncateNext = 40;
  const r = await s.save({ name: "three", edits: [], look: 1 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /last save is kept/);
  const l = await new SaveStore(schema, backend).load();
  assert.equal(l.data.name, "two", "the newest intact save loads");
  assert.equal(l.source, "backup");
  assert.match(l.problems.join(" "), /damaged/);
  // And the next save replaces the damaged generation, not the good one.
  const s2 = new SaveStore(schema, backend);
  await s2.load();
  await s2.save({ name: "four", edits: [], look: 1 });
  assert.equal(JSON.parse(backend.m.get("origin.save.world.auto.b")!).data.name, "two");
  assert.equal(JSON.parse(backend.m.get("origin.save.world.auto.a")!).data.name, "four");
  assert.equal((await new SaveStore(schema, backend).load()).data.name, "four");
});

test("corrupt, foreign, malformed and invalid saves fall back with a reason", async () => {
  const cases: [string, string, RegExp][] = [
    ["not json", "{oops", /not readable JSON/],
    ["bit flip", envelope(3, { name: "x", edits: [], look: 1 }).replace('"name":"x"', '"name":"y"'), /checksum/],
    ["foreign", envelope(3, { name: "x", edits: [], look: 1 }, 1, "other-game"), /belongs to "other-game"/],
    ["not ours", JSON.stringify({ hello: 1 }), /not in a format/],
    ["invalid", envelope(3, { name: "x", edits: [{ x: "no", op: "add" }], look: 1 }), /edits are malformed/],
    ["bad migration", envelope(2, { name: "x", digs: "not a list" }), /from version 2 to 3 failed/],
  ];
  for (const [label, raw, why] of cases) {
    const { backend } = memory();
    backend.m.set("origin.save.world.auto.a", raw);
    const l = await new SaveStore(schema, backend).load();
    assert.equal(l.source, "defaults", label);
    assert.equal(l.ok, false, label);
    assert.deepEqual(l.data, schema.defaults(), label);
    assert.match(l.reason, why, label);
  }
});

test("a save the game cannot use yet is copied aside before it is overwritten", async () => {
  const { backend } = memory();
  const unusable = envelope(2, { name: "x", digs: "not a list" }, 5);
  backend.m.set("origin.save.world.auto.a", unusable);
  const s = new SaveStore(schema, backend);
  await s.load();
  await s.save({ name: "fresh", edits: [], look: 1 }); // goes to b: a stays
  assert.equal(backend.m.get("origin.save.world.auto.a"), unusable);
  await s.save({ name: "fresh2", edits: [], look: 1 }); // now overwrites a: copied aside first
  assert.equal(backend.m.get("origin.save.world.auto.a.kept"), unusable);
  assert.equal(JSON.parse(backend.m.get("origin.save.world.auto.a")!).seq, 7, "sequence numbers keep rising past the unusable save");
});

test("a save from a newer game is never overwritten unless forced", async () => {
  const { backend } = memory();
  const future = envelope(9, { anything: true });
  backend.m.set("origin.save.world.auto.a", future);
  const s = new SaveStore(schema, backend);
  const l = await s.load();
  assert.equal(l.source, "defaults");
  assert.match(l.reason, /newer version/);
  const r = await s.save({ name: "old game", edits: [], look: 1 });
  assert.equal(r.ok, false);
  assert.equal(backend.m.get("origin.save.world.auto.a"), future);
  assert.equal(backend.m.has("origin.save.world.auto.b"), false);
  const forced = await s.save({ name: "old game", edits: [], look: 1 }, "auto", { force: true });
  assert.equal(forced.ok, true);
  assert.equal(backend.m.get("origin.save.world.auto.a"), future, "even forced, it writes the other generation");
});

test("invalid or oversized data is refused and nothing is written or cut", async () => {
  const { backend, ctl } = memory();
  const s = new SaveStore(schema, backend, { maxBytes: 300 });
  const bad = await s.save({ name: "x", edits: [{ x: 1, op: "melt" as any }], look: 1 });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /edits are malformed/);
  const big = await s.save({ name: "x", edits: Array.from({ length: 50 }, (_, i) => ({ x: i, op: "add" as const })), look: 1 });
  assert.equal(big.ok, false);
  assert.match(big.reason, /over the 300-byte limit/);
  assert.equal(ctl.writes, 0);
  assert.equal(s.stats.failedSaves, 2);
});

test("storage that refuses writes or reads never throws into the game", async () => {
  const { backend, ctl } = memory();
  const s = new SaveStore(schema, backend);
  await s.save({ name: "kept", edits: [], look: 1 });
  ctl.failWrites = true;
  const r = await s.save({ name: "lost?", edits: [], look: 1 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /storage refused.*last save is kept/);
  ctl.failWrites = false;
  assert.equal((await new SaveStore(schema, backend).load()).data.name, "kept");
  ctl.failReads = true;
  const l = await new SaveStore(schema, backend).load();
  assert.equal(l.source, "defaults");
  assert.match(l.reason, /could not be read/);
});

test("slots are separate, and remove clears both generations", async () => {
  const { backend } = memory();
  const s = new SaveStore(schema, backend);
  await s.save({ name: "auto", edits: [], look: 1 });
  await s.save({ name: "one", edits: [], look: 1 }, "slot-1");
  assert.equal((await s.load("slot-1")).data.name, "one");
  assert.equal((await s.load()).data.name, "auto");
  assert.equal(await s.remove("slot-1"), true);
  assert.equal((await s.load("slot-1")).reason, "No save yet.");
});

test("async storage (IndexedDB-like) works the same", async () => {
  const m = new Map<string, string>();
  const backend: SaveBackend = {
    getItem: async (k) => { await new Promise((r) => setTimeout(r, 1)); return m.get(k) ?? null; },
    setItem: async (k, v) => { await new Promise((r) => setTimeout(r, 1)); m.set(k, v); },
  };
  const s = new SaveStore(schema, backend);
  await s.save({ name: "async", edits: [], look: 2 });
  assert.equal((await new SaveStore(schema, backend).load()).data.look, 2);
});

test("SaveService autosaves when dirty, at most once per interval, and retries after a failure", async () => {
  let t = 0;
  const { backend, ctl } = memory();
  const state = { name: "s", edits: [] as V3["edits"], look: 1 };
  const svc = new SaveService(new SaveStore(schema, backend), () => state, { intervalMs: 1000, clock: () => t });
  await svc.initialize();
  assert.equal(svc.getHealth().status, "healthy");
  svc.update();
  assert.equal(ctl.writes, 0, "nothing changed, nothing written");
  state.edits.push({ x: 1, op: "add" }); svc.markDirty();
  svc.update(); await svc.saveNow().catch(() => null); // first write
  const after = ctl.writes;
  state.edits.push({ x: 2, op: "add" }); svc.markDirty();
  t = 500; svc.update();
  assert.equal(ctl.writes, after, "not within the interval");
  ctl.failWrites = true;
  t = 1600; svc.update(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(svc.getHealth().status, "degraded");
  assert.equal(svc.dirty, true, "a failed save stays dirty");
  ctl.failWrites = false;
  t = 2700; svc.update(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(svc.dirty, false);
  assert.equal(svc.getHealth().status, "healthy");
  assert.equal((await new SaveStore(schema, backend).load()).data.edits.length, 2);
});

test("SaveService flush saves pending changes; a snapshot that throws is reported, not thrown", async () => {
  const { backend } = memory();
  let broken = false;
  const svc = new SaveService(new SaveStore(schema, backend), () => { if (broken) throw new Error("no world"); return { name: "f", edits: [], look: 1 }; });
  await svc.initialize();
  assert.equal(await svc.flush(), null, "nothing to flush");
  svc.markDirty();
  assert.equal((await svc.flush())!.ok, true);
  broken = true; svc.markDirty();
  const r = await svc.saveNow();
  assert.equal(r.ok, false);
  assert.match(r.reason, /could not be read/);
  assert.equal(svc.dirty, true);
});

test("a damaged save on start makes the service report degraded with the reason", async () => {
  const { backend } = memory();
  backend.m.set("origin.save.world.auto.a", "{oops");
  const svc = new SaveService(new SaveStore(schema, backend), () => schema.defaults());
  await svc.initialize();
  assert.equal(svc.getHealth().status, "degraded");
  assert.match(svc.getHealth().message!, /starts fresh/);
});

test("saving 2,000 edits stays well inside a frame", async () => {
  const { backend } = memory();
  const s = new SaveStore(schema, backend);
  const data = { name: "big", edits: Array.from({ length: 2000 }, (_, i) => ({ x: i * 1.5, op: (i % 2 ? "add" : "remove") as "add" | "remove" })), look: 1 };
  let best = Infinity;
  // timing: budget
  for (let i = 0; i < 5; i++) { const t0 = performance.now(); await s.save(data); best = Math.min(best, performance.now() - t0); }
  assert.ok(best < budgetMs(8), `${best.toFixed(2)} ms (budget ${budgetMs(8).toFixed(1)})`);
  let load = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now(); // timing: budget
    const l = await new SaveStore(schema, backend).load();
    load = Math.min(load, performance.now() - t0);
    assert.equal(l.data.edits.length, 2000);
  }
  assert.ok(load < budgetMs(16), `load ${load.toFixed(2)} ms (budget ${budgetMs(16).toFixed(1)})`);
});

test("save and load time counts the store's own work, not waiting for storage", async () => {
  const m = new Map<string, string>();
  const slow: SaveBackend = {
    getItem: async (k) => { await new Promise((r) => setTimeout(r, 30)); return m.get(k) ?? null; },
    setItem: async (k, v) => { await new Promise((r) => setTimeout(r, 30)); m.set(k, v); },
  };
  const s = new SaveStore(schema, slow);
  const t0 = performance.now(); // timing: lower-bound (the waits must have happened; slower only adds)
  const r = await s.save({ name: "slow", edits: [], look: 1 });
  assert.ok(performance.now() - t0 >= 60, "the waits happened");
  assert.ok(r.ms < budgetMs(20), `counted ${r.ms.toFixed(2)} ms`);
  await s.load();
  assert.ok(s.stats.lastLoadMs < budgetMs(20), `load counted ${s.stats.lastLoadMs.toFixed(2)} ms`);
});
