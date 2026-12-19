/**
 * Water with waves for height maps (slice 62), on three.js: the sea, and the lakes, rivers and
 * pools a game names. The waves are those of packages/water/src/waves.ts, so waterHeight() and
 * the picture agree. three is reached through the backend, never imported.
 *
 *  - The sea is one mesh of rings around the camera, finest at the player's feet and reaching the
 *    haze. Waves too short for the rings out there fade from the shape and stay in the shading.
 *  - A field of the shore around the player (a texture of depth, distance and direction) turns the
 *    waves to the land, breaks them into foam and runs them up the sand. A worker builds it; while
 *    it is away, or with no worker left, the page builds it a little a frame and the old one stays.
 *  - Lakes, pools and rivers are meshes of their own, built when the player comes near.
 *  - The level changes the number of waves and what is shaded, never where water is.
 *  - WebGPU, or a shader that does not compile, gets flat see-through water, with the reason.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf } from "./three.ts";
import type { WaveLevel } from "./visual.ts";
import {
  LEAN, SURF, ShoreBuilder, WAVES, alongRiver, alongShore, bodyBounds, breaker, insideOutline, nearestShore, overDepth, runUp, shapeBody, shoreAt, surfHeight, waveRise, waveTable,
  type BodyShape, type SeaState, type ShoreField, type WaterBodyInput,
} from "../../water/src/waves.ts";

type Three = any;
const N = WAVES.length;

/** The surf in the shader's words: surfHeight() of packages/water, kept beside it by a test on the picture. */
const SHARED = /* glsl */ `
#define TAU 6.2831853
uniform vec4 wK[${N}];
uniform float wPhase[${N}];
uniform float wScale, beat, surge, rise;
uniform sampler2D tShore;
uniform vec4 shore; // x0, z0, 1 / extent, 1 while there is a field
float along(vec2 p) { return 1.6 * sin(p.x * .021 + p.y * .013) + 1.1 * sin(p.y * .034 - p.x * .009); }
/** depth, distance to the shore, way to land; deep water where the field ends */
vec4 shoreHere(vec2 p) {
  vec2 q = (p - shore.xy) * shore.z;
  float edge = min(min(q.x, q.y), min(1. - q.x, 1. - q.y));
  if (shore.w < .5 || edge <= 0.) return vec4(60., 900., 0., 0.);
  return mix(vec4(60., 900., 0., 0.), texture2D(tShore, q), smoothstep(0., .06, edge));
}
float crestAt(float d, float th) { return pow(.5 + .5 * sin(TAU * d / ${SURF.length.toFixed(1)} + th), 3.); }
float surfEnv(float d) { return smoothstep(${SURF.from.toFixed(1)}, ${SURF.full.toFixed(1)}, d) * smoothstep(.5, 9., d); }
float surfRise(float d, float th) { return surge * crestAt(d, th) * surfEnv(d) + rise * smoothstep(16., 0., d) * (.5 + .5 * sin(th + 1.45)); }
`;

