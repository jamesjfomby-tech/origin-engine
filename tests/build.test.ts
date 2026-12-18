import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("the browser kit builds without a bundler and exposes the engine", () => {
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "tools/build-browser/main.ts"]);
  const kit = readFileSync("dist/origin-engine.browser.js", "utf8");
  const sandbox: Record<string, unknown> = { crypto: globalThis.crypto, TextEncoder, btoa, atob, performance };
  sandbox.globalThis = sandbox;
  runInNewContext(kit, sandbox);
  const K = sandbox.OriginEngineKit as Record<string, any>;
  for (const name of ["HorizonLadder", "GrassField", "AdaptiveLearner", "LocalLearner", "auditRoute", "acceptPolicySecure"]) {
    assert.ok(K[name], name);
  }
  const ladder = new K.HorizonLadder(0, 0, { height: K.sampleHeight, levels: 3, gridCells: 8 });
  assert.equal(ladder.covers(0, 0), true);
  for (const name of ["ThreeBackend", "CoverageProbe", "decideBackend", "makeSurface", "lightPlan"]) assert.ok(K[name], name);
  for (const name of ["VoxelWorld", "TypicalVoxelStreamer", "VoxelCollision", "ZeroSettings", "Calibrator", "ZoneMemory", "EventReadiness", "PreparationPacer", "RealmClient", "LocalRealm"]) assert.ok(K[name], name);
  const html = readFileSync("dist/showcase.html", "utf8");
  assert.ok(html.includes("OriginEngineKit") && !html.includes("../../dist/origin-engine.browser.js"));
});

test("the single-file showcases embed three.js for both backends and load nothing from the network", () => {
  for (const [page, app] of [["dist/showcase.html", "showcase.js"], ["dist/voxel.html", "voxel.js"]]) {
    const html = readFileSync(page!, "utf8");
    assert.ok(html.includes('id="src-three-webgl2"') && html.includes('id="src-three-webgpu"'), page);
    assert.ok(!/<script[^>]+src="https?:/i.test(html), `${page}: no script is fetched from a CDN`);
    assert.ok(!html.includes(`src="./${app}"`), `${page}: the page script is inlined`);
    // Inert blocks must not close early: the only </script> inside them is escaped.
    assert.equal(html.split('<script type="text/plain"').length - 1, 2, page);
  }
  for (const name of ["webgl2", "webgpu"]) {
    const src = readFileSync(`dist/three-${name}.js`, "utf8");
    assert.match(src.slice(0, 200), /three\.js 0\.\d+\.\d+, MIT/);
  }
});

test("the voxel showcase carries the character models in the page, byte for byte", () => {
  const html = readFileSync("dist/voxel.html", "utf8"), list = JSON.parse(readFileSync("packages/animation/models/models.json", "utf8")).models;
  assert.ok(list.length >= 7);
  for (const m of list) {
    const data = new RegExp(`<script type="application/octet-stream" id="model-${m.name}">([A-Za-z0-9+/=]+)</script>`).exec(html);
    assert.ok(data, m.name);
    assert.ok(Buffer.from(data![1]!, "base64").equals(readFileSync(`packages/animation/models/${m.file}`)), m.name);
  }
});

test("bundled third-party code carries a licence the project allows", () => {
  const allowed = new Set(["Apache-2.0", "MIT", "BSD-2-Clause", "BSD-3-Clause", "ISC"]);
  for (const dep of ["three", "esbuild", "3d-tiles-renderer", "ws"]) {
    const pkg = JSON.parse(readFileSync(`node_modules/${dep}/package.json`, "utf8"));
    assert.ok(allowed.has(pkg.license), `${dep} is ${pkg.license}`);
  }
});
