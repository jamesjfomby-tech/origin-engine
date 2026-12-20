/**
 * The look (slice 47) on three.js: time of day on a world, and cascaded sun shadows whose
 * level VisualQuality chooses. three is reached through the backend, never imported.
 *
 *  - applySky() puts a SkyState (lighting package) on a world: key and hemisphere lights,
 *    fog, background and the sky gradient. It is not optional detail: it is the world's light.
 *  - SunShadows draws the sun's shadows. On WebGL 2 it uses three's cascaded shadow maps
 *    (CSM, bundled with three in the browser kit): each cascade covers a slice of the view,
 *    so near ground gets sharp shadows and far ground still gets some. While cascades are on,
 *    every lit material in the scene is set up for them, or it would add each cascade's
 *    light again (adopt() finds them; unadopted() counts any left over, for tests and the
 *    benchmark). A material's own shader hook (the grass wind) is kept and runs first.
 *    On WebGPU, where three's CSM is a different node system, the sun casts one shadow map
 *    that follows the camera; the reason is recorded. Level "off" removes every shadow and
 *    restores the materials, so turning shadows off is a full undo.
 *  - Shadows only darken lit pixels. They never hide or move geometry, so the coverage
 *    probe (which draws ground in flat white with its own material) reads the same.
 */
import type { SkyState } from "../../lighting/src/index.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { fogOf, rootOf } from "./three.ts";
import type { ShadowLevel } from "./visual.ts";

type Three = any;
const ORIGIN = { x: 0, y: 0, z: 0 };

/** Put a time of day on a world. `key` scales the key light (LightingService plan, ≥ 0.5). */
export function applySky(b: ThreeBackend, world: ThreeWorld, sky: SkyState, key = 1): void {
  const T: Three = b.THREE;
  const d = sky.keyDirection;
  world.sunLight.position.set(d[0] * 600, d[1] * 600, d[2] * 600);
  world.sunLight.color.set(sky.key.color);
  world.base.sun = sky.key.intensity;
  world.sunLight.intensity = sky.key.intensity * key;
  world.hemiLight.color.set(sky.hemi.sky);
  world.hemiLight.groundColor.set(sky.hemi.ground);
  world.base.hemi = sky.hemi.intensity;
  world.hemiLight.intensity = sky.hemi.intensity * Math.max(0.5, key);
  fogOf(world)?.color.set(sky.fog);
  if (world.scene.background?.isColor) world.scene.background.set(sky.fog);
  const s = world.sky;
  if (s) {
    const geo = s.geometry;
    const pos = geo.attributes.position;
    const col = geo.attributes.color;
    const radius = geo.parameters?.radius ?? 3500;
    const top = new T.Color(sky.sky.top), mid = new T.Color(sky.sky.mid), hor = new T.Color(sky.sky.horizon);
    const c = new T.Color();
    const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / radius;
      if (y > 0.08) c.copy(mid).lerp(top, clamp((y - 0.08) / 0.5));
      else c.copy(hor).lerp(mid, clamp((y + 0.02) / 0.1));
      col.setXYZ(i, c.r, c.g, c.b);
    }
    col.needsUpdate = true;
    const disc = s.children[0];
    if (disc) {
      const u = sky.sunDirection;
      disc.position.set(u[0] * radius * 0.9, u[1] * radius * 0.9, u[2] * radius * 0.9);
      disc.lookAt(0, 0, 0);
      disc.visible = sky.elevation > -2 && (sky.cloud ?? 0) < 0.95;
      // Cloud fades the disc into the sky behind it.
      const own = (disc.userData.color ??= disc.material.color.clone());
      disc.material.color.copy(own).lerp(mid, clamp(sky.cloud ?? 0));
    }
  }
}

const LIT = (m: any) => !!(m && (m.isMeshLambertMaterial || m.isMeshStandardMaterial || m.isMeshPhongMaterial || m.isMeshPhysicalMaterial || m.isMeshToonMaterial));

export interface ShadowOptions {
  /** Which meshes cast shadows (receivers are every mesh with a lit material). */
  casts?: (object: any) => boolean;
  /** Below this many metres of cascade the near split starts (CSM's lightMargin). */
  margin?: number;
  /** Depth bias and normal bias in world units, against acne on the voxel ground. */
  bias?: number;
  normalBias?: number;
  /** Leave every mesh's own cast and receive settings alone: a game's scene has its own (slice 53). */
  keepFlags?: boolean;
}

