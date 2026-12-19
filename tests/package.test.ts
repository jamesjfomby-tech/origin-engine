/** The installable package: built, packed, installed into an empty project and used from there. */
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "esbuild";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const app = mkdtempSync(join(tmpdir(), "origin-engine-package-"));
test.after(() => rmSync(app, { recursive: true, force: true }));

const version = JSON.parse(readFileSync(join(root, "tools/build-package/version.json"), "utf8")).version as string;
const run = (code: string) => {
  const file = join(app, "run.mjs");
  writeFileSync(file, code);
  return execFileSync(process.execPath, [file], { cwd: app, encoding: "utf8" });
};

test("the package builds, packs and installs into an empty project without the network", () => {
  execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "tools/build-package/main.ts", "--pack"], { cwd: root, stdio: "pipe" });
  writeFileSync(join(app, "package.json"), '{ "name": "app", "private": true, "type": "module" }');
  execFileSync("npm", ["install", "--offline", "--no-audit", "--no-fund", join(root, `dist/origin-engine-browser-${version}.tgz`), join(root, "node_modules/three")], { cwd: app, stdio: "pipe" });
  const pkg = JSON.parse(readFileSync(join(app, "node_modules/@origin-engine/browser/package.json"), "utf8"));
  assert.equal(pkg.version, version);
  assert.equal(pkg.dependencies, undefined, "a game gets no extra dependencies");
  assert.equal(pkg.peerDependencies.three, "^0.187.0", "the game brings three.js");
  assert.equal(pkg.peerDependenciesMeta.three, undefined, "and cannot leave it out by accident");
  for (const f of ["LICENSE", "NOTICE", "README.md"]) readFileSync(join(app, "node_modules/@origin-engine/browser", f));
});

test("every public path loads, and modules are shared between paths", () => {
  run(`
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    const { exports } = JSON.parse(readFileSync("node_modules/@origin-engine/browser/package.json", "utf8"));
    for (const path of Object.keys(exports)) if (!/worker$|json$/.test(path)) {
      const m = await import("@origin-engine/browser" + path.slice(1));
      assert.ok(Object.keys(m).length > 0, path);
    }
    const { configurePlatform, platform } = await import("@origin-engine/browser");
    const { OriginEngine } = await import("@origin-engine/browser/engine");
    const { readSignals, ZeroSettings } = await import("@origin-engine/browser/experience");
    configurePlatform({ navigator: { hardwareConcurrency: 12 } });
    assert.equal((await readSignals()).cores, 12, "experience reads the platform the game installed");
    const g = new ZeroSettings({ length: 5, start: 2 });
    for (let i = 0; i < 600 && g.level === 2; i++) g.frame({ t: i * 40, frameMs: 40, workMs: 40, zone: "a", cut: true });
    assert.ok(g.level > 2, "slow frames lower optional detail");
    const { HorizonLadder } = await import("@origin-engine/browser/terrain");
    const l = new HorizonLadder(0, 0, { height: (x, z) => Math.sin(x) + z * 0, color: () => [1, 1, 1], levels: 3, gridCells: 8 });
    assert.equal(l.covers(0, 0), true);
    assert.equal(typeof OriginEngine.create, "function");
  `);
});

test("imports inside the package stay inside it, and three.js is never imported", () => {
  const base = join(app, "node_modules/@origin-engine/browser");
  for (const name of readdirSync(base, { recursive: true, encoding: "utf8" })) {
    if (!/\.(js|d\.ts)$/.test(name)) continue;
    const src = readFileSync(join(base, name), "utf8");
    for (const m of src.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']/gm)) {
      assert.ok(m[1]!.startsWith("."), `${name} imports ${m[1]}`);
      const target = resolve(dirname(join(base, name)), m[1]!);
      assert.ok(target.startsWith(base), `${name} reaches outside: ${m[1]}`);
      readFileSync(name.endsWith(".d.ts") ? target.replace(/\.js$/, ".d.ts") : target);
    }
  }
});

test("a bundler can build every path in a game that has no optional libraries", async () => {
  const pkg = JSON.parse(readFileSync(join(app, "node_modules/@origin-engine/browser/package.json"), "utf8"));
  const optional = Object.keys(pkg.peerDependenciesMeta);
  for (const system of ["host", "terrain", "vegetation", "water", "sky", "weather", "characters", "particles", "surfaces", "post", "workers", "voxel", "experience"]) assert.ok(pkg.exports[`./${system}`], `no entry for ${system}`);
  for (const path of Object.keys(pkg.exports).filter((p) => !/json$/.test(p))) {
    // Only the orchestrator may name an optional library; everything else resolves on its own.
    const external = path === "./engine" ? optional : [];
    await build({
      stdin: { contents: `import * as m from "@origin-engine/browser${path.slice(1)}"; console.log(m);`, resolveDir: app },
      bundle: true, write: false, format: "esm", platform: "browser", external, logLevel: "silent",
      logOverride: { "unsupported-dynamic-import": "error" },
      plugins: [{ name: "missing-is-an-error", setup(b) {
        // esbuild forgives a missing import() inside try; other bundlers do not.
        b.onResolve({ filter: /^[^./]/ }, (a) => a.path.startsWith("@origin-engine/browser") || external.includes(a.path) ? undefined : { errors: [{ text: `${path} needs ${a.path}, which the game does not have` }] });
      } }],
    });
  }
});

