/**
 * Trees, bushes and ferns on three.js (slice 47): the plants of a PlantField (packages/vegetation)
 * drawn with GPU instancing, a detailed and a simple tree model by distance, and wind in the
 * vertex shader; the forest at range as a canopy shell drawn through a horizon ladder; and a
 * probe that measures, from rendered pixels, how much of the view is vegetation at each distance.
 * three is reached through the backend, never imported.
 *
 *  - One instanced mesh per model: conifer and broadleaf trees (detailed and simple), bushes and
 *    ferns, six draw calls whatever the number of plants, one more for each tree's distant picture
 *    and three for each kind a game adds. Instance slots persist: a cell's plants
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
import { floraGeometries } from "./meadow.ts";
import type { PlantLevel } from "./visual.ts";
import { canopyMaterial, ForestLook, simplify, TreeImpostors, treeGeometry, treeMaterial, withLeaves, type TreeModel } from "./trees.ts";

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

/** The models of one kind of tree, as numbers of meshes; far is -1 where there are no pictures. */
type TreeSet = { near: number; simple: number; far: number };
const treeBand = (t: TreeSet, level: PlantLevel, d: number) => (d >= level.trees ? -1 : d < level.detail ? t.near : t.far >= 0 && d >= (level.simple ?? Infinity) ? t.far : t.simple);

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
  /** Models by name: "conifer" and "broadleaf" replace the built-in ones, any other name is a kind of the game's own. */
  models?: Record<string, TreeModel>;
  /** The season, shared with the canopy. */
  look?: ForestLook;
  name?: string;
}

