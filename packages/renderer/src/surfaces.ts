/**
 * Surface materials on three.js (slice 47): the textures of packages/materials on the ground, as
 * physically based materials (base colour, roughness, normal). three is reached through the
 * backend, never imported.
 *
 *  - No texture coordinates: each pixel reads the texture from its place in the world, from above
 *    and from the two sides where it is steep. Cut walls, caves and overhangs need nothing more.
 *  - A pixel reads only the materials and sides that show there, and nothing beyond the level's
 *    reach, where the detail has faded into the ground's own colour.
 *  - A new set of textures is uploaded one layer a frame and swapped in when whole. The old set is
 *    drawn until then. Before the first set, the ground has its plain colours.
 *  - Levels change numbers and textures, never programs.
 *  - On WebGPU, or if the shader does not compile, surfaces keep their vertex colours with
 *    physically based light, and the reason is recorded.
 */
import { SURFACE_BANDS } from "../../terrain/src/surface.ts";
import { SURFACE_DEPTHS, SurfaceLibrary, type SurfaceSet } from "../../materials/src/surfaces.ts";
import type { ThreeBackend } from "./three.ts";
import type { SurfaceLevel } from "./visual.ts";

const f = (v: number) => v.toFixed(4);
const band = (b: readonly [number, number]) => `clamp((p.y + ${f(b[0])} + wave) / ${f(b[1])}, 0.0, 1.0)`;

const VERT_PARS = /* glsl */ `
attribute float aDepth;
varying vec3 vSurfP;
varying vec3 vSurfN;
varying float vSurfDepth;
`;
const vertexPlace = (own: boolean) => /* glsl */ `
#include <project_vertex>
vSurfP = ${own ? "transformed" : "(modelMatrix * vec4(transformed, 1.0)).xyz"};
vSurfN = ${own ? "normal" : "normalize(mat3(modelMatrix) * normal)"};
vSurfDepth = aDepth;`;

/**
 * For wear(): the object's own space, grown by its scale, so a texel is as large on a long wall as on
 * a short one and lies along it however the wall is turned. Instances start at places of their own.
 */
const WORN_PARS = /* glsl */ `
varying vec3 vSurfP;
varying vec3 vSurfN;
varying float vSurfDepth;
`;
const WORN_PLACE = /* glsl */ `
#include <project_vertex>
{
  mat4 wornTo = modelMatrix;
  vec3 wornFrom = vec3(0.0);
  #ifdef USE_INSTANCING
    wornTo = modelMatrix * instanceMatrix;
    wornFrom = fract(instanceMatrix[3].xyz * vec3(0.37, 0.0, 0.53)) * 7.0;
  #endif
  vSurfP = transformed * vec3(length(wornTo[0].xyz), length(wornTo[1].xyz), length(wornTo[2].xyz)) + wornFrom;
  vSurfN = normal;
  vSurfDepth = 0.0;
}`;
const WORN_READ = /* glsl */ `
{
  vec3 p = vSurfP, dx = dFdx(vSurfP), dy = dFdy(vSurfP), side = pow(abs(normalize(vSurfN)), vec3(5.0));
  side /= side.x + side.y + side.z;
  surfGround = normalize(vSurfN);
  float far = length(vViewPosition), near = uSurf.x * (1.0 - smoothstep(uSurf.w * 0.55, uSurf.w, far));
  if (near > 0.0) {
    surfAway = smoothstep(uSurf.w * 0.05, uSurf.w * 0.35, far);
    #ifdef WORN_PICK
      vec3 wornColor = diffuseColor.rgb;
      #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA) || defined(USE_INSTANCING_COLOR) || defined(USE_BATCHING_COLOR)
        wornColor *= vColor.rgb;
      #endif
      int layer = wornPick(wornColor, surfGround);
    #else
      int layer = int(uWorn.x + 0.5);
    #endif
    if (layer < 0) near = 0.0;
    else {
      // On a slope the rows of a roof lie level, whichever way it faces.
      bool turned = surfGround.y < 0.97 && abs(surfGround.x) > abs(surfGround.z);
      if (side.y > uSurfLeast) {
        if (turned) surfSide(layer, side.y, p.zx, dx.zx, dy.zx, vec3(0.0, 0.0, 1.0), vec3(1.0, 0.0, 0.0));
        else surfSide(layer, side.y, p.xz, dx.xz, dy.xz, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0));
      }
      if (side.x > uSurfLeast) surfSide(layer, side.x, p.zy, dx.zy, dy.zy, vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0));
      if (side.z > uSurfLeast) surfSide(layer, side.z, p.xy, dx.xy, dy.xy, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0));
    }
    float k = 1.0 / max(surfTotal, 1e-4);
    diffuseColor.rgb *= mix(vec3(1.0), surfTint * k, near * uWorn.y);
    if (near > 0.0) surfRough = mix(surfRough, surfEven.x * k, near);
    surfOpen = mix(1.0, surfEven.y * k, near * uWorn.y);
    surfBend *= k * near * uSurf.y * uWorn.y;
  }
}
#include <color_fragment>`;

