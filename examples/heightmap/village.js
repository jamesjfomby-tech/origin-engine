// A village of the game's own, plain boxes and prisms in flat colours, and a ring of standing stones
// under a storm. `look` says what the engine's look zones add to each (slice 66).
import { height, HOLLOW, VILLAGE } from "./surface.js";

const COLORS = { stone: "#8c877c", plaster: "#d9c8a4", wood: "#6b4a2e", shingles: "#7d4a34", thatch: "#a88c4e", metal: "#8a6a3a", marble: "#d8d6d0" };
/** Everything else the village has stands in one batch, told apart by colour alone. */
export const BY_COLOUR = { pick: `return color.g > color.r * 1.1 ? SURF_MOSS : color.r > color.b * 1.6 ? SURF_WOOD : SURF_STONE;` };
export function createVillage(T) {
  const group = new T.Group(), materials = {}, parts = {}, lights = [], emitters = [];
  group.name = "village";
  const add = (kind, g) => (parts[kind] ??= []).push(g);
  const box = (w, h, d, x, y, z) => new T.BoxGeometry(w, h, d).translate(x, y + h / 2, z);
  const roof = (w, h, d, y) => { const s = new T.Shape([new T.Vector2(-w / 2, 0), new T.Vector2(w / 2, 0), new T.Vector2(0, h)]); return new T.ExtrudeGeometry(s, { depth: d, bevelEnabled: false }).translate(0, y, -d / 2); };
  const glass = [];
  const house = (x, z, yaw, w, d, tall, top) => {
    let y = 1e9;
    for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) y = Math.min(y, height(x + a * w / 2, z + b * d / 2));
    const at = new T.Matrix4().makeRotationY(yaw).setPosition(x, y, z), put = (kind, g) => add(kind, (g.index ? g.toNonIndexed() : g).applyMatrix4(at)), spot = (a, b, c) => new T.Vector3(a, b, c).applyMatrix4(at);
    put("stone", box(w + 0.3, 1.5, d + 0.3, 0, -0.5, 0));
    put("plaster", box(w, tall, d, 0, 1, 0));
    for (const a of [-1, 1]) for (const b of [-1, 1]) put("wood", box(0.26, tall, 0.26, a * w / 2, 1, b * d / 2));
    for (const b of [-1, 1]) { put("wood", box(w, 0.22, 0.2, 0, 1 + tall / 2, b * (d / 2 + 0.02))); put("wood", box(w, 0.24, 0.24, 0, 0.9 + tall, b * d / 2)); }
    put("wood", box(1.1, 2.1, 0.16, 0, 1, d / 2 + 0.04));
    put(top, roof(w + 1, w * 0.62, d + 0.9, 0.95 + tall));
    put("stone", box(0.8, w * 0.62 + 1, 0.8, w * 0.24, 1 + tall, -d * 0.2));
    for (const a of [-1, 1]) {
      glass.push(new T.BoxGeometry(0.9, 0.8, 0.08).toNonIndexed().translate(a * w * 0.3, 1 + tall * 0.6, d / 2 + 0.06).applyMatrix4(at));
      const p = spot(a * w * 0.3, 1 + tall * 0.6, d / 2 + 0.9);
      lights.push({ kind: "window", x: p.x, y: p.y, z: p.z, when: "night" });
    }
    const c = spot(w * 0.24, 2.2 + tall + w * 0.62, -d * 0.2);
    emitters.push({ effect: "chimney smoke", x: c.x, y: c.y, z: c.z, rate: 3.2 });
  };
  const { x: vx, z: vz } = VILLAGE;
  for (let i = 0; i < 9; i++) {
    const a = i * 0.698 + 0.2, r = 20 + (i % 3) * 5, x = vx + Math.cos(a) * r, z = vz + Math.sin(a) * r;
    house(x, z, Math.atan2(vx - x, vz - z), 6 + (i % 3), 7 + (i % 2) * 2, 3 + (i % 2) * 1.6, i % 2 ? "thatch" : "shingles");
  }
  const ground = height(vx, vz);
  for (let i = 0; i < 6; i++) {
    const x = vx + Math.cos(i * 1.047) * 10, z = vz + Math.sin(i * 1.047) * 10, y = height(x, z);
    add("wood", box(0.16, 3, 0.16, x, y, z).toNonIndexed());
    glass.push(box(0.28, 0.36, 0.28, x, y + 3, z).toNonIndexed());
    lights.push({ kind: "street lantern", x, y: y + 3.2, z, when: "night" });
  }
  // A well of marble and a smith's hearth.
  add("marble", new T.CylinderGeometry(1.4, 1.5, 1, 16).toNonIndexed().translate(vx, ground + 0.4, vz));
  const hx = vx - 9, hz = vz + 8, hy = height(hx, hz);
  add("stone", box(1.8, 1.1, 1.4, hx, hy, hz).toNonIndexed()); add("metal", box(1.2, 0.5, 0.6, hx + 2, hy + 0.6, hz).toNonIndexed());
  lights.push({ kind: "forge", x: hx, y: hy + 1.5, z: hz, amount: 0.7 });
  emitters.push({ effect: "ember", x: hx, y: hy + 1.2, z: hz, rate: 9 }, { effect: "flame", x: hx, y: hy + 1.1, z: hz, rate: 16, scale: 0.7 });
  for (let i = 0; i < 4; i++) emitters.push({ effect: "mote", x: vx + Math.cos(i * 1.6) * 9, y: ground + 1.6, z: vz + Math.sin(i * 1.6) * 9, rate: 2 });

  const hollow = { lights: [], emitters: [] };
  for (let i = 0; i < 9; i++) {
    const a = i * 0.698, x = HOLLOW.x + Math.cos(a) * 14, z = HOLLOW.z + Math.sin(a) * 14, y = height(x, z), h = 4 + (i * 7 % 3);
    add("stone", new T.BoxGeometry(1.6, h + 1, 0.9).translate(0, h / 2 - 0.5, 0).applyMatrix4(new T.Matrix4().makeRotationY(-a).setPosition(x, y, z)).toNonIndexed());
    if (i % 3 === 0) hollow.lights.push({ kind: "glow", x, y: y + 2, z, amount: 1.3 });
    hollow.emitters.push({ effect: "spore", x, y: y + 2, z, rate: 4 });
    if (i % 3 === 1) hollow.emitters.push({ effect: "ground mist", x, y: y + 0.6, z, rate: 2 });
  }
  const merge = (list) => {
    const g = new T.BufferGeometry();
    for (const [name, n] of [["position", 3], ["normal", 3], ["uv", 2]]) {
      const all = new Float32Array(list.reduce((s, q) => s + q.attributes[name].array.length, 0)); let o = 0;
      for (const q of list) { all.set(q.attributes[name].array, o); o += q.attributes[name].array.length; }
      g.setAttribute(name, new T.BufferAttribute(all, n));
    }
    return g;
  };
  for (const [kind, list] of Object.entries(parts)) {
    materials[kind] = new T.MeshStandardMaterial({ color: COLORS[kind], roughness: 0.9, metalness: kind === "metal" ? 0.7 : 0 });
    const mesh = new T.Mesh(merge(list), materials[kind]);
    mesh.castShadow = mesh.receiveShadow = true; mesh.name = `village ${kind}`;
    group.add(mesh);
  }
  const panes = new T.Mesh(merge(glass), new T.MeshStandardMaterial({ color: "#241a10", emissive: "#ffb45a", emissiveIntensity: 0, roughness: 0.3 }));
  group.add(panes);

  // Garden walls, crates and hedges: one mesh in many colours.
  const mixed = [], tone = (g, hex) => { const c = new T.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.toArray(a, i * 3); g.setAttribute("color", new T.BufferAttribute(a, 3)); mixed.push(g); };
  for (let i = 0; i < 12; i++) {
    const a = i * 0.524 + 0.45, x = vx + Math.cos(a) * 15, z = vz + Math.sin(a) * 15, y = height(x, z), at = new T.Matrix4().makeRotationY(-a).setPosition(x, y, z);
    const put = (g, hex) => tone(g.toNonIndexed().applyMatrix4(at), hex);
    if (i % 3 === 0) put(box(0.5, 1, 3.4, 0, -0.2, 0), "#8f8a80"); else if (i % 3 === 1) { put(box(0.9, 0.8, 0.9, 0, 0, 0), "#8a6238"); put(box(0.7, 0.6, 0.7, 0.1, 0.8, 0), "#7a5430"); } else put(box(0.8, 1, 2.8, 0, -0.1, 0), "#3f7a34");
  }
  const garden = merge(mixed);
  garden.setAttribute("color", new T.BufferAttribute(new Float32Array(mixed.flatMap((g) => [...g.attributes.color.array])), 3));
  materials.mixed = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  const yard = new T.Mesh(garden, materials.mixed); yard.castShadow = yard.receiveShadow = true; group.add(yard);

  const look = [
    { name: "village", x: vx, z: vz, radius: 34, edge: 46, sight: 0.85, lights, emitters,
      air: { palette: { sun: "#ffe0ae", sky: "#d8dcec", ground: "#5c4c30", fog: "#d9cfb6", horizon: "#f0dfc0" }, strength: 0.8, nightLight: 1.15 },
      grade: { exposure: 1.06, saturation: 1.08, tint: [1.05, 1, 0.93], bloom: 1.6 } },
    { name: "hollow", x: HOLLOW.x, z: HOLLOW.z, radius: 26, edge: 60, sight: 0.6, ...hollow,
      air: { palette: { top: "#1a1636", mid: "#3c3260", horizon: "#7a6a9c", fog: "#5c5078", sun: "#b8a8e8", sky: "#8f88c8", ground: "#2c2440" }, strength: 0.9 },
      weather: { cloud: 0.85, storm: 0.7 }, grade: { saturation: 0.88, tint: [0.93, 0.97, 1.1], bloom: 2.2, haze: 1.5 },
      sigil: { x: HOLLOW.x, z: HOLLOW.z, height: 70, radius: 42, color: "#9a7cff", strength: 1.2 } },
  ];
  return { group, materials, look, setNight: (v) => { panes.material.emissiveIntensity = 2.6 * v; } };
}
