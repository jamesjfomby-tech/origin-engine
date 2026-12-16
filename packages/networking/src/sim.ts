/**
 * The shared, deterministic player simulation for voxel worlds (slice 20).
 *
 * The server runs it to own movement and collision; clients run the same code to predict
 * their own player and replay unacknowledged inputs after each authoritative snapshot.
 * Both sides see the same terrain because committed edits are applied in the same order
 * (by server sequence number), so a correct client never needs a correction.
 */
import { applyEdits, makeVoxelField, type VoxelEdit, type VoxelField, type VoxelSpec } from "../../voxel/src/field.ts";

/** Fixed simulation step: one input per step, 20 steps per second. */
export const STEP_S = 0.05;
export const TICK_HZ = 20;

export const MOVE = {
  speed: 6, // m/s on foot
  gravity: 24, // m/s²
  jump: 7.5, // m/s
  stepUp: 0.6, // tallest ledge walked up without jumping
  radius: 0.35, // body radius for wall checks
  height: 1.8, // body height
  fallFloor: 90, // metres below the column surface where a falling player is put back
} as const;

/** A committed edit: the server's sequence number orders it, and the author is recorded. */
export interface CommittedEdit extends VoxelEdit {
  seq: number;
  author: number;
}

/**
 * Edits indexed by the 8 m cells their sphere touches, each cell's list kept in sequence
 * order, so a density query applies only nearby edits and always in commit order.
 */
export class EditIndex {
  static readonly CELL = 8;
  private cells = new Map<number, CommittedEdit[]>();
  private bySeq = new Map<number, CommittedEdit>();
  /** Highest sequence number held. */
  maxSeq = 0;

  get size(): number {
    return this.bySeq.size;
  }

  has(seq: number): boolean {
    return this.bySeq.has(seq);
  }

  get(seq: number): CommittedEdit | undefined {
    return this.bySeq.get(seq);
  }

  /** All edits in sequence order. */
  all(): CommittedEdit[] {
    return [...this.bySeq.values()].sort((a, b) => a.seq - b.seq);
  }

  /** Insert an edit (in any order; it lands at its sequence position). Returns false if already held. */
  add(e: CommittedEdit): boolean {
    if (this.bySeq.has(e.seq)) return false;
    this.bySeq.set(e.seq, e);
    if (e.seq > this.maxSeq) this.maxSeq = e.seq;
    const C = EditIndex.CELL;
    for (let cx = Math.floor((e.x - e.r) / C); cx <= Math.floor((e.x + e.r) / C); cx++)
      for (let cy = Math.floor((e.y - e.r) / C); cy <= Math.floor((e.y + e.r) / C); cy++)
        for (let cz = Math.floor((e.z - e.r) / C); cz <= Math.floor((e.z + e.r) / C); cz++) {
          const k = editCell(cx, cy, cz);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          let i = list.length;
          while (i > 0 && list[i - 1]!.seq > e.seq) i--;
          list.splice(i, 0, e);
        }
    return true;
  }

  /** Edits that can affect the density at a point, in sequence order. */
  at(x: number, y: number, z: number): readonly CommittedEdit[] {
    const C = EditIndex.CELL;
    if (!this.bySeq.size) return NONE;
    return this.cells.get(editCell(Math.floor(x / C), Math.floor(y / C), Math.floor(z / C))) ?? NONE;
  }

  /** Edits whose sphere reaches into a box, in sequence order. */
  inBox(min: [number, number, number], max: [number, number, number]): CommittedEdit[] {
    const C = EditIndex.CELL;
    const seen = new Set<number>();
    const out: CommittedEdit[] = [];
    for (let cx = Math.floor(min[0] / C); cx <= Math.floor(max[0] / C); cx++)
      for (let cy = Math.floor(min[1] / C); cy <= Math.floor(max[1] / C); cy++)
        for (let cz = Math.floor(min[2] / C); cz <= Math.floor(max[2] / C); cz++)
          for (const e of this.cells.get(editCell(cx, cy, cz)) ?? NONE) {
            if (seen.has(e.seq)) continue;
            if (e.x + e.r < min[0] || e.x - e.r > max[0] || e.y + e.r < min[1] || e.y - e.r > max[1] || e.z + e.r < min[2] || e.z - e.r > max[2]) continue;
            seen.add(e.seq);
            out.push(e);
          }
    return out.sort((a, b) => a.seq - b.seq);
  }
}
const NONE: readonly CommittedEdit[] = [];
/** 8 m cell key as one number: x and z within ±262 km, y within ±16 km. */
const editCell = (cx: number, cy: number, cz: number) => ((cx + 0x8000) * 0x10000 + (cz + 0x8000)) * 0x1000 + (cy + 0x800);

/** Terrain the simulation collides with: the voxel field plus committed edits (plus, on a client, its own tentative edits). */
export class SimTerrain {
  readonly field: VoxelField;
  readonly edits = new EditIndex();
  /** Client-side only: edits sent but not yet committed, applied after the committed ones. */
  tentative: VoxelEdit[] = [];

  constructor(spec: VoxelSpec | VoxelField) {
    this.field = "height" in spec ? spec : makeVoxelField(spec);
  }

