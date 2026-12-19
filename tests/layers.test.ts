/**
 * Onion layers (spec section 25.1, slice 48). Every package is given a ring; imports may
 * only point inward (to the same ring or a lower one), and browser, Node and three.js may be
 * used only in rings 3 (adapters) and 4 (apps: examples, tools, tests). Rings 0–2 reach the
 * host only through the Platform port in packages/core/src/platform.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configurePlatform, platform } from "../packages/core/src/platform.ts";
import { browserPlatform } from "../packages/platform/src/browser.ts";
import { OriginEngine as Moved } from "../packages/engine/src/engine.ts";
import { OriginEngine as OldPath } from "../packages/core/src/engine.ts";
import { OriginEngine as OldIndex } from "../packages/core/src/index.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE_CONFIG = { targetFPS: 60, optimization: "adaptive" as const, visualIntegrity: "strict" as const, localLearning: false, collectiveLearning: false };

/** Ring of each package. Ring 4 (apps) is everything outside packages/. */
export const RINGS: Record<string, number> = {
  core: 0,
  // Domain: pure logic, no host.
  terrain: 1, voxel: 1, vegetation: 1, physics: 1, navigation: 1, animation: 1, lighting: 1, materials: 1, water: 1,
  entities: 1, world: 1, assets: 1, intelligence: 1, experience: 1, accessibility: 1, observability: 1, networking: 1,
  // Application: orchestration and plans.
  engine: 2, cache: 2, scheduler: 2, strategies: 2, streaming: 2, sdk: 2, recovery: 2,
  // Adapters: the host, the GPU and the network.
  host: 3, renderer: 3, webgl: 3, webgpu: 3, workers: 3, server: 3, platform: 3,
};

/** Files whose ring differs from their package's, with the reason. */
export const FILE_RINGS: Record<string, { ring: number; why: string }> = {
  "packages/core/src/index.ts": { ring: 2, why: "Compatibility barrel: also re-exports OriginEngine (ring 2) for the old import path." },
  "packages/core/src/engine.ts": { ring: 2, why: "Compatibility re-export of packages/engine for the old import path." },
  "packages/renderer/src/index.ts": { ring: 1, why: "ShaderLibrary: shader-variant planning with no GPU or three.js; the rest of the renderer is ring 3." },
};

/** Host APIs that rings 0–2 must not touch (performance, timers, TextEncoder, crypto.getRandomValues and structuredClone are the same everywhere and allowed). */
const HOST = /(?<![.\w$])(window|document|navigator|localStorage|sessionStorage|indexedDB|requestAnimationFrame|cancelAnimationFrame|AudioContext|webkitAudioContext|OfflineAudioContext|WebSocket|Worker|SharedWorker|fetch|matchMedia|HTMLElement|HTMLCanvasElement|OffscreenCanvas|createImageBitmap|location|getComputedStyle|devicePixelRatio|process|Buffer|require|__dirname)\b(?!\s*\??:)/g;
const SUBTLE = /\bcrypto\s*\.\s*subtle\b/;

export interface SourceFile {
  path: string;
  src: string;
}
export interface Violation {
  file: string;
  kind: "outward-import" | "host-api" | "node-import" | "three-import" | "unknown-package";
  detail: string;
}