interface Hooked { hook: any; key: any; mine: any; csm: any; cascades: number }

export class SunShadows {
  readonly mode: "cascades" | "single" | "none";
  readonly reason: string;
  level: ShadowLevel | null = null;
  private b: ThreeBackend;
  private world: ThreeWorld;
  /** Set before setLevel(): the cascades are cut for this camera. */
  camera: any;
  private csm: any = null;
  private options: Required<ShadowOptions>;
  private adopted = new Map<any, Hooked>();
  /** Materials whose hook of ours lies under somebody else's, waiting for the next level. */
  private idle = new Map<any, Hooked>();
  private turn = 0;
  /** Where each cascade last looked from: view direction and position. */
  private seen: number[][] = [];
  /** Cascade maps drawn since the start. */
  drawn = 0;
  /** Programs rebuilt by the last level change (materials set up again). */
  lastRebuilt = 0;

  constructor(b: ThreeBackend, world: ThreeWorld, camera: any, options: ShadowOptions = {}) {
    this.b = b;
    this.world = world;
    this.camera = camera;
    this.options = { casts: () => false, margin: 120, bias: -0.00025, normalBias: 0.35, keepFlags: false, ...options };
    const T: Three = b.THREE;
    if (b.backend === "webgl2" && T.CSM && T.CSMShader) {
      this.mode = "cascades";
      this.reason = "Cascaded sun shadows (three.js CSM).";
      // The CSM chunks keep three's own path for every material without USE_CSM.
      T.ShaderChunk.lights_fragment_begin = T.CSMShader.lights_fragment_begin;
      T.ShaderChunk.lights_pars_begin = T.CSMShader.lights_pars_begin;
    } else if (b.renderer?.shadowMap) {
      this.mode = "single";
      this.reason = b.backend === "webgpu" ? "WebGPU: one sun shadow map that follows the camera (three's CSM here is WebGL only)." : "Cascaded shadows are not in this build of three: one sun shadow map that follows the camera.";
    } else {
      this.mode = "none";
      this.reason = "This renderer has no shadow maps; lighting is drawn without shadows.";
    }
    if (this.mode !== "none") b.renderer.shadowMap.enabled = true;
  }

  /** Apply a level. Returns the number of materials whose programs must be rebuilt. */
  setLevel(level: ShadowLevel): number {
    const T: Three = this.b.THREE;
    const prev = this.level;
    this.level = level;
    if (this.mode === "none") return 0;
    const r = this.b.renderer;
    // three 0.187 filters PCF shadows by radius (PCFSoftShadowMap was removed): soft levels blur wider.
    if (r.shadowMap.type !== T.PCFShadowMap) r.shadowMap.type = T.PCFShadowMap;
    const radius = level.soft ? 3 : 1;
    const sun = this.world.sunLight;
    let rebuilt = 0;
    if (this.mode === "single") {
      sun.castShadow = level.cascades > 0;
      if (level.cascades > 0) {
        sun.shadow.mapSize.set(level.size, level.size);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
        const c = sun.shadow.camera;
        c.left = c.bottom = -level.far * 0.5;
        c.right = c.top = level.far * 0.5;
        c.near = 1;
        c.far = 2000;
        c.updateProjectionMatrix();
        sun.shadow.bias = this.options.bias;
        sun.shadow.normalBias = this.options.normalBias;
        sun.shadow.radius = radius;
        if (!sun.target.parent) this.world.scene.add(sun.target);
      }
      rebuilt = prev && (prev.cascades > 0) !== (level.cascades > 0) ? this.countLit() : 0;
      this.flagShadows(level.cascades > 0);
      return (this.lastRebuilt = rebuilt);
    }
    // Cascades: build a new rig for this level (cascade count is compiled into materials).
    if (this.csm) {
      this.csm.remove();
      for (const l of this.csm.lights) l.shadow.map?.dispose();
      this.csm = null;
    }
    rebuilt = this.release();
    if (level.cascades === 0) {
      sun.visible = true;
      this.flagShadows(false);
      return (this.lastRebuilt = rebuilt);
    }
    sun.visible = false;
    this.csm = new T.CSM({
      camera: this.camera,
      parent: rootOf(this.world),
      cascades: level.cascades,
      maxFar: level.far,
      mode: "practical",
      shadowMapSize: level.size,
      shadowBias: this.options.bias,
      lightIntensity: sun.intensity,
      lightMargin: this.options.margin,
      lightDirection: new T.Vector3(),
    });
    this.seen = [];
    for (const l of this.csm.lights) {
      l.shadow.normalBias = this.options.normalBias;
      l.shadow.radius = radius;
      l.color.copy(sun.color);
    }
    this.flagShadows(true);
    rebuilt += this.adopt();
    return (this.lastRebuilt = rebuilt);
  }

