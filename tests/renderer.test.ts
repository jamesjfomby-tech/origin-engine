import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { ThreeBackend } from "../packages/renderer/src/three.ts";
import { decideBackend, selectBackend } from "../packages/webgpu/src/index.ts";
import { HorizonLadder, gridNormals } from "../packages/terrain/src/horizon.ts";
import { makeSurface, hexToLinear } from "../packages/terrain/src/surface.ts";
import { sampleHeight } from "../packages/terrain/src/index.ts";
import { GrassField, bladeMatrices, bladeTints } from "../packages/vegetation/src/field.ts";

// The GPU is the one thing Node cannot provide. These stand-ins record what the backend
// asks of a renderer; the real draw is measured in Chromium by tools/browser-bench.
class FakeGL {
  info = { autoReset: true, reset() {}, render: { calls: 0, triangles: 0 } };
  renders: any[] = [];
  opts: any;
  constructor(opts: any) {
    this.opts = opts;
  }
  setPixelRatio() {}
  setSize() {}
  setViewport() {}
  setScissor() {}
  setScissorTest() {}
  render(scene: any) {
    let calls = 0;
    scene.traverseVisible((o: any) => {
      if (o.isMesh) calls++;
    });
    this.info.render.calls = calls;
    this.renders.push(scene);
  }
  dispose() {}
}
const canvasStub = () => {
  const doc = { createElement: () => canvasStub() };
  return { id: "c", className: "", ownerDocument: doc, parentNode: {}, replaced: null as any, replaceWith(n: any) { this.replaced = n; } };
};
const webglOnly = { webgl2: true, webgpu: false };
const loadWebGL = async () => ({ ...THREE, WebGLRenderer: FakeGL });

test("backend selector: WebGL 2 is the default, WebGPU on request, fallback with a reason", () => {
  assert.equal(decideBackend("auto", { webgl2: true, webgpu: true }).backend, "webgl2");
  assert.equal(decideBackend("webgpu", { webgl2: true, webgpu: true }).backend, "webgpu");
  const fb = decideBackend("webgpu", { webgl2: true, webgpu: false });
  assert.equal(fb.backend, "webgl2");
  assert.match(fb.reason, /no adapter/);
  assert.equal(decideBackend("auto", { webgl2: false, webgpu: true }).backend, "webgpu");
  assert.equal(decideBackend("webgl2", { webgl2: false, webgpu: true }).backend, "webgpu");
  assert.throws(() => decideBackend("auto", { webgl2: false, webgpu: false }), /neither/);
  // The older selector keeps its contract.
  assert.equal(selectBackend().backend, "webgl");
});

test("surface spec rebuilds identical height, colour and density functions", () => {
  const a = makeSurface({ seed: 7 });
  const b = makeSurface({ seed: 7 });
  for (const [x, z] of [[0, 0], [-260, 10], [913.5, -77.25]]) {
    assert.equal(a.height(x!, z!), sampleHeight(x!, z!, 7));
    assert.deepEqual(a.color(x!, a.height(x!, z!), z!), b.color(x!, b.height(x!, z!), z!));
    assert.equal(a.density(x!, z!), b.density(x!, z!));
  }
  const [r, g, bl] = hexToLinear("#ffffff");
  assert.ok(Math.abs(r - 1) < 1e-9 && Math.abs(g - 1) < 1e-9 && Math.abs(bl - 1) < 1e-9);
  assert.ok(hexToLinear("#808080")[0] < 0.25, "sRGB mid-grey is darker in linear space");
});

test("ladder levels carry unit normals that follow the slope", () => {
  const flat = new Float32Array(3 * 3 * 3);
  for (let i = 0; i < 9; i++) flat[i * 3 + 1] = 5;
  const n = gridNormals(flat, 3, 2, new Float32Array(27));
  for (let i = 0; i < 9; i++) assert.deepEqual([n[i * 3], n[i * 3 + 1], n[i * 3 + 2]], [-0, 1, -0]);
  const ramp = new Float32Array(27);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) ramp[(r * 3 + c) * 3 + 1] = c * 2; // rises along +x
  const m = gridNormals(ramp, 3, 2, new Float32Array(27));
  assert.ok(m[4 * 3]! < -0.7 && Math.abs(Math.hypot(m[12]!, m[13]!, m[14]!) - 1) < 1e-6);
  const ladder = new HorizonLadder(0, 0, { height: (x, z) => sampleHeight(x, z, 3), levels: 3, gridCells: 8 });
  for (const d of ladder.displayed) {
    for (let i = 0; i < d.normals.length; i += 3) assert.ok(Math.abs(Math.hypot(d.normals[i]!, d.normals[i + 1]!, d.normals[i + 2]!) - 1) < 1e-5);
  }
});

test("blade matrices and tints match the packed blades", () => {
  const field = new GrassField({ height: () => 2, cellSize: 8, bladesPerCell: 20 });
  const cell = field.generateCell(3, -2);
  const m = bladeMatrices(cell.blades, cell.count);
  assert.equal(m.length, cell.count * 16);
  for (let i = 0; i < cell.count; i++) {
    assert.equal(m[i * 16 + 12], cell.blades[i * 5]);
    assert.ok(Math.abs(m[i * 16 + 13]! - (cell.blades[i * 5 + 1]! - 0.05)) < 1e-6);
    assert.equal(m[i * 16 + 15], 1);
  }
  const t = bladeTints(cell.blades, cell.count, [[1, 0, 0], [0, 1, 0]]);
  assert.equal(t.length, cell.count * 3);
  assert.ok([...t].every((v) => v === 0 || v === 1));
});