const pars = (count: number) => /* glsl */ `
#define SURFACED
precision highp sampler2DArray;
uniform sampler2DArray tSurfA;
uniform sampler2DArray tSurfB;
// 1 once textures are in; relief; broad variation; reach.
uniform vec4 uSurf;
// A material or side weighing less than this is not read.
uniform float uSurfLeast;
uniform float uSurfTile[${count}];
uniform vec3 uSurfSoil;
varying vec3 vSurfP;
varying vec3 vSurfN;
varying float vSurfDepth;
float surfRough = 0.9;
float surfOpen = 1.0;
vec3 surfBend = vec3(0.0);
vec3 surfGround = vec3(0.0, 1.0, 0.0);
float surfTotal = 0.0;
float surfAway = 0.0;
vec3 surfTint = vec3(0.0);
vec2 surfEven = vec2(0.0);
void surfSide(int layer, float w, vec2 uv, vec2 dx, vec2 dy, vec3 alongU, vec3 alongV) {
  float s = 1.0 / uSurfTile[layer];
  vec4 a = textureGrad(tSurfA, vec3(uv * s, float(layer)), dx * s, dy * s);
  vec4 b = textureGrad(tSurfB, vec3(uv * s, float(layer)), dx * s, dy * s);
  vec3 c = a.rgb * 2.0;
  if (uSurf.z > 0.0) {
    // The same picture, turned and five times as large.
    mat2 turn = mat2(0.8, 0.6, -0.6, 0.8) * (s * 0.19);
    vec3 broad = textureGrad(tSurfA, vec3(turn * uv, float(layer)), turn * dx, turn * dy).rgb * 2.0;
    // Away from the eye the broad reading takes over, so rows of repeats never show.
    c = mix(c, vec3(1.0), 0.75 * surfAway) * mix(vec3(1.0), broad, 0.5 * uSurf.z);
  }
  // Where two materials meet, the higher relief wins: blades stand out of the soil.
  float q = w * (0.08 + a.a * a.a);
  surfTint += c * q;
  surfEven += b.ba * q;
  surfBend += (alongU * (b.r * 2.0 - 1.0) + alongV * (b.g * 2.0 - 1.0)) * q;
  surfTotal += q;
}
void surfLayer(int layer, float w, vec3 p, vec3 side, vec3 dx, vec3 dy) {
  if (w <= uSurfLeast) return;
  if (side.y > uSurfLeast) surfSide(layer, w * side.y, p.xz, dx.xz, dy.xz, vec3(1.0, 0.0, 0.0), vec3(0.0, 0.0, 1.0));
  if (side.x > uSurfLeast) surfSide(layer, w * side.x, p.zy, dx.zy, dy.zy, vec3(0.0, 0.0, 1.0), vec3(0.0, 1.0, 0.0));
  if (side.z > uSurfLeast) surfSide(layer, w * side.z, p.xy, dx.xy, dy.xy, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0));
}`;

