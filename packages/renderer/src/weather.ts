/**
 * Weather on three.js (slice 47): rain, snow and hail in the air, splashes and bouncing
 * hailstones where they land, and wet or snow-covered surfaces.
 * Light, fog and the sky follow the weather through overcast() (packages/lighting) and are not
 * drawn here. three is reached through the backend, never imported.
 *
 *  - Rain, snow and hail are one instanced draw each. Streaks, flakes and stones live in a box that repeats through the world and are
 *    placed by the vertex shader from the clock, so the camera moves through the rain instead of
 *    carrying it along, and nothing is simulated or uploaded per frame.
 *  - A shelter map (the top of the ground or water on a 1 m grid around the camera) stops rain
 *    where it lands: caves and overhangs stay dry and splashes sit on the surface. It is filled
 *    nearest first in a small budget, and refilled where an edit changed the ground.
 *  - Lying snow covers what faces up, patch by patch as it builds and melts, on the same clock
 *    as everything else: no trail or state is kept per place.
 *  - Wet surfaces are a hook in the ground's own material, driven by uniforms: the weather and
 *    the level change numbers, never programs, so neither can stall a frame.
 *  - Everything here is optional detail over the same ground. Rain is marked userData.overlay,
 *    which mirrors and pixel probes leave out.
 *  - WebGPU, or a rain shader that does not compile, gets plain line rain with the reason
 *    recorded, and points for snow and hail; surfaces there get no wet or snowy look.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { WeatherLook, WeatherState } from "../../lighting/src/weather.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf, fogOf } from "./three.ts";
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

  private next = 0;
  /** Measure `count` filled cells again, in turn: for a surface that moves slowly (a rising flood). */
  refresh(count: number): void {
    for (let i = 0; i < count; i++) {
      const t = (this.next = (this.next + 1) % this.data.length);
      const ix = this.cells[t * 2]!, iz = this.cells[t * 2 + 1]!;
      if (ix !== 0x7fffffff && this.data[t] !== UNKNOWN) this.data[t] = this.surface(ix, iz);
    }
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

// Snowflakes and hailstones: small round billboards, one shader with its numbers set per kind.
// `stretch` draws each one longer along its path, as a fast one looks to the eye.
const FALL_VERT = (fall: string, sway: string, size: string, stretch: string) => /* glsl */ `
attribute vec4 seed;
uniform float time;
uniform vec2 wind;
uniform float pixel;
varying vec2 vUv2;
varying float vFade;
${SHELTER_GLSL}
void main() {
  vec3 box = vec3(${(RAIN_RADIUS * 2).toFixed(1)}, ${RAIN_HEIGHT.toFixed(1)}, ${(RAIN_RADIUS * 2).toFixed(1)});
  vec3 vel = vec3(wind.x, -(${fall}), wind.y);
  vec3 low = cameraPosition - box * 0.5;
  vec3 drift = vec3(sin(time * (0.7 + seed.w) + seed.x * 40.0), 0.0, cos(time * (0.6 + seed.w) + seed.z * 40.0)) * ${sway};
  vec3 p = low + mod(seed.xyz * box + vel * time + drift - low, box);
  vec3 toCam = cameraPosition - p;
  float d = length(toCam);
  float real = ${size};
  float r = max(real, d * pixel * 0.8);
  vec2 path = (viewMatrix * vec4(vel, 0.0)).xy;
  path = length(path) > 1e-3 ? normalize(path) : vec2(0.0, 1.0);
  vFade = smoothstep(0.4, 1.4, d) * (1.0 - smoothstep(${(RAIN_RADIUS * 0.7).toFixed(1)}, ${RAIN_RADIUS.toFixed(1)}, length(toCam.xz))) * min(1.0, real / r + 0.2);
  vUv2 = position.xy * 2.0;
  vec4 c = viewMatrix * vec4(p, 1.0);
  c.xy += (vec2(path.y, -path.x) * position.x + path * position.y * (${stretch})) * 2.0 * r;
  gl_Position = projectionMatrix * c;
  if (p.y < shelterAt(p.xz)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const SNOW_VERT = FALL_VERT("1.1 + 0.7 * seed.w", "0.6", "0.018 + 0.02 * seed.w", "1.0 + 0.5 * max(0.0, length(wind) - 2.0)");
const HAIL_VERT = FALL_VERT("15.0 + 4.0 * seed.w", "0.0", "0.016 + 0.016 * seed.w", "5.0");

const DOT_FRAG = /* glsl */ `
uniform vec3 white;
uniform float solid;
varying vec2 vUv2;
varying float vFade;
void main() {
  float a = solid * vFade * (1.0 - smoothstep(0.55, 1.0, length(vUv2)));
  if (a < 0.01) discard;
  gl_FragColor = vec4(white * (0.85 + 0.15 * vUv2.y), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// Hailstones bounce off the surface in one fading hop.
const BOUNCE_VERT = /* glsl */ `
attribute vec4 seed;
uniform float time;
uniform float pixel;
varying vec2 vUv2;
varying float vFade;
${SHELTER_GLSL}
float h1(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  float s = time / 0.42 + seed.z;
  float n = mod(floor(s), 4096.0), t = fract(s);
  float size2 = ${(SPLASH_RADIUS * 2).toFixed(1)};
  vec2 low = cameraPosition.xz - size2 * 0.5;
  vec2 at = vec2(h1(seed.x * 91.7 + n * 1.37), h1(seed.y * 57.3 + n * 2.11)) * size2;
  vec2 p = low + mod(at - low, size2);
  float a = h1(seed.w * 17.0 + n) * 6.2831853;
  vec2 q2 = p + vec2(cos(a), sin(a)) * 0.35 * t;
  float y = shelterAt(p);
  vec3 c = vec3(q2.x, y + 0.02 + (0.35 + 0.5 * seed.w) * 4.0 * t * (1.0 - t) * 0.5, q2.y);
  float r = max(0.022, distance(c, cameraPosition) * pixel * 0.8);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vFade = 1.0 - t * t;
  vUv2 = position.xy * 2.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(c + (right * position.x + up * position.y) * 2.0 * r, 1.0);
  if (y < -9000.0 || distance(p, cameraPosition.xz) > ${SPLASH_RADIUS.toFixed(1)}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

/** "ground" also reflects and puddles; "foliage" only darkens. */
export type WetKind = "ground" | "foliage";

const WET_PARS = /* glsl */ `
uniform float uWet;
uniform float uSheen;
uniform float uCover;
uniform vec3 uWetSky;
uniform vec3 uWetHorizon;
varying vec3 vWetP;
float wetHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wetNoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), f.x), mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`;

/** Lying snow, once the surface normal is known and before it is lit. */
const SNOW_GROUND = /* glsl */ `
float snowHere = 0.0;
if (uCover > 0.001) {
#ifdef SURFACED
  float facing = smoothstep(0.45, 0.8, surfGround.y);
#else
  float facing = smoothstep(0.45, 0.8, inverseTransformDirection(normal, viewMatrix).y);
#endif
  // Grain in two turned layers, so no grid shows; gone where it is finer than the pixels.
  vec2 turned = mat2(0.8, 0.6, -0.6, 0.8) * vWetP.xz;
  float fine = wetNoise(turned * 7.0) * 0.5 + wetNoise(mat2(0.28, 0.96, -0.96, 0.28) * turned * 17.0) * 0.5;
  fine = mix(fine, 0.5, smoothstep(0.04, 0.12, max(length(dFdx(turned)), length(dFdy(turned)))));
  float patchy = wetNoise(vWetP.xz * 0.35) * 0.45 + wetNoise(vWetP.xz * 1.9) * 0.25 + fine * 0.3;
  snowHere = facing * smoothstep(patchy - 0.18, patchy + 0.12, uCover * 1.25);
  // Soft drifts, long across the wind, and a little grain close by.
  float drift = wetNoise(vWetP.xz * vec2(0.16, 0.5)) * 0.6 + wetNoise(vWetP.xz * vec2(0.9, 2.6)) * 0.4;
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.55, 0.63, 0.76), vec3(0.78, 0.82, 0.87), smoothstep(0.2, 0.75, drift)) * (0.95 + 0.07 * fine), snowHere);
#ifdef SURFACED
  // Snow fills the relief under it.
  normal = normalize(mix(normal, (viewMatrix * vec4(surfGround, 0.0)).xyz, 0.85 * snowHere));
  surfOpen = mix(surfOpen, 1.0, snowHere);
