/**
 * Surface-nets meshing of one voxel chunk.
 *
 * A chunk is `cells` voxels per side at voxel size `voxel`, with its corner at
 * (cx, cy, cz) × cells × voxel. Samples run one voxel past each face, so every chunk's mesh
 * overlaps its neighbours by one voxel. Neighbours at the same level produce identical
 * triangles in the overlap; at a change of level the overlap covers the seam, so no sky
 * shows through between chunks of different detail.
 *
 * The work is resumable: `step(deadline)` samples the field in slabs and stops when the
 * deadline passes, so the main-thread fallback can build a chunk across several frames
 * inside its budget. A worker simply runs it to the end. Both produce identical arrays.
 */
import { applyEdits, editsInBox, makeVoxelField, type VoxelEdit, type VoxelField, type VoxelSpec } from "./field.ts";

export interface ChunkKey {
  level: number;
  cx: number;
  cy: number;
  cz: number;
}

export interface ChunkMesh {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  /** How far below the unedited ground each vertex is, m: what a cut lays bare. */
  depths: Float32Array;
  indices: Uint32Array;
  /** Vertices. Zero for a chunk with no surface in it. */
  count: number;
}

export interface ChunkJobSpec extends ChunkKey {
  cells: number;
  voxel: number;
}

const clock = () => (globalThis.performance ? performance.now() : Date.now());

const fields = new Map<string, VoxelField>();
/** One field per spec, shared by every chunk built on this thread. */
export function fieldFor(spec: VoxelSpec): VoxelField {
  const key = JSON.stringify(spec);
  let f = fields.get(key);
  if (!f) {
    f = makeVoxelField(spec);
    fields.set(key, f);
  }
  return f;
}

export function chunkOrigin(c: ChunkJobSpec): [number, number, number] {
  const size = c.cells * c.voxel;
  return [c.cx * size, c.cy * size, c.cz * size];
}

export class ChunkMesher {
  readonly job: ChunkJobSpec;
  private field: VoxelField;
  private edits: VoxelEdit[];
  private n: number; // samples per side
  private d: Float32Array;
  private h: Float32Array;
  private k = 0; // next slab
  private waits = 0;
  private signs = 0; // bit 1: saw solid, bit 2: saw air
  /** Running estimate of the meshing pass, which is not split: it starts only if it fits. */
  static meshEstimateMs = 0.4;
  result: ChunkMesh | null = null;
  sampleMs = 0;
  meshMs = 0;

  /** The clock deadlines are read against (real time unless a test injects one). */
  private now: () => number;

  constructor(field: VoxelField, job: ChunkJobSpec, edits: readonly VoxelEdit[], now: () => number = clock) {
    this.now = now;
    this.field = field;
    this.job = job;
    const [ox, oy, oz] = chunkOrigin(job);
    const span = job.cells * job.voxel;
    this.edits = editsInBox(edits, [ox, oy, oz], [ox + span, oy + span, oz + span], 2 * job.voxel);
    this.n = job.cells + 3;
    this.d = new Float32Array(this.n * this.n * this.n);
    this.h = new Float32Array(this.n * this.n);
  }

  get done(): boolean {
    return this.result !== null;
  }

  /** Work until `deadline` (a performance.now() time). Returns true when the mesh is ready. */
  step(deadline = Infinity): boolean {
    if (this.result) return true;
    const { n, d, h, job, field, edits } = this;
    const [ox, oy, oz] = chunkOrigin(job);
    const v = job.voxel;
    const t0 = this.now();
    if (this.k === 0) {
      for (let k = 0; k < n; k++) {
        for (let i = 0; i < n; i++) h[k * n + i] = field.height(ox + (i - 1) * v, oz + (k - 1) * v);
      }
    }
    while (this.k < n) {
      const k = this.k++;
      const z = oz + (k - 1) * v;
      for (let j = 0; j < n; j++) {
        const y = oy + (j - 1) * v;
        for (let i = 0; i < n; i++) {
          const x = ox + (i - 1) * v;
          let s = field.base(x, y, z, h[k * n + i]!);
          if (edits.length) s = applyEdits(s, x, y, z, edits);
          d[(k * n + j) * n + i] = s;
          this.signs |= s > 0 ? 1 : 2;
        }
      }
      if (this.now() >= deadline) break;
    }
    this.sampleMs += this.now() - t0;
    if (this.k < n) return false;
    // Wait at most one call for a frame with room; a pass larger than the whole budget runs anyway.
    if (deadline !== Infinity && this.now() + ChunkMesher.meshEstimateMs > deadline && this.waits++ < 1) return false;
    const t1 = this.now();
    this.result = this.signs === 3 ? this.mesh() : { positions: new Float32Array(0), normals: new Float32Array(0), colors: new Float32Array(0), depths: new Float32Array(0), indices: new Uint32Array(0), count: 0 };
    this.meshMs = this.now() - t1;
    if (this.signs === 3) ChunkMesher.meshEstimateMs = ChunkMesher.meshEstimateMs * 0.9 + this.meshMs * 0.1;
    return true;
  }

