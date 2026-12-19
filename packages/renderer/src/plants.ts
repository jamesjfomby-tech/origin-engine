/**
 * Trees, bushes and ferns on three.js (slice 47): the plants of a PlantField (packages/vegetation)
 * drawn with GPU instancing, a detailed and a simple tree model by distance, and wind in the
 * vertex shader; the forest at range as a canopy shell drawn through a horizon ladder; and a
 * probe that measures, from rendered pixels, how much of the view is vegetation at each distance.
 * three is reached through the backend, never imported.
 *
 *  - One instanced mesh per model: conifer and broadleaf trees (detailed and simple), bushes and
 *    ferns, six draw calls whatever the number of plants. Instance slots persist: a cell's plants
 *    keep their slots until the cell leaves, changes distance band or is regrown, so a frame
 *    rewrites only the cells that changed (counted in `stats.writes`).
 *  - Distance bands are chosen per cell with 8 m of hysteresis, so a cell on a boundary does not
 *    flip between models every frame.
 *  - Wind sways each model by its height after instancing, in world space, on WebGL 2 (GLSL) and
 *    WebGPU (TSL), the same way the grass does.
 *  - Plants never collide. The coverage probe draws only the ground, so it never sees them.
 */
import type { LadderView, ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf } from "./three.ts";
import type { PlantLevel } from "./visual.ts";

type Three = any;

/** A field's resident cells, as PlantField has them. */
export interface PlantSource {
  cells: Map<string, { key: string; cx: number; cz: number; plants: Float32Array; count: number; born: number }>;
  cellSize: number;
}

const STRIDE = 7;
/** Models: 0 conifer detailed, 1 conifer simple, 2 broadleaf detailed, 3 broadleaf simple, 4 bush, 5 fern. */
export const PLANT_MODELS = ["conifer", "conifer, simple", "broadleaf", "broadleaf, simple", "bush", "fern"] as const;

/**
 * Which model each kind uses for a cell at distance d, or -1 when it is not drawn as a model.
 * Kinds: 0 conifer, 1 broadleaf, 2 bush, 3 fern.
 */
export function plantBands(level: PlantLevel, d: number): [number, number, number, number] {
  const tree = (detailed: number, simple: number) => (d < level.detail ? detailed : d < level.trees ? simple : -1);
  return [tree(0, 1), tree(2, 3), d < level.bushes ? 4 : -1, d < level.ferns ? 5 : -1];
}

/** Column-major 4×4: rotate about y by `yaw`, scale by `s`, translate. */
export function plantMatrix(out: Float32Array, o: number, x: number, y: number, z: number, s: number, yaw: number): void {
  const c = Math.cos(yaw) * s, n = Math.sin(yaw) * s;
  out[o] = c; out[o + 1] = 0; out[o + 2] = -n; out[o + 3] = 0;
  out[o + 4] = 0; out[o + 5] = s; out[o + 6] = 0; out[o + 7] = 0;
  out[o + 8] = n; out[o + 9] = 0; out[o + 10] = c; out[o + 11] = 0;
  out[o + 12] = x; out[o + 13] = y; out[o + 14] = z; out[o + 15] = 1;
}

/** Slots of one instanced mesh: freed slots are reused, the buffer grows by doubling. */
class Slots {
  free: number[] = [];
  high = 0;
  cap: number;
  dirty = false;
  readonly mesh: any;
  private T: Three;
  constructor(mesh: any, T: Three, cap: number) {
    this.mesh = mesh;
    this.T = T;
    this.cap = cap;
  }
  alloc(): number {
    const i = this.free.length ? this.free.pop()! : this.high++;
    if (this.high > this.cap) this.grow();
    return i;
  }
  release(i: number): void {
    this.mesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16);
    this.free.push(i);
    this.dirty = true;
  }
  private grow(): void {
    const T = this.T;
    const cap = this.cap * 2;
    const m = new Float32Array(cap * 16);
    m.set(this.mesh.instanceMatrix.array);
    this.mesh.instanceMatrix = new T.InstancedBufferAttribute(m, 16);
    const c = new Float32Array(cap * 3);
    c.set(this.mesh.instanceColor.array);
    this.mesh.instanceColor = new T.InstancedBufferAttribute(c, 3);
    this.cap = cap;
  }
}

export interface PlantViewOptions {
  /** Mark trees to cast sun shadows (the shadow rig reads userData.casts). */
  casts?: boolean;
  name?: string;
}

