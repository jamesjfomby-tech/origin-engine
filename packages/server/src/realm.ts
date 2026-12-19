/**
 * The authoritative realm (slice 20). Transport-independent: the socket server feeds it
 * messages and sends what `tick()` returns, and tests can drive it directly.
 *
 * The realm owns:
 *  - movement and collision: clients send intent (a direction per 50 ms step), the realm
 *    runs the shared simulation; a client can never place itself;
 *  - voxel edits: validated, ordered by a sequence number, and applied by every client in
 *    that order, with conflict rules for overlapping edits;
 *  - progression: changed only by committed edits, durable before it is acknowledged;
 *  - interest: each client gets only nearby players (tiered rates, nearest first, capped)
 *    and only edits in its area, with the backlog of an area when it arrives there.
 */
import { randomHex, sha256Hex } from "./sha256.ts";
import { MOVE, SimTerrain, TICK_HZ, sanitizeInput, stepPlayer, type CommittedEdit, type PlayerState, type StepInput } from "../../networking/src/sim.ts";
import {
  DELTA_KIND,
  ENTITY_BYTES,
  HEADER_BYTES,
  PROTOCOL,
  ReliableChannel,
  editToWire,
  emptyProgression,
  toF32,
  writeHeader,
  type ClientReliable,
  type Progression,
  type ServerMessage,
  type ServerReliable,
  type WireEdit,
} from "../../networking/src/protocol.ts";
import { ClientView, EntityHistory } from "../../networking/src/delta.ts";
import type { VoxelSpec } from "../../voxel/src/field.ts";
import { MemoryStore, type PlayerRecord, type RealmImage, type Store } from "./store.ts";

export interface RealmOptions {
  spec: VoxelSpec;
  store?: Store;
  /** Players within this radius (m) are visible. */
  interestRadius?: number;
  /** Most players one client receives, nearest first. */
  visibleCap?: number;
  /** Distances (m) of the near and mid tiers: near every tick, mid every 2nd, far every 4th. */
  tiers?: [number, number];
  spawn?: [number, number];
  /** No edits within this radius of the spawn point. */
  protectRadius?: number;
  /** Accept a spawn position from the client (load tests only). */
  allowSpawnHint?: boolean;
  /** How long a disconnected player is kept in the world. */
  graceMs?: number;
  /** Compact the journal after this many records. */
  compactAfter?: number;
  reach?: number;
  editRate?: number;
  maxInputsPerTick?: number;
  /** Resend interval of the reliable channel. */
  resendMs?: number;
}

export interface Outgoing {
  json: ServerMessage[];
  snapshot: Uint8Array | null;
}

interface Player {
  rec: PlayerRecord;
  state: PlayerState;
  yaw: number;
  flags: number;
  flagsUntil: number;
  lastInput: number;
  queue: StepInput[];
  /** Inputs the player may still apply: refilled one per tick, so a client cannot run faster than real time. */
  inputBudget: number;
  connected: boolean;
  session: number;
  lastSeen: number;
  ping: number;
  channel: ReliableChannel<ServerReliable, ClientReliable>;
  out: ServerMessage[];
  cell: number;
  /** Per 32 m area: highest edit sequence already sent to this client. */
  sentEdits: Map<number, number>;
  editTokens: number;
  editTokensAt: number;
  results: Map<number, { ok: boolean; seq?: number; reason?: string }>;
  dirty: boolean;
  posSavedAt: number;
  /** When the newest unanswered input arrived (performance.now), for the latency metric. */
  inputAt: number;
  /** What this client has confirmed, when it reads delta snapshots. */
  view: ClientView | null;
}

const AREA = 32;
/** Area cell key as one number (cells within ±1,000 km of the origin). */
const cellKey = (cx: number, cz: number) => (cx + 0x8000) * 0x10000 + (cz + 0x8000);
const areaKey = (x: number, z: number) => cellKey(Math.floor(x / AREA), Math.floor(z / AREA));
const cellX = (k: number) => Math.floor(k / 0x10000) - 0x8000;
const cellZ = (k: number) => (k % 0x10000) - 0x8000;
const NO_CELL = -1;
const hashToken = (t: string) => sha256Hex(t);

export interface EditVerdict {
  ok: boolean;
  reason?: string;
}

