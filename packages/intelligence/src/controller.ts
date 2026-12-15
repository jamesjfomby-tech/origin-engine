/**
 * Controllers for the section 14 comparison, and the gate that decides where machine
 * learning stays on.
 *
 * Section 14: "The intelligence system must demonstrate measurable improvement against a
 * static optimization baseline. It must also be compared against a simple deterministic
 * adaptive controller. Machine learning should only remain enabled where it provides
 * additional value."
 *
 * All three controllers answer the same question for one workload: which strategy, from a
 * list ordered most detailed first, to run next. The goal is the same for all of them:
 * the most detail whose cost stays inside a budget (section 1: optional detail gives way
 * before the frame does; nothing essential is in the list).
 *
 *  - StaticController: always the configured strategy. The baseline.
 *  - RuleController: deterministic. Steps one level cheaper when the measured cost goes
 *    over budget; steps one level richer after a run of calm windows, and doubles that
 *    wait each time a step up overruns (bounded). No model, no features.
 *  - AdaptiveLearner.chooseWithin (adaptive.ts): predicts each strategy's cost from the
 *    scene and picks the richest one predicted to fit.
 *
 * gateMachineLearning() compares measured results and keeps the learner only when it beats
 * the rule controller.
 */

export interface Controller {
  readonly name: string;
  /** Report the measured cost of the strategy that ran. */
  observe(strategyId: string, costMs: number, features?: readonly number[]): void;
  /** The strategy to run next, with the reason. */
  choose(features?: readonly number[]): { strategyId: string; reason: string };
  /** Forget everything (section 1: every adaptive decision is reversible). */
  reset(): void;
}

export class StaticController implements Controller {
  readonly name = "static";
  readonly strategyId: string;
  constructor(strategyId: string) {
    this.strategyId = strategyId;
  }
  observe(): void {}
  choose() {
    return { strategyId: this.strategyId, reason: `Static baseline: always ${this.strategyId}.` };
  }
  reset(): void {}
}

export interface RuleOptions {
  /** Strategies ordered most detailed (most expensive) first. */
  ladder: readonly string[];
  budgetMs: number;
  /** Calm windows (cost under calmShare x budget) before trying one level richer. */
  upAfter?: number;
  calmShare?: number;
  maxUpAfter?: number;
}

export class RuleController implements Controller {
  readonly name = "rule";
  readonly options: Required<RuleOptions>;
  private level = 0;
  private calm = 0;
  private wait: number;
  private justStepped = false;
  readonly events: { kind: "down" | "up" | "backoff"; strategyId: string; detail: string }[] = [];

  constructor(options: RuleOptions) {
    if (!options.ladder.length) throw new Error("RuleController needs at least one strategy.");
    this.options = { upAfter: 8, calmShare: 0.7, maxUpAfter: 128, ...options };
    this.wait = this.options.upAfter;
  }

  get current(): string {
    return this.options.ladder[this.level]!;
  }

  observe(strategyId: string, costMs: number): void {
    if (strategyId !== this.current) return;
    const { budgetMs, ladder, calmShare, maxUpAfter, upAfter } = this.options;
    if (costMs > budgetMs) {
      if (this.justStepped) {
        // The step up did not fit: back off, and wait longer before the next try.
        this.wait = Math.min(maxUpAfter, this.wait * 2);
        this.events.push({ kind: "backoff", strategyId, detail: `Next step up after ${this.wait} calm windows.` });
      }
      if (this.level < ladder.length - 1) {
        this.level++;
        this.events.push({ kind: "down", strategyId: this.current, detail: `${strategyId} measured ${costMs.toFixed(2)} ms over ${budgetMs} ms.` });
      }
      this.calm = 0;
    } else if (costMs <= budgetMs * calmShare) {
      this.calm++;
      if (this.justStepped) this.wait = Math.max(upAfter, this.wait / 2);
    } else this.calm = 0;
    this.justStepped = false;
    if (this.level > 0 && this.calm >= this.wait) {
      this.level--;
      this.calm = 0;
      this.justStepped = true;
      this.events.push({ kind: "up", strategyId: this.current, detail: `Calm for ${this.wait} windows; trying ${this.current}.` });
    }
  }

  choose() {
    return { strategyId: this.current, reason: `Rule: ${this.current} (level ${this.level + 1} of ${this.options.ladder.length}).` };
  }

  reset(): void {
    this.level = 0;
    this.calm = 0;
    this.wait = this.options.upAfter;
    this.justStepped = false;
    this.events.length = 0;
  }
}

export interface ControllerResult {
  /** Windows whose measured cost exceeded the budget, as a share of all windows. */
  overrunShare: number;
  /** Share of full detail drawn (1 = always the richest strategy's output). */
  detail: number;
  /** Mean frame time in ms. */
  meanFrameMs: number;
  /** Controller overhead in ms per frame. */
  overheadMs: number;
}

export interface GateDecision {
  controller: "adaptive" | "rule";
  machineLearning: boolean;
  reason: string;
}

/**
 * Keep the learner only if, on the measured scenarios, it is at least as good as the rule
 * controller on overruns and detail and strictly better on one of them by a margin that
 * exceeds measurement noise. Otherwise the deterministic controller is used: it is simpler,
 * cheaper and easier to explain. Overhead must stay inside the 0.25 ms intelligence budget.
 */
export function gateMachineLearning(
  scenarios: readonly { name: string; adaptive: ControllerResult; rule: ControllerResult }[],
  options: { overrunMargin?: number; detailMargin?: number; overheadLimitMs?: number } = {},
): GateDecision {
  const om = options.overrunMargin ?? 0.02;
  const dm = options.detailMargin ?? 0.02;
  const limit = options.overheadLimitMs ?? 0.25;
  if (!scenarios.length) return { controller: "rule", machineLearning: false, reason: "No measurements: the deterministic controller is the default." };
  let better = 0;
  const notes: string[] = [];
  for (const s of scenarios) {
    const a = s.adaptive;
    const r = s.rule;
    if (a.overheadMs > limit) {
      return { controller: "rule", machineLearning: false, reason: `${s.name}: learner overhead ${a.overheadMs.toFixed(3)} ms exceeds ${limit} ms.` };
    }
    const worseOverrun = a.overrunShare > r.overrunShare + om;
    const worseDetail = a.detail < r.detail - dm;
    if (worseOverrun || worseDetail) {
      return {
        controller: "rule",
        machineLearning: false,
        reason: `${s.name}: learner ${worseOverrun ? `overran ${(a.overrunShare * 100).toFixed(1)}% vs ${(r.overrunShare * 100).toFixed(1)}%` : `kept ${(a.detail * 100).toFixed(1)}% detail vs ${(r.detail * 100).toFixed(1)}%`}. Machine learning stays off for this workload.`,
      };
    }
    if (a.overrunShare < r.overrunShare - om || a.detail > r.detail + dm) {
      better++;
      notes.push(`${s.name}: overruns ${(a.overrunShare * 100).toFixed(1)}% vs ${(r.overrunShare * 100).toFixed(1)}%, detail ${(a.detail * 100).toFixed(1)}% vs ${(r.detail * 100).toFixed(1)}%`);
    }
  }
  if (!better) return { controller: "rule", machineLearning: false, reason: "The learner was never measurably better than the deterministic controller. Machine learning stays off for this workload." };
  return { controller: "adaptive", machineLearning: true, reason: `The learner was better and never worse. ${notes.join("; ")}.` };
}
