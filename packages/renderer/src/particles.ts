/**
 * Particles on three.js (slice 47): a ParticleField (packages/animation) in one instanced draw.
 * three is reached through the backend, never imported.
 *
 *  - The vertex shader works out where every particle is from its birth record and the clock. Only
 *    blocks holding new particles are uploaded; a frame with none uploads nothing.
 *  - One blend covers everything: colour already multiplied by its cover, so smoke hides what is
 *    behind it and sparks add light, in the same draw.
 *  - Puffs fade where they meet the ground, close to the eye, and along the line of sight to the
 *    current target, so an effect cannot hide what you are fighting.
 *  - On WebGPU, or if the shader does not compile, the same particles are drawn as plain points
 *    placed by the processor, with the reason recorded.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf, fogOf } from "./three.ts";
import type { ParticleViewLevel } from "./visual.ts";
import { PARTICLE_BLOCK, PARTICLE_FLOATS, ParticleField, clearSight, particleAt, type EffectKind } from "../../animation/src/particles.ts";

const VERT = (kinds: number) => /* glsl */ `
attribute vec4 aFrom;
attribute vec4 aVel;
attribute vec4 aAir;
attribute vec4 aLook;
uniform float time;
uniform float pixel;
uniform vec4 kMove[${kinds}];
uniform vec4 kLook[${kinds}];
uniform vec3 kColor[${kinds * 2}];
uniform vec3 light;
uniform float tallest;
uniform vec4 sightTo;
varying vec2 vAt;
varying vec4 vColor;
varying vec4 vKind;
varying vec2 vSoft;
varying float vDepth;
void main() {
  float age = time - aFrom.w, life = aVel.w;
  if (life <= 0.0 || age < 0.0 || age >= life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  int k = int(aLook.x + 0.5);
  vec4 move = kMove[k], look = kLook[k];
  float t = min(age, aAir.z), n = age / life, e = exp(-move.y * t), f = (1.0 - e) / move.y;
  vec3 end = vec3(aAir.x, -move.x / move.y, aAir.y);
  vec3 p = aFrom.xyz + end * t + (aVel.xyz - end) * f;
  vec3 v = age <= aAir.z ? end + (aVel.xyz - end) * e : vec3(0.0);
  float shape = move.z;
  vec3 toCam = cameraPosition - p;
  float d = length(toCam);
  float real = mix(look.x, look.y, shape < 0.5 ? sqrt(n) : n) * aLook.y;
  // At least about a pixel, fading instead of flickering; never more than a third of the view high.
  float r = min(max(real, d * pixel * 0.7), d * pixel * tallest);
  float thin = min(1.0, real / r + 0.15);
  vec4 c = viewMatrix * vec4(p, 1.0);
  vec2 corner = position.xy * 2.0;
  if (shape > 1.5) {
    vec2 path = (viewMatrix * vec4(v, 0.0)).xy;
    float l = length(path);
    path = l > 1e-3 ? path / l : vec2(0.0, 1.0);
    c.xy += (vec2(path.y, -path.x) * corner.x + path * corner.y * (1.0 + min(14.0, l * 0.022 / max(r, 1e-4)))) * r;
  } else {
    float spin = aLook.w * 6.2831853 + (shape > 0.5 ? t * 5.0 : age * 0.25) * (aLook.w > 0.5 ? 1.0 : -1.0);
    c.xy += mat2(cos(spin), sin(spin), -sin(spin), cos(spin)) * corner * r;
  }
  vec3 tint = vec3(mod(floor(aLook.z / 65536.0), 256.0), mod(floor(aLook.z / 256.0), 256.0), mod(aLook.z, 256.0)) / 255.0;
  vec3 color = mix(kColor[k * 2], kColor[k * 2 + 1], n) * tint * tint * 4.0;
  float glow = look.w;
  float a = look.z * thin * (shape < 0.5 ? smoothstep(0.0, 0.12, n) * (1.0 - n) : 1.0 - smoothstep(0.75, 1.0, n));
  a *= smoothstep(0.25, shape < 0.5 ? 2.0 : 0.6, d);
  if (shape < 0.5 && glow <= 0.0 && sightTo.w > 0.0) {
    vec3 s = sightTo.xyz - cameraPosition;
    float u = clamp(dot(s, -toCam) / max(dot(s, s), 1e-4), 0.0, 1.0);
    a *= 0.15 + 0.85 * smoothstep(0.5, 1.0, length(-toCam - s * u) / sightTo.w);
  }
  vColor = vec4(glow > 0.0 ? color * glow : color * light, a);
  vKind = vec4(shape, glow > 0.0 ? 0.0 : 1.0, aLook.w, 0.0);
  vAt = corner;
  vSoft = vec2((p.y + position.y * 2.0 * r - aAir.w) / max(r, 1e-3), 0.0);
  vDepth = -c.z;
  gl_Position = projectionMatrix * c;
}`;

