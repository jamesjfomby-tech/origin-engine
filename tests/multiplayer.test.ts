import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { SimTerrain, stepPlayer, type StepInput } from "../packages/networking/src/sim.ts";
import { ReliableChannel, decodeSnapshot, encodeSnapshot, toF32 } from "../packages/networking/src/protocol.ts";
import { RealmClient } from "../packages/networking/src/client.ts";
import { Realm, hashEdits } from "../packages/server/src/realm.ts";
import { FileStore } from "../packages/server/src/journal.ts";
import { MemoryStore } from "../packages/server/src/store.ts";
import { RealmServer } from "../packages/server/src/server.ts";
import { FaultProxy } from "../packages/server/src/faults.ts";

const SPEC = { seed: 7 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hello = (name: string, extra: Record<string, unknown> = {}) => ({ proto: 1, name, ...extra });

/** Join and return the id and session. */
function join(realm: Realm, name: string, now: number, spawn?: [number, number]) {
  const j = realm.join(hello(name, spawn ? { spawn } : {}) as never, now);
  assert.ok(!("refuse" in j));
  return j as { id: number; session: number };
}

const edit = (id: number, op: "remove" | "add", x: number, y: number, z: number, r = 1, base = 0) => ({ k: "edit" as const, id, op, x, y, z, r, base });

// ---------- protocol ----------

test("snapshots round-trip through the binary format; the reliable channel delivers once and in order", () => {
  const s = { tick: 9, lastInput: 41, ack: 3, ping: 1234.5, you: toF32({ x: 1.5, y: 30.25, z: -2, vx: 1, vy: -3, vz: 0, ground: true }), entities: [{ id: 5, x: 1, y: 2, z: 3, yaw: Math.PI, flags: 1 }] };
  const d = decodeSnapshot(encodeSnapshot(s))!;
  assert.deepEqual(d.you, s.you);
  assert.equal(d.entities[0]!.id, 5);
  assert.ok(Math.abs(d.entities[0]!.yaw - Math.PI) < 0.03);
  assert.equal(decodeSnapshot(new Uint8Array(10)), null, "a short buffer is refused");

  const ch = new ReliableChannel<string, string>(100);
  assert.deepEqual(ch.receive(2, "b"), [], "an early message waits for the gap");
  assert.deepEqual(ch.receive(1, "a"), ["a", "b"]);
  assert.deepEqual(ch.receive(1, "a"), [], "a duplicate is dropped");
  const r = ch.send("x", 0);
  assert.equal(ch.due(50).length, 0);
  assert.deepEqual(ch.due(100), [{ r, m: "x" }], "unacknowledged messages are resent");
  ch.onAck(r);
  assert.equal(ch.due(1000).length, 0);
});

// ---------- the realm owns movement ----------

test("the server owns movement: a client cannot move faster than the simulation or faster than real time", () => {
  const realm = new Realm({ spec: SPEC });
  const { id, session } = join(realm, "cheat", 0);
  const start = realm.player(id)!.state;
  // Inputs with a huge direction vector, and 40 inputs in one message flood.
  const flood: StepInput[] = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, mx: 50, mz: 0, jump: false, yaw: 0 }));
  realm.inputs(id, session, flood, 0, 0, 0);
  for (let t = 1; t <= 20; t++) realm.step(t * 50);
  const end = realm.player(id)!.state;
  const moved = Math.hypot(end.x - start.x, end.z - start.z);
  // 20 ticks (1 s) at most 4 inputs of catch-up burst: at most (20 + 4) steps at 6 m/s.
  assert.ok(moved <= 6 * 0.05 * 24 + 0.01, `moved ${moved.toFixed(2)} m in one second`);
  assert.ok(realm.player(id)!.lastInput <= 24, "inputs beyond real time are not applied yet");
});

test("the client's prediction is the server's simulation: replaying the same inputs gives the same state", () => {
  const t = new SimTerrain(SPEC);
  let a = toF32(t.spawnAt(40, 40));
  let b = { ...a };
  const realm = new Realm({ spec: SPEC, allowSpawnHint: true });
  const { id, session } = join(realm, "p", 0, [40, 40]);
  b = realm.player(id)!.state;
  assert.deepEqual(a, b);
  const inputs: StepInput[] = [];
  for (let i = 1; i <= 120; i++) inputs.push({ seq: i, mx: Math.cos(i / 9), mz: Math.sin(i / 13), jump: i % 30 === 0, yaw: 0 });
  for (const i of inputs) a = toF32(stepPlayer(a, i, t));
  for (let k = 0; k < 120; k += 4) {
    realm.inputs(id, session, inputs.slice(k, k + 4), 0, 0, k * 50);
    for (let s = 0; s < 4; s++) realm.step(k * 50 + s * 50);
  }
  assert.deepEqual(realm.player(id)!.state, a);
});

