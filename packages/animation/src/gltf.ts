/**
 * Reads the part of glTF 2.0 (.glb) a skinned character needs: meshes, one skin, colours and clips.
 * Plain data in, plain data out; no host, no three.js. Anything wrong with the file throws an error
 * that says what, so the caller can fall back and record the reason.
 */

export interface GltfClip {
  name: string;
  duration: number;
  /** Channels by node: rotation (4 floats a key) or translation (3). */
  channels: { node: number; path: "rotation" | "translation"; times: Float32Array; values: Float32Array; step: boolean }[];
}
export interface GltfMesh {
  name: string;
  position: Float32Array;
  normal: Float32Array;
  /** Linear r, g, b: material colour times vertex colour. */
  color: Float32Array;
  /** Own-colour share from the _TINT attribute, or 0. */
  tint: Float32Array;
  /** Four joints and weights a vertex. */
  joints: Uint16Array;
  weights: Float32Array;
  index: Uint32Array;
}
export interface GltfCharacter {
  nodes: { name: string; parent: number; translation: number[]; rotation: number[]; scale: number[] }[];
  /** Node of each joint of the skin. */
  joints: number[];
  /** Column-major 4×4 a joint. */
  inverseBind: Float32Array;
  meshes: GltfMesh[];
  clips: GltfClip[];
}

const SIZE: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const FULL: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

