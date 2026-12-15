/**
 * AdaptiveLearner: cost prediction that follows the scene.
 *
 * LocalLearner keeps one average per strategy, so the strategy it picks in an empty field
 * stays picked in a crowded battle. AdaptiveLearner instead predicts each strategy's frame
 * cost from what is on screen right now (any numeric load features the game supplies:
 * instances, entities, vertices, lights...), and picks the cheapest prediction.
 *
 *  - One recursive-least-squares model per workload and strategy, with a forgetting factor,
 *    so old measurements fade and the model tracks drift (thermal throttling, a new zone).
 *  - Choice uses a lower confidence bound, so a strategy the model is unsure about gets
 *    tried again, and every allowed strategy is measured a minimum number of times.
 *  - When measurements stop matching predictions, the model's uncertainty is reopened and
 *    the learner re-explores. Each such event is logged.
 *  - Quality is a hard gate: a sample with qualityOk=false disqualifies that strategy for
 *    that workload. A pin always wins. A prediction past the frame limit is refused.
 *  - Deterministic for a given sample sequence. No network. Reversible: reset() forgets.
 */

export interface AdaptiveSample {
  workload: string;
  strategyId: string;
  features: readonly number[];
  frameMs: number;
  qualityOk: boolean;
}

export interface Choice {
  strategyId: string;
  predictedMs: number;
  reason: string;
  explored: boolean;
}

export interface AdaptiveOptions {
  /** Number of load features the game supplies (a constant term is added). */
  features: number;
  /** 0.95–0.999. Lower forgets faster. */
  forgetting?: number;
  /** Samples each strategy gets before the model is trusted. */
  minSamples?: number;
  /** Exploration weight on uncertainty. */
  explore?: number;
  /** Frame limit in ms; predictions past it are refused when a cheaper option exists. */
  limitMs?: number;
  /**
   * chooseWithin: a richer strategy whose predicted mean fits the budget but whose
   * uncertainty does not is measured again after this many decisions without a sample.
   * Without this, a model that is unsure never gets the data that would make it sure.
   */
  recheckAfter?: number;
}

class RLS {
  readonly d: number;
  w: number[];
  P: number[][];
  n = 0;
  noise = 1;
  residual = 0;
  private lambda: number;
  constructor(d: number, lambda: number) {
    this.d = d;
    this.lambda = lambda;
    this.w = new Array(d).fill(0);
    this.P = RLS.eye(d, 1000);
  }
  static eye(d: number, s: number): number[][] {
    return Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => (i === j ? s : 0)));
  }
  predict(x: readonly number[]): number {
    let y = 0;
    for (let i = 0; i < this.d; i++) y += this.w[i]! * x[i]!;
    return y;
  }
  variance(x: readonly number[]): number {
    let v = 0;
    for (let i = 0; i < this.d; i++) {
      let row = 0;
      for (let j = 0; j < this.d; j++) row += this.P[i]![j]! * x[j]!;
      v += x[i]! * row;
    }
    return Math.max(0, v) * this.noise;
  }
  update(x: readonly number[], y: number): number {
    const err = y - this.predict(x);
    const Px = this.P.map((row) => row.reduce((s, v, j) => s + v * x[j]!, 0));
    const denom = this.lambda + x.reduce((s, v, i) => s + v * Px[i]!, 0);
    const k = Px.map((v) => v / denom);
    for (let i = 0; i < this.d; i++) this.w[i]! += k[i]! * err;
    for (let i = 0; i < this.d; i++) {
      for (let j = 0; j < this.d; j++) {
        this.P[i]![j] = (this.P[i]![j]! - k[i]! * Px[j]!) / this.lambda;
      }
    }
    this.n++;
    // Slow noise estimate, so a sudden shift shows up as surprise rather than as noise.
    this.noise = this.n < 3 ? Math.max(0.01, err * err) : 0.97 * this.noise + 0.03 * Math.min(err * err, 4 * this.noise + 0.01);
    return err;
  }
  reopen(scale: number): void {
    for (let i = 0; i < this.d; i++) this.P[i]![i] = this.P[i]![i]! + scale;
  }
}