const FRAG = /* glsl */ `
uniform vec3 fogColor;
uniform vec2 fogRange;
varying vec2 vAt;
varying vec4 vColor;
varying vec4 vKind;
varying vec2 vSoft;
varying float vDepth;
float ph(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float pn(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(ph(i), ph(i + vec2(1.0, 0.0)), f.x), mix(ph(i + vec2(0.0, 1.0)), ph(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  float d = length(vAt), a = vColor.a;
  vec3 c = vColor.rgb;
  if (vKind.x < 0.5) {
    // A puff: ragged edge, soft where it meets the ground.
    float rag = pn(vAt * 1.7 + vKind.z * 57.0) * 0.65 + pn(vAt * 4.1 + vKind.z * 91.0) * 0.35;
    a *= smoothstep(1.0, 0.15, d + (rag - 0.35) * 0.6) * smoothstep(-0.2, 0.7, vSoft.x);
    c *= 0.82 + 0.36 * rag;
  } else if (vKind.x < 1.5) {
    // A lump: rounded, lighter above.
    a *= 1.0 - smoothstep(0.8, 1.0, d + 0.25 * (ph(floor(vAt * 2.0) + vKind.z) - 0.5));
    c *= 0.72 + 0.35 * vAt.y;
  } else a *= (1.0 - smoothstep(0.3, 1.0, abs(vAt.x))) * (1.0 - vAt.y * vAt.y);
  if (a < 0.004) discard;
  float fog = smoothstep(fogRange.x, fogRange.y, vDepth);
  if (vKind.y > 0.5) c = mix(c, fogColor, fog); else a *= 1.0 - fog;
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * a, a * vKind.y);
}`;

export interface ParticleViewOptions {
  /** Draw plain points whatever the device can do: the showcase's baseline. */
  plain?: boolean;
  capacity?: number;
  kinds?: readonly EffectKind[];
  name?: string;
}

/** Most the plain fallback places each frame, since the processor works out every one. */
const PLAIN_CAP = 1024;

export class ParticleView {
  mode: "shaded" | "plain" = "shaded";
  /** Why the particles are plain, when they are. */
  reason = "";
  readonly field: ParticleField;
  readonly group: any;
  level: ParticleViewLevel | null = null;
  readonly stats = { drawn: 0, draws: 0, uploadedBytes: 0, uploads: 0 };
  private b: ThreeBackend;
  private world: ThreeWorld;
  private buffer: any;
  private mesh: any;
  private points: any = null;
  private u: Record<string, { value: any }>;
  private plainCap = PLAIN_CAP;
  private warming = false;
  private checking = 3;
  private at = [0, 0, 0, 0, 0, 0, 0];
  private ends: any[];
  private target: [number, number, number] | null = null;
  private targetRadius = 0;

