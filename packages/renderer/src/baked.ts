/**
 * A game's own characters in the GPU crowd (slice 63).
 *
 * bakeModel() takes any posed three.js object (rigid parts, instanced parts, skinned meshes), plays
 * the game's own animations through it and writes down where every part is in every frame. Parts
 * that always move together become one. BakedCrowd then draws any number of them in two draws a
 * model: an instance carries its place, its two clips and how far it is between them, and the
 * vertex shader reads the pose. Nothing is posed on the page, so a character costs the page the
 * same whatever its skeleton.
 *
 *  - Feet meet a slope: what stands low in the model follows the ground under it, what is high stays
 *    level. An animal's body follows as a whole.
 *  - The simple model is the first part of the same index, largest pieces first, so both share their
 *    buffers.
 *  - On WebGPU, or if the shader does not compile, everyone stands at rest in place, and the reason
 *    is recorded.
 */
import { RIM_LIGHT, RIM_PARS, type RimLight } from "./rim.ts";
import type { ThreeBackend, ThreeWorld } from "./three.ts";
import { rootOf } from "./three.ts";
import type { BakedLevel } from "./visual.ts";

type Three = any;

export interface BakeClip {
  name: string;
  /** Length of one cycle, s. */
  seconds: number;
  /** Metres covered in one cycle at scale 1: the pose then follows the ground covered, so feet do not slide. 0 or absent: it follows time. */
  stride?: number;
  /** Poses written down in one cycle. */
  frames?: number;
  /** A one-time action holds its last pose; a cycle starts over. */
  once?: boolean;
  /** Put the model in its pose at `t`, 0 to 1. */
  pose(t: number): void;
}

export interface BakeOptions {
  name: string;
  clips: readonly BakeClip[];
  /** Leave a mesh out: effects, lanterns, name plates. */
  include?: (mesh: any) => boolean;
  /** Pieces smaller than this in every direction are left out, m. */
  smallest?: number;
  /** A mesh whose colour each character brings (cloth, coat): multiplied with CrowdInput.color. */
  own?: (mesh: any) => boolean;
  /** Share of the surface the simple model keeps. */
  simple?: number;
  /** An animal's whole body follows a slope; a person's feet do, up to the hips at this height, m. */
  hips?: number;
}

export interface BakedModel {
  name: string;
  clips: { name: string; row: number; frames: number; seconds: number; stride: number; once: boolean }[];
  parts: number;
  rows: number;
  /** Rows of parts x 3 x 4 floats. */
  palette: Float32Array;
  position: Float32Array;
  normal: Float32Array;
  color: Float32Array;
  /** Part, second part, weight of the second, and 1 where the character's own colour shows or -1 where the piece glows. */
  skin: Float32Array;
  index: Uint32Array;
  /** Indices of the simple model, from the start. */
  simple: number;
  hips: number;
  radius: number;
  height: number;
}

interface Source {
  at(out: any): void;
  frames: Float32Array;
  part: number;
}

const GROW = 1.0001;

/**
 * Write down a game's character. The object is left as the last clip posed it; its geometry and
 * materials are only read. Textures are not: a piece takes its material's and vertices' colours.
 */
export function bakeModel(T: Three, root: any, o: BakeOptions): BakedModel {
  const steps = bakeSteps(T, root, o);
  for (;;) { const s = steps.next(); if (s.done) return s.value; }
}

/** The same in small steps, for a game that bakes while it runs: call next() until it is done, as time allows. Nothing else may pose the object meanwhile. */
export const bakeSteps = (T: Three, root: any, o: BakeOptions): Generator<void, BakedModel> => baking(T, root, o);

