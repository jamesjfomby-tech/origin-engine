import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { skyAt } from "../packages/lighting/src/index.ts";
import { POST_SHADERS, PostStack, postDefines, postPlan } from "../packages/renderer/src/post.ts";
import { POST_LEVELS, VisualQuality } from "../packages/renderer/src/visual.ts";

// A renderer that records where each draw went. three's objects (targets, materials) are real;
// only the GL calls are recorded.
function fake(opts: { float?: boolean; failing?: string; throwOn?: string; backend?: "webgl2" | "webgpu" } = {}) {
  const draws: string[] = [];
  const props = new WeakMap<object, any>();
  let target: any = null;
  const r: any = {
    autoClear: true,
    extensions: { has: (n: string) => n === "EXT_color_buffer_float" && opts.float !== false },
    getPixelRatio: () => 2,
    info: { autoReset: true, render: { calls: 0, triangles: 0 }, reset() { this.render.calls = 0; } },
    properties: { get: (m: object) => (props.has(m) ? props.get(m) : (props.set(m, {}), props.get(m))) },
    setRenderTarget(t: any) { target = t; },
    getRenderTarget() { return target; },
    setViewport() {},
    setScissor() {},
    setScissorTest() {},
    render(scene: any) {
      r.info.render.calls++;
      const m = scene.children[0]?.material;
      const where = target ? `${target.width}x${target.height}` : "screen";
      if (m?.isRawShaderMaterial) {
        if (opts.throwOn && m.fragmentShader === POST_SHADERS[opts.throwOn]) throw new Error("context lost");
        if (opts.failing && m.fragmentShader === POST_SHADERS[opts.failing]) props.set(m, { currentProgram: { diagnostics: { runnable: false, fragmentShader: { log: "ERROR: 0:12: 'x' : undeclared identifier\nmore" } } } });
        draws.push(`quad→${where}`);
      } else draws.push(`scene→${where}`);
    },
  };
  const plain: string[] = [];
  const b: any = { THREE, backend: opts.backend ?? "webgl2", renderer: r, render: () => (plain.push("plain"), { calls: 1, triangles: 0 }) };
  return { b, r, draws, plain, target: () => target };
}

function world() {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial()));
  return { scene, sky: null } as any;
}
const camera = () => {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 5000);
  c.updateMatrixWorld();
  return c;
};
const RECT: [number, number, number, number] = [640, 0, 640, 360];