  private mesh(): ChunkMesh {
    const { n, d, job, field } = this;
    const [ox, oy, oz] = chunkOrigin(job);
    const v = job.voxel;
    const at = (i: number, j: number, k: number) => d[(k * n + j) * n + i]!;
    const cellsPerSide = n - 1; // cells from sample index 0..n-2
    const vertexOf = new Int32Array(cellsPerSide * cellsPerSide * cellsPerSide).fill(-1);
    const pos: number[] = [];
    const nor: number[] = [];
    const col: number[] = [];
    const deep: number[] = [];
    const corner = new Float32Array(8);
    for (let k = 0; k < cellsPerSide; k++) {
      for (let j = 0; j < cellsPerSide; j++) {
        for (let i = 0; i < cellsPerSide; i++) {
          let mask = 0;
          for (let c = 0; c < 8; c++) {
            const s = at(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
            corner[c] = s;
            if (s > 0) mask |= 1 << c;
          }
          if (mask === 0 || mask === 255) continue;
          // Average of the zero crossings on the cell's twelve edges.
          let sx = 0, sy = 0, sz = 0, count = 0;
          for (let a = 0; a < 8; a++) {
            for (const bit of [1, 2, 4]) {
              const b = a | bit;
              if (b === a) continue;
              const da = corner[a]!, db = corner[b]!;
              if (da > 0 === db > 0) continue;
              const t = da / (da - db);
              const ax = a & 1, ay = (a >> 1) & 1, az = (a >> 2) & 1;
              sx += ax + (bit === 1 ? t : 0);
              sy += ay + (bit === 2 ? t : 0);
              sz += az + (bit === 4 ? t : 0);
              count++;
            }
          }
          const lx = sx / count, ly = sy / count, lz = sz / count;
          // Gradient of the trilinear density at the vertex; the outward normal is −∇d.
          const c0 = corner;
          const gx = (1 - ly) * (1 - lz) * (c0[1]! - c0[0]!) + ly * (1 - lz) * (c0[3]! - c0[2]!) + (1 - ly) * lz * (c0[5]! - c0[4]!) + ly * lz * (c0[7]! - c0[6]!);
          const gy = (1 - lx) * (1 - lz) * (c0[2]! - c0[0]!) + lx * (1 - lz) * (c0[3]! - c0[1]!) + (1 - lx) * lz * (c0[6]! - c0[4]!) + lx * lz * (c0[7]! - c0[5]!);
          const gz = (1 - lx) * (1 - ly) * (c0[4]! - c0[0]!) + lx * (1 - ly) * (c0[5]! - c0[1]!) + (1 - lx) * ly * (c0[6]! - c0[2]!) + lx * ly * (c0[7]! - c0[3]!);
          const gl = Math.hypot(gx, gy, gz) || 1;
          const x = ox + (i - 1 + lx) * v, y = oy + (j - 1 + ly) * v, z = oz + (k - 1 + lz) * v;
          vertexOf[(k * cellsPerSide + j) * cellsPerSide + i] = pos.length / 3;
          pos.push(x, y, z);
          nor.push(-gx / gl, -gy / gl, -gz / gl);
          const ground = field.height(x, z), [r, g, b] = field.color(x, y, z, ground);
          col.push(r, g, b);
          deep.push(ground - y);
        }
      }
    }
    const idx: number[] = [];
    const cell = (i: number, j: number, k: number) => vertexOf[(k * cellsPerSide + j) * cellsPerSide + i]!;
    // Face normal (unnormalised) of triangle i, j, k.
    const tri = (i: number, j: number, k: number): [number, number, number] => {
      const p = pos;
      const ux = p[j * 3]! - p[i * 3]!, uy = p[j * 3 + 1]! - p[i * 3 + 1]!, uz = p[j * 3 + 2]! - p[i * 3 + 2]!;
      const wx = p[k * 3]! - p[i * 3]!, wy = p[k * 3 + 1]! - p[i * 3 + 1]!, wz = p[k * 3 + 2]! - p[i * 3 + 2]!;
      return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    };
    const dot = (u: [number, number, number], w: [number, number, number]) => u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
    const quad = (a: number, b: number, c: number, e: number, solidLow: boolean, axis: 0 | 1 | 2) => {
      if (a < 0 || b < 0 || c < 0 || e < 0) return;
      // Wind so the face points from solid to air along the edge's axis. The facing comes
      // from the whole quad (both halves summed), not one triangle: near sharp edits the four
      // vertices are far from planar and a single triangle can point the wrong way.
      const t1 = tri(a, b, c), t2 = tri(a, c, e);
      const along = t1[axis] + t2[axis];
      const flip = solidLow ? along < 0 : along > 0;
      const [q0, q1, q2, q3] = flip ? [a, e, c, b] : [a, b, c, e];
      // Split along the diagonal whose two triangles agree best with the quad's facing.
      // The other split folds: one triangle faces inward and is culled, leaving a hole.
      const sign = solidLow ? 1 : -1;
      const want: [number, number, number] = [axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0];
      const n = (i: number, j: number, k: number) => {
        const t = tri(i, j, k);
        const vx = nor[i * 3]! + nor[j * 3]! + nor[k * 3]!, vy = nor[i * 3 + 1]! + nor[j * 3 + 1]! + nor[k * 3 + 1]!, vz = nor[i * 3 + 2]! + nor[j * 3 + 2]! + nor[k * 3 + 2]!;
        const l = Math.hypot(t[0], t[1], t[2]) || 1;
        // Agreement with the surface's outward normal, falling back to the edge axis.
        return (dot(t, [vx, vy, vz]) / (Math.hypot(vx, vy, vz) || 1) + 0.25 * dot(t, want)) / l;
      };
      const splitAC = Math.min(n(q0, q1, q2), n(q0, q2, q3));
      const splitBD = Math.min(n(q0, q1, q3), n(q1, q2, q3));
      if (Math.max(splitAC, splitBD) < 0) idx.push(q0, q1, q2, q0, q2, q3, q0, q1, q3, q1, q2, q3); // folded either way: both cover it
      else if (splitBD > splitAC) idx.push(q0, q1, q3, q1, q2, q3);
      else idx.push(q0, q1, q2, q0, q2, q3);
    };
    // Edges between samples (i, j, k) and the next sample along each axis. The four cells
    // around an edge share it; one quad joins their vertices.
    for (let k = 1; k < cellsPerSide; k++) {
      for (let j = 1; j < cellsPerSide; j++) {
        for (let i = 0; i < cellsPerSide; i++) {
          const s0 = at(i, j, k), s1 = at(i + 1, j, k);
          if (s0 > 0 !== s1 > 0) quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), s0 > 0, 0);
        }
      }
    }
    for (let k = 1; k < cellsPerSide; k++) {
      for (let j = 0; j < cellsPerSide; j++) {
        for (let i = 1; i < cellsPerSide; i++) {
          const s0 = at(i, j, k), s1 = at(i, j + 1, k);
          if (s0 > 0 !== s1 > 0) quad(cell(i - 1, j, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i - 1, j, k), s0 > 0, 1);
        }
      }
    }
    for (let k = 0; k < cellsPerSide; k++) {
      for (let j = 1; j < cellsPerSide; j++) {
        for (let i = 1; i < cellsPerSide; i++) {
          const s0 = at(i, j, k), s1 = at(i, j, k + 1);
          if (s0 > 0 !== s1 > 0) quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), s0 > 0, 2);
        }
      }
    }
    return {
      positions: new Float32Array(pos),
      normals: new Float32Array(nor),
      colors: new Float32Array(col),
      depths: new Float32Array(deep),
      indices: new Uint32Array(idx),
      count: pos.length / 3,
    };
  }
}

/** Build a chunk to completion (worker path, tests). */
export function meshChunk(spec: VoxelSpec, job: ChunkJobSpec, edits: readonly VoxelEdit[]): ChunkMesh & { ms: number } {
  const t0 = clock();
  const m = new ChunkMesher(fieldFor(spec), job, edits);
  m.step();
  return { ...m.result!, ms: clock() - t0 };
}
