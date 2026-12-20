/**
 * Drawing look zones (slice 66) on three.js: the small lights, the smoke and sparks, the sign in
 * the sky and the textures on buildings. The light, haze and weather of a zone go into the host's
 * sky, so every other system follows them without knowing about zones.
 *
 *  - A town may name hundreds of lights and chimneys. Four times a second the nearest are picked;
 *    the light and particle fields then keep what fits their level.
 *  - three.js runs every point light of a game on every pixel. Those lights join the same clustered
 *    list here and cost only where they shine.
 */
import { EFFECTS, ZONE_EFFECTS, type EffectKind } from "../../animation/src/particles.ts";
import { LIGHT_KINDS, ZONE_LIGHTS, type LightKind } from "../../lighting/src/lights.ts";
import { burning, LookZones, type LookEmitter, type LookLight, type LookZone } from "../../lighting/src/zones.ts";
import type { SkyState } from "../../lighting/src/index.ts";
import { BUILDING_MATERIALS, SurfaceLibrary, type SurfaceBuilder, type SurfaceMaterial } from "../../materials/src/surfaces.ts";
import { LightView } from "./lights.ts";
import { ParticleView } from "./particles.ts";
import { SurfaceView } from "./surfaces.ts";
import { rootOf, type ThreeBackend, type ThreeWorld } from "./three.ts";
import { LIGHT_LEVELS, PARTICLE_LEVELS, SURFACE_LEVELS, type EffectLevel } from "./visual.ts";

export interface LookViewOptions {
  lights?: readonly LightKind[];
  effects?: readonly EffectKind[];
  materials?: readonly SurfaceMaterial[];
  builder?: SurfaceBuilder | null;
  /** Take the game's own point lights into the clustered list. Default true. */
  gameLights?: boolean;
}

/** How near a light or a chimney must be to be thought of, m. */
const LIGHT_REACH = 115, EMITTER_REACH = 240;
const SIGIL = /* glsl */ `
uniform vec3 uColor; uniform float uTime; uniform float uShow; varying vec2 vAt;
float ring(float r, float at, float w) { return smoothstep(w, 0.0, abs(r - at)); }
float line(vec2 p, vec2 a, vec2 b, float w) { vec2 d = b - a; float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0); return smoothstep(w, 0.0, length(p - a - d * t)); }
void main() {
  vec2 p = vAt; float r = length(p), a = atan(p.y, p.x), v = 0.0;
  if (r > 1.0) discard;
  v += ring(r, 0.93, 0.012) + ring(r, 0.8, 0.008) + ring(r, 0.42, 0.01) + 0.6 * ring(r, 0.2, 0.012);
  float spin = a + uTime * 0.12;
  v += 0.8 * step(0.82, r) * step(r, 0.91) * smoothstep(0.32, 0.12, abs(fract(spin * 24.0 / 6.28318) - 0.5)) * step(0.35, fract(sin(floor(spin * 24.0 / 6.28318) * 12.9898) * 43758.5453));
  for (int i = 0; i < 7; i++) {
    float b = 6.28318 * float(i) / 7.0 - uTime * 0.05, c = b + 6.28318 * 3.0 / 7.0;
    v += 0.75 * line(p, 0.79 * vec2(cos(b), sin(b)), 0.79 * vec2(cos(c), sin(c)), 0.009);
  }
  float halo = 0.16 * smoothstep(1.0, 0.3, r) + 0.35 * smoothstep(0.22, 0.0, r);
  float breath = 0.85 + 0.15 * sin(uTime * 0.7);
  gl_FragColor = vec4(uColor * (v * 1.6 + halo) * breath * uShow, 1.0);
}`;

export class LookView {
  readonly zones: LookZones;
  readonly lights: LightView;
  readonly particles: ParticleView;
  readonly surfaces: SurfaceView;
  readonly group: any;
  readonly stats = { lights: 0, emitters: 0, gameLights: 0 };
  private near: { lights: LookLight[]; emitters: { e: LookEmitter; id: string }[] } = { lights: [], emitters: [] };
  private ids = new Map<LookLight | LookEmitter, string>();
  private tints = new Map<LookLight, { color?: [number, number, number]; radius?: number }>();
  private own: any[] = [];
  private sigils: { mesh: any; zone: number }[] = [];
  private picked = -1;
  private b: ThreeBackend;
  private world: ThreeWorld;
  private gameLights: boolean;