export class AdaptiveLearner {
  readonly options: Required<AdaptiveOptions>;
  private models = new Map<string, RLS>();
  private banned = new Map<string, Set<string>>();
  private pins = new Map<string, string>();
  private decisions = new Map<string, number>();
  private lastSampled = new Map<string, number>();
  readonly events: { kind: "drift" | "disqualified" | "refused"; workload: string; strategyId: string; detail: string }[] = [];

  constructor(options: AdaptiveOptions) {
    this.options = {
      forgetting: 0.985,
      minSamples: 3,
      explore: 0.6,
      limitMs: 16.7,
      recheckAfter: 8,
      ...options,
    };
  }

  private x(features: readonly number[]): number[] {
    return [1, ...features];
  }

  private model(workload: string, strategyId: string): RLS {
    const key = `${workload}|${strategyId}`;
    let m = this.models.get(key);
    if (!m) {
      m = new RLS(this.options.features + 1, this.options.forgetting);
      this.models.set(key, m);
    }
    return m;
  }

  pin(workload: string, strategyId: string | null): void {
    if (strategyId) this.pins.set(workload, strategyId);
    else this.pins.delete(workload);
  }

  observe(sample: AdaptiveSample): void {
    if (!sample.qualityOk) {
      const set = this.banned.get(sample.workload) ?? new Set<string>();
      if (!set.has(sample.strategyId)) {
        set.add(sample.strategyId);
        this.banned.set(sample.workload, set);
        this.events.push({
          kind: "disqualified",
          workload: sample.workload,
          strategyId: sample.strategyId,
          detail: "A sample failed the quality contract.",
        });
      }
      return;
    }
    this.lastSampled.set(`${sample.workload}|${sample.strategyId}`, this.decisions.get(sample.workload) ?? 0);
    const m = this.model(sample.workload, sample.strategyId);
    const x = this.x(sample.features);
    const predicted = m.predict(x);
    const err = sample.frameMs - predicted;
    m.residual = 0.5 * m.residual + 0.5 * err;
    // Drift: recent errors keep pointing the same way, well beyond the usual noise and
    // beyond a fraction of the cost itself. Reopen the model so new data dominates.
    const scale = Math.max(0.25, Math.abs(sample.frameMs) * 0.15);
    if (m.n > this.options.minSamples * 2 && Math.abs(m.residual) > Math.max(3 * Math.sqrt(m.noise), scale)) {
      m.reopen(1000);
      m.residual = 0;
      this.events.push({
        kind: "drift",
        workload: sample.workload,
        strategyId: sample.strategyId,
        detail: `Measured ${sample.frameMs.toFixed(2)} ms where ${predicted.toFixed(2)} ms was expected. Re-exploring.`,
      });
    }
    m.update(x, sample.frameMs);
  }

  predict(workload: string, strategyId: string, features: readonly number[]): { ms: number; sd: number; samples: number } {
    const m = this.model(workload, strategyId);
    const x = this.x(features);
    return { ms: m.predict(x), sd: Math.sqrt(m.variance(x)), samples: m.n };
  }

  isBanned(workload: string, strategyId: string): boolean {
    return this.banned.get(workload)?.has(strategyId) ?? false;
  }

  choose(workload: string, allowed: readonly string[], features: readonly number[], currentId?: string): Choice {
    const pinned = this.pins.get(workload);
    if (pinned) return { strategyId: pinned, predictedMs: this.predict(workload, pinned, features).ms, reason: "Pinned by the caller.", explored: false };
    const open = allowed.filter((id) => !this.isBanned(workload, id));
    if (!open.length) throw new Error(`No qualified strategy for ${workload}.`);
    const fresh = open.filter((id) => this.model(workload, id).n < this.options.minSamples);
    if (fresh.length) {
      const id = fresh.sort((a, b) => this.model(workload, a).n - this.model(workload, b).n)[0]!;
      return { strategyId: id, predictedMs: NaN, reason: `Measuring ${id} (${this.model(workload, id).n}/${this.options.minSamples}).`, explored: true };
    }
    const scored = open.map((id) => {
      const p = this.predict(workload, id, features);
      return { id, ms: p.ms, bound: p.ms - this.options.explore * p.sd };
    });
    const greedy = scored.reduce((a, b) => (b.ms < a.ms ? b : a));
    let pick = scored.reduce((a, b) => (b.bound < a.bound ? b : a));
    const explored = pick.id !== greedy.id;
    // Frame guard: never move to a choice predicted past the limit when it is worse than now.
    const cur = currentId ? scored.find((s) => s.id === currentId) : undefined;
    if (pick.ms > this.options.limitMs && cur && pick.ms > cur.ms) {
      this.events.push({ kind: "refused", workload, strategyId: pick.id, detail: `Predicted ${pick.ms.toFixed(2)} ms exceeds ${this.options.limitMs} ms.` });
      pick = cur;
    }
    const others = scored
      .filter((s) => s.id !== pick.id)
      .map((s) => `${s.id} ${s.ms.toFixed(2)} ms`)
      .join(", ");
    return {
      strategyId: pick.id,
      predictedMs: pick.ms,
      reason: explored
        ? `Re-checking ${pick.id}: its prediction is uncertain.`
        : `${pick.id} predicted ${pick.ms.toFixed(2)} ms${others ? ` vs ${others}` : ""}.`,
      explored,
    };
  }