test("post levels: richest first, each a subset of the one above, the last is off", () => {
  const last = POST_LEVELS[POST_LEVELS.length - 1]!;
  assert.equal(last.on, false);
  assert.equal(postPlan(last, 1280, 720).length, 0, "off draws no passes");
  for (let i = 1; i < POST_LEVELS.length; i++) {
    const a = POST_LEVELS[i - 1]!, b = POST_LEVELS[i]!;
    assert.ok(b.bloom <= a.bloom && b.ao <= a.ao && b.samples <= a.samples, `${b.name} is no richer than ${a.name}`);
    assert.ok((!b.dof || a.dof) && (!b.haze || a.haze));
    assert.ok(postPlan(b, 1280, 720).length <= postPlan(a, 1280, 720).length);
  }
  // Each switch the stack can set is one the composite reads, and nothing else is.
  const full = postDefines(POST_LEVELS[0]!);
  assert.deepEqual(Object.keys(full).sort(), ["AO", "BLOOM", "DOF", "HAZE"]);
  for (const k of Object.keys(full)) assert.match(POST_SHADERS.composite!, new RegExp(`#ifdef ${k}\\b`));
  assert.match(POST_SHADERS.ao!, /AO_SAMPLES/);
  // Haze is capped by a uniform, never a full replacement of the pixel.
  assert.match(POST_SHADERS.composite!, /hazeMax \* \(1\.0 - exp/);

  const plan = postPlan(POST_LEVELS[0]!, 1280, 720);
  assert.deepEqual(plan.map((p) => p.pass), ["scene", "ao", "extract", "down1", "down2", "down3", "down4", "up4", "up3", "up2", "up1", "blur", "composite"]);
  assert.deepEqual(plan.find((p) => p.pass === "down4"), { pass: "down4", w: 40, h: 22 });
  assert.deepEqual(plan.find((p) => p.pass === "blur"), { pass: "blur", w: 320, h: 180 });

  // Under the governor, alongside shadows: post follows the same masked change, pins hold.
  const vq = new VisualQuality([{ id: "post", label: "Post-processing", levels: POST_LEVELS, byGovernor: [0, 1, 2, 3, 4] }], 0);
  vq.follow(3, 1000, "Frame cost over budget", "cut");
  assert.equal(vq.level("post"), 3);
  vq.pin("post", 0, 1100);
  vq.follow(4, 1200, "Frame cost over budget", "turn");
  assert.equal(vq.level("post"), 0);
  vq.reset(1300);
  assert.equal(vq.level("post"), 4);
});

test("the stack draws a level's passes into sized targets, then the composite into its half of the screen", () => {
  const f = fake();
  const post = new PostStack(f.b);
  assert.equal(post.mode, "on");
  assert.equal(post.hdr, true);
  post.setSky(skyAt(17.5));
  const cam = camera();
  post.setLevel(POST_LEVELS[0]!);
  f.r.autoClear = true;
  const stats = post.render(world(), cam, RECT);
  assert.equal(stats.calls, 1, "draw calls are the scene's, not the passes'");
  assert.deepEqual(post.lastPasses, postPlan(POST_LEVELS[0]!, 1280, 720).map((p) => p.pass));
  assert.equal(f.draws[0], "scene→1280x720", "the scene at full resolution (pixel ratio 2)");
  assert.equal(f.draws[1], "quad→640x360", "AO at half resolution");
  assert.equal(f.draws.at(-1), "quad→screen", "the composite goes to the screen");
  assert.equal(f.target(), null);
  assert.equal(f.r.autoClear, true, "autoClear is restored");
  assert.equal(f.plain.length, 0);

  // Every level draws exactly its plan; going back to a level compiles nothing new.
  for (const l of POST_LEVELS.slice(1, 4)) {
    post.setLevel(l);
    post.render(world(), cam, RECT);
    assert.deepEqual(post.lastPasses, postPlan(l, 1280, 720).map((p) => p.pass), l.name);
  }
  const compiled = post.compiled();
  for (const l of POST_LEVELS.slice(0, 4)) {
    post.setLevel(l);
    post.render(world(), cam, RECT);
  }
  assert.equal(post.compiled(), compiled, "the family's programs are kept");

  // Off: drawn straight to the screen, as before post-processing.
  post.setLevel(POST_LEVELS[4]!);
  post.render(world(), cam, RECT);
  assert.deepEqual(post.lastPasses, []);
  assert.equal(f.plain.length, 1);
  post.dispose();
});

test("without WebGL 2, float targets or a compiling shader, the scene still reaches the screen, and why is recorded", () => {
  const cam = camera();
  // WebGPU: off, plain.
  const g = fake({ backend: "webgpu" });
  const onGpu = new PostStack(g.b);
  onGpu.setLevel(POST_LEVELS[0]!);
  onGpu.render(world(), cam, RECT);
  assert.equal(onGpu.mode, "off");
  assert.match(onGpu.reason, /WebGL 2 only/);
  assert.deepEqual(g.plain, ["plain"]);

  // No float colour targets: still on, on 8-bit targets, and it says so.
  const n = fake({ float: false });
  const ldr = new PostStack(n.b);
  ldr.setLevel(POST_LEVELS[0]!);
  ldr.render(world(), cam, RECT);
  assert.equal(ldr.mode, "on");
  assert.equal(ldr.hdr, false);
  assert.match(ldr.reason, /8-bit/);
  assert.equal(n.plain.length, 0);

  // A post shader that does not compile: this frame and every later one are drawn plainly.
  const s = fake({ failing: "composite" });
  const broken = new PostStack(s.b);
  broken.setLevel(POST_LEVELS[1]!);
  broken.render(world(), cam, RECT);
  assert.equal(broken.mode, "off");
  assert.match(broken.reason, /composite\) did not compile: ERROR: 0:12/);
  assert.equal(s.plain.length, 1, "the frame that found the failure is drawn plainly, never blank");
  assert.equal(s.target(), null);
  broken.render(world(), cam, RECT);
  assert.equal(s.plain.length, 2);

  // A pass that throws (a lost context): plain, off, with the reason.
  const t = fake({ throwOn: "extract" });
  const lost = new PostStack(t.b);
  lost.setLevel(POST_LEVELS[2]!);
  lost.render(world(), cam, RECT);
  assert.equal(lost.mode, "off");
  assert.match(lost.reason, /context lost/);
  assert.equal(t.plain.length, 1);
  assert.equal(t.r.autoClear, true);
});

test("AO reads flat ground as flat: depth is unprojected where it was measured", () => {
  // The half-size pass's pixel centres fall on the corners between depth texels. Take a flat
  // ground 1.8 m below the eye, store its depth per texel, and rebuild heights both ways.
  const W = 400, H = 600;
  const cam = new THREE.PerspectiveCamera(62, W / H, 0.3, 5200);
  cam.updateMatrixWorld();
  const tilt = 0.2; // looking down a little, as a walking player does
  const n = new THREE.Vector3(0, Math.cos(tilt), Math.sin(tilt)); // ground normal in view space
  const ndc = (t: number, size: number) => ((t + 0.5) / size) * 2 - 1;
  const depthAt = (tx: number, ty: number) => {
    const ray = new THREE.Vector3(ndc(tx, W), ndc(ty, H), 0.5).applyMatrix4(cam.projectionMatrixInverse);
    const hit = ray.multiplyScalar(-1.8 / ray.dot(n));
    return hit.applyMatrix4(cam.projectionMatrix).z;
  };
  let atCorner = 0, atCentre = 0;
  for (let ty = 10; ty < 200; ty += 2) {
    const z = depthAt(200, ty);
    const off = (x: number, y: number) => Math.abs(new THREE.Vector3(x, y, z).applyMatrix4(cam.projectionMatrixInverse).dot(n) + 1.8);
    atCorner = Math.max(atCorner, off((200 / W) * 2 - 1, (ty / H) * 2 - 1));
    atCentre = Math.max(atCentre, off(ndc(200, W), ndc(ty, H)));
  }
  assert.ok(atCentre < 1e-6, `at the texel's centre the ground is flat (${atCentre} m off)`);
  assert.ok(atCorner > 1e-3, `at the pass's own pixel centre it is not (${atCorner} m off)`);
  // So the shader must fetch one texel and unproject at that texel's centre. What the GPU draws
  // is checked on every benchmark run (the "ao check" lines: flat ground must read 0).
  const ao = POST_SHADERS.ao!;
  const viewPos = ao.slice(ao.indexOf("vec3 viewPos"), ao.indexOf("void main"));
  assert.match(viewPos, /texelFetch\(tDepth, t, 0\)/);
  assert.match(viewPos, /\(vec2\(t\) \+ 0\.5\) \/ vec2\(size\)/);
  assert.doesNotMatch(viewPos, /texture\(/);
});