  constructor(b: ThreeBackend, world: ThreeWorld, level: ParticleViewLevel, options: ParticleViewOptions = {}) {
    const T = b.THREE;
    this.b = b;
    this.world = world;
    this.field = new ParticleField(level, options.kinds, options.capacity ?? 4096);
    this.level = level;
    const kinds = this.field.kinds;
    this.ends = kinds.flatMap((k) => [new T.Color(k.color[0]), new T.Color(k.color[1])]);
    this.u = {
      time: { value: 0 }, pixel: { value: 0.001 }, light: { value: new T.Color("#ffffff") },
      // The largest radius in pixels: a sixth of the view's height.
      tallest: { value: 200 }, sightTo: { value: new T.Vector4(0, 0, 0, 0) },
      fogColor: { value: new T.Color() }, fogRange: { value: new T.Vector2(1e8, 2e8) },
      kMove: { value: kinds.map((k) => new T.Vector4(k.gravity, k.drag, k.shape === "soft" ? 0 : k.shape === "chunk" ? 1 : 2, 0)) },
      kLook: { value: kinds.map((k) => new T.Vector4(k.size[0], k.size[1], k.alpha, k.glow)) },
      kColor: { value: this.ends },
    };
    this.group = new T.Group();
    this.group.name = options.name ?? "particles";
    this.group.userData.overlay = true;
    const g = new T.InstancedBufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.buffer = new T.InstancedInterleavedBuffer(this.field.data, PARTICLE_FLOATS);
    this.buffer.setUsage(T.DynamicDrawUsage);
    ["aFrom", "aVel", "aAir", "aLook"].forEach((n, i) => g.setAttribute(n, new T.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    g.instanceCount = 0;
    this.mesh = new T.Mesh(g, new T.ShaderMaterial({ vertexShader: VERT(kinds.length), fragmentShader: FRAG, uniforms: this.u, transparent: true, premultipliedAlpha: true, depthWrite: false, fog: false }));
    this.mesh.name = "particles";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.userData.overlay = true;
    // After the water's surface, before rain.
    this.mesh.renderOrder = 9;
    this.group.add(this.mesh);
    rootOf(world).add(this.group);
    if (options.plain) { this.plainCap = this.field.capacity; this.fail("Plain points were asked for."); }
    else if (b.backend !== "webgl2") this.fail("Particles use a GLSL shader, which the WebGPU renderer does not run; they are drawn as plain points.");
  }

  setLevel(level: ParticleViewLevel): void {
    this.level = this.field.level = level;
    this.checking = 3;
  }

  /** Keep the view to this place clear of smoke and dust, or null for nothing to protect. */
  protect(target: [number, number, number] | null, radius = 1.2): void {
    this.target = target;
    this.targetRadius = target ? radius : 0;
  }

  /** While on, the draw happens with nothing to show, so it compiles on the loading screen. */
  warm(on: boolean): void {
    this.warming = on;
    const m = this.mode === "shaded" ? this.mesh : this.points;
    m.geometry.instanceCount = Math.max(1, m.geometry.instanceCount ?? 1);
    m.visible = on || this.field.alive > 0;
  }

  private fail(reason: string): void {
    this.mode = "plain";
    this.reason = reason;
    this.mesh.visible = false;
    if (this.points) return;
    const T = this.b.THREE, g = new T.BufferGeometry(), n = this.plainCap;
    for (const name of ["position", "color"]) {
      const at = new T.BufferAttribute(new Float32Array(n * (name === "color" ? 4 : 3)), name === "color" ? 4 : 3);
      at.setUsage(T.DynamicDrawUsage);
      g.setAttribute(name, at);
    }
    g.setDrawRange(0, 0);
    // A round, soft-edged dot.
    const px = new Uint8Array(32 * 32 * 4).fill(255);
    for (let i = 0; i < 1024; i++) px[i * 4 + 3] = 255 * Math.max(0, Math.min(1, 2 - Math.hypot((i % 32) - 15.5, (i >> 5) - 15.5) / 7.75));
    const dot = new T.DataTexture(px, 32, 32);
    dot.needsUpdate = true;
    this.points = new T.Points(g, new T.PointsMaterial({ size: 0.2, map: dot, vertexColors: true, transparent: true, depthWrite: false, sizeAttenuation: true }));
    this.points.name = "particles, plain";
    this.points.frustumCulled = false;
    this.points.visible = this.warming;
    this.points.renderOrder = 9;
    this.points.userData.overlay = true;
    this.group.add(this.points);
  }

  /** Place, light and upload. Call once a frame after the field's effects were started. */
  update(camera: any, sky: SkyState, viewHeight: number): void {
    if (!this.level) return;
    if (this.mode === "shaded" && this.checking > 0) { this.checking--; this.check(); }
    const f = this.field, st = this.stats, u = this.u;
    st.uploadedBytes = 0;
    // What a puff is lit by: the sky from above and some of the sun or moon.
    const light = u.light!.value;
    light.set(sky.hemi.sky).multiplyScalar(sky.hemi.intensity * 0.22);
    const sun = (this.scratch ??= new this.b.THREE.Color()).set(sky.key.color).multiplyScalar(sky.key.intensity * 0.16);
    light.add(sun);
    if (this.mode === "plain") return this.place(camera);
    this.mesh.visible = f.alive > 0 || this.warming;
    this.mesh.geometry.instanceCount = Math.max(this.warming ? 1 : 0, f.high);
    st.drawn = f.alive;
    st.draws = this.mesh.visible ? 1 : 0;
    u.time!.value = f.now;
    u.pixel!.value = (2 * Math.tan(((camera.fov ?? 60) * Math.PI) / 360)) / Math.max(1, viewHeight);
    u.tallest!.value = viewHeight / 6;
    const t = this.target;
    u.sightTo!.value.set(t?.[0] ?? 0, t?.[1] ?? 0, t?.[2] ?? 0, this.targetRadius);
    const fog = fogOf(this.world);
    if (fog) { u.fogColor!.value.copy(fog.color); u.fogRange!.value.set(fog.near, fog.far); }
    this.buffer.clearUpdateRanges();
    for (let i = 0; i < f.dirty.length; i++) {
      if (!f.dirty[i]) continue;
      let j = i;
      // A gap of one block is cheaper to send than to split on.
      while (j < f.dirty.length && (f.dirty[j] || f.dirty[j + 1])) f.dirty[j++] = 0;
      const from = i * PARTICLE_BLOCK, n = Math.min(j * PARTICLE_BLOCK, f.capacity) - from;
      this.buffer.addUpdateRange(from * PARTICLE_FLOATS, n * PARTICLE_FLOATS);
      st.uploadedBytes += n * PARTICLE_FLOATS * 4;
      i = j;
    }
    if (st.uploadedBytes) { this.buffer.needsUpdate = true; st.uploads++; }
  }
  private scratch: any = null;

  private place(camera: any): void {
    const f = this.field, g = this.points.geometry, pos = g.attributes.position.array, col = g.attributes.color.array, p = this.at, light = this.u.light!.value;
    let n = 0;
    const eye = [camera.position.x, camera.position.y, camera.position.z], aim = this.target ?? eye;
    for (let i = 0; i < f.high && n < this.plainCap; i++) {
      if (!particleAt(f.data, i, f.kinds, f.now, p)) continue;
      const kind = f.data[i * PARTICLE_FLOATS + 12]!, k = f.kinds[kind]!, a = this.ends[kind * 2], b = this.ends[kind * 2 + 1], s = p[6]!;
      pos[n * 3] = p[0]!; pos[n * 3 + 1] = p[1]!; pos[n * 3 + 2] = p[2]!;
      const lit = k.glow > 0 ? [1, 1, 1] : [light.r, light.g, light.b];
      col[n * 4] = (a.r + (b.r - a.r) * s) * lit[0]!; col[n * 4 + 1] = (a.g + (b.g - a.g) * s) * lit[1]!; col[n * 4 + 2] = (a.b + (b.b - a.b) * s) * lit[2]!;
      col[n * 4 + 3] = k.alpha * (1 - s) * (k.shape === "soft" && k.glow <= 0 ? clearSight(p, eye, aim, this.targetRadius) : 1);
      n++;
    }
    g.setDrawRange(0, n);
    for (const name of ["position", "color"]) {
      const at = g.attributes[name];
      at.clearUpdateRanges();
      at.addUpdateRange(0, n * at.itemSize);
      at.needsUpdate = n > 0;
    }
    this.points.visible = n > 0 || this.warming;
    const st = this.stats;
    st.drawn = n;
    st.draws = this.points.visible ? 1 : 0;
    st.uploadedBytes = n * 28;
    if (n) st.uploads++;
  }

  private check(): void {
    const d = this.b.renderer?.properties?.get(this.mesh.material)?.currentProgram?.diagnostics;
    if (!d || d.runnable !== false) return;
    const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
    this.fail(`The particle shader did not compile${log ? `: ${log}` : ""}; particles are drawn as plain points.`);
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const o of this.group.children) { o.geometry.dispose(); o.material.map?.dispose(); o.material.dispose(); }
  }
}