// ---------- interest ----------

test("interest: each client gets nearby players only, nearest first and capped, far ones less often", () => {
  const realm = new Realm({ spec: SPEC, allowSpawnHint: true, interestRadius: 96, visibleCap: 5, protectRadius: 0 });
  const me = join(realm, "me", 0, [500, 500]);
  const near: number[] = [];
  for (let i = 0; i < 8; i++) near.push(join(realm, `n${i}`, 0, [500 + 3 + i * 6, 500]).id);
  const far = join(realm, "far", 0, [900, 900]).id;
  const seen = new Map<number, number>();
  for (let t = 1; t <= 8; t++) {
    const out = realm.step(t * 50);
    const snap = decodeSnapshot(out.get(me.session)!.snapshot!)!;
    for (const e of snap.entities) seen.set(e.id, (seen.get(e.id) ?? 0) + 1);
  }
  assert.ok(!seen.has(far), "a player 560 m away is never sent");
  assert.equal(realm.visibleCount(me.id), 5, "capped at the 5 nearest");
  const nearest = near.slice(0, 4);
  assert.ok(nearest.every((id) => seen.has(id)), "the nearest players are in");
  assert.ok(!seen.has(near[7]!), "the farthest of the group is cut by the cap");
  // Within 24 m every tick; 24-64 m every 2nd tick.
  assert.equal(seen.get(near[0]!), 8);
  assert.equal(seen.get(near[4]!), 4, "a player 27 m away is sent at half rate");
});

// ---------- edits ----------

test("edit rules: protected spawn, reach, rate, building costs ore and never traps a player, conflicting overlaps", () => {
  const realm = new Realm({ spec: SPEC, allowSpawnHint: true, protectRadius: 8 });
  const a = join(realm, "a", 0, [60, 60]);
  const b = join(realm, "b", 0, [63, 60]);
  const sa = realm.player(a.id)!.state;
  // Read the results a client would get, and acknowledge them as a client does.
  const results = (out: ReturnType<Realm["step"]>, s: number) => {
    const rel = out.get(s)!.json.flatMap((m) => (m.t === "rel" ? [m] : []));
    const who = s === a.session ? a.id : b.id;
    if (rel.length) realm.ack(who, s, Math.max(...rel.map((m) => m.r)));
    return rel.flatMap((m) => (m.m.k === "result" ? [m.m] : []));
  };

  realm.reliable(a.id, a.session, 1, edit(1, "remove", 0, 20, 0), 0); // spawn area
  realm.reliable(a.id, a.session, 2, edit(2, "remove", sa.x + 30, sa.y, sa.z), 0); // out of reach
  realm.reliable(a.id, a.session, 3, edit(3, "add", sa.x + 2, sa.y + 1, sa.z), 0); // no ore yet
  let r = results(realm.step(50), a.session);
  assert.deepEqual(r.map((x) => x.reason), ["protected", "reach", "no ore"]);

  // Four digs pass, the fifth in the same second is over the rate.
  for (let i = 0; i < 5; i++) realm.reliable(a.id, a.session, 4 + i, edit(10 + i, "remove", sa.x + 1.5, sa.y - 0.5 - i * 0.3, sa.z + 2), 100);
  r = results(realm.step(100), a.session);
  assert.deepEqual(r.map((x) => x.ok), [true, true, true, true, false]);
  assert.equal(r[4]!.reason, "rate");
  assert.equal(realm.player(a.id)!.progress.digs, 4);
  assert.equal(realm.player(a.id)!.progress.quests["first-dig"], "done");

  // Building on top of player b is refused; next to nobody it is fine.
  const sb = realm.player(b.id)!.state;
  realm.reliable(a.id, a.session, 9, edit(20, "add", sb.x, sb.y + 1, sb.z), 2000);
  realm.reliable(a.id, a.session, 10, edit(21, "add", sa.x - 3, sa.y + 1, sa.z - 3), 2000);
  r = results(realm.step(2000), a.session);
  assert.deepEqual(r.map((x) => x.reason ?? "ok"), ["occupied", "ok"]);
  const built = r[1]!.seq!;

  // b digs where a just built without having seen it (base older): conflict. With the
  // build seen (base = its seq), the same dig is accepted. Two digs never conflict.
  realm.reliable(b.id, b.session, 1, edit(1, "remove", sa.x - 3, sa.y + 1.5, sa.z - 3, 1, built - 1), 3000);
  realm.reliable(b.id, b.session, 2, edit(2, "remove", sa.x - 3, sa.y + 1.5, sa.z - 3, 1, built), 3000);
  r = results(realm.step(3000), b.session);
  assert.deepEqual(r.map((x) => x.reason ?? "ok"), ["conflict", "ok"]);
  realm.reliable(b.id, b.session, 3, edit(3, "remove", sa.x + 1.5, sa.y - 0.6, sa.z + 2, 1, 0), 5000);
  r = results(realm.step(5000), b.session);
  assert.equal(r[0]!.ok, true, "overlapping digs commute, so a stale base does not matter");
});