  // Column heights recently asked for. A step queries the same few columns many times
  // (a body is checked at several heights); the cache is exact (same x and z), so it
  // never changes a result.
  private hx = new Float64Array(16).fill(NaN);
  private hz = new Float64Array(16);
  private hv = new Float64Array(16);
  private hNext = 0;

  height(x: number, z: number): number {
    for (let i = 0; i < 16; i++) if (this.hx[i] === x && this.hz[i] === z) return this.hv[i]!;
    const h = this.field.height(x, z);
    const i = this.hNext;
    this.hx[i] = x;
    this.hz[i] = z;
    this.hv[i] = h;
    this.hNext = (i + 1) & 15;
    return h;
  }

  density(x: number, y: number, z: number): number {
    const h = this.height(x, z);
    let d = applyEdits(this.field.base(x, y, z, h), x, y, z, this.edits.at(x, y, z));
    if (this.tentative.length) d = applyEdits(d, x, y, z, this.tentative);
    return d;
  }

  solid(x: number, y: number, z: number): boolean {
    return this.density(x, y, z) > 0;
  }

  /** Highest ground at or below `fromY` within `depth` metres, to about 0.03 m, or null. */
  groundBelow(x: number, z: number, fromY: number, depth: number): number | null {
    if (this.solid(x, fromY, z)) return null;
    const step = 0.25;
    // Sample on a fixed world grid, so the answer does not depend on where the search
    // starts: a player standing still gets the same ground every step.
    const top = Math.floor(fromY / step) * step;
    for (let y = top; y >= fromY - depth - step; y -= step) {
      if (this.solid(x, y, z)) {
        let lo = y, hi = y + step;
        for (let i = 0; i < 3; i++) {
          const mid = (lo + hi) / 2;
          if (this.solid(x, mid, z)) lo = mid;
          else hi = mid;
        }
        return hi;
      }
    }
    return null;
  }

  /** Does a standing body at (x, y, z) (feet) overlap solid ground above its step height? */
  bodyBlocked(x: number, y: number, z: number): boolean {
    const r = MOVE.radius;
    for (const h of [MOVE.stepUp + 0.05, 1.0, MOVE.height - 0.1]) {
      if (this.solid(x, y + h, z)) return true;
      if (this.solid(x + r, y + h, z) || this.solid(x - r, y + h, z) || this.solid(x, y + h, z + r) || this.solid(x, y + h, z - r)) return true;
    }
    return false;
  }

  /** Where a new player stands at (x, z): on top of the ground, never inside it. */
  spawnAt(x: number, z: number): PlayerState {
    const h = this.field.height(x, z);
    const g = this.groundBelow(x, z, h + 40, 140) ?? h;
    return { x, y: g, z, vx: 0, vy: 0, vz: 0, ground: true };
  }
}

export interface PlayerState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  ground: boolean;
}

/** One step of player intent. mx/mz is a direction (length clamped to 1); yaw only for display. */
export interface StepInput {
  seq: number;
  mx: number;
  mz: number;
  jump: boolean;
  yaw: number;
}

const finite = (v: number, d = 0) => (Number.isFinite(v) ? v : d);

/** Clamp an input to what a legitimate client can send (the server applies this to every input). */
export function sanitizeInput(i: StepInput): StepInput {
  let mx = finite(i.mx), mz = finite(i.mz);
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  return { seq: i.seq >>> 0, mx, mz, jump: !!i.jump, yaw: finite(i.yaw) };
}

/**
 * Advance a player one fixed step. Deterministic: the same state, input and terrain give
 * the same result on every machine that runs this JavaScript.
 */
export function stepPlayer(s: PlayerState, raw: StepInput, t: SimTerrain): PlayerState {
  const input = sanitizeInput(raw);
  const dt = STEP_S;
  const vx = input.mx * MOVE.speed, vz = input.mz * MOVE.speed;
  let vy = s.vy - MOVE.gravity * dt;
  if (input.jump && s.ground) vy = MOVE.jump;
  let x = s.x, y = s.y, z = s.z;

  // Horizontal: each axis separately, so a player slides along a wall. Walking up a ledge
  // no taller than stepUp is allowed; anything taller blocks.
  const tryMove = (nx: number, nz: number): boolean => {
    if (!t.bodyBlocked(nx, y, nz)) {
      x = nx;
      z = nz;
      return true;
    }
    return false;
  };
  if (vx) tryMove(x + vx * dt, z);
  if (vz) tryMove(x, z + vz * dt);

  // Vertical.
  let ground = false;
  const ny = y + vy * dt;
  if (vy > 0) {
    if (t.solid(x, ny + MOVE.height, z)) vy = 0; // head hits a ceiling
    else y = ny;
  } else {
    const g = t.groundBelow(x, z, y + MOVE.stepUp, MOVE.stepUp + Math.max(0.3, -vy * dt + 0.05));
    if (g !== null && g >= ny) {
      y = g;
      vy = 0;
      ground = true;
    } else y = ny;
  }

  // A player who fell out of the world is put back on the surface of the column.
  if (y < t.field.height(x, z) - MOVE.fallFloor) {
    const back = t.spawnAt(x, z);
    return { ...back, ground: true };
  }
  return { x, y, z, vx, vy, vz, ground };
}

/** Distance between two predicted states, for reconciliation statistics. */
export function stateError(a: PlayerState, b: PlayerState): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