function* baking(T: Three, root: any, o: BakeOptions): Generator<void, BakedModel> {
  if (!o.clips.length) throw new Error(`"${o.name}" needs at least one clip to bake.`);
  const inverse = new T.Matrix4(), m = new T.Matrix4(), n = new T.Matrix4();
  const clips = o.clips.map((c) => ({ c, frames: Math.max(1, Math.round(c.frames ?? 16)) }));
  let rows = 0;
  const table = clips.map(({ c, frames }) => { const row = rows; rows += frames + 1; return { name: c.name, row, frames, seconds: Math.max(0.05, c.seconds), stride: c.stride ?? 0, once: !!c.once }; });
  const settle = () => { root.updateMatrixWorld(true); inverse.copy(root.matrixWorld).invert(); };
  clips[0]!.c.pose(0);
  settle();

  // ---- what there is to draw, and what moves it
  const sources: Source[] = [], pieces: { mesh: any; instance: number; bones: Map<number, number> | null; source: number; size: number; own: boolean }[] = [];
  const source = (at: Source["at"]) => { sources.push({ at, frames: new Float32Array(rows * 16), part: -1 }); return sources.length - 1; };
  const seen = (x: any) => { for (let p = x; p; p = p === root ? null : p.parent) if (!p.visible) return false; return true; };
  root.traverse((x: any) => {
    if (!x.isMesh || !x.geometry?.attributes?.position || !seen(x) || (o.include && !o.include(x))) return;
    const g = x.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const size = g.boundingBox.getSize(new T.Vector3()), own = !!o.own?.(x);
    if (x.isSkinnedMesh) {
      const bones = new Map<number, number>(), idx = g.attributes.skinIndex, w = g.attributes.skinWeight;
      for (let i = 0; i < idx.count; i++) for (let k = 0; k < 4; k++) {
        const b = idx.getComponent(i, k);
        if (w.getComponent(i, k) > 0 && !bones.has(b)) bones.set(b, source((out) => out.multiplyMatrices(x.skeleton.bones[b].matrixWorld, x.skeleton.boneInverses[b]).multiply(x.bindMatrix).premultiply(inverse)));
      }
      pieces.push({ mesh: x, instance: -1, bones, source: -1, size: size.length(), own });
      return;
    }
    const count = x.isInstancedMesh ? x.count : 1;
    for (let i = 0; i < count; i++) {
      if (x.isInstancedMesh) x.getMatrixAt(i, n); else n.identity();
      const s = new T.Vector3().setFromMatrixScale(m.multiplyMatrices(x.matrixWorld, n).premultiply(inverse)), big = Math.max(size.x * s.x, size.y * s.y, size.z * s.z);
      if (big < (o.smallest ?? 0)) continue;
      pieces.push({ mesh: x, instance: x.isInstancedMesh ? i : -1, bones: null, size: big, own, source: source((out) => {
        out.copy(x.matrixWorld);
        if (x.isInstancedMesh) { x.getMatrixAt(i, n); out.multiply(n); }
        out.premultiply(inverse);
      }) });
    }
  });
  if (!pieces.length) throw new Error(`"${o.name}" has nothing to draw: no visible mesh was found under it.`);

  // ---- where everything is in every frame
  for (const [i, { c, frames }] of clips.entries()) {
    for (let f = 0; f <= frames; f++) {
      // The row after the last is the first again, so the shader can always read on by one.
      c.pose(c.once ? f / frames : (f % frames) / frames);
      settle();
      for (const s of sources) { s.at(m); s.frames.set(m.elements, (table[i]!.row + f) * 16); }
      yield;
    }
  }

  // ---- movement from the pose at rest; what moves alike is one part
  const rest: any[] = [], parts: Float32Array[] = [], buckets = new Map<string, number[]>();
  for (const [i, s] of sources.entries()) {
    if (i % 32 === 31) yield;
    let ref = -1;
    for (let r = 0; r < rows && ref < 0; r++) if (Math.abs(m.fromArray(s.frames, r * 16).determinant()) > 1e-12) ref = r;
    const base = ref < 0 ? new T.Matrix4() : new T.Matrix4().fromArray(s.frames, ref * 16), back = base.clone().invert(), move = new Float32Array(rows * 12);
    rest.push(base);
    for (let r = 0; r < rows; r++) {
      const e = m.fromArray(s.frames, r * 16).multiply(back).elements;
      for (let j = 0; j < 3; j++) for (let k = 0; k < 4; k++) move[r * 12 + j * 4 + k] = e[k * 4 + j];
    }
    const mid = Math.floor(rows / 2) * 12, key = [0, 5, 10, 3, 7].map((k) => Math.round(move[mid + k]! * 20)).join();
    let found = -1;
    // A value on the edge of a bucket may miss its twin: that costs one part, not a wrong pose.
    for (const p of buckets.get(key) ?? []) if (parts[p]!.every((v, i) => Math.abs(v - move[i]!) < 2e-3)) { found = p; break; }
    if (found < 0) { found = parts.push(move) - 1; const b = buckets.get(key); if (b) b.push(found); else buckets.set(key, [found]); }
    s.part = found;
  }
  const palette = new Float32Array(rows * parts.length * 12);
  parts.forEach((p, i) => { for (let r = 0; r < rows; r++) palette.set(p.subarray(r * 12, r * 12 + 12), (r * parts.length + i) * 12); });

  // ---- one geometry, largest pieces first
  pieces.sort((a, b) => b.size - a.size);
  const pos: number[] = [], nor: number[] = [], col: number[] = [], skin: number[] = [], idx: number[] = [], areas: number[] = [];
  const v = new T.Vector3(), q = new T.Vector3(), normalAt = new T.Matrix3(), c = new T.Color(), tint = new T.Color(), grey = new T.Color(0.8, 0.8, 0.8);
  for (const [k, p] of pieces.entries()) {
    if (k % 24 === 23) yield;
    const g = p.mesh.geometry, P = g.attributes.position, C = g.attributes.color, N = g.attributes.normal, first = pos.length / 3, list = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    const matrix = p.bones ? m.copy(p.mesh.bindMatrix) : rest[p.source];
    if (!N) g.computeVertexNormals();
    const normals = N ?? g.attributes.normal;
    const of = new Uint8Array(P.count);
    for (const r of g.groups ?? []) if (list.length > 1) for (let i = r.start; i < r.start + r.count && i < (g.index?.count ?? P.count); i++) of[g.index ? g.index.getX(i) : i] = r.materialIndex ?? 0;
    tint.setRGB(1, 1, 1);
    if (p.instance >= 0 && p.mesh.instanceColor) p.mesh.getColorAt(p.instance, tint);
    if (!p.bones) normalAt.getNormalMatrix(matrix);
    const reach = p.bones ? null : matrix;
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i);
      q.fromBufferAttribute(normals, i);
      let a = 0, b = 0, w = 0;
      if (p.bones) {
        // The two strongest bones hold the vertex; its place at rest is where all of them put it.
        const bi = g.attributes.skinIndex, bw = g.attributes.skinWeight, by = [0, 1, 2, 3].map((k) => [bw.getComponent(i, k) as number, bi.getComponent(i, k) as number] as const).filter((x) => x[0] > 0).sort((x, y) => y[0] - x[0]);
        const s0 = sources[p.bones.get(by[0]?.[1] ?? bi.getX(i)) ?? p.bones.values().next().value!]!, s1 = by[1] ? sources[p.bones.get(by[1][1])!]! : s0;
        a = s0.part; b = s1.part; w = by[1] ? by[1][0] / (by[0]![0] + by[1][0]) : 0;
        const r = rest[sources.indexOf(s0)];
        v.applyMatrix4(r);
        q.applyMatrix3(normalAt.getNormalMatrix(r));
      } else {
        a = b = sources[p.source]!.part;
        v.applyMatrix4(reach);
        q.applyMatrix3(normalAt);
      }
      q.normalize();
      pos.push(v.x, v.y, v.z);
      nor.push(q.x, q.y, q.z);
      // Unlit materials and strong emission shine by themselves, in the dark too: lantern glass, eyes, gems.
      const made = list[of[i]!], shines = made?.emissive ? (made.emissiveIntensity ?? 1) * Math.max(made.emissive.r, made.emissive.g, made.emissive.b) > 0.35 : !!made?.isMeshBasicMaterial;
      if (shines && made.emissive) c.copy(made.emissive).multiplyScalar(made.emissiveIntensity ?? 1);
      else c.copy(made?.color ?? grey).multiply(tint);
      if (C) col.push(c.r * C.getX(i), c.g * C.getY(i), c.b * C.getZ(i)); else col.push(c.r, c.g, c.b);
      skin.push(a, b, w, shines ? -1 : p.own ? 1 : 0);
    }
    const turned = !p.bones && matrix.determinant() < 0, count = g.index?.count ?? P.count;
    let area = 0;
    for (let i = 0; i + 2 < count; i += 3) {
      const t = [i, i + 1, i + 2].map((k) => first + (g.index ? g.index.getX(k) : k)) as [number, number, number];
      if (turned) idx.push(t[0], t[2], t[1]); else idx.push(...t);
      const at = (k: number) => [pos[t[k]! * 3]!, pos[t[k]! * 3 + 1]!, pos[t[k]! * 3 + 2]!] as const, [A, B, D] = [at(0), at(1), at(2)];
      area += Math.hypot((B[1] - A[1]) * (D[2] - A[2]) - (B[2] - A[2]) * (D[1] - A[1]), (B[2] - A[2]) * (D[0] - A[0]) - (B[0] - A[0]) * (D[2] - A[2]), (B[0] - A[0]) * (D[1] - A[1]) - (B[1] - A[1]) * (D[0] - A[0])) / 2;
    }
    areas.push(area);
  }
  const goal = areas.reduce((a, b) => a + b, 0) * (o.simple ?? 0.86);
  let sum = 0, simple = 0;
  for (let i = 0; i < pieces.length && sum < goal; i++) { sum += areas[i]!; const g = pieces[i]!.mesh.geometry, k = g.index?.count ?? g.attributes.position.count; simple += k - (k % 3); }
  let radius = 0, height = 0;
  for (let i = 0; i < pos.length; i += 3) { radius = Math.max(radius, Math.hypot(pos[i]!, pos[i + 1]!, pos[i + 2]!)); height = Math.max(height, pos[i + 1]!); }
  return {
    name: o.name, clips: table, parts: parts.length, rows, palette, position: new Float32Array(pos), normal: new Float32Array(nor), color: new Float32Array(col),
    skin: new Float32Array(skin), index: new Uint32Array(idx), simple, hips: o.hips ?? 1e4, radius: radius * GROW, height,
  };
}

