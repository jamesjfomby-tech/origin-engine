/**
 * Realm client (slice 20): predicts its own player with the shared simulation, reconciles
 * against authoritative snapshots, interpolates other players, applies committed edits in
 * server order, shows its own digs at once (tentatively) and rolls them back if the server
 * rejects them, and reconnects on its own, resuming the same player.
 *
 * Works with the browser WebSocket and Node's global WebSocket (Node 22+).
 */
import { platform } from "../../core/src/platform.ts";
import { SimTerrain, STEP_S, stepPlayer, type CommittedEdit, type PlayerState, type StepInput } from "./sim.ts";
import { DeltaReader } from "./delta.ts";
import {
  PROTOCOL,
  ReliableChannel,
  DELTA_KIND,
  decodeSnapshot,
  editFromWire,
  emptyProgression,
  encodeInput,
  toF32,
  type ClientMessage,
  type ClientReliable,
  type Progression,
  type ServerMessage,
  type ServerReliable,
  type SnapshotEntity,
} from "./protocol.ts";
import type { VoxelEdit, VoxelSpec } from "../../voxel/src/field.ts";

export interface SocketLike {
  binaryType: string;
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export interface ClientOptions {
  url: string;
  name?: string;
  token?: string;
  /** Spawn hint (only honoured by a server started for load tests). */
  spawn?: [number, number];
  /** Socket factory; defaults to the configured platform's socket (a WebSocket in browsers and Node 22+). */
  socket?: (url: string) => SocketLike;
  /** false: ask for whole snapshots (to compare, or for an old server). */
  deltas?: boolean;
  /** Remote players are drawn this many ms behind the newest snapshot. */
  interpolationMs?: number;
  /** Reconnect automatically when the connection drops. */
  reconnect?: boolean;
  now?: () => number;
}

export interface RemotePlayer {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  flags: number;
}

interface Tentative {
  id: number;
  edit: VoxelEdit;
  seq?: number;
}

export interface ClientEvents {
  welcome?: (info: { id: number; resumed: boolean; epoch: string }) => void;
  edits?: (added: CommittedEdit[]) => void;
  rejected?: (edit: VoxelEdit, reason: string) => void;
  progress?: (p: Progression, reason: string) => void;
  correction?: (error: number) => void;
  status?: (s: "connecting" | "online" | "offline") => void;
}

function randomToken(): string {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export class RealmClient {
  readonly options: ClientOptions;
  terrain: SimTerrain | null = null;
  spec: VoxelSpec | null = null;
  id = -1;
  token: string | undefined;
  epoch = "";
  status: "connecting" | "online" | "offline" = "offline";
  /** Predicted state of this player (what the player sees). */
  state: PlayerState | null = null;
  /** Visual offset that hides a correction: decays to zero. */
  smoothing = { x: 0, y: 0, z: 0 };
  progress: Progression = emptyProgression();
  readonly remotes = new Map<number, { samples: { t: number; e: SnapshotEntity }[]; lastSeen: number }>();
  events: ClientEvents = {};
  readonly stats = {
    snapshots: 0,
    corrections: 0,
    maxCorrection: 0,
    rtt: [] as number[],
    reconnects: 0,
    bytesIn: 0,
    editsSent: 0,
    editsRejected: 0,
    editsCommitted: 0,
    resent: 0,
  };
  private ws: SocketLike | null = null;
  private channel = new ReliableChannel<ClientReliable, ServerReliable>();
  private seq = 0;
  private pending: StepInput[] = [];
  private acc = 0;
  private tentative: Tentative[] = [];
  private nextEditId = (Math.random() * 1e9) | 0;
  private serverTick = 0;
  private reader = new DeltaReader();
  /** The server sends deltas to this client (one that cannot sends whole snapshots). */
  deltas = false;
  private lastPing = 0;
  private session = -1;
  private welcomeTick = -1;
  private tickAt = 0;
  private stopped = false;
  private backoff = 250;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;

  constructor(o: ClientOptions) {
    this.options = o;
    // Our own random token from the start, so a hello resent after a lost welcome is idempotent.
    this.token = o.token ?? randomToken();
    this.now = o.now ?? (() => performance.now());
  }

  connect(): void {
    this.stopped = false;
    this.setStatus("connecting");
    const open = platform().socket;
    const make = this.options.socket ?? (open ? (url: string) => open(url) as unknown as SocketLike : null);
    if (!make) throw new Error("No socket on this platform: pass options.socket or configurePlatform({ socket }).");
    const ws = make(this.options.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    const hello = () => this.send({ t: "hello", proto: PROTOCOL, name: this.options.name ?? "player", token: this.token, spawn: this.options.spawn, d: this.options.deltas === false ? 0 : 1 });
    ws.onopen = () => {
      hello();
      // On a lossy link the hello or the welcome can be lost: ask again until welcomed.
      const again = setInterval(() => (this.ws !== ws || this.status === "online" || ws.readyState !== 1 ? clearInterval(again) : hello()), 1000);
    };
    ws.onmessage = (e) => this.message(e.data);
    ws.onclose = () => this.closed(ws);
    ws.onerror = () => {};
  }

  /** Close for good (no reconnect). */
  close(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    try {
      this.send({ t: "bye" });
      this.ws?.close(1000, "bye");
    } catch {
      /* closed */
    }
    this.setStatus("offline");
  }

  /** Drop the connection without saying goodbye (tests and the showcase's "drop" button). */
  drop(): void {
    try {
      this.ws?.close(4001, "dropped");
    } catch {
      /* closed */
    }
  }

  private setStatus(s: RealmClient["status"]): void {
    if (this.status === s) return;
    this.status = s;
    this.events.status?.(s);
  }

  private closed(ws: SocketLike): void {
    if (ws !== this.ws) return;
    this.ws = null;
    this.setStatus("offline");
    if (this.stopped || this.options.reconnect === false) return;
    this.retry = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(2000, this.backoff * 2);
  }

  private send(m: ClientMessage): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  private message(data: unknown): void {
    if (typeof data !== "string") {
      const buf = data as ArrayBuffer;
      this.stats.bytesIn += buf.byteLength;
      this.snapshot(buf);
      return;
    }
    this.stats.bytesIn += data.length;
    let m: ServerMessage;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m.t === "welcome") return this.welcome(m);
    if (m.t === "rel") {
      // Only for the session we were welcomed into; anything else is left unacknowledged.
      if (this.status !== "online" || m.s !== this.session) return;
      for (const r of this.channel.receive(m.r, m.m)) this.reliable(r);
      this.send({ t: "ack", ack: this.channel.ack });
    } else if (m.t === "refuse") {
      this.stopped = true;
    }
  }

  private welcome(m: Extract<ServerMessage, { t: "welcome" }>): void {
    const first = this.id < 0;
    if (!first) this.stats.reconnects++;
    this.id = m.id;
    this.token = m.token;
    this.epoch = m.serverEpoch;
    this.session = m.session;
    this.welcomeTick = m.tick;
    if (!this.terrain || JSON.stringify(this.spec) !== JSON.stringify(m.spec)) {
      this.spec = m.spec;
      this.terrain = new SimTerrain(m.spec);
    }
    // The session starts over: inputs from 1, a fresh reliable channel, our authoritative state.
    this.state = { ...m.state };
    this.pending = [];
    this.seq = 0;
    this.channel = new ReliableChannel();
    this.reader = new DeltaReader();
    this.progress = m.progress;
    this.backoff = 250;
    this.setStatus("online");
    // Edits not yet decided are submitted again; the server answers a known id with the same result.
    for (const t of this.tentative) if (t.seq === undefined) this.submit(t);
    this.events.welcome?.({ id: m.id, resumed: m.resumed, epoch: m.serverEpoch });
  }

  private reliable(m: ServerReliable): void {
    const T = this.terrain!;
    if (m.k === "edits") {
      const added: CommittedEdit[] = [];
      for (const w of m.list) {
        const e = editFromWire(w);
        if (T.edits.add(e)) added.push(e);
      }
      // A tentative edit is dropped once its committed copy is in the world.
      this.tentative = this.tentative.filter((t) => t.seq === undefined || !T.edits.has(t.seq));
      T.tentative = this.tentative.map((t) => t.edit);
      if (added.length) this.events.edits?.(added);
    } else if (m.k === "result") {
      const t = this.tentative.find((x) => x.id === m.id);
      if (!t) return;
      if (m.ok) {
        t.seq = m.seq;
        this.stats.editsCommitted++;
        if (T.edits.has(m.seq!)) this.tentative = this.tentative.filter((x) => x !== t);
      } else {
        this.stats.editsRejected++;
        this.tentative = this.tentative.filter((x) => x !== t);
        this.events.rejected?.(t.edit, m.reason ?? "rejected");
      }
      T.tentative = this.tentative.map((x) => x.edit);
    } else if (m.k === "progress") {
      this.progress = m.p;
      this.events.progress?.(m.p, m.reason);
    }
  }

  /** The in-page realm hands over a view, a socket a buffer. */
  private snapshot(buf: ArrayBuffer | Uint8Array): void {
    if (!this.terrain || !this.state || buf.byteLength < 8) return;
    // The tick decides first: a delta reader must not take in what is not applied.
    const head = buf instanceof Uint8Array ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : new DataView(buf);
    const tick = head.getUint32(4, true);
    if (tick < this.serverTick) return; // older than one already applied (reordered link)
    if (this.status !== "online" || tick <= this.welcomeTick) return; // from before this session
    const s = decodeSnapshot(buf, this.reader);
    if (!s) return;
    this.stats.snapshots++;
    this.deltas = head.getUint8(0) === DELTA_KIND;
    const now = this.now();
    this.serverTick = s.tick;
    this.tickAt = now;
    this.channel.onAck(s.ack);
    // One sample per input echoed: later snapshots repeat the same ping until a newer input lands.
    if (s.ping > 0 && s.ping !== this.lastPing) {
      this.lastPing = s.ping;
      this.stats.rtt.push(now - s.ping);
      if (this.stats.rtt.length > 4000) this.stats.rtt.splice(0, 2000);
    }
    // Reconcile: start from the authoritative state, replay inputs the server has not applied.
    this.pending = this.pending.filter((i) => i.seq > s.lastInput);
    let st: PlayerState = { ...s.you };
    for (const i of this.pending) st = toF32(stepPlayer(st, i, this.terrain));
    const err = Math.hypot(st.x - this.state.x, st.y - this.state.y, st.z - this.state.z);
    if (err > 0.01) {
      this.stats.corrections++;
      this.stats.maxCorrection = Math.max(this.stats.maxCorrection, err);
      // Show the correction gradually unless it is a jump across the map.
      if (err < 4) {
        this.smoothing.x += this.state.x - st.x;
        this.smoothing.y += this.state.y - st.y;
        this.smoothing.z += this.state.z - st.z;
      }
      this.events.correction?.(err);
    }
    this.state = st;
    for (const e of s.entities) {
      let r = this.remotes.get(e.id);
      if (!r) this.remotes.set(e.id, (r = { samples: [], lastSeen: now }));
      // It stood still and was left out: hold it there until it moved, or the move would be spread over the pause.
      const last = r.samples[r.samples.length - 1], still = "still" in e ? e.still : 0;
      if (last && still && last.t < s.tick - still) r.samples.push({ t: s.tick - still, e: last.e });
      r.samples.push({ t: s.tick, e });
      if (r.samples.length > 12) r.samples.shift();
      r.lastSeen = now;
    }
  }

  /**
   * Advance by `ms` of real time with the player's intent. Runs fixed 50 ms steps: each is
   * predicted here and sent to the server (with the last three again, for loss).
   */
  update(ms: number, intent: { mx: number; mz: number; jump?: boolean; yaw?: number }): void {
    const decay = Math.exp(-ms / 100);
    this.smoothing.x *= decay;
    this.smoothing.y *= decay;
    this.smoothing.z *= decay;
    for (const r of this.channel.due(this.now())) {
      this.stats.resent++;
      this.send({ t: "rel", r: r.r, m: r.m });
    }
    if (!this.state || !this.terrain || this.status !== "online") return;
    this.acc += ms;
    let steps = 0;
    while (this.acc >= STEP_S * 1000 && steps < 5) {
      this.acc -= STEP_S * 1000;
      steps++;
      const input: StepInput = { seq: ++this.seq, mx: intent.mx, mz: intent.mz, jump: !!intent.jump, yaw: intent.yaw ?? 0 };
      this.state = toF32(stepPlayer(this.state, input, this.terrain));
      this.pending.push(input);
      if (this.pending.length > 200) this.pending.shift();
      const recent = this.pending.slice(-4).map(encodeInput);
      this.send({ t: "in", i: recent, ack: this.channel.ack, ping: this.now(), ...(this.deltas ? { sn: this.reader.confirmation() } : {}) });
    }
    if (this.acc > STEP_S * 1000 * 5) this.acc = 0;
    // Forget players not heard of for 1.5 s (they left interest).
    const now = this.now();
    for (const [id, r] of this.remotes) if (now - r.lastSeen > 1500) { this.remotes.delete(id); this.reader.forget(id); }
  }

  /** Dig or build. Applied locally at once; rolled back if the server rejects it. */
  edit(op: VoxelEdit["op"], x: number, y: number, z: number, r: number): number {
    const t: Tentative = { id: ++this.nextEditId, edit: { op, x, y, z, r } };
    this.tentative.push(t);
    if (this.terrain) this.terrain.tentative = this.tentative.map((e) => e.edit);
    this.stats.editsSent++;
    this.submit(t);
    return t.id;
  }

  private submit(t: Tentative): void {
    const m: ClientReliable = { k: "edit", id: t.id, op: t.edit.op, x: t.edit.x, y: t.edit.y, z: t.edit.z, r: t.edit.r, base: this.terrain?.edits.maxSeq ?? 0 };
    const r = this.channel.send(m, this.now());
    this.send({ t: "rel", r, m });
  }

  /** Remote players, interpolated `interpolationMs` behind the newest snapshot. */
  players(): RemotePlayer[] {
    const delayTicks = (this.options.interpolationMs ?? 150) / (STEP_S * 1000);
    const renderTick = this.serverTick + (this.now() - this.tickAt) / (STEP_S * 1000) - delayTicks;
    const out: RemotePlayer[] = [];
    for (const [id, r] of this.remotes) {
      const s = r.samples;
      let a = s[0]!, b = s[s.length - 1]!;
      for (let i = 0; i < s.length - 1; i++) if (s[i]!.t <= renderTick && s[i + 1]!.t >= renderTick) { a = s[i]!; b = s[i + 1]!; break; }
      const span = b.t - a.t;
      const k = span > 0 ? Math.max(0, Math.min(1, (renderTick - a.t) / span)) : 1;
      out.push({ id, x: a.e.x + (b.e.x - a.e.x) * k, y: a.e.y + (b.e.y - a.e.y) * k, z: a.e.z + (b.e.z - a.e.z) * k, yaw: b.e.yaw, flags: b.e.flags });
    }
    return out;
  }

  /** Committed plus tentative edits in the order the world applies them (for the renderer). */
  worldEdits(): VoxelEdit[] {
    return [...(this.terrain?.edits.all() ?? []), ...this.tentative.map((t) => t.edit)];
  }

  get pendingInputs(): number {
    return this.pending.length;
  }

  get tentativeEdits(): number {
    return this.tentative.length;
  }
}