test("the packaged worker answers a job on a real thread", () => {
  const out = run(`
    import { Worker } from "node:worker_threads";
    import { once } from "node:events";
    import { GenerationPool } from "@origin-engine/browser/workers";
    const url = import.meta.resolve("@origin-engine/browser/worker");
    // A browser worker's onmessage and postMessage, on a Node thread.
    const boot = \`import { parentPort } from "node:worker_threads";
      globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
      parentPort.on("message", (data) => globalThis.onmessage({ data }));
      await import(\${JSON.stringify(url)});\`;
    const threads = [];
    const pool = new GenerationPool({ size: 1, spawn: () => {
      const w = new Worker(new URL("data:text/javascript," + encodeURIComponent(boot)));
      threads.push(w);
      const like = { onmessage: null, onerror: null, postMessage: (m, t) => w.postMessage(m, t), terminate: () => w.terminate() };
      w.on("message", (data) => like.onmessage?.({ data }));
      w.on("error", (e) => like.onerror?.(e));
      return like;
    } });
    threads[0].postMessage({ kind: "nonsense", id: 7 });
    const [reply] = await once(threads[0], "message");
    console.log(JSON.stringify(reply));
    await threads[0].terminate();
  `);
  const reply = JSON.parse(out);
  assert.equal(reply.id, 7, "the installed handler replied to this job");
});

test("a strict TypeScript project can use the declarations", () => {
  mkdirSync(join(app, "src"), { recursive: true });
  const paths = Object.keys(JSON.parse(readFileSync(join(app, "node_modules/@origin-engine/browser/package.json"), "utf8")).exports).filter((p) => !/json$/.test(p));
  const file = join(app, "src/use.ts");
  writeFileSync(file, `${paths.map((p, i) => `import * as m${i} from "@origin-engine/browser${p.slice(1)}";\nexport { m${i} };`).join("\n")}
import { ZeroSettings } from "@origin-engine/browser/experience";
export const level: number = new ZeroSettings({ length: 3, start: 1 }).level;
// @ts-expect-error: options are typed
new ZeroSettings({ length: "3" });
`);
  for (const [module, moduleResolution] of [[ts.ModuleKind.ESNext, ts.ModuleResolutionKind.Bundler], [ts.ModuleKind.NodeNext, ts.ModuleResolutionKind.NodeNext]] as const) {
    const program = ts.createProgram([file], { strict: true, noEmit: true, module, moduleResolution, target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], types: [], skipLibCheck: false });
    const problems = ts.getPreEmitDiagnostics(program);
    assert.equal(problems.length, 0, ts.formatDiagnostics(problems, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => app, getNewLine: () => "\n" }));
  }
});

test("a fresh Vite app runs the height-map showcase from the installed package alone", async () => {
  // The showcase's own files, unchanged, beside an index.html. `vite build` follows every import,
  // the worker's included; tools/browser-bench/heightmap.ts runs the result in a browser.
  const { build: viteBuild } = await import("vite");
  for (const f of ["index.html", "main.js", "game.js", "surface.js", "spawn.js", "horse.js", "village.js", "worker.js"]) writeFileSync(join(app, f), readFileSync(join(root, "examples/heightmap", f)));
  const outDir = join(root, "dist/vite-app");
  await viteBuild({ root: realpathSync(app), base: "./", configFile: false, logLevel: "silent", build: { outDir, emptyOutDir: true, chunkSizeWarningLimit: 4000 } });
  const files = readdirSync(join(outDir, "assets")), worker = files.find((f) => /^worker-.*\.js$/.test(f)), main = files.find((f) => /^index-.*\.js$/.test(f));
  assert.ok(worker && main, files.join(", "));
  const code = readFileSync(join(outDir, "assets", worker), "utf8"), page = readFileSync(join(outDir, "assets", main), "utf8") + readFileSync(join(outDir, "index.html"), "utf8");
  assert.match(code, /onmessage/, "the worker answers jobs");
  assert.ok(code.length < 60_000, `the worker carries no renderer: ${code.length} bytes`);
  assert.ok(page.includes(worker), "the page starts the game's own worker");
  assert.doesNotMatch(page + code, /(?:src|href|import|from)\s*[=(]?\s*["']https?:\/\//, "nothing comes from another server");
});