  /**
   * The richest strategy predicted to fit a budget. `ranked` is ordered most detailed first.
   * A strategy fits when its prediction plus `explore` standard deviations is inside the
   * budget, so an uncertain model is not trusted with the frame. Strategies with too few
   * samples are measured first. If nothing fits, the cheapest prediction wins. Quality bans
   * and pins apply as in choose().
   */
  chooseWithin(workload: string, ranked: readonly string[], features: readonly number[], budgetMs: number): Choice {
    const pinned = this.pins.get(workload);
    if (pinned) return { strategyId: pinned, predictedMs: this.predict(workload, pinned, features).ms, reason: "Pinned by the caller.", explored: false };
    const open = ranked.filter((id) => !this.isBanned(workload, id));
    if (!open.length) throw new Error(`No qualified strategy for ${workload}.`);
    const fresh = open.filter((id) => this.model(workload, id).n < this.options.minSamples);
    if (fresh.length) {
      const id = fresh.sort((a, b) => this.model(workload, a).n - this.model(workload, b).n)[0]!;
      return { strategyId: id, predictedMs: NaN, reason: `Measuring ${id} (${this.model(workload, id).n}/${this.options.minSamples}).`, explored: true };
    }
    const scored = open.map((id) => {
      const p = this.predict(workload, id, features);
      return { id, ms: p.ms, upper: p.ms + this.options.explore * p.sd };
    });
    const decision = (this.decisions.get(workload) ?? 0) + 1;
    this.decisions.set(workload, decision);
    const fit = scored.find((s) => s.upper <= budgetMs);
    const limit = fit ? scored.indexOf(fit) : scored.length;
    for (const s of scored.slice(0, limit)) {
      const since = decision - (this.lastSampled.get(`${workload}|${s.id}`) ?? 0);
      if (s.ms <= budgetMs && since >= this.options.recheckAfter) {
        return {
          strategyId: s.id,
          predictedMs: s.ms,
          reason: `Re-checking ${s.id}: predicted ${s.ms.toFixed(2)} ms fits ${budgetMs} ms but the model is unsure (not measured for ${since} decisions).`,
          explored: true,
        };
      }
    }
    if (fit) {
      const richer = scored.slice(0, scored.indexOf(fit)).map((s) => `${s.id} ${s.ms.toFixed(2)} ms`).join(", ");
      return {
        strategyId: fit.id,
        predictedMs: fit.ms,
        reason: `${fit.id} predicted ${fit.ms.toFixed(2)} ms, inside ${budgetMs} ms${richer ? `; richer options did not fit (${richer})` : ""}.`,
        explored: false,
      };
    }
    const cheapest = scored.reduce((a, b) => (b.ms < a.ms ? b : a));
    return { strategyId: cheapest.id, predictedMs: cheapest.ms, reason: `Nothing fits ${budgetMs} ms; ${cheapest.id} is cheapest at ${cheapest.ms.toFixed(2)} ms.`, explored: false };
  }

  reset(): void {
    this.models.clear();
    this.decisions.clear();
    this.lastSampled.clear();
    this.banned.clear();
    this.events.length = 0;
  }
}
