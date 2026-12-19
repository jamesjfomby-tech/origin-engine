/**
 * Snapshot deltas before and after (slice 49): the section 14 crowds in one process, once with
 * whole snapshots and once with deltas. It runs the real realm with no sockets, so it measures
 * the bytes sent and the server's cost per tick, not the network or the operating system.
 *
 * Each client confirms what it holds 3 ticks late, over a link that loses 2%. A few clients
 * decode everything and compare every player they see with the server's own state.
 *
 *   node --experimental-strip-types tools/load/deltas.ts [--label m1-deltas] [--seconds 20]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DeltaReader, POSITION_STEPS } from "../../packages/networking/src/delta.ts";
import { decodeSnapshot } from "../../packages/networking/src/protocol.ts";
import { Realm } from "../../packages/server/src/realm.ts";
import { SCENARIOS } from "./run.ts";

const argv = process.argv.slice(2);
const arg = (n: string, d: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1]! : d; };
const TICKS = Number(arg("seconds", "20")) * 20, WARM = 100, LATE = 3, LOSS = 0.02;

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
}
const q = (a: number[], k: number) => a[Math.min(a.length - 1, Math.floor(k * a.length))]!;

function run(s: (typeof SCENARIOS)[number], deltas: boolean, standing: number) {
  const rnd = random(11), realm = new Realm({ spec: { seed: 7 }, allowSpawnHint: true, protectRadius: 0 });
  const people = Array.from({ length: s.players }, (_, i) => {
    const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * s.spread;
    const j = realm.join({ name: `p${i}`, proto: 1, d: deltas ? 1 : 0, spawn: [s.center[0] + Math.cos(a) * r, s.center[1] + Math.sin(a) * r] }, 0);
    if (!("id" in j)) throw new Error(j.refuse);
    return { ...j, seq: 0, still: rnd() < standing, dir: rnd() * 6.28, got: [] as number[], held: [] as ([number, number] | undefined)[], reader: i % Math.ceil(s.players / 4) === 0 ? new DeltaReader() : null };
  });
  const tickMs: number[] = [];
  let bytes = 0, sent = 0, checked = 0, worst = 0;
  for (let t = 1; t <= WARM + TICKS; t++) {
    const now = t * 50;
    for (const p of people) {
      if (t % 40 === 0) p.dir += (rnd() - 0.5) * 2;
      // Back toward the middle at the edge, so the crowd stays the size the scenario names.
      const at = realm.player(p.id)!.state, ox = at.x - s.center[0], oz = at.z - s.center[1];
      if (t % 5 === 0 && ox * ox + oz * oz > s.spread * s.spread) p.dir = Math.atan2(-oz, -ox) + (rnd() - 0.5);
      // The newest snapshot that arrived and was confirmed, and the 32 before it.
      let held: [number, number] | undefined;
      if (deltas && p.reader) held = p.held.length >= LATE ? p.held.shift() : undefined;
      else if (deltas) {
        const ok = p.got.filter((g) => g <= t - LATE), latest = ok.at(-1);
        if (latest !== undefined) { let mask = 0; for (const g of ok) if (g < latest && latest - g <= 32) mask |= 1 << (latest - g - 1); held = [latest, mask >>> 0]; }
        if (p.got.length > 40) p.got.splice(0, p.got.length - 40);
      }
      const still = p.still;
      realm.inputs(p.id, p.session, [{ seq: ++p.seq, mx: still ? 0 : Math.cos(p.dir), mz: still ? 0 : Math.sin(p.dir), jump: false, yaw: still ? 0 : p.dir }], 0, 0, now, held);
    }
    const t0 = performance.now(), out = realm.step(now), ms = performance.now() - t0;
    if (t > WARM) tickMs.push(ms);
    for (const p of people) {
      const b = out.get(p.session)?.snapshot;
      if (!b) continue;
      if (t > WARM) { bytes += b.byteLength; sent++; }
      if (rnd() >= LOSS) {
        if (deltas) p.got.push(t);
        if (p.reader) {
          const snap = decodeSnapshot(b, deltas ? p.reader : undefined);
          if (!snap) throw new Error("a snapshot could not be read");
          for (const e of snap.entities) {
            const r = realm.player(e.id)!.state;
            worst = Math.max(worst, Math.abs(e.x - r.x), Math.abs(e.y - r.y), Math.abs(e.z - r.z));
            checked++;
          }
        }
      }
      if (deltas && p.reader) p.held.push(p.reader.confirmation());
    }
  }
  const seen = realm.visibleStats();
  realm.close();
  tickMs.sort((a, b) => a - b);
  return { deltas, visible: seen.p50, bytesPerSnapshot: Math.round(bytes / sent), kBPerSecondPerClient: +((bytes / sent) * 20 / 1000).toFixed(2), tickMs: { p50: +q(tickMs, 0.5).toFixed(2), p95: +q(tickMs, 0.95).toFixed(2), max: +tickMs.at(-1)!.toFixed(2) }, checked, worstErrorM: +worst.toFixed(4) };
}

const results = [];
for (const s of SCENARIOS) for (const standing of [0, 0.5]) {
  const before = run(s, false, standing), after = run(s, true, standing);
  if (after.worstErrorM > 0.5 / POSITION_STEPS + 1e-3) throw new Error(`${s.name}: a player was shown ${after.worstErrorM} m out`);
  results.push({ scenario: s.name, players: s.players, standingShare: standing, before, after });
  console.log(`${s.name}, ${standing * 100}% standing: ${before.kBPerSecondPerClient} -> ${after.kBPerSecondPerClient} kB/s a client (${(100 * (1 - after.bytesPerSnapshot / before.bytesPerSnapshot)).toFixed(0)}% less), ${after.visible} visible; tick P50/P95/max ${before.tickMs.p50}/${before.tickMs.p95}/${before.tickMs.max} -> ${after.tickMs.p50}/${after.tickMs.p95}/${after.tickMs.max} ms; worst error ${after.worstErrorM} m over ${after.checked} checked`);
}
const label = arg("label", "deltas"), file = join(dirname(fileURLToPath(import.meta.url)), "../../benchmarks/load", `${label}.json`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ label, cpu: cpus()[0]?.model, node: process.version, method: "One process, no sockets: the real realm, simulated clients, confirmations 3 ticks late, 2% of snapshots lost.", seconds: TICKS / 20, results }, null, 2) + "\n");
console.log(`wrote ${file}`);