export interface CrowdInput {
  id: string | number;
  /** Which model, by its place in the list or its name. */
  model: number | string;
  /** A clip's name. Absent: by speed, the last clip with a stride that is slower than it, or the first. */
  clip?: string;
  /** 0 to 1 in the clip. Absent: it follows the ground covered, or time. */
  phase?: number;
  /** m/s over the ground; measured from where it was, when absent. */
  speed?: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale?: number;
  color?: readonly [number, number, number];
  /** Only its shadow is drawn: for one whose body the game draws itself, up close, without paying for its many pieces again in every shadow map. */
  shadowOnly?: boolean;
}

interface Play { clip: number; phase: number; from: number; fromPhase: number; fade: number; x: number; z: number; speed: number; seen: number }
interface Draw { mesh: any; play: any; slope: any; own: any; simple: boolean; most: number }
interface Entry { model: BakedModel; texture: any; draws: [Draw, Draw] }

export interface BakedCrowdOptions {
  /** Most characters of one model at once, at each of its two detail levels. */
  capacity?: number;
  casts?: boolean;
  name?: string;
  /** The game's own material for them; it must show vertex colours. Default: MeshLambertMaterial. */
  material?: () => any;
  /** An edge of sky light on everyone, shared with the game's own characters. */
  rim?: RimLight;
}

