/**
 * Post-processing (slice 47) on three.js's WebGL 2 renderer: one shader family with a switch per
 * feature, chosen by a PostLevel (visual.ts) under VisualQuality. three is reached through the
 * backend, never imported.
 *
 *  - The scene is drawn into a multisampled HDR target with its depth. Ambient occlusion is
 *    computed at half resolution from that depth; bloom goes through a mip chain (down, then
 *    added back up); distant blur reads a quarter-resolution copy. One composite pass applies
 *    them, adds haze toward the sky colour with a glow around the sun, tone maps (ACES filmic),
 *    grades and writes sRGB into the half of the screen it was given.
 *  - Every pass is a shader from one family. Each level is a set of #defines; its materials are
 *    kept, so returning to a level compiles nothing.
 *  - Nothing here hides a surface. AO only darkens, haze is capped (hazeMax) and the blur leaves
 *    the near ground sharp. Coverage is measured on the scene, not on this picture, so the
 *    showcase also measures ground contrast from the finished pixels at every level.
 *  - Failure: on WebGPU, without a renderer that can draw into targets, or when a post shader
 *    does not compile, the stack turns itself off and records why; the scene is then drawn
 *    straight to the screen, exactly as at level "off". Without float colour targets it keeps
 *    going on 8-bit targets (bloom then sees clipped colour) and records that.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { RenderStats, ThreeBackend, ThreeWorld } from "./three.ts";
import type { PostLevel } from "./visual.ts";

type Three = any;

export interface PostOptions {
  /** Exposure before tone mapping. */
  exposure?: number;
  /** Bloom: luminance where glow starts, and how much is added back. */
  bloomThreshold?: number;
  bloomStrength?: number;
  /** How far AO looks, m, and how dark it may make a pixel (0–1). */
  aoRadius?: number;
  aoStrength?: number;
  /** Haze per metre, and the most of a pixel haze may replace (keeps ground contrast). */
  hazeDensity?: number;
  hazeMax?: number;
  /** Distant blur starts at this distance, m. */
  focus?: number;
  /** Grading after tone mapping. */
  saturation?: number;
  contrast?: number;
  /** Multiplies the finished colour. */
  tint?: readonly [number, number, number];
}

const DEFAULTS: Required<PostOptions> = {
  exposure: 1.05,
  bloomThreshold: 0.9,
  bloomStrength: 0.12,
  aoRadius: 1.6,
  aoStrength: 0.7,
  hazeDensity: 0.0011,
  hazeMax: 0.25,
  focus: 260,
  saturation: 1.08,
  contrast: 1.04,
  tint: [1, 1, 1],
};

const VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const HEAD = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
layout(location = 0) out vec4 outColor;
`;

/** The shader family. Every pass is one of these with its switches. */
export const POST_SHADERS: Record<string, string> = {
  ao: HEAD + /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 projInv;
uniform mat4 proj;
uniform float radius;
// The position of the depth texel nearest uv, unprojected at that texel's own centre. This pass is
// half size, so its pixel centres fall between depth texels: unprojecting at uv puts the depth up
// to half a texel from where it was measured, which on ground seen at a low angle reads as steps
// and draws lines of false occlusion.
vec3 viewPos(vec2 uv) {
  ivec2 size = textureSize(tDepth, 0);
  ivec2 t = clamp(ivec2(floor(uv * vec2(size))), ivec2(0), size - 1);
  float d = texelFetch(tDepth, t, 0).x;
  vec4 p = projInv * vec4((vec2(t) + 0.5) / vec2(size) * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
void main() {
  float d = texture(tDepth, vUv).x;
  if (d >= 1.0) { outColor = vec4(1.0); return; }
  vec3 P = viewPos(vUv);
  vec3 N = normalize(cross(dFdx(P), dFdy(P)));
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float r = radius * proj[1][1] / max(0.1, -P.z) * 0.5;
  float aspect = proj[0][0] / proj[1][1];
  float occ = 0.0;
  for (int i = 0; i < AO_SAMPLES; i++) {
    float f = (float(i) + 0.5 + noise) / float(AO_SAMPLES);
    float a = noise * 6.2831853 + float(i) * 2.3999632;
    vec2 o = vec2(cos(a) * aspect, sin(a)) * r * f;
    vec3 v = viewPos(vUv + o) - P;
    float vv = dot(v, v);
    occ += max(0.0, dot(N, v) * inversesqrt(vv + 1e-4) - 0.1) / (1.0 + vv / (radius * radius));
  }
  float ao = clamp(1.0 - 1.6 * occ / float(AO_SAMPLES), 0.0, 1.0);
  outColor = vec4(ao, ao, ao, 1.0);
}`,
  extract: HEAD + /* glsl */ `
uniform sampler2D tColor;
uniform vec2 texel;
uniform float threshold;
void main() {
  vec3 c = 0.25 * (texture(tColor, vUv + texel * vec2(-1.0, -1.0)).rgb + texture(tColor, vUv + texel * vec2(1.0, -1.0)).rgb
                 + texture(tColor, vUv + texel * vec2(-1.0, 1.0)).rgb + texture(tColor, vUv + texel * vec2(1.0, 1.0)).rgb);
  c = min(c, vec3(16.0));
  float l = max(c.r, max(c.g, c.b));
  outColor = vec4(c * (max(l - threshold, 0.0) / max(l, 1e-4)), 1.0);
}`,
  down: HEAD + /* glsl */ `
uniform sampler2D tColor;
uniform vec2 texel;
void main() {
  outColor = vec4(0.25 * (texture(tColor, vUv + texel * vec2(-1.0, -1.0)).rgb + texture(tColor, vUv + texel * vec2(1.0, -1.0)).rgb
                        + texture(tColor, vUv + texel * vec2(-1.0, 1.0)).rgb + texture(tColor, vUv + texel * vec2(1.0, 1.0)).rgb), 1.0);
}`,
  // The distant blur's copy. Each tap counts less the brighter it is, so one hot pixel (an ember, a
  // spark) does not smear into a block four pixels wide.
  blur: HEAD + /* glsl */ `
uniform sampler2D tColor;
uniform vec2 texel;
vec4 tap(vec2 o) { vec3 c = min(texture(tColor, vUv + texel * o).rgb, vec3(4.0)); float w = 1.0 / (1.0 + 4.0 * max(0.0, max(c.r, max(c.g, c.b)) - 0.6)); return vec4(c * w, w); }
void main() {
  vec4 s = tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0));
  outColor = vec4(s.rgb / s.a, 1.0);
}`,
  composite: HEAD + /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tBloom;
