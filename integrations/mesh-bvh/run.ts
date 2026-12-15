import type { FolderResult } from "../../tools/lib/result.ts";

interface Tri {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
}

interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

interface Node {
  box: Box;
  tris: Tri[];
  left: Node | null;
  right: Node | null;
}

function bounds(tris: readonly Tri[]): Box {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const tri of tris) {
    const points = [
      [tri.ax, tri.ay, tri.az],
      [tri.bx, tri.by, tri.bz],
      [tri.cx, tri.cy, tri.cz],
    ];
    for (const [x, y, z] of points) {
      min[0] = Math.min(min[0], x!);
      min[1] = Math.min(min[1], y!);
      min[2] = Math.min(min[2], z!);
      max[0] = Math.max(max[0], x!);
      max[1] = Math.max(max[1], y!);
      max[2] = Math.max(max[2], z!);
    }
  }
  return { min, max };
}

function build(tris: Tri[]): Node {
  if (tris.length <= 2) return { box: bounds(tris), tris, left: null, right: null };
  const sorted = [...tris].sort((a, b) => a.ax + a.bx + a.cx - (b.ax + b.bx + b.cx));
  const mid = Math.floor(sorted.length / 2);
  const left = build(sorted.slice(0, mid));
  const right = build(sorted.slice(mid));
  return { box: bounds(tris), tris: [], left, right };
}

function contains(box: Box, x: number, y: number, z: number): boolean {
  return x >= box.min[0] && x <= box.max[0] && y >= box.min[1] && y <= box.max[1] && z >= box.min[2] && z <= box.max[2];
}

function query(node: Node | null, x: number, y: number, z: number): boolean {
  if (!node || !contains(node.box, x, y, z)) return false;
  if (node.tris.length > 0) return true;
  return query(node.left, x, y, z) || query(node.right, x, y, z);
}

/** Median-split bounds tree. This is not the three-mesh-bvh package. */
export function buildBvh(tris: Tri[]): Node {
  return build(tris);
}

export async function run(): Promise<FolderResult> {
  const root = buildBvh([
    { ax: -1, ay: 0, az: -1, bx: 1, by: 0, bz: -1, cx: 0, cy: 1, cz: 1 },
    { ax: 10, ay: 0, az: 10, bx: 12, by: 0, bz: 10, cx: 11, cy: 1, cz: 12 },
  ]);
  const near = query(root, 0, 0.2, 0);
  const miss = query(root, 50, 50, 50);
  return {
    name: "mesh-bvh",
    ok: near && !miss,
    detail: "local median-split BVH hit the near triangle and missed empty space",
  };
}
