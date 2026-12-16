/**
 * Voxel field: the world as a signed density, described by plain data.
 *
 * OrigOath is a voxel game: ground can be dug, built on and tunnelled through, so a height
 * function is not enough. The field is positive inside solid ground and negative in air, and
 * close to a signed distance in world units near the surface, which keeps meshes smooth and
 * collision exact.
 *
 *   density = min(column height − y, caves)      then each edit in order:
 *     remove sphere:  min(d, |p − c| − r)
 *     add sphere:     max(d, r − |p − c|)
 *
 * Like SurfaceSpec, a VoxelSpec is serializable, so a Web Worker rebuilds the same field and
 * meshes bit-identical chunks. Collision (`solidAt`, `groundY`) reads the field itself, never
 * a mesh, so gameplay never depends on which level of detail happens to be drawn.
 */
import { makeSurface, hexToLinear, type SurfaceSpec } from "../../terrain/src/surface.ts";

export interface CaveSpec {
  /** World units per noise cell. Larger means longer, straighter tunnels. */
  scale: number;
  /** Tunnel half-width in noise units (0–1). */
  width: number;
  /** Tunnels start this far below the surface, except at entrances. */
  minDepth: number;
  /** No tunnels deeper than this below the surface. */
  maxDepth: number;
}

export interface VoxelSpec {
  seed: number;
  surface?: SurfaceSpec;
  caves?: CaveSpec | null;
}

export interface VoxelEdit {
  x: number;
  y: number;
  z: number;
  r: number;
  op: "remove" | "add";
}

export const DEFAULT_CAVES: CaveSpec = { scale: 34, width: 0.16, minDepth: 5, maxDepth: 40 };

const fract = (v: number) => v - Math.floor(v);
const smooth = (t: number) => t * t * (3 - 2 * t);

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ Math.imul(seed, 0x165667b1);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  h ^= h >>> 15;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

/** Smooth value noise in [−1, 1]. Deterministic for a seed. */
export function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const u = smooth(x - xi), v = smooth(y - yi), w = smooth(z - zi);
  const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
  const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
  const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
  const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);
  const x00 = c000 + (c100 - c000) * u, x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u, x11 = c011 + (c111 - c011) * u;
  const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
}

export interface VoxelField {
  spec: VoxelSpec;
  /** Ground height of the unedited column, ignoring caves. Also the horizon impostor's height. */
  height(x: number, z: number): number;
  /** Density of the unedited world, given the column height at (x, z). */
  base(x: number, y: number, z: number, h: number): number;
  /** Vertex colour (linear RGB) for a surface point. */
  color(x: number, y: number, z: number, h: number): [number, number, number];
  /** Lowest and highest y where the unedited surface can be, over a rectangle. */
  bounds(x0: number, z0: number, x1: number, z1: number): [number, number];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function makeVoxelField(spec: VoxelSpec): VoxelField {
  const surface = makeSurface(spec.surface ?? { seed: spec.seed });
  const caves = spec.caves === undefined ? DEFAULT_CAVES : spec.caves;
  const seed = spec.seed | 0;
  const dirt = hexToLinear("#6b4a35");
  const rock = hexToLinear("#5a5058");
  const deep = hexToLinear("#3d3542");

  const base = (x: number, y: number, z: number, h: number): number => {
    const ground = h - y;
    if (!caves || ground < 0.5) return ground;
    const depth = ground;
    if (depth > caves.maxDepth + 2) return ground;
    // Entrances: where this slow 2D noise is high, tunnels may reach the surface.
    const entrance = noise3(x / 90, 0.5, z / 90, seed + 7) > 0.45;
    const top = entrance ? 0 : caves.minDepth;
    const fade = clamp01((depth - top) / 3) * clamp01((caves.maxDepth - depth) / 3);
    if (fade <= 0) return ground;
    const s = 1 / caves.scale;
    const a = noise3(x * s, y * s * 1.6, z * s, seed + 101);
    const b = noise3(x * s + 31.7, y * s * 1.6, z * s - 12.3, seed + 211);
    const t = Math.sqrt(a * a + b * b);
    const tunnel = (t - caves.width * fade) * caves.scale * 0.6;
    return tunnel < ground ? tunnel : ground;
  };

  const color = (x: number, y: number, z: number, h: number): [number, number, number] => {
    const depth = h - y;
    const top = surface.color(x, y, z);
    if (depth < 1.2) return top;
    const t = clamp01((depth - 1.2) / 4);
    const u = clamp01((depth - 8) / 20);
    const out: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      let c = top[i]! + (dirt[i]! - top[i]!) * t;
      c += (rock[i]! - c) * clamp01((depth - 4) / 6);
      c += (deep[i]! - c) * u;
      out[i] = c;
    }
    const n = fract(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453) * 0.06 - 0.03;
    return [Math.max(0, out[0] + n), Math.max(0, out[1] + n), Math.max(0, out[2] + n)];
  };

