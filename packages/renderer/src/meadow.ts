/**
 * Drawing the meadow's plants (slice 58): flowers, ferns, reeds, shrubs and litter from a FloraField
 * (packages/vegetation), one draw call per species whatever the number of plants.
 *
 *  - Instance slots persist: a cell keeps its slots until it leaves, is made again, or crosses a
 *    distance band, so a frame rewrites only the cells that changed.
 *  - Each plant has a range of its own and shrinks away over the last 8 m of it, so nothing pops.
 *  - MeadowLook holds what a game can say about the meadow as a whole: wind, wet ground, night,
 *    the season's tint and up to eight places kept clear. They are shader uniforms: changing one
 *    costs nothing and never rebuilds a plant.
 *  - Plants never collide and never change movement.
 * three is reached through the backend, never imported.
 */
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf } from "./three.ts";
import type { FloraLevel } from "./visual.ts";
import type { PlantSource } from "./plants.ts";

type Three = any;

const STRIDE = 17;
const FADE = 8;
export const MAX_CLEAR = 8;

/** How one species looks. */
export interface FloraModel {
  /** A geometry about one unit wide and high, standing on y = 0, with vertex colours. Default: the built-in of that name. */
  geometry?: any;
  /** A lit material; the meadow's wind and fades are added to it. Default: Lambert with vertex colours. */
  material?: any;
  /** Cast sun shadows. */
  casts?: boolean;
  /** Turns its face to the sun, as a sunflower does. */
  faceSun?: boolean;
  /** Dies back in winter. Default: the built-in flowers do, bushes and ferns stay. */
  annual?: boolean;
}

export interface ClearPlace {
  x: number;
  z: number;
  radius: number;
  /** True: nothing at all stands there. False: it is pressed low around something to be seen. */
  bare?: boolean;
}

/** What a game says about the meadow as a whole. Shared by every species. */
export class MeadowLook {
  /** Wind strength, 1 is a breeze. */
  wind = 1;
  /** 0 dry to 1 wet: darker leaves, and the plants that only show on wet ground. */
  wet = 0;
  /** 0 day to 1 night: the plants that shine. Set from the sky when the host draws it. */
  night = 0;
  /** Lying snow, 0 to 1: it whitens what it covers, and low plants sink into it. */
  snow = 0;
  /** How much of what flowers and sprouts is there, 0 in deep winter to 1. Bushes and grass stay. */
  growth = 1;
  /** Sway and bending, 0 for reduced motion. */
  motion = 1;
  readonly uniforms: Record<string, { value: any }>;
  private clears: ClearPlace[] = [];

  constructor(T: Three) {
    this.uniforms = {
      mTime: { value: 0 }, mWind: { value: 1 }, mWet: { value: 0 }, mNight: { value: 0 }, mMotion: { value: 1 }, mSnow: { value: new T.Vector2(0, 1) }, mSun: { value: 0 },
      mTint: { value: new T.Vector3(1, 1, 1) }, mPlayer: { value: new T.Vector4(0, 0, 0, 1.2) }, mReach: { value: 1 }, mBlades: { value: 96 },
      mClear: { value: Array.from({ length: MAX_CLEAR }, () => new T.Vector4()) },
    };
  }

  /** The season's tint, linear RGB, multiplied with every plant's colour. */
  tint(r: number, g: number, b: number): void {
    this.uniforms.mTint!.value.set(r, g, b);
  }

  /** Places kept clear of plants, the first eight of them: a spell's circle, a chest, a danger zone. */
  clear(places: readonly ClearPlace[]): void {
    this.clears = places.slice(0, MAX_CLEAR);
  }