/** Comments and string contents removed (import specifiers are read before this). */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1")
    .replace(/`(?:[^`\\]|\\.)*`/g, "``")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
}

function ringOf(path: string): number | null {
  if (FILE_RINGS[path]) return FILE_RINGS[path]!.ring;
  const m = /^packages\/([^/]+)\//.exec(path);
  if (!m) return 4;
  return RINGS[m[1]!] ?? null;
}

/** Every rule, on any set of files (so the test can also feed it a deliberate violation). */
export function checkLayers(files: SourceFile[]): Violation[] {
  const out: Violation[] = [];
  for (const f of files) {
    const ring = ringOf(f.path);
    if (ring === null) {
      out.push({ file: f.path, kind: "unknown-package", detail: "package has no ring in RINGS" });
      continue;
    }
    if (ring === 4) continue;
    const specs = [...f.src.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!);
    for (const spec of specs) {
      if (spec.startsWith("node:") || ["fs", "path", "os", "url", "http", "crypto", "worker_threads", "child_process"].includes(spec)) {
        if (ring < 3) out.push({ file: f.path, kind: "node-import", detail: spec });
        continue;
      }
      if (spec === "three" || spec.startsWith("three/")) {
        if (ring < 3) out.push({ file: f.path, kind: "three-import", detail: spec });
        continue;
      }
      if (!spec.startsWith(".")) continue;
      const target = relative(root, resolve(root, dirname(f.path), spec)).split("\\").join("/");
      const tr = ringOf(target);
      if (tr === null) out.push({ file: f.path, kind: "unknown-package", detail: target });
      else if (tr > ring) out.push({ file: f.path, kind: "outward-import", detail: `ring ${ring} imports ${target} (ring ${tr})` });
    }
    if (ring < 3) {
      const c = code(f.src);
      const hits = new Set([...c.matchAll(HOST)].map((m) => m[1]!));
      if (SUBTLE.test(c)) hits.add("crypto.subtle");
      if (/\bTHREE\s*\./.test(c)) hits.add("THREE");
      for (const h of hits) out.push({ file: f.path, kind: "host-api", detail: h });
    }
  }
  return out;
}

function sources(): SourceFile[] {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|js|mjs)$/.test(n) ? [p] : [];
    });
  return readdirSync(join(root, "packages"))
    .filter((p) => statSync(join(root, "packages", p)).isDirectory())
    .flatMap((p) => walk(join(root, "packages", p, "src")))
    .map((p) => ({ path: relative(root, p).split("\\").join("/"), src: readFileSync(p, "utf8") }));
}

test("every package has a ring, and imports only point inward", () => {
  const files = sources();
  assert.ok(files.length > 80, `read ${files.length} files`);
  const bad = checkLayers(files);
  assert.deepEqual(bad, [], bad.map((v) => `${v.file}: ${v.kind} ${v.detail}`).join("\n"));
});

test("the layer test catches an outward import, a host API, Node and three.js in an inner ring", () => {
  const caught = checkLayers([
    { path: "packages/terrain/src/bad.ts", src: 'import { VoxelView } from "../../renderer/src/three.ts";' },
    { path: "packages/core/src/bad.ts", src: 'import { OriginEngine } from "../../engine/src/engine.ts";' },
    { path: "packages/voxel/src/bad.ts", src: 'import { thing } from "../../core/src/index.ts";' },
    { path: "packages/experience/src/bad.ts", src: "export const ctx = () => new AudioContext();\nconst d = document.body;" },
    { path: "packages/intelligence/src/bad.ts", src: "const s = globalThis.crypto.subtle;" },
    { path: "packages/engine/src/bad.ts", src: 'import { readFileSync } from "node:fs";\nimport * as T from "three";' },
    { path: "packages/newthing/src/a.ts", src: "" },
  ]);
  const has = (file: string, kind: Violation["kind"], detail?: string) =>
    assert.ok(caught.some((v) => v.file === file && v.kind === kind && (!detail || v.detail.includes(detail))), `${file} ${kind} ${detail ?? ""}\n${JSON.stringify(caught, null, 1)}`);
  has("packages/terrain/src/bad.ts", "outward-import", "renderer/src/three.ts");
  has("packages/core/src/bad.ts", "outward-import", "engine/src/engine.ts");
  has("packages/voxel/src/bad.ts", "outward-import", "core/src/index.ts (ring 2)");
  has("packages/experience/src/bad.ts", "host-api", "AudioContext");
  has("packages/experience/src/bad.ts", "host-api", "document");
  has("packages/intelligence/src/bad.ts", "host-api", "crypto.subtle");
  has("packages/engine/src/bad.ts", "node-import", "node:fs");
  has("packages/engine/src/bad.ts", "three-import", "three");
  has("packages/newthing/src/a.ts", "unknown-package");
  // Not violations: option names, property access, comments, strings, and adapters.
  const clean = checkLayers([
    { path: "packages/experience/src/ok.ts", src: '// uses window and document in a comment\nconst o = { window: 12 };\nconst w = o.window;\ninterface X { window?: number }\nconst s = "navigator";\nconst t = performance.now();' },
    { path: "packages/platform/src/ok.ts", src: "const a = new AudioContext(); const d = document;" },
    { path: "examples/x/main.ts", src: 'import { readFileSync } from "node:fs"; const w = window;' },
  ]);
  assert.deepEqual(clean, []);
});

test("old import paths keep working: OriginEngine from core and from its new package are one class", () => {
  assert.equal(OldPath, Moved);
  assert.equal(OldIndex, Moved);
});

test("the browser platform takes only what a host offers, and configurePlatform can be restored", () => {
  const frames: number[] = [];
  const fake = {
    requestAnimationFrame: (cb: () => void) => (frames.push(1), 7),
    cancelAnimationFrame: () => frames.push(-1),
    navigator: { hardwareConcurrency: 8, maxTouchPoints: 5, getGamepads: () => [null] },
    screen: { width: 390, height: 844 },
    devicePixelRatio: 3,
    document: { hidden: true },
    AudioContext: class { kind = "audio"; },
  };
  const p = browserPlatform(fake);
  assert.equal(p.name, "browser");
  assert.equal(p.requestFrame!(() => {}), 7);
  assert.deepEqual(p.screen, { width: 390, height: 844, dpr: 3 });
  assert.equal((p.audioContext!() as any).kind, "audio");
  assert.equal(p.isHidden!(), true);
  assert.equal(p.gamepads!().length, 1);
  assert.equal(p.subtle, undefined, "no WebCrypto in this host: left out, not faked");
  assert.equal(p.fetch, undefined);
  // A worker scope: no frames, document or audio.
  const w = browserPlatform({ navigator: {}, crypto: { subtle: {} } });
  assert.equal(w.requestFrame, undefined);
  assert.equal(w.document, undefined);
  assert.equal(w.audioContext, undefined);
  assert.ok(w.subtle);
  const before = platform();
  const prev = configurePlatform(p);
  assert.equal(prev, before);
  assert.equal(platform().name, "browser");
  configurePlatform(prev);
  assert.equal(platform().name, before.name, "the previous platform is back");
});

test("with no frame loop on the platform, the engine says to call step() instead", async () => {
  const prev = configurePlatform({ name: "bare" });
  try {
    const engine = await Moved.create(ENGINE_CONFIG);
    assert.throws(() => engine.start(), /step\(\)/);
    engine.step(1 / 60);
  } finally {
    configurePlatform(prev);
  }
});
