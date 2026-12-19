/**
 * Tree models (slice 59): the built-in pines and broadleaf trees, a generator for a game's own
 * forms, a simple model made from any detailed one, a distant impostor baked from it, and the
 * seasons, one set of inputs for the near models, the impostors and the far canopy.
 *
 *  - Every model is one geometry, one unit high, vertex-coloured, with an `aLeaf` attribute: 0 is
 *    bark, 1 to 1.9 a leaf that falls in winter, 2 to 2.9 a needle that stays. The fraction tells
 *    leaves apart, so a tree can drop them a few at a time.
 *  - ForestLook holds blossom, autumn, bare and snow, 0 to 1. They are shader uniforms: a season
 *    changes without touching a single tree.
 * three is reached through the backend, never imported.
 */
type Three = any;
type RGB = readonly [number, number, number];

export interface ForestSeason {
  /** Spring flowers on the trees whose leaves fall. */
  blossom: number;
  /** Their leaves turned gold, orange and red. */
  autumn: number;
  /** Share of their leaves that have fallen. */
  bare: number;
  /** Snow lying on crowns and branches. */
  snow: number;
}

export const SUMMER: ForestSeason = { blossom: 0, autumn: 0, bare: 0, snow: 0 };

/** The season every forest system draws. Shared by models, impostors and the canopy. */
export class ForestLook implements ForestSeason {
  blossom = 0;
  autumn = 0;
  bare = 0;
  snow = 0;
  readonly uniforms = { fSeason: { value: null as any } };

  constructor(T: Three) {
    this.uniforms.fSeason.value = new T.Vector4(0, 0, 0, 0);
  }

  set(season: Partial<ForestSeason>): void {
    const c = (v: number | undefined, old: number) => (v === undefined ? old : Math.min(1, Math.max(0, v)));
    this.blossom = c(season.blossom, this.blossom);
    this.autumn = c(season.autumn, this.autumn);
    this.bare = c(season.bare, this.bare);
    this.snow = c(season.snow, this.snow);
    this.uniforms.fSeason.value.set(this.blossom, this.autumn, this.bare, this.snow);
  }
}

/**
 * The season on a colour. `falls`: how far this is a leaf that falls, `leaf`: a leaf at all, `tree`:
 * a number of the tree's own (its autumn colour), `one`: of the leaf's own, `up`: facing the sky.
 */
export const SEASON_GLSL = /* glsl */ `
/** A number for the leaf here on a crown without leaves: round tufts, never blocks, and one even number from afar. */
float leafOf(vec3 q) {
  float blur = max(max(length(dFdx(q)), length(dFdy(q))), 1e-4), n = 0.;
  for (int k = 0; k < 2; k++) {
    vec3 p = q * (k == 0 ? 1. : .61) + float(k) * 7.3, cell = floor(p);
    float h = fract(sin(dot(cell, vec3(12.99, 78.23, 37.72))) * 43758.5453);
    n = max(n, h * smoothstep(.52, .22, length(p - cell - .5 - (vec3(h, fract(h * 17.), fract(h * 91.)) - .5) * .3)));
  }
  return mix(n, .5, smoothstep(.35, 1.1, blur));
}
uniform vec4 fSeason; // blossom, autumn, bare, snow
vec3 forestSeason(vec3 c, float falls, float leaf, float tree, float one, float up) {
  float light = clamp(dot(c, vec3(.3, .6, .1)) / .11, .45, 1.7);
  // Each tree turns in its own time: a wood in early autumn is green with patches of colour.
  vec3 fall = tree < .2 ? vec3(.42, .27, .02) : tree < .42 ? vec3(.46, .17, .012) : tree < .62 ? vec3(.36, .07, .012) : tree < .8 ? vec3(.22, .025, .018) : vec3(.24, .2, .035);
  c = mix(c, fall * light, falls * clamp(fSeason.y * 2. - one * .25 - fract(tree * 3.7) * .75, 0., 1.));
  c = mix(c, vec3(.62, .36, .4) * (.7 + .3 * light), falls * fSeason.x * smoothstep(.35, .65, one) * step(.35, fract(tree * 7.3)));
  return mix(c, vec3(.74, .79, .84), fSeason.w * smoothstep(.2, .95, up) * mix(.55, .92, leaf));
}
`;

