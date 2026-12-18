/**
 * Weather on three.js (slice 47): rain in the air, splashes where it lands, and wet surfaces.
 * Light, fog and the sky follow the weather through overcast() (packages/lighting) and are not
 * drawn here. three is reached through the backend, never imported.
 *
 *  - Rain is one instanced draw. Streaks live in a box that repeats through the world and are
 *    placed by the vertex shader from the clock, so the camera moves through the rain instead of
 *    carrying it along, and nothing is simulated or uploaded per frame.
 *  - A shelter map (the top of the ground or water on a 1 m grid around the camera) stops rain
 *    where it lands: caves and overhangs stay dry and splashes sit on the surface. It is filled
 *    nearest first in a small budget, and refilled where an edit changed the ground.
 *  - Wet surfaces are a hook in the ground's own material, driven by uniforms: the weather and
 *    the level change numbers, never programs, so neither can stall a frame.
 *  - Everything here is optional detail over the same ground. Rain is marked userData.overlay,
 *    which mirrors and pixel probes leave out.
 *  - WebGPU, or a rain shader that does not compile, gets plain line rain with the reason
 *    recorded; surfaces there get no wet look.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { WeatherLook, WeatherState } from "../../lighting/src/weather.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import type { WeatherLevel } from "./visual.ts";

type Three = any;

/** Half the width of the rain box, its height, and the splash radius, m. */
const RAIN_RADIUS = 24;
const RAIN_HEIGHT = 22;
const SPLASH_RADIUS = 16;
/** Height written where the shelter map is not filled yet: rain falls through, nothing splashes. */
const UNKNOWN = -10000;

/**
 * The surface rain lands on, on a 1 m grid that wraps: a texel always belongs to the cell nearest
 * the camera with its coordinates, so moving refills only the cells that came into range.
 */
export class ShelterMap {
  readonly size: number;
  readonly data: Float32Array;
  private cells: Int32Array;
  private surface: (x: number, z: number) => number;
  private stale = 0;
  filled = 0;

  constructor(surface: (x: number, z: number) => number, size = 64) {
    this.surface = surface;
    this.size = size;
    this.data = new Float32Array(size * size).fill(UNKNOWN);
    this.cells = new Int32Array(size * size * 2).fill(0x7fffffff);
  }

  private texel(x: number, z: number): number {
    const n = this.size;
    return (((z % n) + n) % n) * n + (((x % n) + n) % n);
  }

  /** Fill missing cells around (x, z), nearest first, at most `max`. Returns how many. */
  update(x: number, z: number, max = 512): number {
    const n = this.size, half = n >> 1;
    const cx = Math.round(x), cz = Math.round(z);
    let done = 0;
    this.stale = 0;
    for (let ring = 0; ring < half; ring++) {
      for (let dz = -ring; dz <= ring; dz++) {
        const step = Math.abs(dz) === ring ? 1 : 2 * ring;
        for (let dx = -ring; dx <= ring; dx += Math.max(1, step)) {
          const ix = cx + dx, iz = cz + dz, t = this.texel(ix, iz);
          if (this.cells[t * 2] === ix && this.cells[t * 2 + 1] === iz) continue;
          if (done < max) {
            this.data[t] = this.surface(ix, iz);
            this.cells[t * 2] = ix;
            this.cells[t * 2 + 1] = iz;
            done++;
          } else {
            // Another place's height: unknown until its turn comes.
            this.data[t] = UNKNOWN;
            this.stale++;
          }
        }
      }
    }
    this.filled += done;
    return done;
  }

  /** The ground changed within r of (x, z). */
  invalidate(x: number, z: number, r: number): void {
    for (let iz = Math.floor(z - r); iz <= Math.ceil(z + r); iz++) {
      for (let ix = Math.floor(x - r); ix <= Math.ceil(x + r); ix++) {
        const t = this.texel(ix, iz);
        if (this.cells[t * 2] === ix && this.cells[t * 2 + 1] === iz) this.cells[t * 2] = 0x7fffffff;
      }
    }
  }

  /** Cells in range still waiting, as of the last update. */
  get waiting(): number {
    return this.stale;
  }