#endif
}`;
const SNOW_FOLIAGE = /* glsl */ `
if (uCover > 0.001) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.74, 0.79, 0.86), 0.9 * uCover * smoothstep(0.1, 0.7, inverseTransformDirection(normal, viewMatrix).y));`;

const WET_SHEEN = /* glsl */ `
if (uWet > 0.001 && uSheen > 0.5) {
  // Puddles and sheen lie on the ground's shape, not on its grain.
#ifdef SURFACED
  vec3 wetN = normalize(mix(surfGround, inverseTransformDirection(normal, viewMatrix), 0.35 * (1.0 - uWet)));
#else
  vec3 wetN = inverseTransformDirection(normal, viewMatrix);
#endif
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
  float f = mix(0.02 + 0.16 * graze, 0.12 + 0.6 * graze, puddle) * up * uWet * (1.0 - snowHere);
  outgoingLight = mix(outgoingLight, wetS, f);
}`;

/** The uniforms every wet material of one world shares. */
export interface WetUniforms {
  uWet: { value: number };
  uSheen: { value: number };
  /** Lying snow, 0 to 1. */
  uCover: { value: number };
  uWetSky: { value: any };
  uWetHorizon: { value: any };
}

/** The scene's one set of wet uniforms: weather that stops and starts again speaks to the same materials. */
export function wetUniforms(T: Three, scene: any): WetUniforms {
  return (scene.userData.originWet ??= { uWet: { value: 0 }, uSheen: { value: 0 }, uCover: { value: 0 }, uWetSky: { value: new T.Color() }, uWetHorizon: { value: new T.Color() } });
}

/** Add the wet look to a lit material, keeping its own hook (it runs first). */
export function makeWet(material: any, u: WetUniforms, kind: WetKind): void {
  // Once is enough: a hook cannot be taken out from under others, so it stays and follows the scene's one set of uniforms.
  if (material.userData.originWet === u) return;
  material.userData.originWet = u;
  const own = Object.prototype.hasOwnProperty.call(material, "onBeforeCompile") ? material.onBeforeCompile : null;
  const ownKey = Object.prototype.hasOwnProperty.call(material, "customProgramCacheKey") ? material.customProgramCacheKey : null;
  material.onBeforeCompile = function (shader: any, renderer: any) {
    if (own) own.call(this, shader, renderer);
    if (kind === "foliage") {
      shader.uniforms.uWet = u.uWet;
      shader.uniforms.uCover = u.uCover;
      shader.fragmentShader = "uniform float uWet;\nuniform float uCover;\n" + shader.fragmentShader
        .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.22 * uWet;")
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${SNOW_FOLIAGE}`);
      return;
    }
    Object.assign(shader.uniforms, u);
    shader.vertexShader = "varying vec3 vWetP;\n" + shader.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\nvWetP = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${WET_PARS}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.38 * uWet;")
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${SNOW_GROUND}`)
      // A physically based ground is smoother wet, and under snow as rough as snow.
      .replace("#include <lights_physical_fragment>", "roughnessFactor = mix(mix(roughnessFactor, 0.32, 0.75 * uWet), 0.7, snowHere);\n#include <lights_physical_fragment>")
      .replace("#include <opaque_fragment>", `${WET_SHEEN}\n#include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => `${ownKey ? ownKey.call(material) : own ? String(own) : ""}|wet-${kind}`;
  material.needsUpdate = true;
}

