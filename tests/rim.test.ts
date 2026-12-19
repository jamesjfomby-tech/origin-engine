import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { RimLight, rimStrength } from "../packages/renderer/src/rim.ts";
import { skyAt } from "../packages/lighting/src/index.ts";

test("The edge is faint under a high sun, strong at night and in a cave, and never jumps as the sun goes down", () => {
  assert.ok(rimStrength(50) <= 0.06);
  assert.ok(rimStrength(-20) >= 0.49);
  assert.ok(rimStrength(50, 1) >= 0.49);
  for (let e = -30; e < 60; e += 0.5) assert.ok(Math.abs(rimStrength(e) - rimStrength(e + 0.5)) < 0.03);
});

test("The edge takes the sky's colour at the hour's strength, and the game may turn it off", () => {
  const rim = new RimLight(THREE);
  const brightest = () => Math.max(rim.uniform.value.r, rim.uniform.value.g, rim.uniform.value.b);
  rim.frame(skyAt(12));
  const noon = brightest();
  rim.frame(skyAt(0));
  assert.ok(brightest() > noon * 4, `${brightest()} at night, ${noon} at noon`);
  rim.amount = 0;
  rim.frame(skyAt(0));
  assert.equal(brightest(), 0);
});

test("A worn material keeps the game's own hook, and dispose gives it back", () => {
  const rim = new RimLight(THREE), m = new THREE.MeshStandardMaterial();
  let called = 0;
  const own = () => { called++; };
  m.onBeforeCompile = own;
  assert.equal(rim.wear(m), true);
  assert.equal(rim.wear(m), false, "once is enough");
  assert.equal(rim.wear(new THREE.MeshBasicMaterial()), false, "an unlit material has no edge to light");
  const shader: any = { uniforms: {}, vertexShader: "", fragmentShader: "#include <opaque_fragment>" };
  (m as any).onBeforeCompile(shader, null);
  assert.equal(called, 1);
  assert.equal(shader.uniforms.uRim, rim.uniform);
  assert.ok(shader.fragmentShader.includes("rimEdge") && shader.fragmentShader.includes("#include <opaque_fragment>"));
  const copy: any = { uniforms: {}, vertexShader: "", fragmentShader: shader.fragmentShader };
  (m as any).onBeforeCompile(copy, null);
  assert.equal(copy.fragmentShader, shader.fragmentShader, "never twice in one shader");
  rim.dispose();
  assert.equal(m.onBeforeCompile, own);
});