export class Realm {
  readonly options: Required<Omit<RealmOptions, "store">>;
  readonly terrain: SimTerrain;
  readonly store: Store;
  readonly epoch = randomHex(6);
  tick = 0;
  private nextId: number;
  private editSeq: number;
  private records = new Map<number, PlayerRecord>();
  private byToken = new Map<string, number>();
  private live = new Map<number, Player>();
  private grid = new Map<number, Set<Player>>();
  private areaEdits = new Map<number, CommittedEdit[]>();
  private pendingEdits: { id: number; m: ClientReliable; session: number; at: number }[] = [];
  private entityBuf = new Uint8Array(0);
  private entityIndex = new Map<number, number>();
  private session = 0;
  readonly stats = {
    tickMs: [] as number[],
    commitMs: [] as number[],
    snapshotsSent: 0,
    bytesOut: 0,
    inputsApplied: 0,
    inputsDropped: 0,
    editsCommitted: 0,
    editsRejected: {} as Record<string, number>,
    reconnects: 0,
    resumedAfterRestart: 0,
    visible: [] as number[],
    /** Server side: from an input's arrival to the snapshot that carries its result. */
    inputServerMs: [] as number[],
    /** Server side: from an edit's arrival to its durable result being sent. */
    editServerMs: [] as number[],
  };

  constructor(o: RealmOptions) {
    this.options = {
      spec: o.spec,
      interestRadius: o.interestRadius ?? 96,
      visibleCap: o.visibleCap ?? 300,
      tiers: o.tiers ?? [24, 64],
      spawn: o.spawn ?? [0, 0],
      protectRadius: o.protectRadius ?? 8,
      allowSpawnHint: o.allowSpawnHint ?? false,
      graceMs: o.graceMs ?? 30000,
      compactAfter: o.compactAfter ?? 50000,
      reach: o.reach ?? 6,
      editRate: o.editRate ?? 4,
      maxInputsPerTick: o.maxInputsPerTick ?? 4,
      resendMs: o.resendMs ?? 250,
    };
    this.terrain = new SimTerrain(o.spec);
    this.store = o.store ?? new MemoryStore();
    const image = this.store.load();
    this.nextId = image.nextId;
    this.editSeq = image.editSeq;
    for (const e of image.edits) this.commitEditLocal(e);
    for (const p of image.players) {
      this.records.set(p.id, p);
      this.byToken.set(p.tokenHash, p.id);
    }
  }

  // ---------- sessions ----------

