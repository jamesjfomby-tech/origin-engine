/**
 * ThreeBackend: the real render backend, on three.js.
 *
 * One class draws the engine's world systems on either WebGL 2 (three's WebGLRenderer, the
 * qualified default) or WebGPU (three's WebGPURenderer), chosen by decideBackend().
 *
 *  - LadderView draws a HorizonLadder: one mesh per level, re-uploaded only when the level's
 *    version changes. Positions, colours and normals arrive finished (from the ladder or a
 *    worker), so the main thread does not compute anything per vertex.
 *  - GrassView draws anything with a `cells` map of GrassCell (GrassField, RebuildingGrass):
 *    one instanced mesh per world cell, wind on the GPU, optional far-cell thinning.
 *  - TerrainMeshView draws a TerrainService mesh. ChunkView draws the ChunkStreamer
 *    baseline for comparisons.
 *  - applyLightPlan() maps LightingService's plan (key light, fog) onto the scene.
 *  - CoverageProbe measures ground coverage from rendered pixels: every pixel whose ray
 *    must hit land within a distance and still shows sky is a hole.
 *
 * three.js is passed in, never imported, so this module runs under Node for tests and the
 * browser kit stays free of a bundler. The page decides how three is loaded.
 */
import { bladeMatrices, bladeTints, type GrassCell } from "../../vegetation/src/field.ts";
import { decideBackend, probeBackends, type BackendCaps, type BackendRequest, type RenderBackend } from "../../webgpu/src/index.ts";

type Three = any;

export interface WorldOptions {
  fog?: string;
  fogNear?: number;
  fogFar?: number;
  sky?: { top: string; mid: string; horizon: string; radius?: number };
  sun?: { color: string; intensity: number; position: [number, number, number]; disc?: string };
  hemi?: { sky: string; ground: string; intensity: number };
}

export interface ThreeWorld {
  scene: any;
  ground: any;
  grass: any;
  sky: any | null;
  sunLight: any;
  hemiLight: any;
  base: { sun: number; hemi: number; fogFar: number };
  /** Where a view puts its objects. Default: the scene. A host gives each system a group of its own (slice 53). */
  root?: any;
  /** The fog a view may move. Default: the scene's. A host that does not own the game's fog gives a stand-in. */
  fog?: any;
}

/** Where a view's objects go. */
export const rootOf = (world: ThreeWorld): any => world.root ?? world.scene;
/** The fog a view follows and may change. */
export const fogOf = (world: ThreeWorld): any => (world.fog === undefined ? world.scene.fog : world.fog);

export interface RenderStats {
  calls: number;
  triangles: number;
}

export interface CreateOptions {
  canvas: any;
  requested?: BackendRequest;
  /** Returns the three.js namespace for a backend: three for webgl2, three/webgpu (+TSL) for webgpu. */
  load: (backend: RenderBackend) => Promise<Three>;
  caps?: BackendCaps;
  antialias?: boolean;
  pixelRatio?: number;
  /** How long a new WebGPU device must survive its first frame before it is trusted. */
  startupCheckMs?: number;
}

export class ThreeBackend {
  readonly THREE: Three;
  readonly renderer: any;
  readonly backend: RenderBackend;
  readonly reason: string;
  canvas: any;
  private windTime: any;
  private grassMaterial: any;
  private bladeGeometry: any;
  readonly tintPalette: number[][];
  /** Set when the GPU device is lost, with the browser's reason. */
  lost: string | null = null;
  /** False when the renderer belongs to a game: dispose() then leaves it alone. */
  readonly owned: boolean;

  private constructor(THREE: Three, renderer: any, backend: RenderBackend, reason: string, canvas: any, owned = true) {
    this.owned = owned;
    this.THREE = THREE;
    this.renderer = renderer;
    this.backend = backend;
    this.reason = reason;
    this.canvas = canvas;
    this.tintPalette = ["#8fae55", "#a8b35c", "#c9b46a", "#7f9e4a"].map((h) => {
      const c = new THREE.Color(h);
      return [c.r, c.g, c.b];
    });
    this.bladeGeometry = this.makeBlade();
    const wind = this.makeGrassMaterial();
    this.grassMaterial = wind.material;
    this.windTime = wind.time;
  }

