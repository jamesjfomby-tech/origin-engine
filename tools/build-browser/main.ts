/**
 * Builds dist/origin-engine.browser.js: the engine's browser-safe modules as one classic
 * script that defines globalThis.OriginEngineKit. No bundler and no install: Node's own
 * type stripper removes the TypeScript, and each module keeps its own scope.
 *
 *   node --experimental-strip-types tools/build-browser/main.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const entries = [
  "packages/terrain/src/index.ts",
  "packages/terrain/src/horizon.ts",
  "packages/vegetation/src/field.ts",
  "packages/vegetation/src/baseline.ts",
  "packages/intelligence/src/index.ts",
  "packages/intelligence/src/adaptive.ts",
  "packages/intelligence/src/quality.ts",
  "packages/intelligence/src/global.ts",
  "packages/intelligence/src/collective.ts",
  "packages/intelligence/src/profile.ts",
  "packages/intelligence/src/signing.ts",
  "packages/intelligence/src/memory.ts",
];

const order: string[] = [];
const code = new Map<string, string>();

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
  for (const dep of deps) load(dep);
  order.push(file);
  code.set(file, `__m[${JSON.stringify(relative(root, file))}] = (() => {\n${src}\nreturn { ${exported.join(", ")} };\n})();\n`);
}

for (const entry of entries) load(resolve(root, entry));

const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const out = `/*! Origin Engine ${pkg.version} — browser kit. Apache-2.0. Built from packages/ by tools/build-browser. */
(function () {
"use strict";
const __m = {};
${order.map((f) => code.get(f)).join("\n")}
const kit = { version: ${JSON.stringify(pkg.version)} };
for (const mod of Object.values(__m)) Object.assign(kit, mod);
globalThis.OriginEngineKit = kit;
})();
`;
mkdirSync(resolve(root, "dist"), { recursive: true });
writeFileSync(resolve(root, "dist/origin-engine.browser.js"), out);
// A single-file copy of the showcase, with the kit inlined, for hosting anywhere.
const showcase = readFileSync(resolve(root, "examples/showcase/index.html"), "utf8");
const tag = '<script src="../../dist/origin-engine.browser.js"></script>';
if (!showcase.includes(tag)) throw new Error("examples/showcase/index.html no longer loads the kit");
writeFileSync(resolve(root, "dist/showcase.html"), showcase.replace(tag, () => `<script>\n${out}</script>`));
console.log(`dist/origin-engine.browser.js — ${order.length} modules, ${(out.length / 1024).toFixed(1)} KB`);