// Runs before three multiplies in the vertex colour, so a later hook (wet ground) sees the finished colour.
const surfaceRead = (only: number) => /* glsl */ `
{
  vec3 p = vSurfP, dx = dFdx(vSurfP), dy = dFdy(vSurfP);
  surfGround = normalize(vSurfN);
  float far = length(vViewPosition);
${only >= 0 ? "" : /* glsl */ `
  // Coarse far chunks stray up to 0.7 m from the true ground (256 m out), so a cut must be deeper there to show.
  float depth = vSurfDepth - far * 0.003;
  float cut = smoothstep(${f(SURFACE_DEPTHS.soil[0])}, ${f(SURFACE_DEPTHS.soil[1])}, depth), deep = smoothstep(${f(SURFACE_DEPTHS.rock[0])}, ${f(SURFACE_DEPTHS.rock[1])}, vSurfDepth);
  diffuseColor.rgb *= mix(vec3(1.0), uSurfSoil / max(vColor.rgb, vec3(1e-3)), cut * (1.0 - deep));`}
  float near = uSurf.x * (1.0 - smoothstep(uSurf.w * 0.55, uSurf.w, far));
  if (near > 0.0) {
    surfAway = smoothstep(uSurf.w * 0.05, uSurf.w * 0.35, far);
    // At the lip of a cut the smoothed normal can point up while the face is a wall: the texture
    // would smear down it. Where the two disagree, the face says from which side to read.
    vec3 face = cross(dx, dy);
    face *= sign(dot(face, surfGround)) / max(length(face), 1e-9);
    vec3 from = mix(face, surfGround, smoothstep(0.8, 0.96, dot(face, surfGround)));
    vec3 side = pow(abs(from), vec3(5.0));
    side /= side.x + side.y + side.z;
${only >= 0 ? `    surfLayer(${only}, 1.0, p, side, dx, dy);` : /* glsl */ `
    float wave = sin(p.x * 0.05 + p.z * 0.031) * 2.0 + sin(p.x * 0.17 - p.z * 0.13);
    float gold = ${band(SURFACE_BANDS.gold)}, high = ${band(SURFACE_BANDS.rock)}, white = ${band(SURFACE_BANDS.snow)};
    float top = (1.0 - cut) * (1.0 - deep), bare = (1.0 - high) * (1.0 - white);
    surfLayer(0, top * bare * (1.0 - gold), p, side, dx, dy);
    surfLayer(1, top * bare * gold, p, side, dx, dy);
    surfLayer(2, cut * (1.0 - deep), p, side, dx, dy);
    surfLayer(3, top * high * (1.0 - white) + deep, p, side, dx, dy);
    surfLayer(4, top * white, p, side, dx, dy);`}
    float k = 1.0 / max(surfTotal, 1e-4);
    diffuseColor.rgb *= mix(vec3(1.0), surfTint * k, near);
    surfRough = mix(surfRough, surfEven.x * k, near);
    surfOpen = mix(1.0, surfEven.y * k, near);
    surfBend *= k * near * uSurf.y;
  }
}
#include <color_fragment>`;

const FRAG_EDITS: [string, string][] = [
  ["#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = surfRough;"],
  // World directions: a prop's own turn is ignored, which only rotates its grain's shading slightly.
  ["#include <normal_fragment_maps>", "normal = normalize(normal + (viewMatrix * vec4(surfBend, 0.0)).xyz);\n#include <normal_fragment_maps>"],
  ["#include <aomap_fragment>", "#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= surfOpen;\nreflectedLight.directSpecular *= surfOpen;"],
];

/** Textures of one complete set, on the GPU. */
export interface SurfaceTextures {
  size: number;
  albedo: any;
  detail: any;
}

export class SurfaceView {
  mode: "textured" | "plain" = "textured";
  /** Why surfaces are plain, when they are. */
  reason = "";
  readonly library: SurfaceLibrary;
  level: SurfaceLevel | null = null;
  /** What is drawn now; null before the first set. */
  current: SurfaceTextures | null = null;
  readonly stats = { swaps: 0, uploadedBytes: 0, layerUploads: 0, uploadMs: 0 };
  readonly uniforms: Record<string, { value: any }>;
  private b: ThreeBackend;
  private materials: any[] = [];
  private coming: { textures: SurfaceTextures; set: SurfaceSet; next: number } | null = null;
  private blank: any;
  private checking = 3;
  private worn = new Map<any, { value: any; hook: any; key: any; mine: any }>();
  private gone = false;
  private now: () => number;

  constructor(b: ThreeBackend, library: SurfaceLibrary, options: { soil?: string; now?: () => number } = {}) {
    const T = b.THREE;
    this.b = b;
    this.library = library;
    this.now = options.now ?? (() => 0);
    const n = library.materials.length;
    this.blank = new T.DataArrayTexture(new Uint8Array(n * 4).fill(128), 1, 1, n);
    this.blank.needsUpdate = true;
    this.uniforms = {
      tSurfA: { value: this.blank }, tSurfB: { value: this.blank }, uSurf: { value: new T.Vector4(0, 1, 1, 100) }, uSurfLeast: { value: 0.04 },
      uSurfTile: { value: library.materials.map((m) => m.tile) }, uSurfSoil: { value: new T.Color(options.soil ?? "#6b4a35") },
    };
    if (b.backend !== "webgl2") this.plain("Surface textures use a GLSL shader, which the WebGPU renderer does not run; surfaces keep their plain colours.");
  }