const PARS = /* glsl */ `
attribute vec4 bSkin;
attribute vec3 bPlay;
attribute vec3 bSlope;
attribute vec3 bOwn;
uniform highp sampler2D tBaked;
mat3x4 bakedAt(int part, int row) {
  ivec2 at = ivec2(part * 3, row);
  return mat3x4(texelFetch(tBaked, at, 0), texelFetch(tBaked, at + ivec2(1, 0), 0), texelFetch(tBaked, at + ivec2(2, 0), 0));
}
mat3x4 bakedRow(int part, float row) { int r = int(row); float f = fract(row); return bakedAt(part, r) * (1. - f) + bakedAt(part, r + 1) * f; }
mat3x4 bakedPart(float part) {
  int p = int(part + .5);
  mat3x4 a = bakedRow(p, bPlay.x);
  return bPlay.z > 0. ? a * (1. - bPlay.z) + bakedRow(p, bPlay.y) * bPlay.z : a;
}
mat3x4 baked() { mat3x4 a = bakedPart(bSkin.x); return bSkin.z > 0. ? a * (1. - bSkin.z) + bakedPart(bSkin.y) * bSkin.z : a; }
`;
// bSlope is the rise of the ground per metre along the model's own x and z, and the height of the hips.
const POSITION = /* glsl */ `
vec3 transformed = vec4(position, 1.) * baked();
transformed.y += dot(transformed.xz, bSlope.xy) * (1. - smoothstep(bSlope.z * .25, bSlope.z, transformed.y));`;

const steep = (v: number) => (v < -0.7 ? -0.7 : v > 0.7 ? 0.7 : v);

