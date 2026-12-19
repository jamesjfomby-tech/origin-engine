/**
 * Entity system for game logic (spec slice 38).
 *
 * Entities are numbered handles; their data lives in components; systems run the game logic
 * over queries ("everything with Position and Velocity, without Sleeping").
 *
 * Rules:
 *  - Gameplay correctness first (spec section 1). Logic systems run on a fixed step, in a fixed
 *    order, with the world's own seeded random numbers, so the same inputs give the same world
 *    on any machine and after a save and load. Only presentation systems run per frame.
 *  - Handles carry a generation: a handle to a destroyed entity never reaches the entity that
 *    later reuses its slot.
 *  - Changing the world while a system iterates it (spawning, destroying, adding or removing a
 *    component) is deferred to the end of that system, so iteration is never invalidated.
 *  - A system that throws is isolated: the error is recorded, the other systems keep running,
 *    and after `maxFailures` failures in a row it is stopped with the reason. An essential
 *    system that stops turns the service's health to failed; nothing is silently skipped.
 *  - Optional systems (presentation, decoration) may run less often when the frame is over
 *    budget, with a recorded reason; essential systems and the fixed step never are.
 *  - Save and load: `snapshot()` writes the saved components and the random state as plain
 *    data; `restore()` checks every component with its validator and refuses bad entities with
 *    a reason instead of loading them.
 */
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

/** A handle: slot index in the low 20 bits, generation above. */
export type Entity = number;

const INDEX_BITS = 20;
const INDEX_MASK = (1 << INDEX_BITS) - 1;
const MAX_ENTITIES = 1 << INDEX_BITS;

export const entityIndex = (e: Entity) => e & INDEX_MASK;
export const entityGeneration = (e: Entity) => Math.floor(e / (1 << INDEX_BITS));

export interface ComponentType<T> {
  readonly name: string;
  readonly id: number;
  /** Included in snapshot(). */
  readonly saved: boolean;
  /** null when the value is acceptable, otherwise why not. Used by restore(). */
  readonly validate: (v: unknown) => string | null;
  readonly create: () => T;
}

export interface SystemDef {
  name: string;
  /** "fixed": game logic on the fixed step. "frame": presentation, once per frame. */
  stage: "fixed" | "frame";
  run(world: EntityWorld, dt: number): void;
  /** Never thinned or skipped for time; failing stops health. Fixed systems are always essential. */
  essential?: boolean;
  /** Lower runs first; ties keep the order systems were added. */
  order?: number;
}

export interface SystemStats {
  name: string;
  stage: "fixed" | "frame";
  essential: boolean;
  runs: number;
  lastMs: number;
  maxMs: number;
  totalMs: number;
  failures: number;
  failuresInRow: number;
  stopped: string | null;
  /** Frames this optional system was skipped to stay inside the budget. */
  thinned: number;
  lastError: string | null;
}

interface SystemSlot { def: SystemDef; stats: SystemStats; seq: number }

/** Sparse set: dense arrays for fast iteration, a map from slot index to dense position. */
class Store<T> {
  readonly dense: Entity[] = [];
  readonly data: T[] = [];
  readonly at = new Map<number, number>();
  has(e: Entity) { return this.at.has(entityIndex(e)); }
  get(e: Entity): T | undefined { const i = this.at.get(entityIndex(e)); return i === undefined ? undefined : this.data[i]; }
  set(e: Entity, v: T) {
    const k = entityIndex(e);
    const i = this.at.get(k);
    if (i !== undefined) { this.data[i] = v; return; }
    this.at.set(k, this.dense.length);
    this.dense.push(e);
    this.data.push(v);
  }
  delete(e: Entity): boolean {
    const k = entityIndex(e);
    const i = this.at.get(k);
    if (i === undefined) return false;
    const last = this.dense.length - 1;
    if (i !== last) {
      this.dense[i] = this.dense[last]!;
      this.data[i] = this.data[last]!;
      this.at.set(entityIndex(this.dense[i]!), i);
    }
    this.dense.pop();
    this.data.pop();
    this.at.delete(k);
    return true;
  }
}

type Deferred = () => void;

export interface WorldOptions {
  /** Seconds per fixed logic step (default 1/30). */
  fixedStep?: number;
  /** Most fixed steps in one frame, so a long pause cannot snowball (default 5). */
  maxStepsPerFrame?: number;
  /** Frame-stage budget in ms; optional systems are thinned when over it. */
  frameBudgetMs?: number;
  /** Failures in a row before a system is stopped (default 3). */
  maxFailures?: number;
  seed?: number;
  now?: () => number;
}