  const bounds = (x0: number, z0: number, x1: number, z1: number): [number, number] => {
    const steps = 8;
    const dx = (x1 - x0) / steps, dz = (z1 - z0) / steps;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        const h = surface.height(x0 + i * dx, z0 + j * dz);
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }
    }
    // Height changes at most ~1.5 units per unit: allow for peaks between samples.
    const margin = 1.5 * Math.max(dx, dz) * 0.75 + 1;
    return [lo - margin - (caves ? caves.maxDepth + 4 : 0), hi + margin];
  };

  return { spec, height: surface.height, base, color, bounds };
}

/** Apply edits (in order) to a density. Edits are CSG spheres. */
export function applyEdits(d: number, x: number, y: number, z: number, edits: readonly VoxelEdit[]): number {
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!;
    const dist = Math.sqrt((x - e.x) ** 2 + (y - e.y) ** 2 + (z - e.z) ** 2);
    if (e.op === "remove") {
      const v = dist - e.r;
      if (v < d) d = v;
    } else {
      const v = e.r - dist;
      if (v > d) d = v;
    }
  }
  return d;
}

/** Edits whose sphere touches an axis-aligned box (with a margin). */
export function editsInBox(edits: readonly VoxelEdit[], min: [number, number, number], max: [number, number, number], margin = 0): VoxelEdit[] {
  return edits.filter(
    (e) =>
      e.x + e.r >= min[0] - margin && e.x - e.r <= max[0] + margin &&
      e.y + e.r >= min[1] - margin && e.y - e.r <= max[1] + margin &&
      e.z + e.r >= min[2] - margin && e.z - e.r <= max[2] + margin,
  );
}

/**
 * Authoritative collision queries. They read the field and every edit, so they are exact
 * at once after an edit, whatever mesh is on screen.
 */
export class VoxelCollision {
  readonly field: VoxelField;
  edits: readonly VoxelEdit[];

  constructor(field: VoxelField, edits: readonly VoxelEdit[] = []) {
    this.field = field;
    this.edits = edits;
  }

  density(x: number, y: number, z: number): number {
    const h = this.field.height(x, z);
    return applyEdits(this.field.base(x, y, z, h), x, y, z, editsInBox(this.edits, [x, y, z], [x, y, z]));
  }

  solidAt(x: number, y: number, z: number): boolean {
    return this.density(x, y, z) > 0;
  }

  /** Highest solid surface below `fromY` in this column (to 0.05 units), or null if none. */
  groundY(x: number, z: number, fromY?: number): number | null {
    const h = this.field.height(x, z);
    let top = fromY ?? h + 2 + this.edits.reduce((m, e) => (e.op === "add" ? Math.max(m, e.y + e.r - h) : m), 0);
    const bottom = h - 80;
    let prev = this.density(x, top, z);
    if (prev > 0) return null; // starting inside solid ground: no ground below to stand on
    for (let y = top - 0.5; y >= bottom; y -= 0.5) {
      const d = this.density(x, y, z);
      if (d > 0) {
        let lo = y, hi = y + 0.5;
        for (let i = 0; i < 4; i++) {
          const mid = (lo + hi) / 2;
          if (this.density(x, mid, z) > 0) lo = mid;
          else hi = mid;
        }
        return (lo + hi) / 2;
      }
      prev = d;
      top = y;
    }
    void prev;
    return null;
  }