  frame(f: { x: number; z: number; time: number; mounted?: boolean; vx?: number; vz?: number }, sun: { yaw: number; elevation?: number } | null): void {
    const u = this.uniforms, speed = Math.hypot(f.vx ?? 0, f.vz ?? 0);
    if (sun) {
      if (sun.elevation !== undefined) this.night = Math.min(1, Math.max(0, (2 - sun.elevation) / 8));
      u.mSun!.value = sun.yaw;
    }
    u.mTime!.value = f.time;
    u.mWind!.value = this.wind;
    u.mWet!.value += (this.wet - u.mWet!.value) * 0.025;
    u.mNight!.value = this.night;
    u.mMotion!.value = this.motion;
    u.mSnow!.value.set(this.snow, this.growth);
    u.mPlayer!.value.set(f.x, 0, f.z, f.mounted ? 3.8 : 1.1 + Math.min(1.4, speed * 0.2));
    u.mClear!.value.forEach((v: any, i: number) => {
      const c = this.clears[i];
      v.set(c?.x ?? 0, c?.z ?? 0, c?.radius ?? 0, c?.bare ? 1 : 0);
    });
  }
}

const HEAD = (blades: boolean) => /* glsl */ `
${blades ? "uniform float mBlades;" : "attribute vec4 mPlant;\nattribute vec2 mSlope;"}
uniform float mTime, mWind, mWet, mNight, mMotion, mReach, mSun;
uniform vec2 mSnow;
varying float vTip;
uniform vec4 mPlayer, mClear[${MAX_CLEAR}];
varying float vGlow;
// Waves in world space: neighbours move together, each with a small flutter of its own.
vec2 meadowWind(vec2 p, float phase) {
  float along = dot(p, vec2(.83, .56)), travel = along * .14 - mTime * 1.05;
  float gust = .82 + .12 * sin(along * .042 - mTime * .43) + .06 * sin(along * .019 - mTime * .23 + 1.8);
  float strength = (.13 + .108 * sin(travel) + .035 * sin(travel * 1.71 + .8)) * gust * (1. + mWet * .22);
  float flutter = .014 * sin(mTime * 4.1 + phase * 6.2832 + p.x * .21 + p.y * .13) + .006 * sin(mTime * 7.1 + phase * 8.7);
  return vec2(.83, .56) * strength + vec2(-.56, .83) * flutter;
}
float meadowClear(float d, float radius, float bare) {
  if (radius <= 0.) return 1.;
  float hit = 1. - smoothstep(mix(radius * .4, radius, bare), mix(radius, radius + 1., bare), d);
  return 1. - hit * mix(.88, 1., bare);
}
`;

/** Instance attributes used: mPlant = phase, flex, range, flags; mSlope = rise of the ground per metre. */
const BODY = (faceSun: boolean, blades: boolean) => /* glsl */ `
#ifdef USE_INSTANCING
{
  vec3 at = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.)).xyz;
  ${blades ? "// A tuft needs no data of its own: its place says which it is.\n  vec4 mPlant = vec4(fract(at.x * .713 + at.z * .371), 1.5, mBlades, 0.); vec2 mSlope = vec2(0.);" : ""}
  float away = distance(at.xz, mPlayer.xz), reach = mPlant.z * mReach;
  float here = 1. - smoothstep(max(0., reach - ${FADE.toFixed(1)}), reach, away);
  float flags = mPlant.w;
  if (mod(flags, 2.) > .5) here *= mWet;
  float low = 1.;
  for (int i = 0; i < ${MAX_CLEAR}; i++) low = min(low, meadowClear(distance(at.xz, mClear[i].xy), mClear[i].z, mClear[i].w));
  vec3 p = transformed;
  ${faceSun ? "float turn = mSun + (mPlant.x - .5) * .7, ca = cos(turn), sa = sin(turn); p.xz = vec2(ca * p.x + sa * p.z, -sa * p.x + ca * p.z);" : ""}
  p *= here;
  // They die back one by one, and what is left stands lower in the snow.
  if (mod(floor(flags / 4.), 2.) > .5) p *= smoothstep(-.12, .12, mSnow.y * 1.24 - .12 - mPlant.x);
  p.y *= 1. - ${blades ? ".62" : ".3"} * mSnow.x;
  p.y *= low;
  vec3 w = mat3(instanceMatrix) * p;
  w.y += dot(w.xz, mSlope);
  float t = position.y * position.y;
  vec2 push = (at.xz - mPlayer.xz) / max(.2, away) * (1. - smoothstep(.2, mPlayer.w, away)) * .28;
  w.xz += (meadowWind(at.xz, mPlant.x) * mWind + push) * mMotion * mPlant.y * t * low * here * min(1.6, length(instanceMatrix[1].xyz));
  // Back into the plant's own space, so three's own instancing, shadows and fog carry on from here.
  vec3 sq = vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz), dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz));
  transformed = vec3(dot(w, instanceMatrix[0].xyz), dot(w, instanceMatrix[1].xyz), dot(w, instanceMatrix[2].xyz)) / max(sq, vec3(1e-6));
  vGlow = step(1.5, mod(flags, 4.)) * mNight;
  vTip = position.y;
}
#endif
`;

