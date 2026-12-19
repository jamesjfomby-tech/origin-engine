// The small game the engine joins: its own ground, grass, trees, lake, people and light, all as a
// first version of a three.js game does them. It knows nothing about the engine.
import { height, color, density, trees, LAKES, TREE_CELL } from "./surface.js";
import { createVillage } from "./village.js";

export function createGame(T, walkers) {
  const scene = new T.Scene();
  scene.background = new T.Color("#a9c3d6");
  scene.fog = new T.Fog("#a9c3d6", 120, 330);
  const sun = new T.DirectionalLight("#fff2dc", 2.4), sky = new T.HemisphereLight("#cfe2f2", "#4d5a3a", 1.5);
  sun.position.set(60, 90, 40);
  scene.add(sun, sun.target, sky);
  const part = (name) => { const g = new T.Group(); g.name = `game ${name}`; scene.add(g); return g; };
  const own = { terrain: part("terrain"), meadow: part("meadow"), plants: part("plants"), water: part("water"), characters: part("characters") };
  const lit = (o) => new T.MeshLambertMaterial({ vertexColors: true, ...o });

  // One square of ground around the player, rebuilt when they have walked 80 m.
  const SIZE = 640, N = 128, ground = new T.Mesh(new T.PlaneGeometry(SIZE, SIZE, N, N).rotateX(-Math.PI / 2), lit());
  ground.geometry.setAttribute("color", new T.BufferAttribute(new Float32Array((N + 1) ** 2 * 3), 3));
  ground.frustumCulled = false;
  own.terrain.add(ground);
  const flat = ground.geometry.attributes.position.array.slice();
  const layGround = (x, z) => {
    const p = ground.geometry.attributes.position, c = ground.geometry.attributes.color;
    for (let i = 0; i < p.count; i++) {
      const wx = flat[i * 3] + x, wz = flat[i * 3 + 2] + z, y = height(wx, wz);
      p.setXYZ(i, wx, y, wz);
      c.setXYZ(i, ...color(wx, y, wz));
    }
    p.needsUpdate = c.needsUpdate = true;
    ground.geometry.computeVertexNormals();
  };

  // Grass within 30 m, laid again after every 4 m.
  const blade = new T.ConeGeometry(0.05, 0.55, 3).translate(0, 0.27, 0), BLADES = 9000;
  const grass = new T.InstancedMesh(blade, new T.MeshLambertMaterial({ color: "#4c7a2c" }), BLADES), m = new T.Matrix4();
  grass.frustumCulled = false;
  own.meadow.add(grass);
  const layGrass = (x, z) => {
    let n = 0;
    for (let i = 0; i < BLADES; i++) {
      const a = i * 2.39996, r = 30 * Math.sqrt(i / BLADES), gx = x + Math.cos(a) * r, gz = z + Math.sin(a) * r;
      if (((i * 7919) % 100) / 100 < density("grass", gx, gz)) grass.setMatrixAt(n++, m.makeTranslation(gx, height(gx, gz), gz));
    }
    grass.count = n;
    grass.instanceMatrix.needsUpdate = true;
  };

  // Trees to 200 m, laid again after every cell.
  const tree = new T.InstancedMesh(new T.ConeGeometry(0.28, 1, 7).translate(0, 0.55, 0), new T.MeshLambertMaterial({ color: "#2c5230" }), 4000);
  tree.frustumCulled = false;
  own.plants.add(tree);
  const layTrees = (x, z) => {
    let n = 0;
    const cx = Math.floor(x / TREE_CELL), cz = Math.floor(z / TREE_CELL);
    for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) for (const t of trees(cx + i, cz + j)) if (n < 4000) tree.setMatrixAt(n++, m.makeScale(t.scale, t.scale, t.scale).setPosition(t.x, t.y, t.z));
    tree.count = n;
    tree.instanceMatrix.needsUpdate = true;
  };

  for (const l of LAKES) {
    const w = new T.Mesh(new T.CircleGeometry(l.radius * 1.3, 48).rotateX(-Math.PI / 2), new T.MeshLambertMaterial({ color: "#3f7590", transparent: true, opacity: 0.85 }));
    w.position.set(l.at[0], l.level, l.at[1]);
    own.water.add(w);
  }
  const people = walkers.map((w) => {
    const p = new T.Mesh(new T.CapsuleGeometry(0.28, w.rig ? 0.5 : 1.1, 3, 8).translate(0, 0.85, 0), new T.MeshLambertMaterial({ color: new T.Color(...w.color) }));
    own.characters.add(p);
    return p;
  });
  // Something that stays the game's whatever the engine draws: a watch tower by the path.
  const tower = new T.Mesh(new T.BoxGeometry(5, 14, 5), new T.MeshLambertMaterial({ color: "#8d8577" }));
  tower.position.set(26, height(26, -60) + 6, -60);
  tower.castShadow = true;
  tower.name = "tower";
  scene.add(tower);

  const village = createVillage(T);
  scene.add(village.group);

  const laid = { ground: null, grass: null, trees: null };
  const due = (key, x, z, step) => { const l = laid[key]; if (l && Math.hypot(x - l[0], z - l[1]) < step) return false; laid[key] = [x, z]; return true; };
  return {
    scene, sun, sky, own, tower, village,
    update(x, z) {
      if (own.terrain.visible && due("ground", x, z, 80)) layGround(x, z);
      if (own.meadow.visible && due("grass", x, z, 4)) layGrass(x, z);
      if (own.plants.visible && due("trees", x, z, TREE_CELL)) layTrees(x, z);
      if (own.characters.visible) people.forEach((p, i) => p.position.set(walkers[i].x, walkers[i].y, walkers[i].z));
      sun.position.set(x + 60, 90, z + 40);
      sun.target.position.set(x, 0, z);
    },
    grassMissing: (x, z) => (laid.grass ? Math.min(1, Math.hypot(x - laid.grass[0], z - laid.grass[1]) / 30) : 1),
  };
}
