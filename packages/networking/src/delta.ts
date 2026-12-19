/**
 * Snapshot deltas (spec section 25.2): only what changed, in as few bytes as it takes.
 *
 * Built for links that lose and reorder. Nothing depends on the previous snapshot having
 * arrived: the client says which snapshots it has, and each player is written against a state
 * that client has confirmed. A lost snapshot costs a slightly larger next one, never an error.
 *
 *  - A player whose state is the one the client confirmed is left out, and named again every
 *    REFRESH ticks so that the client can tell "standing still" from "gone".
 *  - Positions are whole steps of 1/64 m. A player's own state stays exact (the snapshot's
 *    header), so prediction and collision are untouched: this is how others are shown.
 *  - What changed since a given tick is the same for every client, so it is written once per
 *    tick and copied.
 *
 * One player:
 *   u8 flags: 1 x   2 y   4 z   8 facing   16 doing   32 wide steps (i16, not i8)
 *             64, 128: stood still until 1, 2 or 4 ticks ago (0: did not)
 *   varint id
 *   u8 ticks back to the base, then the marked fields as steps from it; or 0 for a whole
 *   state: 3 × i32, u8 facing, u8 doing
 */
import type { SnapshotEntity } from "./protocol.ts";

export const POSITION_STEPS = 64;
/** A player left out for this many ticks is named again (the client forgets after 30). */
export const REFRESH = 10;
/** A base is used only while the client surely still holds that player. */
const FRESH = 20;
const HISTORY = 64;
const FIELDS = 5;
const MAX_RECORD = 20;
const WIDE = 32;

const facing = (yaw: number) => Math.round(((((yaw / (2 * Math.PI)) % 1) + 1) % 1) * 256) & 255;

/** Every player's recent states, and their records for this tick, shared by all clients. */
export class EntityHistory {
  tick = 0;
  private capacity = 0;
  /** slot × HISTORY × FIELDS: x, y, z in steps, facing, doing. */
  private state = new Int32Array(0);
  private ids = new Uint32Array(0);
  /** First tick of the slot's present owner, and the last tick its state changed. */
  since = new Int32Array(0);
  changedAt = new Int32Array(0);
  private free: number[] = [];
  private slots = new Map<number, number>();
  private bytes = new Uint8Array(1 << 14);
  private view = new DataView(this.bytes.buffer);
  private used = 0;
  /** slot × HISTORY: where the record against a base that many ticks old is, if written this tick. */
  private recordAt = new Int32Array(0);
  private recordTick = new Int32Array(0);

  begin(tick: number): void {
    this.tick = tick;
    this.used = 0;
  }

  /** States a player's state for this tick. Every player, every tick. */
  put(id: number, x: number, y: number, z: number, yaw: number, flags: number): void {
    let slot = this.slots.get(id), s = this.state;
    const fresh = slot === undefined;
    if (slot === undefined) {
      if (!this.free.length) this.grow();
      slot = this.free.pop()!;
      s = this.state;
      this.slots.set(id, slot);
      this.ids[slot] = id;
      this.since[slot] = this.tick;
    }
    const at = (slot * HISTORY + (this.tick % HISTORY)) * FIELDS, before = (slot * HISTORY + ((this.tick + HISTORY - 1) % HISTORY)) * FIELDS;
    s[at] = Math.round(x * POSITION_STEPS);
    s[at + 1] = Math.round(y * POSITION_STEPS);
    s[at + 2] = Math.round(z * POSITION_STEPS);
    s[at + 3] = facing(yaw);
    s[at + 4] = flags & 255;
    if (fresh || s[at] !== s[before] || s[at + 1] !== s[before + 1] || s[at + 2] !== s[before + 2] || s[at + 3] !== s[before + 3] || s[at + 4] !== s[before + 4]) this.changedAt[slot] = this.tick;
  }

  drop(id: number): void {
    const slot = this.slots.get(id);
    if (slot === undefined) return;
    this.slots.delete(id);
    this.free.push(slot);
  }

  slot(id: number): number {
    return this.slots.get(id) ?? -1;
  }

  get size(): number {
    return this.capacity;
  }