test("committed edits reach only clients in the area, and a client arriving later gets the backlog in order", () => {
  const realm = new Realm({ spec: SPEC, allowSpawnHint: true, protectRadius: 0, interestRadius: 64 });
  const a = join(realm, "a", 0, [100, 100]);
  const far = join(realm, "far", 0, [700, 100]);
  const sa = realm.player(a.id)!.state;
  for (let i = 0; i < 3; i++) realm.reliable(a.id, a.session, i + 1, edit(i + 1, "remove", sa.x + 2, sa.y - i * 0.5, sa.z, 1), 0);
  const out = realm.step(50);
  const editsTo = (o: ReturnType<Realm["step"]>, s: number) => o.get(s)?.json.flatMap((m) => (m.t === "rel" && m.m.k === "edits" ? m.m.list : [])) ?? [];
  assert.equal(editsTo(out, a.session).length, 3);
  assert.equal(editsTo(out, far.session).length, 0, "a client 600 m away is not sent the edits");
  // The far player rejoins next to a: the backlog arrives with the first tick there.
  const near = join(realm, "late", 100, [104, 100]);
  const out2 = realm.step(100);
  assert.deepEqual(editsTo(out2, near.session).map((w) => w[0]), [1, 2, 3]);
});

// ---------- durability ----------

test("committed means durable: a crash loses nothing that was acknowledged, and a resent edit is not applied twice", () => {
  const store = new MemoryStore();
  let realm = new Realm({ spec: SPEC, store, allowSpawnHint: true, protectRadius: 0 });
  const first = realm.join(hello("a", { spawn: [80, 80] }) as never, 0) as { id: number; session: number; welcome: { token: string } };
  const a = { id: first.id };
  const token = first.welcome.token;
  const s1 = first;
  const sa = realm.player(a.id)!.state;
  realm.reliable(a.id, s1.session, 1, edit(7, "remove", sa.x + 2, sa.y, sa.z), 0);
  realm.step(50); // decided and committed: acknowledged
  realm.reliable(a.id, s1.session, 2, edit(8, "remove", sa.x + 2, sa.y - 1, sa.z), 60);
  store.crash(); // nothing appended after the last commit survives: edit 8 was never acknowledged
  const hash = realm.worldHash();

  realm = new Realm({ spec: SPEC, store, allowSpawnHint: true, protectRadius: 0 });
  assert.equal(realm.worldHash(), hash);
  const back = realm.join(hello("a", { token }) as never, 1000) as { id: number; session: number; welcome: { resumed: boolean } };
  assert.equal(back.id, a.id);
  assert.equal(back.welcome.resumed, true);
  assert.equal(realm.player(a.id)!.progress.digs, 1);
  // The client resends both: 7 gets its old answer, 8 is decided now; digs counts each once.
  realm.reliable(a.id, back.session, 1, edit(7, "remove", sa.x + 2, sa.y, sa.z), 1000);
  realm.reliable(a.id, back.session, 2, edit(8, "remove", sa.x + 2, sa.y - 1, sa.z), 1000);
  const out = realm.step(1050).get(back.session)!.json.flatMap((m) => (m.t === "rel" && m.m.k === "result" ? [m.m] : []));
  assert.deepEqual(out.map((r) => [r.id, r.ok]), [[7, true], [8, true]]);
  assert.equal(realm.player(a.id)!.progress.digs, 2);
  assert.equal(realm.counts.edits, 2);
});