  /**
   * Pick a backend, load three for it and start the renderer. If WebGPU fails to start,
   * the canvas is replaced (a canvas that asked for WebGPU cannot give WebGL) and WebGL 2
   * is used, with the reason recorded.
   */
  static async create(options: CreateOptions): Promise<ThreeBackend> {
    const caps = options.caps ?? (await probeBackends());
    const decision = decideBackend(options.requested ?? "auto", caps);
    let canvas = options.canvas;
    if (decision.backend === "webgpu") {
      try {
        const T = await options.load("webgpu");
        const renderer = new T.WebGPURenderer({ canvas, antialias: options.antialias ?? true, powerPreference: "high-performance" });
        await renderer.init();
        if (!renderer.backend?.isWebGPUBackend) throw new Error("three.js started its WebGL fallback instead of WebGPU");
        renderer.setPixelRatio(options.pixelRatio ?? 1);
        // Present one frame and give the device time to fail. Some drivers and headless
        // browsers hand out a device that is destroyed as soon as the canvas presents.
        let lost: string | null = null;
        let backendRef: ThreeBackend | null = null;
        renderer.backend.device?.lost?.then((info: any) => {
          lost = `${info?.reason ?? "unknown"}: ${info?.message ?? ""}`;
          if (backendRef) backendRef.lost = lost;
          console.error(`WebGPU device lost (${lost})`);
        });
        renderer.render(new T.Scene(), new T.PerspectiveCamera());
        await new Promise((r) => setTimeout(r, options.startupCheckMs ?? 250));
        if (lost) {
          try {
            renderer.dispose();
          } catch {
            // The device is already gone; nothing left to release.
          }
          throw new Error(`the device was lost on its first frame (${lost})`);
        }
        backendRef = new ThreeBackend(T, renderer, "webgpu", decision.reason, canvas);
        return backendRef;
      } catch (error) {
        if (!caps.webgl2) throw error;
        const fresh = canvas.ownerDocument?.createElement("canvas");
        if (fresh && canvas.parentNode) {
          fresh.id = canvas.id;
          fresh.className = canvas.className;
          canvas.replaceWith(fresh);
          canvas = fresh;
        }
        decision.reason = `WebGPU failed to start (${(error as Error).message}). Drawing with WebGL 2.`;
        decision.backend = "webgl2";
      }
    }
    const T = await options.load("webgl2");
    const renderer = new T.WebGLRenderer({ canvas, antialias: options.antialias ?? true, powerPreference: "high-performance" });
    renderer.setPixelRatio(options.pixelRatio ?? 1);
    return new ThreeBackend(T, renderer, "webgl2", decision.reason, canvas);
  }

  /**
   * Draw with a renderer the game already created and keeps (slice 53). Nothing about it is
   * changed here: not its size, its pixel ratio, its tone mapping or its shadow settings.
   */
  static adopt(THREE: Three, renderer: any): ThreeBackend {
    if (typeof renderer?.render !== "function") throw new Error("adopt() needs the game's three.js renderer.");
    if (typeof THREE?.BufferGeometry !== "function") throw new Error("adopt() needs the three.js namespace the game's renderer came from.");
    const backend: RenderBackend = renderer.isWebGPURenderer && renderer.backend?.isWebGPUBackend !== false ? "webgpu" : "webgl2";
    if (renderer.isWebGPURenderer && !THREE.TSL) throw new Error("A WebGPURenderer needs the three/webgpu namespace with TSL.");
    return new ThreeBackend(THREE, renderer, backend, `The game's own ${backend === "webgpu" ? "WebGPU" : "WebGL 2"} renderer (three r${THREE.REVISION}).`, renderer.domElement, false);
  }