/** Make every lit material under `root` that `kind` names able to get wet. Returns them. */
export function wetAll(root: any, u: WetUniforms, kind: (object: any) => WetKind | null): Set<any> {
  const seen = new Set<any>();
  root.traverse((o: any) => {
    if (!o.isMesh || seen.has(o.material)) return;
    const k = kind(o);
    if (!k || !(o.material?.isMeshLambertMaterial || o.material?.isMeshStandardMaterial)) return;
    seen.add(o.material);
    makeWet(o.material, u, k);
  });
  return seen;
}

export interface WeatherViewOptions {
  /** Top of the ground or water at a place: where rain, snow and hail land. */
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
  readonly stats = { drops: 0, splashes: 0, flakes: 0, stones: 0, bounces: 0, shelterFilled: 0, wetMaterials: 0 };
  level: WeatherLevel | null = null;
  private b: ThreeBackend;
  private T: Three;
  private world: ThreeWorld;
  private u: Record<string, { value: any }>;
  private rain: any;
  private splash: any;
  private snow: any;
  private hail: any;
  private bounce: any;
  private lines: any = null;
  private points: any = null;
  private texture: any;
  private warming = false;
  private checking = 3;
  private fogClear: { near: number; far: number };

  constructor(b: ThreeBackend, world: ThreeWorld, options: WeatherViewOptions) {
    const T = b.THREE;
    this.b = b;
    this.T = T;
    this.world = world;
    this.fogClear = { near: fogOf(world)?.near ?? 0, far: fogOf(world)?.far ?? Infinity };
    this.shelter = new ShelterMap(options.surface);
    this.texture = new T.DataTexture(this.shelter.data, this.shelter.size, this.shelter.size, T.RedFormat, T.FloatType);
    this.texture.minFilter = this.texture.magFilter = T.NearestFilter;
    this.texture.needsUpdate = true;
    this.wet = wetUniforms(T, world.scene);
    this.u = {
      time: { value: 0 }, wind: { value: new T.Vector2() }, pixel: { value: 0.001 }, color: { value: new T.Color("#c8d4e0") }, opacity: { value: 0 }, white: { value: new T.Color() }, solid: { value: 0 },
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
    this.snow = make(SNOW_VERT, DOT_FRAG, "snow", 3);
    this.hail = make(HAIL_VERT, DOT_FRAG, "hail", 4);
    this.bounce = make(BOUNCE_VERT, DOT_FRAG, "hail bouncing", 5);
    this.group.add(this.rain, this.splash, this.snow, this.hail, this.bounce);
    rootOf(world).add(this.group);
    if (b.backend === "webgpu") this.fail("Rain and wet surfaces use GLSL shaders, which the WebGPU renderer does not run; rain is drawn as plain lines.");
    else if (options.wet) {
      this.kind = options.wet;
      this.adopt(world.scene);
    }
  }
  private kind: WeatherViewOptions["wet"];
  private seen = new Set<any>();

  /** Let what stands in `root` get wet too: ground that was built after the weather began. */
  adopt(root: any): void {
    if (this.mode === "shaded" && this.kind) for (const m of wetAll(root, this.wet, this.kind)) this.seen.add(m);
    this.stats.wetMaterials = this.seen.size;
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
    for (const m of [this.rain, this.splash, this.snow, this.hail, this.bounce]) m.visible = false;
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
    this.points = new T.Points(g, new T.PointsMaterial({ color: "#f2f6fa", size: 0.05, transparent: true, opacity: 0.8, depthWrite: false, fog: false }));
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.userData.overlay = true;
    this.group.add(this.lines, this.points);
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
    const fog = fogOf(this.world);
    if (fog) {
      // The world's own fog distance is the clear-weather one.
      const k = this.fogClear;
      fog.near = look.fogNear;
      fog.far = Math.min(k.far, look.fogFar);
    }
    // Lightning lifts the sky's light for a moment, on top of the sky just applied.
    this.world.hemiLight.intensity = sky.hemi.intensity * (1 + 0.7 * w.flash);
    this.wet.uWet.value = w.wet;
    this.wet.uCover.value = w.cover;
    this.wet.uWetSky.value.set(sky.sky.mid);
    this.wet.uWetHorizon.value.set(sky.sky.horizon);

    if (w.flood > 0.01) this.stale = this.shelter.data.length;
    const p = camera.position;
    const amount = (v: number, full: number) => (v > 0.01 && !under ? Math.round(full * v) : 0);
    const st = this.stats;
    if (this.mode === "plain") {
      const most = Math.min(1200, level.drops);
      st.drops = amount(w.rain, most);
      st.flakes = amount(w.snow, most);
      st.stones = amount(w.hail, most);
      const dots = Math.max(st.flakes, st.stones);
      this.lines.visible = st.drops > 0;
      this.points.visible = dots > 0;
      const speed = (v: number) => p.y - RAIN_HEIGHT * 1.5 + (RAIN_HEIGHT - ((time * v) % RAIN_HEIGHT));
      this.lines.position.set(p.x, speed(13), p.z);
      this.points.position.set(p.x, speed(st.stones > 0 ? 16 : 1.5), p.z);
      // One shared geometry, so one draw range: the larger of the two.
      this.lines.geometry.setDrawRange(0, Math.max(st.drops, dots) * 4);
      return;
    }
    let any = 0, falling = false;
    const floor = this.warming ? 1 : 0;
    for (const [key, mesh, n] of [
      ["drops", this.rain, amount(w.rain, level.drops)], ["splashes", this.splash, amount(w.rain, level.splashes)],
      ["flakes", this.snow, amount(w.snow, level.flakes)], ["stones", this.hail, amount(w.hail, level.stones)], ["bounces", this.bounce, amount(w.hail, level.bounces)],
    ] as const) {
      const count = Math.max(floor, n);
      mesh.geometry.instanceCount = st[key] = count;
      mesh.visible = count > 0;
      any += count;
      falling ||= n > 0;
    }
    if (any === 0) return;
    if (falling) {
      const filled = this.shelter.update(p.x, p.z);
      // Rising or draining floods move the surface: measure the whole map again, a little a frame.
      const stale = this.stale > 0;
      if (stale) this.shelter.refresh(64);
      this.stale -= 64;
      if (filled || stale || this.shelter.waiting) this.texture.needsUpdate = true;
      st.shelterFilled += filled;
    }
    this.u.time!.value = time;
    this.u.wind!.value.set(w.wind[0], w.wind[1]);
    this.u.opacity!.value = st.drops > floor ? look.rainOpacity : 0;
    this.u.solid!.value = st.flakes + st.stones > 2 * floor ? 0.9 : 0;
    // Flakes and stones are white things in the sky's light.
    this.u.white!.value.set(sky.sky.horizon).lerp(this.white ??= new this.T.Color("#ffffff"), 0.6);
    // Streaks catch the sky's light: a little brighter than the fog behind them.
    this.u.color!.value.set(sky.sky.horizon).lerp(this.white ??= new this.T.Color("#ffffff"), 0.25 + 0.5 * w.flash);
    this.u.pixel!.value = (2 * Math.tan(((camera.fov ?? 60) * Math.PI) / 360)) / Math.max(1, viewHeight);
  }
  private white: any = null;
  /** Shelter cells still to be measured again after a flood moved. */
  private stale = 0;

  private check(): void {
    const props = this.b.renderer?.properties;
    if (!props) return;
    for (const { material: m } of [this.rain, this.splash, this.snow, this.hail, this.bounce]) {
      const d = props.get(m)?.currentProgram?.diagnostics;
      if (d && d.runnable === false) {
        const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
        this.fail(`A weather shader did not compile${log ? `: ${log}` : ""}; rain is drawn as plain lines.`);
        return;
      }
    }
  }

  dispose(): void {
    this.wet.uWet.value = this.wet.uCover.value = 0;
    this.group.parent?.remove(this.group);
    for (const o of this.group.children) {
      o.geometry.dispose();
      o.material.dispose();
    }
    this.texture.dispose();
  }
}
