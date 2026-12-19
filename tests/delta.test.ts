/**
 * Snapshot deltas (slice 49, spec section 25.2): less to send, and after any loss or
 * reordering the client still shows exactly what the server has.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ClientView, DeltaReader, EntityHistory, POSITION_STEPS } from "../packages/networking/src/delta.ts";
import { DELTA_KIND, HEADER_BYTES, ENTITY_BYTES, SNAPSHOT_KIND, decodeSnapshot } from "../packages/networking/src/protocol.ts";
import { RealmClient } from "../packages/networking/src/client.ts";
import { Realm } from "../packages/server/src/realm.ts";

function random(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

interface Mover { id: number; x: number; y: number; z: number; yaw: number; flags: number; period: number }
const q = (v: number) => Math.round(v * POSITION_STEPS) / POSITION_STEPS + 0; // no −0

/** Server and client over a link that loses, delays and reorders both ways. Checks every snapshot applied. */
function run(opts: { seed: number; ticks: number; loss: number; delay: number; move: (m: Mover, t: number, r: () => number) => void; n?: number }) {
  const r = random(opts.seed), h = new EntityHistory(), view = new ClientView(), reader = new DeltaReader();
  const movers: Mover[] = Array.from({ length: opts.n ?? 12 }, (_, i) => ({ id: i * 37 + 1, x: r() * 900 - 450, y: r() * 40, z: r() * 900 - 450, yaw: r() * 6, flags: 0, period: [1, 2, 4][i % 3]! }));
  const truth = new Map<number, Map<number, Mover>>();
  const down: { at: number; tick: number; n: number; data: Uint8Array }[] = [], up: { at: number; c: [number, number] }[] = [];
  const heard = new Map<number, number>();
  let newest = 0, bytes = 0, whole = 0, applied = 0, missed = 0, gap = 0;
  for (let t = 1; t <= opts.ticks; t++) {
    h.begin(t);
    for (const m of movers) { opts.move(m, t, r); h.put(m.id, m.x, m.y, m.z, m.yaw, m.flags); }
    truth.set(t, new Map(movers.map((m) => [m.id, { ...m }])));
    for (const m of up.splice(0).filter((m) => (m.at <= t ? (view.confirm(...m.c), false) : true))) up.push(m);
    const out = new Uint8Array(movers.length * 20);
    let at = 0, n = 0;
    view.begin(h);
    for (const m of movers) {
      if ((t + m.id) % m.period) continue;
      whole += ENTITY_BYTES;
      const end = view.write(h, h.slot(m.id), m.period, out, at);
      if (end > at) n++;
      at = end;
    }
    bytes += at;
    if (r() >= opts.loss) down.push({ at: t + Math.floor(r() * opts.delay), tick: t, n, data: out.slice(0, at) });
    for (const d of down.splice(0).sort((a, b) => a.at - b.at || a.tick - b.tick)) {
      if (d.at > t) { down.push(d); continue; }
      if (d.tick <= newest) continue;
      const e = reader.read(new DataView(d.data.buffer), 0, d.n, d.tick);
      assert.ok(e, "readable");
      newest = d.tick;
      if (reader.confirmation()[0] < 0) missed++;
      applied++;
      for (const x of e) {
        const m = truth.get(d.tick)!.get(x.id)!;
        assert.deepEqual([x.x + 0, x.y + 0, x.z + 0, x.flags], [q(m.x), q(m.y), q(m.z), m.flags], `player ${x.id} at tick ${d.tick}`);
        heard.set(x.id, d.tick);
      }
    }
    for (const at of heard.values()) gap = Math.max(gap, t - at);
    if (r() >= opts.loss) up.push({ at: t + Math.floor(r() * opts.delay), c: reader.confirmation() });
  }
  return { bytes, whole, applied, missed, gap, heard: heard.size, movers: movers.length };
}