  /** First solid hit along a ray within maxDistance, or null. Steps at most `step` units. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDistance: number, step = 1): number | null {
    let t = 0;
    while (t < maxDistance) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      const d = this.density(x, y, z);
      if (d > 0) return t;
      // The density is close to a distance near the surface; far above it, move faster.
      t += Math.max(step * 0.5, Math.min(-d * 0.6, step * 8));
    }
    return null;
  }
}

/**
 * The ground's top surface with digs applied, as a height function for coverage
 * expectations. Away from digs it is the field's own height; within a dig's footprint it is
 * the collision ground of that column, never above the original surface. Builds are left out
 * on purpose: they are optional detail a coarse level may not show, and a ray that would
 * hit one ends on ground behind it anyway. Digs are indexed by 4 m cells, so a lookup far
 * from any dig costs one map probe.
 */
export function editedHeight(field: VoxelField, edits: readonly VoxelEdit[]): (x: number, z: number) => number {
  const digs = edits.filter((e) => e.op === "remove");
  if (!digs.length) return field.height;
  const CELL = 4;
  const key = (cx: number, cz: number) => (cx + 32768) * 65536 + (cz + 32768);
  const cells = new Map<number, VoxelEdit[]>();
  for (const e of digs) {
    for (let cx = Math.floor((e.x - e.r) / CELL); cx <= Math.floor((e.x + e.r) / CELL); cx++)
      for (let cz = Math.floor((e.z - e.r) / CELL); cz <= Math.floor((e.z + e.r) / CELL); cz++) {
        const k = key(cx, cz);
        const list = cells.get(k);
        if (list) list.push(e);
        else cells.set(k, [e]);
      }
  }
  const col = new VoxelCollision(field, digs);
  return (x: number, z: number) => {
    const near = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    const h = field.height(x, z);
    if (!near || !near.some((e) => Math.hypot(x - e.x, z - e.z) < e.r)) return h;
    return Math.min(h, col.groundY(x, z, h + 0.5) ?? h - 80);
  };
}

/**
 * Does a ray hit the ground within maxDistance? Used as the expectation for pixel coverage:
 * a ray that must hit land but shows sky is a hole. With the unedited height, caves and digs
 * do not change the answer while the camera is above them, because a ray that enters one
 * still ends on ground. A camera inside a dug pit needs the edited height (editedHeight):
 * from below the original surface every ray would count as a hit, sky included.
 */
export function heightRayHits(
  height: (x: number, z: number) => number,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  maxDistance: number,
): boolean {
  let t = 0.5;
  while (t < maxDistance) {
    const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
    const above = y - height(x, z);
    if (above <= 0) return true;
    // Slopes stay under ~1.5, so the surface is at least above/1.6 away.
    t += Math.max(0.75, above * 0.6);
  }
  return false;
}

/** A perspective camera as plain numbers: position, right/up/back axes, tan(fovY/2), aspect. */
export interface RayCamera {
  origin: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  back: [number, number, number];
  tanY: number;
  aspect: number;
}

/**
 * Which pixels of a width × height grid must show ground (1) within maxDistance, row 0 at
 * the bottom (the order WebGL reads pixels). Pure, so a worker can compute it.
 */
export function expectedGroundMask(height: (x: number, z: number) => number, cam: RayCamera, width: number, rows: number, maxDistance: number): Uint8Array {
  const out = new Uint8Array(width * rows);
  const [ox, oy, oz] = cam.origin;
  for (let j = 0; j < rows; j++) {
    const v = (((j + 0.5) / rows) * 2 - 1) * cam.tanY;
    for (let i = 0; i < width; i++) {
      const u = (((i + 0.5) / width) * 2 - 1) * cam.tanY * cam.aspect;
      let dx = cam.right[0] * u + cam.up[0] * v - cam.back[0];
      let dy = cam.right[1] * u + cam.up[1] * v - cam.back[1];
      let dz = cam.right[2] * u + cam.up[2] * v - cam.back[2];
      const l = Math.hypot(dx, dy, dz);
      dx /= l;
      dy /= l;
      dz /= l;
      if (heightRayHits(height, ox, oy, oz, dx, dy, dz, maxDistance)) out[j * width + i] = 1;
    }
  }
  return out;
}
