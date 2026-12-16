/**
 * Slice 20 load tests against the section 14 capacity targets, with k6.
 *
 *   npm run bench:load [-- --only raid,capital] [--hold 30]
 *
 * For each scenario: start a fresh realm server (--load-test), run tools/load/realm.k6.js
 * with one virtual user per player, reset the server's timing statistics once everyone
 * has joined, and read them again at the end of the hold. Writes
 * benchmarks/load/<scenario>.json and benchmarks/load/slice20.json.
 *
 * k6 is not bundled (it is AGPL-3.0 and only used as an outside test tool): put it on the
 * PATH or set K6=/path/to/k6.
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { cpus, loadavg, totalmem } from "node:os";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const arg = (n: string, d?: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : d;
};
const K6 = process.env.K6 || "k6";
const TICK_MS = 50;

export interface Scenario {
  name: string;
  /** Section 14 line this measures. */
  target: string;
  players: number;
  spread: number;
  center: [number, number];
  rampS: number;
  holdS: number;
  digEveryS: number;
  /** Everyone is expected to see everyone (raid, boss, city). */
  allVisible: boolean;
}

export const SCENARIOS: Scenario[] = [
  { name: "raid", target: "Raid qualification: 20 participants", players: 20, spread: 12, center: [1200, 400], rampS: 5, holdS: 30, digEveryS: 4, allVisible: true },
  { name: "world-boss", target: "World boss qualification: 100 participants", players: 100, spread: 25, center: [-1600, 900], rampS: 8, holdS: 30, digEveryS: 6, allVisible: true },
  { name: "capital-city", target: "Capital city qualification: 250 visible players", players: 250, spread: 40, center: [3000, -2500], rampS: 12, holdS: 30, digEveryS: 10, allVisible: true },
  { name: "realm-1000", target: "Initial realm capacity: 1,000 concurrent connections", players: 1000, spread: 900, center: [0, 6000], rampS: 25, holdS: 40, digEveryS: 12, allVisible: false },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson(url: string): Promise<any> {
  const r = await fetch(url);
  return r.json();
}

function procCpuS(pid: number): number {
  try {
    const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
    return (Number(f[11]) + Number(f[12])) / 100; // utime + stime, clock ticks of 10 ms
  } catch {
    return 0;
  }
}

function k6Version(): string {
  try {
    return execFileSync(K6, ["version"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error("k6 not found. Install it (https://grafana.com/docs/k6/) and put it on the PATH, or set K6=/path/to/k6.");
  }
}

async function runScenario(s: Scenario, port: number) {
  const server: ChildProcess = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "packages/server/src/main.ts", "--port", String(port), "--load-test", "--seed", "7"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let serverErr = "";
  server.stderr!.on("data", (d) => (serverErr += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      await getJson(`${base}/health`);
      break;
    } catch {
      await sleep(100);
    }
  }
  const summary = join(root, `benchmarks/load/.k6-${s.name}.json`);
  const k6 = spawn(K6, ["run", "--quiet", "--no-color", "--summary-export", summary, "tools/load/realm.k6.js"], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      // Never fetch extensions at run time: the test uses only modules built into k6.
      K6_AUTO_EXTENSION_RESOLUTION: "false",
      K6_NO_USAGE_REPORT: "true",
      URL: `ws://127.0.0.1:${port}`,
      PLAYERS: String(s.players),
      SPREAD: String(s.spread),
      CENTER_X: String(s.center[0]),
      CENTER_Z: String(s.center[1]),
      RAMP_S: String(s.rampS),
      HOLD_S: String(s.holdS),
      DIG_EVERY_S: String(s.digEveryS),
    },
  });
  let k6Out = "";
  k6.stdout!.on("data", (d) => (k6Out += d));
  k6.stderr!.on("data", (d) => (k6Out += d));
  const k6Done = new Promise<number>((r) => k6.on("exit", (c) => r(c ?? 1)));

  // Steady state starts once everyone has had time to join.
  await sleep((s.rampS + 3) * 1000);
  const atStart = await getJson(`${base}/metrics`);
  await fetch(`${base}/metrics/reset`, { method: "POST" });
  const cpu0 = { server: procCpuS(server.pid!), k6: procCpuS(k6.pid!), t: Date.now() };
  const samples: { connected: number; visible: any; lateTicks: number }[] = [];
  const holdEnd = Date.now() + (s.holdS - 5) * 1000;
  while (Date.now() < holdEnd) {
    await sleep(2000);
    const m = await getJson(`${base}/metrics`);
    samples.push({ connected: m.counts.connected, visible: m.visible, lateTicks: m.counters.lateTicks });
  }
  const atEnd = await getJson(`${base}/metrics`);
  const cpu1 = { server: procCpuS(server.pid!), k6: procCpuS(k6.pid!), t: Date.now() };
  const load = loadavg();
  const code = await k6Done;
  server.kill("SIGTERM");
  await new Promise((r) => server.on("exit", r));
  if (!existsSync(summary)) throw new Error(`k6 wrote no summary (exit ${code}):\n${k6Out.slice(-2000)}`);
  const k = JSON.parse(readFileSync(summary, "utf8")).metrics;
  rmSync(summary);
  const wall = (cpu1.t - cpu0.t) / 1000;
  const ticks = atEnd.tickMs.n;
  const trend = (m: any) => (m ? { p5: r2(m["p(5)"]), med: r2(m.med), p95: r2(m["p(95)"]), p99: r2(m["p(99)"]), max: r2(m.max), n: m.count } : null);
  const count = (m: any) => (m ? m.count : 0);
  const minConnected = Math.min(...samples.map((x) => x.connected));
  const minVisibleP5 = Math.min(...samples.map((x) => x.visible.p5));
  const result = {
    scenario: s,
    k6Exit: code,
    connections: {
      expected: s.players,
      peak: atEnd.counters.peakConnected,
      minDuringHold: minConnected,
      welcomedRate: k.welcomed ? k.welcomed.value : 0,
      closedEarly: count(k.closed_early),
      wsErrors: count(k.ws_errors),
      kicked: atEnd.counters.kicked,
    },
    serverTickMs: { ...atEnd.tickMs, budget: TICK_MS, lateTicks: atEnd.counters.lateTicks, lateShare: ticks ? r4(atEnd.counters.lateTicks / ticks) : null },
    commitMs: atEnd.commitMs,
    visible: {
      serverInterestP5Min: minVisibleP5,
      serverInterestLast: atEnd.visible,
      clientUniqueOver4Snapshots: trend(k.visible_players),
    },
    inputToSnapshotMs: trend(k.input_to_snapshot_ms),
    serverInputToSnapshotMs: atEnd.inputToSnapshotServerMs,
    serverEditCommitMs: atEnd.editCommitServerMs,
    edits: { committed: count(k.edits_committed), rejected: count(k.edits_rejected), rejectedByReason: atEnd.realm.editsRejected, commitLatencyMs: trend(k.edit_commit_ms) },
    traffic: {
      snapshotsPerClientPerS: r2(count(k.snapshots) / s.players / (s.rampS / 2 + s.holdS)),
      downKBPerClientPerS: r2(count(k.snapshot_bytes) / 1024 / s.players / (s.rampS / 2 + s.holdS)),
      serverBytesOut: atEnd.counters.bytesOut,
    },
    cpu: { serverCores: r2((cpu1.server - cpu0.server) / wall), k6Cores: r2((cpu1.k6 - cpu0.k6) / wall), loadavg1m: r2(load[0]!) },
    serverMemoryMB: atEnd.memoryMB,
    atRampEnd: { connected: atStart.counts.connected },
    serverStderr: serverErr.slice(-500) || undefined,
  };
  const want = Math.min(s.players - 1, 300);
  const checks: Record<string, { pass: boolean; measured: unknown; target: string }> = {
    allConnected: { pass: minConnected >= s.players && result.connections.closedEarly === 0 && result.connections.wsErrors === 0, measured: { minConnected, closedEarly: result.connections.closedEarly, errors: result.connections.wsErrors }, target: `${s.players} connected through the hold, none dropped` },
    tickP99: { pass: atEnd.tickMs.p99 <= TICK_MS, measured: r2(atEnd.tickMs.p99), target: `server tick P99 ≤ ${TICK_MS} ms (20 Hz)` },
    lateTicks: { pass: (result.serverTickMs.lateShare ?? 1) <= 0.01, measured: result.serverTickMs.lateShare, target: "≤ 1% of ticks late" },
    serverInputP95: { pass: atEnd.inputToSnapshotServerMs.p95 <= 60, measured: r2(atEnd.inputToSnapshotServerMs.p95), target: "server side: input arrival to snapshot P95 ≤ 60 ms (one 50 ms tick plus processing)" },
    inputLatencyP95: { pass: (result.inputToSnapshotMs?.p95 ?? Infinity) <= 100, measured: result.inputToSnapshotMs?.p95, target: "end to end in k6: input sent to snapshot received P95 ≤ 100 ms on loopback (includes the load generator's own queuing)" },
  };
  if (s.allVisible) checks.allVisible = { pass: minVisibleP5 >= want && (result.visible.clientUniqueOver4Snapshots?.p5 ?? 0) >= want, measured: { serverP5: minVisibleP5, clientP5: result.visible.clientUniqueOver4Snapshots?.p5 }, target: `every player sees the other ${want}` };
 if (s.digEveryS > 0) checks.serverEditCommitP95 = { pass: atEnd.editCommitServerMs.p95 <= 60, measured: r2(atEnd.editCommitServerMs.p95), target: "server side: dig arrival to durable result P95 ≤ 60 ms" };
  if (s.digEveryS > 0) checks.editCommitP95 = { pass: (result.edits.commitLatencyMs?.p95 ?? Infinity) <= 150, measured: result.edits.commitLatencyMs?.p95, target: "end to end in k6: dig sent to durable result P95 ≤ 150 ms" };
  return { ...result, checks, pass: Object.values(checks).every((c) => c.pass) };
}

const r2 = (v: number) => (typeof v === "number" ? Math.round(v * 100) / 100 : v);
const r4 = (v: number) => Math.round(v * 10000) / 10000;

export async function main() {
  const only = arg("only")?.split(",");
  const hold = arg("hold");
  const version = k6Version();
  mkdirSync(join(root, "benchmarks/load"), { recursive: true });
  const env = {
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    memoryGB: Math.round(totalmem() / 2 ** 30),
    node: process.version,
    k6: version,
    note: "Server and k6 run on the same machine over loopback; k6's own CPU use competes with the server's.",
  };
  const results: Record<string, unknown> = {};
  let port = 18700;
  for (const s0 of SCENARIOS) {
    if (only && !only.includes(s0.name)) continue;
    const s = hold ? { ...s0, holdS: Number(hold) } : s0;
    console.log(`${s.name}: ${s.players} players…`);
    const r = await runScenario(s, port++);
    writeFileSync(join(root, `benchmarks/load/${s.name}.json`), JSON.stringify({ date: new Date().toISOString(), env, ...r }, null, 2) + "\n");
    results[s.name] = { pass: r.pass, checks: r.checks, cpu: r.cpu };
    for (const [k, c] of Object.entries(r.checks)) console.log(`  ${c.pass ? "PASS" : "MISS"} ${k}: ${JSON.stringify(c.measured)} (target: ${c.target})`);
    console.log(`  server ${r.cpu.serverCores} cores, k6 ${r.cpu.k6Cores} cores, tick P50/P99/max ${r2(r.serverTickMs.p50)}/${r2(r.serverTickMs.p99)}/${r2(r.serverTickMs.max)} ms, ${r.traffic.downKBPerClientPerS} KB/s per client`);
  }
  const summaryPath = join(root, "benchmarks/load/slice20.json");
  const prev = existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, "utf8")).scenarios : {};
  writeFileSync(summaryPath, JSON.stringify({ date: new Date().toISOString(), env, scenarios: { ...prev, ...results } }, null, 2) + "\n");
  console.log("wrote benchmarks/load/");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