  constructor(b: ThreeBackend, world: ThreeWorld, zones: readonly LookZone[], ground: (x: number, z: number) => number, o: LookViewOptions = {}) {
    const T = b.THREE;
    this.b = b;
    this.world = world;
    this.gameLights = o.gameLights !== false;
    this.zones = new LookZones(zones);
    this.group = rootOf(world);
    const kinds = [...LIGHT_KINDS, ...ZONE_LIGHTS, ...(o.lights ?? [])], effects = [...EFFECTS, ...ZONE_EFFECTS, ...(o.effects ?? [])].slice(0, 16);
    for (const z of zones) {
      for (const l of z.lights ?? []) if (!kinds.some((k) => k.name === l.kind)) throw new Error(`Look zone "${z.name}": there is no light called "${l.kind}".`);
      for (const e of z.emitters ?? []) if (!effects.some((k) => k.name === e.effect)) throw new Error(`Look zone "${z.name}": there is no effect called "${e.effect}".`);
    }
    this.lights = new LightView(b, world, LIGHT_LEVELS[0]!, { kinds });
    this.particles = new ParticleView(b, world, PARTICLE_LEVELS[0]!, { kinds: effects });
    this.surfaces = new SurfaceView(b, new SurfaceLibrary(o.materials ?? BUILDING_MATERIALS, o.builder ?? null));
    zones.forEach((z, i) => {
      (z.lights ?? []).forEach((l, k) => {
        this.ids.set(l, `${z.name} light ${k}`);
        if (l.color || l.radius) { const c = l.color ? new T.Color(l.color) : null; this.tints.set(l, { color: c ? [c.r, c.g, c.b] : undefined, radius: l.radius }); }
      });
      (z.emitters ?? []).forEach((e, k) => this.ids.set(e, `${z.name} ${e.effect} ${k}`));
      if (!z.sigil || b.backend !== "webgl2") return;
      const s = z.sigil, g = new T.CircleGeometry(s.radius, 64).rotateX(Math.PI / 2);
      const m = new T.ShaderMaterial({
        uniforms: { uColor: { value: new T.Color(s.color).multiplyScalar(s.strength ?? 1) }, uTime: { value: 0 }, uShow: { value: 0 } },
        vertexShader: `varying vec2 vAt; void main() { vAt = position.xz / ${s.radius.toFixed(2)}; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: SIGIL, transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, fog: false,
      });
      const mesh = new T.Mesh(g, m);
      mesh.name = `${z.name} sigil`;
      mesh.position.set(s.x, ground(s.x, s.z) + s.height, s.z);
      mesh.renderOrder = 7;
      mesh.userData.overlay = true;
      mesh.visible = false;
      this.group.add(mesh);
      this.sigils.push({ mesh, zone: i });
    });
  }

  /** Give a game's material the surface of something built: "stone", "wood", "shingles", … */
  wear(material: any, surface: string | { pick: string }, amount = 1): void {
    this.surfaces.wear(material, surface, amount);
  }

  setLevel(n: number): void {
    const at = <L extends EffectLevel>(l: readonly L[]) => l[Math.min(l.length - 1, n)]!;
    this.lights.setLevel(at(LIGHT_LEVELS));
    this.particles.setLevel(at(PARTICLE_LEVELS));
    this.surfaces.setLevel(at(SURFACE_LEVELS));
  }

  /** New materials and lights of the game's scene join. Call before shadows take them up. */
  adopt(): void {
    this.lights.adopt();
    this.find();
  }

  private find(): void {
    this.own.length = 0;
    if (this.gameLights && this.lights.mode === "clustered") this.world.scene.traverse((o: any) => {
      if (o.isPointLight && o.parent !== this.lights.group) this.own.push(o);
    });
  }

  private pick(x: number, z: number): void {
    const lights: LookLight[] = [], emitters: LookEmitter[] = [];
    this.zones.zones.forEach((a) => {
      const d = a.distance ? a.distance(x, z) : Math.hypot(x - a.x, z - a.z) - a.radius!;
      if (d > EMITTER_REACH + 60) return;
      if (a.lights) lights.push(...LookZones.near(a.lights, x, z, LIGHT_REACH, 64));
      if (a.emitters) emitters.push(...LookZones.near(a.emitters, x, z, EMITTER_REACH, 48));
    });
    this.near.lights = LookZones.near(lights, x, z, LIGHT_REACH, 64);
    this.near.emitters = LookZones.near(emitters, x, z, EMITTER_REACH, 48).map((e) => ({ e, id: this.ids.get(e)! }));
  }

  update(f: { time: number; dtMs: number; x: number; y: number; z: number; n: number }, camera: any, sky: SkyState, wind: readonly [number, number] | undefined, cave: number, viewHeight: number): void {
    const dt = Math.min(0.1, Math.max(0, f.dtMs) / 1000), field = this.lights.field, air = this.particles.field, c = camera.position;
    if (f.n % 30 === 1) this.adopt();
    const beat = Math.floor(f.time * 4);
    if (beat !== this.picked) { this.picked = beat; this.pick(c.x, c.z); }
    const night = burning("night", sky, cave);
    for (const l of this.near.lights) {
      const on = l.when === "night" ? night : 1;
      if (on > 0.01) field.set(this.ids.get(l)!, l.kind, l.x, l.y, l.z, (l.amount ?? 1) * on, false, this.tints.get(l));
    }
    this.feedGameLights();
    field.night = Math.max(night, cave);
    this.lights.update(f.time, dt, camera);
    air.advance(f.time, c.x, c.y, c.z);
    for (const { e, id } of this.near.emitters) {
      const on = e.when === "night" ? night : 1;
      if (on > 0.02) air.stream(id, e.effect, e.x, e.y, e.z, e.rate * on, dt, { scale: e.scale, tint: e.tint, wind });
    }
    this.particles.update(camera, sky, viewHeight);
    this.surfaces.update();
    for (const { mesh, zone } of this.sigils) {
      const z = this.zones.zones[zone]!, s = z.sigil!, u = mesh.material.uniforms, d = Math.hypot(s.x - c.x, s.z - c.z);
      // Seen from well outside the town, fainter by day.
      u.uShow.value = (1 - 0.55 * Math.min(1, Math.max(0, sky.elevation / 30))) * Math.min(1, Math.max(0, (1500 - d) / 500));
      u.uTime.value = f.time * (s.turns ?? 0.5) * 2;
      mesh.visible = u.uShow.value > 0.01;
    }
    this.stats.lights = field.stats.shown;
    this.stats.emitters = this.near.emitters.length;
  }

  private feedGameLights(): void {
    this.stats.gameLights = 0;
    for (const l of this.own) {
      if (!(l.intensity > 0.01)) continue;
      let shown = true;
      for (let p = l; p && shown; p = p.parent) shown = p.visible;
      if (!shown) continue;
      const e = l.matrixWorld.elements, reach = l.distance > 0 ? l.distance : 20;
      this.lights.field.set(`game ${l.id}`, "game", e[12], e[13], e[14], l.intensity * 3 ** (2 - (l.decay ?? 2)), false, { color: [l.color.r, l.color.g, l.color.b], radius: reach });
      this.stats.gameLights++;
    }
  }

  /** While the look is paused: no places, no effects, only the game's own lights for the materials that read them here. */
  rest(f: { time: number; dtMs: number; n: number }, camera: any): void {
    if (f.n % 30 === 1) this.find();
    this.feedGameLights();
    this.lights.update(f.time, Math.min(0.1, Math.max(0, f.dtMs) / 1000), camera);
  }

  dispose(): void {
    this.lights.dispose();
    this.particles.dispose();
    this.surfaces.dispose();
    for (const { mesh } of this.sigils) { mesh.parent?.remove(mesh); mesh.geometry.dispose(); mesh.material.dispose(); }
  }
}