/** Add the meadow's movement, fades and tint to a material. Its own hook, if it has one, runs first. */
export function meadowMaterial(m: any, look: MeadowLook, faceSun = false, options: { blades?: boolean; soft?: boolean } = {}): any {
  const { blades = false, soft = false } = options;
  const own = Object.prototype.hasOwnProperty.call(m, "onBeforeCompile") ? m.onBeforeCompile : null;
  const ownKey = Object.prototype.hasOwnProperty.call(m, "customProgramCacheKey") ? m.customProgramCacheKey.call(m) : own ? String(own) : "";
  m.onBeforeCompile = function (shader: any, renderer: any) {
    own?.call(this, shader, renderer);
    Object.assign(shader.uniforms, look.uniforms);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${HEAD(blades)}`).replace("#include <begin_vertex>", `#include <begin_vertex>\nvGlow = 0.; vTip = 1.;\n${BODY(faceSun, blades)}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float mWet;\nuniform vec3 mTint;\nuniform vec2 mSnow;\nvarying float vGlow, vTip;")
      // Thin leaves let the light through: both sides are lit, mostly from above, as the ground is.
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>${soft || blades ? `\nnormal = normalize(mix(normal, (viewMatrix * vec4(0., 1., 0., 0.)).xyz, ${blades ? ".85" : ".55"}));` : ""}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= mTint * (1. - mWet * .15);\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(.72, .77, .83), mSnow.x * smoothstep(.1, .9, vTip) * .8);")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vGlow * .42;");
  };
  m.customProgramCacheKey = () => `${ownKey}|meadow${faceSun ? " sun" : ""}${blades ? " blades" : soft ? " soft" : ""}`;
  return m;
}

/** One species' instances. Freed slots are reused; the buffers grow by doubling. */
class Bed {
  free: number[] = [];
  high = 0;
  cap = 128;
  dirty = false;
  readonly mesh: any;
  private T: Three;

  constructor(T: Three, geometry: any, material: any) {
    this.T = T;
    const g = new T.BufferGeometry();
    // The game's own geometry is left as it is: the instance data goes on a copy that shares its vertices.
    for (const [name, a] of Object.entries(geometry.attributes)) g.setAttribute(name, a);
    if (geometry.index) g.setIndex(geometry.index);
    this.mesh = new T.InstancedMesh(g, material, this.cap);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.attributes(null);
  }

  private attributes(old: { m: Float32Array; c: Float32Array; p: Float32Array; s: Float32Array } | null): void {
    const T = this.T, mesh = this.mesh, n = this.cap;
    const make = (size: number, from?: Float32Array) => {
      const a = new Float32Array(n * size);
      if (from) a.set(from);
      const b = new T.InstancedBufferAttribute(a, size);
      b.setUsage(T.DynamicDrawUsage);
      return b;
    };
    mesh.instanceMatrix = make(16, old?.m);
    mesh.instanceColor = make(3, old?.c);
    mesh.geometry.setAttribute("mPlant", make(4, old?.p));
    mesh.geometry.setAttribute("mSlope", make(2, old?.s));
  }