  private makeBlade(): any {
    const T = this.THREE;
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, -0.3, 0.5, 0, 0.3, 0.5, 0, 0, 1, 0], 3));
    g.setAttribute("color", new T.Float32BufferAttribute([0.42, 0.4, 0.3, 0.42, 0.4, 0.3, 0.75, 0.72, 0.5, 0.75, 0.72, 0.5, 1, 0.96, 0.72], 3));
    g.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    g.computeVertexNormals();
    return g;
  }

  /** Grass material with wind applied after instancing, so both backends sway the same way. */
  private makeGrassMaterial(): { material: any; time: { value: number } } {
    const T = this.THREE;
    if (this.backend === "webgpu") {
      const { positionLocal, positionGeometry, sin, vec3, uniform } = T.TSL;
      const time = uniform(0);
      const h2 = positionGeometry.y.mul(positionGeometry.y);
      const w = sin(time.mul(1.6).add(positionLocal.x.mul(0.19)).add(positionLocal.z.mul(0.13)))
        .mul(0.3)
        .add(sin(time.mul(2.9).add(positionLocal.x.mul(0.6))).mul(0.08));
      const material = new T.MeshLambertNodeMaterial({ vertexColors: true, side: T.DoubleSide });
      material.positionNode = positionLocal.add(vec3(w.mul(h2).mul(0.35), 0, w.mul(h2).mul(0.15)));
      return { material, time };
    }
    const time = { value: 0 };
    const material = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
    material.onBeforeCompile = (shader: any) => {
      shader.uniforms.uTime = time;
      shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
  float hh = position.y * position.y;
  float ww = sin(uTime * 1.6 + mvPosition.x * 0.19 + mvPosition.z * 0.13) * 0.3 + sin(uTime * 2.9 + mvPosition.x * 0.6) * 0.08;
  mvPosition.x += ww * hh * 0.35;
  mvPosition.z += ww * hh * 0.15;
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;`,
      );
    };
    return { material, time };
  }

  setWindTime(seconds: number): void {
    this.windTime.value = seconds;
  }

  setSize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
  }

  createWorld(options: WorldOptions = {}): ThreeWorld {
    const T = this.THREE;
    const scene = new T.Scene();
    const fogColor = new T.Color(options.fog ?? "#e39a7a");
    scene.fog = new T.Fog(fogColor, options.fogNear ?? 220, options.fogFar ?? 2300);
    scene.background = fogColor;
    const h = options.hemi ?? { sky: "#ffd2b0", ground: "#3a2a4a", intensity: 2.6 };
    const hemiLight = new T.HemisphereLight(h.sky, h.ground, h.intensity);
    scene.add(hemiLight);
    const s = options.sun ?? { color: "#ffb27a", intensity: 2.8, position: [-300, 180, -600] as [number, number, number] };
    const sunLight = new T.DirectionalLight(s.color, s.intensity);
    sunLight.position.set(...s.position);
    scene.add(sunLight);
    const sky = options.sky ? this.skyDome({ ...options.sky, disc: s.disc, sun: s.position }) : null;
    if (sky) scene.add(sky);
    const ground = new T.Group();
    const grass = new T.Group();
    scene.add(ground, grass);
    return { scene, ground, grass, sky, sunLight, hemiLight, base: { sun: s.intensity, hemi: h.intensity, fogFar: scene.fog.far } };
  }

  /** The sky: a large sphere with vertex colours (applySky() repaints it) and the sun's disc. */
  skyDome(o: { top: string; mid: string; horizon: string; radius?: number; disc?: string; sun?: [number, number, number] }): any {
    const T = this.THREE, sun = o.sun ?? [0, 1, 0];
    const radius = o.radius ?? 3500;
    const geo = new T.SphereGeometry(radius, 24, 16);
    const top = new T.Color(o.top);
    const mid = new T.Color(o.mid);
    const hor = new T.Color(o.horizon);
    const cols: number[] = [];
    const c = new T.Color();
    const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
    for (let i = 0; i < geo.attributes.position.count; i++) {
      const y = geo.attributes.position.getY(i) / radius;
      if (y > 0.08) c.copy(mid).lerp(top, clamp((y - 0.08) / 0.5));
      else c.copy(hor).lerp(mid, clamp((y + 0.02) / 0.1));
      cols.push(c.r, c.g, c.b);
    }
    geo.setAttribute("color", new T.Float32BufferAttribute(cols, 3));
    const sky = new T.Mesh(geo, new T.MeshBasicMaterial({ vertexColors: true, side: T.BackSide, fog: false, depthWrite: false }));
    sky.renderOrder = -1;
    sky.frustumCulled = false;
    if (o.disc) {
      const disc = new T.Mesh(new T.CircleGeometry(radius * 0.043, 32), new T.MeshBasicMaterial({ color: o.disc, fog: false }));
      disc.position.set(sun[0] * 4, sun[1] * 2.3, sun[2] * 5);
      disc.lookAt(0, 0, 0);
      sky.add(disc);
    }
    return sky;
  }

  /** LightingService plan: key light scales both lights; fog density shortens the fog. */
  applyLightPlan(world: ThreeWorld, plan: { key: number; fog: number }): void {
    world.sunLight.intensity = world.base.sun * plan.key;
    world.hemiLight.intensity = world.base.hemi * Math.max(0.5, plan.key);
    world.scene.fog.far = Math.max(world.scene.fog.near + 50, world.base.fogFar * Math.min(1, 0.04 / Math.max(0.04, plan.fog)));
  }

  render(world: ThreeWorld, camera: any, rect?: [number, number, number, number]): RenderStats {
    const r = this.renderer;
    if (world.sky) world.sky.position.copy(camera.position);
    if (rect) {
      r.setViewport(rect[0], rect[1], rect[2], rect[3]);
      r.setScissor(rect[0], rect[1], rect[2], rect[3]);
      r.setScissorTest(true);
    } else r.setScissorTest(false);
    r.info.autoReset = false;
    r.info.reset();
    r.render(world.scene, camera);
    const info = r.info.render;
    return { calls: info.drawCalls ?? info.calls ?? 0, triangles: info.triangles ?? 0 };
  }

  ladderView(world: ThreeWorld, ladder: { indices: Uint32Array; displayed: { positions: Float32Array; colors: Float32Array; normals: Float32Array; version: number }[] }, material?: any): LadderView {
    return new LadderView(this, world, ladder, material);
  }

  /** Draws a VoxelWorld's (or a baseline streamer's) chunk meshes. */
  voxelView(world: ThreeWorld, source: { chunks: Map<string, VoxelChunkLike> }, material?: any): VoxelView {
    return new VoxelView(this, world, source, material);
  }

  /**
   * Ground material with a square hole: nothing inside [x0, z0, x1, z1] is drawn. The voxel
   * horizon impostor uses it so it is drawn only beyond the voxel levels. null: no hole.
   */
  holedGroundMaterial(material: any = this.groundMaterial()): { material: any; setHole(square: [number, number, number, number] | null): void } {
    const T = this.THREE;
    const planes = [new T.Plane(new T.Vector3(-1, 0, 0), 0), new T.Plane(new T.Vector3(1, 0, 0), 0), new T.Plane(new T.Vector3(0, 0, -1), 0), new T.Plane(new T.Vector3(0, 0, 1), 0)];
    material.clipIntersection = true;
    if ("localClippingEnabled" in this.renderer) this.renderer.localClippingEnabled = true;
    let last = "";
    return {
      material,
      setHole: (sq) => {
        const key = sq ? sq.join(",") : "";
        if (key === last) return;
        last = key;
        if (!sq) {
          material.clippingPlanes = null;
        } else {
          // A plane keeps points where n·p + c ≥ 0; with clipIntersection only points cut by all four are dropped.
          planes[0]!.constant = sq[0];
          planes[1]!.constant = -sq[2];
          planes[2]!.constant = sq[1];
          planes[3]!.constant = -sq[3];
          material.clippingPlanes = planes;
        }
        material.needsUpdate = true;
      },
    };
  }

  /** `style`: other blades than the built-in ones, such as the host's tufts (meadow.ts). */
  grassView(world: ThreeWorld, source: { cells: Map<string, GrassCell>; radius?: number }, style: GrassStyle = {}): GrassView {
    return new GrassView(this, world, source, style.blade ?? this.bladeGeometry, style.material ?? this.grassMaterial, style);
  }

  terrainMeshView(world: ThreeWorld): TerrainMeshView {
    return new TerrainMeshView(this, world);
  }

  chunkView(world: ThreeWorld, streamer: { side: number; loaded: Map<string, { positions: Float32Array; colors: Float32Array }> }): ChunkView {
    return new ChunkView(this, world, streamer);
  }

  groundMaterial(): any {
    return new this.THREE.MeshLambertMaterial({ vertexColors: true });
  }

  dispose(): void {
    this.bladeGeometry.dispose?.();
    this.grassMaterial.dispose?.();
    if (this.owned) this.renderer.dispose();
  }
}

export class LadderView {
  readonly meshes: any[];
  uploads = 0;
  private ladder: ConstructorParameters<typeof LadderView>[2];

  constructor(b: ThreeBackend, world: ThreeWorld, ladder: { indices: Uint32Array; displayed: { positions: Float32Array; colors: Float32Array; normals: Float32Array; version: number }[] }, material = b.groundMaterial()) {
    const T = b.THREE;
    this.ladder = ladder;
    const index = new T.BufferAttribute(ladder.indices, 1);
    this.meshes = ladder.displayed.map((d) => {
      const g = new T.BufferGeometry();
      g.setIndex(index);
      g.setAttribute("position", new T.BufferAttribute(d.positions, 3));
      g.setAttribute("color", new T.BufferAttribute(d.colors, 3));
      g.setAttribute("normal", new T.BufferAttribute(d.normals, 3));
      const m = new T.Mesh(g, material);
      m.frustumCulled = false;
      m.userData.version = d.version;
      world.ground.add(m);
      return m;
    });
  }

  /** Point each level's attributes at its newest arrays. Returns levels re-uploaded. */
  sync(): number {
    let n = 0;
    this.ladder.displayed.forEach((d, i) => {
      const m = this.meshes[i];
      if (m.userData.version === d.version) return;
      const a = m.geometry.attributes;
      a.position.array = d.positions;
      a.color.array = d.colors;
      a.normal.array = d.normals;
      a.position.needsUpdate = a.color.needsUpdate = a.normal.needsUpdate = true;
      m.userData.version = d.version;
      n++;
    });
    this.uploads += n;
    return n;
  }
}

export interface GrassStyle {
  blade?: any;
  material?: any;
  /** A cheaper blade for cells beyond a distance, m. */
  far?: { blade: any; beyond: number };
  /** Instance data for a cell made on the page; a worker's cells bring their own. */
  instances?: (cell: GrassCell) => { matrices: Float32Array; tints: Float32Array };
}

export class GrassView {
  readonly meshes = new Map<string, any>();
  private b: ThreeBackend;
  private world: ThreeWorld;
  private source: { cells: Map<string, GrassCell>; radius?: number };
  private blade: any;
  private material: any;
  private style: GrassStyle;
  created = 0;
  /** Blades the last sync would draw at full density (the thinning-independent load). */
  lastFull = 0;

  constructor(b: ThreeBackend, world: ThreeWorld, source: { cells: Map<string, GrassCell>; radius?: number }, blade: any, material: any, style: GrassStyle = {}) {
    this.b = b;
    this.style = style;
    this.world = world;
    this.source = source;
    this.blade = blade;
    this.material = material;
  }

  /**
   * Match the drawn cells to the source. A replaced cell (new `born`) swaps in the same
   * update its old mesh leaves, so nothing is blank in between. `thin` draws only a share
   * of blades beyond a radius (the grass.lod strategy). Returns blades drawn.
   */
  sync(px: number, pz: number, cellSize: number, thin?: { radius: number; keep: number }): number {
    const T = this.b.THREE;
    const cells = this.source.cells;
    for (const [key, m] of this.meshes) {
      const c = cells.get(key);
      if (!c || c.born !== m.userData.born) {
        this.world.grass.remove(m);
        m.dispose();
        this.meshes.delete(key);
      }
    }
    let visible = 0;
    let full = 0;
    const r2 = thin ? thin.radius * thin.radius : Infinity;
    // Cells made for a place the traveler has not reached yet wait, undrawn.
    const far2 = this.source.radius ? (this.source.radius + 4 * cellSize) ** 2 : Infinity;
    for (const [key, c] of cells) {
      if (!c.count) continue;
      let m = this.meshes.get(key);
      if (!m) {
        m = new T.InstancedMesh(this.blade, this.material, c.count);
        const made = c.matrices && c.tints ? null : this.style.instances?.(c);
        const matrices = c.matrices ?? made?.matrices ?? bladeMatrices(c.blades, c.count);
        const tints = c.tints ?? made?.tints ?? bladeTints(c.blades, c.count, this.b.tintPalette);
        m.instanceMatrix = new T.InstancedBufferAttribute(matrices, 16);
        m.instanceColor = new T.InstancedBufferAttribute(tints, 3);
        m.userData.born = c.born;
        m.userData.full = c.count;
        m.frustumCulled = false;
        this.world.grass.add(m);
        this.meshes.set(key, m);
        this.created++;
      }
      const dx = (c.cx + 0.5) * cellSize - px;
      const dz = (c.cz + 0.5) * cellSize - pz;
      m.visible = dx * dx + dz * dz <= far2;
      if (!m.visible) continue;
      const far = this.style.far;
      if (far) {
        // 2 m of play, so a cell on the line does not change its blades every frame.
        const d = Math.hypot(dx, dz), was = m.geometry === far.blade;
        m.geometry = d > far.beyond + (was ? -2 : 2) ? far.blade : this.blade;
      }
      m.count = dx * dx + dz * dz > r2 ? Math.max(1, (m.userData.full * thin!.keep) | 0) : m.userData.full;
      visible += m.count;
      full += m.userData.full;
    }
    this.lastFull = full;
    return visible;
  }
}

/** Draws the latest TerrainService mesh; re-uploads when its generation changes. */
export class TerrainMeshView {
  private mesh: any = null;
  private generation = -1;
  private b: ThreeBackend;
  private world: ThreeWorld;
  constructor(b: ThreeBackend, world: ThreeWorld) {
    this.b = b;
    this.world = world;
  }
  sync(source: { generation: number; positions: Float32Array; colors: Float32Array; indices: Uint32Array }): boolean {
    if (source.generation === this.generation) return false;
    const T = this.b.THREE;
    const g = new T.BufferGeometry();
    g.setIndex(new T.BufferAttribute(source.indices, 1));
    g.setAttribute("position", new T.BufferAttribute(source.positions, 3));
    g.setAttribute("color", new T.BufferAttribute(source.colors, 3));
    g.computeVertexNormals();
    const next = new T.Mesh(g, this.b.groundMaterial());
    next.frustumCulled = false;
    // Add the new mesh before removing the old one: the ground is never absent.
    this.world.ground.add(next);
    if (this.mesh) {
      this.world.ground.remove(this.mesh);
      this.mesh.geometry.dispose();
    }
    this.mesh = next;
    this.generation = source.generation;
    return true;
  }
}

/** Baseline only: draws ChunkStreamer's chunks exactly as they load and unload. */
export class ChunkView {
  readonly meshes = new Map<string, any>();
  private b: ThreeBackend;
  private world: ThreeWorld;
  private streamer: { side: number; loaded: Map<string, { positions: Float32Array; colors: Float32Array }> };
  private index: any;
  private material: any;
  constructor(b: ThreeBackend, world: ThreeWorld, streamer: { side: number; loaded: Map<string, { positions: Float32Array; colors: Float32Array }> }) {
    this.b = b;
    this.world = world;
    this.streamer = streamer;
    const n = streamer.side;
    const ix: number[] = [];
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const i = r * n + c;
        ix.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
      }
    }
    this.index = new b.THREE.Uint16BufferAttribute(ix, 1);
    this.material = b.groundMaterial();
  }
  sync(): void {
    const T = this.b.THREE;
    for (const [key, m] of this.meshes) {
      if (!this.streamer.loaded.has(key)) {
        this.world.ground.remove(m);
        m.geometry.dispose();
        this.meshes.delete(key);
      }
    }
    for (const [key, c] of this.streamer.loaded) {
      if (this.meshes.has(key)) continue;
      const g = new T.BufferGeometry();
      g.setIndex(this.index);
      g.setAttribute("position", new T.BufferAttribute(c.positions, 3));
      g.setAttribute("color", new T.BufferAttribute(c.colors, 3));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      const m = new T.Mesh(g, this.material);
      this.world.ground.add(m);
      this.meshes.set(key, m);
    }
  }
}

/**
 * Ground coverage from rendered pixels. The scene is drawn in white on black, without sky,
 * fog or grass, into a small target. A pixel whose view ray must hit land (it meets a plane
 * below the lowest terrain within maxDistance) but reads black is a hole.
 */
export interface VoxelChunkLike {
  key: string;
  mesh: { positions: Float32Array; normals: Float32Array; colors: Float32Array; depths?: Float32Array; indices: Uint32Array; count: number } | null;
  revision: number;
  visible: boolean;
}

/**
 * One three.js mesh per chunk. A chunk's mesh object is replaced only when the source has a
 * complete new mesh (its revision changed), and removed only when the source drops the
 * chunk, so the view never shows less than the source decided to draw.
 */
export class VoxelView {
  readonly group: any;
  private b: ThreeBackend;
  private source: { chunks: Map<string, VoxelChunkLike> };
  private meshes = new Map<string, any>();
  readonly material: any;
  uploads = 0;
  /** Shadow flags for chunk meshes, set on each new mesh (slice 47 sun shadows). */
  castShadow = false;
  receiveShadow = false;

  constructor(b: ThreeBackend, world: ThreeWorld, source: { chunks: Map<string, VoxelChunkLike> }, material = b.groundMaterial()) {
    this.b = b;
    this.source = source;
    this.material = material;
    this.group = new b.THREE.Group();
    world.ground.add(this.group);
  }

  /** Returns chunk meshes uploaded this call. */
  sync(): number {
    const T = this.b.THREE;
    let n = 0;
    for (const [k, m] of this.meshes) {
      const c = this.source.chunks.get(k);
      if (!c || !c.mesh || !c.mesh.count) {
        this.group.remove(m);
        m.geometry.dispose();
        this.meshes.delete(k);
      }
    }
    for (const c of this.source.chunks.values()) {
      if (!c.mesh || !c.mesh.count) continue;
      let m = this.meshes.get(c.key);
      if (!m || m.userData.revision !== c.revision) {
        const g = new T.BufferGeometry();
        g.setAttribute("position", new T.BufferAttribute(c.mesh.positions, 3));
        g.setAttribute("normal", new T.BufferAttribute(c.mesh.normals, 3));
        g.setAttribute("color", new T.BufferAttribute(c.mesh.colors, 3));
        // Only surface materials read it; a mesh without it reads as uncut ground.
        if (c.mesh.depths && this.material.userData?.surfaced) g.setAttribute("aDepth", new T.BufferAttribute(c.mesh.depths, 1));
        g.setIndex(new T.BufferAttribute(c.mesh.indices, 1));
        g.computeBoundingSphere();
        if (m) {
          m.geometry.dispose();
          m.geometry = g;
        } else {
          m = new T.Mesh(g, this.material);
          m.castShadow = this.castShadow;
          m.receiveShadow = this.receiveShadow;
          this.group.add(m);
          this.meshes.set(c.key, m);
        }
        m.userData.revision = c.revision;
        n++;
      }
      m.visible = c.visible;
    }
    this.uploads += n;
    return n;
  }

  get count(): number {
    return this.meshes.size;
  }
}

export class CoverageProbe {
  private b: ThreeBackend;
  private target: any = null;
  private width: number;
  private height = 0;
  private expect: number[] = [];
  private black: any;
  readonly planeY: number;
  readonly maxDistance: number;
  last = 1;
  /** Where the last measurement's holes were: counts by image third (bottom, middle, top) and the mask size. */
  lastHoles = { bottom: 0, middle: 0, top: 0, expected: 0, width: 0, height: 0 };
  /**
   * The last measurement's hole pixels as probe coordinates (x, y from the bottom-left, in
   * pixels of the width × height mask), at most holePixelLimit of them, so a caller can tell
   * where the holes were (for example, near a dig).
   */
  lastHolePixels: [number, number][] = [];
  holePixelLimit = 2000;
  /** Mask size in pixels (the height follows the camera's aspect). */
  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  /** Optional exact expectation: does a ray from the camera hit ground within maxDistance? */
  hits?: (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDistance: number) => boolean;
  /**
   * Optional expectation computed elsewhere (a worker): resolves to a width × height mask,
   * row 0 at the bottom, 1 where the pixel must show ground. The mask is drawn meanwhile.
   */
  expectAsync?: (camera: { origin: [number, number, number]; right: [number, number, number]; up: [number, number, number]; back: [number, number, number]; tanY: number; aspect: number }, width: number, rows: number, maxDistance: number) => Promise<ArrayLike<number>>;

  constructor(b: ThreeBackend, options: { width?: number; planeY?: number; maxDistance: number; hits?: CoverageProbe["hits"]; expectAsync?: CoverageProbe["expectAsync"] }) {
    this.b = b;
    this.hits = options.hits;
    this.expectAsync = options.expectAsync;
    this.width = options.width ?? 120;
    this.planeY = options.planeY ?? -60;
    this.maxDistance = options.maxDistance;
    this.black = new b.THREE.Color(0x000000);
  }

  private whites = new Map<any, any>();
  private whiteFor(material: any): any {
    let w = this.whites.get(material);
    if (!w) {
      w = new this.b.THREE.MeshBasicMaterial({ color: 0xffffff });
      this.whites.set(material, w);
    }
    if (w.clippingPlanes !== material.clippingPlanes || w.clipIntersection !== material.clipIntersection) {
      w.clippingPlanes = material.clippingPlanes;
      w.clipIntersection = material.clipIntersection;
      w.needsUpdate = true;
    }
    return w;
  }

  resize(aspect: number): void {
    const T = this.b.THREE;
    this.height = Math.max(30, Math.round(this.width / aspect));
    this.target?.dispose();
    const Target = T.WebGLRenderTarget && this.b.backend === "webgl2" ? T.WebGLRenderTarget : T.RenderTarget;
    this.target = new Target(this.width, this.height, { type: T.UnsignedByteType });
  }

  private computeExpect(camera: any): void {
    const T = this.b.THREE;
    const v = new T.Vector3();
    this.expect.length = 0;
    for (let j = 0; j < this.height; j++) {
      for (let i = 0; i < this.width; i++) {
        v.set(((i + 0.5) / this.width) * 2 - 1, ((j + 0.5) / this.height) * 2 - 1, 0.5).unproject(camera).sub(camera.position).normalize();
        if (this.hits) {
          const p = camera.position;
          if (this.hits(p.x, p.y, p.z, v.x, v.y, v.z, this.maxDistance)) this.expect.push(j * this.width + i);
          continue;
        }
        if (v.y >= 0) continue;
        const t = (camera.position.y - this.planeY) / -v.y;
        if (t * Math.hypot(v.x, v.z) <= this.maxDistance) this.expect.push(j * this.width + i);
      }
    }
  }

  /** Coverage in [0, 1]. Resolves at once on WebGL 2; WebGPU reads back asynchronously. */
  async measure(world: ThreeWorld, camera: any): Promise<number> {
    if (!this.target) this.resize(camera.aspect);
    let expectation: Promise<ArrayLike<number>> | null = null;
    if (this.expectAsync) {
      camera.updateMatrixWorld();
      const e = camera.matrixWorld.elements;
      const axis = (k: number): [number, number, number] => {
        const l = Math.hypot(e[k], e[k + 1], e[k + 2]);
        return [e[k] / l, e[k + 1] / l, e[k + 2] / l];
      };
      const cam = {
        origin: [camera.position.x, camera.position.y, camera.position.z] as [number, number, number],
        right: axis(0),
        up: axis(4),
        back: axis(8),
        tanY: Math.tan((camera.fov * Math.PI) / 360),
        aspect: camera.aspect,
      };
      expectation = this.expectAsync(cam, this.width, this.height, this.maxDistance);
    } else {
      this.computeExpect(camera);
      if (!this.expect.length) { this.lastHolePixels = []; return (this.last = 1); }
    }
    const r = this.b.renderer;
    const scene = world.scene;
    const saved = { bg: scene.background, fog: scene.fog, sky: world.sky?.visible, grass: world.grass.visible };
    scene.background = this.black;
    scene.fog = null;
    if (world.sky) world.sky.visible = false;
    world.grass.visible = false;
    // Only the ground is measured: things standing on it (players, animals, props) are hidden,
    // so the ground behind them is checked instead of counting them as holes.
    const hidden: any[] = [];
    for (const o of scene.children) if (o !== world.ground && o.visible && !o.isLight) { o.visible = false; hidden.push(o); }
    // Every ground mesh is drawn plain white, keeping its own clipping (the voxel impostor
    // has a hole), so the mask shows exactly what the frame shows.
    const swapped: [any, any][] = [];
    world.ground.traverse((o: any) => {
      if (!o.isMesh) return;
      swapped.push([o, o.material]);
      o.material = this.whiteFor(o.material);
    });
    r.setScissorTest(false);
    // The mask is flat white: shadow maps are not needed for it, so they are not redrawn.
    const shadowAuto = r.shadowMap?.autoUpdate;
    if (r.shadowMap) r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.target);
    r.setViewport(0, 0, this.width, this.height);
    r.clear();
    r.render(scene, camera);
    // The read is issued now; the scene is restored before waiting on it, so a frame drawn
    // while a WebGPU read-back is in flight sees the normal scene.
    let pending: Promise<ArrayLike<number>> | null = null;
    let pixels: ArrayLike<number> = new Uint8Array(0);
    const flip = this.b.backend === "webgpu";
    if (flip) pending = r.readRenderTargetPixelsAsync(this.target, 0, 0, this.width, this.height);
    else {
      const buf = new Uint8Array(this.width * this.height * 4);
      r.readRenderTargetPixels(this.target, 0, 0, this.width, this.height, buf);
      pixels = buf;
    }
    r.setRenderTarget(null);
    if (r.shadowMap) r.shadowMap.autoUpdate = shadowAuto;
    scene.background = saved.bg;
    scene.fog = saved.fog;
    if (world.sky) world.sky.visible = saved.sky;
    world.grass.visible = saved.grass;
    for (const o of hidden) o.visible = true;
    for (const [o, m] of swapped) o.material = m;
    if (pending) pixels = await pending;
    let expect = this.expect.slice();
    if (expectation) {
      const mask = await expectation;
      expect = [];
      for (let k = 0; k < mask.length; k++) if (mask[k]) expect.push(k);
      if (!expect.length) { this.lastHolePixels = []; return (this.last = 1); }
    }
    const width = this.width;
    const height = this.height;
    // WebGPU rows run top to bottom and may be padded to 256 bytes.
    const rowBytes = pixels.length / height;
    let holes = 0;
    const where = { bottom: 0, middle: 0, top: 0, expected: expect.length, width, height };
    const at: [number, number][] = [];
    for (const k of expect) {
      const i = k % width;
      const j = (k / width) | 0;
      const row = flip ? height - 1 - j : j;
      if (pixels[row * rowBytes + i * 4]! < 128) {
        holes++;
        if (at.length < this.holePixelLimit) at.push([i, j]);
        if (j < height / 3) where.bottom++; else if (j < (2 * height) / 3) where.middle++; else where.top++;
      }
    }
    this.lastHoles = where;
    this.lastHolePixels = at;
    return (this.last = 1 - holes / expect.length);
  }
}
