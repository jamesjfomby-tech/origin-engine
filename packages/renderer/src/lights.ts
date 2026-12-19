/**
 * Moving lights on three.js (slice 47). three is reached through the backend, never imported.
 *
 *  - "clustered" (WebGL 2): the field's rows and grid go up as two small textures, and every lit
 *    material gets a loop over its own column's list, through the material's own light model, so a
 *    lantern shines on wet rock as the sun does. A few of them cast shadows: three draws
 *    their cube maps, for point lights that stand where they do, and the same loop reads them. At most one map is redrawn in a frame, however often the
 *    scene is drawn, and their number is the same at every level, so no level compiles a shader.
 *  - "clustered" (WebGPU): the same picked lights as three point lights under three's own clustered
 *    lighting. They cast no shadows there, and the reason is recorded.
 *  - "few": the four most important as plain point lights. The baseline uses it, and it is what
 *    remains if the shader does not compile.
 *  - Lights only add light. They move no geometry and hide nothing.
 */
import { LIGHT_CELL, LIGHT_GRID, LightField, MAX_LIGHTS, MAX_SHADOW_LIGHTS, type LightKind, type LightLevel } from "../../lighting/src/lights.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf } from "./three.ts";

const FEW = 4;

const PARS = /* glsl */ `
uniform highp sampler2D tLights;
uniform highp sampler2D tLightGrid;
// Corner of the grid (x, z); 1 while any light is on.
uniform vec3 uLights;`;

const LOOP = /* glsl */ `
#if defined( RE_Direct )
if (uLights.z > 0.5) {
  vec3 litP = cameraPosition + (vec4(geometryPosition, 0.0) * viewMatrix).xyz;
  ivec2 litC = ivec2(floor((litP.xz - uLights.xy) / ${LIGHT_CELL.toFixed(1)}));
  if (all(greaterThanEqual(litC, ivec2(0))) && all(lessThan(litC, ivec2(${LIGHT_GRID})))) {
    vec4 litList = texelFetch(tLightGrid, ivec2(litC.x * 2, litC.y), 0);
    for (int i = 0; i < 8; i++) {
      if (i == 4) litList = texelFetch(tLightGrid, ivec2(litC.x * 2 + 1, litC.y), 0);
      int row = int(litList[i & 3] * 255.0 + 0.5) - 1;
      if (row < 0) break;
      vec4 litAt = texelFetch(tLights, ivec2(0, row), 0);
      vec3 litTo = litAt.xyz - litP;
      float litD = length(litTo);
      if (litD >= litAt.w) continue;
      directLight.direction = normalize((viewMatrix * vec4(litTo, 0.0)).xyz);
      vec4 litColor = texelFetch(tLights, ivec2(1, row), 0);
      directLight.color = litColor.rgb * getDistanceAttenuation(litD, litAt.w, 2.0) * (litColor.a > 0.0 ? min(1.0, litD * litD / (litColor.a * litColor.a)) : 1.0);
      #if defined( USE_SHADOWMAP ) && NUM_POINT_LIGHT_SHADOWS > 1 && ( defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_BASIC ) )
      if (litColor.a < 0.0 && receiveShadow) {
        vec4 litFrom = vec4((vec4(geometryNormal, 0.0) * viewMatrix).xyz * 0.06 - litTo, 1.0);
        if (litColor.a > -1.5) directLight.color *= getPointShadow(pointShadowMap[0], pointLightShadows[0].shadowMapSize, pointLightShadows[0].shadowIntensity, pointLightShadows[0].shadowBias, pointLightShadows[0].shadowRadius, litFrom, pointLightShadows[0].shadowCameraNear, pointLightShadows[0].shadowCameraFar);
        else directLight.color *= getPointShadow(pointShadowMap[1], pointLightShadows[1].shadowMapSize, pointLightShadows[1].shadowIntensity, pointLightShadows[1].shadowBias, pointLightShadows[1].shadowRadius, litFrom, pointLightShadows[1].shadowCameraNear, pointLightShadows[1].shadowCameraFar);
      }
      #endif
      directLight.visible = true;
      RE_Direct(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
    }
  }
}
#endif`;

/** three's own loop runs every point light on every pixel, lit or not (about 1.1 ms a frame for two dark ones in the showcase on the M1 Max). Ours does not, so theirs goes. */
export const THREE_POINT_LOOP = "#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )";

const LIT = (m: any) => !!(m && (m.isMeshLambertMaterial || m.isMeshStandardMaterial || m.isMeshPhongMaterial || m.isMeshToonMaterial));

export interface LightViewOptions {
  /** The usual way: the four most important as plain point lights, no shadows. */
  few?: boolean;
  /** The table of lights; default LIGHT_KINDS. */
  kinds?: readonly LightKind[];
}

