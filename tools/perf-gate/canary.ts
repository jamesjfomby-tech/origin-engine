/**
 * Gate canary (spec section 25.3, slice 50): writes a copy of a built page with a deliberate
 * regression injected before anything else on the page runs, so CI can prove on the same
 * runner that the performance gate catches it.
 *
 *   node --experimental-strip-types tools/perf-gate/canary.ts frame|coverage dist/showcase.html dist/canary-frame.html
 *
 *  frame:    every animation frame spends 30% more on the main thread (at least 8 ms).
 *  coverage: every fifth WebGL draw call is dropped, so ground goes missing on screen.
 */
import { readFileSync, writeFileSync } from "node:fs";

export const CANARIES: Record<string, string> = {
  frame: `(() => {
    const raf = window.requestAnimationFrame.bind(window);
    let last = 0, interval = 16;
    window.requestAnimationFrame = (cb) => raf((t) => {
      if (last) interval = t - last;
      last = t;
      const end = performance.now() + Math.max(8, 0.3 * interval);
      while (performance.now() < end) {}
      cb(t);
    });
  })();`,
  coverage: `(() => {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements"]) {
        const f = C.prototype[name];
        if (!f) continue;
        let n = 0;
        C.prototype[name] = function (...a) { if (++n % 5 === 0) return; return f.apply(this, a); };
      }
    }
  })();`,
};

/** The page with the canary's script placed first in <head>. */
export function inject(html: string, kind: string): string {
  const js = CANARIES[kind];
  if (!js) throw new Error(`unknown canary "${kind}" (use ${Object.keys(CANARIES).join(" or ")})`);
  const tag = `<script>/* gate canary: ${kind} */${js}</script>`;
  const at = html.search(/<head[^>]*>/i);
  if (at < 0) throw new Error("the page has no <head>");
  const end = html.indexOf(">", at) + 1;
  return html.slice(0, end) + tag + html.slice(end);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [kind, from, to] = process.argv.slice(2);
  if (!kind || !from || !to) throw new Error("usage: canary.ts frame|coverage <in.html> <out.html>");
  writeFileSync(to, inject(readFileSync(from, "utf8"), kind));
  console.log(`wrote ${to} with the ${kind} canary`);
}