  /**
   * A client says hello. With a known token the player resumes (same id, position and
   * committed progression), also after a server restart. Returns the session number.
   */
  join(hello: { name: string; token?: string; spawn?: [number, number]; proto: number; d?: 0 | 1 }, now: number): { id: number; session: number; welcome: ServerMessage } | { refuse: string } {
    if (hello.proto !== PROTOCOL) return { refuse: `protocol ${hello.proto} is not ${PROTOCOL}` };
    const name = String(hello.name ?? "player").slice(0, 24);
    let token = typeof hello.token === "string" && /^[0-9a-f]{32}$/.test(hello.token) ? hello.token : null;
    let rec = token ? this.records.get(this.byToken.get(hashToken(token)) ?? -1) : undefined;
    let resumed = !!rec;
    if (!rec) {
      // A client may choose its own random token for its first hello, so that resending a
      // hello whose answer was lost resumes the same player instead of creating another.
      token ??= randomHex(16);
      resumed = false;
      rec = { id: this.nextId++, tokenHash: hashToken(token), name, progress: emptyProgression(), pos: null, results: [] };
      this.records.set(rec.id, rec);
      this.byToken.set(rec.tokenHash, rec.id);
    }
    let p = this.live.get(rec.id);
    if (p) {
      this.stats.reconnects++;
    } else {
      if (resumed) this.stats.resumedAfterRestart++;
      let state: PlayerState;
      if (rec.pos) state = { x: rec.pos[0], y: rec.pos[1], z: rec.pos[2], vx: 0, vy: 0, vz: 0, ground: false };
      else {
        const [sx, sz] = this.options.allowSpawnHint && Array.isArray(hello.spawn) && hello.spawn.every(Number.isFinite) ? hello.spawn : this.spawnPoint(rec.id);
        state = this.terrain.spawnAt(sx, sz);
      }
      p = {
        rec,
        state: toF32(state),
        yaw: 0,
        flags: 0,
        flagsUntil: 0,
        lastInput: 0,
        queue: [],
        inputBudget: this.options.maxInputsPerTick,
        connected: true,
        session: 0,
        lastSeen: now,
        ping: 0,
        channel: new ReliableChannel(this.options.resendMs),
        out: [],
        cell: NO_CELL,
        sentEdits: new Map(),
        editTokens: this.options.editRate,
        editTokensAt: now,
        results: new Map(rec.results),
        dirty: false,
        posSavedAt: now,
        inputAt: 0,
        view: null,
      };
      this.live.set(rec.id, p);
    }
    if (!rec.pos) {
      // A new player's record, spawn position included, is durable before the welcome.
      rec.pos = [p.state.x, p.state.y, p.state.z];
      this.store.append({ k: "player", p: rec }, true);
      this.store.commit();
    }
    // Every hello starts a fresh session: a new reliable channel, the area's edits sent
    // again from the start (the client may have lost them), inputs numbered from 0.
    p.session = ++this.session;
    p.connected = true;
    p.lastSeen = now;
    p.channel = new ReliableChannel(this.options.resendMs);
    p.out = [];
    p.queue = [];
    p.lastInput = 0;
    p.view = hello.d === 1 ? new ClientView() : null;
    p.sentEdits.clear();
    if (p.cell !== NO_CELL) this.grid.get(p.cell)?.delete(p);
    p.cell = NO_CELL;
    this.place(p);
    this.sendReliable(p, { k: "progress", p: rec.progress, reason: resumed ? "Resumed" : "New player" }, now);
    const welcome: ServerMessage = {
      t: "welcome",
      proto: PROTOCOL,
      id: rec.id,
      token: token!,
      spec: this.options.spec,
      state: p.state,
      lastInput: 0,
      progress: rec.progress,
      tickHz: TICK_HZ,
      resumed,
      serverEpoch: this.epoch,
      session: p.session,
      tick: this.tick,
    };
    return { id: rec.id, session: p.session, welcome };
  }

  private spawnPoint(id: number): [number, number] {
    const a = id * 2.399963, r = 2 + (id % 5);
    return [this.options.spawn[0] + Math.cos(a) * r, this.options.spawn[1] + Math.sin(a) * r];
  }

  /** The connection behind a session closed. The player stays for the grace period. */
  disconnect(id: number, session: number, now: number): void {
    const p = this.live.get(id);
    if (!p || p.session !== session) return;
    p.connected = false;
    p.lastSeen = now;
    this.savePos(p, now, true);
  }

  isCurrent(id: number, session: number): boolean {
    return this.live.get(id)?.session === session;
  }

  // ---------- input ----------

  inputs(id: number, session: number, list: StepInput[], ack: number, ping: number, now: number, held?: [number, number]): void {
    const p = this.live.get(id);
    if (!p || p.session !== session) return;
    p.lastSeen = now;
    p.ping = ping;
    if (!p.inputAt) p.inputAt = performance.now();
    p.channel.onAck(ack);
    if (held && p.view) p.view.confirm(held[0], held[1]);
    // Redundant copies of already applied inputs are ignored; new ones queue in order.
    for (const i of list) {
      if (i.seq <= p.lastInput || p.queue.some((q) => q.seq === i.seq)) continue;
      p.queue.push(sanitizeInput(i));
    }
    p.queue.sort((a, b) => a.seq - b.seq);
    if (p.queue.length > 40) {
      this.stats.inputsDropped += p.queue.length - 40;
      p.queue.splice(0, p.queue.length - 40);
    }
  }

  ack(id: number, session: number, ack: number): void {
    const p = this.live.get(id);
    if (p && p.session === session) p.channel.onAck(ack);
  }

  reliable(id: number, session: number, r: number, m: ClientReliable, now: number): void {
    const p = this.live.get(id);
    if (!p || p.session !== session) return;
    p.lastSeen = now;
    for (const msg of p.channel.receive(r, m)) this.pendingEdits.push({ id, m: msg, session, at: performance.now() });
  }

  // ---------- edits ----------

