/**
 * Prepares character models for the engine (slice 47): node tools/models/prepare.ts --from <folder>.
 *
 * Reads the downloaded originals (not kept in the repository; models.json has each one's address,
 * licence and SHA-256) and writes one small standard glTF file each into packages/animation/models:
 *  - metres, standing on y = 0, facing +z, at rest in the first frame of its idle clip;
 *  - only the joints the engine moves (fingers and ears join their parent), two per vertex;
 *  - colours in the vertices, and how much of a character's own colour each takes in _TINT;
 *  - a mesh "detailed" and a mesh "simple" made from it by edge collapse;
 *  - the clips the engine plays, under the names it knows, at 24 frames a second.
 * Nothing at runtime needs this tool or three's loaders.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { simplify } from "./simplify.ts";

(globalThis as any).self ??= globalThis;
const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js" as string);
const { FBXLoader } = await import("three/addons/loaders/FBXLoader.js" as string);

const here = dirname(fileURLToPath(import.meta.url)), out = resolve(here, "../../packages/animation/models");
const from = process.argv[process.argv.indexOf("--from") + 1];
if (!process.argv.includes("--from") || !from) throw new Error("Say where the originals are: --from <folder>");

const RATE = 24;
const sides = (...n: string[]) => n.flatMap((q) => [`${q}L`, `${q}R`]);
const PEOPLE = ["Body", "Hips", "Abdomen", "Torso", "Chest", "Neck", "Head", ...sides("Shoulder", "UpperArm", "LowerArm", "Wrist", "UpperLeg", "LowerLeg", "Foot")];
const CATTLE = ["Body", "Back", "Torso", "Torso2", "Torso3", "Neck1", "Neck2", "Neck3", "Head", "Tail1", "Tail3", ...sides("FrontShoulder", "FrontUpperLeg", "FrontLowerLeg", "BackShoulder", "BackLeg", "BackUpperLeg", "BackLowerLeg", "IKFrontLeg", "IKBackLeg")];
const SHEEP = ["Body", "Hips", "Torso", "Back", "Shoulders", "Neck", "Head", ...sides("FrontUpLeg", "FrontLowLeg", "BackUpLeg", "BackLowLeg", "FrontFoot", "BackFoot")];
const PEOPLE_CLIPS = { idle: "Idle_Neutral", walk: "Walk", run: "Run", guard: "Idle_Sword", strike: "Sword_Slash" };
const CATTLE_CLIPS = { idle: "Idle", walk: "Walk", run: "Gallop", graze: "Eating", strike: "Attack_Headbutt" };

interface Recipe {
  original: string;
  keep: string[];
  clips: Record<string, string>;
  /** Height of the back (animals) or of the top of the head (people) in metres. */
  size: { joint?: string; height: number };
  simple: number;
  /** "mesh/material" whose colour is the character's own. */
  tint?: Record<string, number>;
}
const RECIPES: Record<string, Recipe> = {
  farmer: { original: "farmer.glb", keep: PEOPLE, clips: PEOPLE_CLIPS, size: { height: 1.84 }, simple: 620, tint: { "Farmer_Body/Brown": 1 } },
  worker: { original: "worker.glb", keep: PEOPLE, clips: PEOPLE_CLIPS, size: { height: 1.84 }, simple: 620, tint: { "Worker_Body/Worker_Vest": 1 } },
  ranger: { original: "adventurer2.glb", keep: PEOPLE, clips: PEOPLE_CLIPS, size: { height: 1.76 }, simple: 620, tint: { "Adventurer_Body/LightGreen": 1 } },
  sheep: { original: "sheep.fbx", keep: SHEEP, clips: { idle: "Idle" }, size: { joint: "Hips", height: 0.66 }, simple: 260 },
  cow: { original: "cow.glb", keep: CATTLE, clips: CATTLE_CLIPS, size: { joint: "Back", height: 1.28 }, simple: 480 },
  stag: { original: "stag.glb", keep: CATTLE, clips: CATTLE_CLIPS, size: { joint: "Back", height: 1.02 }, simple: 700 },
  doe: { original: "deer.glb", keep: CATTLE, clips: CATTLE_CLIPS, size: { joint: "Back", height: 0.93 }, simple: 460 },
};

const sourcesFile = resolve(out, "models.json"), sources = JSON.parse(readFileSync(sourcesFile, "utf8"));

