/**
 * Water as world content (slice 47): lakes and rivers that fill the ground's own valleys to a
 * level, and cascades down their steepest banks. Pure and deterministic: the same height
 * function and spec give the same water on every thread and every machine.
 *
 *  - A body is flooded from a seed point: every grid node connected to the seed whose ground is
 *    below the level. A seed that lands in a body already flooded joins it (recorded), and a seed
 *    on dry ground floods nothing (recorded), so a spec never silently makes water that is not there.
 *  - Water is drawn over every cell that touches a flooded node, at the body's level. Where the
 *    ground rises above the level the ground hides it, so the shore follows the terrain at any
 *    cell size; each vertex carries the water depth (negative on the bank) for shading and a soft shore.
 *  - Water never changes movement, collision or digs: it is a surface drawn over the ground. Its
 *    look scales with the device (renderer/src/water.ts); the water itself is the same at every level.
 */

export interface WaterBodySpec {
  name: string;
  /** Water surface height, m. */
  level: number;
  /** A point in the valley to flood from. */
  at: [number, number];
  /** Add a cascade down the steepest bank within this many metres of the shore (0: none). */
  cascade?: number;
}

export interface WaterSpec {
  /** Grid spacing of the flood fill and the surface mesh, m. */
  cell: number;
  /** [x0, z0, x1, z1]: the area water may cover. */
  extent: [number, number, number, number];
  bodies: WaterBodySpec[];
}

export interface Cascade {
  body: string;
  /** Centre line from the top of the bank to the water, each point [x, y, z], y just above the ground. */
  points: [number, number, number][];
  width: number;
  /** Height fallen from top to water, m. */
  drop: number;
}

export interface WaterBody {
  name: string;
  level: number;
  /** Flooded nodes. */
  nodes: number;
  /** Flooded area, m². */
  area: number;
  /** [minX, minZ, maxX, maxZ] of the flooded nodes. */
  bounds: [number, number, number, number];
  /** Deepest point below the surface, m. */
  maxDepth: number;
}

export interface WaterMesh {
  /** x, y, z per vertex. */
  positions: Float32Array;
  /** Water depth at each vertex (level − ground), negative on the bank. */
  depth: Float32Array;
  indices: Uint32Array;
}

export class WaterMap {
  readonly bodies: WaterBody[] = [];
  readonly cascades: Cascade[] = [];
  /** Why a seed made no new body. */
  readonly notes: string[] = [];
  readonly nx: number;
  readonly nz: number;
  /** Body index + 1 per node; 0 is dry. */
  private owner: Uint16Array;
  private heights: Float32Array;

  private height: (x: number, z: number) => number;
  readonly spec: WaterSpec;