const walk = (m: Mover, t: number, r: () => number) => {
  if (m.id % 2 && Math.floor(t / 60) % 2) return; // half of them stop now and then
  m.yaw += (r() - 0.5) * 0.2;
  m.x += Math.cos(m.yaw) * 0.3; m.z += Math.sin(m.yaw) * 0.3; m.y += (r() - 0.5) * 0.05;
  m.flags = r() < 0.02 ? 1 : r() < 0.1 ? 0 : m.flags;
};

test("walking players cost a fraction of whole states, on a clean link", () => {
  const s = run({ seed: 1, ticks: 1200, loss: 0, delay: 2, move: walk });
  assert.equal(s.heard, s.movers);
  assert.equal(s.missed, 0);
  assert.ok(s.bytes < s.whole * 0.5, `${s.bytes} of ${s.whole} bytes`);
});

test("players standing still are only named now and then, and never forgotten", () => {
  const s = run({ seed: 2, ticks: 600, loss: 0, delay: 2, move: () => {} });
  assert.ok(s.bytes < s.whole * 0.05, `${s.bytes} of ${s.whole} bytes`);
  assert.ok(s.gap < 20, `${s.gap} ticks without a word`);
});

test("under loss, delay and reordering both ways, every state shown is the server's", () => {
  for (let seed = 10; seed < 40; seed++) {
    const s = run({ seed, ticks: 500, loss: 0.05 + (seed % 5) * 0.1, delay: 1 + (seed % 8), move: walk });
    assert.ok(s.applied > 100);
    assert.equal(s.missed, 0, `seed ${seed}: the server used a base the client does not have`);
  }
});

test("jumps across the map, and any step size, arrive exact", () => {
  const s = run({ seed: 5, ticks: 800, loss: 0.1, delay: 3, move: (m, _t, r) => { const k = 10 ** (r() * 5 - 2); m.x += (r() - 0.5) * k; m.y += (r() - 0.5) * k; m.z += (r() - 0.5) * k; } });
  assert.equal(s.missed, 0);
});

test("a client that lost a base says so and is sent whole states", () => {
  const h = new EntityHistory(), view = new ClientView(), out = new Uint8Array(100);
  let reader = new DeltaReader();
  const send = (t: number, x: number) => {
    h.begin(t); h.put(9, x, 0, 0, 0, 0); view.begin(h);
    const end = view.write(h, h.slot(9), 1, out, 0);
    return reader.read(new DataView(out.buffer, 0, end), 0, end ? 1 : 0, t)!;
  };
  send(1, 1);
  view.confirm(...reader.confirmation());
  reader = new DeltaReader(); // forgot everything
  assert.deepEqual(send(2, 2), []);
  assert.deepEqual(reader.confirmation(), [-1, 0]);
  view.confirm(...reader.confirmation());
  assert.equal(send(3, 3)[0]!.x, 3);
  assert.deepEqual(reader.confirmation(), [3, 0]);
});

test("a leaving player's place is reused without its past", () => {
  const h = new EntityHistory(), view = new ClientView(), reader = new DeltaReader(), out = new Uint8Array(100);
  for (let t = 1; t <= 6; t++) {
    const id = t <= 3 ? 1 : 2;
    h.begin(t);
    if (t === 4) h.drop(1);
    h.put(id, 5, 5, 5, 0, 0);
    view.begin(h);
    const end = view.write(h, h.slot(id), 1, out, 0), e = reader.read(new DataView(out.buffer, 0, end), 0, end ? 1 : 0, t)!;
    if (t === 1 || t === 4) assert.deepEqual(e.map((p) => [p.id, p.x]), [[id, 5]]);
    view.confirm(...reader.confirmation());
  }
  assert.equal(h.slot(1), -1);
  h.drop(77);
});