export class LightView {
  mode: "clustered" | "few";
  /** Why there are few lights, or no shadows, when that is so. */
  reason = "";
  readonly field: LightField;
  readonly group: any;
  level: LightLevel | null = null;
  readonly uniforms: { tLights: { value: any }; tLightGrid: { value: any }; uLights: { value: any } };
  readonly stats = { materials: 0, shadowDraws: 0, uploadedBytes: 0 };
  private b: ThreeBackend;
  private world: ThreeWorld;
  private own = new Set<any>();
  /** three point lights: shadow places first, or every light under three's clustering, or the few. */
  private lamps: any[] = [];
  private frame = 0;
  private checking = 3;
  private gpu: boolean;
  private gone = false;
  private hooks = new WeakMap<any, { hook: any; key: any; mine: any }>();

  constructor(b: ThreeBackend, world: ThreeWorld, level: LightLevel, options: LightViewOptions = {}) {
    const T = b.THREE;
    this.b = b;
    this.world = world;
    this.field = new LightField(level, options.kinds);
    this.gpu = b.backend !== "webgl2";
    this.mode = options.few ? "few" : "clustered";
    if (options.few) this.reason = "Asked for the usual four lights.";
    const rows = new T.DataTexture(this.field.data, 2, MAX_LIGHTS, T.RGBAFormat, T.FloatType);
    const grid = new T.DataTexture(this.field.grid, LIGHT_GRID * 2, LIGHT_GRID, T.RGBAFormat, T.UnsignedByteType);
    for (const t of [rows, grid]) { t.minFilter = t.magFilter = T.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; }
    this.uniforms = { tLights: { value: rows }, tLightGrid: { value: grid }, uLights: { value: new T.Vector3() } };
    this.group = new T.Group();
    this.group.name = "moving lights";
    rootOf(world).add(this.group);
    if (!options.few && this.gpu) {
      if (T.ClusteredLighting && b.renderer && "lighting" in b.renderer) {
        if (!(b.renderer.lighting instanceof T.ClusteredLighting)) b.renderer.lighting = new T.ClusteredLighting(MAX_LIGHTS, 32, 24, 16);
        this.reason = "WebGPU: three's clustered lighting; its clustered lights cast no shadows.";
      } else {
        this.mode = "few";
        this.reason = "This WebGPU build has no clustered lighting; only the four most important lights are drawn.";
      }
    }
    if (this.mode === "clustered" && !this.gpu) this.adopt();
    this.setLevel(level);
  }