export class PlantView {
  readonly group: any;
  level: PlantLevel | null = null;
  readonly time = { value: 0 };
  readonly stats = { writes: 0, released: 0, instances: [0, 0, 0, 0, 0, 0] as number[], uploads: 0 };
  readonly meshes: any[];
  readonly look: ForestLook;
  private trees = new Map<number, TreeSet>();
  private pictures: TreeImpostors | null = null;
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
    this.look = options.look ?? new ForestLook(T);
    const given = options.models ?? {}, own: { name: string; geometry: any; amp: number; casts: boolean; material?: any }[] = [];
    const built = plantGeometries(T), names = PLANT_MODELS as readonly string[], amp = [0.35, 0.35, 0.3, 0.3, 0.08, 0.14];
    /** Detailed and simple geometry of a game's model. */
    const pair = (m: TreeModel) => {
      const near = m.geometry ? withLeaves(T, m.geometry, m.evergreen) : treeGeometry(T, m.form ?? { shape: "round" });
      return [near, m.simple ? withLeaves(T, m.simple, m.evergreen) : m.geometry ? simplify(T, near) : treeGeometry(T, m.form ?? { shape: "round" }, 0)];
    };
    (["conifer", "broadleaf"] as const).forEach((k, i) => { if (given[k]) { built[i * 2].dispose(); built[i * 2 + 1].dispose(); [built[i * 2], built[i * 2 + 1]] = pair(given[k]!); } });
    built.forEach((geometry, i) => own.push({ name: names[i]!, geometry, amp: amp[i]!, casts: i < 4 }));
    this.trees.set(0, { near: 0, simple: 1, far: -1 });
    this.trees.set(1, { near: 2, simple: 3, far: -1 });
    const extra = Object.keys(given).filter((k) => k !== "conifer" && k !== "broadleaf");
    extra.forEach((name, i) => {
      const [near, simple] = pair(given[name]!);
      this.trees.set(4 + i, { near: own.length, simple: own.length + 1, far: -1 });
      own.push({ name, geometry: near, amp: 0.3, casts: true }, { name: `${name}, simple`, geometry: simple, amp: 0.3, casts: true });
    });
    // Pictures need a renderer to take them with; WebGPU and tests without one keep the simple models.
    if (this.b.backend !== "webgpu" && this.b.renderer?.isWebGLRenderer) {
      const sets = [...this.trees.values()];
      this.pictures = new TreeImpostors(T, this.b.renderer, this.look, sets.map((t) => own[t.near]!.geometry));
      sets.forEach((t, i) => { t.far = own.length; own.push({ name: `${own[t.near]!.name}, picture`, geometry: this.pictures!.geometry(), amp: 0, casts: false, material: this.pictures!.material(i) }); });
    }
    this.stats.instances = own.map(() => 0);
    this.slots = own.map((o) => {
      const mesh = new T.InstancedMesh(o.geometry, o.material ?? this.material(o.amp, /simple/.test(o.name)), 256);
      mesh.name = o.name;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      mesh.instanceMatrix.array.fill(0);
      mesh.instanceColor = new T.InstancedBufferAttribute(new Float32Array(256 * 3), 3);
      mesh.userData.casts = !!options.casts && o.casts;
      this.group.add(mesh);
      return new Slots(mesh, T, 256);
    });
    this.meshes = this.slots.map((s) => s.mesh);
    rootOf(world).add(this.group);
  }

  private material(amp: number, simple: boolean): any {
    const T = this.T;
    if (this.b.backend === "webgpu") {
      const { positionLocal, positionGeometry, sin, vec3 } = T.TSL;
      const t = T.TSL.uniform(0);
      this.webgpuTimes.push(t);
      const h2 = positionGeometry.y.mul(positionGeometry.y);
      const w = sin(t.mul(1.3).add(positionLocal.x.mul(0.11)).add(positionLocal.z.mul(0.07))).mul(0.6).add(sin(t.mul(2.3).add(positionLocal.z.mul(0.3))).mul(0.15));
      const m = new T.MeshLambertNodeMaterial({ vertexColors: true, side: T.DoubleSide });
      m.positionNode = positionLocal.add(vec3(w.mul(h2).mul(amp), 0, w.mul(h2).mul(amp * 0.5)));
      return m;
    }
    return treeMaterial(T, this.look, this.time, amp, simple);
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

  /** Which mesh each kind uses at a distance: the four of the engine, then the game's own trees. */
  private bands(level: PlantLevel, d: number): number[] {
    const out: number[] = plantBands(level, d);
    for (const [kind, t] of this.trees) out[kind] = treeBand(t, level, d);
    return out;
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
      let bands = this.bands(level, d);
      if (prev && prev.born === cell.born) {
        // Hysteresis: keep the old bands while 8 m either side would still give them.
        const near = this.bands(level, Math.max(0, d - 8)), far = this.bands(level, d + 8);
        bands = bands.map((b, k) => (prev.bands[k] === near[k] || prev.bands[k] === far[k] ? prev.bands[k]! : b));
        if (bands.every((b, k) => b === prev.bands[k])) continue;
      }
      if (prev) {
        for (const [m, i] of prev.slots) this.slots[m]!.release(i);
        this.stats.released += prev.slots.length;
      }
      const slots: [number, number][] = [];
      for (let i = 0; i < cell.count; i++) {
        const o = i * STRIDE;
        const m = bands[cell.plants[o]!] ?? -1;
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
      // A kind that grows nowhere near costs no draw.
      sl.mesh.visible = sl.mesh.count > 0;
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
      m.dispose();
    }
    this.pictures?.dispose();
  }
}