  get arrays(): { m: Float32Array; c: Float32Array; p: Float32Array; s: Float32Array } {
    const { mesh } = this;
    return { m: mesh.instanceMatrix.array, c: mesh.instanceColor.array, p: mesh.geometry.attributes.mPlant.array, s: mesh.geometry.attributes.mSlope.array };
  }

  /** A slot; may replace the arrays, so read `arrays` after it. */
  alloc(): number {
    const i = this.free.length ? this.free.pop()! : this.high++;
    if (this.high > this.cap) {
      const old = this.arrays;
      this.cap *= 2;
      // The old buffers leave the GPU with the geometry they hang on.
      this.mesh.dispose();
      this.mesh.geometry.dispose();
      this.attributes(old);
    }
    this.dirty = true;
    return i;
  }

  release(i: number): void {
    this.mesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16);
    this.free.push(i);
    this.dirty = true;
  }

  upload(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    const { mesh } = this;
    for (const a of [mesh.instanceMatrix, mesh.instanceColor, mesh.geometry.attributes.mPlant, mesh.geometry.attributes.mSlope]) a.needsUpdate = true;
    return true;
  }
}

/**
 * Grass for a host's meadow: a clump of fine, curved blades for each blade of the field, dark at
 * the root and light at the tip, and a cheaper clump of three for the distance.
 */
export function grassTufts(T: Three, look: MeadowLook, webgpu = false): { blade: any; far: any; material: any } {
  const clump = (blades: number, width: number, bends: number) => {
    const pos: number[] = [], col: number[] = [], ix: number[] = [];
    for (let i = 0; i < blades; i++) {
      const a = i * 2.39996, r = 0.06 + 0.42 * Math.sqrt((i + 0.5) / blades), x = Math.cos(a * 1.3) * r, z = Math.sin(a * 1.3) * r, c = Math.cos(a), s = Math.sin(a);
      const h = 0.62 + ((i * 5) % 7) * 0.063, lean = 0.1 + ((i * 3) % 5) * 0.055, w = width * (0.75 + ((i * 7) % 4) * 0.17), base = pos.length / 3;
      for (let k = 0; k <= bends; k++) {
        const t = k / (bends + 1), out = lean * t * t, shade = 0.42 + 0.58 * t;
        for (const side of [-1, 1]) { pos.push(x + c * out - s * side * w * (1 - t * 0.7), h * t, z + s * out + c * side * w * (1 - t * 0.7)); col.push(shade, shade, shade * 0.95); }
        if (k) ix.push(base + k * 2 - 2, base + k * 2 - 1, base + k * 2, base + k * 2 - 1, base + k * 2 + 1, base + k * 2);
      }
      pos.push(x + c * lean, h, z + s * lean); col.push(1.08, 1.06, 0.92);
      ix.push(base + bends * 2, base + bends * 2 + 1, base + bends * 2 + 2);
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new T.Float32BufferAttribute(col, 3));
    g.setIndex(ix);
    g.computeVertexNormals();
    return g;
  };
  const material = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
  return { blade: clump(9, 0.014, 2), far: clump(4, 0.034, 0), material: webgpu ? material : meadowMaterial(material, look, false, { blades: true }) };
}

export class FloraView {
  readonly group: any;
  readonly names: readonly string[];
  readonly meshes: any[];
  readonly mode: "meadow" | "plain";
  readonly reason: string;
  readonly look: MeadowLook;
  level: FloraLevel = { name: "every flower", keep: 1, reach: 1 };
  readonly stats = { writes: 0, uploads: 0 };
  private source: PlantSource;
  private beds: Bed[];
  private annual: boolean[];
  private materials: any[] = [];
  private placed = new Map<string, { born: number; band: number; keep: number; slots: [number, number][] }>();