export function readGlb(bytes: Uint8Array): GltfCharacter {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error("it is not a .glb file");
  if (view.getUint32(4, true) !== 2) throw new Error(`it is glTF version ${view.getUint32(4, true)}, not 2`);
  if (view.getUint32(8, true) > bytes.length) throw new Error(`it is cut short: ${bytes.length} of ${view.getUint32(8, true)} bytes`);
  let json: any = null, bin = -1, binLength = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = view.getUint32(at, true), type = view.getUint32(at + 4, true);
    if (at + 8 + length > bytes.length) throw new Error("a chunk runs past the end of the file");
    if (type === 0x4e4f534a) {
      let text = "";
      for (let i = at + 8; i < at + 8 + length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, Math.min(i + 8192, at + 8 + length)));
      try { json = JSON.parse(text); } catch { throw new Error("its description is not valid JSON"); }
    } else if (type === 0x004e4942) { bin = at + 8; binLength = length; }
    at += 8 + length + ((4 - (length % 4)) % 4);
  }
  if (!json || bin < 0) throw new Error("it has no description or no data");
  if (json.extensionsRequired?.length) throw new Error(`it needs extensions this reader does not have: ${json.extensionsRequired.join(", ")}`);

  const read = (i: number, want: string): Float32Array => {
    const a = json.accessors?.[i], size = SIZE[want]!;
    if (!a || a.type !== want) throw new Error(`accessor ${i} is ${a ? a.type : "missing"}, not ${want}`);
    const v = json.bufferViews?.[a.bufferView], width = BYTES[a.componentType];
    if (!v || !width || a.sparse) throw new Error(`accessor ${i} has no plain data`);
    const step = v.byteStride ?? size * width, from = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (from < 0 || (a.count > 0 && from + step * (a.count - 1) + size * width > binLength)) throw new Error(`accessor ${i} runs past the end of the data`);
    const out = new Float32Array(a.count * size), full = a.normalized ? FULL[a.componentType] ?? 1 : 1;
    for (let k = 0; k < a.count; k++) for (let c = 0; c < size; c++) {
      const at = bin + from + k * step + c * width;
      const x = a.componentType === 5126 ? view.getFloat32(at, true) : a.componentType === 5125 ? view.getUint32(at, true) : a.componentType === 5123 ? view.getUint16(at, true) : a.componentType === 5122 ? view.getInt16(at, true) : a.componentType === 5121 ? view.getUint8(at) : view.getInt8(at);
      const q = full === 1 ? x : Math.max(-1, x / full);
      if (!Number.isFinite(q)) throw new Error(`accessor ${i} holds a number that is not finite`);
      out[k * size + c] = q;
    }
    return out;
  };

  const nodes: GltfCharacter["nodes"] = (json.nodes ?? []).map((n: any, i: number) => {
    if (n.matrix) throw new Error(`joint ${n.name ?? i} is stored as a matrix; store translation and rotation`);
    return { name: String(n.name ?? i), parent: -1, translation: n.translation ?? [0, 0, 0], rotation: n.rotation ?? [0, 0, 0, 1], scale: n.scale ?? [1, 1, 1] };
  });
  (json.nodes ?? []).forEach((n: any, i: number) => { for (const c of n.children ?? []) { if (!nodes[c] || nodes[c]!.parent >= 0 || c === i) throw new Error("its nodes do not form a tree"); nodes[c]!.parent = i; } });
  for (let i = 0; i < nodes.length; i++) { let q = i, steps = 0; while (q >= 0) { q = nodes[q]!.parent; if (++steps > nodes.length) throw new Error("its nodes form a loop"); } }
  const skin = json.skins?.[0];
  if (!skin?.joints?.length) throw new Error("it has no skeleton");
  if (json.skins.length > 1) throw new Error("it has more than one skeleton; tools/models/prepare.ts joins them");
  for (const j of skin.joints) if (!nodes[j]) throw new Error("its skeleton names a joint that does not exist");
  const inverseBind = skin.inverseBindMatrices === undefined ? null : read(skin.inverseBindMatrices, "MAT4");
  if (!inverseBind || inverseBind.length !== skin.joints.length * 16) throw new Error("its skeleton has no rest pose");

  const meshes: GltfMesh[] = [];
  for (const n of json.nodes) {
    if (n.mesh === undefined || n.skin === undefined) continue;
    const mesh = json.meshes?.[n.mesh];
    if (!mesh) throw new Error("a node names a mesh that does not exist");
    const p: number[] = [], nor: number[] = [], col: number[] = [], tint: number[] = [], jt: number[] = [], w: number[] = [], idx: number[] = [];
    for (const q of mesh.primitives ?? []) {
      if ((q.mode ?? 4) !== 4) throw new Error("a mesh is not made of triangles");
      const A = q.attributes ?? {};
      for (const k of ["POSITION", "NORMAL", "JOINTS_0", "WEIGHTS_0"]) if (A[k] === undefined) throw new Error(`a mesh has no ${k}`);
      const first = p.length / 3, pos = read(A.POSITION, "VEC3"), count = pos.length / 3, mat = json.materials?.[q.material]?.pbrMetallicRoughness, base = mat?.baseColorFactor ?? [1, 1, 1, 1];
      if (mat?.baseColorTexture) throw new Error("a material has a texture; characters take their colours from materials and vertices");
      const push = (to: number[], from: Float32Array, size: number) => { if (from.length !== count * size) throw new Error("a mesh's attributes have different lengths"); for (let i = 0; i < from.length; i++) to.push(from[i]!); };
      push(p, pos, 3); push(nor, read(A.NORMAL, "VEC3"), 3); push(jt, read(A.JOINTS_0, "VEC4"), 4); push(w, read(A.WEIGHTS_0, "VEC4"), 4);
      const wide = A.COLOR_0 !== undefined && json.accessors[A.COLOR_0].type === "VEC4" ? 4 : 3, c = A.COLOR_0 === undefined ? null : read(A.COLOR_0, wide === 4 ? "VEC4" : "VEC3");
      for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) col.push(base[k] * (c ? c[i * wide + k]! : 1));
      const t = A._TINT === undefined ? null : read(A._TINT, "SCALAR");
      for (let i = 0; i < count; i++) tint.push(t ? t[i]! : 0);
      const ids = q.indices === undefined ? Float32Array.from({ length: count }, (_, i) => i) : read(q.indices, "SCALAR");
      for (const i of ids) { if (!(i < count)) throw new Error("a triangle names a vertex that does not exist"); idx.push(first + i); }
    }
    for (const j of jt) if (!(j < skin.joints.length)) throw new Error("a vertex hangs on a joint that does not exist");
    if (!idx.length) throw new Error(`mesh "${mesh.name ?? n.mesh}" is empty`);
    meshes.push({ name: String(mesh.name ?? n.mesh), position: new Float32Array(p), normal: new Float32Array(nor), color: new Float32Array(col), tint: new Float32Array(tint), joints: new Uint16Array(jt), weights: new Float32Array(w), index: new Uint32Array(idx) });
  }
  if (!meshes.length) throw new Error("it has no skinned mesh");

  const clips: GltfClip[] = (json.animations ?? []).map((a: any) => {
    const clip: GltfClip = { name: String(a.name ?? ""), duration: 0, channels: [] };
    for (const c of a.channels ?? []) {
      if (c.target?.path !== "rotation" && c.target?.path !== "translation") continue;
      const s = a.samplers?.[c.sampler];
      if (!s || !nodes[c.target.node]) throw new Error(`clip "${clip.name}" moves a joint that does not exist`);
      if (s.interpolation === "CUBICSPLINE") throw new Error(`clip "${clip.name}" uses cubic splines; export it sampled`);
      const times = read(s.input, "SCALAR"), values = read(s.output, c.target.path === "rotation" ? "VEC4" : "VEC3");
      if (!times.length || values.length !== times.length * (c.target.path === "rotation" ? 4 : 3)) throw new Error(`clip "${clip.name}" has keys without values`);
      clip.duration = Math.max(clip.duration, times[times.length - 1]!);
      clip.channels.push({ node: c.target.node, path: c.target.path, times, values, step: s.interpolation === "STEP" });
    }
    return clip;
  });
  return { nodes, joints: skin.joints.slice(), inverseBind, meshes, clips };
}