export class BakedCrowd {
  mode: "baked" | "plain" = "baked";
  reason = "";
  readonly group: any;
  level: BakedLevel | null = null;
  readonly stats = { instances: 0, detailed: 0, draws: 0, triangles: 0, ms: 0 };
  private b: ThreeBackend;
  private T: Three;
  private list: (Entry | null)[] = [];
  private plays = new Map<string | number, Play>();
  private names = new Map<string, number>();
  private ticks = 0;
  private checking = 3;
  private options: BakedCrowdOptions;

  constructor(b: ThreeBackend, world: ThreeWorld, models: readonly BakedModel[], options: BakedCrowdOptions = {}) {
    const T = (this.T = b.THREE);
    this.b = b;
    this.options = options;
    this.group = new T.Group();
    this.group.name = options.name ?? "baked characters";
    for (const m of models) this.add(m);
    rootOf(world).add(this.group);
    if (b.backend !== "webgl2") this.fail("Baked crowds use a GLSL shader, which the WebGPU renderer does not run; characters stand at rest.");
  }

  /** The models it knows, by their place in the list; a place whose model was removed is null. */
  get models(): readonly (BakedModel | null)[] {
    return this.list.map((e) => e && e.model);
  }

  has(name: string): boolean {
    return this.names.has(name);
  }

  /** Another kind of character, while the game runs. All share one shader, so nothing compiles. Returns its place in the list. */
  add(model: BakedModel, capacity = this.options.capacity ?? 400): number {
    if (this.names.has(model.name)) throw new Error(`The crowd already has a model "${model.name}".`);
    const T = this.T, b = this.b, options = this.options;
    {
      const draws: Draw[] = [], texture = new T.DataTexture(model.palette, model.parts * 3, model.rows, T.RGBAFormat, T.FloatType);
      texture.minFilter = texture.magFilter = T.NearestFilter;
      texture.needsUpdate = true;
      const shared = { position: [model.position, 3], normal: [model.normal, 3], color: [model.color, 3], bSkin: [model.skin, 4] } as const;
      const attributes = Object.fromEntries(Object.entries(shared).map(([k, [a, n]]) => [k, new T.BufferAttribute(a, n)])), index = new T.BufferAttribute(model.index, 1);
      for (const simple of [false, true]) {
        const g = new T.BufferGeometry();
        for (const [k, a] of Object.entries(attributes)) g.setAttribute(k, a);
        g.setIndex(index);
        if (simple) g.setDrawRange(0, model.simple);
        const inst = (n: number) => { const a = new T.InstancedBufferAttribute(new Float32Array(capacity * n), n); a.setUsage(T.DynamicDrawUsage); return a; };
        const play = inst(3), slope = inst(3), own = inst(3);
        g.setAttribute("bPlay", play);
        g.setAttribute("bSlope", slope);
        g.setAttribute("bOwn", own);
        const mesh = new T.InstancedMesh(g, this.mode === "plain" ? new T.MeshLambertMaterial({ vertexColors: true }) : this.options.material?.() ?? new T.MeshLambertMaterial({ vertexColors: true }), capacity);
        mesh.name = `${model.name}${simple ? ", simple" : ""}`;
        mesh.count = 0;
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
        mesh.userData.casts = !!options.casts;
        if (this.mode === "plain") mesh.instanceColor = own;
        else if (b.backend === "webgl2") {
          this.hook(mesh.material, texture, true);
          mesh.customDepthMaterial = mesh.customDistanceMaterial = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
          this.hook(mesh.customDepthMaterial, texture, false);
        }
        this.group.add(mesh);
        draws.push({ mesh, play, slope, own, simple, most: capacity });
      }
      // A place left by a model that went is used again.
      const free = this.list.indexOf(null), at = free < 0 ? this.list.length : free;
      this.list[at] = { model, texture, draws: draws as [Draw, Draw] };
      this.names.set(model.name, at);
      return at;
    }
  }

  /** Forget a kind of character nobody is any more. */
  remove(name: string): void {
    const at = this.names.get(name), e = at === undefined ? null : this.list[at];
    if (!e) return;
    this.names.delete(name);
    this.list[at!] = null;
    this.drop(e);
  }