export class PlantView {
  readonly group: any;
  level: PlantLevel | null = null;
  readonly time = { value: 0 };
  readonly stats = { writes: 0, released: 0, instances: [0, 0, 0, 0, 0, 0] as number[], uploads: 0 };
  readonly meshes: any[];
  private T: Three;
  private b: ThreeBackend;
  private source: PlantSource;
  private slots: Slots[];
  private placed = new Map<string, { born: number; bands: number[]; slots: [number, number][] }>();

  constructor(b: ThreeBackend, world: ThreeWorld, source: PlantSource, options: PlantViewOptions = {}) {
    this.b = b;
    this.T = b.THREE;
    this.source = source;
    const T = this.T;
    this.group = new T.Group();
    this.group.name = options.name ?? "plants";
    const geos = plantGeometries(T);
    const amp = [0.35, 0.35, 0.3, 0.3, 0.08, 0.14];
    this.slots = geos.map((g, i) => {
      const mesh = new T.InstancedMesh(g, this.material(amp[i]!, i === 5), 256);
      mesh.name = PLANT_MODELS[i];
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      mesh.instanceMatrix.array.fill(0);
      mesh.instanceColor = new T.InstancedBufferAttribute(new Float32Array(256 * 3), 3);
      mesh.userData.casts = !!options.casts && i < 4;
      this.group.add(mesh);
      return new Slots(mesh, T, 256);
    });
    this.meshes = this.slots.map((s) => s.mesh);
    rootOf(world).add(this.group);
  }