  constructor(height: (x: number, z: number) => number, spec: WaterSpec) {
    this.height = height;
    this.spec = spec;
    const [x0, z0, x1, z1] = spec.extent;
    if (!(spec.cell > 0) || !(x1 > x0) || !(z1 > z0)) throw new Error("water: the extent must be non-empty and the cell positive");
    this.nx = Math.floor((x1 - x0) / spec.cell) + 1;
    this.nz = Math.floor((z1 - z0) / spec.cell) + 1;
    this.owner = new Uint16Array(this.nx * this.nz);
    this.heights = new Float32Array(this.nx * this.nz);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) this.heights[j * this.nx + i] = height(x0 + i * spec.cell, z0 + j * spec.cell);
    for (const b of spec.bodies) this.flood(b);
  }

  private node(x: number, z: number): [number, number] {
    const c = this.spec.cell;
    return [Math.round((x - this.spec.extent[0]) / c), Math.round((z - this.spec.extent[1]) / c)];
  }

  private flood(b: WaterBodySpec): void {
    const { nx, nz } = this;
    const [si, sj] = this.node(b.at[0], b.at[1]);
    if (si < 0 || sj < 0 || si >= nx || sj >= nz) {
      this.notes.push(`${b.name}: the seed is outside the water extent; no water.`);
      return;
    }
    const s = sj * nx + si;
    if (this.owner[s]) {
      this.notes.push(`${b.name}: the seed is already under ${this.bodies[this.owner[s]! - 1]!.name}; joined it.`);
      return;
    }
    if (!(this.heights[s]! < b.level)) {
      this.notes.push(`${b.name}: the ground at the seed (${this.heights[s]!.toFixed(1)} m) is not below the level (${b.level} m); no water.`);
      return;
    }
    const id = this.bodies.length + 1;
    const stack = [s];
    this.owner[s] = id;
    let n = 0, maxDepth = 0;
    let minI = si, maxI = si, minJ = sj, maxJ = sj;
    while (stack.length) {
      const k = stack.pop()!;
      n++;
      const i = k % nx, j = (k - i) / nx;
      maxDepth = Math.max(maxDepth, b.level - this.heights[k]!);
      if (i < minI) minI = i; if (i > maxI) maxI = i; if (j < minJ) minJ = j; if (j > maxJ) maxJ = j;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const a = i + di, c = j + dj;
        if (a < 0 || c < 0 || a >= nx || c >= nz) continue;
        const q = c * nx + a;
        if (!this.owner[q] && this.heights[q]! < b.level) {
          this.owner[q] = id;
          stack.push(q);
        }
      }
    }
    const cell = this.spec.cell, [x0, z0] = this.spec.extent;
    if (minI === 0 || minJ === 0 || maxI === nx - 1 || maxJ === nz - 1) this.notes.push(`${b.name}: reaches the edge of the water extent; it is cut there.`);
    this.bodies.push({
      name: b.name, level: b.level, nodes: n, area: n * cell * cell,
      bounds: [x0 + minI * cell, z0 + minJ * cell, x0 + maxI * cell, z0 + maxJ * cell], maxDepth,
    });
    if (b.cascade) this.addCascade(id, b);
  }

  /** The steepest rise from the shore within `reach` m: water runs down it into the body. */
  private addCascade(id: number, b: WaterBodySpec): void {
    const { nx, nz } = this;
    const cell = this.spec.cell, [x0, z0] = this.spec.extent;
    const reach = b.cascade!;
    const steps = Math.max(1, Math.round(reach / cell));
    let best: { k: number; di: number; dj: number; rise: number } | null = null;
    for (let k = 0; k < this.owner.length; k++) {
      if (this.owner[k] !== id) continue;
      const i = k % nx, j = (k - i) / nx;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const a = i + di * steps, c = j + dj * steps, a1 = i + di, c1 = j + dj;
        if (a < 0 || c < 0 || a >= nx || c >= nz) continue;
        if (this.owner[c1 * nx + a1]) continue; // only from the shore outward
        const rise = this.heights[c * nx + a]! - b.level;
        if (!best || rise > best.rise) best = { k, di, dj, rise };
      }
    }
    if (!best || best.rise < 2) {
      this.notes.push(`${b.name}: no bank rises 2 m within ${reach} m of the shore; no cascade.`);
      return;
    }
    const i = best.k % nx, j = (best.k - i) / nx;
    const sx = x0 + i * cell, sz = z0 + j * cell;
    const points: [number, number, number][] = [];
    const n = Math.max(2, Math.round(reach / 2));
    for (let s = n; s >= 0; s--) {
      const x = sx + best.di * (reach * s) / n, z = sz + best.dj * (reach * s) / n;
      points.push([x, Math.max(b.level, this.height(x, z)) + 0.25, z]);
    }
    this.cascades.push({ body: b.name, points, width: 5, drop: points[0]![1] - points[points.length - 1]![1] });
  }

  /** The surface level of the water over (x, z), or null where there is none. */
  levelAt(x: number, z: number): number | null {
    const [i, j] = this.node(x, z);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return null;
    const o = this.owner[j * this.nx + i]!;
    if (!o) return null;
    const level = this.bodies[o - 1]!.level;
    return this.height(x, z) < level ? level : null;
  }

  /** Is a point under water (for sound, fog and the camera)? */
  underwater(x: number, y: number, z: number): boolean {
    const l = this.levelAt(x, z);
    return l !== null && y < l;
  }

  /** The surface: every cell touching a flooded node, at its body's level. */
  mesh(): WaterMesh {
    const { nx, nz } = this;
    const cell = this.spec.cell, [x0, z0] = this.spec.extent;
    const vert = new Int32Array(nx * nz).fill(-1);
    const pos: number[] = [], dep: number[] = [], idx: number[] = [];
    const v = (i: number, j: number, level: number) => {
      const k = j * nx + i;
      if (vert[k]! < 0) {
        vert[k] = pos.length / 3;
        pos.push(x0 + i * cell, level, z0 + j * cell);
        dep.push(level - this.heights[k]!);
      }
      return vert[k]!;
    };
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const ks = [j * nx + i, j * nx + i + 1, (j + 1) * nx + i, (j + 1) * nx + i + 1];
        let o = 0;
        for (const k of ks) if (this.owner[k]) { o = this.owner[k]!; break; }
        if (!o) continue;
        const level = this.bodies[o - 1]!.level;
        const a = v(i, j, level), b = v(i + 1, j, level), c = v(i, j + 1, level), d = v(i + 1, j + 1, level);
        // Counter-clockwise seen from above, so the face points up.
        idx.push(a, c, b, b, c, d);
      }
    }
    return { positions: new Float32Array(pos), depth: new Float32Array(dep), indices: new Uint32Array(idx) };
  }
}