export interface WorldSnapshot {
  format: "origin-entities";
  version: 1;
  tick: number;
  rng: number;
  entities: { id: Entity; c: Record<string, unknown> }[];
}

export interface RestoreResult {
  ok: boolean;
  loaded: number;
  refused: { id: unknown; reason: string }[];
  reason: string;
}

export class EntityWorld {
  private readonly generations: number[] = [];
  private readonly alive: boolean[] = [];
  private readonly free: number[] = [];
  private count = 0;
  private readonly components: ComponentType<any>[] = [];
  private readonly byName = new Map<string, ComponentType<any>>();
  private readonly stores: Store<any>[] = [];
  private readonly systems: SystemSlot[] = [];
  private systemSeq = 0;
  private iterating = 0;
  private readonly deferred: Deferred[] = [];
  private accumulator = 0;
  private rng: number;
  /** Fixed steps taken since the world began. */
  tick = 0;
  readonly fixedStep: number;
  private readonly maxSteps: number;
  readonly frameBudgetMs: number;
  private readonly maxFailures: number;
  readonly now: () => number;
  /**
   * Events by type. A fixed system reads what earlier systems emitted in the same step; frame
   * systems read everything this frame's steps emitted. Cleared after each frame.
   */
  private events = new Map<string, unknown[]>();
  /** Time dropped because the frame was too long for maxStepsPerFrame, in seconds. */
  droppedTime = 0;
  /** Why optional systems were thinned, most recent last (bounded). */
  readonly thinLog: { tick: number; system: string; reason: string }[] = [];
  lastFrameMs = 0;
  lastFixedMs = 0;
  lastSteps = 0;

  constructor(o: WorldOptions = {}) {
    this.fixedStep = o.fixedStep ?? 1 / 30;
    this.maxSteps = o.maxStepsPerFrame ?? 5;
    this.frameBudgetMs = o.frameBudgetMs ?? 1;
    this.maxFailures = o.maxFailures ?? 3;
    this.rng = (o.seed ?? 1) >>> 0 || 1;
    const perf = (globalThis as any).performance;
    this.now = o.now ?? (perf && typeof perf.now === "function" ? () => perf.now() : () => Date.now());
  }

  // ---------- components ----------

  component<T>(name: string, o: { create: () => T; validate?: (v: unknown) => string | null; saved?: boolean }): ComponentType<T> {
    if (this.byName.has(name)) throw new Error(`Component "${name}" is already defined.`);
    const c: ComponentType<T> = { name, id: this.components.length, saved: o.saved ?? true, validate: o.validate ?? (() => null), create: o.create };
    this.components.push(c);
    this.byName.set(name, c);
    this.stores.push(new Store<T>());
    return c;
  }

  // ---------- entities ----------

  get size(): number {
    return this.count;
  }

  isAlive(e: Entity): boolean {
    const i = entityIndex(e);
    return !!this.alive[i] && this.generations[i] === entityGeneration(e);
  }

  /** A new entity with these components. Deferred if a system is iterating; the handle is valid at once. */
  spawn(...parts: [ComponentType<any>, unknown?][]): Entity {
    let index: number;
    if (this.free.length) index = this.free.pop()!;
    else {
      index = this.generations.length;
      if (index >= MAX_ENTITIES) throw new Error(`No more than ${MAX_ENTITIES} entities.`);
      this.generations.push(0);
      this.alive.push(false);
    }
    const e = this.generations[index]! * (1 << INDEX_BITS) + index;
    this.alive[index] = true;
    this.count++;
    const apply = () => { for (const [c, v] of parts) if (this.isAlive(e)) this.stores[c.id]!.set(e, v === undefined ? c.create() : v); };
    if (this.iterating) this.deferred.push(apply); else apply();
    return e;
  }

  /** Destroy an entity. A stale handle is ignored and returns false. */
  destroy(e: Entity): boolean {
    if (!this.isAlive(e)) return false;
    const go = () => {
      if (!this.isAlive(e)) return;
      for (const s of this.stores) s.delete(e);
      const i = entityIndex(e);
      this.alive[i] = false;
      // 11 bits of generation: a handle is only confused with a new entity after its slot has
      // been reused 2,048 times.
      this.generations[i] = (this.generations[i]! + 1) % 2048;
      this.free.push(i);
      this.count--;
    };
    if (this.iterating) this.deferred.push(go); else go();
    return true;
  }