  constructor(b: ThreeBackend, world: ThreeWorld, source: PlantSource & { names: readonly string[] }, models: Record<string, FloraModel>, look: MeadowLook) {
    const T = b.THREE;
    this.source = source;
    this.look = look;
    this.names = source.names;
    this.mode = b.backend === "webgpu" ? "plain" : "meadow";
    this.reason = this.mode === "plain" ? "The meadow's wind and fades are written for WebGL 2: here its plants stand still." : "";
    this.group = new T.Group();
    this.group.name = "flora";
    const built = floraGeometries(T);
    this.annual = this.names.map((n) => models[n]?.annual ?? ["sunflower", "lupine", "poppy", "yarrow"].includes(n));
    this.beds = this.names.map((name) => {
      const d = models[name] ?? {}, geometry = d.geometry ?? built[name];
      if (!geometry) throw new Error(`The meadow has no model for "${name}". Give it a geometry, or use one of: ${Object.keys(built).join(", ")}.`);
      const material = d.material ?? new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
      if (this.mode === "meadow") meadowMaterial(material, look, d.faceSun, { soft: !d.material });
      this.materials.push(material);
      const bed = new Bed(T, geometry, material);
      bed.mesh.name = name;
      bed.mesh.userData.casts = !!d.casts;
      if (d.casts && this.mode === "meadow") {
        // A plant's shadow moves, shrinks and clears with it.
        bed.mesh.customDepthMaterial = meadowMaterial(new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, side: T.DoubleSide }), look, d.faceSun);
        this.materials.push(bed.mesh.customDepthMaterial);
      }
      this.group.add(bed.mesh);
      return bed;
    });
    for (const g of Object.values(built)) if (!this.beds.some((x) => x.mesh.geometry.attributes.position === g.attributes.position)) g.dispose();
    this.meshes = this.beds.map((x) => x.mesh);
    rootOf(world).add(this.group);
  }

  setLevel(level: FloraLevel): void {
    this.level = level;
    this.look.uniforms.mReach!.value = level.reach;
  }

  /** Bring the drawn plants up to date with the field around (x, z). Returns plants written. */
  sync(x: number, z: number): number {
    const { source, level } = this, s = source.cellSize, half = s * 0.71;
    let writes = 0, relevelled = 0;
    for (const [key, p] of this.placed) if (!source.cells.has(key)) {
      for (const [k, i] of p.slots) this.beds[k]!.release(i);
      this.placed.delete(key);
    }
    for (const cell of source.cells.values()) {
      const d = Math.hypot((cell.cx + 0.5) * s - x, (cell.cz + 0.5) * s - z);
      // A cell holds only the plants whose range reaches the traveler, in 16 m steps with 4 m of play.
      const prev = this.placed.get(cell.key), step = (v: number) => Math.max(0, Math.floor((v - half) / 16));
      let band = step(d);
      if (prev && prev.born === cell.born) {
        if (band !== prev.band && (step(d - 4) === prev.band || step(d + 4) === prev.band)) band = prev.band;
        // After a change of level the cells follow a few at a time.
        const stale = prev.keep !== level.keep && relevelled < 4;
        if (band === prev.band && !stale) continue;
        if (stale) relevelled++;
      }
      if (prev) for (const [k, i] of prev.slots) this.beds[k]!.release(i);
      const slots: [number, number][] = [], p = cell.plants, from = band * 16;
      for (let o = 0; o < cell.count * STRIDE; o += STRIDE) {
        if (p[o + 12]! * level.reach <= from || p[o + 8]! > level.keep) continue;
        const k = p[o]!, bed = this.beds[k]!, i = bed.alloc(), a = bed.arrays, c = Math.cos(p[o + 7]!), n = Math.sin(p[o + 7]!), w = p[o + 4]!, h = p[o + 5]!, dp = p[o + 6]!, m = i * 16;
        a.m[m] = c * w; a.m[m + 1] = 0; a.m[m + 2] = -n * w; a.m[m + 3] = 0;
        a.m[m + 4] = 0; a.m[m + 5] = h; a.m[m + 6] = 0; a.m[m + 7] = 0;
        a.m[m + 8] = n * dp; a.m[m + 9] = 0; a.m[m + 10] = c * dp; a.m[m + 11] = 0;
        a.m[m + 12] = p[o + 1]!; a.m[m + 13] = p[o + 2]!; a.m[m + 14] = p[o + 3]!; a.m[m + 15] = 1;
        a.c[i * 3] = p[o + 9]!; a.c[i * 3 + 1] = p[o + 10]!; a.c[i * 3 + 2] = p[o + 11]!;
        a.p[i * 4] = p[o + 8]!; a.p[i * 4 + 1] = p[o + 14]!; a.p[i * 4 + 2] = p[o + 12]!; a.p[i * 4 + 3] = p[o + 13]! + (this.annual[p[o]!] ? 4 : 0);
        a.s[i * 2] = p[o + 15]!; a.s[i * 2 + 1] = p[o + 16]!;
        slots.push([k, i]);
        writes++;
      }
      this.placed.set(cell.key, { born: cell.born, band, keep: level.keep, slots });
    }
    for (const bed of this.beds) {
      bed.mesh.count = bed.high;
      if (bed.upload()) this.stats.uploads++;
    }
    this.stats.writes += writes;
    return writes;
  }

  /** Plants in the buffers, by species. */
  instances(): Record<string, number> {
    return Object.fromEntries(this.names.map((n, i) => [n, this.beds[i]!.high - this.beds[i]!.free.length]));
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const b of this.beds) { b.mesh.dispose(); b.mesh.geometry.dispose(); }
    for (const m of this.materials) m.dispose();
  }
}

