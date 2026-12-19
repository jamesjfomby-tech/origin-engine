/**
 * Water on three.js (slice 47): the lakes and cascades of a WaterMap (packages/water), with a
 * look that scales with the device (WaterLevel in visual.ts). three is reached through the
 * backend, never imported.
 *
 *  - The surface is one mesh at each body's level, carrying the water depth per vertex. Depth
 *    gives the colour (shallow to deep), how much of the lakebed shows through, and a soft shore.
 *  - Reflection: "all" renders the scene from a camera mirrored in the water plane into a
 *    target (an oblique near plane cuts away everything under the water); "far" does the same
 *    with the near detail hidden (voxel chunks, grass), which keeps the cost of the mirrored
 *    draw small; "sky" reads the sky gradient, with no extra render. One plane is reflected per
 *    frame: the level of the body nearest the camera.
 *  - Refraction ("refract"): the scene without the water is rendered into a target and read
 *    through the surface, bent by the wave normal and darkened by depth. Otherwise the lakebed is
 *    seen through the surface by alpha, unbent.
 *  - The extra renders run only when a body is in view and the camera is above it; otherwise
 *    they are skipped and counted.
 *  - The water itself is the same at every level: same bodies, same levels, same shores. It
 *    never changes movement or collision. Cascades are drawn at every level.
 *  - Failure: on WebGPU (where these GLSL shaders do not run) or when a water shader does not
 *    compile, the surface falls back to a plain transparent material and the reason is recorded,
 *    so the lakes are still drawn.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { Cascade, WaterBody, WaterMesh } from "../../water/src/index.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf, fogOf } from "./three.ts";
import type { WaterLevel } from "./visual.ts";

type Three = any;

export interface WaterSource {
  bodies: readonly WaterBody[];
  cascades: readonly Cascade[];
  mesh(): WaterMesh;
}

/** Flood pools at their full level, and how deep each vertex's pool is then (water/src/flood.ts). */
export interface FloodSurface extends WaterMesh {
  pool: Float32Array;
}

export interface WaterViewOptions {
  /** Pools that fill when it pours; flood() sets how full. They reflect the sky only, at every level. */
  floods?: FloodSurface;
  /** Objects hidden while the "far" reflection is drawn (the near detail). */
  nearDetail?: () => any[];
  shallow?: string;
  deep?: string;
}

const SURFACE_VERT = /* glsl */ `
attribute float depth;
varying float vDepth;
varying vec3 vWorld;
varying vec4 vClip;
#include <fog_pars_vertex>
void main() {
  vDepth = depth;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  vClip = gl_Position;
  #include <fog_vertex>
}`;

const SURFACE_FRAG = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform float time;
uniform vec3 shallow;
uniform vec3 deep;
uniform vec3 skyTop;
uniform vec3 skyHorizon;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform sampler2D tReflect;
uniform sampler2D tRefract;
uniform mat4 reflectViewProj;
varying float vDepth;
varying vec3 vWorld;
varying vec4 vClip;
vec2 wave(vec2 p, vec2 d, float k, float a, float s) { return d * (k * a * cos(dot(d, p) * k + time * s)); }
vec3 waveNormal(vec2 p, float dist) {
#if WAVES == 0
  return vec3(0.0, 1.0, 0.0);
#else
  vec2 g = wave(p, vec2(0.8, 0.6), 0.09, 0.12, 1.1) + wave(p, vec2(-0.5, 0.85), 0.16, 0.07, 1.6) + wave(p, vec2(0.3, -0.95), 0.31, 0.035, 2.3);
#if WAVES == 2
  g += wave(p, vec2(-0.9, -0.2), 0.63, 0.018, 3.1) + wave(p, vec2(0.6, -0.4), 1.27, 0.009, 4.4);
#endif
  // Fine waves fade with distance, so far water does not shimmer.
  g /= 1.0 + dist * 0.01;
  return normalize(vec3(-g.x, 1.0, -g.y));
#endif
}
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 V = toEye / dist;
  vec3 N = waveNormal(vWorld.xz, dist);
  float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 R = reflect(-V, N);
