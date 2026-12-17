/**
 * Timing rules (spec section 25.3, slice 50). A test must give the same result on a slow
 * continuous-integration runner as on a fast machine. Adaptive decisions read an injected
 * clock; every read of the real clock in a test is marked with what it is for:
 *
 *   // timing: budget       a cost check; its limit goes through budgetMs() (tests/support/timing.ts)
 *   // timing: lower-bound  a busy wait or elapsed-time floor that a slower machine only lengthens
 *   // timing: deadline     a timeout on waiting for something; a slow machine waits longer, never fails sooner
 *   // timing: real-io      a real socket, worker or file that runs in real time
 *
 * The note goes on the line of the read or within the six lines above it.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { budgetMs, REFERENCE_KERNEL_MS, speedFactor } from "./support/timing.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const READ = /\bperformance\.now\(\)|\bDate\.now\(\)|\bprocess\.hrtime\b/;
const KINDS = ["budget", "lower-bound", "deadline", "real-io"];
const WINDOW = 6;

export interface TimingViolation {
  file: string;
  line: number;
  problem: string;
}

/** Check one test file's source. */
export function checkTiming(file: string, src: string): TimingViolation[] {
  const out: TimingViolation[] = [];
  const lines = src.split("\n");
  let usesBudget = false;
  lines.forEach((l, i) => {
    const code = l.replace(/\/\/.*$/, "").replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    if (!READ.test(code)) return;
    let kind: string | null = null;
    for (let j = i; j >= Math.max(0, i - WINDOW) && !kind; j--) {
      const m = /\/\/\s*timing:\s*([a-z-]+)/.exec(lines[j]!);
      if (m) kind = m[1]!;
    }
    if (!kind) out.push({ file, line: i + 1, problem: "real-clock read with no `// timing:` note (inject a clock, or say what it is for)" });
    else if (!KINDS.includes(kind)) out.push({ file, line: i + 1, problem: `unknown timing kind "${kind}"` });
    else if (kind === "budget") usesBudget = true;
  });
  if (usesBudget) {
    const raw = [...src.matchAll(/assert\.ok\(\s*[\w.]+\s*<=?\s*(\d+(?:\.\d+)?)\s*[,)]/g)];
    for (const m of raw) {
      const line = src.slice(0, m.index).split("\n").length;
      out.push({ file, line, problem: `a timed cost compared with a fixed ${m[1]} ms: use budgetMs(${m[1]})` });
    }
    if (!/budgetMs\(/.test(src)) out.push({ file, line: 1, problem: "budget timing without budgetMs()" });
  }
  return out;
}

function testFiles(): string[] {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : /\.test\.ts$/.test(n) ? [p] : [];
    });
  return walk(join(root, "tests")).filter((p) => !p.endsWith("timing-rules.test.ts"));
}

test("every real-clock read in a test says what it is for, and every cost limit is scaled", () => {
  const files = testFiles();
  assert.ok(files.length >= 25, `read ${files.length} test files`);
  const bad = files.flatMap((p) => checkTiming(relative(root, p), readFileSync(p, "utf8")));
  assert.deepEqual(bad, [], bad.map((v) => `${v.file}:${v.line} ${v.problem}`).join("\n"));
});

test("the timing rule catches an unmarked read, an unknown kind and an unscaled limit", () => {
  const v1 = checkTiming("a.ts", "const t0 = performance.now();\nwork();\nassert.ok(performance.now() - t0 < 5);");
  assert.equal(v1.length, 2, JSON.stringify(v1));
  const v2 = checkTiming("b.ts", "// timing: quick\nconst t = Date.now();");
  assert.match(v2[0]!.problem, /unknown timing kind/);
  const v3 = checkTiming("c.ts", "const t0 = performance.now(); // timing: budget\nconst best = performance.now() - t0;\nassert.ok(best < 4, `x`);");
  assert.ok(v3.some((v) => /budgetMs\(4\)/.test(v.problem)), JSON.stringify(v3));
  // Clean: marked reads, scaled limits, reads inside strings or comments, injected clocks.
  const ok = checkTiming(
    "d.ts",
    'import { budgetMs } from "./support/timing.ts";\nconst t0 = performance.now(); // timing: budget\nconst best = performance.now() - t0;\nassert.ok(best < budgetMs(4));\n// performance.now() in a comment\nconst s = "Date.now()";\nlet fake = 0; const now = () => (fake += 1);',
  );
  assert.deepEqual(ok, []);
});

test("cost budgets scale with a slower machine and never shrink below the written limit", () => {
  const f = speedFactor();
  assert.ok(f >= 1, `speed factor ${f}`);
  assert.equal(budgetMs(4), 4 * f);
  assert.ok(budgetMs(0.05) >= 0.05);
  assert.ok(REFERENCE_KERNEL_MS > 0.1 && REFERENCE_KERNEL_MS < 5);
});
