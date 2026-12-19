/**
 * Wire protocol for the authoritative realm (slice 20).
 *
 * The protocol assumes an unreliable link, so the same messages work over WebSocket, and
 * over a datagram transport where messages can be lost or reordered:
 *  - inputs carry the last few steps again, so a lost message loses nothing;
 *  - snapshots carry full state for the players in interest, or, for a client that asks, what
 *    changed since a snapshot it has confirmed (delta.ts);
 *  - edits, edit results and progression travel on a reliable channel: numbered messages,
 *    a cumulative ack, resend after a timeout, delivery in order.
 *
 * Control messages are JSON text. Snapshots, the bulk of the traffic, are binary.
 */
import type { DeltaEntity, DeltaReader } from "./delta.ts";
import type { PlayerState, StepInput } from "./sim.ts";
import type { VoxelEdit, VoxelSpec } from "../../voxel/src/field.ts";

export const PROTOCOL = 1;

export interface Progression {
  ore: number;
  digs: number;
  builds: number;
  quests: Record<string, "done">;
}

export const emptyProgression = (): Progression => ({ ore: 0, digs: 0, builds: 0, quests: {} });

/** Reliable payloads, server to client. */
export type ServerReliable =
  | { k: "edits"; list: WireEdit[] }
  | { k: "result"; id: number; ok: boolean; seq?: number; reason?: string }
  | { k: "progress"; p: Progression; reason: string };

/** Reliable payloads, client to server. */
export type ClientReliable = { k: "edit"; id: number; op: VoxelEdit["op"]; x: number; y: number; z: number; r: number; base: number };

/** [seq, op (0 remove, 1 add), x, y, z, r, author] */
export type WireEdit = [number, 0 | 1, number, number, number, number, number];

export type ClientMessage =
  | { t: "hello"; proto: number; name: string; token?: string; spawn?: [number, number]; /** 1: can read delta snapshots. */ d?: 0 | 1 }
  /** `sn`: the newest snapshot held and a mask of the 32 before it (delta snapshots only). */
  | { t: "in"; i: [number, number, number, 0 | 1, number][]; ack: number; ping: number; sn?: [number, number] }
  | { t: "rel"; r: number; m: ClientReliable }
  | { t: "ack"; ack: number }
  | { t: "bye" };

export type ServerMessage =
  /**
   * `session` numbers this connection's session and `tick` is the last tick before it began.
   * Reliable messages carry their session (`s`): a link that reorders can deliver one ahead of
   * its welcome, or one from a session the client has since left, and the client must not
   * consume either (the server resends what is not acknowledged).
   */
  | { t: "welcome"; proto: number; id: number; token: string; spec: VoxelSpec; state: PlayerState; lastInput: number; progress: Progression; tickHz: number; resumed: boolean; serverEpoch: string; session: number; tick: number }
  | { t: "rel"; r: number; s: number; m: ServerReliable }
  | { t: "ack"; ack: number }
  | { t: "refuse"; reason: string };