test("the file journal survives a torn final line and compaction, and replays to the same realm", () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), "realm-"));
  try {
    let realm = new Realm({ spec: SPEC, store: new FileStore(dir), allowSpawnHint: true, protectRadius: 0, compactAfter: 6 });
    const a = join(realm, "a", 0, [80, 80]);
    const sa = realm.player(a.id)!.state;
    for (let i = 0; i < 8; i++) {
      realm.reliable(a.id, a.session, i + 1, edit(i + 1, "remove", sa.x + 2, sa.y - i * 0.4, sa.z), i * 400);
      realm.step(i * 400 + 50);
    }
    assert.ok(realm.store.stats.compactions >= 1, "the journal was compacted");
    const hash = realm.worldHash();
    const prog = realm.player(a.id)!.progress;
    realm.store.close();
    appendFileSync(pathJoin(dir, "journal.log"), '{"k":"edit","e":{"seq":99,'); // crash mid-write
    realm = new Realm({ spec: SPEC, store: new FileStore(dir) });
    assert.equal(realm.worldHash(), hash);
    assert.deepEqual(realm.player(a.id)!.progress, prog);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- over real sockets ----------

async function drive(clients: RealmClient[], ms: number, intent: (c: RealmClient, i: number) => { mx: number; mz: number; jump?: boolean } = () => ({ mx: 0, mz: 0 })) {
  // timing: real-io (real sockets and a real server run in real time; callers wait with until())
  const t0 = Date.now();
  let i = 0;
  let last = Date.now();
  while (Date.now() - t0 < ms) {
    await sleep(16);
    const now = Date.now();
    for (const c of clients) c.update(now - last, intent(c, i));
    last = now;
    i++;
  }
}

async function until(cond: () => boolean, ms: number, clients: RealmClient[] = []) {
  const t0 = Date.now(); // timing: deadline
  let last = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) return false;
    await sleep(20);
    const now = Date.now();
    for (const c of clients) c.update(now - last, { mx: 0, mz: 0 });
    last = now;
  }
  return true;
}

/** After players stop: does each client's predicted state equal the server's? */
function converged(server: RealmServer, clients: RealmClient[]): boolean {
  return clients.every((c) => {
    const s = server.realm.player(c.id)?.state;
    return !!s && !!c.state && Math.hypot(s.x - c.state.x, s.y - c.state.y, s.z - c.state.z) < 1e-6;
  });
}

async function scenario(faults: Parameters<FaultProxy["set"]>[0], opts: { seconds: number; spike?: [number, number] } = { seconds: 3 }) {
  const server = new RealmServer({ spec: SPEC, allowSpawnHint: true, protectRadius: 0 });
  const port = await server.listen();
  const proxy = new FaultProxy(`ws://127.0.0.1:${port}`, 42);
  const pport = await proxy.listen();
  proxy.set(faults);
  const clients = [0, 1, 2].map((i) => new RealmClient({ url: `ws://127.0.0.1:${pport}`, name: `c${i}`, spawn: [200 + i * 4, 200] }));
  clients.forEach((c) => c.connect());
  const ok = await until(() => clients.every((c) => c.status === "online"), 8000, clients);
  assert.ok(ok, "all clients joined over the faulty link");
  if (opts.spike) setTimeout(() => proxy.spike(opts.spike![0], opts.spike![1]), 500);
  let dug = 0;
  await drive(clients, opts.seconds * 1000, (c, i) => {
    if (i % 25 === 5 && c.state && dug < 9) {
      c.edit("remove", c.state.x + 1.5, c.state.y - 0.5, c.state.z + 1.5, 1);
      dug++;
    }
    return { mx: Math.cos(i / 20 + c.id), mz: Math.sin(i / 30 + c.id), jump: i % 50 === 0 };
  });
  // Players stop; within a few seconds every client agrees with the server on everything.
  const settled = await until(
    () =>
      converged(server, clients) &&
      clients.every((c) => c.tentativeEdits === 0 && hashEdits(c.terrain!.edits.all()) === server.realm.worldHash() && JSON.stringify(c.progress) === JSON.stringify(server.realm.player(c.id)!.progress)),
    10000,
    clients,
  );
  const report = {
    settled,
    why: settled ? null : clients.map((c) => ({ converged: converged(server, [c]), pending: c.pendingInputs, tentative: c.tentativeEdits, hashOk: hashEdits(c.terrain!.edits.all()) === server.realm.worldHash(), clientEdits: c.terrain!.edits.size, serverEdits: server.realm.counts.edits, progOk: JSON.stringify(c.progress) === JSON.stringify(server.realm.player(c.id)!.progress), status: c.status, client: c.state, server: server.realm.player(c.id)!.state })),
    corrections: clients.map((c) => c.stats.corrections),
    maxCorrection: Math.max(...clients.map((c) => c.stats.maxCorrection)),
    committed: server.realm.stats.editsCommitted,
    rejected: server.realm.stats.editsRejected,
    resent: clients.reduce((a, c) => a + c.stats.resent, 0),
    proxy: { ...proxy.counters },
    reconnects: clients.reduce((a, c) => a + c.stats.reconnects, 0),
  };
  clients.forEach((c) => c.close());
  await proxy.close();
  await server.close();
  return report;
}