test("cut and random bytes are refused, never thrown", () => {
  const r = random(3);
  for (let i = 0; i < 3000; i++) {
    const b = Uint8Array.from({ length: Math.floor(r() * 120) }, () => r() * 256);
    if (b.length) b[0] = DELTA_KIND;
    const s = decodeSnapshot(b, new DeltaReader());
    assert.ok(s === null || Array.isArray(s.entities));
  }
  const v = new Uint8Array(HEADER_BYTES); v[0] = DELTA_KIND;
  assert.equal(decodeSnapshot(v), null, "a delta without a reader cannot be read");
});

test("the realm sends deltas only to a client that asks, and nonsense confirmations do no harm", () => {
  const realm = new Realm({ spec: { seed: 7 }, allowSpawnHint: true, protectRadius: 0 });
  const join = (name: string, d: 0 | 1 | undefined, x: number) => {
    const j = realm.join({ name, proto: 1, d, spawn: [x, 500] }, 0);
    assert.ok("id" in j);
    return j;
  };
  const a = join("new", 1, 500), b = join("old", undefined, 503);
  for (let i = 0; i < 20; i++) join(`p${i}`, 1, 505 + i);
  let small = 0, large = 0;
  const reader = new DeltaReader(), seen = new Set<number>();
  for (let t = 1; t <= 40; t++) {
    const out = realm.step(t * 50), da = out.get(a.session)!.snapshot!, db = out.get(b.session)!.snapshot!;
    assert.equal(da[0], DELTA_KIND);
    assert.equal(db[0], SNAPSHOT_KIND);
    small += da.byteLength; large += db.byteLength;
    for (const e of decodeSnapshot(da, reader)!.entities) {
      seen.add(e.id);
      const s = realm.player(e.id)!.state;
      assert.ok(Math.abs(e.x - s.x) <= 0.5 / POSITION_STEPS && Math.abs(e.y - s.y) <= 0.5 / POSITION_STEPS);
    }
    const c = t === 20 ? [2 ** 31, -1] as [number, number] : t === 21 ? [-5, 7] as [number, number] : reader.confirmation();
    realm.inputs(a.id, a.session, [], 0, 0, t * 50, c);
  }
  assert.equal(seen.size, 21);
  assert.ok(small < large * 0.5, `${small} against ${large}`);
});

test("a player who stood still and walks off is shown walking now, not sliding over the pause", () => {
  let now = 0;
  const realm = new Realm({ spec: { seed: 7 }, allowSpawnHint: true, protectRadius: 0 });
  const me = realm.join({ name: "me", proto: 1, d: 1, spawn: [500, 500] }, 0), other = realm.join({ name: "o", proto: 1, spawn: [510, 500] }, 0);
  assert.ok("id" in me && "id" in other);
  const sock: any = { readyState: 1, send: (d: string) => { const m = JSON.parse(d); if (m.t === "in") realm.inputs(me.id, me.session, [], m.ack, 0, now, m.sn); }, close() {} };
  const c = new RealmClient({ url: "", socket: () => sock, now: () => now, interpolationMs: 100 });
  c.connect();
  sock.onmessage({ data: JSON.stringify(me.welcome) });
  const shown: number[] = [], real: number[] = [];
  for (let t = 1; t <= 80; t++) {
    now = t * 50;
    if (t > 60) realm.inputs(other.id, other.session, [{ seq: t, mx: 1, mz: 0, jump: false, yaw: 0 }], 0, 0, now);
    sock.onmessage({ data: realm.step(now).get(me.session)!.snapshot!.slice().buffer });
    c.update(50, { mx: 0, mz: 0 });
    real.push(realm.player(other.id)!.state.x);
    shown.push(c.players().find((p) => p.id === other.id)!.x);
  }
  assert.equal(c.deltas, true);
  // Shown 100 ms (two ticks) behind, throughout the start.
  for (let i = 45; i < 80; i++) assert.ok(Math.abs(shown[i]! - real[i - 2]!) < 0.03, `tick ${i + 1}: ${shown[i]} against ${real[i - 2]}`);
  assert.ok(real[79]! - real[40]! > 3, "it did walk");
});
