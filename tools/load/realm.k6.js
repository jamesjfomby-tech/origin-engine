// k6 load test for the realm server (slice 20, section 14 capacity targets).
// Each virtual user is one player: it joins, walks inside the scenario's area at 20 steps a
// second, digs now and then, acknowledges reliable messages, and measures what it gets.
//
// Environment: URL, PLAYERS, SPREAD (m, radius of the area), CENTER_X, CENTER_Z, RAMP_S,
// HOLD_S, DIG_EVERY_S (0 = never).
import { WebSocket } from "k6/experimental/websockets";
import { Counter, Rate, Trend } from "k6/metrics";

const URL = __ENV.URL || "ws://127.0.0.1:8787";
const PLAYERS = Number(__ENV.PLAYERS || 20);
const SPREAD = Number(__ENV.SPREAD || 15);
const CX = Number(__ENV.CENTER_X || 0);
const CZ = Number(__ENV.CENTER_Z || 0);
const RAMP_S = Number(__ENV.RAMP_S || 10);
const HOLD_S = Number(__ENV.HOLD_S || 30);
const DIG_EVERY_S = Number(__ENV.DIG_EVERY_S || 0);

export const options = {
  scenarios: {
    players: { executor: "per-vu-iterations", vus: PLAYERS, iterations: 1, maxDuration: `${RAMP_S + HOLD_S + 30}s` },
  },
  summaryTrendStats: ["min", "med", "avg", "p(5)", "p(95)", "p(99)", "max", "count"],
};

const inputRtt = new Trend("input_to_snapshot_ms", true);
const visible = new Trend("visible_players");
const snapshots = new Counter("snapshots");
const snapshotBytes = new Counter("snapshot_bytes");
const welcomed = new Rate("welcomed");
const editsOk = new Counter("edits_committed");
const editsNo = new Counter("edits_rejected");
const editLatency = new Trend("edit_commit_ms", true);
const wsErrors = new Counter("ws_errors");
const closedEarly = new Counter("closed_early");

const hex = (n) => {
  let s = "";
  for (let i = 0; i < n; i++) s += "0123456789abcdef"[Math.floor(Math.random() * 16)];
  return s;
};

export default function () {
  const startDelay = Math.random() * RAMP_S * 1000;
  // Everyone holds until the same end time, so the hold window has all players online.
  const holdAt = Date.now() + RAMP_S * 1000 + 2000;
  const endAt = Date.now() + RAMP_S * 1000 + HOLD_S * 1000;
  const a0 = Math.random() * Math.PI * 2, r0 = Math.sqrt(Math.random()) * SPREAD;
  const spawn = [CX + Math.cos(a0) * r0, CZ + Math.sin(a0) * r0];
  setTimeout(() => run(spawn, holdAt, endAt), startDelay);
}

function run(spawn, holdAt, endAt) {
  const ws = new WebSocket(URL);
  ws.binaryType = "arraybuffer";
  let id = -1, seq = 0, ack = 0, done = false, x = spawn[0], z = spawn[1];
  let target = spawn, editId = 0, editR = 0, lastDig = Date.now(), lastY = 0;
  const sentAt = {}, inputs = [];
  const union = new Set();
  // Visibility is measured only in the hold, when every player has joined.
  let unionLeft = 0, nextUnion = holdAt + Math.random() * 1000;
  let stepTimer = null;

  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", proto: 1, name: `k6-${__VU}`, token: hex(32), spawn }));
  ws.onerror = () => wsErrors.add(1);
  ws.onclose = () => {
    if (stepTimer) clearInterval(stepTimer);
    if (!done) closedEarly.add(1);
  };
  ws.onmessage = (e) => {
    if (typeof e.data !== "string") {
      const v = new DataView(e.data);
      snapshots.add(1);
      snapshotBytes.add(e.data.byteLength);
      const count = v.getUint16(2, true);
      const ping = v.getFloat64(16, true);
      if (ping > 0) inputRtt.add(Date.now() - ping);
      x = v.getFloat32(24, true);
      lastY = v.getFloat32(28, true);
      z = v.getFloat32(32, true);
      // Every few seconds, take the union of ids over 4 snapshots (the slowest tier's period).
      const now = Date.now();
      if (unionLeft === 0 && now >= nextUnion) {
        unionLeft = 4;
        union.clear();
      }
      if (unionLeft > 0) {
        for (let i = 0; i < count; i++) union.add(v.getUint32(52 + i * 18, true));
        if (--unionLeft === 0) {
          visible.add(union.size);
          nextUnion = now + 2000;
        }
      }
      return;
    }
    const m = JSON.parse(e.data);
    if (m.t === "welcome") {
      id = m.id;
      welcomed.add(1);
      stepTimer = setInterval(step, 50);
    } else if (m.t === "rel") {
      if (m.r === ack + 1) ack = m.r;
      ws.send(JSON.stringify({ t: "ack", ack }));
      if (m.m.k === "result") {
        if (m.m.ok) editsOk.add(1);
        else editsNo.add(1);
        if (sentAt[m.m.id]) {
          editLatency.add(Date.now() - sentAt[m.m.id]);
          delete sentAt[m.m.id];
        }
      }
    } else if (m.t === "refuse") {
      welcomed.add(0);
    }
  };

  function step() {
    const now = Date.now();
    if (now >= endAt) {
      done = true;
      clearInterval(stepTimer);
      ws.send(JSON.stringify({ t: "bye" }));
      ws.close();
      return;
    }
    // Walk towards a target inside the area; pick a new one on arrival.
    let dx = target[0] - x, dz = target[1] - z;
    let d = Math.hypot(dx, dz);
    if (d < 1.5) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * SPREAD;
      target = [CX + Math.cos(a) * r, CZ + Math.sin(a) * r];
      dx = target[0] - x;
      dz = target[1] - z;
      d = Math.hypot(dx, dz) || 1;
    }
    inputs.push([++seq, dx / d, dz / d, seq % 60 === 0 ? 1 : 0, Math.atan2(dz, dx)]);
    if (inputs.length > 4) inputs.shift();
    ws.send(JSON.stringify({ t: "in", i: inputs, ack, ping: now }));
    if (DIG_EVERY_S > 0 && now - lastDig > DIG_EVERY_S * 1000 * (0.5 + Math.random())) {
      lastDig = now;
      // Dig just ahead, at foot level (the snapshot's y is the authoritative height).
      const m = { k: "edit", id: ++editId, op: "remove", x: x + (dx / d) * 2, y: lastY - 0.5, z: z + (dz / d) * 2, r: 1, base: 0 };
      sentAt[m.id] = now;
      ws.send(JSON.stringify({ t: "rel", r: ++editR, m }));
    }
  }
}