  add<T>(e: Entity, c: ComponentType<T>, v?: T): void {
    if (!this.isAlive(e)) return;
    const go = () => { if (this.isAlive(e)) this.stores[c.id]!.set(e, v === undefined ? c.create() : v); };
    if (this.iterating) this.deferred.push(go); else go();
  }

  remove(e: Entity, c: ComponentType<any>): void {
    if (!this.isAlive(e)) return;
    const go = () => { if (this.isAlive(e)) this.stores[c.id]!.delete(e); };
    if (this.iterating) this.deferred.push(go); else go();
  }

  get<T>(e: Entity, c: ComponentType<T>): T | undefined {
    return this.isAlive(e) ? this.stores[c.id]!.get(e) : undefined;
  }

  has(e: Entity, c: ComponentType<any>): boolean {
    return this.isAlive(e) && this.stores[c.id]!.has(e);
  }

  /** How many entities have this component. */
  countOf(c: ComponentType<any>): number {
    return this.stores[c.id]!.dense.length;
  }

  // ---------- queries ----------

  /**
   * Visit every entity that has all of `all` and none of `none`, smallest set first. The
   * callback gets the entity and its components in the order asked for.
   */
  each(all: ComponentType<any>[], fn: (e: Entity, ...values: any[]) => void, none: ComponentType<any>[] = []): void {
    if (!all.length) throw new Error("A query needs at least one component.");
    let base = this.stores[all[0]!.id]!;
    for (const c of all) { const s = this.stores[c.id]!; if (s.dense.length < base.dense.length) base = s; }
    const others = all.map((c) => this.stores[c.id]!);
    const not = none.map((c) => this.stores[c.id]!);
    const vals: any[] = new Array(all.length);
    this.iterating++;
    try {
      // Walk a copy of the length: deferred changes cannot touch the arrays until we finish.
      const n = base.dense.length;
      outer: for (let i = 0; i < n; i++) {
        const e = base.dense[i]!;
        for (let k = 0; k < others.length; k++) {
          const v = others[k]!.get(e);
          if (v === undefined) continue outer;
          vals[k] = v;
        }
        for (const s of not) if (s.has(e)) continue outer;
        // No spread: a rest array per entity would be garbage every frame.
        switch (vals.length) {
          case 1: fn(e, vals[0]); break;
          case 2: fn(e, vals[0], vals[1]); break;
          case 3: fn(e, vals[0], vals[1], vals[2]); break;
          case 4: fn(e, vals[0], vals[1], vals[2], vals[3]); break;
          default: fn(e, ...vals);
        }
      }
    } finally {
      this.iterating--;
    }
  }

  /** All matching entities, for callers that want an array. */
  query(all: ComponentType<any>[], none: ComponentType<any>[] = []): Entity[] {
    const out: Entity[] = [];
    this.each(all, (e) => { out.push(e); }, none);
    return out;
  }

  // ---------- events ----------

  emit(type: string, payload: unknown): void {
    (this.events.get(type) ?? this.events.set(type, []).get(type)!).push(payload);
  }

  /** Events of this type emitted earlier in the current step or frame. */
  read<T = unknown>(type: string): readonly T[] {
    return (this.events.get(type) as T[] | undefined) ?? [];
  }

  // ---------- randomness ----------