  private drop(e: Entry): void {
    for (const { mesh } of e.draws) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.customDepthMaterial?.dispose();
      mesh.dispose();
    }
    e.texture.dispose();
  }

  private *drawn(): Generator<Draw> {
    for (const e of this.list) if (e) yield* e.draws;
  }

  private hook(m: any, texture: any, lit: boolean): void {
    m.onBeforeCompile = (s: any) => {
      s.uniforms.tBaked = { value: texture };
      s.vertexShader = PARS + s.vertexShader.replace("#include <beginnormal_vertex>", "vec3 objectNormal = vec4(normal, 0.) * baked();").replace("#include <begin_vertex>", POSITION)
        .replace("#include <color_vertex>", "#include <color_vertex>\nvColor.rgb *= mix(vec3(1.), bOwn, max(bSkin.w, 0.));" + (lit ? "\nvShine = max(-bSkin.w, 0.);" : ""));
      if (lit) {
        s.vertexShader = "varying float vShine;\n" + s.vertexShader;
        s.fragmentShader = "varying float vShine;\n" + s.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vShine;\ndiffuseColor.rgb *= 1. - vShine;");
      }
      const rim = this.options.rim;
      if (lit && rim) {
        s.uniforms.uRim = rim.uniform;
        s.fragmentShader = RIM_PARS + s.fragmentShader.replace("#include <opaque_fragment>", RIM_LIGHT);
      }
      // Nobody's own colour is negative: that marks one who is here for the shadow only.
      if (lit) s.vertexShader = s.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\nif (bOwn.x < 0.) gl_Position = vec4(0., 0., 2., 1.);");
    };
    m.customProgramCacheKey = () => `baked-crowd-${lit ? (this.options.rim ? "rim" : "lit") : "depth"}`;
  }

  private fail(reason: string): void {
    this.mode = "plain";
    this.reason = reason;
    for (const { mesh, own } of this.drawn()) {
      mesh.material.dispose();
      mesh.material = new this.T.MeshLambertMaterial({ vertexColors: true });
      mesh.customDepthMaterial = mesh.customDistanceMaterial = undefined;
      mesh.instanceColor = own;
    }
  }

  setLevel(level: BakedLevel): void {
    this.level = level;
    this.checking = 3;
  }

  clipOf(model: BakedModel, c: CrowdInput, speed: number): number {
    if (c.clip !== undefined) { const i = model.clips.findIndex((x) => x.name === c.clip); if (i >= 0) return i; }
    if (speed < 0.15) return 0;
    let best = 0, pace = 0;
    model.clips.forEach((x, i) => { const p = x.stride / x.seconds; if (p > 0 && (!best || (p <= speed * 1.45 && p > pace))) { best = i; pace = p; } });
    return best;
  }

  /** Place everyone. Call once a frame, before the draw. `ground` is the height feet stand on. */
  update(list: readonly CrowdInput[], view: { x: number; z: number }, dt: number, ground?: (x: number, z: number) => number): void {
    const t0 = performance.now(), L = this.level;
    if (!L) return;
    if (this.mode === "baked" && this.checking > 0) { this.checking--; this.check(); }
    const tick = ++this.ticks;
    for (const e of this.list) if (e) e.draws[0].mesh.count = e.draws[1].mesh.count = 0;
    let detailed = 0, told = 0;
    for (const c of list) {
      const at = typeof c.model === "string" ? this.names.get(c.model) : c.model, entry = this.list[at ?? -1], model = entry?.model;
      if (!entry || !model) throw new Error(`The crowd has no model "${c.model}". It knows: ${[...this.names.keys()].join(", ")}.`);
      let p = this.plays.get(c.id);
      const away = Math.hypot(c.x - view.x, c.z - view.z), s = c.scale ?? 1;
      if (!p) this.plays.set(c.id, (p = { clip: -1, phase: typeof c.id === "number" ? (c.id * 0.618) % 1 : 0, from: 0, fromPhase: 0, fade: 0, x: c.x, z: c.z, speed: 0, seen: tick }));
      const moved = Math.hypot(c.x - p.x, c.z - p.z), real = dt > 0 && moved < 12 ? moved / dt : 0;
      p.speed += ((c.speed ?? real) - p.speed) * (c.speed !== undefined ? 1 : Math.min(1, dt * 8));
      p.x = c.x; p.z = c.z; p.seen = tick;
      const clip = this.clipOf(model, c, p.speed);
      if (clip !== p.clip) {
        if (p.clip >= 0) { p.from = p.clip; p.fromPhase = p.phase; p.fade = 1; if (model.clips[clip]!.once) p.phase = 0; }
        p.clip = clip;
      }
      const k = model.clips[clip]!;
      const on = (x: typeof k, v: number) => { const next = v + (x.stride ? (p!.speed * dt) / (x.stride * s) : dt / x.seconds); return x.once ? Math.min(1, next) : next - Math.floor(next); };
      p.phase = c.phase !== undefined ? c.phase - (k.once && c.phase >= 1 ? 0 : Math.floor(c.phase)) : on(k, p.phase);
      if (p.fade > 0) { p.fade = Math.max(0, p.fade - dt / 0.22); p.fromPhase = on(model.clips[p.from]!, p.fromPhase); }
      const near = away < L.near && detailed < L.maxNear;
      const d = entry.draws[near ? 0 : 1], i = d.mesh.count;
      if (i >= d.most) { told++; continue; }
      if (near) detailed++;
      d.mesh.count++;
      const cos = Math.cos(c.yaw), sin = Math.sin(c.yaw), a = d.mesh.instanceMatrix.array, o = i * 16;
      a[o] = cos * s; a[o + 1] = 0; a[o + 2] = -sin * s; a[o + 3] = 0;
      a[o + 4] = 0; a[o + 5] = s; a[o + 6] = 0; a[o + 7] = 0;
      a[o + 8] = sin * s; a[o + 9] = 0; a[o + 10] = cos * s; a[o + 11] = 0;
      a[o + 12] = c.x; a[o + 13] = c.y; a[o + 14] = c.z; a[o + 15] = 1;
      const row = (x: typeof k, v: number) => x.row + Math.min(x.frames - 1e-4, v * x.frames), P = d.play.array, j = i * 3;
      P[j] = row(k, p.phase);
      P[j + 1] = p.fade > 0 ? row(model.clips[p.from]!, p.fromPhase) : 0;
      P[j + 2] = p.fade > 0 ? p.fade * p.fade * (3 - 2 * p.fade) : 0;
      const S = d.slope.array;
      if (ground && away < L.feet) {
        // Rise per metre ahead and to the side, under this body.
        const r = Math.max(0.35, Math.min(1.1, model.radius * 0.45)) * s, gx = (ground(c.x + r, c.z) - ground(c.x - r, c.z)) / (2 * r), gz = (ground(c.x, c.z + r) - ground(c.x, c.z - r)) / (2 * r);
        S[j] = steep(gx * cos - gz * sin);
        S[j + 1] = steep(gx * sin + gz * cos);
      } else S[j] = S[j + 1] = 0;
      S[j + 2] = model.hips;
      const C = d.own.array, q = c.color;
      C[j] = c.shadowOnly ? -1 : q ? q[0] : 1; C[j + 1] = q ? q[1] : 1; C[j + 2] = q ? q[2] : 1;
    }
    if (tick % 120 === 0) for (const [id, p] of this.plays) if (tick - p.seen > 240) this.plays.delete(id);
    const st = this.stats;
    st.instances = list.length - told; st.detailed = detailed; st.draws = st.triangles = 0;
    for (const e of this.list) if (e) for (const d of e.draws) {
      const { mesh } = d, { model } = e;
      // An empty one is not a draw, but three would still set it up as one, in every shadow map too.
      mesh.visible = mesh.count > 0;
      if (!mesh.count) continue;
      for (const x of [mesh.instanceMatrix, d.play, d.slope, d.own]) { x.clearUpdateRanges(); x.addUpdateRange(0, mesh.count * x.itemSize); x.needsUpdate = true; }
      st.draws++;
      st.triangles += (mesh.count * (d.simple ? model.simple : model.index.length)) / 3;
    }
    st.ms = performance.now() - t0;
  }

  private check(): void {
    for (const { mesh } of this.drawn()) for (const m of [mesh.material, mesh.customDepthMaterial]) {
      const d = m && this.b.renderer?.properties?.get(m)?.currentProgram?.diagnostics;
      if (d && d.runnable === false) {
        const log = (d.vertexShader?.log || d.fragmentShader?.log || d.programLog || "").toString().trim().split("\n")[0];
        return this.fail(`The crowd's shader did not compile${log ? `: ${log}` : ""}; characters stand at rest.`);
      }
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const e of this.list) if (e) this.drop(e);
    this.list = [];
    this.names.clear();
  }
}