const VERT = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
${SHARED}
#ifndef SEA
attribute float depth;
attribute vec2 flow;
#endif
varying vec3 vW;
varying vec2 vP;
varying float vDepth, vRise;
varying vec2 vFlow;
void main() {
  vec3 p = (modelMatrix * vec4(position, 1.)).xyz;
  vec2 at = p.xz;
  vRise = 0.;
#ifdef SEA
  vec4 s = shoreHere(at);
  vDepth = s.x;
  vFlow = s.zw;
  float hold = smoothstep(0., 7., s.x);
#else
  vDepth = depth;
  vFlow = flow;
  float hold = smoothstep(0., 2., depth);
#endif
#if WAVES > 0
  float away = length(at - cameraPosition.xz);
  for (int i = FROM; i < FROM + WAVES; i++) {
    if (i >= ${N}) break;
    vec4 w = wK[i];
    float ph = dot(w.xy, at) - wPhase[i], reach = TAU / w.w;
    float a = w.z * wScale * hold * (1. - smoothstep(3. * reach, 6.5 * reach, away));
    vRise += a * sin(ph);
    p.xz += ${LEAN.toFixed(2)} * a * w.xy / w.w * cos(ph);
  }
#ifdef SEA
  vRise += surfRise(s.y, beat + along(at));
#endif
#endif
  p.y += vRise;
  vP = at;
  vW = p;
  vec4 mvPosition = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
${SHARED}
uniform vec3 shallow, deep, skyTop, skyHorizon, sunDir, sunColor, light;
uniform float time, state, clear;
varying vec3 vW;
varying vec2 vP;
varying float vDepth, vRise;
varying vec2 vFlow;
float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3. - 2. * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
vec2 ripple(vec2 p) { float e = .35, a = vn(p); return vec2(a - vn(p + vec2(e, 0.)), a - vn(p + vec2(0., e))) / e; }
void main() {
#ifdef PROBE
  gl_FragColor = vec4(vW, 1.); return;
#endif
  vec3 eye = cameraPosition - vW;
  float away = length(eye);
  vec3 V = eye / away;
  vec2 g = vec2(0.);
  float depthHere = vDepth + vRise, foam = 0.;
#ifdef SEA
  vec4 s = shoreHere(vP);
  depthHere = s.x + vRise;
  float hold = smoothstep(0., 7., s.x), th = beat + along(vP);
#else
  float hold = smoothstep(0., 2., vDepth);
#endif
#if WAVES > 0
  for (int i = FROM; i < FROM + WAVES; i++) {
    if (i >= ${N}) break;
    vec4 w = wK[i];
    float reach = TAU / w.w;
    g += w.xy * w.z * wScale * hold * cos(dot(w.xy, vP) - wPhase[i]) * (1. - smoothstep(9. * reach, 26. * reach, away));
  }
#endif
#ifdef SEA
  #if WAVES > 0
  float e = .6, d = s.y;
  if (d < ${SURF.from.toFixed(1)}) g += -s.zw * (surfRise(d + e, th) - surfRise(d - e, th)) / (2. * e);
  #endif
#endif
#ifdef FINE
  float near = 1. - smoothstep(25., 160., away);
  #ifdef FLOWS
  // Two copies of the ripples run downstream and take turns, so they never stretch.
  float t1 = fract(time * .45), t2 = fract(time * .45 + .5);
  vec2 r = mix(ripple(vP * 1.6 - vFlow * t1 * 3.6), ripple(vP * 1.6 + 13.7 - vFlow * t2 * 3.6), abs(t1 * 2. - 1.));
  g += r * .16 * near * min(1.6, .4 + length(vFlow));
  #else
  g += (ripple(vP * .9 + vec2(time * .5, time * .31)) * .5 + ripple(vP * 2.3 - vec2(time * .42, -time * .6)) * .28) * near * (.1 + .2 * state) * (.4 + .6 * hold);
  #endif
#endif
  vec3 n = normalize(vec3(-g.x, 1., -g.y));
  float fres = .02 + .98 * pow(1. - max(dot(n, V), 0.), 5.);
  vec3 R = reflect(-V, n);
  R.y = abs(R.y);
  vec3 sky = mix(skyHorizon, skyTop, clamp(R.y * 1.8, 0., 1.));
#ifdef FINE
  float glint = pow(max(dot(R, sunDir), 0.), 340.) * 9. + pow(max(dot(R, sunDir), 0.), 40.) * .35;
#else
  float glint = pow(max(dot(R, sunDir), 0.), 90.) * 1.2;
#endif
  float murk = 1. - exp(-max(depthHere, 0.) * clear);
  vec3 body = mix(shallow, deep, murk) * light;
  // Light through the thin top of a wave.
  body += shallow * light * clamp(vRise * .35, 0., .5) * (1. - murk * .4);
#ifdef FOAM
  #ifdef SEA
  float spots = vn(vP * .8 + time * .12) * .6 + vn(vP * 2.9 - time * .2) * .4, crest = crestAt(d, th), behind = crestAt(d - 2.2, th);
  float broken = surfEnv(d) * smoothstep(30., 12., d);
  foam = broken * (smoothstep(.62, .95, crest + .25 * spots - .1) + .55 * smoothstep(.3, .9, behind) * smoothstep(.42, .7, spots));
  // The lace the last wave leaves on the sand, and the edge of the water itself.
  foam += smoothstep(13., 1., d) * smoothstep(.46, .66, spots) * .6 + smoothstep(.34, .06, depthHere) * (.4 + .6 * spots);
  foam += smoothstep(.45, .95, vRise / max(.35, wScale * 1.15)) * hold * smoothstep(.35, .9, state) * smoothstep(.5, .75, spots) * .8;
  #else
  float spots = vn(vP * 1.7 - vFlow * time * .8);
  foam = smoothstep(.3, .04, depthHere) * smoothstep(.35, .8, spots) * (.25 + .5 * min(1., length(vFlow)));
  #endif
  foam = clamp(foam, 0., 1.);
#endif
  vec3 c = mix(body, sky, fres * (1. - .7 * foam)) + sunColor * glint * (1. - foam);
  c = mix(c, vec3(.93, .96, .97) * light * 1.25, foam * .92);
  float a = mix(mix(.28, .96, murk), 1., max(fres, foam)) * smoothstep(0., .1, depthHere);
  gl_FragColor = vec4(c, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/** What the ground is given so that sand stays dark where waves have been. */
const SAND_PARS = /* glsl */ `
uniform sampler2D tShore;
uniform vec4 shore;
uniform vec3 swash; // the sea's level, how high waves run, 1 while there is a sea
varying vec3 vSand;
float wetSand() {
  vec2 q = (vSand.xz - shore.xy) * shore.z;
  if (shore.w * swash.z < .5 || min(min(q.x, q.y), min(1. - q.x, 1. - q.y)) <= .01) return 0.;
  float d = texture2D(tShore, q).y;
  return smoothstep(-30., -14., d) * smoothstep(swash.x + swash.y + .5, swash.x + swash.y * .35, vSand.y);
}`;

export interface WavesOptions {
  bodies: readonly WaterBodyInput[];
  /** The game's ground. */
  height: (x: number, z: number) => number;
  /** Builds the shore field off the page (GenerationPool.shoreBuilder). */
  build?: { readonly healthy: boolean; request(at: { x0: number; z0: number; cell: number; size: number; level: number }): void; collect(): ShoreField[]; failed(): unknown[] } | null;
  /** Shore field: nodes a side and metres between them. */
  shore?: { size: number; cell: number };
  /** Meshes of the ground whose sand gets wet. */
  ground?: () => any[];
  shallow?: string;
  deep?: string;
}

interface Body { input: WaterBodyInput; bounds: [number, number, number, number]; making: Generator<void, BodyShape, void> | null; mesh: any; from: number; scale: number }

export class WavesView {
  mode: "shaded" | "plain";
  reason = "";
  readonly group: any;
  readonly sea: any = null;
  readonly bodies: Body[];
  readonly stats = { fields: 0, offPage: 0, bodies: 0, vertices: 0 };
  readonly state: SeaState = { state: 0.2, heading: 0.35 };
  level: WaveLevel | null = null;
  field: ShoreField | null = null;
  seconds = 0;
  private seaInput: WaterBodyInput | null;
  private b: ThreeBackend;
  private T: Three;
  private o: WavesOptions;
  private u: Record<string, { value: any }>;
  private materials = new Map<string, any>();
  private texture: any = null;
  private builder: ShoreBuilder | null = null;
  private waiting: { x0: number; z0: number; cell: number; size: number; level: number } | null = null;
  private table = waveTable({ state: 0.2, heading: 0.35 }, 0);
  private sand = new Map<any, Record<string, { value: any }>>();
  private checking = 3;

  constructor(b: ThreeBackend, world: ThreeWorld, o: WavesOptions) {
    const T = (this.T = b.THREE);
    this.b = b;
    this.o = o;
    const seas = o.bodies.filter((x) => x.kind === "sea");
    if (seas.length > 1) throw new Error("A world has one sea level; give lakes the other levels.");
    this.seaInput = seas[0] ?? null;
    for (const x of o.bodies) if (x.kind === "river" ? !(x.path && x.path.length > 1) : x.kind !== "sea" && !x.outline) throw new Error(`The ${x.kind} "${x.name ?? "without a name"}" has no ${x.kind === "river" ? "path" : "outline"}.`);
    this.mode = b.backend === "webgl2" ? "shaded" : "plain";
    if (this.mode === "plain") this.reason = "WebGPU: the waves are GLSL for WebGL 2; water is drawn flat and see-through.";
    this.group = new T.Group();
    this.group.name = "waves";
    rootOf(world).add(this.group);
    const col = (c: string) => ({ value: new T.Color(c) });
    this.u = {
      wK: { value: WAVES.map(() => new T.Vector4()) }, wPhase: { value: this.table.phase }, beat: { value: 0 }, surge: { value: 0 }, rise: { value: 0 }, tShore: { value: null }, shore: { value: new T.Vector4() },
      skyTop: col("#86acd8"), skyHorizon: col("#d6e4ee"), sunDir: { value: new T.Vector3(0, 1, 0) }, sunColor: col("#fff1dd"), light: col("#ffffff"), time: { value: 0 }, state: { value: 0.2 },
      swash: { value: new T.Vector3(this.seaInput?.level ?? 0, 0, this.seaInput ? 1 : 0) },
    };
    if (this.seaInput) {
      this.sea = new T.Mesh(new T.BufferGeometry(), null);
      Object.assign(this.sea, { name: "sea", frustumCulled: false, renderOrder: 1 });
      this.group.add(this.sea);
    }
    this.bodies = o.bodies.filter((x) => x.kind !== "sea").map((input) => {
      const bounds = bodyBounds(input), wide = Math.min(bounds[2] - bounds[0], bounds[3] - bounds[1]);
      // A pool has room for the shortest waves only, a wide lake for those up to 17 m.
      return { input, bounds, making: null, mesh: null, from: wide > 90 ? 2 : 3, scale: input.kind === "lake" ? Math.min(1, wide / 260) : 0.12 };
    });
  }

  setLevel(level: WaveLevel): void {
    this.level = level;
    if (this.sea) {
      const key = `${level.segments}x${level.rings}`;
      if (this.sea.userData.key !== key) {
        this.sea.geometry.dispose();
        this.sea.geometry = this.rings(level.segments, level.rings);
        this.sea.userData.key = key;
      }
      this.sea.material = this.material("sea", this.seaInput!, 0, 1);
    }
    for (const w of [...this.warm]) this.group.remove(w);
    this.warm = [];
    const seen = new Set<any>();
    for (const x of this.bodies) {
      const m = this.material(x.input.kind, x.input, x.from, x.scale);
      if (x.mesh) x.mesh.material = m;
      const key = `${x.input.kind === "river"}:${x.from}`;
      if (seen.has(key)) continue;
      // A speck of each kind of water is always there, so its shader is compiled before the first lake is in sight.
      seen.add(key);
      this.warmers ??= new this.T.BufferGeometry().setAttribute("position", new this.T.Float32BufferAttribute(new Float32Array(9), 3)).setAttribute("depth", new this.T.Float32BufferAttribute(new Float32Array(3), 1)).setAttribute("flow", new this.T.Float32BufferAttribute(new Float32Array(6), 2));
      const w = new this.T.Mesh(this.warmers, m);
      w.frustumCulled = false;
      w.name = "water to come";
      this.warm.push(w);
      this.group.add(w);
    }
    this.checking = 3;
  }

  /** Rings about the camera: half a metre apart at its feet, wider by the same share each time, to 6 km. */
  private rings(segments: number, rings: number): any {
    const T = this.T, pos = new Float32Array((segments * rings + 1) * 3), idx: number[] = [];
    let grow = 1.02;
    for (let k = 0; k < 60; k++) { let r = 0, s = 0.5; for (let i = 0; i < rings; i++) { r += s; s *= grow; } if (r > 6000) break; grow += 0.004; }
    let r = 0, s = 0.5;
    for (let i = 0; i < rings; i++) {
      r += s; s *= grow;
      for (let j = 0; j < segments; j++) {
        // Every other ring turned half a step: no long spokes.
        const a = ((j + (i % 2) / 2) / segments) * Math.PI * 2, v = (i * segments + j + 1) * 3, next = i * segments + ((j + 1) % segments) + 1, me = i * segments + j + 1;
        pos[v] = Math.cos(a) * r; pos[v + 2] = Math.sin(a) * r;
        if (i === 0) { idx.push(0, next, me); continue; }
        const below = me - segments, belowNext = next - segments;
        if (i % 2) idx.push(below, belowNext, me, belowNext, next, me);
        else idx.push(below, belowNext, next, below, next, me);
      }
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(pos, 3));
    g.setIndex(idx);
    this.stats.vertices = pos.length / 3;
    return g;
  }

  private material(kind: WaterBodyInput["kind"], body: WaterBodyInput, from: number, scale: number): any {
    const T = this.T, l = this.level!, shallow = body.shallow ?? this.o.shallow ?? "#3fa39a", deep = body.deep ?? this.o.deep ?? "#0c3550";
    const key = `${kind === "pool" ? "lake" : kind}:${from}:${scale.toFixed(2)}:${shallow}:${deep}:${this.mode === "plain" ? "plain" : `${l.waves}:${l.foam}:${l.fine}`}`;
    let m = this.materials.get(key);
    if (m) return m;
    if (this.mode === "plain") m = new T.MeshBasicMaterial({ color: new T.Color(deep).lerp(new T.Color(shallow), 0.5), transparent: true, opacity: 0.8, depthWrite: false });
    else {
      const defines: Record<string, number> = { WAVES: l.waves, FROM: from };
      if (kind === "sea") defines.SEA = 1;
      if (kind === "river") defines.FLOWS = 1;
      if (l.foam) defines.FOAM = 1;
      if (l.fine) defines.FINE = 1;
      m = new T.ShaderMaterial({
        vertexShader: VERT, fragmentShader: FRAG, defines, fog: true, transparent: true, depthWrite: false,
        uniforms: { ...T.UniformsUtils.clone(T.UniformsLib.fog), ...this.u, wScale: { value: scale }, shallow: { value: new T.Color(shallow) }, deep: { value: new T.Color(deep) }, clear: { value: kind === "sea" ? 0.28 : 0.5 } },
      });
    }
    this.materials.set(key, m);
    return m;
  }

  /** The light on the water and what it mirrors. */
  setSky(s: SkyState): void {
    const u = this.u, T = this.T, d = s.keyDirection, c = (this.c ??= new T.Color());
    u.skyTop!.value.set(s.sky.mid);
    u.skyHorizon!.value.set(s.sky.horizon).lerp(c.set(s.fog), 0.5);
    u.sunColor!.value.set(s.key.color).multiplyScalar(s.key.moon ? 0.25 : 1 - 0.95 * (s.cloud ?? 0));
    u.sunDir!.value.set(d[0], d[1], d[2]).normalize();
    u.light!.value.set(s.hemi.sky).multiplyScalar(s.hemi.intensity * 0.3).add(c.set(s.key.color).multiplyScalar(s.key.intensity * 0.22 * Math.max(0.15, d[1])));
  }
  private c: any = null;
  private warm: any[] = [];
  private warmers: any = null;

  /** Move with the player. `seconds` is the waves' clock: give every player the same one and they see the same sea. */
  update(x: number, z: number, seconds: number, maxMs = 1): void {
    this.seconds = seconds;
    const u = this.u, t = (this.table = waveTable(this.state, seconds)), st = this.state.state;
    WAVES.forEach((_, i) => u.wK!.value[i].set(t.k[i * 4], t.k[i * 4 + 1], t.k[i * 4 + 2], t.k[i * 4 + 3]));
    u.wPhase!.value = t.phase;
    u.beat!.value = (Math.PI * 2 * (seconds % (SURF.period * 64))) / SURF.period;
    u.surge!.value = breaker(st);
    u.rise!.value = runUp(st);
    u.swash!.value.y = runUp(st);
    u.time!.value = seconds % 3600;
    u.state!.value = st;
    if (this.sea) {
      this.sea.position.set(x, this.seaInput!.level, z);
      this.follow(x, z, maxMs);
    }
    this.near(x, z, maxMs);
    if (this.mode === "shaded" && this.checking > 0 && !--this.checking) this.check();
  }

  /** A new shore field when the player has moved a quarter of the way to the edge of this one. */
  private follow(x: number, z: number, maxMs: number): void {
    const { size, cell } = this.o.shore ?? { size: 320, cell: 3 }, span = (size - 1) * cell, f = this.field;
    if (this.builder) {
      if (this.builder.step(maxMs)) this.take(this.builder.field);
      return;
    }
    if (this.waiting) {
      const b = this.o.build!, done = b.collect().at(-1);
      if (done) { this.waiting = null; this.stats.offPage++; this.take(done); }
      // No worker left: the page builds it.
      else if (b.failed().length || !b.healthy) { this.builder = new ShoreBuilder(this.o.height, this.waiting); this.waiting = null; }
      return;
    }
    if ((f && Math.max(Math.abs(x - f.x0 - span / 2), Math.abs(z - f.z0 - span / 2)) < span * 0.12)) return;
    // Nodes lie on the same places of the world every time, so the surf does not shift when the field does.
    const at = { x0: (Math.round(x / cell) - size / 2) * cell, z0: (Math.round(z / cell) - size / 2) * cell, cell, size, level: this.seaInput!.level };
    if (this.o.build?.healthy) { this.waiting = at; this.o.build.request(at); } else this.builder = new ShoreBuilder(this.o.height, at);
  }

  private take(f: ShoreField): void {
    const T = this.T;
    this.builder = null;
    this.field = f;
    this.stats.fields++;
    if (this.mode === "plain") return;
    const old = this.texture;
    this.texture = new T.DataTexture(f.half, f.size, f.size, T.RGBAFormat, T.HalfFloatType);
    this.texture.minFilter = this.texture.magFilter = T.LinearFilter;
    this.texture.needsUpdate = true;
    this.u.tShore!.value = this.texture;
    // A node's value belongs to the middle of its texel.
    this.u.shore!.value.set(f.x0 - f.cell / 2, f.z0 - f.cell / 2, 1 / (f.size * f.cell), 1);
    old?.dispose();
    this.tellSand();
  }

  /** Build the lakes and rivers that come within 700 m, and drop those far behind. */
  private near(x: number, z: number, maxMs: number): void {
    const T = this.T, t0 = performance.now();
    let drawn = 0;
    for (const b of this.bodies) {
      const [x0, z0, x1, z1] = b.bounds, d = Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(z0 - z, 0, z - z1));
      if (b.mesh) {
        if (d > 1100) { this.group.remove(b.mesh); b.mesh.geometry.dispose(); b.mesh = null; } else drawn++;
        continue;
      }
      if (d > 700) continue;
      b.making ??= shapeBody(b.input, this.o.height);
      while (performance.now() - t0 < maxMs) {
        const step = b.making.next();
        if (!step.done) continue;
        const s = step.value, g = new T.BufferGeometry();
        g.setAttribute("position", new T.BufferAttribute(s.positions, 3));
        g.setAttribute("depth", new T.BufferAttribute(s.depth, 1));
        g.setAttribute("flow", new T.BufferAttribute(s.flow, 2));
        g.setIndex(new T.BufferAttribute(s.indices, 1));
        g.computeBoundingSphere();
        b.making = null;
        b.mesh = new T.Mesh(g, this.material(b.input.kind, b.input, b.from, b.scale));
        b.mesh.name = b.input.name ?? b.input.kind;
        b.mesh.renderOrder = 1;
        this.group.add(b.mesh);
        drawn++;
        break;
      }
      if (performance.now() - t0 >= maxMs) break;
    }
    this.stats.bodies = drawn;
  }

  /** The water's surface over a place at a moment, waves and all; null where there is no water. */
  heightAt(x: number, z: number, seconds = this.seconds): number | null {
    const t = seconds === this.seconds ? this.table : waveTable(this.state, seconds), waves = this.level ? this.level.waves : WAVES.length;
    for (const b of this.bodies) {
      const [x0, z0, x1, z1] = b.bounds;
      if (x < x0 || z < z0 || x > x1 || z > z1) continue;
      let level = b.input.level;
      if (b.input.path) {
        const r = alongRiver(b.input, x, z);
        if (!r || r.side > (b.input.width ?? 6) / 2) continue;
        if (b.input.drape) return this.o.height(x, z) + level;
        level = r.level;
      } else if (b.input.outline && !insideOutline(b.input.outline, x, z)) continue;
      const depth = level - this.o.height(x, z);
      if (depth <= 0) continue;
      const hold = Math.min(1, depth / 2);
      return level + (waves && this.mode === "shaded" ? waveRise(t, x, z, b.scale * hold * hold * (3 - 2 * hold), b.from) : 0);
    }
    if (!this.seaInput) return null;
    const s = this.field ? shoreAt(this.field, x, z) : null, depth = s ? s.depth : this.seaInput.level - this.o.height(x, z), level = this.seaInput.level;
    if (!waves || this.mode !== "shaded") return depth > 0 ? level : null;
    const rise = waveRise(t, x, z, overDepth(depth)) + (s ? surfHeight(s.distance, x, z, seconds, this.state.state) : 0);
    return depth + rise > 0 ? level + rise : null;
  }

  /** Metres to the shore, negative on land; far out or far away, 900. */
  surfDistance(x: number, z: number): number {
    return (this.field && shoreAt(this.field, x, z)?.distance) ?? 900;
  }

  /** Where the surf is heard from, and how loud it is, 0 to 1. Null away from the sea. */
  surf(x: number, z: number): { x: number; y: number; z: number; strength: number } | null {
    const p = this.field && nearestShore(this.field, x, z);
    if (!p) return null;
    // It swells as each wave breaks.
    const th = (Math.PI * 2 * this.seconds) / SURF.period + alongShore(p.x, p.z);
    return { x: p.x, y: this.seaInput!.level, z: p.z, strength: (0.35 + 0.65 * this.state.state) * (0.72 + 0.28 * Math.sin(th)) };
  }

  /** Give a lit material of the ground the dark band where waves have been. Its own hook runs first. */
  wetSand(materials: any[] = (this.o.ground?.() ?? []).flatMap((m) => m.material)): void {
    if (this.mode !== "shaded") return;
    const u = this.u;
    for (const m of new Set(materials)) {
      if (this.sand.has(m) || !(m?.isMeshLambertMaterial || m?.isMeshStandardMaterial)) continue;
      // A material that met an earlier sea keeps its hook and is only told of this one.
      const known = m.userData.originSand as Record<string, { value: any }> | undefined, mine = known ?? (m.userData.originSand = { tShore: { value: null }, shore: { value: u.shore!.value }, swash: { value: u.swash!.value } });
      this.sand.set(m, mine);
      mine.shore!.value = u.shore!.value; mine.swash!.value = u.swash!.value; mine.tShore!.value = u.tShore!.value;
      if (known) continue;
      const own = Object.prototype.hasOwnProperty.call(m, "onBeforeCompile") ? m.onBeforeCompile : null, ownKey = Object.prototype.hasOwnProperty.call(m, "customProgramCacheKey") ? m.customProgramCacheKey : null;
      m.onBeforeCompile = function (shader: any, renderer: any) {
        own?.call(this, shader, renderer);
        Object.assign(shader.uniforms, mine);
        shader.vertexShader = "varying vec3 vSand;\n" + shader.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\nvSand = (modelMatrix * vec4(transformed, 1.)).xyz;");
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${SAND_PARS}`).replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= 1. - .42 * wetSand();");
      };
      m.customProgramCacheKey = () => `${ownKey ? ownKey.call(m) : own ? String(own) : ""}|sand`;
      m.needsUpdate = true;
    }
  }

  private tellSand(): void {
    for (const mine of this.sand.values()) mine.tShore!.value = this.u.tShore!.value;
  }

  private check(): void {
    const props = this.b.renderer?.properties;
    for (const m of this.materials.values()) {
      const d = props?.get?.(m)?.currentProgram?.diagnostics;
      if (!d || d.runnable !== false) continue;
      const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
      this.mode = "plain";
      this.reason = `A wave shader did not compile${log ? `: ${log}` : ""}; water is drawn flat and see-through.`;
      if (this.level) this.setLevel(this.level);
      return;
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.sea?.geometry.dispose();
    for (const b of this.bodies) b.mesh?.geometry.dispose();
    for (const m of this.materials.values()) m.dispose();
    this.warmers?.dispose();
    this.u.swash!.value.z = 0; // the sand dries
    this.u.tShore!.value = null;
    this.tellSand();
    this.texture?.dispose();
  }
}