  /** The rules an edit must pass. Overlapping edits that do not commute (a dig and a build) conflict unless the author had seen the earlier one. */
  checkEdit(p: Player, m: ClientReliable, now: number): EditVerdict {
    const { x, y, z, r } = m;
    if (![x, y, z, r, m.base].every((v) => typeof v === "number" && Number.isFinite(v))) return { ok: false, reason: "malformed" };
    if (m.op !== "remove" && m.op !== "add") return { ok: false, reason: "malformed" };
    if (r < 0.5 || r > 3) return { ok: false, reason: "size" };
    const [sx, sz] = this.options.spawn;
    if (Math.hypot(x - sx, z - sz) < this.options.protectRadius + r) return { ok: false, reason: "protected" };
    const s = p.state;
    if (Math.hypot(x - s.x, y - (s.y + 1.6), z - s.z) > this.options.reach + r) return { ok: false, reason: "reach" };
    if (y < this.terrain.field.height(x, z) - 60) return { ok: false, reason: "depth" };
    // Rate: a token bucket of editRate per second.
    p.editTokens = Math.min(this.options.editRate, p.editTokens + ((now - p.editTokensAt) / 1000) * this.options.editRate);
    p.editTokensAt = now;
    if (p.editTokens < 1) return { ok: false, reason: "rate" };
    if (m.op === "add") {
      if (p.rec.progress.ore < 1) return { ok: false, reason: "no ore" };
      // Never build inside anyone: that would trap them or push them through the ground.
      for (const q of this.live.values()) {
        const dy = Math.max(q.state.y, Math.min(y, q.state.y + MOVE.height)) - y;
        if (Math.hypot(q.state.x - x, dy, q.state.z - z) < r + MOVE.radius + 0.1) return { ok: false, reason: "occupied" };
      }
    }
    for (const e of this.terrain.edits.inBox([x - r, y - r, z - r], [x + r, y + r, z + r])) {
      if (e.seq <= m.base || e.author === p.rec.id || e.op === m.op) continue;
      if (Math.hypot(e.x - x, e.y - y, e.z - z) < e.r + r) return { ok: false, reason: "conflict" };
    }
    return { ok: true };
  }

  private commitEditLocal(e: CommittedEdit): void {
    this.terrain.edits.add(e);
    const k = areaKey(e.x, e.z);
    let list = this.areaEdits.get(k);
    if (!list) this.areaEdits.set(k, (list = []));
    list.push(e);
  }

  private processEdits(now: number): void {
    const committed: CommittedEdit[] = [];
    const answered: { p: Player; id: number; at: number }[] = [];
    for (const { id, m, session, at } of this.pendingEdits) {
      const p = this.live.get(id);
      if (!p || p.session !== session) continue;
      const known = p.results.get(m.id);
      if (known) {
        // A resend of an edit already decided (after a reconnect or restart): same answer.
        this.sendReliable(p, { k: "result", id: m.id, ...known }, now);
        continue;
      }
      const v = this.checkEdit(p, m, now);
      let result: { ok: boolean; seq?: number; reason?: string };
      if (v.ok) {
        p.editTokens -= 1;
        const e: CommittedEdit = { seq: ++this.editSeq, op: m.op, x: m.x, y: m.y, z: m.z, r: m.r, author: p.rec.id };
        this.commitEditLocal(e);
        this.store.append({ k: "edit", e }, true);
        committed.push(e);
        const prog = p.rec.progress;
        if (m.op === "remove") {
          prog.digs++;
          prog.ore += m.y < this.terrain.field.height(m.x, m.z) - 8 ? 2 : 1;
        } else {
          prog.builds++;
          prog.ore -= 1;
        }
        if (prog.digs >= 1) prog.quests["first-dig"] = "done";
        if (prog.digs >= 10) prog.quests["miner"] = "done";
        if (prog.builds >= 1) prog.quests["builder"] = "done";
        p.flags = m.op === "remove" ? 1 : 2;
        p.flagsUntil = now + 400;
        result = { ok: true, seq: e.seq };
        this.stats.editsCommitted++;
      } else {
        result = { ok: false, reason: v.reason };
        this.stats.editsRejected[v.reason!] = (this.stats.editsRejected[v.reason!] ?? 0) + 1;
      }
      p.results.set(m.id, result);
      if (p.results.size > 256) p.results.delete(p.results.keys().next().value!);
      p.rec.results = [...p.results];
      this.store.append({ k: "player", p: p.rec }, true);
      answered.push({ p, id: m.id, at });
    }
    this.pendingEdits = [];
    if (!answered.length) return;

    // Group commit: everything decided this tick becomes durable before anyone hears of it.
    this.stats.commitMs.push(this.store.commit());
    const sentAt = performance.now();
    for (const { p, id, at } of answered) {
      this.stats.editServerMs.push(sentAt - at);
      const res = p.results.get(id)!;
      this.sendReliable(p, { k: "result", id, ...res }, now);
      if (res.ok) this.sendReliable(p, { k: "progress", p: p.rec.progress, reason: "Edit committed" }, now);
    }
    // Committed edits go to every client whose area holds them.
    for (const e of committed) {
      const k = areaKey(e.x, e.z);
      for (const q of this.playersNearArea(k)) {
        if ((q.sentEdits.get(k) ?? 0) < e.seq) {
          q.sentEdits.set(k, e.seq);
          this.queueEdits(q, [editToWire(e)]);
        }
      }
    }
  }