test("clean link: prediction never needs a correction, and every client ends with the server's world", async () => {
  const r = await scenario({ loss: 0, latencyMs: 0, jitterMs: 0 });
  assert.ok(r.settled, JSON.stringify(r));
  assert.ok(r.committed >= 6, `${r.committed} digs committed`);
  assert.equal(r.maxCorrection, 0, `corrections ${JSON.stringify(r.corrections)}`);
});

test("datagram loss (10%) with 60±40 ms latency and reordering: no message is relied on, everything converges", async () => {
  const r = await scenario({ loss: 0.1, latencyMs: 60, jitterMs: 40, model: "datagram" }, { seconds: 4 });
  assert.ok(r.settled, JSON.stringify(r));
  assert.ok(r.proxy.dropped > 20, `the proxy dropped ${r.proxy.dropped} messages`);
  assert.ok(r.committed >= 6);
});

test("stream loss (TCP stalls, 5%) and a 1.5 s latency spike: no disconnect, everything converges", async () => {
  const r = await scenario({ loss: 0.05, latencyMs: 40, jitterMs: 10, model: "stream", rtoMs: 200 }, { seconds: 4, spike: [1500, 1000] });
  assert.ok(r.settled, JSON.stringify(r));
  assert.equal(r.reconnects, 0);
  assert.ok(r.proxy.stalled > 5);
});

test("a dropped connection reconnects as the same player; a dig made while offline is applied exactly once", async () => {
  const server = new RealmServer({ spec: SPEC, allowSpawnHint: true, protectRadius: 0 });
  const port = await server.listen();
  const proxy = new FaultProxy(`ws://127.0.0.1:${port}`);
  const pport = await proxy.listen();
  const c = new RealmClient({ url: `ws://127.0.0.1:${pport}`, name: "c", spawn: [300, 300] });
  c.connect();
  assert.ok(await until(() => c.status === "online", 5000, [c]));
  const id = c.id;
  await drive([c], 500, () => ({ mx: 1, mz: 0 }));
  c.edit("remove", c.state!.x + 1.5, c.state!.y - 0.5, c.state!.z, 1);
  assert.ok(await until(() => c.progress.digs === 1, 3000, [c]));
  proxy.cutAll();
  await sleep(30);
  // Offline: the dig shows at once (tentative) and is sent when the link is back.
  c.edit("remove", c.state!.x + 1.5, c.state!.y - 1.5, c.state!.z, 1);
  assert.equal(c.tentativeEdits, 1);
  assert.ok(await until(() => c.status === "online" && c.stats.reconnects === 1, 6000, [c]), "reconnected");
  assert.equal(c.id, id, "same player");
  assert.ok(await until(() => c.progress.digs === 2 && c.tentativeEdits === 0, 4000, [c]));
  await drive([c], 300);
  assert.equal(server.realm.player(id)!.progress.digs, 2, "the offline dig counted once");
  assert.equal(server.realm.counts.records, 1, "no second player was created");
  c.close();
  await proxy.close();
  await server.close();
});