  /** The stored height at a grid point, or null when it is not filled. */
  at(ix: number, iz: number): number | null {
    const t = this.texel(ix, iz);
    return this.cells[t * 2] === ix && this.cells[t * 2 + 1] === iz ? this.data[t]! : null;
  }
}

const SHELTER_GLSL = /* glsl */ `
uniform highp sampler2D tShelter;
uniform float shelterSize;
float shelterTexel(vec2 c) { return texelFetch(tShelter, ivec2(mod(c, shelterSize)), 0).r; }
float shelterAt(vec2 p) {
  vec2 c = floor(p), f = p - c;
  vec4 h = vec4(shelterTexel(c), shelterTexel(c + vec2(1.0, 0.0)), shelterTexel(c + vec2(0.0, 1.0)), shelterTexel(c + vec2(1.0, 1.0)));
  if (min(min(h.x, h.y), min(h.z, h.w)) < -9000.0) return -10000.0;
  return mix(mix(h.x, h.y, f.x), mix(h.z, h.w, f.x), f.y);
}`;

const RAIN_VERT = /* glsl */ `
attribute vec4 seed;
uniform float time;
uniform vec2 wind;
uniform float pixel;
varying vec2 vUv2;
varying float vFade;
${SHELTER_GLSL}
void main() {
  vec3 box = vec3(${(RAIN_RADIUS * 2).toFixed(1)}, ${RAIN_HEIGHT.toFixed(1)}, ${(RAIN_RADIUS * 2).toFixed(1)});
  vec3 vel = vec3(wind.x, -(11.0 + 5.0 * seed.w), wind.y);
  vec3 low = cameraPosition - box * 0.5;
  vec3 p = low + mod(seed.xyz * box + vel * time - low, box);
  vec3 toCam = cameraPosition - p;
  float d = length(toCam);
  vec3 dir = normalize(vel);
  vec3 side = normalize(cross(dir, toCam) + vec3(1e-5));
  // At least a pixel wide, so distant streaks fade instead of flickering.
  float w = max(0.012, d * pixel);
  vec3 q = p + dir * (position.y * 0.7) + side * (position.x * w);
  vFade = smoothstep(0.6, 2.0, d) * (1.0 - smoothstep(${(RAIN_RADIUS * 0.6).toFixed(1)}, ${RAIN_RADIUS.toFixed(1)}, length(toCam.xz))) * min(1.0, 0.012 / w + 0.25);
  vUv2 = position.xy * 2.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
  if (p.y < shelterAt(p.xz)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const RAIN_FRAG = /* glsl */ `