  private material(amp: number, doubleSided: boolean): any {
    const T = this.T;
    const side = doubleSided ? T.DoubleSide : T.FrontSide;
    if (this.b.backend === "webgpu") {
      const { positionLocal, positionGeometry, sin, vec3 } = T.TSL;
      const t = T.TSL.uniform(0);
      this.webgpuTimes.push(t);
      const h2 = positionGeometry.y.mul(positionGeometry.y);
      const w = sin(t.mul(1.3).add(positionLocal.x.mul(0.11)).add(positionLocal.z.mul(0.07))).mul(0.6).add(sin(t.mul(2.3).add(positionLocal.z.mul(0.3))).mul(0.15));
      const m = new T.MeshLambertNodeMaterial({ vertexColors: true, side });
      m.positionNode = positionLocal.add(vec3(w.mul(h2).mul(amp), 0, w.mul(h2).mul(amp * 0.5)));
      return m;
    }
    const m = new T.MeshLambertMaterial({ vertexColors: true, side });
    const time = this.time;
    m.onBeforeCompile = (shader: any) => {
      shader.uniforms.uTime = time;
      shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
  float hh = position.y * position.y;
  float ww = sin(uTime * 1.3 + mvPosition.x * 0.11 + mvPosition.z * 0.07) * 0.6 + sin(uTime * 2.3 + mvPosition.z * 0.3) * 0.15;
  mvPosition.x += ww * hh * ${amp.toFixed(3)};
  mvPosition.z += ww * hh * ${(amp * 0.5).toFixed(3)};
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;`,
      );
    };
    m.customProgramCacheKey = () => `plant-wind-${amp}`;
    return m;
  }
  private webgpuTimes: any[] = [];

  private warming = false;

  /**
   * While on, every model draws at least one instance (a zero matrix, so nothing shows), so its
   * programs (screen, post target, shadow depth) compile on the loading screen. A model with no
   * instances is skipped by the renderer and would otherwise compile the first time a plant of
   * that kind comes near, in the middle of play.
   */
  warm(on: boolean): void {
    this.warming = on;
    for (const sl of this.slots) sl.mesh.count = on ? Math.max(1, sl.high) : sl.high;
  }

  setLevel(level: PlantLevel): void {
    this.level = level;
  }

  setTime(seconds: number): void {
    this.time.value = seconds;
    for (const t of this.webgpuTimes) t.value = seconds;
  }

  /**
   * Bring the instances up to date with the field around (x, z): new and regrown cells are
   * written, cells that left are released, cells that crossed a distance band move model.
   */
  sync(x: number, z: number): number {
    const level = this.level;
    if (!level) return 0;
    const s = this.source.cellSize;
    let writes = 0;
    for (const [key, p] of this.placed) {
      if (!this.source.cells.has(key)) {
        for (const [m, i] of p.slots) this.slots[m]!.release(i);
        this.stats.released += p.slots.length;
        this.placed.delete(key);
      }
    }
    for (const cell of this.source.cells.values()) {
      const d = Math.hypot((cell.cx + 0.5) * s - x, (cell.cz + 0.5) * s - z);
      const prev = this.placed.get(cell.key);
      let bands = plantBands(level, d);
      if (prev && prev.born === cell.born) {
        // Hysteresis: keep the old bands while 8 m either side would still give them.
        const near = plantBands(level, Math.max(0, d - 8)), far = plantBands(level, d + 8);
        bands = bands.map((b, k) => (prev.bands[k] === near[k] || prev.bands[k] === far[k] ? prev.bands[k]! : b)) as typeof bands;
        if (bands.every((b, k) => b === prev.bands[k])) continue;
      }
      if (prev) {
        for (const [m, i] of prev.slots) this.slots[m]!.release(i);
        this.stats.released += prev.slots.length;
      }
      const slots: [number, number][] = [];
      for (let i = 0; i < cell.count; i++) {
        const o = i * STRIDE;
        const m = bands[cell.plants[o]! as 0 | 1 | 2 | 3];
        if (m < 0) continue;
        const sl = this.slots[m]!;
        const at = sl.alloc();
        plantMatrix(sl.mesh.instanceMatrix.array, at * 16, cell.plants[o + 1]!, cell.plants[o + 2]!, cell.plants[o + 3]!, cell.plants[o + 4]!, cell.plants[o + 5]!);
        // A little colour per plant, from its phase.
        const v = 0.85 + 0.3 * ((Math.sin(cell.plants[o + 6]! * 3.7) + 1) / 2);
        const c = sl.mesh.instanceColor.array;
        c[at * 3] = v * 0.97; c[at * 3 + 1] = v; c[at * 3 + 2] = v * 0.94;
        sl.dirty = true;
        slots.push([m, at]);
        writes++;
      }
      this.placed.set(cell.key, { born: cell.born, bands, slots });
    }
    for (let m = 0; m < this.slots.length; m++) {
      const sl = this.slots[m]!;
      sl.mesh.count = this.warming ? Math.max(1, sl.high) : sl.high;
      this.stats.instances[m] = sl.high - sl.free.length;
      if (sl.dirty) {
        sl.mesh.instanceMatrix.needsUpdate = true;
        sl.mesh.instanceColor.needsUpdate = true;
        sl.dirty = false;
        this.stats.uploads++;
      }
    }
    this.stats.writes += writes;
    return writes;
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const m of this.meshes) {
      m.geometry.dispose();
      m.material.dispose();
    }
  }
}

/** Unit models (1 m tall before the plant's scale), vertex-coloured, one geometry each. */
export function plantGeometries(T: Three): any[] {
  const part = (g: any, color: [number, number, number], dark = 0.55, transform?: (g: any) => void) => {
    transform?.(g);
    const ng = g.index ? g.toNonIndexed() : g;
    const pos = ng.attributes.position;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < pos.count; i++) { lo = Math.min(lo, pos.getY(i)); hi = Math.max(hi, pos.getY(i)); }
    const cols = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const t = hi > lo ? (pos.getY(i) - lo) / (hi - lo) : 1;
      const k = dark + (1 - dark) * t;
      cols[i * 3] = color[0] * k; cols[i * 3 + 1] = color[1] * k; cols[i * 3 + 2] = color[2] * k;
    }
    ng.setAttribute("color", new T.BufferAttribute(cols, 3));
    if (!ng.attributes.normal) ng.computeVertexNormals();
    return ng;
  };
  const merge = (parts: any[]) => {
    const n = parts.reduce((a, g) => a + g.attributes.position.count, 0);
    const out = new T.BufferGeometry();
    for (const name of ["position", "normal", "color"]) {
      const arr = new Float32Array(n * 3);
      let o = 0;
      for (const g of parts) { arr.set(g.attributes[name].array, o); o += g.attributes[name].array.length; }
      out.setAttribute(name, new T.BufferAttribute(arr, 3));
    }
    out.computeBoundingSphere();
    return out;
  };
  const bark: [number, number, number] = [0.11, 0.06, 0.03];
  const pine: [number, number, number] = [0.03, 0.09, 0.04];
  const leaf: [number, number, number] = [0.07, 0.17, 0.04];
  const bushC: [number, number, number] = [0.06, 0.13, 0.04];
  const fernC: [number, number, number] = [0.08, 0.2, 0.05];
  const at = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => (g: any) => { g.scale(sx, sy, sz); g.translate(x, y, z); };
  const trunk = (r: number, h: number, seg: number) => part(new T.CylinderGeometry(r * 0.7, r, h, seg), bark, 0.7, at(0, h / 2, 0));
  const conifer = merge([
    trunk(0.03, 0.3, 7),
    part(new T.ConeGeometry(0.27, 0.42, 10), pine, 0.5, at(0, 0.36, 0)),
    part(new T.ConeGeometry(0.21, 0.36, 10), pine, 0.5, at(0, 0.6, 0)),
    part(new T.ConeGeometry(0.14, 0.3, 10), pine, 0.5, at(0, 0.84, 0)),
  ]);
  const coniferSimple = merge([trunk(0.03, 0.2, 4), part(new T.ConeGeometry(0.26, 0.85, 6), pine, 0.5, at(0, 0.57, 0))]);
  const broadleaf = merge([
    trunk(0.04, 0.55, 7),
    part(new T.IcosahedronGeometry(0.3, 1), leaf, 0.5, at(0, 0.68, 0, 1, 0.85, 1)),
    part(new T.IcosahedronGeometry(0.2, 1), leaf, 0.55, at(0.14, 0.82, 0.06, 1, 0.8, 1)),
  ]);
  const broadleafSimple = merge([trunk(0.04, 0.5, 4), part(new T.IcosahedronGeometry(0.32, 0), leaf, 0.5, at(0, 0.68, 0, 1, 0.85, 1))]);
  const bush = merge([part(new T.IcosahedronGeometry(0.5, 1), bushC, 0.45, at(0, 0.3, 0, 1, 0.65, 1))]);
  const fronds = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    fronds.push(part(new T.PlaneGeometry(0.22, 0.9), fernC, 0.4, (g: any) => {
      g.translate(0, 0.45, 0);
      g.rotateX(-0.9);
      g.rotateY(a);
    }));
  }
  const fern = merge(fronds);
  return [conifer, coniferSimple, broadleaf, broadleafSimple, bush, fern];
}

/**
 * The forest at range: a canopy shell (canopyShell in packages/vegetation) drawn through a horizon
 * ladder, with a square hole around the player where the plant models are drawn. Its meshes live
 * in their own group, not in the world's ground, so the coverage probe never counts them.
 */
export class CanopyView {
  readonly group: any;
  readonly view: LadderView;
  private hole: { material: any; setHole(square: [number, number, number, number] | null): void };

  constructor(b: ThreeBackend, world: ThreeWorld, ladder: ConstructorParameters<typeof LadderView>[2]) {
    const T = b.THREE;
    this.group = new T.Group();
    this.group.name = "canopy";
    this.hole = b.holedGroundMaterial();
    // Seen from under the canopy (the player stands in the forest, the shell's cut edge ahead),
    // the underside is the forest wall; culling it would show bare ground where trees are.
    this.hole.material.side = T.DoubleSide;
    this.view = b.ladderView(world, ladder, this.hole.material);
    for (const m of this.view.meshes) this.group.add(m); // out of world.ground
    rootOf(world).add(this.group);
  }

  /** The models cover a circle of `radius`; the shell's hole is the square inside it, so nothing is left bare. */
  setHole(x: number, z: number, radius: number): void {
    const h = (radius / Math.SQRT2) * 0.98;
    this.hole.setHole([x - h, z - h, x + h, z + h]);
  }

  sync(): number {
    return this.view.sync();
  }
}

const MASK_VERT = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
varying float vDist;
void main() {
  vec4 mvPosition = vec4(position, 1.0);
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
  mvPosition = modelViewMatrix * mvPosition;
  vDist = length(mvPosition.xyz);
  gl_Position = projectionMatrix * mvPosition;
  #include <clipping_planes_vertex>
}`;

const MASK_FRAG = /* glsl */ `
#include <clipping_planes_pars_fragment>
uniform float maxDist;
uniform float veg;
varying float vDist;
void main() {
  #include <clipping_planes_fragment>
  gl_FragColor = vec4(clamp(vDist / maxDist, 0.0, 1.0), veg, 1.0, 1.0);
}`;

export interface BandShare {
  from: number;
  to: number;
  /** Pixels showing anything in this distance band. */
  pixels: number;
  /** Of those, pixels showing vegetation. */
  vegetation: number;
  share: number;
}

/**
 * From a mask read back as RGBA bytes (R: distance / maxDist, G: 255 for vegetation, B: 255 for
 * any surface), the share of each distance band that is vegetation.
 */
export function bandShares(pixels: ArrayLike<number>, maxDist: number, bands: number[]): BandShare[] {
  const out: BandShare[] = [];
  for (let i = 0; i + 1 < bands.length; i++) out.push({ from: bands[i]!, to: bands[i + 1]!, pixels: 0, vegetation: 0, share: 0 });
  for (let p = 0; p < pixels.length; p += 4) {
    if (pixels[p + 2]! < 128) continue;
    const d = (pixels[p]! / 255) * maxDist;
    let k = 0;
    while (k < out.length - 1 && d >= out[k]!.to) k++;
    if (d < out[0]!.from || d >= out[out.length - 1]!.to) continue;
    out[k]!.pixels++;
    if (pixels[p + 1]! >= 128) out[k]!.vegetation++;
  }
  for (const b of out) b.share = b.pixels ? +(b.vegetation / b.pixels).toFixed(4) : 0;
  return out;
}

/**
 * Measures how much of the view is vegetation at each distance, from rendered pixels: the scene
 * is drawn once with every surface writing its distance, vegetation marked, the sky left empty,
 * each material's own clipping (the holes in the ground and the canopy) kept.
 */
export class VegetationProbe {
  private T: Three;
  private target: any = null;
  private masks = new WeakMap<object, any>();
  private b: ThreeBackend;
  readonly width: number;
  readonly height: number;

  constructor(b: ThreeBackend, width = 320, height = 180) {
    this.b = b;
    this.T = b.THREE;
    this.width = width;
    this.height = height;
  }

  private mask(orig: any, veg: boolean, maxDist: number): any {
    const key = orig;
    let pair = this.masks.get(key);
    if (!pair) {
      const T = this.T;
      const make = (v: number) => new T.ShaderMaterial({ vertexShader: MASK_VERT, fragmentShader: MASK_FRAG, uniforms: { maxDist: { value: maxDist }, veg: { value: v } }, clipping: true });
      pair = [make(0), make(1)];
      this.masks.set(key, pair);
    }
    const m = pair[veg ? 1 : 0];
    m.uniforms.maxDist.value = maxDist;
    m.clippingPlanes = orig.clippingPlanes ?? null;
    m.clipIntersection = !!orig.clipIntersection;
    m.side = orig.side ?? this.T.FrontSide;
    return m;
  }

  measure(world: ThreeWorld, camera: any, vegetation: any[], maxDist: number, bands: number[]): BandShare[] {
    const T = this.T;
    const r = this.b.renderer;
    if (!this.target) this.target = new T.WebGLRenderTarget(this.width, this.height, { depthBuffer: true });
    const scene = world.scene;
    const vegSet = new Set<any>();
    for (const root of vegetation) root.traverse((o: any) => vegSet.add(o));
    const saved = { bg: scene.background, fog: scene.fog, sky: world.sky?.visible };
    const swapped: [any, any][] = [];
    scene.background = new T.Color(0, 0, 0);
    scene.fog = null;
    if (world.sky) world.sky.visible = false;
    const overlays: any[] = [];
    scene.traverse((o: any) => {
      // Rain is drawn over the scene, it is not a surface in it.
      if (o.userData.overlay && o.visible) { o.visible = false; overlays.push(o); }
      if (!o.isMesh || o === world.sky || o.parent === world.sky || o.userData.overlay) return;
      swapped.push([o, o.material]);
      o.material = this.mask(o.material, vegSet.has(o), maxDist);
    });
    const shadowAuto = r.shadowMap?.autoUpdate;
    if (r.shadowMap) r.shadowMap.autoUpdate = false;
    const prev = r.getRenderTarget();
    const scissor = r.getScissorTest();
    r.setScissorTest(false);
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, camera);
    const px = new Uint8Array(this.width * this.height * 4);
    r.readRenderTargetPixels(this.target, 0, 0, this.width, this.height, px);
    r.setRenderTarget(prev);
    r.setScissorTest(scissor);
    if (r.shadowMap) r.shadowMap.autoUpdate = shadowAuto;
    for (const [o, m] of swapped) o.material = m;
    for (const o of overlays) o.visible = true;
    scene.background = saved.bg;
    scene.fog = saved.fog;
    if (world.sky) world.sky.visible = saved.sky;
    return bandShares(px, maxDist, bands);
  }
}
