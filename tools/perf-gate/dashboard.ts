/**
 * Performance dashboard (spec section 25.3, slice 50): one static page for GitHub Pages.
 *
 *  - Reference hardware: every showcase and voxel result committed in benchmarks/browser,
 *    with the machine and renderer it was measured on.
 *  - Continuous integration: the gate's history on main (one entry per merge), charted.
 *
 *   node --experimental-strip-types tools/perf-gate/dashboard.ts [--history h.json] [--out _site/perf/index.html]
 *   node --experimental-strip-types tools/perf-gate/dashboard.ts --append h.json --gate gate.json --head run.json --sha <sha>
 *
 * The page is self-contained: inline SVG, no scripts and nothing loaded from a network.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export interface HistoryEntry {
  sha: string;
  date: string;
  pass: boolean;
  gpu: string;
  softwareRendering: boolean;
  p95: number | null;
  p99: number | null;
  workP95: number | null;
  stalls: number | null;
  coverage: number | null;
  heapMB: number | null;
}

export interface ReferenceRow {
  file: string;
  kind: "showcase" | "voxel";
  date: string;
  gpu: string;
  softwareRendering: boolean;
  fps: number | null;
  p95: number | null;
  p99: number | null;
  stalls: number | null;
  coverage: number | null;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One row per committed result that has frame times. */
