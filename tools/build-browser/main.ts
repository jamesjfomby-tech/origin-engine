/**
 * Builds dist/origin-engine.browser.js: the engine's browser-safe modules as one classic
 * script that defines globalThis.OriginEngineKit. No bundler: Node's own type stripper
 * removes the TypeScript, and each module keeps its own scope.
 *
 * It also writes three.js for each render backend as a classic script (dist/three-webgl2.js
 * defines globalThis.THREE, dist/three-webgpu.js defines globalThis.THREE_WEBGPU with TSL),
 * minified from node_modules/three by esbuild. dist/showcase.html embeds all of it, so the
 * showcase loads nothing from the network and works offline.
 *
 *   node --experimental-strip-types tools/build-browser/main.ts
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { ENTRIES } from "../build-package/main.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const entries = [
  // The host platform first: the kit installs browserPlatform() when it loads (spec 25.1).
  "packages/core/src/platform.ts",
  "packages/platform/src/browser.ts",
  "packages/terrain/src/index.ts",
  "packages/terrain/src/horizon.ts",
  "packages/terrain/src/surface.ts",
  "packages/webgpu/src/index.ts",
  "packages/renderer/src/three.ts",
  "packages/renderer/src/visual.ts",
  "packages/renderer/src/warm.ts",
  "packages/experience/src/idle.ts",
  "packages/renderer/src/look.ts",
  "packages/renderer/src/post.ts",
  "packages/renderer/src/water.ts",
  "packages/renderer/src/waves.ts",
  "packages/renderer/src/sky.ts",
  "packages/water/src/waves.ts",
  "packages/lighting/src/season.ts",
  "packages/lighting/src/air.ts",
  "packages/experience/src/surf.ts",
  "packages/experience/src/foley.ts",
  "packages/animation/src/herd.ts",
  "packages/renderer/src/baked.ts",
  "packages/renderer/src/weather.ts",
  "packages/renderer/src/plants.ts",
  "packages/renderer/src/meadow.ts",
  "packages/renderer/src/trees.ts",
  "packages/vegetation/src/plants.ts",
  "packages/vegetation/src/flora.ts",
  "packages/water/src/index.ts",
  "packages/water/src/flood.ts",
  "packages/lighting/src/index.ts",
  "packages/lighting/src/weather.ts",
  "packages/lighting/src/lights.ts",
  "packages/renderer/src/lights.ts",
  "packages/voxel/src/field.ts",
  "packages/voxel/src/mesh.ts",
  "packages/voxel/src/world.ts",
  "packages/voxel/src/baseline.ts",
  "packages/materials/src/surfaces.ts",
  "packages/renderer/src/surfaces.ts",
  "packages/observability/src/profiler.ts",
  "packages/cache/src/entry.ts",
  "packages/cache/src/cache.ts",
  "packages/cache/src/stores.ts",
  "packages/workers/src/jobs.ts",
  "packages/workers/src/pool.ts",
  "packages/vegetation/src/field.ts",
  "packages/vegetation/src/baseline.ts",
  "packages/intelligence/src/index.ts",
  "packages/intelligence/src/adaptive.ts",
  "packages/intelligence/src/controller.ts",
  "packages/intelligence/src/quality.ts",
  "packages/intelligence/src/global.ts",
  "packages/intelligence/src/collective.ts",
  "packages/intelligence/src/profile.ts",
  "packages/intelligence/src/signing.ts",
  "packages/intelligence/src/memory.ts",
  "packages/experience/src/device.ts",
  "packages/experience/src/perceptual.ts",
  "packages/experience/src/moments.ts",
  "packages/experience/src/zones.ts",
  "packages/experience/src/governor.ts",
  "packages/experience/src/quality-names.ts",
  "packages/host/src/host.ts",
  "packages/experience/src/ambience.ts",
  "packages/experience/src/spatial.ts",
  "packages/experience/src/input.ts",
  "packages/experience/src/ui.ts",
  "packages/experience/src/save.ts",
  "packages/entities/src/world.ts",
  "packages/animation/src/rigs.ts",
  "packages/animation/src/characters.ts",
  "packages/animation/src/gltf.ts",
  "packages/animation/src/models.ts",
  "packages/renderer/src/characters.ts",
  "packages/animation/src/particles.ts",
  "packages/renderer/src/particles.ts",
  "packages/networking/src/sim.ts",
  "packages/networking/src/protocol.ts",
  "packages/networking/src/client.ts",
  "packages/server/src/sha256.ts",
  "packages/server/src/store.ts",
  "packages/server/src/realm.ts",
  "packages/server/src/host.ts",
  "packages/server/src/local.ts",
];

const order: string[] = [];
const code = new Map<string, string>();
const uses = new Map<string, string[]>();

function load(file: string): void {
  if (code.has(file)) return;
  code.set(file, "");
  let src = stripTypeScriptTypes(readFileSync(file, "utf8"));
  const deps: string[] = [];
  src = src.replace(/import\s*\{([^}]*)\}\s*from\s*["'](\.[^"']+)["'];?/g, (_m, names: string, spec: string) => {
    const dep = resolve(dirname(file), spec);
    deps.push(dep);
    const list = names.split(",").map((n) => n.trim()).filter(Boolean).map((n) => n.replace(/\s+as\s+/, ": "));
    return list.length ? `const { ${list.join(", ")} } = __m[${JSON.stringify(relative(root, dep))}];` : "";
  });
  if (/^\s*import\s/m.test(src)) throw new Error(`Unsupported import form in ${relative(root, file)}`);
  const exported: string[] = [];
  src = src.replace(/^export\s+(async\s+function|function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm, (_m, kind: string, name: string) => {
    exported.push(name);
    return `${kind} ${name}`;
  });
  if (/^export\s/m.test(src)) throw new Error(`Unsupported export form in ${relative(root, file)}`);
  uses.set(file, deps);
  for (const dep of deps) load(dep);
  order.push(file);
  code.set(file, `__m[${JSON.stringify(relative(root, file))}] = (() => {\n${src}\nreturn { ${exported.join(", ")} };\n})();\n`);
}

for (const entry of entries) load(resolve(root, entry));

// The world cache keeps what these modules make (slice 49). Their code, and everything they
// import, names the cache: change any of it and every stored entry is stale.
const makers = new Set<string>();
const reach = (f: string): void => { if (!makers.has(f)) { makers.add(f); uses.get(f)!.forEach(reach); } };
for (const f of ["packages/voxel/src/mesh.ts", "packages/materials/src/surfaces.ts", "packages/cache/src/entry.ts"]) reach(resolve(root, f));
const generatorId = createHash("sha256").update([...makers].sort().map((f) => code.get(f)).join("\n")).digest("hex").slice(0, 16);

const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
// Section 14: the controller each workload uses is the one the browser comparison kept
// (benchmarks/browser/section14.json). Without that file, nothing is decided yet.
const decisionFile = resolve(root, "benchmarks/browser/section14.json");
const decision = existsSync(decisionFile) ? JSON.parse(readFileSync(decisionFile, "utf8")).decision ?? null : null;

// The kit keeps its own source (kit.source), so a worker pool can start workers from the
// same code without another file. Loaded inside a Web Worker, it installs the job handler.
const out = `/*! Origin Engine ${pkg.version} — browser kit. Apache-2.0. Built from packages/ by tools/build-browser. */
(function originEngineKit() {
"use strict";
const __m = {};
${order.map((f) => code.get(f)).join("\n")}
const kit = { version: ${JSON.stringify(pkg.version)}, generatorId: ${JSON.stringify(generatorId)} };
for (const mod of Object.values(__m)) Object.assign(kit, mod);
// The page and its workers reach the host only through this platform (spec section 25.1).
kit.configurePlatform(kit.browserPlatform());
kit.source = "(" + originEngineKit.toString() + ")();";
kit.controllerDecision = ${JSON.stringify(decision)};
globalThis.OriginEngineKit = kit;
if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) kit.installWorker(globalThis);
})();
`;
mkdirSync(resolve(root, "dist"), { recursive: true });
writeFileSync(resolve(root, "dist/origin-engine.browser.js"), out);

// three.js for each backend, as classic scripts. Loaded lazily by the page, so a WebGL 2
// session never parses the WebGPU build and the reverse.
if (!existsSync(resolve(root, "node_modules/three/package.json")) || !existsSync(resolve(root, "node_modules/esbuild/package.json"))) {
  throw new Error("three and esbuild are not installed. Run npm install first.");
}
const { build } = await import("esbuild");
const threeVersion = JSON.parse(readFileSync(resolve(root, "node_modules/three/package.json"), "utf8")).version;
async function threeScript(contents: string, globalName: string): Promise<string> {
  const result = await build({
    stdin: { contents, resolveDir: root },
    bundle: true,
    minify: true,
    format: "iife",
    globalName,
    write: false,
    legalComments: "inline",
    logLevel: "silent",
  });
  return `/*! three.js ${threeVersion}, MIT licence, (c) three.js authors. */\n${result.outputFiles[0]!.text}`;
}
const threeSources: Record<string, string> = {
  // Cascaded shadow maps (slice 47) ship with three as an add-on under the same MIT licence.
  webgl2: await threeScript("export * from 'three'; export { CSM } from 'three/addons/csm/CSM.js'; export { CSMShader } from 'three/addons/csm/CSMShader.js';", "THREE"),
  webgpu: await threeScript("export * from 'three/webgpu'; export * as TSL from 'three/tsl'; export { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';", "THREE_WEBGPU"),
};
for (const [name, src] of Object.entries(threeSources)) writeFileSync(resolve(root, `dist/three-${name}.js`), src);

// Single-file copies of the showcases, with everything inlined, for hosting anywhere.
// Libraries a page loads on demand are inlined as inert text blocks it can execute later.
const tag = '<script src="../../dist/origin-engine.browser.js"></script>';
const inert = (id: string, src: string) => `<script type="text/plain" id="${id}">${src.replace(/<\/(script)/gi, "<\\/$1")}</script>`;
const embedded = Object.entries(threeSources).map(([name, src]) => inert(`src-three-${name}`, src)).join("\n");
// Character models (slice 47), as data a page decodes itself: no request, so a saved copy works offline.
const modelDir = resolve(root, "packages/animation/models");
const models = readdirSync(modelDir).filter((f) => f.endsWith(".glb")).sort()
  .map((f) => `<script type="application/octet-stream" id="model-${f.slice(0, -4)}">${readFileSync(resolve(modelDir, f)).toString("base64")}</script>`).join("\n");
const pages = [
  { dir: "examples/showcase", app: "showcase.js", out: "dist/showcase.html" },
  { dir: "examples/voxel", app: "voxel.js", out: "dist/voxel.html", data: models },
];
const sizes: string[] = [];
for (const page of pages) {
  const html = readFileSync(resolve(root, page.dir, "index.html"), "utf8");
  if (!html.includes(tag)) throw new Error(`${page.dir}/index.html no longer loads the kit`);
  const appTag = `<script src="./${page.app}"></script>`;
  if (!html.includes(appTag)) throw new Error(`${page.dir}/index.html no longer loads ${page.app}`);
  const app = readFileSync(resolve(root, page.dir, page.app), "utf8");
  const single = html.replace(tag, () => `<script>\n${out}</script>\n${embedded}${page.data ? `\n${page.data}` : ""}`).replace(appTag, () => `<script>\n${app}</script>`);
  if (/src="https?:/.test(single)) throw new Error(`${page.out} would load a script from the network`);
  writeFileSync(resolve(root, page.out), single);
  sizes.push(`${page.out} ${(single.length / 1024).toFixed(0)} KB`);
}

// The height-map showcase is written the way a game uses the package: ES modules that import
// @origin-engine/browser and three, with a worker of its own. Here the same files are bundled
// straight from packages/ into one page; tests/package.test.ts builds them from the package.
const fromSource = (spawn?: string) => ({
  name: "origin-engine-from-source",
  setup(b: any) {
    b.onResolve({ filter: /^@origin-engine\/browser(\/|$)/ }, (a: any) => ({ path: a.path.slice("@origin-engine/browser".length + 1) || "index", namespace: "origin" }));
    b.onLoad({ filter: /.*/, namespace: "origin" }, (a: any) => {
      if (!ENTRIES[a.path]) throw new Error(`@origin-engine/browser has no path "${a.path}"`);
      return { contents: ENTRIES[a.path]!.map((m) => `export * from "./packages/${m}.ts";`).join("\n"), resolveDir: root, loader: "ts" };
    });
    if (spawn) b.onLoad({ filter: /heightmap\/spawn\.js$/ }, () => ({ contents: spawn }));
  },
});
async function heightmap(entry: string, format: "iife" | "esm", spawn?: string): Promise<string> {
  const r = await build({ entryPoints: [resolve(root, "examples/heightmap", entry)], bundle: true, minify: true, format, target: "es2022", write: false, legalComments: "inline", logLevel: "silent", plugins: [fromSource(spawn)] });
  return r.outputFiles[0]!.text;
}
{
  const worker = await heightmap("worker.js", "iife");
  const app = await heightmap("main.js", "esm", `const url = URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: "text/javascript" })); export const spawn = () => new Worker(url);`);
  const html = readFileSync(resolve(root, "examples/heightmap/index.html"), "utf8"), appTag = '<script type="module" src="./main.js"></script>';
  if (!html.includes(appTag)) throw new Error("examples/heightmap/index.html no longer loads main.js");
  // A module script keeps the page's top-level await.
  const single = html.replace(appTag, () => `<script type="module">${app.replace(/<\/(script)/gi, "<\\/$1")}</script>`);
  writeFileSync(resolve(root, "dist/heightmap.html"), single);
  sizes.push(`dist/heightmap.html ${(single.length / 1024).toFixed(0)} KB (its worker ${(worker.length / 1024).toFixed(0)} KB)`);
}
console.log(`dist/origin-engine.browser.js — ${order.length} modules, ${(out.length / 1024).toFixed(1)} KB`);
console.log(`dist/three-webgl2.js ${(threeSources.webgl2!.length / 1024).toFixed(0)} KB, dist/three-webgpu.js ${(threeSources.webgpu!.length / 1024).toFixed(0)} KB (three ${threeVersion})`);
console.log(`${sizes.join(", ")}, no network scripts`);