test("the server crashes and restarts from its journal: players resume with all committed progress", async () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), "realm-"));
  try {
    let server = new RealmServer({ spec: SPEC, store: new FileStore(dir), allowSpawnHint: true, protectRadius: 0 });
    const port = await server.listen();
    const clients = [0, 1].map((i) => new RealmClient({ url: `ws://127.0.0.1:${port}`, name: `c${i}`, spawn: [400 + i * 3, 400] }));
    clients.forEach((c) => c.connect());
    assert.ok(await until(() => clients.every((c) => c.status === "online"), 5000, clients));
    for (const c of clients) c.edit("remove", c.state!.x + 1.5, c.state!.y - 0.5, c.state!.z, 1);
    assert.ok(await until(() => clients.every((c) => c.progress.digs === 1), 3000, clients));
    const committed = clients.map((c) => JSON.stringify(c.progress));
    const hash = server.realm.worldHash();
    const epoch = server.realm.epoch;
    await server.kill();

    server = new RealmServer({ spec: SPEC, store: new FileStore(dir), allowSpawnHint: true, protectRadius: 0, port });
    await server.listen();
    assert.equal(server.realm.worldHash(), hash, "the world came back from the journal");
    assert.ok(await until(() => clients.every((c) => c.status === "online" && c.epoch !== epoch), 8000, clients), "clients found the new server");
    assert.deepEqual(clients.map((c) => JSON.stringify(c.progress)), committed, "committed progression is intact");
    assert.equal(server.realm.stats.resumedAfterRestart, 2);
    await drive(clients, 400, () => ({ mx: 1, mz: 0 }));
    assert.ok(await until(() => converged(server, clients), 3000, clients), "movement continues after the restart");
    clients.forEach((c) => c.close());
    await server.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a player standing still stays exactly still (ground detection does not depend on the starting height)", () => {
  const t = new SimTerrain(SPEC);
  for (const [x, z] of [[10, 10], [200, 197], [-50, 80]] as const) {
    let s = toF32(t.spawnAt(x, z));
    for (let i = 0; i < 5; i++) s = toF32(stepPlayer(s, { seq: i, mx: 0, mz: 0, jump: false, yaw: 0 }, t));
    const settled = s;
    for (let i = 0; i < 20; i++) {
      s = toF32(stepPlayer(s, { seq: i, mx: 0, mz: 0, jump: false, yaw: 0 }, t));
      assert.deepEqual(s, settled);
    }
  }
});

test("the in-page realm runs the same host and protocol: clients converge over a lossy simulated link and survive a cut", async () => {
  const { LocalRealm } = await import("../packages/server/src/local.ts");
  const local = new LocalRealm({ spec: SPEC, allowSpawnHint: true, protectRadius: 0 }, 9);
  local.link = { latencyMs: 40, jitterMs: 30, loss: 0.05 };
  local.start();
  const clients = [0, 1].map((i) => new RealmClient({ url: "local", name: `l${i}`, spawn: [600 + i * 3, 600], socket: local.socket }));
  clients.forEach((c) => c.connect());
  assert.ok(await until(() => clients.every((c) => c.status === "online"), 5000, clients));
  await drive(clients, 1200, (c, i) => {
    if (i === 10) c.edit("remove", c.state!.x + 1.5, c.state!.y - 0.5, c.state!.z, 1);
    return { mx: Math.cos(i / 15 + c.id), mz: Math.sin(i / 15) };
  });
  local.cut();
  assert.ok(await until(() => clients.every((c) => c.status === "online" && c.stats.reconnects === 1), 6000, clients), "both reconnected");
  const ok = await until(
    () => clients.every((c) => hashEdits(c.terrain!.edits.all()) === local.realm.worldHash() && c.tentativeEdits === 0) && clients.every((c) => {
      const s = local.realm.player(c.id)!.state;
      return Math.hypot(s.x - c.state!.x, s.y - c.state!.y, s.z - c.state!.z) < 1e-6;
    }),
    6000,
    clients,
  );
  assert.ok(ok, "converged after the cut");
  assert.equal(local.realm.counts.records, 2);
  assert.ok(clients.every((c) => c.players().length === 1), "each sees the other");
  clients.forEach((c) => c.close());
  local.stop();
});