  /** Add the light loop to every lit material in the scene that lacks it. Call before SunShadows adopts a new mesh. */
  adopt(): number {
    if (this.gpu || this.mode !== "clustered") return 0;
    let n = 0;
    this.world.scene.traverse((o: any) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (LIT(m) && !this.own.has(m)) { this.light(m); n++; }
    });
    this.stats.materials = this.own.size;
    return n;
  }

  private light(material: any): void {
    const own = Object.prototype.hasOwnProperty.call(material, "onBeforeCompile") ? material.onBeforeCompile : null;
    const ownKey = Object.prototype.hasOwnProperty.call(material, "customProgramCacheKey") ? material.customProgramCacheKey : null;
    const view = this;
    material.onBeforeCompile = function (shader: any, renderer: any) {
      if (own) own.call(this, shader, renderer);
      // A copy of a lit material brings this hook along and may be given another.
      if (view.mode !== "clustered" || view.gone || shader.fragmentShader.includes(PARS)) return;
      Object.assign(shader.uniforms, view.uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${PARS}`)
        .replace("#include <lights_fragment_begin>", () => view.b.THREE.ShaderChunk.lights_fragment_begin.replace(THREE_POINT_LOOP, "#if 0") + LOOP);
    };
    material.customProgramCacheKey = () => `${ownKey ? ownKey.call(material) : own ? String(own) : ""}|lights-${view.gone ? "gone" : view.mode}`;
    this.hooks.set(material, { hook: own, key: ownKey, mine: material.onBeforeCompile });
    // A program three already has is used again without running the hook, with the uniforms of the last compile.
    const held = this.b.renderer?.properties?.get?.(material)?.uniforms;
    if (held) Object.assign(held, this.uniforms);
    material.needsUpdate = true;
    this.own.add(material);
  }

  setLevel(level: LightLevel): void {
    this.level = level;
    this.checking = 3;
    const T = this.b.THREE, casts = this.mode === "clustered" && !this.gpu;
    this.field.setLevel(this.mode === "few" ? { ...level, lights: Math.min(FEW, level.lights), shadows: 0 } : casts ? level : { ...level, shadows: 0 });
    const want = this.mode === "few" ? FEW : this.gpu ? MAX_LIGHTS : MAX_SHADOW_LIGHTS;
    while (this.lamps.length < want) {
      const l = new T.PointLight(0xffffff, 0, 10, 2);
      if (casts) {
        l.castShadow = true;
        l.shadow.autoUpdate = false;
        l.shadow.camera.near = 0.15;
        l.shadow.bias = -0.003;
        l.shadow.normalBias = 0.06;
        l.shadow.radius = 2;
      }
      this.group.add(l);
      this.lamps.push(l);
    }
    // The number of visible lights is compiled into every material, so it never changes: an unused one is dark.
    this.lamps.forEach((l, i) => {
      l.visible = i < want;
      if (i >= want || (casts && i >= level.shadows)) l.intensity = 0;
      if (!casts || l.shadow.mapSize.x === level.size) return;
      l.shadow.mapSize.set(level.size, level.size);
      l.shadow.map?.depthTexture?.dispose();
      l.shadow.map?.dispose();
      l.shadow.map = null;
    });
    for (const l of this.lamps) if (casts) l.shadow.needsUpdate = true;
  }

  /** Once a frame, after the game has set its lights. */
  update(now: number, dt: number, camera: { position: { x: number; y: number; z: number } }): void {
    if (!this.level) return;
    if (this.mode === "clustered" && !this.gpu && this.checking > 0) { this.checking--; this.check(); }
    const f = this.field, c = camera.position, st = this.stats;
    f.update(now, dt, c.x, c.y, c.z);
    this.frame++;
    st.uploadedBytes = st.shadowDraws = 0;
    const D = f.data;
    const put = (l: any, row: number) => {
      const o = row * 8;
      if (row < 0 || D[o + 3]! <= 0) { l.intensity = 0; return false; }
      l.position.set(D[o]!, D[o + 1]!, D[o + 2]!);
      l.distance = D[o + 3]!;
      l.color.setRGB(D[o + 4]!, D[o + 5]!, D[o + 6]!);
      l.intensity = 1;
      return true;
    };
    if (this.mode === "few" || this.gpu) {
      let n = 0;
      for (let row = 0; row < MAX_LIGHTS && n < this.lamps.length; row++) if (D[row * 8 + 3]! > 0) put(this.lamps[n++], row);
      for (; n < this.lamps.length; n++) this.lamps[n].intensity = 0;
      return;
    }
    const u = this.uniforms;
    u.uLights.value.set(f.origin[0], f.origin[1], f.stats.reaching > 0 ? 1 : 0);
    if (f.stats.shown > 0) { u.tLights.value.needsUpdate = true; st.uploadedBytes += D.byteLength; }
    if (f.gridChanged) { u.tLightGrid.value.needsUpdate = true; st.uploadedBytes += f.grid.byteLength; }
    // New places first; otherwise they take turns.
    const turn = Math.floor(this.frame / this.level.every) % Math.max(1, f.places.length), due = this.frame % this.level.every === 0;
    let drawn = false;
    f.places.forEach((p, i) => {
      const l = this.lamps[i], on = put(l, p.row), fresh = p.row >= 0 && l.userData.row !== p.row;
      if (p.row < 0) l.userData.row = -1;
      // Until its first map is drawn, a light just handed a place casts nothing.
      const draw = on && !drawn && (fresh || (due && i === turn && !f.places.some((q, k) => q.row >= 0 && this.lamps[k].userData.row !== q.row)));
      if (draw) { l.shadow.needsUpdate = true; l.userData.row = p.row; drawn = true; st.shadowDraws++; }
      l.shadow.intensity = l.userData.row === p.row ? p.strength : 0;
    });
  }

  private check(): void {
    const props = this.b.renderer?.properties;
    if (!props) return;
    for (const m of this.own) {
      const d = props.get(m)?.currentProgram?.diagnostics;
      if (!d || d.runnable !== false) continue;
      const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
      this.mode = "few";
      this.reason = `The light shader did not compile${log ? `: ${log}` : ""}; only the four most important lights are drawn, without shadows.`;
      for (const l of this.lamps) { l.castShadow = false; l.shadow.map?.dispose(); l.shadow.map = null; }
      for (const q of this.own) q.needsUpdate = true;
      this.setLevel(this.level!);
      return;
    }
  }

  /** Bytes the shadow maps hold on the GPU. */
  get bytes(): number {
    return this.mode === "clustered" && !this.gpu && this.level ? this.level.shadows * this.level.size ** 2 * 6 * 8 : 0;
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    // The game's materials get their own shader back.
    this.gone = true;
    for (const m of this.own) {
      const was = this.hooks.get(m);
      // Hooked again after us: our hook stays in the chain, doing nothing.
      if (was && m.onBeforeCompile === was.mine) {
        if (was.hook) m.onBeforeCompile = was.hook; else delete m.onBeforeCompile;
        if (was.key) m.customProgramCacheKey = was.key; else delete m.customProgramCacheKey;
      }
      m.needsUpdate = true;
    }
    for (const l of this.lamps) l.dispose();
    this.uniforms.tLights.value.dispose();
    this.uniforms.tLightGrid.value.dispose();
  }
}
