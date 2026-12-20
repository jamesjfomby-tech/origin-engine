/**
 * The sky a player looks at (slice 60), on three.js: clouds lit by the sun, stars, the moon, a
 * rainbow when the sun comes out on wet air, the glow around a low sun, and fireflies over the
 * grass on warm nights. Colours come from the SkyState (hour, region, weather), so this only
 * draws; it decides nothing. three is reached through the backend, never imported.
 *
 *  - One dome, one shader, no textures. The level changes how many octaves the clouds have.
 *  - The horizon of the dome is the colour of the haze, also towards a low sun, so land that
 *    fades into the distance meets the sky without an edge.
 *  - WebGPU, or a shader that does not compile, gets the painted dome of applySky().
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import type { SkyLevel } from "./visual.ts";
import { rootOf } from "./three.ts";
import { applySky } from "./look.ts";

type Three = any;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
#include <common>
uniform vec3 top, mid, horizon, glow, lit, shade, sun, moon;
uniform vec2 drift;
/** cloud cover, stars, rainbow, how much of the sky is there (0 in a cave) */
uniform vec4 sky;
uniform float time, flash, glowing, phase;
varying vec3 vDir;
float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float h3(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3. - 2. * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
float puffs(vec2 p) {
  float v = 0., a = .5;
  for (int i = 0; i < OCTAVES; i++) { v += a * vn(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= .5; }
  return v / (1. - a * 2.);
}
vec3 band(float t) { // red outside, violet inside
  return clamp(vec3(1. - abs(t - .95) * 2.6, 1. - abs(t - .55) * 2.8, 1. - abs(t - .2) * 2.9), 0., 1.);
}
void main() {
  vec3 d = normalize(vDir);
  float s = dot(d, sun);
  vec3 c = d.y > .08 ? mix(mid, top, clamp((d.y - .08) / .5, 0., 1.)) : mix(horizon, mid, clamp((d.y + .02) / .1, 0., 1.));
  // A low sun warms the air around it, most along the horizon.
  float toward = max(dot(normalize(d.xz + 1e-5), normalize(sun.xz + 1e-5)), 0.);
  c = mix(c, glow, glowing * pow(toward, 5.) * exp(-max(d.y, 0.) * 7.) * .75);
  c += glow * glowing * pow(max(s, 0.), 60.) * .5 * sky.w;
#ifdef STARS
  if (sky.y > .01 && d.y > 0.) {
    vec3 q = d * 85., i = floor(q); float h = h3(i);
    if (h > .93) {
      vec3 at = i + .25 + .5 * vec3(h3(i + 3.1), h3(i + 7.7), h3(i + 5.3));
      float r = length(q - at), big = (h - .93) * 14.;
      c += vec3(.85 + .15 * h3(i + 1.), .9, 1.) * smoothstep(.16 + .12 * big, 0., r) * (.35 + .9 * big) * (.75 + .25 * sin(time * (1. + 3. * h3(i + 9.)) + h * 900.)) * sky.y * smoothstep(0., .2, d.y);
    }
  }
#endif
  if (moon.y > -.1 && sky.w > .01) {
    float m = dot(d, moon);
    c += vec3(.35, .42, .6) * pow(max(m, 0.), 180.) * .35 * (.2 + .8 * (.5 - .5 * cos(6.2832 * phase))) * glowing2() * smoothstep(-.04, .06, moon.y);
    float low = 1. - smoothstep(.05, .5, moon.y);
    if (m > .9985) {
      vec3 side = normalize(cross(moon, vec3(0., 1., 0.))), up = cross(side, moon);
      vec2 p = vec2(dot(d, side), dot(d, up)) / (.036 * (1. + .4 * low)); float r2 = dot(p, p);
      if (r2 < 1.) {
        vec3 n = vec3(p, sqrt(1. - r2));
        // The lit side faces the sun, wherever it stands, so the tips of a crescent point away from it.
        vec2 to = vec2(dot(sun, side), dot(sun, up)); to /= max(length(to), 1e-3);
        float day = smoothstep(-.06, .12, dot(n, vec3(to * abs(sin(6.2832 * phase)), -cos(6.2832 * phase))));
        float pits = smoothstep(.62, .8, vn(p * 6. + 9.)) * .16;
        float sea = smoothstep(.45, .7, vn(p * 2.3 + 4.));
        c = mix(c, mix(vec3(.95, .95, .88), vec3(1., .78, .5), low * .7) * (1. - .22 * sea + pits), (.045 + .955 * day) * smoothstep(-.03, .02, moon.y) * smoothstep(1., .9, r2) * moonlight());
      }
    }
  }
  float disc = smoothstep(.99895, .99925, s) * step(-.04, sun.y) * sky.w;
  c = mix(c, vec3(1., .965, .88) * 1.5, disc);
  if (sky.z > .01 && d.y > -.02) {
    float a = degrees(acos(clamp(-s, -1., 1.)));
    vec3 bow = band((a - 40.2) / 2.2) * .5 + band(1. - (a - 50.2) / 3.2) * .16;
    c += bow * sky.z * smoothstep(-.02, .08, d.y) + (a < 40.2 ? sky.z * .035 : 0.);
  }
#if OCTAVES > 0
  if (d.y > .012 && sky.w > .01) {
    vec2 p = d.xz / (d.y + .17) * 1.25 + drift;
    float n = puffs(p), from = mix(.66, .16, sky.x), a = smoothstep(from, from + .2, n) * smoothstep(.012, .16, d.y);
    if (a > .003) {
      float thick = smoothstep(from, from + .42, n);
#ifdef LIT_CLOUDS
      float l = clamp((n - puffs(p + normalize(sun.xz + 1e-4) * .2)) * 2.6 + .62, 0., 1.);
#else
      float l = .75 - .5 * thick;
#endif
      vec3 k = mix(shade, lit, l * (1. - .4 * thick));
      k += glow * glowing * pow(max(s, 0.), 10.) * (1. - thick) * .8;
      k += flash * vec3(.75, .8, 1.) * (.3 + .7 * vn(p * .7 + 11.));
      c = mix(c, k, a * mix(.86, 1., sky.x) * sky.w);
    }
  }
#endif
  gl_FragColor = vec4(c, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`.replace("glowing2()", "(1. - smoothstep(-.12, .02, sun.y))").replace("moonlight()", "(1. - .75 * smoothstep(-.1, .12, sun.y)) * sky.w");

const FLY_VERT = /* glsl */ `
attribute vec4 seed;
attribute vec3 home;
uniform float time;
varying vec2 vQ;
varying float vA;
void main() {
  float t = time * (.25 + .2 * seed.x) + seed.y * 40.;
  vec3 p = home + vec3(sin(t) * 1.6 + sin(t * 2.3 + seed.z * 6.) * .6, sin(t * 1.7 + seed.w * 6.) * .35, cos(t * 1.1 + seed.x * 6.) * 1.5);
  float blink = sin(time * (.9 + seed.z) + seed.w * 6.2832);
  vA = smoothstep(.1, .8, blink);
  vec4 v = viewMatrix * vec4(p, 1.);
  vA *= smoothstep(34., 22., -v.z) * smoothstep(.6, 1.6, -v.z);
  vQ = position.xy * 2.;
  v.xy += position.xy * max(.11, -v.z * .006);
  gl_Position = projectionMatrix * v;
}`;
const FLY_FRAG = /* glsl */ `
uniform float amount;
varying vec2 vQ;
varying float vA;
void main() {
  float r = length(vQ), a = (smoothstep(.34, .1, r) + .35 * pow(max(1. - r, 0.), 2.)) * vA * amount;
  if (a < .01) discard;
  gl_FragColor = vec4(vec3(1.2, 1.15, .35) * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export interface SkyFrame {
  time: number;
  /** Wind, m/s, which carries the clouds. */
  wind?: readonly [number, number];
  /** Rain in the air now, and how wet the place still is. */
  rain?: number;
  wet?: number;
  flash?: number;
  /** 1 deep in a cave: there is no sky. */
  cave?: number;
  /** 0 new moon, 0.5 full, 1 new again. */
  moon?: number;
  /** Fireflies, 0 to 1. */
  flies?: number;
}

export class SkyView {
  mode: "shaded" | "plain";
  reason = "";
  readonly dome: any;
  /** Fireflies, in the world rather than on the dome. Null where the shader does not run. */
  readonly flies: any = null;
  readonly stats = { rainbow: 0, stars: 0, flies: 0 };
  level: SkyLevel | null = null;
  private b: ThreeBackend;
  private T: Three;
  private u: Record<string, { value: any }> = {};
  private materials = new Map<string, any>();
  private plain: any;
  private checking = 3;
  private drift = [0, 0];
  private last = -1;
  private cells: string[] = [];

  constructor(b: ThreeBackend, world: ThreeWorld, o: { radius: number; disc?: string; flies?: number }) {
    const T = (this.T = b.THREE);
    this.b = b;
    this.dome = b.skyDome({ top: "#3d6fb6", mid: "#86acd8", horizon: "#d6e4ee", radius: o.radius, disc: o.disc ?? "#fff6e0" });
    this.dome.name = "sky dome";
    this.plain = this.dome.material;
    rootOf(world).add(this.dome);
    this.mode = b.backend === "webgl2" ? "shaded" : "plain";
    if (this.mode === "plain") {
      this.reason = "WebGPU: the sky's shader is GLSL for WebGL 2; a painted sky without clouds is drawn.";
      return;
    }
    const color = () => ({ value: new T.Color() }), dir = () => ({ value: new T.Vector3(0, 1, 0) });
    this.u = {
      top: color(), mid: color(), horizon: color(), glow: color(), lit: color(), shade: color(), sun: dir(), moon: dir(), drift: { value: new T.Vector2() },
      sky: { value: new T.Vector4(0, 0, 0, 1) }, time: { value: 0 }, flash: { value: 0 }, glowing: { value: 0 }, phase: { value: 0.5 },
    };
    const n = o.flies ?? 90;
    if (!n) return;
    const g = new T.InstancedBufferGeometry(), seed = new Float32Array(n * 4);
    g.setAttribute("position", new T.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    for (let i = 0; i < seed.length; i++) seed[i] = hash(i, 77, 5);
    g.setAttribute("seed", new T.InstancedBufferAttribute(seed, 4));
    g.setAttribute("home", new T.InstancedBufferAttribute(new Float32Array(n * 3).fill(-1e4), 3));
    g.instanceCount = n;
    this.flies = new T.Mesh(g, new T.ShaderMaterial({ vertexShader: FLY_VERT, fragmentShader: FLY_FRAG, uniforms: { time: this.u.time, amount: { value: 0 } }, transparent: true, depthWrite: false, blending: T.AdditiveBlending, fog: false }));
    Object.assign(this.flies, { name: "fireflies", frustumCulled: false, visible: false, renderOrder: 9 });
    this.flies.userData.overlay = true;
    rootOf(world).add(this.flies);
  }

  setLevel(level: SkyLevel): void {
    this.level = level;
    if (this.mode === "plain") return;
    const key = `${level.octaves}:${level.lit}:${level.stars}`;
    let m = this.materials.get(key);
    if (!m) {
      const defines: Record<string, number> = { OCTAVES: level.octaves };
      if (level.lit) defines.LIT_CLOUDS = 1;
      if (level.stars) defines.STARS = 1;
      m = new this.T.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.u, defines, side: this.T.BackSide, depthWrite: false, fog: false });
      this.materials.set(key, m);
    }
    this.dome.material = m;
    for (const c of this.dome.children) c.visible = false; // the painted sky's disc
    this.checking = 3;
  }

  /** Once a frame, with the sky as the weather and the place have made it. */
  update(s: SkyState, f: SkyFrame): void {
    if (this.mode === "shaded" && this.checking > 0 && !--this.checking) this.check();
    if (this.mode === "plain") {
      if (this.n++ % 6 === 0) applySky(this.b, { sky: this.dome, scene: { background: null }, sunLight: this.spare().sun, hemiLight: this.spare().hemi, base: {} } as unknown as ThreeWorld, s);
      return;
    }
    const u = this.u, e = s.elevation, cloud = s.cloud ?? 0, open = 1 - (f.cave ?? 0), dt = this.last < 0 ? 0 : Math.min(0.1, Math.max(0, f.time - this.last));
    this.last = f.time;
    // Clouds travel with the wind, however it turns: their place is summed, not computed from the clock.
    const wind = f.wind ?? [1.2, 0.5];
    this.drift[0]! -= wind[0] * dt * 0.004;
    this.drift[1]! -= wind[1] * dt * 0.004;
    u.drift!.value.set(this.drift[0]! % 4096, this.drift[1]! % 4096);
    u.top!.value.set(s.sky.top); u.mid!.value.set(s.sky.mid); u.horizon!.value.set(s.fog);
    const low = smooth(26, 6, e) * smooth(-9, -1, e);
    u.glow!.value.set(s.key.color);
    u.glowing!.value = (0.14 + 0.86 * low) * smooth(-10, -2, e) * (1 - 0.85 * cloud) * open;
    const day = smooth(-8, 12, e);
    u.lit!.value.set(s.key.color).lerp(this.white ??= new this.T.Color(1, 1, 1), 0.35).multiplyScalar((0.1 + 0.9 * day) * (1 - 0.45 * cloud));
    u.shade!.value.set(s.sky.mid).lerp(u.horizon!.value, 0.4).multiplyScalar(0.82 - 0.22 * cloud);
    const d = s.sunDirection;
    u.sun!.value.set(d[0], d[1], d[2]);
    if (s.moon) u.moon!.value.set(s.moon.direction[0], s.moon.direction[1], s.moon.direction[2]);
    else u.moon!.value.set(-d[0], Math.max(0.36, -d[1]), -d[2]).normalize();
    // A bright moon outshines the faint stars.
    const stars = (1 - 0.55 * (s.moon?.light ?? 0)) * smooth(-2, -11, e) * (1 - cloud) * open;
    // The sun behind you on air that is still wet: the bow stands opposite it, and only while the sun is low enough.
    const bow = Math.min(1, (f.rain ?? 0) * 2 + 0.7 * (f.wet ?? 0)) * smooth(0.75, 0.3, cloud) * smooth(2, 8, e) * smooth(44, 34, e) * open * 0.34 * smooth(0.05, 0.25, f.wet ?? 0);
    u.sky!.value.set(0.22 + 0.78 * cloud, stars, bow, open);
    u.time!.value = f.time % 3600;
    u.flash!.value = f.flash ?? 0;
    u.phase!.value = s.moon?.phase ?? f.moon ?? 0.5;
    this.stats.stars = +stars.toFixed(2);
    this.stats.rainbow = +bow.toFixed(2);
    if (this.flies) {
      const a = this.level?.flies ? (f.flies ?? 0) * open : 0;
      this.flies.material.uniforms.amount.value = a;
      this.flies.visible = a > 0.01;
      this.stats.flies = this.flies.visible ? this.flies.geometry.instanceCount : 0;
    }
  }
  private n = 0;
  private white: any = null;
  private lights: any = null;
  private spare() { return (this.lights ??= { sun: new this.T.DirectionalLight(), hemi: new this.T.HemisphereLight() }); }

  /**
   * Keep the fireflies over the grass around the traveler. Each belongs to a place in the world,
   * so they do not follow; those left behind take a new place ahead, a few a frame, out of sight.
   */
  placeFlies(x: number, z: number, height: (x: number, z: number) => number, grows: (x: number, z: number) => number): void {
    if (!this.flies?.visible) return;
    const home = this.flies.geometry.attributes.home, n = home.count, side = 60;
    let moved = 0;
    for (let i = 0; i < n && moved < 8; i++) {
      const ox = hash(i, 1, 9) * side, oz = hash(i, 2, 9) * side;
      const cx = Math.floor((x - ox) / side + 0.5), cz = Math.floor((z - oz) / side + 0.5), key = `${cx},${cz}`;
      if (this.cells[i] === key) continue;
      this.cells[i] = key;
      const px = cx * side + ox + (hash(i, cx, cz) - 0.5) * 10, pz = cz * side + oz + (hash(i, cz, cx) - 0.5) * 10;
      home.setXYZ(i, px, grows(px, pz) > 0.3 ? height(px, pz) + 0.5 + 1.4 * hash(i, 3, 9) : -1e4, pz);
      moved++;
    }
    if (moved) home.needsUpdate = true;
  }

  private check(): void {
    const d = this.b.renderer?.properties?.get?.(this.dome.material)?.currentProgram?.diagnostics;
    if (!d || d.runnable !== false) return;
    const log = (d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
    this.mode = "plain";
    this.reason = `The sky's shader did not compile${log ? `: ${log}` : ""}; a painted sky without clouds is drawn.`;
    this.dome.material = this.plain;
    if (this.flies) this.flies.visible = false;
  }

  dispose(): void {
    this.dome.parent?.remove(this.dome);
    this.dome.traverse((o: any) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.plain.dispose();
    for (const m of this.materials.values()) m.dispose();
    if (this.flies) {
      this.flies.parent?.remove(this.flies);
      this.flies.geometry.dispose();
      this.flies.material.dispose();
    }
  }
}

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1440671);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