export const encodeInput = (i: StepInput): [number, number, number, 0 | 1, number] => [i.seq, round3(i.mx), round3(i.mz), i.jump ? 1 : 0, round3(i.yaw)];
export const decodeInput = (a: unknown): StepInput | null => {
  if (!Array.isArray(a) || a.length < 5) return null;
  const [seq, mx, mz, jump, yaw] = a as number[];
  if (![seq, mx, mz, yaw].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  return { seq: seq! >>> 0, mx: mx!, mz: mz!, jump: jump === 1, yaw: yaw! };
};
const round3 = (v: number) => Math.round(v * 1000) / 1000;

export const editToWire = (e: VoxelEdit & { seq: number; author: number }): WireEdit => [e.seq, e.op === "add" ? 1 : 0, e.x, e.y, e.z, e.r, e.author];
export const editFromWire = (w: WireEdit) => ({ seq: w[0], op: (w[1] ? "add" : "remove") as VoxelEdit["op"], x: w[2], y: w[3], z: w[4], r: w[5], author: w[6] });

/**
 * Binary snapshot.
 * Header (52 bytes):
 *   u8  kind (1)        u8  flags (bit0: you are on the ground)   u16 entity count
 *   u32 tick            u32 last input seq applied to you          u32 reliable ack (yours)
 *   f64 ping echo (client clock)
 *   f32 x, y, z, vx, vy, vz (your authoritative state)
 * Entities (ENTITY_BYTES each):
 *   u32 id  f32 x  f32 y  f32 z  u8 yaw (256 steps)  u8 flags (bit0 digging, bit1 building)
 */
export const SNAPSHOT_KIND = 1;
/** Same header; the entities are the records of delta.ts. */
export const DELTA_KIND = 2;
export const HEADER_BYTES = 52;
export const ENTITY_BYTES = 18;

export interface SnapshotEntity {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  flags: number;
}

export interface Snapshot {
  tick: number;
  lastInput: number;
  ack: number;
  ping: number;
  you: PlayerState;
  entities: (SnapshotEntity | DeltaEntity)[];
}

/** Write one entity into a buffer (the server writes each player once per tick and copies it). */
export function writeEntity(view: DataView, at: number, e: SnapshotEntity): void {
  view.setUint32(at, e.id, true);
  view.setFloat32(at + 4, e.x, true);
  view.setFloat32(at + 8, e.y, true);
  view.setFloat32(at + 12, e.z, true);
  view.setUint8(at + 16, Math.round(((((e.yaw / (2 * Math.PI)) % 1) + 1) % 1) * 256) & 255);
  view.setUint8(at + 17, e.flags & 255);
}

export function writeHeader(view: DataView, s: Omit<Snapshot, "entities">, count: number, kind = SNAPSHOT_KIND): void {
  view.setUint8(0, kind);
  view.setUint8(1, s.you.ground ? 1 : 0);
  view.setUint16(2, count, true);
  view.setUint32(4, s.tick, true);
  view.setUint32(8, s.lastInput, true);
  view.setUint32(12, s.ack, true);
  view.setFloat64(16, s.ping, true);
  const y = s.you;
  // Authoritative state is sent as f32; the server keeps its own state rounded to f32 too,
  // so client replay starts from exactly the state the server continues from.
  view.setFloat32(24, y.x, true);
  view.setFloat32(28, y.y, true);
  view.setFloat32(32, y.z, true);
  view.setFloat32(36, y.vx, true);
  view.setFloat32(40, y.vy, true);
  view.setFloat32(44, y.vz, true);
  view.setUint32(48, 0, true);
}

export function encodeSnapshot(s: Snapshot): Uint8Array {
  const buf = new Uint8Array(HEADER_BYTES + s.entities.length * ENTITY_BYTES);
  const view = new DataView(buf.buffer);
  writeHeader(view, s, s.entities.length);
  s.entities.forEach((e, i) => writeEntity(view, HEADER_BYTES + i * ENTITY_BYTES, e));
  return buf;
}

/** Reads a snapshot; a delta one needs the reader that holds this client's states. */
export function decodeSnapshot(data: ArrayBuffer | Uint8Array, reader?: DeltaReader): Snapshot | null {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (u8.byteLength < HEADER_BYTES) return null;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const kind = view.getUint8(0), count = view.getUint16(2, true);
  let entities: Snapshot["entities"] = [];
  if (kind === DELTA_KIND) {
    const read = reader?.read(view, HEADER_BYTES, count, view.getUint32(4, true));
    if (!read) return null;
    entities = read;
  } else if (kind !== SNAPSHOT_KIND || u8.byteLength < HEADER_BYTES + count * ENTITY_BYTES) return null;
  else for (let i = 0; i < count; i++) {
    const at = HEADER_BYTES + i * ENTITY_BYTES;
    entities.push({
      id: view.getUint32(at, true),
      x: view.getFloat32(at + 4, true),
      y: view.getFloat32(at + 8, true),
      z: view.getFloat32(at + 12, true),
      yaw: (view.getUint8(at + 16) / 256) * 2 * Math.PI,
      flags: view.getUint8(at + 17),
    });
  }
  return {
    tick: view.getUint32(4, true),
    lastInput: view.getUint32(8, true),
    ack: view.getUint32(12, true),
    ping: view.getFloat64(16, true),
    you: {
      x: view.getFloat32(24, true),
      y: view.getFloat32(28, true),
      z: view.getFloat32(32, true),
      vx: view.getFloat32(36, true),
      vy: view.getFloat32(40, true),
      vz: view.getFloat32(44, true),
      ground: (view.getUint8(1) & 1) === 1,
    },
    entities,
  };
}

/** Round a state to what an f32 snapshot carries. */
export function toF32(s: PlayerState): PlayerState {
  const f = Math.fround;
  return { x: f(s.x), y: f(s.y), z: f(s.z), vx: f(s.vx), vy: f(s.vy), vz: f(s.vz), ground: s.ground };
}

/**
 * Reliable, ordered channel over an unreliable link. The sender numbers messages from 1 and
 * resends any not yet acknowledged; the receiver delivers in order and acknowledges the
 * highest contiguous number. Duplicates are dropped.
 */
export class ReliableChannel<Out, In> {
  private nextOut = 1;
  private unacked = new Map<number, { m: Out; sentAt: number; tries: number }>();
  private received = 0;
  private early = new Map<number, In>();
  resendMs: number;
  resent = 0;

  constructor(resendMs = 250) {
    this.resendMs = resendMs;
  }

  /** Queue a message; returns its number. The caller sends {r, m} now. */
  send(m: Out, now: number): number {
    const r = this.nextOut++;
    this.unacked.set(r, { m, sentAt: now, tries: 1 });
    return r;
  }

  /** Messages due for resending. */
  due(now: number): { r: number; m: Out }[] {
    const out: { r: number; m: Out }[] = [];
    for (const [r, u] of this.unacked) {
      if (now - u.sentAt >= this.resendMs * Math.min(4, u.tries)) {
        u.sentAt = now;
        u.tries++;
        this.resent++;
        out.push({ r, m: u.m });
      }
    }
    return out;
  }

  /** All unacknowledged messages (to send again at once after a reconnect). */
  pending(): { r: number; m: Out }[] {
    return [...this.unacked].map(([r, u]) => ({ r, m: u.m }));
  }

  onAck(ack: number): void {
    for (const r of this.unacked.keys()) if (r <= ack) this.unacked.delete(r);
  }

  /** Accept an incoming message; returns the messages now deliverable, in order. */
  receive(r: number, m: In): In[] {
    if (r <= this.received || this.early.has(r)) return [];
    this.early.set(r, m);
    const out: In[] = [];
    while (this.early.has(this.received + 1)) {
      out.push(this.early.get(this.received + 1)!);
      this.early.delete(this.received + 1);
      this.received++;
    }
    return out;
  }

  /** Cumulative ack to send to the other side. */
  get ack(): number {
    return this.received;
  }

  get inFlight(): number {
    return this.unacked.size;
  }
}
