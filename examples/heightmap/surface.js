// A game's own ground, as a game would write it: plain functions of their arguments, no engine
// in sight. The page and its workers import this same file (slice 54).
const hash = (x, z, s) => {
  let n = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(s | 0, 1440671);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
const noise = (x, z, s) => {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  const p = hash(i, j, s), q = hash(i + 1, j, s), r = hash(i, j + 1, s), t = hash(i + 1, j + 1, s);
  return p + (q - p) * a + (r - p) * b + (p - q - r + t) * a * b;
};
const ease = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

export const LAKES = [{ name: "Mill lake", level: -3, at: [150, -230], radius: 95 }, { name: "Far lake", level: -2, at: [-320, -980], radius: 180 }];
// A coast in the east, and a stream that runs down to it: x, z and the level of the water there.
export const SEA = -6;
export const STREAM = [[300, 60, 3], [380, 40, 1], [470, 72, -1.5], [560, 50, -4], [700, 62, -6]];
const toStream = (x, z) => {
  let best = [1e9, 0];
  if (x > 250 && x < 760 && Math.abs(z - 55) < 80) for (let i = 0; i + 1 < STREAM.length; i++) {
    const [ax, az, ay] = STREAM[i], [bx, bz, by] = STREAM[i + 1], dx = bx - ax, dz = bz - az, t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best[0]) best = [d, ay + (by - ay) * t];
  }
  return best;
};
// A village by the path and a ring of stones in the west, kept clear of trees.
export const VILLAGE = { x: 60, z: -20, radius: 40 }, HOLLOW = { x: -130, z: -90, radius: 24 };
const clear = (x, z) => [VILLAGE, HOLLOW].some((p) => Math.hypot(x - p.x, z - p.z) < p.radius);
export const PATH_WIDTH = 3;
const pathX = (z) => Math.sin(z / 90) * 22;

export function height(x, z) {
  const far = ease(250, 1600, Math.hypot(x, z));
  let y = noise(x / 190, z / 190, 1) * 24 + 4 + (noise(x / 47, z / 47, 2) - 0.5) * 5 + far * Math.pow(noise(x / 620, z / 620, 3), 2) * 190;
  for (const l of LAKES) y += (l.level - 7 - y) * (1 - ease(l.radius * 0.45, l.radius * 1.25, Math.hypot(x - l.at[0], z - l.at[1])));
  y += (-18 - y) * ease(600, 800, x + 50 * (noise(x / 80, z / 80, 4) - 0.5));
  const [d, level] = toStream(x, z);
  return d > 34 ? y : y + (level - 1.3 - y) * (1 - ease(3, 34, d));
}

const nearLake = (x, z, y) => LAKES.some((l) => y < l.level + 1.2 && Math.hypot(x - l.at[0], z - l.at[1]) < l.radius * 1.6);
const path = (x, z) => 1 - ease(PATH_WIDTH * 0.6, PATH_WIDTH, Math.abs(x - pathX(z)));

export function color(x, y, z) {
  const v = noise(x / 23, z / 23, 5), rock = ease(42, 70, y), p = path(x, z);
  let r = 0.09 + 0.05 * v, g = 0.17 + 0.05 * v, b = 0.045;
  if (nearLake(x, z, y) || (x > 500 && y < SEA + 2.4)) { r = 0.42; g = 0.35; b = 0.22; }
  r += (0.24 - r) * rock; g += (0.23 - g) * rock; b += (0.23 - b) * rock;
  return [r + (0.23 - r) * p, g + (0.16 - g) * p, b + (0.09 - b) * p];
}

export function density(species, x, z) {
  if (species === "deciduous") return leafy(x, z);
  const y = height(x, z);
  if (nearLake(x, z, y) || (x > 500 && y < SEA + 2.6) || toStream(x, z)[0] < 5 || y > 60 || Math.abs(x - pathX(z)) < PATH_WIDTH + (species === "tree" ? 4 : 0)) return 0;
  if (species !== "grass" && clear(x, z)) return 0;
  const woods = ease(0.46, 0.62, noise(x / 130, z / 130, 9)) * (1 - ease(38, 58, y));
  if (species === "grass") return 1 - 0.75 * woods;
  if (species === "tree") return woods;
  if (species === "bush") return 0.06 + 0.25 * woods * (1 - woods) * 4;
  return species === "fern" ? woods * 0.6 : 0;
}

// Groves of leafy trees on the low ground, pines above. Saying how many shed lets the far forest turn with the near one.
export const sheds = true;
const leafy = (x, z) => Math.min(1, Math.max(0, (22 - height(x, z)) / 14 + 0.7 * Math.sin(x * 0.011 + 1) * Math.cos(z * 0.013)));

export const TREE_CELL = 32;
export function trees(cx, cz) {
  const out = [];
  for (let i = 0; i < 14; i++) {
    const x = (cx + hash(cx * 31 + i, cz, 11)) * TREE_CELL, z = (cz + hash(cx, cz * 31 + i, 12)) * TREE_CELL;
    if (hash(cx * 17 + i, cz * 17 - i, 13) >= density("tree", x, z)) continue;
    const k = hash(cx - i, cz + i, 14), y = height(x, z);
    out.push({ kind: hash(cx + i, cz - i, 15) < leafy(x, z) ? "broadleaf" : "conifer", x, y, z, scale: 7 + 6 * k, yaw: k * 6.28, phase: k * 9 });
  }
  return out;
}