  /** Copies a player's record against `base` (or whole) to `out` and returns where it ends. */
  write(slot: number, base: number, still: number, out: Uint8Array, at: number): number {
    const age = base >= this.since[slot]! && base < this.tick && this.tick - base < HISTORY ? this.tick - base : 0;
    const key = slot * HISTORY + age;
    if (this.recordTick[key] !== this.tick) {
      this.recordTick[key] = this.tick;
      this.recordAt[key] = this.record(slot, age);
    }
    const from = this.recordAt[key]!, b = this.bytes, n = b[from]!;
    for (let i = 1; i <= n; i++) out[at + i - 1] = b[from + i]!;
    out[at]! |= still << 6;
    return at + n;
  }

  /** Length byte, then the record. */
  private record(slot: number, age: number): number {
    if (this.used + MAX_RECORD > this.bytes.length) {
      const b = new Uint8Array(this.bytes.length * 2);
      b.set(this.bytes);
      this.bytes = b;
      this.view = new DataView(b.buffer);
    }
    const from = this.used, v = this.view, s = this.state;
    const now = (slot * HISTORY + (this.tick % HISTORY)) * FIELDS;
    let at = from + 2, id = this.ids[slot]!;
    while (id > 127) { v.setUint8(at++, (id & 127) | 128); id = Math.floor(id / 128); }
    v.setUint8(at++, id);
    v.setUint8(at++, age);
    let flags = 0;
    if (!age) {
      for (let k = 0; k < 3; k++, at += 4) v.setInt32(at, s[now + k]!, true);
      v.setUint8(at++, s[now + 3]!);
      v.setUint8(at++, s[now + 4]!);
    } else {
      const base = (slot * HISTORY + ((this.tick - age) % HISTORY)) * FIELDS;
      let far = 0;
      for (let k = 0; k < 3; k++) {
        const d = s[now + k]! - s[base + k]!;
        if (d) flags |= 1 << k;
        far = Math.max(far, d < 0 ? -d - 1 : d);
      }
      // Further than 512 m in a few ticks is a jump across the map: send it whole.
      if (far > 32767) return this.record(slot, 0);
      if (far > 127) flags |= WIDE;
      for (let k = 0; k < 3; k++) {
        if (!(flags & (1 << k))) continue;
        const d = s[now + k]! - s[base + k]!;
        if (flags & WIDE) { v.setInt16(at, d, true); at += 2; } else v.setInt8(at++, d);
      }
      for (let k = 3; k < 5; k++) if (s[now + k] !== s[base + k]) { flags |= 1 << k; v.setUint8(at++, s[now + k]!); }
    }
    v.setUint8(from + 1, flags);
    v.setUint8(from, at - from - 1);
    this.used = at;
    return from;
  }

  private grow(): void {
    const from = this.capacity, n = Math.max(64, from * 2);
    const state = new Int32Array(n * HISTORY * FIELDS), ids = new Uint32Array(n), since = new Int32Array(n), changedAt = new Int32Array(n);
    const recordAt = new Int32Array(n * HISTORY), recordTick = new Int32Array(n * HISTORY);
    state.set(this.state); ids.set(this.ids); since.set(this.since); changedAt.set(this.changedAt);
    recordAt.set(this.recordAt); recordTick.set(this.recordTick);
    this.state = state; this.ids = ids; this.since = since; this.changedAt = changedAt; this.recordAt = recordAt; this.recordTick = recordTick;
    this.capacity = n;
    for (let s = n - 1; s >= from; s--) this.free.push(s);
  }
}

const SENT = 32;

/** What one client has confirmed, per player. */
export class ClientView {
  private base = new Int32Array(0);
  private lastSent = new Int32Array(0);
  private sentTick = new Int32Array(SENT).fill(-1);
  private sent: number[][] = Array.from({ length: SENT }, () => []);
  private current: number[] = [];

  begin(h: EntityHistory): void {
    if (this.base.length < h.size) {
      const base = new Int32Array(h.size), lastSent = new Int32Array(h.size);
      base.set(this.base); lastSent.set(this.lastSent);
      this.base = base; this.lastSent = lastSent;
    }
    const i = h.tick % SENT;
    this.sentTick[i] = h.tick;
    this.current = this.sent[i]!;
    this.current.length = 0;
  }

  /** Writes one visible player, who is looked at every `period` ticks. Returns where the record ends, or `at` when there is nothing to say. */
  write(h: EntityHistory, slot: number, period: number, out: Uint8Array, at: number): number {
    const since = h.since[slot]!, changed = h.changedAt[slot]!, last = this.lastSent[slot]!;
    const known = last >= since && h.tick - last <= FRESH;
    const base = known ? this.base[slot]! : 0;
    if (base >= changed && base >= since && h.tick - last < REFRESH) return at;
    // Left out when it was last looked at, and moving now: the client must not spread the move over the pause.
    const still = known && h.tick - last > period && changed > last ? (period === 1 ? 1 : period === 2 ? 2 : 3) : 0;
    this.lastSent[slot] = h.tick;
    this.current.push(slot);
    return h.write(slot, base, still, out, at);
  }