  private pendingWire = new Map<number, WireEdit[]>();
  private queueEdits(p: Player, list: WireEdit[]): void {
    const cur = this.pendingWire.get(p.rec.id);
    if (cur) cur.push(...list);
    else this.pendingWire.set(p.rec.id, [...list]);
  }

  private sendReliable(p: Player, m: ServerReliable, now: number): void {
    const r = p.channel.send(m, now);
    p.out.push({ t: "rel", r, s: p.session, m });
  }

  // ---------- interest ----------

  private areaWindow(): number {
    return Math.ceil(this.options.interestRadius / AREA);
  }

  private place(p: Player): void {
    const k = areaKey(p.state.x, p.state.z);
    if (k === p.cell) return;
    if (p.cell !== NO_CELL) this.grid.get(p.cell)?.delete(p);
    let set = this.grid.get(k);
    if (!set) this.grid.set(k, (set = new Set()));
    set.add(p);
    p.cell = k;
    // Arriving in new areas: send their edit backlog.
    const cx = cellX(k), cz = cellZ(k);
    const w = this.areaWindow();
    const backlog: WireEdit[] = [];
    for (let dx = -w; dx <= w; dx++)
      for (let dz = -w; dz <= w; dz++) {
        const a = cellKey(cx + dx, cz + dz);
        const list = this.areaEdits.get(a);
        if (!list?.length) continue;
        const sent = p.sentEdits.get(a) ?? 0;
        if (list[list.length - 1]!.seq <= sent) continue;
        for (const e of list) if (e.seq > sent) backlog.push(editToWire(e));
        p.sentEdits.set(a, list[list.length - 1]!.seq);
      }
    if (backlog.length) this.queueEdits(p, backlog);
  }

  private playersNearArea(k: number): Player[] {
    const cx = cellX(k), cz = cellZ(k);
    const w = this.areaWindow();
    const out: Player[] = [];
    for (let dx = -w; dx <= w; dx++)
      for (let dz = -w; dz <= w; dz++) {
        const set = this.grid.get(cellKey(cx + dx, cz + dz));
        if (set) for (const p of set) if (p.connected) out.push(p);
      }
    return out;
  }

  /** Players a client should see this tick: in radius, nearest first, capped, at the rate of their tier. */
  visibleTo(p: Player): Player[] {
    const R2 = this.options.interestRadius ** 2;
    const [near, mid] = this.options.tiers;
    const near2 = near * near, mid2 = mid * mid;
    const cand: { q: Player; d: number }[] = [];
    const px = p.state.x, pz = p.state.z;
    for (const q of this.playersNearArea(p.cell)) {
      if (q === p) continue;
      const dx = q.state.x - px, dz = q.state.z - pz;
      const d = dx * dx + dz * dz; // squared distance
      if (d <= R2) cand.push({ q, d });
    }
    if (cand.length > this.options.visibleCap) {
      cand.sort((a, b) => a.d - b.d);
      cand.length = this.options.visibleCap;
    }
    const out: Player[] = [];
    this.periods.length = 0;
    for (const { q, d } of cand) {
      const every = d <= near2 ? 1 : d <= mid2 ? 2 : 4;
      if ((this.tick + q.rec.id) % every === 0) { out.push(q); this.periods.push(every); }
    }
    this.lastVisibleCount.set(p.rec.id, cand.length);
    return out;
  }
  /** How often each player of the last visibleTo() is looked at, in ticks. */
  private periods: number[] = [];
  private history = new EntityHistory();
  private deltaBuf = new Uint8Array(1 << 14);
  private lastVisibleCount = new Map<number, number>();