  /**
   * A physically based material wearing these surfaces: the ground (by height and depth), or one
   * named material throughout, read in the object's own space so it turns with it.
   */
  material(options: { only?: string; color?: string } = {}): any {
    const T = this.b.THREE, only = options.only === undefined ? -1 : this.library.materials.findIndex((m) => m.name === options.only);
    if (options.only !== undefined && only < 0) throw new Error(`There is no surface material called "${options.only}".`);
    if (only < 0 && this.library.materials.length < 5) throw new Error("The ground needs five materials: turf, dry turf, soil, rock and snow, in that order.");
    const m = new T.MeshStandardMaterial({ vertexColors: only < 0, roughness: 0.9, metalness: 0, ...(options.color ? { color: options.color } : {}) });
    m.onBeforeCompile = (shader: any) => {
      if (this.mode === "plain") return;
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = VERT_PARS + shader.vertexShader.replace("#include <project_vertex>", vertexPlace(only >= 0));
      let frag = shader.fragmentShader.replace("#include <common>", `#include <common>\n${pars(this.library.materials.length)}`).replace("#include <color_fragment>", surfaceRead(only));
      for (const [from, to] of FRAG_EDITS) frag = frag.replace(from, to);
      shader.fragmentShader = frag;
    };
    m.customProgramCacheKey = () => `surface-${this.mode}-${only}`;
    m.userData.surfaced = true;
    this.materials.push(m);
    return m;
  }