uniform vec3 color;
uniform float opacity;
varying vec2 vUv2;
varying float vFade;
void main() {
  float a = opacity * vFade * (1.0 - abs(vUv2.x)) * (1.0 - vUv2.y * vUv2.y);
  if (a < 0.004) discard;
  gl_FragColor = vec4(color, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const SPLASH_VERT = /* glsl */ `
attribute vec4 seed;
uniform float time;
varying vec2 vUv2;
varying float vAge;
${SHELTER_GLSL}
float h1(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  float s = time / 0.32 + seed.z;
  float n = mod(floor(s), 4096.0);
  vAge = fract(s);
  float size2 = ${(SPLASH_RADIUS * 2).toFixed(1)};
  vec2 low = cameraPosition.xz - size2 * 0.5;
  vec2 at = vec2(h1(seed.x * 91.7 + n * 1.37), h1(seed.y * 57.3 + n * 2.11)) * size2;
  vec2 p = low + mod(at - low, size2);
  float y = shelterAt(p);
  vec3 c = vec3(p.x, y, p.y);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  float r = 0.018 + 0.045 * vAge;
  vec3 q = c + right * position.x * 2.0 * r + vec3(0.0, (position.y + 0.5) * r * 1.3 + 0.02, 0.0);
  vUv2 = vec2(position.x * 2.0, position.y + 0.5);
  gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.0);
  if (y < -9000.0 || distance(p, cameraPosition.xz) > ${SPLASH_RADIUS.toFixed(1)}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const SPLASH_FRAG = /* glsl */ `
uniform vec3 color;
uniform float opacity;
varying vec2 vUv2;
varying float vAge;
void main() {
  // A crown: an arc that opens and thins as it ages.
  float d = length(vec2(vUv2.x, vUv2.y));
  float a = smoothstep(0.55, 0.8, d) * (1.0 - smoothstep(0.85, 1.0, d)) * (1.0 - vAge) * opacity * 1.6;
  if (a < 0.01) discard;
  gl_FragColor = vec4(color, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** "ground" also reflects and puddles; "foliage" only darkens. */
export type WetKind = "ground" | "foliage";

const WET_PARS = /* glsl */ `
uniform float uWet;
uniform float uSheen;
uniform vec3 uWetSky;
uniform vec3 uWetHorizon;
varying vec3 vWetP;
float wetHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wetNoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), f.x), mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`;

const WET_SHEEN = /* glsl */ `
if (uWet > 0.001 && uSheen > 0.5) {
  vec3 wetN = inverseTransformDirection(normal, viewMatrix);
  vec3 wetV = normalize(cameraPosition - vWetP);
  float up = smoothstep(0.55, 0.95, wetN.y);
  float puddle = 0.0;
  if (uSheen > 1.5) {
    float pn = wetNoise(vWetP.xz * 0.45) * 0.7 + wetNoise(vWetP.xz * 1.7) * 0.3;
    puddle = smoothstep(0.62, 0.68, pn) * smoothstep(0.982, 0.996, wetN.y) * smoothstep(0.45, 0.9, uWet);
    wetN = normalize(mix(wetN, vec3(0.0, 1.0, 0.0), puddle));
  }
  float graze = pow(1.0 - clamp(dot(wetN, wetV), 0.0, 1.0), 4.0);
  vec3 wetR = reflect(-wetV, wetN);
  vec3 wetS = mix(uWetHorizon, uWetSky, clamp(wetR.y * 1.6, 0.0, 1.0));
  float f = mix(0.02 + 0.16 * graze, 0.12 + 0.6 * graze, puddle) * up * uWet;
  outgoingLight = mix(outgoingLight, wetS, f);
}`;

/** The uniforms every wet material of one world shares. */
export interface WetUniforms {
  uWet: { value: number };
  uSheen: { value: number };
  uWetSky: { value: any };
  uWetHorizon: { value: any };
}

/** Add the wet look to a lit material, keeping its own hook (it runs first). */
export function makeWet(material: any, u: WetUniforms, kind: WetKind): void {
  const own = Object.prototype.hasOwnProperty.call(material, "onBeforeCompile") ? material.onBeforeCompile : null;
  const ownKey = Object.prototype.hasOwnProperty.call(material, "customProgramCacheKey") ? material.customProgramCacheKey : null;
  material.onBeforeCompile = function (shader: any, renderer: any) {
    if (own) own.call(this, shader, renderer);
    if (kind === "foliage") {
      shader.uniforms.uWet = u.uWet;
      shader.fragmentShader = "uniform float uWet;\n" + shader.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.22 * uWet;");
      return;
    }
    Object.assign(shader.uniforms, u);
    shader.vertexShader = "varying vec3 vWetP;\n" + shader.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\nvWetP = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${WET_PARS}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.38 * uWet;")
      .replace("#include <opaque_fragment>", `${WET_SHEEN}\n#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => `${ownKey ? ownKey.call(material) : own ? String(own) : ""}|wet-${kind}`;
  material.needsUpdate = true;
}

export interface WeatherViewOptions {
  /** Top of the ground or water at a place: where rain lands. */
  surface: (x: number, z: number) => number;
  /** Which of the world's meshes get wet, and how. */
  wet?: (object: any) => WetKind | null;
}

export class WeatherView {
  mode: "shaded" | "plain" = "shaded";
  /** Why the rain is plain, when it is. */
  reason = "";
  readonly group: any;
  readonly shelter: ShelterMap;
  readonly wet: WetUniforms;
  readonly stats = { drops: 0, splashes: 0, shelterFilled: 0, wetMaterials: 0 };
  level: WeatherLevel | null = null;
  private b: ThreeBackend;
  private T: Three;
  private world: ThreeWorld;
  private u: Record<string, { value: any }>;
  private rain: any;
  private splash: any;
  private lines: any = null;
  private texture: any;
  private warming = false;
  private checking = 3;
  private fogClear: { near: number; far: number };

  constructor(b: ThreeBackend, world: ThreeWorld, options: WeatherViewOptions) {
    const T = b.THREE;
    this.b = b;
    this.T = T;
    this.world = world;
    this.fogClear = { near: world.scene.fog.near, far: world.scene.fog.far };
    this.shelter = new ShelterMap(options.surface);
    this.texture = new T.DataTexture(this.shelter.data, this.shelter.size, this.shelter.size, T.RedFormat, T.FloatType);
    this.texture.minFilter = this.texture.magFilter = T.NearestFilter;
    this.texture.needsUpdate = true;
    this.wet = { uWet: { value: 0 }, uSheen: { value: 0 }, uWetSky: { value: new T.Color() }, uWetHorizon: { value: new T.Color() } };
    this.u = {
      time: { value: 0 }, wind: { value: new T.Vector2() }, pixel: { value: 0.001 }, color: { value: new T.Color("#c8d4e0") }, opacity: { value: 0 },
      tShelter: { value: this.texture }, shelterSize: { value: this.shelter.size },
    };
    this.group = new T.Group();
    this.group.name = "weather";
    this.group.userData.overlay = true;
    const make = (vertexShader: string, fragmentShader: string, name: string, salt: number) => {
      const mesh = new T.Mesh(this.quads(8192, salt), new T.ShaderMaterial({ vertexShader, fragmentShader, uniforms: this.u, transparent: true, depthWrite: false, side: T.DoubleSide, fog: false }));
      mesh.name = name;
      mesh.frustumCulled = false;
      mesh.visible = false;
      // After the water surface, which is transparent too.
      mesh.renderOrder = 10;
      mesh.userData.overlay = true;
      return mesh;
    };
    this.rain = make(RAIN_VERT, RAIN_FRAG, "rain", 1);
    this.splash = make(SPLASH_VERT, SPLASH_FRAG, "splashes", 2);
    this.group.add(this.rain, this.splash);
    world.scene.add(this.group);
    if (b.backend === "webgpu") this.fail("Rain and wet surfaces use GLSL shaders, which the WebGPU renderer does not run; rain is drawn as plain lines.");
    else if (options.wet) {
      const seen = new Set<any>();
      world.scene.traverse((o: any) => {
        if (!o.isMesh) return;
        const kind = options.wet!(o);
        if (!kind || !o.material?.isMeshLambertMaterial || seen.has(o.material)) return;
        seen.add(o.material);
        makeWet(o.material, this.wet, kind);
      });
      this.stats.wetMaterials = seen.size;
    }
  }

  /** `max` instanced quads with four random numbers each, the same every time. */
  private quads(max: number, salt: number): any {
    const T = this.T;
    const g = new T.InstancedBufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const seed = new Float32Array(max * 4);
    let s = (0x9e3779b9 * salt) >>> 0;
    for (let i = 0; i < seed.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      seed[i] = s / 4294967296;
    }
    g.setAttribute("seed", new T.InstancedBufferAttribute(seed, 4));
    g.instanceCount = 0;
    return g;
  }

  private fail(reason: string): void {
    this.mode = "plain";
    this.reason = reason;
    this.rain.visible = this.splash.visible = false;
    if (this.lines) return;
    // One box of segments drawn twice, one above the other, scrolling down: no shader needed.
    const T = this.T;
    const pos: number[] = [];
    const seed = this.rain.geometry.attributes.seed.array as Float32Array;
    for (let i = 0; i < 1200; i++) {
      const x = (seed[i * 4]! - 0.5) * RAIN_RADIUS * 2, y = seed[i * 4 + 1]! * RAIN_HEIGHT, z = (seed[i * 4 + 2]! - 0.5) * RAIN_RADIUS * 2;
      for (const lift of [0, RAIN_HEIGHT]) pos.push(x, y + lift, z, x + 0.06, y + lift + 0.7, z + 0.03);
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
    this.lines = new T.LineSegments(g, new T.LineBasicMaterial({ color: "#c8d4e0", transparent: true, opacity: 0.3, depthWrite: false, fog: false }));
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    this.lines.userData.overlay = true;
    this.group.add(this.lines);
  }

  setLevel(level: WeatherLevel): void {
    this.level = level;
    this.wet.uSheen.value = level.sheen;
    this.checking = 3;
  }

  /** While on, rain and splashes draw one invisible instance each, so they compile on the loading screen. */
  warm(on: boolean): void {
    this.warming = on;
  }

  /** The ground changed (a dig or a build) within r of (x, z). */
  invalidate(x: number, z: number, r: number): void {
    this.shelter.invalidate(x, z, r);
  }

  /**
   * Follow the weather. Call once a frame after applySky() with the overcast sky, before the
   * draw. `under` hides the rain while the camera is under water.
   */
  update(camera: any, w: WeatherState, look: WeatherLook, sky: SkyState, time: number, viewHeight: number, under = false): void {
    const level = this.level;
    if (!level) return;
    if (this.mode === "shaded" && this.checking > 0) {
      this.checking--;
      this.check();
    }
    const fog = this.world.scene.fog;
    if (fog) {
      // The world's own fog distance is the clear-weather one.
      const k = this.fogClear;
      fog.near = look.fogNear;
      fog.far = Math.min(k.far, look.fogFar);
    }
    // Lightning lifts the sky's light for a moment, on top of the sky just applied.
    this.world.hemiLight.intensity = sky.hemi.intensity * (1 + 0.7 * w.flash);
    this.wet.uWet.value = w.wet;
    this.wet.uWetSky.value.set(sky.sky.mid);
    this.wet.uWetHorizon.value.set(sky.sky.horizon);

    const raining = w.rain > 0.01 && !under;
    const p = camera.position;
    if (this.mode === "plain") {
      this.lines.visible = raining;
      if (!raining) return;
      this.lines.position.set(p.x, p.y - RAIN_HEIGHT - ((time * 13) % RAIN_HEIGHT) + RAIN_HEIGHT / 2, p.z);
      this.lines.geometry.setDrawRange(0, Math.round(Math.min(1200, level.drops) * w.rain) * 4);
      this.stats.drops = Math.round(Math.min(1200, level.drops) * w.rain);
      return;
    }
    const floor = this.warming ? 1 : 0;
    const drops = raining ? Math.max(floor, Math.round(level.drops * w.rain)) : floor;
    const splashes = raining ? Math.max(floor, Math.round(level.splashes * w.rain)) : floor;
    this.rain.geometry.instanceCount = drops;
    this.splash.geometry.instanceCount = splashes;
    this.rain.visible = drops > 0;
    this.splash.visible = splashes > 0;
    this.stats.drops = drops;
    this.stats.splashes = splashes;
    if (drops + splashes === 0) return;
    if (raining) {
      const filled = this.shelter.update(p.x, p.z);
      if (filled || this.shelter.waiting) this.texture.needsUpdate = true;
      this.stats.shelterFilled += filled;
    }
    this.u.time!.value = time;
    this.u.wind!.value.set(w.wind[0], w.wind[1]);
    this.u.opacity!.value = raining ? look.rainOpacity : 0;
    // Streaks catch the sky's light: a little brighter than the fog behind them.
    this.u.color!.value.set(sky.sky.horizon).lerp(this.white ??= new this.T.Color("#ffffff"), 0.25 + 0.5 * w.flash);
    this.u.pixel!.value = (2 * Math.tan(((camera.fov ?? 60) * Math.PI) / 360)) / Math.max(1, viewHeight);
  }
  private white: any = null;

  private check(): void {
    const props = this.b.renderer?.properties;
    if (!props) return;
    for (const m of [this.rain.material, this.splash.material]) {
      const d = props.get(m)?.currentProgram?.diagnostics;
      if (d && d.runnable === false) {
        const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
        this.fail(`A rain shader did not compile${log ? `: ${log}` : ""}; rain is drawn as plain lines.`);
        return;
      }
    }
  }

  dispose(): void {
    this.world.scene.remove(this.group);
    for (const o of this.group.children) {
      o.geometry.dispose();
      o.material.dispose();
    }
    this.texture.dispose();
  }
}