  /** The client has the snapshot of `tick`, and of each earlier tick marked in `mask` (bit 0 is tick − 1). A negative tick: it holds nothing. */
  confirm(tick: number, mask: number): void {
    if (tick < 0) {
      this.base.fill(0);
      this.sentTick.fill(-1);
      return;
    }
    for (let b = 0; b <= 31; b++) {
      if (b && !((mask >>> (b - 1)) & 1)) continue;
      const t = tick - b, i = ((t % SENT) + SENT) % SENT;
      if (t < 0 || this.sentTick[i] !== t) continue;
      for (const slot of this.sent[i]!) if (this.base[slot]! < t) this.base[slot] = t;
      this.sentTick[i] = -1;
    }
  }
}

export interface DeltaEntity extends SnapshotEntity {
  /** The player stood where it was until this many ticks ago (0: it did not stand still). */
  still: number;
}

/** The client's side: turns records back into states. */
export class DeltaReader {
  private states = new Map<number, number[]>();
  private latest = -1;
  private mask = 0;
  private lost = false;

  /** The players named in a snapshot's records, or null when the bytes are not a snapshot. */
  read(view: DataView, at: number, count: number, tick: number): DeltaEntity[] | null {
    const out: DeltaEntity[] = [];
    const rows: [number, number[]][] = [];
    let lost = false;
    try {
      for (let n = 0; n < count; n++) {
        const flags = view.getUint8(at++);
        let id = 0, scale = 1, byte;
        do { byte = view.getUint8(at++); id += (byte & 127) * scale; scale *= 128; } while (byte & 128 && scale < 2 ** 35);
        const age = view.getUint8(at++);
        const row = [tick, 0, 0, 0, 0, 0];
        if (!age) {
          for (let k = 1; k < 4; k++, at += 4) row[k] = view.getInt32(at, true);
          row[4] = view.getUint8(at++);
          row[5] = view.getUint8(at++);
        } else {
          const base = this.find(id, tick - age);
          for (let k = 0; k < 3; k++) {
            row[k + 1] = base?.[k + 1] ?? 0;
            if (!(flags & (1 << k))) continue;
            if (flags & WIDE) { row[k + 1]! += view.getInt16(at, true); at += 2; } else row[k + 1]! += view.getInt8(at++);
          }
          for (let k = 3; k < 5; k++) row[k + 1] = flags & (1 << k) ? view.getUint8(at++) : base?.[k + 1] ?? 0;
          if (!base) { lost = true; continue; }
        }
        rows.push([id, row]);
        const still = flags >> 6;
        out.push({ id, x: row[1]! / POSITION_STEPS, y: row[2]! / POSITION_STEPS, z: row[3]! / POSITION_STEPS, yaw: (row[4]! / 256) * 2 * Math.PI, flags: row[5]!, still: still === 3 ? 4 : still });
      }
    } catch {
      return null; // ran past the end
    }
    this.lost = lost;
    if (lost) return out;
    for (const [id, row] of rows) {
      const s = this.states.get(id);
      if (!s) this.states.set(id, row);
      else {
        s.push(...row);
        // The server never goes back to a base older than the ones it has stopped using.
        if (s.length > 64 * 6) s.splice(0, s.length - 64 * 6);
      }
    }
    const step = tick - this.latest;
    this.mask = this.latest < 0 || step > 32 ? 0 : ((step > 31 ? 0 : this.mask << step) | (1 << (step - 1))) >>> 0;
    this.latest = tick;
    return out;
  }

  private find(id: number, tick: number): number[] | null {
    const s = this.states.get(id);
    if (s) for (let i = s.length - 6; i >= 0; i -= 6) if (s[i] === tick) return s.slice(i, i + 6);
    return null;
  }

  forget(id: number): void {
    this.states.delete(id);
  }

  /** What to tell the server: the newest snapshot held and the 32 before it, or that a base is missing. */
  confirmation(): [number, number] {
    return this.lost ? [-1, 0] : [this.latest, this.mask];
  }
}