test("WebGL 2 backend draws the ladder and re-uploads a level only when it changes", async () => {
  const b = await ThreeBackend.create({ canvas: canvasStub(), requested: "webgl2", caps: webglOnly, load: loadWebGL });
  assert.equal(b.backend, "webgl2");
  const world = b.createWorld({ sky: { top: "#000", mid: "#111", horizon: "#222" } });
  const ladder = new HorizonLadder(0, 0, { height: (x, z) => sampleHeight(x, z, 2), levels: 4, gridCells: 16 });
  const view = b.ladderView(world, ladder);
  assert.equal(view.meshes.length, 4);
  assert.equal(view.sync(), 0, "nothing changed yet");
  ladder.update(500, 500, { maxVertices: Infinity });
  const changed = view.sync();
  assert.ok(changed > 0);
  ladder.displayed.forEach((d, i) => assert.equal(view.meshes[i].geometry.attributes.position.array, d.positions));
  assert.equal(view.sync(), 0, "a second sync uploads nothing");
  const stats = b.render(world, new THREE.PerspectiveCamera());
  assert.ok(stats.calls >= 5, "sky and every ladder level are drawn");
});

test("grass view swaps a replaced cell in the same update and thins far cells on request", async () => {
  const b = await ThreeBackend.create({ canvas: canvasStub(), requested: "webgl2", caps: webglOnly, load: loadWebGL });
  const world = b.createWorld();
  const field = new GrassField({ height: () => 0, cellSize: 10, radius: 30, bladesPerCell: 40 });
  field.update(0, 0, { maxCells: Infinity });
  const view = b.grassView(world, field);
  const full = view.sync(0, 0, 10);
  assert.equal(view.meshes.size, [...field.cells.values()].filter((c) => c.count).length);
  assert.equal(world.grass.children.length, view.meshes.size);
  const thin = view.sync(0, 0, 10, { radius: 15, keep: 0.25 });
  assert.ok(thin < full * 0.6, `thinned ${thin} of ${full}`);
  // Density change: old meshes stay until the regenerated cell exists, then swap at once.
  field.setBladesPerCell(20);
  field.update(0, 0, { maxCells: 1 });
  const before = world.grass.children.length;
  view.sync(0, 0, 10);
  assert.equal(world.grass.children.length, before, "a replaced cell is never missing for a frame");
});

test("terrain mesh view adds the new mesh before removing the old one", async () => {
  const b = await ThreeBackend.create({ canvas: canvasStub(), requested: "webgl2", caps: webglOnly, load: loadWebGL });
  const world = b.createWorld();
  const view = b.terrainMeshView(world);
  const mesh = (generation: number) => ({ generation, positions: new Float32Array(9), colors: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) });
  let maxSeen = 0;
  const add = world.ground.add.bind(world.ground);
  world.ground.add = (...o: any[]) => {
    const r = add(...o);
    maxSeen = Math.max(maxSeen, world.ground.children.length);
    return r;
  };
  assert.equal(view.sync(mesh(1)), true);
  assert.equal(view.sync(mesh(1)), false);
  view.sync(mesh(2));
  assert.equal(world.ground.children.length, 1);
  assert.equal(maxSeen, 2, "old and new coexisted during the swap");
});

test("lighting plan scales the lights and shortens fog without dropping readability", async () => {
  const b = await ThreeBackend.create({ canvas: canvasStub(), requested: "webgl2", caps: webglOnly, load: loadWebGL });
  const world = b.createWorld();
  const clear = { sun: world.sunLight.intensity, far: world.scene.fog.far };
  b.applyLightPlan(world, { key: 0.5, fog: 0.28 });
  assert.equal(world.sunLight.intensity, clear.sun * 0.5);
  assert.ok(world.scene.fog.far < clear.far);
  b.applyLightPlan(world, { key: 1, fog: 0.04 });
  assert.equal(world.scene.fog.far, clear.far);
});

test("WebGPU that fails to start, or loses its device on the first frame, falls back to WebGL 2", async () => {
  const failing = {
    ...THREE,
    WebGPURenderer: class {
      async init() {
        throw new Error("no device");
      }
    },
    TSL: {},
  };
  const canvas = canvasStub();
  const b1 = await ThreeBackend.create({
    canvas,
    requested: "webgpu",
    caps: { webgl2: true, webgpu: true },
    load: async (k) => (k === "webgpu" ? failing : { ...THREE, WebGLRenderer: FakeGL }),
  });
  assert.equal(b1.backend, "webgl2");
  assert.match(b1.reason, /WebGPU failed to start \(no device\)/);
  assert.ok(canvas.replaced, "a fresh canvas replaced the one WebGPU claimed");

  const dying = {
    ...THREE,
    TSL: {},
    WebGPURenderer: class {
      backend = { isWebGPUBackend: true, device: { lost: Promise.resolve({ reason: "destroyed", message: "gone" }) } };
      async init() {}
      setPixelRatio() {}
      render() {}
      dispose() {}
    },
  };
  const b2 = await ThreeBackend.create({
    canvas: canvasStub(),
    requested: "webgpu",
    caps: { webgl2: true, webgpu: true },
    startupCheckMs: 5,
    load: async (k) => (k === "webgpu" ? dying : { ...THREE, WebGLRenderer: FakeGL }),
  });
  assert.equal(b2.backend, "webgl2");
  assert.match(b2.reason, /lost on its first frame \(destroyed: gone\)/);

  await assert.rejects(
    ThreeBackend.create({ canvas: canvasStub(), requested: "webgpu", caps: { webgl2: false, webgpu: true }, load: async () => failing }),
    /no device/,
  );
});