#ifdef REFLECT_TEX
  vec4 rc = reflectViewProj * vec4(vWorld, 1.0);
  vec3 refl = texture2D(tReflect, rc.xy / rc.w * 0.5 + 0.5 + N.xz * 0.03).rgb;
#else
  vec3 refl = mix(skyHorizon, skyTop, clamp(R.y * 2.0, 0.0, 1.0));
#endif
  refl += sunColor * pow(max(dot(R, sunDir), 0.0), 200.0) * 4.0;
  float d = max(vDepth, 0.0);
#ifdef FLOOD
  // Flood water is thick with mud, and shallow.
  float absorb = 1.0 - exp(-d * 2.5);
#else
  float absorb = 1.0 - exp(-d * 0.25);
#endif
  vec3 body = mix(shallow, deep, absorb);
  float alpha;
#ifdef REFRACT
  vec3 under = texture2D(tRefract, vClip.xy / vClip.w * 0.5 + 0.5 + N.xz * 0.04 * min(d, 1.0)).rgb;
  body = mix(under * mix(vec3(1.0), shallow * 2.0, 0.4), body, absorb * 0.9 + 0.1);
  alpha = 1.0;
#else
  alpha = mix(0.35, 0.92, absorb);
#endif
  vec3 col = mix(body, refl, fres);
#ifdef FLOOD
  alpha = mix(max(alpha, 0.6), 1.0, fres) * smoothstep(0.0, 0.12, vDepth);
#else
  alpha = mix(alpha, 1.0, fres) * smoothstep(0.0, 0.6, vDepth);
#endif
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