/** How a tree grows. Lengths are shares of its height. */
export interface TreeForm {
  shape: "conifer" | "round" | "tall" | "weeping" | "flat";
  /** Linear RGB. */
  leaf?: RGB;
  bark?: RGB;
  /** Width of the crown. */
  crown?: number;
  /** Where the crown starts. */
  from?: number;
  trunk?: number;
  seed?: number;
}

const PINE: RGB = [0.034, 0.102, 0.046], LEAF: RGB = [0.086, 0.2, 0.038], BARK: RGB = [0.1, 0.06, 0.035];

/** Collects triangles with a colour, a normal and an aLeaf value each. */
class Mesher {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  leaf: number[] = [];

  tri(a: RGB, b: RGB, c: RGB, color: RGB, leaf: number, centre?: RGB, shades: RGB = [1, 1, 1]): void {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!], l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    [a, b, c].forEach((p, i) => {
      this.pos.push(...p);
      if (centre) {
        // A clump of leaves is lit as the ball it stands for, not as its separate leaves.
        const d = [p[0] - centre[0], p[1] - centre[1] + 0.03, p[2] - centre[2]], m = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
        this.nor.push(d[0]! / m, d[1]! / m, d[2]! / m);
      } else this.nor.push(n[0]! / l, n[1]! / l, n[2]! / l);
      this.col.push(color[0] * shades[i]!, color[1] * shades[i]!, color[2] * shades[i]!);
      this.leaf.push(leaf);
    });
  }

  /** A tapering limb from one point to another. */
  limb(a: RGB, b: RGB, r0: number, r1: number, sides: number, color: RGB): void {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(d[0]!, d[1]!, d[2]!) || 1, w = d.map((v) => v / l);
    const side = Math.abs(w[1]!) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = [w[1]! * side[2]! - w[2]! * side[1]!, w[2]! * side[0]! - w[0]! * side[2]!, w[0]! * side[1]! - w[1]! * side[0]!], k = Math.hypot(u[0]!, u[1]!, u[2]!);
    for (let i = 0; i < 3; i++) u[i]! /= k;
    const v = [w[1]! * u[2]! - w[2]! * u[1]!, w[2]! * u[0]! - w[0]! * u[2]!, w[0]! * u[1]! - w[1]! * u[0]!];
    const at = (p: RGB, r: number, t: number): RGB => { const c = Math.cos(t) * r, s = Math.sin(t) * r; return [p[0] + u[0]! * c + v[0]! * s, p[1] + u[1]! * c + v[1]! * s, p[2] + u[2]! * c + v[2]! * s]; };
    for (let i = 0; i < sides; i++) {
      const t = (i / sides) * 6.28319, n = ((i + 1) / sides) * 6.28319;
      this.tri(at(a, r0, t), at(a, r0, n), at(b, r1, n), color, 0, undefined, [0.7, 0.7, 1]);
      this.tri(at(a, r0, t), at(b, r1, n), at(b, r1, t), color, 0, undefined, [0.7, 1, 1]);
    }
  }

  build(T: Three): any {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("normal", new T.BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute("color", new T.BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute("aLeaf", new T.BufferAttribute(new Float32Array(this.leaf), 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** A tree one unit high. `detail` 1 is the near model, 0 the simple one. */
export function treeGeometry(T: Three, form: TreeForm, detail: 0 | 1 = 1): any {
  const m = new Mesher(), seed = form.seed ?? 1, rnd = (i: number) => { const s = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453; return s - Math.floor(s); };
  const bark = form.bark ?? BARK, fine = detail === 1;
  if (form.shape === "conifer") {
    const leaf = form.leaf ?? PINE, crown = form.crown ?? 0.46, from = form.from ?? 0.1, r = form.trunk ?? 0.022, tiers = fine ? 9 : 4, boughs = fine ? 9 : 6;
    m.limb([0, -0.02, 0], [0, 0.95, 0], r, r * 0.25, fine ? 6 : 3, bark);
    for (let t = 0; t < tiers; t++) {
      const k = t / (tiers - 1), y = from + (0.94 - from) * Math.pow(k, 0.92), reach = (crown / 2) * Math.pow(1 - k, 0.85) + 0.022, droop = reach * (fine ? 0.42 : 0.3), thick = (fine ? 0.2 : 0.34) * (1 - k * 0.55);
      for (let b = 0; b < boughs; b++) {
        const a = (b / boughs) * 6.28319 + t * 0.71 + rnd(t * 20 + b) * 0.3, w = (3.14159 / boughs) * (fine ? 1.05 : 1.25), len = reach * (0.82 + 0.3 * rnd(t * 31 + b)), id = 2 + 0.9 * rnd(t * 50 + b), tone = 0.85 + 0.3 * rnd(t * 9 + b);
        const at = (an: number, rr: number, yy: number): RGB => [Math.cos(an) * rr, yy, Math.sin(an) * rr], c = leaf.map((v) => v * tone) as unknown as RGB, hub: RGB = [0, y - thick * 0.4, 0];
        // A bough: two sides falling from the trunk to a drooping tip, dark inside and light at the tip.
        const top: RGB = [0, y + thick, 0], tip = at(a, len, y - droop), l = at(a - w, len * 0.66, y - droop * 0.75), q = at(a + w, len * 0.66, y - droop * 0.75);
        m.tri(top, tip, l, c, id, hub, [0.55, 1.35, 1.0]);
        m.tri(top, q, tip, c, id, hub, [0.55, 1.0, 1.35]);
      }
    }
    m.tri([0.02, 0.92, 0], [0, 1.03, 0], [-0.012, 0.92, 0.018], leaf, 2.5, [0, 0.9, 0]);
    m.tri([-0.012, 0.92, 0.018], [0, 1.03, 0], [-0.012, 0.92, -0.018], leaf, 2.5, [0, 0.9, 0]);
    return m.build(T);
  }
  const leaf = form.leaf ?? LEAF, tall = form.shape === "tall", flat = form.shape === "flat", weep = form.shape === "weeping";
  const crown = form.crown ?? (tall ? 0.34 : flat ? 0.95 : 0.72), from = form.from ?? (flat ? 0.66 : tall ? 0.24 : 0.36), r = form.trunk ?? (tall ? 0.018 : 0.028), mid = from + (1 - from) * 0.45;
  m.limb([0, -0.02, 0], [0.01, from + 0.06, 0], r * 1.25, r * 0.8, fine ? 7 : 4, bark);
  m.limb([0.01, from + 0.04, 0], [0, flat ? 0.86 : 0.88, 0.01], r * 0.8, r * 0.2, fine ? 5 : 3, bark);
  const clumps = fine ? (tall ? 9 : 11) : 7;
  for (let i = 0; i < clumps; i++) {
    // The last clump is the top; the rest wind around the trunk, widest in the middle of the crown.
    const last = i === clumps - 1, a = i * 2.39996 + seed, k = last ? 1 : (i + 0.5) / (clumps - 1);
    const y = flat ? 0.82 + (i % 3) * 0.045 : last ? 0.88 : from + 0.06 + (0.78 - from) * k, spread = last ? 0 : (crown / 2) * (flat ? 0.72 : 0.62 * Math.sin(0.55 + k * 2.1));
    const at: RGB = [Math.cos(a) * spread, y, Math.sin(a) * spread], size = (flat ? 0.17 : tall ? 0.13 : 0.2) * (0.85 + 0.35 * rnd(i)) * (crown / (tall ? 0.34 : flat ? 0.95 : 0.72)) * (fine ? 1 : 1.2), squash = flat ? 0.42 : weep ? 0.75 : 0.82;
    if (!last) {
      const root: RGB = [0, from + (y - from) * 0.45, 0], end: RGB = [at[0] * 0.85, y - size * 0.3, at[2] * 0.85];
      m.limb(root, end, r * 0.42, r * 0.16, fine ? 4 : 3, bark);
      // Twigs: a bare winter tree is made of them.
      for (let j = 0; j < (fine ? 3 : 2); j++) {
        const t = a + (j - 1) * 0.9 + rnd(i * 5 + j), up = size * (0.7 + 0.5 * rnd(i * 7 + j)), from2: RGB = j ? end : [(root[0] + end[0]) / 2, (root[1] + end[1]) / 2, (root[2] + end[2]) / 2];
        m.limb(from2, [from2[0] + Math.cos(t) * size * 0.55, from2[1] + up, from2[2] + Math.sin(t) * size * 0.55], r * 0.16, r * 0.04, 3, bark);
      }
    }
    const tone = 0.86 + 0.28 * rnd(i + 40), c = leaf.map((v) => v * tone) as unknown as RGB;
    // A dark heart, so no sky shows through a summer crown, and sprays of leaves over it.
    const heart = new T.IcosahedronGeometry(size * (fine ? 0.74 : 1.02), 0), hp = heart.attributes.position;
    for (let t = 0; t < hp.count; t += 3) {
      const v = (j: number): RGB => [at[0] + hp.getX(t + j), at[1] + hp.getY(t + j) * squash, at[2] + hp.getZ(t + j)];
      const p = v(0), q = v(1), s = v(2), shade = (w: RGB) => (fine ? 0.5 : 0.72) + (fine ? 0.2 : 0.42) * ((w[1] - at[1]) / size);
      m.tri(p, q, s, c, 1 + 0.9 * rnd(i * 90 + t), at, [shade(p), shade(q), shade(s)]);
    }
    heart.dispose();
    const sprays = fine ? 44 : 0;
    for (let j = 0; j < sprays; j++) {
      const h = 1 - ((j + 0.5) / sprays) * 1.75, t = j * 2.39996 + i, rr = Math.sqrt(Math.max(0, 1 - h * h)), d: RGB = [Math.cos(t) * rr, h * squash, Math.sin(t) * rr];
      const base: RGB = [at[0] + d[0] * size * 0.6, at[1] + d[1] * size * 0.6, at[2] + d[2] * size * 0.6], len = size * (0.5 + 0.28 * rnd(i * 31 + j)), w = size * 0.25;
      const fall = weep ? -1.5 * (0.6 + rnd(j)) : 0.12, dir: RGB = [d[0], d[1] + fall, d[2]], tip: RGB = [base[0] + dir[0] * len * (weep ? 0.7 : 1), Math.max(0.05, base[1] + dir[1] * len), base[2] + dir[2] * len * (weep ? 0.7 : 1)];
      const s: RGB = [-Math.sin(t) * w, (rnd(j * 3 + i) - 0.5) * w, Math.cos(t) * w], mx = (q: number): RGB => [(base[0] + tip[0]) / 2 + s[0] * q, (base[1] + tip[1]) / 2 + s[1] * q + size * 0.06, (base[2] + tip[2]) / 2 + s[2] * q];
      const bright = 0.85 + 0.5 * Math.max(0, h) + 0.15 * rnd(j + i * 7), id = 1 + 0.9 * rnd(i * 57 + j);
      m.tri(base, mx(1), tip, c, id, at, [0.6 * bright, bright, 1.2 * bright]);
      m.tri(base, tip, mx(-1), c, id, at, [0.6 * bright, 1.2 * bright, bright]);
    }
  }
  return m.build(T);
}

/** A model as a game gives it. */
export interface TreeModel {
  /** The detailed model, or how it grows. A geometry is one unit high with vertex colours. */
  geometry?: any;
  form?: TreeForm;
  /** The simple one; made from the detailed one when left out. */
  simple?: any;
  /** Keeps its leaves in winter. A form decides this itself. */
  evergreen?: boolean;
}

/** Gives a game's geometry the aLeaf attribute: green vertices are leaves. Returns it or a copy with it. */
export function withLeaves(T: Three, geometry: any, evergreen = false): any {
  if (geometry.attributes.aLeaf) return geometry;
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone(), n = g.attributes.position.count, c = g.attributes.color, leaf = new Float32Array(n);
  for (let i = 0; i + 2 < n; i += 3) {
    let green = !c;
    if (c) { const r = c.getX(i) + c.getX(i + 1) + c.getX(i + 2), gg = c.getY(i) + c.getY(i + 1) + c.getY(i + 2), b = c.getZ(i) + c.getZ(i + 1) + c.getZ(i + 2); green = gg > r * 1.12 && gg > b * 1.05; }
    if (green) leaf.fill((evergreen ? 2 : 1) + 0.9 * ((i * 0.618) % 1), i, i + 3);
  }
  g.setAttribute("aLeaf", new T.BufferAttribute(leaf, 1));
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

/**
 * The simple model of a detailed one: vertices that share a cell of a coarse grid become the one
 * farthest from the middle, so the outline stays, and the triangles that are left without an area
 * go. Bark and leaves are kept apart.
 */
export function simplify(T: Three, geometry: any, cells = 7): any {
  const g = geometry.index ? geometry.toNonIndexed() : geometry, p = g.attributes.position, c = g.attributes.color, l = g.attributes.aLeaf;
  g.computeBoundingBox();
  const { min, max } = g.boundingBox, mid = [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2], step = Math.max(max.x - min.x, max.y - min.y, max.z - min.z) / cells || 1;
  const of = new Map<string, number>(), sum: number[][] = [], ids: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const kind = l ? Math.floor(l.getX(i)) : 0, across = kind || !l ? step : step / 3, up = kind || !l ? step : step * 2;
    // A trunk is thin and long, and must not vanish into one cell.
    const key = `${kind}|${Math.floor((p.getX(i) - min.x) / across)}|${Math.floor((p.getY(i) - min.y) / up)}|${Math.floor((p.getZ(i) - min.z) / across)}`;
    let k = of.get(key);
    if (k === undefined) { of.set(key, (k = sum.length)); sum.push([0, 0, 0, 0, 0, 0, 0, l ? l.getX(i) : 0, -1]); }
    const s = sum[k]!;
    const out = (p.getX(i) - mid[0]!) ** 2 + (p.getY(i) - mid[1]!) ** 2 + (p.getZ(i) - mid[2]!) ** 2;
    if (out > s[8]!) { s[8] = out; s[0] = p.getX(i); s[1] = p.getY(i); s[2] = p.getZ(i); }
    s[3]!++;
    if (c) { s[4]! += c.getX(i); s[5]! += c.getY(i); s[6]! += c.getZ(i); } else { s[4]!++; s[5]!++; s[6]!++; }
    ids.push(k);
  }
  const seen = new Set<string>(), pos: number[] = [], col: number[] = [], leaf: number[] = [];
  for (let i = 0; i + 2 < ids.length; i += 3) {
    const t = [ids[i]!, ids[i + 1]!, ids[i + 2]!];
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
    const key = [...t].sort((a, b) => a - b).join();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const k of t) { const s = sum[k]!, n = s[3]!; pos.push(s[0]!, s[1]!, s[2]!); col.push(s[4]! / n, s[5]! / n, s[6]! / n); leaf.push(sum[t[0]!]![7]!); }
  }
  const out = new T.BufferGeometry();
  out.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3));
  out.setAttribute("color", new T.BufferAttribute(new Float32Array(col), 3));
  out.setAttribute("aLeaf", new T.BufferAttribute(new Float32Array(leaf), 1));
  out.computeVertexNormals();
  out.computeBoundingSphere();
  return out;
}

/** The sway and the season on a lit material for tree models. Leaves that have fallen are not drawn. */
export function treeMaterial(T: Three, look: ForestLook, time: { value: number }, amp: number, simple = false): any {
  const m = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
  m.onBeforeCompile = (shader: any) => {
    shader.uniforms.uTime = time;
    shader.uniforms.fSeason = look.uniforms.fSeason;
    shader.vertexShader = `attribute float aLeaf;\nuniform float uTime;\nuniform vec4 fSeason;\nvarying vec4 vTree;\nvarying vec3 vAt;\n` + shader.vertexShader
      .replace("#include <begin_vertex>", `#include <begin_vertex>
  vAt = position;
  float falls = step(.5, aLeaf) * (1. - step(1.95, aLeaf));
  vTree = vec4(falls, step(.5, aLeaf), 0., fract(aLeaf) / .9);
#ifdef USE_INSTANCING
  vTree.z = fract(instanceMatrix[3].x * .713 + instanceMatrix[3].z * .371);
#endif
  // A fallen leaf is a point.
  if (falls * step(vTree.w, fSeason.z * 1.02 - .01) > .5) transformed = vec3(0., .4, 0.);`)
      .replace("#include <project_vertex>", `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
  float hh = position.y * position.y;
  float ww = sin(uTime * 1.3 + mvPosition.x * 0.11 + mvPosition.z * 0.07) * 0.6 + sin(uTime * 2.3 + mvPosition.z * 0.3 + aLeaf * 9.) * 0.15;
  mvPosition.x += ww * hh * ${amp.toFixed(3)};
  mvPosition.z += ww * hh * ${(amp * 0.5).toFixed(3)};
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${SEASON_GLSL}\nvarying vec4 vTree;\nvarying vec3 vAt;`)
      // Both sides of a leaf are lit as the crown is.
      .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal = mix(normal, normalize(vNormal), vTree.y);")
      .replace("#include <color_fragment>", `#include <color_fragment>\ndiffuseColor.rgb = forestSeason(diffuseColor.rgb, vTree.x, vTree.y, vTree.z, ${simple ? "leafOf(vAt * 90.)" : "vTree.w"}, normalize((vec4(vNormal, 0.) * viewMatrix).xyz).y);`);
  };
  m.customProgramCacheKey = () => `tree ${amp} ${simple}`;
  return m;
}

const VIEWS = 8, CELL = 128, HALF = 0.56, LOW = -0.04, HIGH = 1.08;

/**
 * Pictures of tree models from eight sides, for trees far enough away that a picture is enough:
 * two triangles each, turned to the camera, lit and seasoned as the models are.
 */
export class TreeImpostors {
  readonly target: any;
  private T: Three;
  private look: ForestLook;
  private rows: number;
  /** Which models lose their leaves. */
  private sheds: boolean[];

  constructor(T: Three, renderer: any, look: ForestLook, models: any[]) {
    this.T = T;
    this.look = look;
    this.rows = models.length * 3;
    this.sheds = models.map((g) => Array.prototype.some.call(g.attributes.aLeaf.array, (v: number) => v >= 1 && v < 1.95));
    this.target = new T.WebGLRenderTarget(VIEWS * CELL, this.rows * CELL, { depthBuffer: true, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter });
    const scene = new T.Scene(), camera = new T.OrthographicCamera(-HALF, HALF, HIGH, LOW, 0.1, 10);
    const mode = { value: 0 }, material = new T.ShaderMaterial({
      side: T.DoubleSide, uniforms: { mode }, vertexColors: true,
      vertexShader: "attribute float aLeaf; varying vec3 vC; varying vec2 vL; void main() { vC = color; vL = vec2(aLeaf, normalize(normal).y); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
      // Row one: colour, as a square root so dark greens keep their steps. Row two: a leaf or bark, which leaf, faces the sky. Row three: the tree without its leaves.
      fragmentShader: "uniform float mode; varying vec3 vC; varying vec2 vL; void main() { if (mode > 1.5 && vL.x > .5) discard; gl_FragColor = mode < .5 || mode > 1.5 ? vec4(sqrt(clamp(vC, 0., 1.)), 1.) : vec4(step(.5, vL.x), fract(vL.x) / .9, vL.y * .5 + .5, 1.); }",
    });
    const was = { target: renderer.getRenderTarget(), auto: renderer.autoClear, clear: renderer.getClearColor(new T.Color()), alpha: renderer.getClearAlpha(), scissor: renderer.getScissorTest(), vp: renderer.getViewport(new T.Vector4()), sc: renderer.getScissor(new T.Vector4()), shadow: renderer.shadowMap?.autoUpdate };
    if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
    renderer.autoClear = false;
    models.forEach((g, k) => {
      const mesh = new T.Mesh(g, material), c = g.attributes.color, n = c.count, mean = [0, 0, 0];
      for (let i = 0; i < n; i++) { mean[0]! += c.getX(i) / n; mean[1]! += c.getY(i) / n; mean[2]! += c.getZ(i) / n; }
      mesh.frustumCulled = false;
      scene.add(mesh);
      for (const row of [0, 1, 2]) {
        mode.value = row;
        // Empty pixels hold the crown's own colour, so a small picture has no dark rim.
        if (row === 1) renderer.setClearColor(new T.Color().setRGB(1, 0.5, 0.75), 0); else renderer.setClearColor(new T.Color().setRGB(...(row ? [0.3, 0.24, 0.18] as RGB : [Math.sqrt(mean[0]!), Math.sqrt(mean[1]!), Math.sqrt(mean[2]!)] as RGB)), 0);
        for (let v = 0; v < VIEWS; v++) {
          const a = (v / VIEWS) * Math.PI * 2;
          camera.position.set(Math.sin(a) * 5, 0, Math.cos(a) * 5);
          camera.lookAt(0, 0, 0);
          this.target.viewport.set(v * CELL, (k * 3 + row) * CELL, CELL, CELL);
          this.target.scissor.set(v * CELL, (k * 3 + row) * CELL, CELL, CELL);
          this.target.scissorTest = true;
          renderer.setRenderTarget(this.target);
          renderer.clear();
          renderer.render(scene, camera);
        }
      }
      scene.remove(mesh);
    });
    this.target.scissorTest = false;
    this.target.viewport.set(0, 0, VIEWS * CELL, this.rows * CELL);
    this.target.scissor.set(0, 0, VIEWS * CELL, this.rows * CELL);
    renderer.setRenderTarget(was.target);
    renderer.setClearColor(was.clear, was.alpha);
    renderer.autoClear = was.auto;
    renderer.setViewport(was.vp);
    renderer.setScissor(was.sc);
    renderer.setScissorTest(was.scissor);
    if (renderer.shadowMap) renderer.shadowMap.autoUpdate = was.shadow;
    material.dispose();
  }

  geometry(): any {
    const T = this.T, g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(new Float32Array([-HALF, LOW, 0, HALF, LOW, 0, HALF, HIGH, 0, -HALF, HIGH, 0]), 3));
    g.setAttribute("normal", new T.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    g.setAttribute("uv", new T.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return g;
  }

  /** The material for the k-th model given to the constructor. */
  material(k: number): any {
    const T = this.T, m = new T.MeshLambertMaterial({ side: T.DoubleSide }), target = this.target, look = this.look;
    m.alphaTest = 0.45;
    m.onBeforeCompile = (shader: any) => {
      shader.uniforms.tTree = { value: target.texture };
      shader.uniforms.fSeason = look.uniforms.fSeason;
      shader.vertexShader = "varying vec3 vPic;\nvarying vec2 vSelf;\n" + shader.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec3 to = cameraPosition - (modelMatrix * vec4(instanceMatrix[3].xyz, 1.)).xyz;
  float face = atan(to.x, to.z), own = atan(instanceMatrix[2].x, instanceMatrix[2].z), s2 = max(1e-6, dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz));
  float turn = face - own, view = mod(floor(turn / ${((Math.PI * 2) / VIEWS).toFixed(6)} + .5), ${VIEWS}.);
  transformed = vec3(cos(turn) * position.x, position.y, -sin(turn) * position.x);
  vPic = vec3((view + clamp(uv.x, .01, .99)) / ${VIEWS}., uv.y, 0.);
  vSelf = vec2(fract(instanceMatrix[3].x * .713 + instanceMatrix[3].z * .371), uv.x * 2. - 1.);
  // Round, not flat: the crown's sides look away.
  vec3 f = normalize(vec3(sin(face), 0., cos(face))), r = vec3(f.z, 0., -f.x);
  vNormal = normalize((viewMatrix * vec4(f * .45 + r * vSelf.y * .6 + vec3(0., .35 + uv.y * .5, 0.), 0.)).xyz);
}
#endif`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${SEASON_GLSL}\nuniform sampler2D tTree;\nvarying vec3 vPic;\nvarying vec2 vSelf;`)
        .replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;")
        .replace("#include <color_fragment>", `#include <color_fragment>
{
  vec2 at = vec2(vPic.x, (${k * 3}. + clamp(vPic.y, .01, .99)) / ${this.rows}.);
  vec4 pic = texture2D(tTree, at), about = texture2D(tTree, at + vec2(0., 1. / ${this.rows}.));
  float leaf = step(.4, about.r), falls = ${this.sheds[k] ? "leaf" : "0."};
  // Where a leaf has gone the tree behind it shows.
  if (falls * step(min(about.g, 1.), fSeason.z * 1.02 - .01) > .5) { pic = texture2D(tTree, at + vec2(0., 2. / ${this.rows}.)); leaf = falls = 0.; about.b = .75; }
  diffuseColor = vec4(pic.rgb * pic.rgb * diffuse, pic.a);
#ifdef USE_INSTANCING_COLOR
  diffuseColor.rgb *= vColor.rgb;
#endif
  diffuseColor.rgb = forestSeason(diffuseColor.rgb, falls, leaf, vSelf.x, about.g, about.b * 2. - 1.);
}`);
    };
    m.customProgramCacheKey = () => `tree picture ${k} of ${this.rows} ${this.sheds[k]}`;
    return m;
  }

  dispose(): void {
    this.target.dispose();
  }
}

/** How much of a canopy colour is trees that shed: canopyShell writes it into the ratio of red to green. */
export const CANOPY_CONIFER: RGB = [0.022, 0.066, 0.03], CANOPY_BROADLEAF: RGB = [0.067, 0.14, 0.031];

/** The season, and the mottle of single crowns, on the far canopy's material. */
export function canopyMaterial(m: any, look: ForestLook): any {
  const own = Object.prototype.hasOwnProperty.call(m, "onBeforeCompile") ? m.onBeforeCompile : null;
  const lo = (CANOPY_CONIFER[0] / CANOPY_CONIFER[1]).toFixed(4), hi = (CANOPY_BROADLEAF[0] / CANOPY_BROADLEAF[1]).toFixed(4);
  m.onBeforeCompile = function (shader: any, renderer: any) {
    own?.call(this, shader, renderer);
    shader.uniforms.fSeason = look.uniforms.fSeason;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec4 vCanopy;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvCanopy = vec4((modelMatrix * vec4(transformed, 1.)).xyz, normalize(mat3(modelMatrix) * normal).y);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${SEASON_GLSL}\nvarying vec4 vCanopy;
float canopyHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{
  // From far away a wood is half its own shade.
  diffuseColor.rgb *= 1.2;
  // One crown about every 7 m, each with a colour of its own in autumn; they blend where they are too small to see.
  vec2 cell = floor(vCanopy.xz / 7.), in7 = fract(vCanopy.xz / 7.) - .5;
  float near = 1. - smoothstep(1.5, 4., length(fwidth(vCanopy.xz)) / 2.), tree = canopyHash(cell), one = canopyHash(floor(vCanopy.xz / 2.3));
  float falls = smoothstep(0., 1., clamp((diffuseColor.r / max(1e-4, diffuseColor.g) - ${lo}) / (${hi} - ${lo}), 0., 1.));
  float kind = mix(falls, step(tree, falls), near);
  diffuseColor.rgb *= mix(1., .72 + .42 * tree + .35 * (.5 - length(in7)), near);
  vec3 c = diffuseColor.rgb;
  // Between crowns a bare wood is twigs and the ground under them.
  c = mix(c, vec3(.1, .075, .055) * (.8 + .4 * one), kind * clamp(fSeason.z * 1.1 - one * .1, 0., 1.) * .9);
  // Snow lies on the crowns, not in the shade between them.
  float crown = (gl_FrontFacing ? vCanopy.w * .52 : .34) * mix(1., .55, kind * fSeason.z);
  float leafy = kind * (1. - fSeason.z);
  vec3 far = forestSeason(c, leafy, 1., .1, .5, crown) + forestSeason(c, leafy, 1., .3, .5, crown) + forestSeason(c, leafy, 1., .5, .5, crown) + forestSeason(c, leafy, 1., .7, .5, crown) + forestSeason(c, leafy, 1., .9, .5, crown);
  diffuseColor.rgb = mix(far / 5., forestSeason(c, leafy, 1., tree, one, crown), near);
}`)
      // Seen from under its edge the shell is the wall of the wood, lit as the trees in it are.
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
if (!gl_FrontFacing) normal = normalize((viewMatrix * vec4(normalize(vec3(cameraPosition.x - vCanopy.x, 0., cameraPosition.z - vCanopy.z)) + vec3(0., .75, 0.), 0.)).xyz);`);
  };
  m.customProgramCacheKey = () => "canopy seasons";

  return m;
}
