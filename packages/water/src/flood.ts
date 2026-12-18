/**
 * Flash floods (slice 47): pools that form in the ground's own hollows when it pours. Pure and
 * deterministic, like the lakes: the same height function gives the same pools everywhere.
 *
 *  - Hollows are found with a priority flood: how high water could stand at each grid node before
 *    it spills. A pool stands below its spill point, so it never runs out over a slope, and at
 *    most `maxDepth` above the hollow's floor, so a player wades and is never under water.
 *  - A pool's level rises from its floor as `fill` goes from 0 to 1. The mesh is built once, at
 *    full level; a renderer lowers it and the ground hides what has not filled yet.
 *  - Floods are a surface over the ground. They never change movement, collision or digs.
 */

export interface FloodSpec {
  cell: number;
  /** [x0, z0, x1, z1]: the area searched for hollows. */
  extent: [number, number, number, number];
  /** Deepest a pool may get, m. */
  maxDepth?: number;
  /** Hollows shallower than this or with fewer flooded nodes stay dry. */
  minDepth?: number;
  minNodes?: number;
  /** True where water already stands (lakes). */
  exclude?: (x: number, z: number) => boolean;
}

export interface FloodPool {
  /** The hollow's lowest node. */
  x: number;
  z: number;
  floor: number;
  /** Water depth above the floor when full, m. */
  depth: number;
  nodes: number;
  bounds: [number, number, number, number];
}

export interface FloodMesh {
  positions: Float32Array;
  /** Water depth at each vertex when full (negative on the bank). */
  depth: Float32Array;
  /** Full depth of the vertex's pool: how far its surface sinks as the fill goes to 0. */
  pool: Float32Array;
  indices: Uint32Array;
}

export class FloodMap {
  readonly pools: FloodPool[] = [];
  readonly spec: Required<Omit<FloodSpec, "exclude">>;
  private height: (x: number, z: number) => number;
  private nx: number;
  private nz: number;
  private ground: Float32Array;
  /** Pool number + 1 at each flooded node. */
  private owner: Int32Array;

  constructor(height: (x: number, z: number) => number, spec: FloodSpec) {
    const [x0, z0, x1, z1] = spec.extent;
    const c = spec.cell;
    if (!(c > 0) || x1 - x0 < 2 * c || z1 - z0 < 2 * c) throw new Error("a flood map needs a positive cell and an extent of at least two cells");
    this.height = height;
    this.spec = { cell: c, extent: spec.extent, maxDepth: spec.maxDepth ?? 1.2, minDepth: spec.minDepth ?? 0.3, minNodes: spec.minNodes ?? 4 };
    const nx = (this.nx = Math.floor((x1 - x0) / c) + 1), nz = (this.nz = Math.floor((z1 - z0) / c) + 1);
    const g = (this.ground = new Float32Array(nx * nz));
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) g[j * nx + i] = height(x0 + i * c, z0 + j * c);
    this.owner = new Int32Array(nx * nz);
    const spill = this.spillLevels();

