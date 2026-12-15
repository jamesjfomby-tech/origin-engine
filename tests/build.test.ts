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
  const html = readFileSync("dist/showcase.html", "utf8");
  assert.ok(html.includes("OriginEngineKit") && !html.includes("../../dist/origin-engine.browser.js"));
});