  /** Interest-set sizes over connected players, as of the last tick. */
  visibleStats(): { n: number; min: number; p5: number; p50: number; max: number } {
    const v: number[] = [];
    for (const p of this.live.values()) if (p.connected) v.push(this.lastVisibleCount.get(p.rec.id) ?? 0);
    v.sort((a, b) => a - b);
    const q = (f: number) => (v.length ? v[Math.min(v.length - 1, Math.floor(f * v.length))]! : 0);
    return { n: v.length, min: v[0] ?? 0, p5: q(0.05), p50: q(0.5), max: v[v.length - 1] ?? 0 };
  }

  /** How many players are in a client's interest set (all tiers), as of the last tick. */
  visibleCount(id: number): number {
    return this.lastVisibleCount.get(id) ?? 0;
  }

  // ---------- the tick ----------

  /** Advance one tick and return what to send to each connected session. */
  step(now: number): Map<number, Outgoing> {
    const t0 = performance.now();
    this.tick++;

    // 1. Movement: each player applies its queued inputs in order, as many as real time allows.
    for (const p of this.live.values()) {
      p.inputBudget = Math.min(this.options.maxInputsPerTick, p.inputBudget + 1);
      while (p.queue.length && p.inputBudget >= 1) {
        const i = p.queue.shift()!;
        p.state = toF32(stepPlayer(p.state, i, this.terrain));
        p.yaw = i.yaw;
        p.lastInput = i.seq;
        p.inputBudget--;
        this.stats.inputsApplied++;
        p.dirty = true;
      }
      if (p.flags && now > p.flagsUntil) p.flags = 0;
      this.place(p);
    }

    // 2. Edits in arrival order, then one durable commit.
    this.processEdits(now);

    // 3. Drop players whose grace ran out; save positions now and then (not fsynced).
    for (const p of [...this.live.values()]) {
      if (!p.connected && now - p.lastSeen > this.options.graceMs) {
        this.savePos(p, now, true);
        this.grid.get(p.cell)?.delete(p);
        this.live.delete(p.rec.id);
        this.history.drop(p.rec.id);
        continue;
      }
      if (p.dirty && now - p.posSavedAt > 1000) this.savePos(p, now, false);
    }
    this.store.commit();
    if ((this.store as { journalLines?: number }).journalLines! > this.options.compactAfter) this.store.compact(this.image());

    // 4. Entities, each written once.
    const ids = [...this.live.keys()];
    if (this.entityBuf.byteLength < ids.length * ENTITY_BYTES) this.entityBuf = new Uint8Array(ids.length * ENTITY_BYTES * 2);
    const ev = new DataView(this.entityBuf.buffer);
    this.entityIndex.clear();
    this.history.begin(this.tick);
    ids.forEach((id, i) => {
      const p = this.live.get(id)!;
      const at = i * ENTITY_BYTES;
      ev.setUint32(at, id, true);
      ev.setFloat32(at + 4, p.state.x, true);
      ev.setFloat32(at + 8, p.state.y, true);
      ev.setFloat32(at + 12, p.state.z, true);
      ev.setUint8(at + 16, Math.round(((((p.yaw / (2 * Math.PI)) % 1) + 1) % 1) * 256) & 255);
      ev.setUint8(at + 17, p.flags);
      this.entityIndex.set(id, at);
      this.history.put(id, p.state.x, p.state.y, p.state.z, p.yaw, p.flags);
    });

    // 5. Per client: snapshot, edits, resends.
    const out = new Map<number, Outgoing>();
    for (const p of this.live.values()) {
      if (!p.connected) continue;
      const wire = this.pendingWire.get(p.rec.id);
      if (wire) {
        for (let i = 0; i < wire.length; i += 200) this.sendReliable(p, { k: "edits", list: wire.slice(i, i + 200) }, now);
      }
      for (const r of p.channel.due(now)) p.out.push({ t: "rel", r: r.r, s: p.session, m: r.m });
      const vis = this.visibleTo(p);
      const snap = p.view ? this.deltaSnapshot(p, vis) : this.wholeSnapshot(p, vis);
      out.set(p.session, { json: p.out, snapshot: snap });
      if (p.inputAt) {
        this.stats.inputServerMs.push(performance.now() - p.inputAt);
        p.inputAt = 0;
      }
      p.out = [];
      this.stats.snapshotsSent++;
      this.stats.bytesOut += snap.byteLength;
    }
    this.pendingWire.clear();
    if (this.stats.tickMs.length >= 72000) this.stats.tickMs.splice(0, 36000);
    if (this.stats.inputServerMs.length >= 400000) this.stats.inputServerMs.splice(0, 200000);
    this.stats.tickMs.push(performance.now() - t0);
    return out;
  }

