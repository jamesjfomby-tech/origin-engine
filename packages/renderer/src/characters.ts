/**
 * People and animals on three.js (slice 47): a Crowd (packages/animation) drawn with GPU
 * instancing and skinning together. three is reached through the backend, never imported.
 *
 *  - One mesh per rig and model (detailed, simple): the number of draws does not grow with the
 *    number of characters. Each character's bones are one row of a float texture; an instance
 *    carries its row, its gear mask and its colour, and the vertex shader does the rest.
 *  - Shadows use the same pose: the meshes carry their own depth material.
 *  - The one case where someone is not drawn: the camera is inside their body. It is counted.
 *  - On WebGPU, or if the shader does not compile, characters are drawn at rest, upright and in
 *    place, without gear, and the reason is recorded. Nobody disappears.
 */
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf } from "./three.ts";
import type { CharacterLevel } from "./visual.ts";
import { Crowd, type CharacterInput, type CrowdView, type PoseContext } from "../../animation/src/characters.ts";
import { rigMesh, type Rig } from "../../animation/src/rigs.ts";

type Three = any;

const SKIN_PARS = /* glsl */ `
attribute vec4 aSkin;
attribute float aGear;
attribute vec2 aWho;
attribute vec3 aOwn;
uniform highp sampler2D tBones;
mat3x4 boneAt(float b) {
  ivec2 at = ivec2(int(b + 0.5) * 3, int(aWho.x + 0.5));
  return mat3x4(texelFetch(tBones, at, 0), texelFetch(tBones, at + ivec2(1, 0), 0), texelFetch(tBones, at + ivec2(2, 0), 0));
}
mat3x4 pose() { mat3x4 a = boneAt(aSkin.x); return aSkin.z > 0.0 ? a * (1.0 - aSkin.z) + boneAt(aSkin.y) * aSkin.z : a; }
bool worn() { return aGear < 0.5 || ((int(aWho.y + 0.5) >> int(aGear - 0.5)) & 1) == 1; }
`;
// Each row of the 3x4 matrix is a column here, so v * M is M applied to v.
const SKIN_POSITION = /* glsl */ `
vec3 transformed = worn() ? vec4(position, 1.0) * pose() : vec3(0.0);`;
const SKIN_NORMAL = /* glsl */ `
vec3 objectNormal = vec4(normal, 0.0) * pose();`;
const SKIN_COLOR = /* glsl */ `
#include <color_vertex>
vColor.rgb *= mix(vec3(1.0), aOwn, aSkin.w);`;

export interface CharacterViewOptions {
  casts?: boolean;
  capacity?: number;
  name?: string;
}

/** The camera is inside this body, where only the inside of a sleeve would show. */
function insideView(c: CharacterInput, view: CrowdView): boolean {
  const s = c.scale ?? 1;
  return Math.hypot(c.x - view.x, c.z - view.z) < 0.75 * s && view.y > c.y - 0.3 && view.y < c.y + 2.1 * s;
}

interface Model {
  mesh: any;
  who: any;
  own: any;
  bodyIndices: number;
}

export class CharacterView {
  mode: "skinned" | "plain" = "skinned";
  /** Why characters are plain, when they are. */
  reason = "";
  readonly group: any;
  readonly crowd: Crowd;
  level: CharacterLevel | null = null;
  readonly stats = { instances: 0, draws: 0, triangles: 0, uploads: 0, /** Sent by the last update that changed a pose. */ bytes: 0, /** Not drawn: the camera was inside them. */ inside: 0 };
  private T: Three;
  private b: ThreeBackend;
  private world: ThreeWorld;
  private texture: any;
  /** Per rig: the detailed model, then the simple one. */
  private models: Model[] = [];
  /** Rows changed since the last draw. */
  private waiting: Uint8Array;
  private warming = false;
  private checking = 3;