    // Lowest floors first: a higher dip that drains into a pool already made is left to it.
    const inner = (k: number) => k % nx > 0 && k % nx < nx - 1 && k >= nx && k < nx * (nz - 1);
    const floors: number[] = [];
    for (let k = 0; k < g.length; k++) {
      if (!inner(k) || spill[k]! - g[k]! < this.spec.minDepth) continue;
      if (g[k]! <= g[k - 1]! && g[k]! <= g[k + 1]! && g[k]! <= g[k - nx]! && g[k]! <= g[k + nx]!) floors.push(k);
    }
    floors.sort((a, b) => g[a]! - g[b]! || a - b);
    for (const f of floors) {
      if (this.owner[f]) continue;
      const x = x0 + (f % nx) * c, z = z0 + Math.floor(f / nx) * c;
      if (spec.exclude?.(x, z)) continue;
      const level = Math.min(spill[f]! - 0.05, g[f]! + this.spec.maxDepth);
      const id = this.pools.length + 1;
      const nodes = [f];
      this.owner[f] = id;
      let ok = level - g[f]! >= this.spec.minDepth;
      for (let q = 0; ok && q < nodes.length; q++) {
        const k = nodes[q]!;
        // All eight neighbours: a cell's mesh reaches its diagonal too, so water left out there would end in mid-air.
        for (const m of [k - 1, k + 1, k - nx, k + nx, k - nx - 1, k - nx + 1, k + nx - 1, k + nx + 1]) {
          if (g[m]! >= level || this.owner[m] === id) continue;
          if (this.owner[m] || !inner(m) || g[m]! < g[f]!) { ok = false; break; }
          this.owner[m] = id;
          nodes.push(m);
        }
      }
      if (!ok || nodes.length < this.spec.minNodes) {
        for (const k of nodes) this.owner[k] = 0;
        continue;
      }
      const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const k of nodes) {
        const px = x0 + (k % nx) * c, pz = z0 + Math.floor(k / nx) * c;
        b[0] = Math.min(b[0], px); b[1] = Math.min(b[1], pz); b[2] = Math.max(b[2], px); b[3] = Math.max(b[3], pz);
      }
      this.pools.push({ x, z, floor: g[f]!, depth: level - g[f]!, nodes: nodes.length, bounds: b });
    }
  }

  /** Priority flood from the edges inward: the lowest level at which water leaves each node. */
  private spillLevels(): Float32Array {
    const { nx, nz, ground: g } = this;
    const out = new Float32Array(g.length);
    const seen = new Uint8Array(g.length);
    const heap: number[] = [];
    const less = (a: number, b: number) => out[a]! < out[b]!;
    const push = (k: number) => {
      let i = heap.push(k) - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(heap[i]!, heap[p]!)) break;
        [heap[i], heap[p]] = [heap[p]!, heap[i]!];
        i = p;
      }
    };
    const pop = (): number => {
      const top = heap[0]!, last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ; ) {
          let m = i;
          for (const ch of [2 * i + 1, 2 * i + 2]) if (ch < heap.length && less(heap[ch]!, heap[m]!)) m = ch;
          if (m === i) break;
          [heap[i], heap[m]] = [heap[m]!, heap[i]!];
          i = m;
        }
      }
      return top;
    };
    for (let k = 0; k < g.length; k++) {
      const i = k % nx, j = Math.floor(k / nx);
      if (i > 0 && j > 0 && i < nx - 1 && j < nz - 1) continue;
      out[k] = g[k]!;
      seen[k] = 1;
      push(k);
    }
    while (heap.length) {
      const k = pop(), i = k % nx, j = Math.floor(k / nx);
      const visit = (m: number) => {
        if (seen[m]) return;
        seen[m] = 1;
        out[m] = Math.max(g[m]!, out[k]!);
        push(m);
      };
      for (let dj = j > 0 ? -1 : 0; dj <= (j < nz - 1 ? 1 : 0); dj++)
        for (let di = i > 0 ? -1 : 0; di <= (i < nx - 1 ? 1 : 0); di++) if (di || dj) visit(k + dj * nx + di);
    }
    return out;
  }

  /** The flood surface at a place for a fill of 0 to 1, or null where it is dry. */
  levelAt(x: number, z: number, fill: number): number | null {
    if (fill <= 0) return null;
    const [x0, z0] = this.spec.extent, c = this.spec.cell;
    const i = Math.floor((x - x0) / c), j = Math.floor((z - z0) / c);
    if (i < 0 || j < 0 || i >= this.nx - 1 || j >= this.nz - 1) return null;
    const k = j * this.nx + i;
    const id = this.owner[k] || this.owner[k + 1] || this.owner[k + this.nx] || this.owner[k + this.nx + 1];
    if (!id) return null;
    const p = this.pools[id - 1]!;
    const level = p.floor + p.depth * Math.min(1, fill);
    return level > this.height(x, z) ? level : null;
  }

  /** Every cell that touches a flooded node, at the pools' full levels, facing up. */
  mesh(): FloodMesh {
    const { nx, nz, owner, ground } = this;
    const [x0, z0] = this.spec.extent, c = this.spec.cell;
    const positions: number[] = [], depth: number[] = [], pool: number[] = [], indices: number[] = [];
    const ids = new Map<string, number>();
    const vertex = (k: number, id: number) => {
      const key = `${id}:${k}`;
      let v = ids.get(key);
      if (v === undefined) {
        v = depth.length;
        ids.set(key, v);
        const p = this.pools[id - 1]!;
        positions.push(x0 + (k % nx) * c, p.floor + p.depth, z0 + Math.floor(k / nx) * c);
        depth.push(p.floor + p.depth - ground[k]!);
        pool.push(p.depth);
      }
      return v;
    };
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      for (const id of new Set([owner[k]!, owner[k + 1]!, owner[k + nx]!, owner[k + nx + 1]!])) {
        if (!id) continue;
        const a = vertex(k, id), b = vertex(k + 1, id), d = vertex(k + nx, id), e = vertex(k + nx + 1, id);
        indices.push(a, d, b, b, d, e);
      }
    }
    return { positions: new Float32Array(positions), depth: new Float32Array(depth), pool: new Float32Array(pool), indices: new Uint32Array(indices) };
  }
}