/** A minimal glTF writer: one buffer, one skin, two meshes, the clips. */
class Glb {
  json: any = { asset: { version: "2.0", generator: "Origin Engine tools/models/prepare.ts" }, scene: 0, scenes: [{ nodes: [] as number[] }], nodes: [], meshes: [], skins: [], animations: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }], materials: [{ name: "vertex colours", pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.9 } }] };
  private parts: Uint8Array[] = [];
  private bytes = 0;
  private known = new Map<string, number>();
  add(data: Float32Array | Uint8Array | Uint16Array | Int16Array, type: string, options: { normalized?: boolean; target?: number; bounds?: boolean; stride?: number } = {}): number {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]!, raw = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const key = createHash("sha1").update(raw).update(type + data.constructor.name).digest("hex"), had = this.known.get(key);
    if (had !== undefined) return had;
    const view: any = { buffer: 0, byteOffset: this.bytes, byteLength: raw.length };
    if (options.target) view.target = options.target;
    if (options.stride) view.byteStride = options.stride;
    this.json.bufferViews.push(view);
    const pad = (4 - (raw.length % 4)) % 4;
    this.parts.push(raw, new Uint8Array(pad));
    this.bytes += raw.length + pad;
    const a: any = { bufferView: this.json.bufferViews.length - 1, componentType: data instanceof Float32Array ? 5126 : data instanceof Uint8Array ? 5121 : data instanceof Uint16Array ? 5123 : 5122, count: options.stride ? raw.length / options.stride : data.length / size, type };
    if (options.normalized) a.normalized = true;
    if (options.bounds) {
      a.min = Array(size).fill(Infinity); a.max = Array(size).fill(-Infinity);
      data.forEach((v, i) => { a.min[i % size] = Math.min(a.min[i % size], v); a.max[i % size] = Math.max(a.max[i % size], v); });
    }
    this.known.set(key, this.json.accessors.push(a) - 1);
    return this.json.accessors.length - 1;
  }
  write(): Uint8Array {
    this.json.buffers[0].byteLength = this.bytes;
    const text = Buffer.from(JSON.stringify(this.json)), j = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]), b = Buffer.concat(this.parts);
    const head = Buffer.alloc(20), mid = Buffer.alloc(8);
    head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + j.length + b.length, 8); head.writeUInt32LE(j.length, 12); head.write("JSON", 16);
    mid.writeUInt32LE(b.length, 0); mid.write("BIN\0", 4);
    return Buffer.concat([head, j, mid, b]);
  }
}