/** Built-in models, one unit high, standing on y = 0, vertex-coloured. The instance colour tints the petals' white. */
export function floraGeometries(T: Three): Record<string, any> {
  type RGB = [number, number, number];
  const tri: number[] = [], col: number[] = [];
  const take = () => {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(new Float32Array(tri.splice(0)), 3));
    g.setAttribute("color", new T.BufferAttribute(new Float32Array(col.splice(0)), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  };
  const face = (a: RGB, b: RGB, c: RGB, lo: RGB, hi: RGB = lo) => { tri.push(...a, ...b, ...c); col.push(...lo, ...lo, ...hi); };
  const stem: RGB = [0.1, 0.22, 0.04], stemDark: RGB = [0.05, 0.12, 0.025], leafC: RGB = [0.12, 0.28, 0.05];
  /** A thin three-sided stalk from one point to another. */
  const stalk = (a: RGB, b: RGB, r: number, lo = stemDark, hi = stem) => {
    for (let i = 0; i < 3; i++) {
      const t = (i / 3) * 6.2832, u = ((i + 1) / 3) * 6.2832;
      const p: RGB = [a[0] + Math.cos(t) * r, a[1], a[2] + Math.sin(t) * r], q: RGB = [a[0] + Math.cos(u) * r, a[1], a[2] + Math.sin(u) * r];
      face(q, p, b, lo, hi);
    }
  };
  /** A pointed leaf or petal folded along its middle: from `o`, along (yaw, pitch), `len` long and `w` wide. */
  const leaf = (o: RGB, yaw: number, pitch: number, len: number, w: number, lo: RGB, hi: RGB, fold = 0.25) => {
    const c = Math.cos(yaw), s = Math.sin(yaw), f = Math.cos(pitch), u = Math.sin(pitch);
    const at = (along: number, side: number, up: number): RGB => [o[0] + c * along * f - s * side - c * up * u, o[1] + along * u + up * f, o[2] + s * along * f + c * side - s * up * u];
    const tip = at(len, 0, 0), l = at(len * 0.5, w / 2, w * fold), r = at(len * 0.5, -w / 2, w * fold), m = at(len * 0.55, 0, 0);
    face(o, l, m, lo, hi); face(l, tip, m, hi); face(o, m, r, lo, hi); face(m, tip, r, hi);
  };
  const out: Record<string, any> = {};

  // Sunflower: the face looks along +z, so faceSun turns it.
  const gold: RGB = [0.82, 0.42, 0.015], goldDeep: RGB = [0.62, 0.24, 0.01], seed: RGB = [0.07, 0.03, 0.012], headAt: RGB = [0, 0.9, 0.05];
  stalk([0, 0, 0], [0, 0.92, 0], 0.028);
  for (const [y, a] of [[0.25, 0.4], [0.4, 2.6], [0.55, 4.6], [0.66, 1.5]] as const) leaf([0, y, 0], a, 0.35, 0.36, 0.24, stemDark, leafC);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * 6.2832, b = ((i + 1) / 14) * 6.2832, m = (a + b) / 2, at = (t: number, r: number, z: number): RGB => [headAt[0] + Math.cos(t) * r, headAt[1] + Math.sin(t) * r, headAt[2] + z];
    const tip = i % 2 ? 0.27 : 0.24;
    face(at(a, 0.1, 0.02), at(b, 0.1, 0.02), at(m, tip, i % 2 ? 0.0 : 0.05), goldDeep, gold);
    face(at(a, 0.115, 0.03), at(b, 0.115, 0.03), [headAt[0], headAt[1], headAt[2] + 0.075], seed, [0.14, 0.07, 0.02]);
    face(at(b, 0.1, 0.0), at(a, 0.1, 0.0), [headAt[0], headAt[1], headAt[2] - 0.05], stemDark, stem);
  }
  out.sunflower = take();

  // Lupine: a tapering spire of small petals over a ring of leaves. Petals are white for the instance colour.
  const white: RGB = [1, 1, 1], pale: RGB = [0.7, 0.7, 0.78];
  const spire = (x: number, z: number, h: number) => {
    stalk([x, 0, z], [x, h, z], 0.022);
    for (let r = 0; r < 8; r++) for (let i = 0; i < 5; i++) {
      const y = h * (0.42 + r * 0.073), w = 0.12 * (1 - r * 0.095), a = i * 1.2566 + r * 0.6;
      leaf([x, y, z], a, 0.7, w, w * 0.85, pale, white, 0.4);
    }
  };
  spire(0, 0, 1); spire(0.2, 0.1, 0.78); spire(-0.14, 0.18, 0.7);
  for (let i = 0; i < 9; i++) leaf([0, 0.1 + (i % 3) * 0.08, 0], i * 0.75, 0.55, 0.36, 0.1, stemDark, leafC);
  out.lupine = take();

  // Poppy: three flowers of four cupped petals with a dark heart.
  for (const [x, z, h] of [[0, 0, 1], [0.24, -0.1, 0.8], [-0.18, 0.2, 0.68]] as const) {
    stalk([x * 0.4, 0, z * 0.4], [x, h, z], 0.014);
    for (let i = 0; i < 5; i++) leaf([x, h - 0.02, z], i * 1.2566, 0.6, 0.23, 0.26, [0.75, 0.6, 0.6], white, 0.2);
    for (let i = 0; i < 4; i++) { const a = i * 1.5708, b = a + 1.5708; face([x + Math.cos(a) * 0.045, h + 0.01, z + Math.sin(a) * 0.045], [x + Math.cos(b) * 0.045, h + 0.01, z + Math.sin(b) * 0.045], [x, h + 0.07, z], [0.03, 0.02, 0.03]); }
  }
  for (let i = 0; i < 7; i++) leaf([0, 0.02, 0], i * 0.95, 0.75, 0.36, 0.07, stemDark, stem);
  out.poppy = take();

  // Yarrow: flat heads of many small flowers.
  for (const [x, z, h] of [[0, 0, 1], [0.22, 0.12, 0.86], [-0.2, 0.06, 0.8], [0.02, -0.24, 0.9]] as const) {
    stalk([x * 0.3, 0, z * 0.3], [x, h, z], 0.014);
    for (let i = 0; i < 7; i++) {
      const a = i * 1.0472, r = i ? 0.09 : 0, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r, y = h - (i ? 0.02 : 0);
      for (let k = 0; k < 4; k++) { const t = k * 1.5708 + i, u = t + 1.5708; face([px + Math.cos(u) * 0.055, y, pz + Math.sin(u) * 0.055], [px + Math.cos(t) * 0.055, y, pz + Math.sin(t) * 0.055], [px, y + 0.035, pz], pale, white); }
    }
  }
  for (let i = 0; i < 8; i++) leaf([0, 0.05, 0], i * 0.83, 0.6, 0.34, 0.08, stemDark, leafC);
  out.yarrow = take();

  // Fern: arching fronds with paired leaflets.
  for (let i = 0; i < 8; i++) {
    const a = i * 0.7854 + (i % 2) * 0.2, c = Math.cos(a), s = Math.sin(a), L = 0.42 + (i % 3) * 0.06;
    for (let k = 1; k < 8; k++) {
      const t = k / 8, p: RGB = [c * L * t, 0.95 * Math.sin(t * 2.1) * (0.85 + (i % 3) * 0.08), s * L * t], w = 0.2 * Math.sin(t * 2.7 + 0.25);
      leaf(p, a + 1.15, 0.12, w, w * 0.42, stemDark, leafC, 0.1); leaf(p, a - 1.15, 0.12, w, w * 0.42, stemDark, leafC, 0.1);
    }
  }
  out.fern = take();

  // Reed: upright blades and two brown heads.
  for (let i = 0; i < 9; i++) { const a = i * 2.4, r = 0.05 + (i % 4) * 0.06; leaf([Math.cos(a) * r, 0, Math.sin(a) * r], a, 1.42 - (i % 3) * 0.09, 0.95 - (i % 4) * 0.1, 0.055, stemDark, [0.2, 0.3, 0.08], 0.2); }
  for (const [x, z, h] of [[0.04, 0.03, 0.98], [-0.1, 0.08, 0.86]] as const) { stalk([x, 0, z], [x, h, z], 0.012); for (let i = 0; i < 5; i++) { const t = i * 1.2566, u = t + 1.2566, q = (k: number, y: number): RGB => [x + Math.cos(k) * 0.03, y, z + Math.sin(k) * 0.03]; face(q(u, h - 0.26), q(t, h - 0.26), q(t, h - 0.06), [0.13, 0.06, 0.025]); face(q(u, h - 0.26), q(t, h - 0.06), q(u, h - 0.06), [0.13, 0.06, 0.025]); } }
  out.reed = take();

  // Bush: twigs under a dome of leaves, not a ball.
  for (let i = 0; i < 64; i++) {
    const y = 1 - ((i + 0.5) / 64) * 1.15, a = i * 2.39996, r = Math.sqrt(Math.max(0, 1 - y * y)), k = 0.36 + ((i * 7) % 5) * 0.025;
    leaf([Math.cos(a) * r * k, 0.42 + y * 0.42, Math.sin(a) * r * k], a, 0.35 + y * 0.8, 0.24, 0.17, [0.035, 0.09, 0.02], [0.09 + ((i * 3) % 4) * 0.012, 0.22, 0.045], 0.15);
  }
  for (let i = 0; i < 5; i++) stalk([0, 0, 0], [Math.cos(i * 1.25) * 0.25, 0.55, Math.sin(i * 1.25) * 0.25], 0.03, [0.06, 0.035, 0.02], [0.08, 0.05, 0.03]);
  out.bush = take();
  return out;
}
