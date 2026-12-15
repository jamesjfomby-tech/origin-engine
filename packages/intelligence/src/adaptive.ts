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

/** Everything the learner knows, as plain JSON. Saved between sessions so learning never starts over. */
export interface AdaptiveState {
  format: "origin.adaptive";
  version: 1;
  features: number;
  savedAt: number;
  models: { workload: string; strategyId: string; w: number[]; P: number[][]; n: number; noise: number }[];
  banned: Record<string, string[]>;
  pins: Record<string, string>;
}

export interface RestoreResult {
  applied: boolean;
  reason: string;
  models: number;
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
  /** Widen uncertainty proportionally (used when restoring old knowledge). */
  age(factor: number): void {
    for (let i = 0; i < this.d; i++) for (let j = 0; j < this.d; j++) this.P[i]![j] = this.P[i]![j]! * factor;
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

  /** Plain-JSON copy of everything learned. Safe to store, sign and restore later. */
  snapshot(): AdaptiveState {
    const models: AdaptiveState["models"] = [];
    for (const [key, m] of this.models) {
      if (m.n === 0) continue;
      const split = key.indexOf("|");
      models.push({
        workload: key.slice(0, split),
        strategyId: key.slice(split + 1),
        w: [...m.w],
        P: m.P.map((row) => [...row]),
        n: m.n,
        noise: m.noise,
      });
    }
    const banned: Record<string, string[]> = {};
    for (const [w, set] of this.banned) banned[w] = [...set].sort();
    return {
      format: "origin.adaptive",
      version: 1,
      features: this.options.features,
      savedAt: Date.now(),
      models,
      banned,
      pins: Object.fromEntries(this.pins),
    };
  }

  /**
   * Warm start from a saved state. The learner uses what it knew immediately (no
   * re-measuring from zero), but its certainty is widened by `ageFactor`, so a few fresh
   * samples can correct it, and drift detection still catches a device or game that changed.
   * Invalid or mismatched state is refused and the learner stays as it was.
   */
  restore(state: AdaptiveState, ageFactor = 2): RestoreResult {
    const bad = (reason: string): RestoreResult => ({ applied: false, reason, models: 0 });
    if (!state || state.format !== "origin.adaptive" || state.version !== 1) return bad("Unknown learner state format.");
    if (state.features !== this.options.features) {
      return bad(`State has ${state.features} features; this learner uses ${this.options.features}.`);
    }
    const d = this.options.features + 1;
    const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    for (const m of state.models ?? []) {
      const shapeOk =
        Array.isArray(m.w) && m.w.length === d && m.w.every(finite) &&
        Array.isArray(m.P) && m.P.length === d && m.P.every((row) => Array.isArray(row) && row.length === d && row.every(finite)) &&
        finite(m.n) && m.n >= 0 && finite(m.noise) && m.noise >= 0 &&
        typeof m.workload === "string" && typeof m.strategyId === "string";
      if (!shapeOk) return bad("Learner state is malformed.");
    }
    this.models.clear();
    for (const m of state.models) {
      const model = new RLS(d, this.options.forgetting);
      model.w = [...m.w];
      model.P = m.P.map((row) => [...row]);
      model.n = m.n;
      model.noise = m.noise;
      model.age(ageFactor);
      this.models.set(`${m.workload}|${m.strategyId}`, model);
    }
    this.banned.clear();
    for (const [w, ids] of Object.entries(state.banned ?? {})) this.banned.set(w, new Set(ids));
    this.pins.clear();
    for (const [w, id] of Object.entries(state.pins ?? {})) this.pins.set(w, id);
    // Recheck counters belong to a session, not to what was learned: a restored strategy
    // counts as not measured this session, so chooseWithin re-checks it within recheckAfter.
    this.decisions.clear();
    this.lastSampled.clear();
    return { applied: true, reason: `Restored ${state.models.length} learned models.`, models: state.models.length };
  }
}