for (const [name, r] of Object.entries(RECIPES)) {
  const file = readFileSync(resolve(from, r.original)), sha = createHash("sha256").update(file).digest("hex");
  const source = sources.models.find((m: any) => m.name === name);
  if (!source) throw new Error(`${name} has no entry in models.json: record its address and licence first`);
  if (source.original.sha256 && source.original.sha256 !== sha) throw new Error(`${r.original} is not the file models.json describes`);
  source.original.sha256 = sha;
  const ab = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  let scene: any, clips: any[];
  if (r.original.endsWith(".fbx")) { scene = new FBXLoader().parse(ab, ""); clips = scene.animations; } else { const g = await new GLTFLoader().parseAsync(ab, ""); scene = g.scene; clips = g.animations; }
  const mixer = new THREE.AnimationMixer(scene);
  const pose = (clip: any, t: number) => { mixer.stopAllAction(); const a = mixer.clipAction(clip); a.setLoop(THREE.LoopRepeat, Infinity); a.play(); mixer.setTime(Math.min(t, clip.duration - 1e-5)); scene.updateMatrixWorld(true); };
  const clipOf = (n: string) => { const c = clips.find((q) => q.name === n || q.name.endsWith(`|${n}`)); if (!c) throw new Error(`${name}: no clip ${n}`); return c; };
  const bone = (n: string): any => { let b: any; scene.traverse((o: any) => { if (!b && o.isBone && o.name === n) b = o; }); if (!b) throw new Error(`${name}: no joint ${n}`); return b; };
  const kept = r.keep.map(bone);
  kept.sort((a, b) => { const depth = (o: any) => { let d = 0; for (let q = o; q; q = q.parent) d++; return d; }; return depth(a) - depth(b); });
  const parentOf = (o: any) => { for (let q = o.parent; q; q = q.parent) { const i = kept.indexOf(q); if (i >= 0) return i; } return -1; };
  const parents = kept.map(parentOf), home = (o: any): number => { for (let q = o; q; q = q.parent) { const i = kept.indexOf(q); if (i >= 0) return i; } return 0; };

  // ---- rest: the first idle frame, scaled to metres and stood on the ground between its feet ----
  pose(clipOf(r.clips.idle!), 0);
  const tris: { p: number[]; n: number[]; c: number[]; t: number; w: [number, number][] }[][] = [];
  const v = new THREE.Vector3(), m = new THREE.Matrix4(), nm = new THREE.Vector3(), one = new THREE.Vector4();
  scene.traverse((o: any) => {
    if (!o.isMesh) return;
    if (o.isSkinnedMesh) o.skeleton.update();
    const g = o.geometry, mats = Array.isArray(o.material) ? o.material : [o.material], idx = g.index, count = idx ? idx.count : g.attributes.position.count;
    const groups = mats.length > 1 && g.groups.length ? g.groups : [{ start: 0, count, materialIndex: 0 }];
    const owner = /^(.*?)(_\d+)?$/.exec(o.name)![1]!, parentName = o.parent?.name;
    for (const gr of groups) {
      const mat = mats[gr.materialIndex ?? 0], tint = r.tint?.[`${owner}/${mat.name}`] ?? r.tint?.[`${parentName}/${mat.name}`] ?? 0;
      if (mat.map) throw new Error(`${name}: ${mat.name} has a texture; this tool reads colours from materials and vertices`);
      for (let k = gr.start; k < gr.start + gr.count; k += 3) {
        tris.push([0, 1, 2].map((q) => {
          const i = idx ? idx.getX(k + q) : k + q, weights = new Map<number, number>();
          if (o.isSkinnedMesh) {
            o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld);
            nm.set(0, 0, 0);
            const base = new THREE.Vector3().fromBufferAttribute(g.attributes.normal, i);
            for (let s = 0; s < 4; s++) {
              const w = g.attributes.skinWeight.getComponent(i, s), j = g.attributes.skinIndex.getComponent(i, s);
              if (!(w > 0)) continue;
              const b = o.skeleton.bones[j], h = home(b);
              weights.set(h, (weights.get(h) ?? 0) + w);
              m.multiplyMatrices(o.skeleton.boneMatrices ? m.fromArray(o.skeleton.boneMatrices, j * 16) : m, o.bindMatrix).premultiply(o.bindMatrixInverse).premultiply(o.matrixWorld);
              nm.addScaledVector(base.clone().transformDirection(m), w);
            }
          } else {
            v.fromBufferAttribute(g.attributes.position, i).applyMatrix4(o.matrixWorld);
            nm.fromBufferAttribute(g.attributes.normal, i).transformDirection(o.matrixWorld);
            weights.set(home(o), 1);
          }
          nm.normalize();
          const c = mat.color.clone();
          if (g.attributes.color && mat.vertexColors) { one.fromBufferAttribute(g.attributes.color, i); c.r *= one.x; c.g *= one.y; c.b *= one.z; }
          return { p: v.toArray(), n: nm.toArray(), c: tint ? [0.9, 0.9, 0.9] : c.toArray(), t: tint, w: [...weights].sort((a, b) => b[1] - a[1]).slice(0, 2) as [number, number][] };
        }));
      }
    }
  });
  const ys = tris.flat().map((q) => q.p[1]!), floor = Math.min(...ys), feet = kept.filter((b) => /^(Foot|IK|FrontFoot|BackFoot)/.test(b.name)).map((b) => b.getWorldPosition(new THREE.Vector3()));
  const high = r.size.joint ? bone(r.size.joint).getWorldPosition(new THREE.Vector3()).y : Math.max(...ys);
  const scale = r.size.height / (high - floor), mid = feet.reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(1 / feet.length);
  const turnIn = new THREE.Matrix4().makeScale(scale, scale, scale).multiply(new THREE.Matrix4().makeTranslation(-mid.x, -floor, -mid.z));

  // ---- where every kept joint is, frame by frame ----
  const sample = () => kept.map((b) => { const t = new THREE.Matrix4().multiplyMatrices(turnIn, b.matrixWorld), p = new THREE.Vector3(), q = new THREE.Quaternion(); t.decompose(p, q, new THREE.Vector3()); return { p, q }; });
  const local = (g: { p: THREE.Vector3; q: THREE.Quaternion }[]) => g.map((b, i) => { const a = parents[i]! < 0 ? null : g[parents[i]!]!; if (!a) return { p: b.p.clone(), q: b.q.clone() }; const inv = a.q.clone().invert(); return { p: b.p.clone().sub(a.p).applyQuaternion(inv), q: inv.multiply(b.q) }; });
  const restG = sample(), rest = local(restG);

  const glb = new Glb(), J = glb.json;
  kept.forEach((b, i) => J.nodes.push({ name: b.name, translation: rest[i]!.p.toArray().map(Math.fround), rotation: rest[i]!.q.toArray().map(Math.fround) }));
  parents.forEach((p, i) => { if (p >= 0) (J.nodes[p].children ??= []).push(i); else J.scenes[0].nodes.push(i); });
  const inverse = new Float32Array(kept.length * 16);
  restG.forEach((b, i) => new THREE.Matrix4().compose(b.p, b.q, new THREE.Vector3(1, 1, 1)).invert().toArray(inverse as any, i * 16));
  J.skins.push({ name: name, joints: kept.map((_, i) => i), inverseBindMatrices: glb.add(inverse, "MAT4") });

  // ---- meshes ----
  const build = (list: typeof tris, title: string) => {
    const at = new Map<string, number>(), verts: (typeof tris)[number][number][] = [], index: number[] = [];
    for (const t of list) for (const q of t) {
      const p = v.fromArray(q.p).applyMatrix4(turnIn).toArray(), key = [...p.map((x) => x.toFixed(4)), ...q.n.map((x) => x.toFixed(2)), ...q.c.map((x) => x.toFixed(3)), q.t, q.w.map((w) => `${w[0]}:${w[1].toFixed(2)}`)].join();
      let i = at.get(key);
      if (i === undefined) { i = verts.length; at.set(key, i); verts.push({ ...q, p }); }
      index.push(i);
    }
    const n = verts.length, col = new Uint16Array(n * 4), joints = new Uint8Array(n * 4), w8 = new Uint8Array(n * 4), nor = new Int16Array(n * 4);
    verts.forEach((q, i) => {
      q.c.forEach((c, k) => { col[i * 4 + k] = Math.round(Math.min(1, Math.max(0, c)) * 65535); });
      col[i * 4 + 3] = 65535;
      q.n.forEach((c, k) => { nor[i * 4 + k] = Math.round(c * 32767); });
      const [a, b] = q.w, sum = a![1] + (b?.[1] ?? 0), wb = b ? Math.round((b[1] / sum) * 255) : 0;
      joints[i * 4] = a![0]; joints[i * 4 + 1] = wb ? b![0] : 0; w8[i * 4] = 255 - wb; w8[i * 4 + 1] = wb;
    });
    const attributes = {
      POSITION: glb.add(new Float32Array(verts.flatMap((q) => q.p)), "VEC3", { bounds: true, target: 34962 }),
      NORMAL: glb.add(nor, "VEC3", { normalized: true, target: 34962, stride: 8 }),
      COLOR_0: glb.add(col, "VEC4", { normalized: true, target: 34962 }),
      JOINTS_0: glb.add(joints, "VEC4", { target: 34962 }),
      WEIGHTS_0: glb.add(w8, "VEC4", { normalized: true, target: 34962 }),
      _TINT: glb.add(new Float32Array(verts.map((q) => q.t)), "SCALAR", { target: 34962 }),
    };
    J.meshes.push({ name: title, primitives: [{ attributes, indices: glb.add(new Uint16Array(index), "SCALAR", { target: 34963 }), material: 0 }] });
    J.scenes[0].nodes.push(J.nodes.push({ name: title, mesh: J.meshes.length - 1, skin: 0 }) - 1);
    return `${index.length / 3} triangles, ${n} vertices`;
  };
  const full = build(tris, "detailed");
  // The simple model: one surface welded by place, collapsed, then given back its colours.
  const places = new Map<string, number>(), pos: number[] = [], who: (typeof tris)[number][number][] = [], flat: number[] = [];
  for (const t of tris) {
    const ids = t.map((q) => { const key = q.p.map((x) => (x * scale).toFixed(3)).join(); let i = places.get(key); if (i === undefined) { i = who.length; places.set(key, i); pos.push(...q.p.map((x) => x * scale)); who.push(q); } return i; });
    if (new Set(ids).size === 3) flat.push(...ids);
  }
  // A corner's colour is the one most of its faces (by area) have.
  const tally = who.map(() => new Map<string, { area: number; q: (typeof who)[number] }>());
  for (const t of tris) {
    const a = new THREE.Vector3(...(t[0]!.p as [number, number, number])), area = new THREE.Vector3(...(t[1]!.p as [number, number, number])).sub(a).cross(new THREE.Vector3(...(t[2]!.p as [number, number, number])).sub(a)).length();
    for (const q of t) { const g = tally[places.get(q.p.map((x) => (x * scale).toFixed(3)).join())!]!, k = `${q.c}${q.t}`, e = g.get(k); if (e) e.area += area; else g.set(k, { area, q }); }
  }
  const small = simplify(new Float32Array(pos), flat, r.simple), low: typeof tris = [], sum = who.map(() => new THREE.Vector3());
  const corner = (i: number) => new THREE.Vector3(...(who[i]!.p as [number, number, number]));
  for (let i = 0; i < small.length; i += 3) { const [a, b, c] = [small[i]!, small[i + 1]!, small[i + 2]!], f = corner(b).sub(corner(a)).cross(corner(c).sub(corner(a))); for (const k of [a, b, c]) sum[k]!.add(f); }
  for (let i = 0; i < small.length; i += 3) low.push([0, 1, 2].map((k) => { const j = small[i + k]!, q = [...tally[j]!.values()].sort((x, y) => y.area - x.area)[0]!.q; return { ...who[j]!, c: q.c, t: q.t, n: sum[j]!.clone().normalize().toArray() }; }));
  const simple = build(low, "simple");

  // ---- clips ----
  for (const [title, original] of Object.entries(r.clips)) {
    const clip = clipOf(original), n = Math.max(2, Math.round(clip.duration * RATE) + 1), times = new Float32Array(n), rows: ReturnType<typeof local>[] = [];
    for (let f = 0; f < n; f++) { times[f] = (f / (n - 1)) * clip.duration; pose(clip, times[f]!); rows.push(local(sample())); }
    const input = glb.add(times, "SCALAR", { bounds: true }), channels: any[] = [], samplers: any[] = [];
    kept.forEach((_, i) => {
      const rot = new Int16Array(n * 4), mv = new Float32Array(n * 3), last = rows[0]![i]!.q.clone();
      let moves = false, turns = false;
      rows.forEach((row, f) => {
        const q = row[i]!.q.clone(); if (q.dot(last) < 0) q.set(-q.x, -q.y, -q.z, -q.w); last.copy(q);
        q.toArray().forEach((x, k) => { rot[f * 4 + k] = Math.round(x * 32767); });
        row[i]!.p.toArray(mv as any, f * 3);
        if (row[i]!.p.distanceTo(rest[i]!.p) > 0.0015) moves = true;
        if (q.angleTo(rest[i]!.q) > 0.003) turns = true;
      });
      if (turns) { channels.push({ sampler: samplers.length, target: { node: i, path: "rotation" } }); samplers.push({ input, interpolation: "LINEAR", output: glb.add(rot, "VEC4", { normalized: true }) }); }
      if (moves) { channels.push({ sampler: samplers.length, target: { node: i, path: "translation" } }); samplers.push({ input, interpolation: "LINEAR", output: glb.add(mv, "VEC3") }); }
    });
    if (!channels.length) { channels.push({ sampler: 0, target: { node: 0, path: "rotation" } }); samplers.push({ input, interpolation: "LINEAR", output: glb.add(new Int16Array(Array.from({ length: n }, () => rest[0]!.q.toArray().map((x) => Math.round(x * 32767))).flat()), "VEC4", { normalized: true }) }); }
    J.animations.push({ name: title, channels, samplers });
  }
  const bytes = glb.write();
  writeFileSync(resolve(out, source.file), bytes);
  source.sha256 = createHash("sha256").update(bytes).digest("hex");
  source.bytes = bytes.length;
  console.log(`${name}: ${(bytes.length / 1024).toFixed(0)} KB, ${kept.length} joints, detailed ${full}, simple ${simple}, clips ${Object.keys(r.clips).join(" ")}`);
}
writeFileSync(sourcesFile, JSON.stringify(sources, null, 2) + "\n");