  private wholeSnapshot(p: Player, vis: Player[]): Uint8Array {
    const snap = new Uint8Array(HEADER_BYTES + vis.length * ENTITY_BYTES);
    writeHeader(new DataView(snap.buffer), { tick: this.tick, lastInput: p.lastInput, ack: p.channel.ack, ping: p.ping, you: p.state }, vis.length);
    vis.forEach((q, i) => {
      const at = this.entityIndex.get(q.rec.id)!;
      snap.set(this.entityBuf.subarray(at, at + ENTITY_BYTES), HEADER_BYTES + i * ENTITY_BYTES);
    });
    return snap;
  }

  private deltaSnapshot(p: Player, vis: Player[]): Uint8Array {
    if (this.deltaBuf.length < HEADER_BYTES + vis.length * 20) this.deltaBuf = new Uint8Array((HEADER_BYTES + vis.length * 20) * 2);
    const out = this.deltaBuf;
    let at = HEADER_BYTES, n = 0;
    p.view!.begin(this.history);
    for (let i = 0; i < vis.length; i++) {
      const end = p.view!.write(this.history, this.history.slot(vis[i]!.rec.id), this.periods[i]!, out, at);
      if (end > at) n++;
      at = end;
    }
    const snap = out.slice(0, at);
    writeHeader(new DataView(snap.buffer), { tick: this.tick, lastInput: p.lastInput, ack: p.channel.ack, ping: p.ping, you: p.state }, n, DELTA_KIND);
    return snap;
  }

  private savePos(p: Player, now: number, durable: boolean): void {
    p.rec.pos = [p.state.x, p.state.y, p.state.z];
    p.posSavedAt = now;
    p.dirty = false;
    this.store.append({ k: "pos", id: p.rec.id, pos: p.rec.pos }, durable);
  }

  image(): RealmImage {
    for (const p of this.live.values()) p.rec.pos = [p.state.x, p.state.y, p.state.z];
    return { version: 1, nextId: this.nextId, editSeq: this.editSeq, edits: this.terrain.edits.all(), players: [...this.records.values()] };
  }

  /** Flush everything (graceful shutdown). */
  close(): void {
    for (const p of this.live.values()) this.savePos(p, 0, true);
    this.store.commit();
    this.store.close();
  }

  // ---------- inspection ----------

  player(id: number): { state: PlayerState; progress: Progression; connected: boolean; lastInput: number } | null {
    const p = this.live.get(id);
    if (p) return { state: p.state, progress: p.rec.progress, connected: p.connected, lastInput: p.lastInput };
    const r = this.records.get(id);
    return r ? { state: { x: r.pos?.[0] ?? 0, y: r.pos?.[1] ?? 0, z: r.pos?.[2] ?? 0, vx: 0, vy: 0, vz: 0, ground: true }, progress: r.progress, connected: false, lastInput: 0 } : null;
  }

  get counts(): { live: number; connected: number; records: number; edits: number } {
    let connected = 0;
    for (const p of this.live.values()) if (p.connected) connected++;
    return { live: this.live.size, connected, records: this.records.size, edits: this.terrain.edits.size };
  }

  /** Order-independent fingerprint of the committed world (to compare clients with the server). */
  worldHash(): string {
    return hashEdits(this.terrain.edits.all());
  }
}

export function hashEdits(edits: readonly CommittedEdit[]): string {
  let text = "";
  for (const e of [...edits].sort((a, b) => a.seq - b.seq)) text += `${e.seq}|${e.op}|${e.x}|${e.y}|${e.z}|${e.r}|${e.author};`;
  return sha256Hex(text).slice(0, 16);
}