export function referenceRows(dir = join(root, "benchmarks/browser")): ReferenceRow[] {
  const rows: ReferenceRow[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    let j: any;
    try {
      j = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch {
      continue;
    }
    const env = j.env ?? {};
    if (j.summary?.frameMs) {
      const s = j.summary;
      rows.push({ file: f, kind: "showcase", date: j.date ?? "", gpu: env.gpu ?? "", softwareRendering: !!env.softwareRendering, fps: num(s.fps), p95: num(s.frameMs.p95), p99: num(s.frameMs.p99), stalls: num(s.stallsOver50ms), coverage: num(s.groundCoverage?.origin?.min) });
    } else if (Array.isArray(j.visits) && j.visits[0]?.frameMs) {
      const v = j.visits[0];
      rows.push({ file: f, kind: "voxel", date: j.date ?? "", gpu: env.gpu ?? "", softwareRendering: !!env.softwareRendering, fps: num(v.fps), p95: num(v.frameMs.p95), p99: num(v.frameMs.p99), stalls: num(v.stallsOver50ms), coverage: num(v.groundCoverage?.origin?.min) });
    }
  }
  return rows.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Append one gate result to the history (newest last), keeping the last `keep`. */
export function appendHistory(history: HistoryEntry[], gate: any, head: any, sha: string, date = new Date().toISOString(), keep = 500): HistoryEntry[] {
  const s = head?.summary ?? {};
  const entry: HistoryEntry = {
    sha,
    date,
    pass: !!gate?.pass,
    gpu: String(head?.env?.gpu ?? gate?.env?.gpu ?? "unknown"),
    softwareRendering: !!(head?.env?.softwareRendering ?? gate?.env?.softwareRendering),
    p95: num(s.frameMs?.p95),
    p99: num(s.frameMs?.p99),
    workP95: num(s.frameWorkMs?.p95),
    stalls: num(s.stallsOver50ms),
    coverage: num(s.groundCoverage?.origin?.min),
    heapMB: num(s.memory?.heapMB?.max),
  };
  return [...history.filter((h) => h.sha !== sha), entry].slice(-keep);
}

/** A small line chart as inline SVG. */
export function chart(title: string, points: (number | null)[], unit: string, labels: string[]): string {
  const W = 560, H = 140, P = 34;
  const xs = points.map((v, i) => [i, v] as const).filter((p): p is readonly [number, number] => p[1] !== null);
  if (!xs.length) return `<figure><figcaption>${esc(title)}</figcaption><p class="none">No data yet.</p></figure>`;
  const lo = Math.min(...xs.map((p) => p[1])), hi = Math.max(...xs.map((p) => p[1]));
  const pad = hi === lo ? Math.max(1e-3, Math.abs(hi) * 0.05 || 1) : (hi - lo) * 0.1;
  const y0 = lo - pad, y1 = hi + pad;
  const n = Math.max(1, points.length - 1);
  const X = (i: number) => P + (i / n) * (W - P - 8);
  const Y = (v: number) => H - 18 - ((v - y0) / (y1 - y0)) * (H - 30);
  const path = xs.map((p, k) => `${k ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  const dots = xs.map((p) => `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="2.5"><title>${esc(labels[p[0]])}: ${p[1]} ${esc(unit)}</title></circle>`).join("");
  return `<figure><figcaption>${esc(title)}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
<line x1="${P}" y1="${H - 18}" x2="${W - 8}" y2="${H - 18}" class="axis"/>
<text x="${P - 4}" y="${Y(hi) + 4}" text-anchor="end">${+hi.toFixed(3)}</text><text x="${P - 4}" y="${Y(lo) + 4}" text-anchor="end">${+lo.toFixed(3)}</text>
<path d="${path}" class="line"/>${dots}</svg></figure>`;
}

export function dashboard(history: HistoryEntry[], rows: ReferenceRow[], built = new Date().toISOString()): string {
  const labels = history.map((h) => `${h.sha.slice(0, 7)} ${h.date.slice(0, 10)}`);
  const last = history[history.length - 1];
  const cell = (v: number | null) => (v === null ? "–" : String(v));
  const refTable = rows
    .map((r) => `<tr><td>${esc(r.file)}</td><td>${r.kind}</td><td>${esc(r.date.slice(0, 10))}</td><td>${esc(r.gpu)}${r.softwareRendering ? " <b>(software)</b>" : ""}</td><td>${cell(r.fps)}</td><td>${cell(r.p95)}</td><td>${cell(r.p99)}</td><td>${cell(r.stalls)}</td><td>${cell(r.coverage)}</td></tr>`)
    .join("\n");
  const histTable = [...history].reverse().slice(0, 30)
    .map((h) => `<tr><td><code>${esc(h.sha.slice(0, 7))}</code></td><td>${esc(h.date.slice(0, 16).replace("T", " "))}</td><td>${h.pass ? "pass" : "<b>FAIL</b>"}</td><td>${cell(h.p95)}</td><td>${cell(h.p99)}</td><td>${cell(h.workP95 ?? null)}</td><td>${cell(h.stalls)}</td><td>${cell(h.coverage)}</td><td>${cell(h.heapMB)}</td></tr>`)
    .join("\n");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Origin Engine performance</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:0 auto;max-width:1100px;padding:24px;color:#1d2330;background:#fbfbfd}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:28px 0 8px}
p.note{color:#535b6b;margin:4px 0 12px}table{border-collapse:collapse;width:100%;font-size:13px}
th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #e3e6ee;vertical-align:top}th{background:#f1f3f8}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}
figure{margin:0;background:#fff;border:1px solid #e3e6ee;border-radius:8px;padding:8px}
figcaption{font-weight:600;font-size:13px}svg{width:100%;height:auto}
svg text{font-size:10px;fill:#535b6b}.axis{stroke:#c9cedb}.line{fill:none;stroke:#2f6fde;stroke-width:2}circle{fill:#2f6fde}
.none{color:#8a91a1}
@media (prefers-color-scheme:dark){body{background:#12151c;color:#e6e9f0}th{background:#1c2130}th,td{border-color:#2a3042}figure{background:#181c26;border-color:#2a3042}p.note{color:#9aa3b5}}
</style></head><body>
<h1>Origin Engine performance</h1>
<p class="note">Built ${esc(built.slice(0, 16).replace("T", " "))} UTC. Every number names the machine and renderer it came from. Continuous-integration runs use a shared runner with software rendering (SwiftShader), which is not a reference device: they catch regressions between commits, not absolute speed.</p>
<h2>Continuous integration: the performance gate on main</h2>
<p class="note">${history.length ? `${history.length} runs. Latest: <code>${esc(last!.sha.slice(0, 7))}</code>, ${last!.pass ? "pass" : "FAIL"}, on ${esc(last!.gpu)}${last!.softwareRendering ? " (software rendering)" : ""}. The short showcase route at 640×360.` : "No gate runs on main yet. The first merge after the gate lands starts this history."}</p>
<div class="grid">
${chart("Frame time P95 (ms)", history.map((h) => h.p95), "ms", labels)}
${chart("Frame time P99 (ms)", history.map((h) => h.p99), "ms", labels)}
${chart("Main-thread work per frame P95 (ms)", history.map((h) => h.workP95 ?? null), "ms", labels)}
${chart("Stalls over 50 ms", history.map((h) => h.stalls), "", labels)}
${chart("Ground coverage, minimum (Origin)", history.map((h) => h.coverage), "", labels)}
${chart("JS heap peak (MB)", history.map((h) => h.heapMB), "MB", labels)}
</div>
${history.length ? `<table><thead><tr><th>Commit</th><th>When (UTC)</th><th>Gate</th><th>P95 ms</th><th>P99 ms</th><th>Work P95 ms</th><th>Stalls</th><th>Coverage min</th><th>Heap MB</th></tr></thead><tbody>${histTable}</tbody></table>` : ""}
<h2>Reference hardware: committed benchmark results</h2>
<p class="note">From <code>benchmarks/browser</code>, newest first. Showcase rows are the full route; voxel rows are the first visit. Coverage is the Origin side's minimum, measured from rendered pixels.</p>
<table><thead><tr><th>Result</th><th>Scene</th><th>Date</th><th>GPU and renderer</th><th>FPS</th><th>P95 ms</th><th>P99 ms</th><th>Stalls</th><th>Coverage min</th></tr></thead><tbody>
${refTable}
</tbody></table>
</body></html>
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const argv = process.argv.slice(2);
  const get = (n: string, f = "") => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1]! : f;
  };
  const read = (p: string, f: unknown) => (p && existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : f);
  if (get("append")) {
    const p = get("append");
    const next = appendHistory(read(p, []), read(get("gate"), null), read(get("head"), null), get("sha", "unknown"));
    mkdirSync(dirname(resolve(p)), { recursive: true });
    writeFileSync(p, JSON.stringify(next, null, 1) + "\n");
    console.log(`history: ${next.length} entries`);
  } else {
    const out = resolve(get("out", "_site/perf/index.html"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, dashboard(read(get("history"), []), referenceRows()));
    console.log(`wrote ${out}`);
  }
}