/** Unit models (1 m tall before the plant's scale), vertex-coloured, one geometry each. */
export function plantGeometries(T: Three): any[] {
  const low = floraGeometries(T), leafy = (g: any) => withLeaves(T, g);
  const out = [
    treeGeometry(T, { shape: "conifer" }), treeGeometry(T, { shape: "conifer" }, 0),
    treeGeometry(T, { shape: "round" }), treeGeometry(T, { shape: "round" }, 0),
    leafy(low.bush), leafy(low.fern),
  ];
  for (const g of Object.values(low)) g.dispose();
  return out;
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

  constructor(b: ThreeBackend, world: ThreeWorld, ladder: ConstructorParameters<typeof LadderView>[2], look?: ForestLook) {
    const T = b.THREE;
    this.group = new T.Group();
    this.group.name = "canopy";
    this.hole = b.holedGroundMaterial();
    // Seen from under the canopy (the player stands in the forest, the shell's cut edge ahead),
    // the underside is the forest wall; culling it would show bare ground where trees are.
    this.hole.material.side = T.DoubleSide;
    if (look && b.backend !== "webgpu") canopyMaterial(this.hole.material, look);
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

  /**
   * Each given mesh's share of the pixels that show a surface, 0 to 1: the scene is drawn once in
   * flat colours, everything in the way included, with the movement and fades its material has.
   */
  shares(world: ThreeWorld, camera: any, meshes: { name: string; mesh: any }[]): Record<string, number> {
    const T = this.T, r = this.b.renderer, out: Record<string, number> = {};
    if (!this.target) this.target = new T.WebGLRenderTarget(this.width, this.height, { depthBuffer: true });
    const id = new Map(meshes.map((m, i) => [m.mesh, i + 1]));
    const saved = { bg: world.scene.background, fog: world.scene.fog, sky: world.sky?.visible, target: r.getRenderTarget(), scissor: r.getScissorTest(), tone: r.toneMapping };
    const swapped: [any, any][] = [], hidden: any[] = [], flat: any[] = [];
    world.scene.background = new T.Color(0, 0, 0);
    world.scene.fog = null;
    r.toneMapping = 0;
    if (world.sky) world.sky.visible = false;
    world.scene.traverse((o: any) => {
      if (o.userData.overlay && o.visible) { o.visible = false; hidden.push(o); }
      if (!o.isMesh || o === world.sky || o.parent === world.sky || o.userData.overlay) return;
      const n = id.get(o) ?? 0, orig = Array.isArray(o.material) ? o.material[0] : o.material;
      const m = new T.MeshBasicMaterial({ color: new T.Color().setRGB(n ? 1 : 0, n / 32, 1), side: orig.side, clippingPlanes: orig.clippingPlanes, clipIntersection: orig.clipIntersection });
      m.fog = false;
      if (n) {
        m.onBeforeCompile = (shader: any, renderer: any) => {
          orig.onBeforeCompile.call(orig, shader, renderer);
          // The colour is the answer: nothing may tint it.
          shader.fragmentShader = shader.fragmentShader.replace(/#include <opaque_fragment>[\s\S]*$/, `gl_FragColor = vec4( 1., ${(n / 32).toFixed(5)}, 1., 1. );\n}`);
        };
        m.customProgramCacheKey = () => `share ${n} ${orig.customProgramCacheKey()}`;
      }
      flat.push(m);
      swapped.push([o, o.material]);
      o.material = m;
    });
    const auto = r.shadowMap?.autoUpdate;
    if (r.shadowMap) r.shadowMap.autoUpdate = false;
    r.setScissorTest(false);
    r.setRenderTarget(this.target);
    r.clear();
    r.render(world.scene, camera);
    const px = new Uint8Array(this.width * this.height * 4), count = new Map<number, number>();
    r.readRenderTargetPixels(this.target, 0, 0, this.width, this.height, px);
    let all = 0;
    for (let p = 0; p < px.length; p += 4) {
      if (px[p + 2]! < 128) continue;
      all++;
      if (px[p]! > 128) { const n = Math.round((px[p + 1]! / 255) * 32); count.set(n, (count.get(n) ?? 0) + 1); }
    }
    for (const [o, m] of swapped) o.material = m;
    for (const m of flat) m.dispose();
    for (const o of hidden) o.visible = true;
    world.scene.background = saved.bg;
    world.scene.fog = saved.fog;
    r.toneMapping = saved.tone;
    if (world.sky) world.sky.visible = saved.sky;
    if (r.shadowMap) r.shadowMap.autoUpdate = auto;
    r.setRenderTarget(saved.target);
    r.setScissorTest(saved.scissor);
    meshes.forEach((m, i) => (out[m.name] = all ? +((count.get(i + 1) ?? 0) / all).toFixed(5) : 0));
    return out;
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