test("the in-page realm keeps time when the page starves its timers: pump() delivers and ticks from the frame loop", async () => {
  const { LocalRealm } = await import("../packages/server/src/local.ts");
  const local = new LocalRealm({ spec: SPEC, allowSpawnHint: true, protectRadius: 0 }, 3);
  local.link = { latencyMs: 30, jitterMs: 10, loss: 0 };
  // Virtual time (spec section 25.3): the realm, its link and the clients share one clock that
  // moves 33 ms a frame, so the result is the same on a slow runner as on a fast machine.
  let vt = 1000;
  local.clock = () => vt;
  local.wall = () => vt;
  local.start();
  const clients = [0, 1, 2].map((i) => new RealmClient({ url: "local", name: `p${i}`, spawn: [700 + i * 4, 700], socket: local.socket, now: () => vt }));
  clients.forEach((c) => c.connect());
  // A page busy rendering: 33 ms frames that never yield, so no timer can fire. Only pump() runs the realm.
  const frames = 120;
  const t0 = vt;
  for (let f = 0; f < frames; f++) {
    vt += 33;
    local.pump();
    clients.forEach((c, i) => c.update(33, { mx: Math.cos(f / 20 + i), mz: Math.sin(f / 20) }));
    local.pump();
  }
  const seconds = (vt - t0) / 1000;
  assert.ok(clients.every((c) => c.status === "online"), "joined without a timer firing");
  const expected = seconds * 20;
  assert.ok(Math.abs(local.counters.ticks - expected) <= 3, `ticks ${local.counters.ticks}, expected ${expected.toFixed(1)}`);
  assert.equal(local.counters.skippedTicks, 0);
  // The server keeps up with every client: few inputs in flight, no correction.
  for (const c of clients) {
    assert.ok(c.pendingInputs <= 6, `pending ${c.pendingInputs}`);
    assert.equal(c.stats.corrections, 0);
    // A round trip is the link both ways plus at most a tick and a frame of waiting.
    const rtt = [...c.stats.rtt].sort((a, b) => a - b);
    assert.ok(rtt.length > 20 && rtt[rtt.length >> 1]! < 60 + 20 + 50 + 66, `RTT median ${rtt[rtt.length >> 1]}`);
  }
  clients.forEach((c) => c.close());
  vt += 100;
  local.pump();
  local.stop();
});

test("a reliable message that overtakes its welcome is not consumed: the server resends it and the session's channel stays in step", async () => {
  const { RealmHost } = await import("../packages/server/src/host.ts");
  const host = new RealmHost({ spec: SPEC, allowSpawnHint: true, protectRadius: 0 });
  let now = 1000;
  const inbox: (string | Uint8Array)[] = [];
  let conn: ReturnType<typeof host.open> | null = null;
  const sock = {
    binaryType: "",
    readyState: 0,
    send: (d: string) => host.message(conn!, d, d.length, now),
    close: () => {},
    onopen: null as ((e: unknown) => void) | null,
    onmessage: null as ((e: { data: unknown }) => void) | null,
    onclose: null,
    onerror: null,
  };
  const client = new RealmClient({ url: "test", spawn: [820, 820], socket: () => sock, now: () => now, reconnect: false });
  client.connect();
  conn = host.open({ sendText: (t) => inbox.push(t), sendBinary: (b) => inbox.push(b), close: () => {} }, now);
  sock.readyState = 1;
  sock.onopen!({});
  assert.equal(inbox.length, 1, "the welcome is waiting");
  const welcome = inbox.shift()!;
  now += 50;
  host.tick(now);
  const firstTick = inbox.splice(0);
  assert.ok(firstTick.some((m) => typeof m === "string" && JSON.parse(m).t === "rel"), "the session's first reliable message is out");
  // The link reorders: the first tick's messages arrive before the welcome.
  for (const m of firstTick) sock.onmessage!({ data: m });
  sock.onmessage!({ data: welcome });
  assert.equal(client.status, "online");
  // From here the link is in order. A dig must come back committed, with its progress.
  const flush = () => {
    for (const m of inbox.splice(0)) sock.onmessage!({ data: typeof m === "string" ? m : m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength) });
  };
  let dug = false;
  for (let i = 0; i < 40; i++) {
    now += 50;
    client.update(50, { mx: 0, mz: 0 });
    if (!dug && client.state) {
      client.edit("remove", client.state.x + 2, client.state.y - 0.5, client.state.z, 1);
      dug = true;
    }
    host.tick(now);
    flush();
  }
  assert.equal(client.stats.editsCommitted, 1, "the result arrived");
  assert.equal(client.tentativeEdits, 0);
  assert.equal(client.terrain!.edits.all().length, 1, "the committed edit is in the client's world");
  assert.equal(client.progress.digs, 1, "progression arrived");
});
