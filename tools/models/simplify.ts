/** Edge collapse by quadric error (Garland and Heckbert), onto existing vertices only, so every vertex kept has its own bones. */
export function simplify(position: Float32Array, index: number[], target: number): number[] {
  const n = position.length / 3, Q = Array.from({ length: n }, () => new Float64Array(10)), p = (i: number, k: number) => position[i * 3 + k]!;
  let faces = [];
  for (let i = 0; i < index.length; i += 3) faces.push([index[i]!, index[i + 1]!, index[i + 2]!] as [number, number, number]);
  const normal = (a: number, b: number, c: number) => {
    const ux = p(b, 0) - p(a, 0), uy = p(b, 1) - p(a, 1), uz = p(b, 2) - p(a, 2), vx = p(c, 0) - p(a, 0), vy = p(c, 1) - p(a, 1), vz = p(c, 2) - p(a, 2);
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
  };
  const addPlane = (i: number, a: number, b: number, c: number, d: number, w: number) => {
    const q = Q[i]!, v = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d];
    for (let k = 0; k < 10; k++) q[k] = q[k]! + v[k]! * w;
  };
  const edges = new Map<string, number>();
  for (const f of faces) {
    const [x, y, z] = normal(...f), l = Math.hypot(x, y, z);
    if (!(l > 0)) continue;
    const d = -(x * p(f[0], 0) + y * p(f[0], 1) + z * p(f[0], 2)) / l;
    for (const i of f) addPlane(i, x / l, y / l, z / l, d, l);
    for (let k = 0; k < 3; k++) { const a = f[k]!, b = f[(k + 1) % 3]!, key = a < b ? `${a},${b}` : `${b},${a}`; edges.set(key, (edges.get(key) ?? 0) + 1); }
  }
  // An open edge holds its place with a plane square to its face.
  for (const f of faces) for (let k = 0; k < 3; k++) {
    const a = f[k]!, b = f[(k + 1) % 3]!;
    if (edges.get(a < b ? `${a},${b}` : `${b},${a}`) !== 1) continue;
    const m = normal(...f), e = [p(b, 0) - p(a, 0), p(b, 1) - p(a, 1), p(b, 2) - p(a, 2)];
    const c = [m[1] * e[2]! - m[2] * e[1]!, m[2] * e[0]! - m[0] * e[2]!, m[0] * e[1]! - m[1] * e[0]!], l = Math.hypot(...c);
    if (!(l > 0)) continue;
    const w = Math.hypot(...e) ** 2 * 4, d = -(c[0]! * p(a, 0) + c[1]! * p(a, 1) + c[2]! * p(a, 2)) / l;
    for (const i of [a, b]) addPlane(i, c[0]! / l, c[1]! / l, c[2]! / l, d, w);
  }
  const error = (a: number, b: number, at: number) => {
    const q = new Float64Array(10); for (let k = 0; k < 10; k++) q[k] = Q[a]![k]! + Q[b]![k]!;
    const x = p(at, 0), y = p(at, 1), z = p(at, 2);
    return q[0]! * x * x + 2 * q[1]! * x * y + 2 * q[2]! * x * z + 2 * q[3]! * x + q[4]! * y * y + 2 * q[5]! * y * z + 2 * q[6]! * y + q[7]! * z * z + 2 * q[8]! * z + q[9]!;
  };
  while (faces.length > target) {
    // One pass takes the cheapest collapses that do not touch each other.
    const near = new Map<number, [number, number, number][]>();
    for (const f of faces) for (const i of f) { const l = near.get(i); if (l) l.push(f); else near.set(i, [f]); }
    const list: { from: number; to: number; cost: number }[] = [], seen = new Set<string>();
    for (const f of faces) for (let k = 0; k < 3; k++) {
      const a = f[k]!, b = f[(k + 1) % 3]!, key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ea = error(a, b, a), eb = error(a, b, b), len = Math.hypot(p(a, 0) - p(b, 0), p(a, 1) - p(b, 1), p(a, 2) - p(b, 2));
      list.push(ea < eb ? { from: b, to: a, cost: ea + len * 1e-7 } : { from: a, to: b, cost: eb + len * 1e-7 });
    }
    list.sort((x, y) => x.cost - y.cost);
    const locked = new Set<number>(), moved = new Map<number, number>();
    let left = faces.length;
    for (const e of list.slice(0, Math.max(8, Math.ceil(list.length * 0.25)))) {
      if (left <= target) break;
      if (locked.has(e.from) || locked.has(e.to)) continue;
      const ring = near.get(e.from)!;
      const flips = ring.some((f) => {
        if (f.includes(e.to)) return false;
        const g = f.map((i) => (i === e.from ? e.to : i)) as [number, number, number], m = normal(...f), q = normal(...g);
        return m[0] * q[0] + m[1] * q[1] + m[2] * q[2] < 0.2 * Math.hypot(...m) * Math.hypot(...q);
      });
      if (flips) continue;
      moved.set(e.from, e.to);
      for (let k = 0; k < 10; k++) Q[e.to]![k] = Q[e.to]![k]! + Q[e.from]![k]!;
      for (const f of ring) { for (const i of f) locked.add(i); if (f.includes(e.to)) left--; }
    }
    if (!moved.size) break;
    faces = faces.map((f) => f.map((i) => moved.get(i) ?? i) as [number, number, number]).filter((f) => f[0] !== f[1] && f[1] !== f[2] && f[0] !== f[2]);
  }
  return faces.flat();
}