  private countLit(): number {
    const seen = new Set<any>();
    this.world.scene.traverse((o: any) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (LIT(m)) seen.add(m);
    });
    return seen.size;
  }

  private flagShadows(on: boolean): void {
    if (this.options.keepFlags) return;
    this.world.scene.traverse((o: any) => {
      if (!o.isMesh) return;
      const lit = (Array.isArray(o.material) ? o.material : [o.material]).some(LIT);
      o.receiveShadow = on && lit;
      o.castShadow = on && this.options.casts(o);
    });
  }

  /** Restore every adopted material to its own shader hook. Returns how many changed. */
  private release(): number {
    let n = 0;
    for (const [m, saved] of this.adopted) {
      if (m.defines) {
        delete m.defines.USE_CSM;
        delete m.defines.CSM_CASCADES;
        delete m.defines.CSM_FADE;
      }
      saved.csm = null;
      // Something hooked the material after us (wet ground, snow, sand): our hook stays in the chain, doing nothing.
      if (m.onBeforeCompile === saved.mine) {
        if (saved.hook) m.onBeforeCompile = saved.hook;
        else delete m.onBeforeCompile;
        if (saved.key) m.customProgramCacheKey = saved.key;
        else delete m.customProgramCacheKey;
        this.idle.delete(m);
      } else this.idle.set(m, saved);
      // Compiled programs are kept (no dispose): returning to a level reuses them without a
      // compile. adopt() points the next rig's uniforms at the ones three holds.
      m.needsUpdate = true;
      n++;
    }
    this.adopted.clear();
    return n;
  }

  /**
   * Set up every lit material in the scene for the current cascades, and set cast and
   * receive flags on new meshes. Cheap when nothing is new; call after meshes are added
   * (the showcase calls it every half second). Returns materials newly set up.
   */
  adopt(): number {
    if (this.mode === "none") return 0;
    const on = !!this.level && this.level.cascades > 0;
    let n = 0;
    this.world.scene.traverse((o: any) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const lit = mats.some(LIT);
      if (!this.options.keepFlags) {
        if (o.receiveShadow !== (on && lit)) o.receiveShadow = on && lit;
        const cast = on && this.options.casts(o);
        if (o.castShadow !== cast) o.castShadow = cast;
      }
      if (!this.csm) return;
      for (const m of mats) {
        if (!LIT(m) || this.adopted.has(m)) continue;
        const outer = m.onBeforeCompile, waiting = this.idle.get(m);
        if (waiting) {
          this.csm.setupMaterial(m);
          waiting.csm = m.onBeforeCompile;
          waiting.cascades = this.level!.cascades;
          m.onBeforeCompile = outer;
          const held = this.b.renderer?.properties?.get?.(m)?.uniforms;
          if (held) waiting.csm.call(m, { uniforms: held }, this.b.renderer);
          m.needsUpdate = true;
          this.idle.delete(m);
          this.adopted.set(m, waiting);
          n++;
          continue;
        }
        const own = Object.prototype.hasOwnProperty.call(m, "onBeforeCompile") ? m.onBeforeCompile : null;
        const ownKey = Object.prototype.hasOwnProperty.call(m, "customProgramCacheKey") ? m.customProgramCacheKey : null;
        this.csm.setupMaterial(m);
        const csmHook = m.onBeforeCompile;
        const entry: Hooked = { hook: own, key: ownKey, csm: csmHook, cascades: this.level!.cascades, mine: null };
        entry.mine = m.onBeforeCompile = function (this: any, shader: any, renderer: any) {
          if (own) own.call(this, shader, renderer);
          entry.csm?.call(this, shader, renderer);
        };
        // Programs are cached by this key: keep a material's own hook in it, so the grass
        // (wind) and the ground (no wind) never share a program.
        const base = own ? String(own) : "";
        const baseKey = ownKey ? ownKey.call(m) : "";
        m.customProgramCacheKey = () => `${baseKey}|${base}|${entry.csm ? `csm${entry.cascades}` : ""}`;
        // three caches each material's programs by key and, on a hit, reuses them without
        // running onBeforeCompile, keeping the uniforms object of the material's last compile.
        // Give that object this rig's cascade uniforms now, or a program compiled at an earlier
        // level would read another level's (or no) cascade breaks. A fresh compile runs the hook.
        const held = this.b.renderer?.properties?.get?.(m)?.uniforms;
        if (held) csmHook.call(m, { uniforms: held }, this.b.renderer);
        m.needsUpdate = true;
        this.adopted.set(m, entry);
        n++;
      }
    });
    return n;
  }

  /** Lit materials in the scene that cascades would light more than once. Must be 0. */
  unadopted(): number {
    if (!this.csm) return 0;
    let n = 0;
    const seen = new Set<any>();
    this.world.scene.traverse((o: any) => {
      if (!o.isMesh || !o.visible) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (LIT(m) && !seen.has(m)) {
          seen.add(m);
          if (!this.adopted.has(m) || !m.defines?.USE_CSM) n++;
        }
      }
    });
    return n;
  }

  /** Follow the key light and the camera. Call once a frame, after applySky(). */
  update(): void {
    if (!this.level || this.level.cascades === 0 || this.mode === "none") return;
    const sun = this.world.sunLight;
    const T: Three = this.b.THREE;
    if (this.mode === "single") {
      // Centre the shadow box on the camera's ground point, snapped to texels so edges hold still.
      const p = this.camera.position;
      const step = this.level.far / this.level.size;
      const cx = Math.round(p.x / step) * step, cz = Math.round(p.z / step) * step;
      const dir = new T.Vector3().copy(sun.position).normalize();
      sun.target.position.set(cx, p.y - 20, cz);
      sun.position.copy(sun.target.position).addScaledVector(dir, 800);
      return;
    }
    if (!this.csm) return;
    // A light shines from its position to its target, which a game moves with the player.
    this.csm.lightDirection.copy(sun.position).sub(sun.target?.position ?? ORIGIN).normalize().negate();
    const intensity = sun.intensity;
    for (const l of this.csm.lights) {
      l.intensity = intensity;
      l.color.copy(sun.color);
    }
    this.csm.update();
    this.takeTurns();
  }

  /**
   * The nearest cascade is drawn every frame, the next every second, the others every fourth, never
   * two of those in one frame. What is far away moves little on screen between turns, and a scene of
   * thousands of objects is otherwise drawn once more for each cascade. A cascade is also drawn when
   * the view turned or moved far enough that its old map would no longer reach what is seen.
   */
  private takeTurns(): void {
    const e = this.camera.matrixWorld.elements, n = this.turn++;
    this.csm.lights.forEach((l: any, i: number) => {
      const s = l.shadow, last = this.seen[i], every = i === 0 ? 1 : i === 1 ? 2 : 4;
      const reach = (this.level!.far * (i + 1)) / this.csm.lights.length;
      const moved = !last || last[0]! * e[8] + last[1]! * e[9] + last[2]! * e[10] < 0.9986 || Math.hypot(last[3]! - e[12], last[4]! - e[13], last[5]! - e[14]) > reach * 0.04;
      s.autoUpdate = false;
      if (n % every !== (every === 4 ? (i === 2 ? 1 : 3) : 0) && !moved) return;
      s.needsUpdate = true;
      this.seen[i] = [e[8], e[9], e[10], e[12], e[13], e[14]];
      this.drawn++;
    });
  }

  /** The camera's projection changed (resize, field of view). */
  updateFrustums(): void {
    this.csm?.updateFrustums();
  }

  stats(): { mode: string; level: string; cascades: number; adopted: number; unadopted: number } {
    return { mode: this.mode, level: this.level?.name ?? "none", cascades: this.csm ? this.csm.lights.length : this.level && this.mode === "single" && this.level.cascades ? 1 : 0, adopted: this.adopted.size, unadopted: this.unadopted() };
  }

  dispose(): void {
    if (this.csm) {
      this.csm.remove();
      for (const l of this.csm.lights) l.shadow.map?.dispose();
      this.csm = null;
    }
    this.release();
    this.world.sunLight.visible = true;
    this.flagShadows(false);
  }
}