const CASCADE_VERT = /* glsl */ `
varying vec2 vUv;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const CASCADE_FRAG = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform float time;
uniform vec3 color;
varying vec2 vUv;
void main() {
  float s = fract(vUv.y * 0.35 - time * 1.4 + sin(vUv.x * 23.0) * 0.3);
  float foam = smoothstep(0.55, 1.0, s);
  float edge = 1.0 - pow(abs(vUv.x * 2.0 - 1.0), 3.0);
  gl_FragColor = vec4(mix(color, vec3(1.0), 0.25 + foam * 0.6), (0.55 + 0.4 * foam) * edge);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/** The cascade strips: two vertices across per centre-line point, uv.y in metres along the flow. */
export function cascadeGeometry(cascades: readonly Cascade[]): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (const c of cascades) {
    const base = pos.length / 3;
    let along = 0;
    for (let i = 0; i < c.points.length; i++) {
      const p = c.points[i]!, q = c.points[Math.min(i + 1, c.points.length - 1)]!, o = c.points[Math.max(i - 1, 0)]!;
      let dx = q[0] - o[0], dz = q[2] - o[2];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      if (i > 0) along += Math.hypot(p[0] - c.points[i - 1]![0], p[1] - c.points[i - 1]![1], p[2] - c.points[i - 1]![2]);
      const hw = c.width / 2;
      pos.push(p[0] - dz * hw, p[1], p[2] + dx * hw, p[0] + dz * hw, p[1], p[2] - dx * hw);
      uv.push(0, along, 1, along);
      if (i > 0) {
        const a = base + (i - 1) * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx) };
}

export class WaterView {
  mode: "shaded" | "plain";
  reason: string;
  level: WaterLevel | null = null;
  readonly group: any;
  readonly surface: any;
  readonly cascades: any;
  /** The flood pools, hidden while there is no flood. Null without any. */
  readonly floods: any = null;
  private floodPlain: any = null;
  private floodFull: FloodSurface | null = null;
  private floodStep = -1;
  private warming = false;
  /**
   * Extra renders drawn and skipped (no water in view, or the camera under it), and near-detail
   * objects left out of them: everything under the water in the reflection, everything away
   * from the water in the refraction.
   */
  readonly stats = { reflections: 0, refractions: 0, skipped: 0, culledReflect: 0, culledRefract: 0 };
  private T: Three;
  private b: ThreeBackend;
  private world: ThreeWorld;
  private source: WaterSource;
  private options: WaterViewOptions;
  private shaded: Map<string, any> = new Map();
  private plain: any;
  private cascadeMaterial: any;
  private reflectTarget: any = null;
  private refractTarget: any = null;
  private targetKey = "";
  private mirror: any;
  private boxes: { box: any; volume: any; level: number }[];
  private frustum: any;
  private checking = 0;
  private fog: { near: number; far: number; color: any } | null = null;
  private u: Record<string, { value: any }>;

  constructor(b: ThreeBackend, world: ThreeWorld, source: WaterSource, options: WaterViewOptions = {}) {
    this.b = b;
    this.T = b.THREE;
    this.world = world;
    this.source = source;
    this.options = options;
    const T = this.T;
    this.group = new T.Group();
    this.group.name = "water";
    const m = source.mesh();
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(m.positions, 3));
    g.setAttribute("depth", new T.BufferAttribute(m.depth, 1));
    g.setIndex(new T.BufferAttribute(m.indices, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    this.u = {
      time: { value: 0 },
      shallow: { value: new T.Color(options.shallow ?? "#3f8f8a") },
      deep: { value: new T.Color(options.deep ?? "#0d2f45") },
      skyTop: { value: new T.Color("#3d6fb6") },
      skyHorizon: { value: new T.Color("#d6e4ee") },
      sunDir: { value: new T.Vector3(0, 1, 0) },
      sunColor: { value: new T.Color("#fff1dd") },
      tReflect: { value: null },
      tRefract: { value: null },
      reflectViewProj: { value: new T.Matrix4() },
    };
    this.plain = new T.MeshBasicMaterial({ color: this.u.deep.value.clone().lerp(this.u.shallow.value, 0.5), transparent: true, opacity: 0.8, depthWrite: false });
    this.surface = new T.Mesh(g, this.plain);
    this.surface.name = "water surface";
    this.surface.renderOrder = 1;
    this.group.add(this.surface);
    const c = cascadeGeometry(source.cascades);
    const cg = new T.BufferGeometry();
    cg.setAttribute("position", new T.BufferAttribute(c.positions, 3));
    cg.setAttribute("uv", new T.BufferAttribute(c.uvs, 2));
    cg.setIndex(new T.BufferAttribute(c.indices, 1));
    cg.computeBoundingSphere();
    this.cascadeMaterial = b.backend === "webgl2"
      ? new T.ShaderMaterial({
        uniforms: { ...T.UniformsUtils.clone(T.UniformsLib.fog), time: this.u.time, color: { value: new T.Color("#9fd0d8") } },
        vertexShader: CASCADE_VERT, fragmentShader: CASCADE_FRAG, fog: true, transparent: true, depthWrite: false, side: T.DoubleSide,
      })
      : new T.MeshBasicMaterial({ color: "#bfe2e8", transparent: true, opacity: 0.7, depthWrite: false, side: T.DoubleSide });
    this.cascades = new T.Mesh(cg, this.cascadeMaterial);
    this.cascades.name = "cascades";
    this.cascades.renderOrder = 2;
    this.group.add(this.cascades);
    if (options.floods && options.floods.indices.length) {
      const f = (this.floodFull = options.floods);
      const fg = new T.BufferGeometry();
      // Bounds at full level: filling only lowers the surface inside them.
      fg.setAttribute("position", new T.BufferAttribute(f.positions.slice(), 3));
      fg.setAttribute("depth", new T.BufferAttribute(f.depth.slice(), 1));
      fg.setIndex(new T.BufferAttribute(f.indices, 1));
      fg.computeBoundingSphere();
      this.floodPlain = new T.MeshBasicMaterial({ color: "#6b5c42", transparent: true, opacity: 0.85, depthWrite: false });
      this.floods = new T.Mesh(fg, this.floodPlain);
      this.floods.name = "floods";
      this.floods.renderOrder = 1;
      this.floods.visible = false;
      this.group.add(this.floods);
    }
    rootOf(world).add(this.group);
    this.mirror = new T.PerspectiveCamera();
    this.frustum = new T.Frustum();
    this.boxes = source.bodies.map((body) => ({
      box: new T.Box3(new T.Vector3(body.bounds[0], body.level - 1, body.bounds[1]), new T.Vector3(body.bounds[2], body.level + 1, body.bounds[3])),
      // Surface down to the deepest point: what can be seen through the water.
      volume: new T.Box3(new T.Vector3(body.bounds[0], body.level - body.maxDepth - 1, body.bounds[1]), new T.Vector3(body.bounds[2], body.level, body.bounds[3])),
      level: body.level,
    }));
    if (b.backend !== "webgl2") {
      this.mode = "plain";
      this.reason = "WebGPU: the water shaders are GLSL for WebGL 2; lakes are drawn with a plain transparent surface.";
    } else {
      this.mode = "shaded";
      this.reason = "Shaded water: depth colour, soft shores, waves and reflections by level.";
    }
  }

  setLevel(level: WaterLevel): void {
    this.level = level;
    if (this.mode !== "shaded") return;
    this.surface.material = this.material(level);
    if (this.floods) this.floods.material = this.material({ ...level, reflect: "sky", refract: false }, true);
    this.checking = 3;
    if (level.reflect === "sky" && !level.refract) this.releaseTargets();
  }

  /** While on, the empty flood pools are drawn (under the ground), so they compile on the loading screen. */
  warm(on: boolean): void {
    this.warming = on;
    if (this.floods) this.floods.visible = on || this.floodStep > 0;
  }

  /**
   * How full the flood pools are, 0 to 1. The surface moves in steps of 1/200 (at most 6 mm for a
   * 1.2 m pool), so a steady flood costs nothing. Returns true when it moved.
   */
  flood(fill: number): boolean {
    const f = this.floodFull;
    if (!f) return false;
    const step = Math.round(Math.min(1, Math.max(0, fill)) * 200);
    if (step === this.floodStep) return false;
    this.floodStep = step;
    this.floods.visible = this.warming || step > 0;
    const { position, depth } = this.floods.geometry.attributes;
    const empty = 1 - step / 200;
    for (let i = 0; i < f.depth.length; i++) {
      const drop = f.pool[i]! * empty;
      position.array[i * 3 + 1] = f.positions[i * 3 + 1]! - drop;
      depth.array[i] = f.depth[i]! - drop;
    }
    position.needsUpdate = depth.needsUpdate = true;
    return true;
  }

  private material(level: WaterLevel, flood = false): any {
    const T = this.T;
    const defines: Record<string, number> = { WAVES: level.waves };
    if (level.reflect !== "sky") defines.REFLECT_TEX = 1;
    if (level.refract) defines.REFRACT = 1;
    if (flood) defines.FLOOD = 1;
    const key = JSON.stringify(defines);
    let m = this.shaded.get(key);
    if (!m) {
      m = new T.ShaderMaterial({
        uniforms: {
          ...T.UniformsUtils.clone(T.UniformsLib.fog), ...this.u,
          ...(flood ? { shallow: { value: new T.Color("#8a7650") }, deep: { value: new T.Color("#4d4029") } } : {}),
        },
        defines, vertexShader: SURFACE_VERT, fragmentShader: SURFACE_FRAG,
        fog: true, transparent: true, depthWrite: false,
      });
      this.shaded.set(key, m);
    }
    return m;
  }

  /** The sky the surface reflects at the cheaper levels, and the sun's glint. */
  setSky(sky: SkyState): void {
    this.u.skyTop!.value.set(sky.sky.mid);
    this.u.skyHorizon!.value.set(sky.sky.horizon);
    this.u.sunColor!.value.set(sky.key.moon ? "#000000" : sky.key.color);
    const s = sky.sunDirection;
    this.u.sunDir!.value.set(s[0], s[1], s[2]).normalize();
  }

  /** Programs kept so far (each level's set of switches is one program). */
  compiled(): number {
    return this.shaded.size;
  }

  /**
   * Before the world is drawn: advance the waves, and render the reflection and refraction this
   * level needs, if any water is in view. `rect` is the part of the screen the world is drawn in.
   */
  update(camera: any, rect: [number, number, number, number], time: number): { reflected: boolean; refracted: boolean } {
    this.u.time!.value = time;
    if (this.checking > 0 && this.mode === "shaded") {
      this.checking--;
      this.check();
    }
    const level = this.level;
    const none = { reflected: false, refracted: false };
    if (!level || this.mode !== "shaded" || (level.reflect === "sky" && !level.refract)) return none;
    const T = this.T;
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const cam = new T.Vector3().setFromMatrixPosition(camera.matrixWorld);
    let plane: number | null = null, best = Infinity;
    for (const b of this.boxes) {
      if (cam.y <= b.level || !this.frustum.intersectsBox(b.box)) continue;
      const d = b.box.distanceToPoint(cam);
      if (d < best) { best = d; plane = b.level; }
    }
    if (plane === null) {
      this.stats.skipped++;
      return none;
    }
    const r = this.b.renderer;
    const pr = r.getPixelRatio?.() ?? 1;
    const w = Math.max(1, Math.round(rect[2] * pr * level.scale)), h = Math.max(1, Math.round(rect[3] * pr * level.scale));
    this.ensureTargets(w, h, level);
    const prevTarget = r.getRenderTarget();
    const prevScissor = r.getScissorTest();
    r.setScissorTest(false);
    this.group.visible = false;
    // Rain hangs in the air around the real camera: it has no place in a mirror or the lakebed.
    const overlays: any[] = [];
    for (const top of this.world.scene.children) for (const o of top.userData.host ? top.children : [top]) if (o.visible && o.userData.overlay) overlays.push(o);
    for (const o of overlays) o.visible = false;
    const sky = this.world.sky;
    let reflected = false, refracted = false;
    try {
      const detail = this.options.nearDetail?.() ?? [];
      if (level.reflect !== "sky") {
        this.mirrorCamera(camera, cam, plane);
        // "far" leaves the near detail out; "all" leaves out only what lies wholly under the water.
        const hidden = level.reflect === "far" ? detail.filter((o) => o.visible) : this.cull(detail, (c, r) => c.y + r < plane!);
        this.stats.culledReflect += level.reflect === "far" ? 0 : hidden.length;
        for (const o of hidden) o.visible = false;
        if (sky) sky.position.copy(this.mirror.position);
        r.setRenderTarget(this.reflectTarget);
        r.render(this.world.scene, this.mirror);
        for (const o of hidden) o.visible = true;
        this.u.reflectViewProj!.value.multiplyMatrices(this.mirror.projectionMatrix, this.mirror.matrixWorldInverse);
        this.u.tReflect!.value = this.reflectTarget.texture;
        this.stats.reflections++;
        reflected = true;
      }
      if (level.refract) {
        if (sky) sky.position.copy(cam);
        // Only the lakebed shows through: near detail that does not reach into a body is left out.
        const hidden = this.cull(detail, (c, rad) => !this.boxes.some((b) => b.volume.distanceToPoint(c) <= rad));
        this.stats.culledRefract += hidden.length;
        r.setRenderTarget(this.refractTarget);
        r.render(this.world.scene, camera);
        for (const o of hidden) o.visible = true;
        this.u.tRefract!.value = this.refractTarget.texture;
        this.stats.refractions++;
        refracted = true;
      }
    } finally {
      if (sky) sky.position.copy(cam);
      this.group.visible = true;
      for (const o of overlays) o.visible = true;
      r.setRenderTarget(prevTarget);
      r.setScissorTest(prevScissor);
    }
    return { reflected, refracted };
  }

  /**
   * Hide the visible children of the near-detail groups whose bounding sphere passes `out`
   * (world centre, radius). Returns them, to be shown again.
   */
  private cull(groups: any[], out: (centre: any, radius: number) => boolean): any[] {
    const hidden: any[] = [];
    const c = this._c ??= new this.T.Vector3();
    for (const g of groups) {
      if (!g.visible) continue;
      for (const o of g.children) {
        const s = o.geometry?.boundingSphere;
        if (!o.visible || !s) continue;
        c.copy(s.center).applyMatrix4(o.matrixWorld);
        if (out(c, s.radius * o.matrixWorld.getMaxScaleOnAxis())) {
          o.visible = false;
          hidden.push(o);
        }
      }
    }
    return hidden;
  }
  private _c: any = null;

  /** A camera mirrored in the plane y = level, with an oblique near plane on the water. */
  private mirrorCamera(camera: any, cam: any, level: number): void {
    const T = this.T;
    const m = this.mirror;
    const rot = new T.Matrix4().extractRotation(camera.matrixWorld);
    const dir = new T.Vector3(0, 0, -1).applyMatrix4(rot);
    const up = new T.Vector3(0, 1, 0).applyMatrix4(rot);
    m.position.set(cam.x, 2 * level - cam.y, cam.z);
    m.up.set(up.x, -up.y, up.z);
    m.lookAt(cam.x + dir.x, 2 * level - (cam.y + dir.y), cam.z + dir.z);
    m.near = camera.near;
    m.far = camera.far;
    m.updateMatrixWorld();
    m.projectionMatrix.copy(camera.projectionMatrix);
    // Oblique near plane (Lengyel): the near plane becomes the water, so nothing under it is drawn.
    const p = new T.Plane(new T.Vector3(0, 1, 0), -level).applyMatrix4(m.matrixWorldInverse);
    const c = new T.Vector4(p.normal.x, p.normal.y, p.normal.z, p.constant);
    const e = m.projectionMatrix.elements;
    const q = new T.Vector4((Math.sign(c.x) + e[8]) / e[0], (Math.sign(c.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    c.multiplyScalar(2 / c.dot(q));
    e[2] = c.x;
    e[6] = c.y;
    e[10] = c.z + 1 - 0.003;
    e[14] = c.w;
    m.projectionMatrixInverse.copy(m.projectionMatrix).invert();
  }

  private ensureTargets(w: number, h: number, level: WaterLevel): void {
    const key = `${w}x${h}:${level.reflect}:${level.refract}`;
    if (key === this.targetKey) return;
    this.releaseTargets();
    this.targetKey = key;
    const T = this.T;
    const hdr = !!this.b.renderer.extensions?.has?.("EXT_color_buffer_float");
    const make = () => new T.WebGLRenderTarget(w, h, { type: hdr ? T.HalfFloatType : T.UnsignedByteType, minFilter: T.LinearFilter, magFilter: T.LinearFilter, depthBuffer: true });
    if (level.reflect !== "sky") this.reflectTarget = make();
    if (level.refract) this.refractTarget = make();
  }

  private releaseTargets(): void {
    this.reflectTarget?.dispose();
    this.refractTarget?.dispose();
    this.reflectTarget = this.refractTarget = null;
    this.u.tReflect!.value = this.u.tRefract!.value = null;
    this.targetKey = "";
  }

  /** A water shader that does not link falls back to the plain surface; the lakes stay. */
  private check(): void {
    const props = this.b.renderer.properties;
    if (!props) return;
    for (const m of [this.surface.material, this.cascadeMaterial, this.floods?.material]) {
      if (!m) continue;
      const d = props.get(m)?.currentProgram?.diagnostics;
      if (d && d.runnable === false) {
        const log = (d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
        this.mode = "plain";
        this.reason = `A water shader did not compile${log ? `: ${log}` : ""}; lakes are drawn with a plain transparent surface.`;
        this.surface.material = this.plain;
        if (this.floods) this.floods.material = this.floodPlain;
        this.cascades.material = this.cascadeMaterial = new this.T.MeshBasicMaterial({ color: "#bfe2e8", transparent: true, opacity: 0.7, depthWrite: false, side: this.T.DoubleSide });
        this.releaseTargets();
        return;
      }
    }
  }

  /** Under the surface: short blue-green fog. Restores the world's fog when the camera comes out. */
  underwater(on: boolean): void {
    const fog = fogOf(this.world);
    if (!fog) return;
    if (on) {
      if (!this.fog) this.fog = { near: fog.near, far: fog.far, color: fog.color.clone() };
      fog.near = 0;
      fog.far = 45;
      fog.color.set("#1d4a55");
    } else if (this.fog) {
      fog.near = this.fog.near;
      fog.far = this.fog.far;
      this.fog = null;
    }
  }

  dispose(): void {
    this.releaseTargets();
    this.group.parent?.remove(this.group);
    this.surface.geometry.dispose();
    this.cascades.geometry.dispose();
    this.floods?.geometry.dispose();
    this.floodPlain?.dispose();
    for (const m of this.shaded.values()) m.dispose();
    this.plain.dispose();
    this.cascadeMaterial.dispose();
  }
}
