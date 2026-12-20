/**
 * Builds dist/npm: the installable `@origin-engine/browser` package. TypeScript compiles the modules
 * one to one (no bundle), then one small file per public path re-exports them.
 *
 *   node --experimental-strip-types tools/build-package/main.ts [--pack]
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const out = resolve(root, "dist/npm");

/** Public path -> the modules it re-exports (under packages/, without .ts). */
export const ENTRIES: Record<string, string[]> = {
  // The start-up path stays small: nothing here reaches the orchestrator or an optional library.
  index: ["core/src/types", "core/src/platform", "platform/src/browser"],
  engine: ["core/src/index"],
  host: ["host/src/host", "host/src/systems", "host/src/budget"],
  experience: ["device", "perceptual", "moments", "zones", "governor", "quality-names", "idle", "ambience", "spatial", "surf", "foley", "input", "ui"].map((f) => `experience/src/${f}`).concat("lighting/src/comfort", "assets/src/licence"),
  save: ["experience/src/save"],
  terrain: ["terrain/src/height", "terrain/src/horizon", "terrain/src/surface"],
  vegetation: ["vegetation/src/field", "vegetation/src/plants", "vegetation/src/flora", "renderer/src/plants", "renderer/src/meadow", "renderer/src/trees"],
  water: ["water/src/index", "water/src/flood", "water/src/waves", "renderer/src/water", "renderer/src/waves"],
  sky: ["lighting/src/index", "lighting/src/air", "lighting/src/lights", "renderer/src/look", "renderer/src/sky", "renderer/src/lights", "lighting/src/zones", "lighting/src/moon", "renderer/src/zones", "renderer/src/rim"],
  weather: ["lighting/src/weather", "lighting/src/season", "renderer/src/weather"],
  characters: ["animation/src/rigs", "animation/src/characters", "animation/src/gltf", "animation/src/models", "renderer/src/characters", "renderer/src/baked", "animation/src/herd"],
  particles: ["animation/src/particles", "renderer/src/particles"],
  surfaces: ["materials/src/surfaces", "renderer/src/surfaces"],
  post: ["renderer/src/post"],
  voxel: ["voxel/src/field", "voxel/src/mesh", "voxel/src/world"],
  workers: ["workers/src/jobs", "workers/src/pool"],
  renderer: ["renderer/src/three", "renderer/src/visual", "renderer/src/warm", "webgpu/src/index"],
  intelligence: ["adaptive", "controller", "quality", "memory", "signing", "profile"].map((f) => `intelligence/src/${f}`),
  observability: ["observability/src/index", "observability/src/profiler"],
};

function compile(): void {
  const files = [...new Set(Object.values(ENTRIES).flat())].map((f) => resolve(root, "packages", `${f}.ts`));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    declaration: true,
    types: [],
    rootDir: resolve(root, "packages"),
    outDir: join(out, "lib"),
  });
  const result = program.emit();
  const problems = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics];
  if (problems.length || result.emitSkipped) {
    throw new Error(ts.formatDiagnostics(problems, { getCanonicalFileName: (f) => f, getCurrentDirectory: () => root, getNewLine: () => "\n" }));
  }
}

/** Declarations keep ".ts" in their imports; a package ships .js and .d.ts. */
function fixDeclarations(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) fixDeclarations(path);
    else if (e.name.endsWith(".d.ts")) {
      writeFileSync(path, readFileSync(path, "utf8").replace(/((?:from|import)\s*\(?\s*["']\.[^"']*)\.ts(["'])/g, "$1.js$2"));
    }
  }
}

export function buildPackage(): { name: string; version: string } {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  compile();
  fixDeclarations(join(out, "lib"));
  const exports: Record<string, unknown> = {};
  for (const [name, modules] of Object.entries(ENTRIES)) {
    const body = modules.map((m) => `export * from "./lib/${m}.js";\n`).join("");
    writeFileSync(join(out, `${name}.js`), body);
    writeFileSync(join(out, `${name}.d.ts`), body);
    exports[name === "index" ? "." : `./${name}`] = { types: `./${name}.d.ts`, default: `./${name}.js` };
  }
  writeFileSync(join(out, "worker.js"), `import { installWorker } from "./lib/workers/src/jobs.js";\ninstallWorker(globalThis);\n`);
  writeFileSync(join(out, "worker.d.ts"), "export {};\n");
  exports["./worker"] = { types: "./worker.d.ts", default: "./worker.js" };
  exports["./package.json"] = "./package.json";

  const repo = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const { version } = JSON.parse(readFileSync(join(here, "version.json"), "utf8"));
  const manifest = {
    name: "@origin-engine/browser",
    version,
    description: "Terrain, plants, water, sky, weather, characters and post-processing inside an existing three.js game, with automatic quality.",
    license: repo.license,
    author: "Dr. James Fomby / AIPOSTLE",
    repository: { type: "git", url: "git+https://github.com/jamesjfomby-tech/origin-engine.git" },
    type: "module",
    sideEffects: ["./worker.js"],
    exports,
    peerDependencies: { "3d-tiles-renderer": repo.dependencies["3d-tiles-renderer"], three: repo.dependencies.three },
    peerDependenciesMeta: { "3d-tiles-renderer": { optional: true } },
  };
  writeFileSync(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of ["LICENSE", "NOTICE"]) copyFileSync(resolve(root, f), join(out, f));
  copyFileSync(join(here, "PACKAGE_README.md"), join(out, "README.md"));
  return { name: manifest.name, version };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { name, version } = buildPackage();
  console.log(`dist/npm: ${name} ${version}`);
  if (process.argv.includes("--pack")) {
    execFileSync("npm", ["pack", "--silent", "--pack-destination", resolve(root, "dist")], { cwd: out, stdio: "inherit" });
  }
}