  constructor(b: ThreeBackend, world: ThreeWorld, rigs: readonly Rig[], options: CharacterViewOptions = {}) {
    const T = (this.T = b.THREE);
    this.b = b;
    this.world = world;
    const capacity = options.capacity ?? 192;
    this.crowd = new Crowd(rigs, capacity);
    this.waiting = new Uint8Array(capacity);
    this.texture = new T.DataTexture(this.crowd.palette, this.crowd.bones * 3, this.crowd.rows, T.RGBAFormat, T.FloatType);
    this.texture.minFilter = this.texture.magFilter = T.NearestFilter;
    this.texture.needsUpdate = true;
    this.group = new T.Group();
    this.group.name = options.name ?? "characters";
    const plain = b.backend !== "webgl2";
    for (const rig of rigs) for (const simple of [false, true]) {
      const m = rigMesh(rig, simple ? 5 : 10, simple);
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.BufferAttribute(m.position, 3));
      g.setAttribute("normal", new T.BufferAttribute(m.normal, 3));
      g.setAttribute("color", new T.BufferAttribute(m.color, 3));
      g.setAttribute("aSkin", new T.BufferAttribute(m.skin, 4));
      g.setAttribute("aGear", new T.BufferAttribute(m.gear, 1));
      const who = new T.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
      const own = new T.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      who.setUsage(T.DynamicDrawUsage);
      own.setUsage(T.DynamicDrawUsage);
      g.setAttribute("aWho", who);
      g.setAttribute("aOwn", own);
      g.setIndex(new T.BufferAttribute(m.index, 1));
      const mesh = new T.InstancedMesh(g, new T.MeshLambertMaterial({ vertexColors: true }), capacity);
      mesh.name = `${rig.name}${simple ? ", simple" : ""}`;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      mesh.userData.casts = !!options.casts;
      if (!plain) {
        this.skin(mesh.material, "skinned");
        mesh.customDepthMaterial = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
        this.skin(mesh.customDepthMaterial, "skinned-depth");
        // Point lights draw their shadows with this one; only its depth is read, so the same will do.
        mesh.customDistanceMaterial = mesh.customDepthMaterial;
      }
      this.group.add(mesh);
      this.models.push({ mesh, who, own, bodyIndices: m.bodyIndices });
    }
    rootOf(world).add(this.group);
    if (plain) this.fail("Skinned crowds use a GLSL shader, which the WebGPU renderer does not run; characters are drawn at rest.");
  }

  private skin(material: any, key: string): void {
    const bones = { value: this.texture };
    material.onBeforeCompile = (shader: any) => {
      shader.uniforms.tBones = bones;
      shader.vertexShader = SKIN_PARS + shader.vertexShader
        .replace("#include <beginnormal_vertex>", SKIN_NORMAL)
        .replace("#include <begin_vertex>", SKIN_POSITION)
        .replace("#include <color_vertex>", SKIN_COLOR);
    };
    material.customProgramCacheKey = () => `character-${key}`;
  }

  private fail(reason: string): void {
    this.mode = "plain";
    this.reason = reason;
    const T = this.T;
    for (const m of this.models) {
      m.mesh.material.dispose();
      m.mesh.material = new T.MeshLambertMaterial({ vertexColors: true });
      m.mesh.customDepthMaterial = m.mesh.customDistanceMaterial = undefined;
      // Gear is last in the index, so everyone is drawn without it.
      m.mesh.geometry.setDrawRange(0, m.bodyIndices);
      m.mesh.instanceColor = m.own;
    }
  }

  setLevel(level: CharacterLevel): void {
    this.level = level;
    this.checking = 3;
  }

  /** While on, every model draws one invisible instance, so it compiles on the loading screen. */
  warm(on: boolean): void {
    this.warming = on;
    if (!on) return;
    for (const m of this.models) if (!m.mesh.count) {
      m.mesh.instanceMatrix.array.fill(0, 0, 16);
      m.mesh.instanceMatrix.needsUpdate = true;
      m.mesh.count = 1;
    }
  }

  /** One swing of a character's arm. */
  act(id: string | number): void {
    this.crowd.act(id);
  }

  /** Pose and place everyone. Call once a frame, before the draw. */
  update(list: readonly CharacterInput[], view: CrowdView, dt: number, ctx: PoseContext = {}): void {
    if (!this.level) return;
    if (this.mode === "skinned" && this.checking > 0) {
      this.checking--;
      this.check();
    }
    const order = this.crowd.update(list, view, dt, this.level, ctx);
    for (const m of this.models) m.mesh.count = 0;
    this.stats.inside = 0;
    for (const m of order) {
      const c = m.input;
      if (insideView(c, view)) { this.stats.inside++; continue; }
      const model = this.models[c.rig * 2 + (m.detailed ? 0 : 1)]!, i = model.mesh.count++;
      const s = c.scale ?? 1, cos = Math.cos(m.face) * s, sin = Math.sin(m.face) * s, a = model.mesh.instanceMatrix.array, o = i * 16;
      a[o] = cos; a[o + 1] = 0; a[o + 2] = -sin; a[o + 3] = 0;
      a[o + 4] = 0; a[o + 5] = s; a[o + 6] = 0; a[o + 7] = 0;
      a[o + 8] = sin; a[o + 9] = 0; a[o + 10] = cos; a[o + 11] = 0;
      a[o + 12] = c.x; a[o + 13] = c.y; a[o + 14] = c.z; a[o + 15] = 1;
      model.who.array[i * 2] = m.show;
      model.who.array[i * 2 + 1] = c.gear ?? 0;
      model.own.array.set(c.color, i * 3);
    }
    const st = this.stats;
    st.instances = order.length - st.inside;
    st.draws = st.triangles = 0;
    for (const { mesh, who, own, bodyIndices } of this.models) {
      if (mesh.count) {
        for (const at of [mesh.instanceMatrix, who, own]) {
          at.clearUpdateRanges();
          at.addUpdateRange(0, mesh.count * at.itemSize);
          at.needsUpdate = true;
        }
        st.draws++;
        st.triangles += mesh.count * ((this.mode === "plain" ? bodyIndices : mesh.geometry.index.count) / 3);
      } else if (this.warming) {
        mesh.instanceMatrix.array.fill(0, 0, 16);
        mesh.instanceMatrix.needsUpdate = true;
        mesh.count = 1;
      }
    }
    if (this.crowd.dirty.length && this.mode === "skinned") {
      // Only the rows that changed; the baked poses after them never do. A row waits in the list
      // until it is drawn: one that was dropped would leave its character without a pose, unseen.
      const wide = this.crowd.bones * 12, onGpu = !!this.b.renderer?.properties?.get(this.texture)?.__webglTexture;
      // The first upload (or the one after a lost context) is the whole texture.
      if (!onGpu) this.texture.clearUpdateRanges();
      else {
        if (!this.texture.updateRanges.length) this.waiting.fill(0);
        for (const row of this.crowd.dirty) if (!this.waiting[row]) { this.waiting[row] = 1; this.texture.addUpdateRange(row * wide, wide); }
      }
      this.texture.needsUpdate = true;
      st.uploads++;
      st.bytes = this.crowd.dirty.length * wide * 4;
    }
  }

  private check(): void {
    const props = this.b.renderer?.properties;
    if (!props) return;
    for (const { mesh } of this.models) for (const m of [mesh.material, mesh.customDepthMaterial]) {
      const d = m && props.get(m)?.currentProgram?.diagnostics;
      if (d && d.runnable === false) {
        const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
        this.fail(`The character shader did not compile${log ? `: ${log}` : ""}; characters are drawn at rest.`);
        return;
      }
    }
  }

  /** Bytes sent to the GPU when poses change. */
  get paletteBytes(): number {
    return this.crowd.palette.length * 4;
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const { mesh } of this.models) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.customDepthMaterial?.dispose();
      mesh.dispose();
    }
    this.texture.dispose();
  }
}