  /**
   * Put one of these surfaces on a lit material the game already has: its colours, instances and own
   * shader changes stay. `amount` is how strongly it shows (1 all, 0.5 a hint). Every material worn
   * this way shares one program with the others of its kind.
   *
   * Where one batch holds stone, wood and leaves, told apart by colour, `name` may be GLSL in place
   * of a surface: the body of `int pick(vec3 color, vec3 normal)`, which returns SURF_STONE,
   * SURF_WOOD, … (the materials' names in capitals) or -1 for nothing.
   */
  wear(material: any, name: string | { pick: string }, amount = 1): void {
    const pick = typeof name === "string" ? "" : name.pick, layer = pick ? 0 : this.library.materials.findIndex((m) => m.name === name);
    if (layer < 0) throw new Error(`There is no surface material called "${name}".`);
    const names = pick ? `#define WORN_PICK\n${this.library.materials.map((m, i) => `#define SURF_${m.name.toUpperCase().replace(/[^A-Z0-9]/g, "_")} ${i}`).join("\n")}\nint wornPick(vec3 color, vec3 normal) {\n${pick}\n}\n` : "";
    if (this.worn.has(material)) { this.worn.get(material)!.value.set(layer, amount); return; }
    if (this.mode === "plain") return;
    const own = Object.prototype.hasOwnProperty.call(material, "onBeforeCompile") ? material.onBeforeCompile : null;
    const ownKey = Object.prototype.hasOwnProperty.call(material, "customProgramCacheKey") ? material.customProgramCacheKey : null;
    const uWorn = { value: new this.b.THREE.Vector2(layer, amount) };
    material.onBeforeCompile = (shader: any, renderer: any) => {
      own?.call(material, shader, renderer);
      if (this.mode === "plain" || this.gone || shader.fragmentShader.includes("uniform vec2 uWorn")) return;
      Object.assign(shader.uniforms, this.uniforms, { uWorn });
      shader.vertexShader = WORN_PARS + shader.vertexShader.replace("#include <project_vertex>", WORN_PLACE);
      let frag = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform vec2 uWorn;\n${pars(this.library.materials.length)}`).replace("void main() {", `${names}void main() {`).replace("#include <color_fragment>", WORN_READ);
      for (const [from, to] of FRAG_EDITS) frag = frag.replace(from, from.includes("roughnessmap") ? `${from}\nroughnessFactor = clamp(roughnessFactor + (surfRough - 0.9) * 0.7 * uWorn.y, 0.05, 1.0);` : to);
      shader.fragmentShader = frag;
    };
    material.customProgramCacheKey = () => `${ownKey ? ownKey.call(material) : own ? String(own) : ""}|worn-${this.gone ? "gone" : this.mode}${pick}`;
    this.worn.set(material, { value: uWorn.value, hook: own, key: ownKey, mine: material.onBeforeCompile });
    const held = this.b.renderer?.properties?.get?.(material)?.uniforms;
    if (held) Object.assign(held, this.uniforms, { uWorn });
    material.needsUpdate = true;
  }

  setLevel(level: SurfaceLevel): void {
    this.level = level;
    this.checking = 3;
    this.library.want(level.size);
    this.apply();
  }

  private apply(): void {
    const l = this.level, u = this.uniforms;
    if (!l) return;
    u.uSurf!.value.set(this.current && this.mode === "textured" ? 1 : 0, l.relief ? 1 : 0, l.broad ? 1 : 0, l.reach);
    u.tSurfA!.value = this.current?.albedo ?? this.blank;
    u.tSurfB!.value = this.current?.detail ?? this.blank;
  }

  /** True when what is drawn is what the level asks for, or the best that can be had. */
  get settled(): boolean {
    return this.mode === "plain" || (!this.library.busy && !this.coming && !!this.current);
  }

  /** Once a frame. `all` finishes whatever is ready at once, for the loading screen. */
  update(all = false): void {
    if (!this.level || this.mode === "plain") return;
    if (this.checking > 0) { this.checking--; this.check(); }
    if (this.library.tick(all ? 99 : 1) && this.library.set) {
      this.drop(this.coming?.textures);
      const set = this.library.set, anisotropy = Math.min(this.level.anisotropy, this.b.renderer?.capabilities?.getMaxAnisotropy?.() ?? 1);
      this.coming = { set, next: 0, textures: { size: set.size, albedo: this.array(set, anisotropy), detail: this.array(set, anisotropy) } };
    }
    const c = this.coming;
    if (!c) return;
    const t0 = this.now(), n = c.set.layers.length;
    do {
      // Albedo layers, then detail layers: one a frame.
      const i = c.next % n, first = c.next < n, t = first ? c.textures.albedo : c.textures.detail, data = first ? c.set.layers[i]!.albedo : c.set.layers[i]!.detail;
      t.image.data.set(data, i * data.length);
      t.addLayerUpdate(i);
      t.needsUpdate = true;
      this.b.renderer?.initTexture?.(t);
      this.stats.layerUploads++;
      this.stats.uploadedBytes += data.length;
      c.next++;
    } while (all && c.next < n * 2);
    this.stats.uploadMs = Math.max(this.stats.uploadMs, this.now() - t0);
    if (c.next < n * 2) return;
    const old = this.current;
    this.current = c.textures;
    this.coming = null;
    this.stats.swaps++;
    this.library.release();
    this.apply();
    this.drop(old);
  }

  private array(set: SurfaceSet, anisotropy: number): any {
    const T = this.b.THREE, n = set.layers.length, t = new T.DataArrayTexture(new Uint8Array(set.size * set.size * 4 * n), set.size, set.size, n);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.magFilter = T.LinearFilter;
    t.minFilter = T.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    return t;
  }

  private drop(t: SurfaceTextures | null | undefined): void {
    t?.albedo.dispose();
    t?.detail.dispose();
  }

  /** Give up the current textures without freeing them, so another size can be put beside them (measurements). */
  detach(): SurfaceTextures | null {
    const t = this.current;
    this.current = null;
    return t;
  }

  /** Draw these textures at this level now. The caller owns any set it detached. */
  show(textures: SurfaceTextures | null, level: SurfaceLevel): void {
    this.current = textures;
    this.level = level;
    this.apply();
  }

  /** Bytes the current textures hold on the GPU, mip levels included. */
  get bytes(): number {
    return this.current ? Math.round(this.current.size ** 2 * 4 * this.library.materials.length * 2 * (4 / 3)) : 0;
  }

  private plain(reason: string): void {
    this.mode = "plain";
    this.reason = reason;
    for (const m of [...this.materials, ...this.worn.keys()]) m.needsUpdate = true;
    this.apply();
  }

  private check(): void {
    const props = this.b.renderer?.properties;
    if (!props) return;
    for (const m of [...this.materials, ...this.worn.keys()]) {
      const d = props.get(m)?.currentProgram?.diagnostics;
      if (!d || d.runnable !== false) continue;
      const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
      this.plain(`The surface shader did not compile${log ? `: ${log}` : ""}; surfaces keep their plain colours.`);
      return;
    }
  }

  dispose(): void {
    this.gone = true;
    for (const [m, was] of this.worn) {
      if (m.onBeforeCompile === was.mine) {
        if (was.hook) m.onBeforeCompile = was.hook; else delete m.onBeforeCompile;
        if (was.key) m.customProgramCacheKey = was.key; else delete m.customProgramCacheKey;
      }
      m.needsUpdate = true;
    }
    this.worn.clear();
    this.drop(this.current);
    this.drop(this.coming?.textures);
    this.blank.dispose();
    for (const m of this.materials) m.dispose();
  }
}