  /** Seeded random in [0, 1), part of the saved state (mulberry32). */
  random(): number {
    let t = (this.rng = (this.rng + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // ---------- systems ----------

  addSystem(def: SystemDef): SystemStats {
    if (this.systems.some((s) => s.def.name === def.name)) throw new Error(`System "${def.name}" is already added.`);
    const essential = def.stage === "fixed" ? true : !!def.essential;
    const stats: SystemStats = { name: def.name, stage: def.stage, essential, runs: 0, lastMs: 0, maxMs: 0, totalMs: 0, failures: 0, failuresInRow: 0, stopped: null, thinned: 0, lastError: null };
    this.systems.push({ def, stats, seq: this.systemSeq++ });
    this.systems.sort((a, b) => (a.def.order ?? 0) - (b.def.order ?? 0) || a.seq - b.seq);
    return stats;
  }

  get systemStats(): SystemStats[] {
    return this.systems.map((s) => s.stats);
  }

  /** Start a stopped system again (a pin from the developer or a test). */
  restart(name: string): boolean {
    const s = this.systems.find((x) => x.def.name === name);
    if (!s || !s.stats.stopped) return false;
    s.stats.stopped = null;
    s.stats.failuresInRow = 0;
    return true;
  }

  private runSystem(s: SystemSlot, dt: number): void {
    const st = s.stats;
    if (st.stopped) return;
    const t0 = this.now();
    this.iterating++;
    try {
      s.def.run(this, dt);
      st.failuresInRow = 0;
    } catch (e) {
      st.failures++;
      st.failuresInRow++;
      st.lastError = String((e as Error)?.message ?? e).slice(0, 200);
      if (st.failuresInRow >= this.maxFailures) st.stopped = `Stopped after ${st.failuresInRow} failures in a row: ${st.lastError}`;
    } finally {
      this.iterating--;
    }
    this.flush();
    const ms = this.now() - t0;
    st.runs++;
    st.lastMs = ms;
    st.totalMs += ms;
    if (ms > st.maxMs) st.maxMs = ms;
  }

  /** Apply changes deferred while systems iterated. */
  private flush(): void {
    if (this.iterating) return;
    // A deferred change may defer more (it never iterates, so it will not); loop until empty.
    for (let i = 0; i < this.deferred.length; i++) this.deferred[i]!();
    this.deferred.length = 0;
  }

  /**
   * Advance by `dt` seconds of real time: run as many fixed logic steps as are due (at most
   * maxStepsPerFrame; the rest is dropped and counted), then the frame systems once.
   */
  step(dt: number): void {
    if (!(dt >= 0) || !Number.isFinite(dt)) dt = 0;
    const f0 = this.now();
    this.accumulator += dt;
    let steps = 0;
    // Events from this frame's fixed steps stay readable by the frame systems (sounds, effects).
    const carried = this.events;
    this.events = new Map();
    while (this.accumulator >= this.fixedStep && steps < this.maxSteps) {
      for (const s of this.systems) if (s.def.stage === "fixed") this.runSystem(s, this.fixedStep);
      this.accumulator -= this.fixedStep;
      this.tick++;
      steps++;
      for (const [k, v] of this.events) (carried.get(k) ?? carried.set(k, []).get(k)!).push(...v);
      this.events = new Map();
    }
    this.events = carried;
    if (this.accumulator >= this.fixedStep) {
      // Whole steps only (with a little slack for floating-point remainders).
      const drop = Math.floor(this.accumulator / this.fixedStep + 1e-9) * this.fixedStep;
      this.droppedTime += drop;
      this.accumulator = Math.max(0, this.accumulator - drop);
    }
    this.lastSteps = steps;
    const f1 = this.now();
    this.lastFixedMs = f1 - f0;
    // Frame stage: essential systems always; optional ones are thinned when the frame is over budget.
    let spent = 0;
    for (const s of this.systems) {
      if (s.def.stage !== "frame") continue;
      if (!s.stats.essential && spent > this.frameBudgetMs) {
        s.stats.thinned++;
        if (this.thinLog.length >= 64) this.thinLog.shift();
        this.thinLog.push({ tick: this.tick, system: s.def.name, reason: `Frame systems had used ${spent.toFixed(2)} ms of ${this.frameBudgetMs} ms; this optional system waits a frame.` });
        continue;
      }
      const t = this.now();
      this.runSystem(s, dt);
      spent += this.now() - t;
    }
    this.events = new Map();
    this.lastFrameMs = this.now() - f1;
  }

  /** How far between the last and next fixed step this frame is, for smooth drawing (0..1). */
  get alpha(): number {
    return this.accumulator / this.fixedStep;
  }

  // ---------- save and load ----------

  /** Saved components of every entity, the random state and the tick, as plain data. */
  snapshot(): WorldSnapshot {
    const saved = this.components.filter((c) => c.saved);
    const entities: WorldSnapshot["entities"] = [];
    for (let i = 0; i < this.generations.length; i++) {
      if (!this.alive[i]) continue;
      const e = this.generations[i]! * (1 << INDEX_BITS) + i;
      const c: Record<string, unknown> = {};
      let any = false;
      for (const t of saved) {
        const v = this.stores[t.id]!.get(e);
        if (v !== undefined) { c[t.name] = v; any = true; }
      }
      if (any) entities.push({ id: e, c });
    }
    // One copy of the whole result (much cheaper than one per component), so later changes to
    // the world never reach a snapshot already taken.
    return structuredClone({ format: "origin-entities", version: 1, tick: this.tick, rng: this.rng, entities });
  }

  /**
   * Replace the world's entities with a snapshot's. Each entity's components are checked with
   * their validators; an entity with an unknown or invalid component is refused, with the
   * reason, and the rest load. Handles are kept, so saved references between entities hold.
   */
  restore(snap: unknown): RestoreResult {
    const refused: RestoreResult["refused"] = [];
    const given = snap as WorldSnapshot;
    if (!given || given.format !== "origin-entities" || given.version !== 1 || !Array.isArray(given.entities)) {
      return { ok: false, loaded: 0, refused, reason: "Not an entity snapshot this version reads; the world was left as it was." };
    }
    // One copy up front, so the caller's object is never shared with the world.
    let s: WorldSnapshot;
    try { s = structuredClone(given); } catch { return { ok: false, loaded: 0, refused, reason: "The snapshot could not be copied; the world was left as it was." }; }
    const good: { id: Entity; parts: [ComponentType<any>, unknown][] }[] = [];
    const seen = new Set<number>();
    for (const ent of s.entities) {
      const id = ent?.id;
      if (!Number.isInteger(id) || id < 0 || entityIndex(id) >= MAX_ENTITIES) { refused.push({ id, reason: "bad handle" }); continue; }
      if (seen.has(entityIndex(id))) { refused.push({ id, reason: "two entities in one slot" }); continue; }
      const parts: [ComponentType<any>, unknown][] = [];
      let why: string | null = null;
      for (const [name, v] of Object.entries(ent.c ?? {})) {
        const t = this.byName.get(name);
        if (!t) { why = `unknown component "${name}"`; break; }
        let bad: string | null;
        try { bad = t.validate(v); } catch (e) { bad = String((e as Error)?.message ?? e); }
        if (bad) { why = `${name}: ${bad}`; break; }
        parts.push([t, v]);
      }
      if (why) { refused.push({ id, reason: why }); continue; }
      seen.add(entityIndex(id));
      good.push({ id, parts });
    }
    // Clear, then place each entity at its saved slot and generation.
    for (const st of this.stores) { st.dense.length = 0; st.data.length = 0; st.at.clear(); }
    this.generations.length = 0; this.alive.length = 0; this.free.length = 0; this.count = 0;
    let top = -1;
    for (const g of good) top = Math.max(top, entityIndex(g.id));
    for (let i = 0; i <= top; i++) { this.generations.push(0); this.alive.push(false); }
    for (const g of good.sort((a, b) => entityIndex(a.id) - entityIndex(b.id))) {
      const i = entityIndex(g.id);
      this.generations[i] = entityGeneration(g.id);
      this.alive[i] = true;
      this.count++;
      for (const [t, v] of g.parts) this.stores[t.id]!.set(g.id, v);
    }
    for (let i = top; i >= 0; i--) if (!this.alive[i]) this.free.push(i);
    this.tick = Number.isInteger(s.tick) ? s.tick : 0;
    this.rng = Number.isInteger(s.rng) ? s.rng >>> 0 : this.rng;
    this.accumulator = 0;
    this.events = new Map();
    return { ok: refused.length === 0, loaded: good.length, refused, reason: refused.length ? `${refused.length} saved entit${refused.length === 1 ? "y was" : "ies were"} refused; the rest loaded.` : "Loaded." };
  }
}

/** The entity world as an engine service (section 5). Essential: game logic is never starved. */
export class EntityService implements EngineService {
  readonly id = "entities";
  readonly essential = true;
  readonly world: EntityWorld;
  private frames = 0;
  private total = 0;
  private disposed = false;

  constructor(world: EntityWorld) {
    this.world = world;
  }

  async initialize(): Promise<void> {}

  update(frame?: FrameContext): void {
    const t0 = this.world.now();
    this.world.step(frame?.delta ?? 1 / 60);
    this.total += this.world.now() - t0;
    this.frames++;
  }

  getHealth(): ServiceHealth {
    if (this.disposed) return { status: "disposed" };
    const stopped = this.world.systemStats.filter((s) => s.stopped);
    const essential = stopped.find((s) => s.essential);
    if (essential) return { status: "failed", message: `${essential.name}: ${essential.stopped}` };
    if (stopped.length) return { status: "degraded", message: stopped.map((s) => `${s.name}: ${s.stopped}`).join(" ") };
    const failing = this.world.systemStats.find((s) => s.failuresInRow > 0);
    if (failing) return { status: "degraded", message: `${failing.name} failed: ${failing.lastError}` };
    return { status: "healthy" };
  }

  getMetrics(): ServiceMetrics {
    return { id: this.id, lastMs: this.world.lastFixedMs + this.world.lastFrameMs, avgMs: this.frames ? this.total / this.frames : 0, budgetMs: 1.5, invocations: this.frames };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}