uniform sampler2D tAO;
uniform sampler2D tBlur;
uniform mat4 projInv;
uniform mat4 camWorld;
uniform vec2 aoTexel;
uniform vec2 blurTexel;
uniform vec3 hazeColor;
uniform vec3 sunColor;
uniform vec3 sunDir;
uniform float hazeDensity;
uniform float hazeMax;
uniform float bloomStrength;
uniform float aoStrength;
uniform float focus;
uniform float exposure;
uniform float saturation;
uniform float contrast;
uniform vec3 tint;
vec3 RRTAndODTFit(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 acesFilmic(vec3 c) {
  const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c = outM * RRTAndODTFit(inM * (c / 0.6));
  return clamp(c, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
void main() {
  vec3 col = texture(tColor, vUv).rgb;
  float d = texture(tDepth, vUv).x;
  bool sky = d >= 1.0;
  vec4 vp = projInv * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec3 V = vp.xyz / vp.w;
  float dist = length(V);
#ifdef DOF
  if (!sky) {
    vec3 b = 0.25 * (texture(tBlur, vUv + blurTexel * vec2(-1.0, -1.0)).rgb + texture(tBlur, vUv + blurTexel * vec2(1.0, -1.0)).rgb
                   + texture(tBlur, vUv + blurTexel * vec2(-1.0, 1.0)).rgb + texture(tBlur, vUv + blurTexel * vec2(1.0, 1.0)).rgb);
    // The depth is the ground's, but something that glows this much is a light in front of it: keep it sharp.
    float light = smoothstep(1.2, 2.5, max(col.r, max(col.g, col.b)));
    col = mix(col, b, 0.8 * (1.0 - light) * smoothstep(focus, focus * 3.0, dist));
  }
#endif
#ifdef AO
  float ao = 0.25 * (texture(tAO, vUv + aoTexel * vec2(-0.5, -0.5)).r + texture(tAO, vUv + aoTexel * vec2(0.5, -0.5)).r
                   + texture(tAO, vUv + aoTexel * vec2(-0.5, 0.5)).r + texture(tAO, vUv + aoTexel * vec2(0.5, 0.5)).r);
  col *= mix(1.0, ao, aoStrength);
#endif
#ifdef HAZE
  if (!sky) {
    vec3 dir = normalize((camWorld * vec4(V, 0.0)).xyz);
    float glow = pow(max(dot(dir, sunDir), 0.0), 6.0);
    col = mix(col, hazeColor + sunColor * glow * 0.6, hazeMax * (1.0 - exp(-dist * hazeDensity)));
  }
#endif
#ifdef BLOOM
  col += texture(tBloom, vUv).rgb * bloomStrength;
#endif
  col = toSRGB(acesFilmic(col * exposure * tint));
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = clamp((mix(vec3(l), col, saturation) - 0.5) * contrast + 0.5, 0.0, 1.0);
  outColor = vec4(col, 1.0);
}`,
};

/** The switches a level turns on in the composite, as #defines. */
export function postDefines(level: PostLevel): Record<string, number> {
  const d: Record<string, number> = {};
  if (level.bloom > 0) d.BLOOM = 1;
  if (level.ao > 0) d.AO = 1;
  if (level.dof) d.DOF = 1;
  if (level.haze) d.HAZE = 1;
  return d;
}

/** The passes a level draws, in order, with their target size in pixels. */
export function postPlan(level: PostLevel, w: number, h: number): { pass: string; w: number; h: number }[] {
  if (!level.on) return [];
  const half = (n: number, k: number) => Math.max(1, Math.floor(n / 2 ** k));
  const out = [{ pass: "scene", w, h }];
  if (level.ao > 0) out.push({ pass: "ao", w: half(w, 1), h: half(h, 1) });
  if (level.bloom > 0) {
    out.push({ pass: "extract", w: half(w, 1), h: half(h, 1) });
    for (let i = 1; i < level.bloom; i++) out.push({ pass: `down${i}`, w: half(w, i + 1), h: half(h, i + 1) });
    for (let i = level.bloom - 1; i >= 1; i--) out.push({ pass: `up${i}`, w: half(w, i), h: half(h, i) });
  }
  if (level.dof) out.push({ pass: "blur", w: half(w, 2), h: half(h, 2) });
  out.push({ pass: "composite", w, h });
  return out;
}

export class PostStack {
  mode: "on" | "off";
  reason: string;
  /** False when colour targets are 8-bit (no EXT_color_buffer_float). */
  readonly hdr: boolean;
  level: PostLevel | null = null;
  /** The passes of the last frame drawn through the stack, for tests and the benchmark. */
  lastPasses: string[] = [];
  readonly options: Required<PostOptions>;
  private T: Three;
  private quad: any;
  private quadScene: any;
  private quadCamera: any;
  private materials = new Map<string, any>();
  private checking = 0;
  private size = "";
  private scene: any = null;
  private aoTarget: any = null;
  private blurTarget: any = null;
  private mips: any[] = [];
  private uniforms = {
    hazeColor: null as any,
    sunColor: null as any,
    sunDir: null as any,
  };

  private b: ThreeBackend;
  private tint: any;

  constructor(b: ThreeBackend, options: PostOptions = {}) {
    this.b = b;
    this.T = b.THREE;
    this.options = { ...DEFAULTS, ...options };
    const T = this.T;
    this.tint = new T.Vector3(1, 1, 1);
    const r = b.renderer;
    this.uniforms.hazeColor = new T.Color("#b9cde0");
    this.uniforms.sunColor = new T.Color("#fff1dd");
    this.uniforms.sunDir = new T.Vector3(0, 1, 0);
    if (b.backend !== "webgl2") {
      this.mode = "off";
      this.reason = "WebGPU: post-processing is drawn on WebGL 2 only for now; the scene goes straight to the screen.";
      this.hdr = false;
    } else if (!r || typeof r.setRenderTarget !== "function") {
      this.mode = "off";
      this.reason = "The renderer cannot draw into targets; the scene goes straight to the screen.";
      this.hdr = false;
    } else {
      this.mode = "on";
      this.hdr = !!r.extensions?.has?.("EXT_color_buffer_float");
      this.reason = this.hdr
        ? "Scene drawn into a multisampled HDR target, then finished in one composite."
        : "No float colour targets (EXT_color_buffer_float): drawn on 8-bit targets, so bloom sees clipped colour.";
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new T.Mesh(g);
    this.quad.frustumCulled = false;
    this.quadScene = new T.Scene();
    this.quadScene.add(this.quad);
    this.quadCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  /** Set the level. "off" (or a stack that is off) draws the scene straight to the screen. */
  setLevel(level: PostLevel): void {
    this.level = level;
    this.checking = 3;
    if (!level.on) this.release();
  }

  /** Haze takes its colour from the fog and its glow from the sun. */
  setSky(sky: SkyState): void {
    this.uniforms.hazeColor.set(sky.fog);
    this.uniforms.sunColor.set(sky.key.moon ? "#000000" : sky.key.color);
    const s = sky.sunDirection;
    this.uniforms.sunDir.set(s[0], s[1], s[2]).normalize();
  }

  render(world: ThreeWorld, camera: any, rect: [number, number, number, number]): RenderStats {
    if (this.mode === "off" || !this.level?.on) {
      this.lastPasses = [];
      return this.b.render(world, camera, rect);
    }
    try {
      const stats = this.draw(world, camera, rect, this.level);
      if (this.checking > 0) {
        this.checking--;
        this.check();
      }
      if (this.mode === "on") return stats;
    } catch (error) {
      this.fail(`Post-processing failed (${(error as Error).message}); the scene goes straight to the screen.`);
    }
    // Turned off by a failure: this frame is drawn plainly, so it is never blank.
    this.lastPasses = [];
    return this.b.render(world, camera, rect);
  }

  private fail(reason: string): void {
    this.mode = "off";
    this.reason = reason;
    this.release();
    this.b.renderer.setRenderTarget?.(null);
  }

  /** three marks a program that did not link as not runnable; a post shader that fails turns the stack off. */
  private check(): void {
    const props = this.b.renderer.properties;
    if (!props) return;
    for (const [key, m] of this.materials) {
      const d = props.get(m)?.currentProgram?.diagnostics;
      if (d && d.runnable === false) {
        const log = (d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
        this.fail(`A post-processing shader (${key.split("|")[0]}) did not compile${log ? `: ${log}` : ""}; the scene goes straight to the screen.`);
        return;
      }
    }
  }

  private material(pass: string, defines: Record<string, number> = {}): any {
    const key = `${pass}|${JSON.stringify(defines)}`;
    let m = this.materials.get(key);
    if (!m) {
      const T = this.T;
      m = new T.RawShaderMaterial({
        glslVersion: T.GLSL3,
        vertexShader: VERT,
        fragmentShader: POST_SHADERS[pass]!,
        defines,
        uniforms: {},
        depthTest: false,
        depthWrite: false,
      });
      this.materials.set(key, m);
    }
    return m;
  }

  private target(w: number, h: number, hdr: boolean, extra: Record<string, unknown> = {}): any {
    const T = this.T;
    return new T.WebGLRenderTarget(w, h, {
      type: hdr ? T.HalfFloatType : T.UnsignedByteType,
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      depthBuffer: false,
      ...extra,
    });
  }

  private ensure(w: number, h: number, level: PostLevel): void {
    const key = `${w}x${h}:${level.samples}:${level.bloom}:${level.ao > 0}:${level.dof}`;
    if (key === this.size) return;
    this.release();
    this.size = key;
    const T = this.T;
    this.scene = this.target(w, h, this.hdr, { depthBuffer: true, samples: level.samples, depthTexture: new T.DepthTexture(w, h) });
    const half = (n: number, k: number) => Math.max(1, Math.floor(n / 2 ** k));
    if (level.ao > 0) this.aoTarget = this.target(half(w, 1), half(h, 1), false);
    for (let i = 0; i < level.bloom; i++) this.mips.push(this.target(half(w, i + 1), half(h, i + 1), this.hdr));
    if (level.dof) this.blurTarget = this.target(half(w, 2), half(h, 2), this.hdr);
  }

  private release(): void {
    this.scene?.depthTexture?.dispose();
    this.scene?.dispose();
    this.aoTarget?.dispose();
    this.blurTarget?.dispose();
    for (const m of this.mips) m.dispose();
    this.scene = this.aoTarget = this.blurTarget = null;
    this.mips = [];
    this.size = "";
  }

  private pass(name: string, material: any, uniforms: Record<string, unknown>, target: any, additive = false): void {
    const r = this.b.renderer;
    const T = this.T;
    for (const [k, v] of Object.entries(uniforms)) {
      if (material.uniforms[k]) material.uniforms[k].value = v;
      else material.uniforms[k] = { value: v };
    }
    material.blending = additive ? T.AdditiveBlending : T.NoBlending;
    material.transparent = additive;
    this.quad.material = material;
    r.setRenderTarget(target);
    r.render(this.quadScene, this.quadCamera);
    this.lastPasses.push(name);
  }

  private draw(world: ThreeWorld, camera: any, rect: [number, number, number, number], level: PostLevel): RenderStats {
    const r = this.b.renderer;
    const T = this.T;
    const o = this.options;
    const pr = r.getPixelRatio?.() ?? 1;
    const w = Math.max(1, Math.round(rect[2] * pr));
    const h = Math.max(1, Math.round(rect[3] * pr));
    this.ensure(w, h, level);
    this.lastPasses = [];
    const autoClear = r.autoClear;
    // The scene, into the HDR target.
    if (world.sky) world.sky.position.copy(camera.position);
    r.setScissorTest(false);
    r.setRenderTarget(this.scene);
    r.info.autoReset = false;
    r.info.reset();
    r.render(world.scene, camera);
    this.lastPasses.push("scene");
    const info = r.info.render;
    const stats = { calls: info.drawCalls ?? info.calls ?? 0, triangles: info.triangles ?? 0 };
    const color = this.scene.texture;
    const depth = this.scene.depthTexture;
    camera.updateMatrixWorld?.();
    const projInv = camera.projectionMatrixInverse;
    r.autoClear = false;
    try {
      if (level.ao > 0) {
        this.pass("ao", this.material("ao", { AO_SAMPLES: level.ao }), { tDepth: depth, projInv, proj: camera.projectionMatrix, radius: o.aoRadius }, this.aoTarget);
      }
      if (level.bloom > 0) {
        const m = this.mips;
        this.pass("extract", this.material("extract"), { tColor: color, texel: new T.Vector2(1 / w, 1 / h), threshold: o.bloomThreshold }, m[0]);
        for (let i = 1; i < m.length; i++) {
          this.pass(`down${i}`, this.material("down"), { tColor: m[i - 1].texture, texel: new T.Vector2(1 / m[i - 1].width, 1 / m[i - 1].height) }, m[i]);
        }
        // Each smaller mip is added onto the next larger one, ending at half resolution.
        for (let i = m.length - 1; i >= 1; i--) {
          this.pass(`up${i}`, this.material("down"), { tColor: m[i].texture, texel: new T.Vector2(0.5 / m[i].width, 0.5 / m[i].height) }, m[i - 1], true);
        }
      }
      if (level.dof) {
        this.pass("blur", this.material("blur"), { tColor: color, texel: new T.Vector2(1.5 / w, 1.5 / h) }, this.blurTarget);
      }
      // The finish, into this half of the screen.
      r.setRenderTarget(null);
      r.setViewport(rect[0], rect[1], rect[2], rect[3]);
      r.setScissor(rect[0], rect[1], rect[2], rect[3]);
      r.setScissorTest(true);
      this.pass("composite", this.material("composite", postDefines(level)), {
        tColor: color, tDepth: depth,
        tBloom: this.mips[0]?.texture ?? null,
        tAO: this.aoTarget?.texture ?? null,
        tBlur: this.blurTarget?.texture ?? null,
        projInv, camWorld: camera.matrixWorld,
        aoTexel: new T.Vector2(2 / w, 2 / h), blurTexel: new T.Vector2(4 / w, 4 / h),
        hazeColor: this.uniforms.hazeColor, sunColor: this.uniforms.sunColor, sunDir: this.uniforms.sunDir,
        hazeDensity: o.hazeDensity, hazeMax: o.hazeMax, bloomStrength: o.bloomStrength, aoStrength: o.aoStrength,
        focus: o.focus, exposure: o.exposure, saturation: o.saturation, contrast: o.contrast, tint: this.tint.set(...o.tint),
      }, null);
    } finally {
      r.autoClear = autoClear;
    }
    return stats;
  }

  /** What the scene is drawn into, once a frame has been drawn; null when it goes straight to the screen. */
  sceneTarget(): any {
    return this.mode === "on" && this.level?.on ? this.scene : null;
  }

  /** Compile this level's passes before its first frame, for a target of this size. */
  warm(width: number, height: number): void {
    const r = this.b.renderer, level = this.level;
    if (this.mode === "off" || !level?.on || typeof r.compile !== "function") return;
    this.ensure(width, height, level);
    const passes: [string, Record<string, number>?][] = [["composite", postDefines(level)]];
    if (level.ao > 0) passes.push(["ao", { AO_SAMPLES: level.ao }]);
    if (level.bloom > 0) passes.push(["extract"], ["down"]);
    if (level.dof) passes.push(["blur"]);
    for (const [name, defines] of passes) {
      this.quad.material = this.material(name, defines);
      r.compile(this.quadScene, this.quadCamera);
    }
  }

  /** Materials kept for every level used so far (the compiled family). */
  compiled(): number {
    return this.materials.size;
  }

  dispose(): void {
    this.release();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
    this.quad.geometry.dispose();
  }
}
