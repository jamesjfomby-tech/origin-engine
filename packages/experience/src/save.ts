/**
 * Save and load with versioned schemas (spec slice 38).
 *
 * A game declares what it saves as a schema: an id, a version, a validator, defaults, and one
 * migration per version step. SaveStore writes it to any key/value store (localStorage, an
 * IndexedDB wrapper, a file, a Map in tests) and reads it back, migrating old saves forward.
 *
 * Rules (spec section 1: committed progression is never lost):
 *  - A save never overwrites the last good one. Each slot keeps two generations, A and B; a
 *    write goes to the older one, so a write that fails, runs out of space or is cut off by a
 *    crash leaves the previous save whole. Load takes the newest generation that checks out.
 *  - Every save carries a checksum, the schema id and its version. Corrupt, truncated, foreign
 *    or invalid data is refused with a reason, and load falls back to the other generation,
 *    then to the defaults. A bad save can never break play.
 *  - A save from a newer version of the game is never overwritten by an older one: load
 *    reports it and starts from defaults, and save refuses until the player chooses to.
 *  - Migrations run one step at a time on a copy. A migration that throws, or produces data
 *    the validator refuses, leaves the stored save untouched; before a later save would write
 *    over it, it is copied aside to "<key>.kept", so a fixed game can still read it.
 *  - Nothing is cut to fit: data over the size limit is refused with a reason, not truncated.
 *  - Every outcome says why (`reason`), and every write is measured.
 */
import type { EngineService, FrameContext, ServiceHealth, ServiceMetrics } from "../../core/src/types.ts";

export interface SaveBackend {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem?(key: string): void | Promise<void>;
}

export interface SaveSchema<T> {
  /** Names what is saved ("voxel-world"). A save with another id is refused. */
  id: string;
  /** Current version, from 1. */
  version: number;
  /** A fresh state when there is no usable save. */
  defaults(): T;
  /** null when the data is acceptable, otherwise why not. Runs after load and before save. */
  validate(data: unknown): string | null;
  /** migrate[n] turns version n data into version n + 1. Needed for every n below version. */
  migrate?: Record<number, (data: any) => any>;
}

export interface SaveEnvelope {
  format: "origin-save";
  schema: string;
  version: number;
  /** Write counter for this slot: the higher of the two generations is the newer. */
  seq: number;
  savedAt: number;
  /** FNV-1a of the data's JSON, to catch corruption (not tampering). */
  check: string;
  data: unknown;
}

export interface LoadResult<T> {
  ok: boolean;
  /** The state to play with: the save, migrated, or the defaults. */
  data: T;
  /** Where it came from. */
  source: "save" | "backup" | "defaults";
  /** Version the save was written with (0 when none). */
  fromVersion: number;
  migrated: boolean;
  savedAt: number | null;
  reason: string;
  /** Problems found on the way, newest generation first. */
  problems: string[];
}

export interface SaveResult {
  ok: boolean;
  reason: string;
  bytes: number;
  ms: number;
  seq: number;
}

export interface SaveStats {
  saves: number;
  failedSaves: number;
  loads: number;
  fallbacks: number;
  lastSaveMs: number;
  maxSaveMs: number;
  lastLoadMs: number;
  lastBytes: number;
}

export interface SaveStoreOptions {
  /** Prefix for every key. */
  prefix?: string;
  /** Largest save accepted, in bytes of JSON (default 1 MiB). */
  maxBytes?: number;
  now?: () => number;
  clock?: () => number;
}

const GENS = ["a", "b"] as const;

/** FNV-1a, 32-bit, as 8 hex digits. */
export function checksum(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export class SaveStore<T> {
  readonly schema: SaveSchema<T>;
  private readonly backend: SaveBackend;
  private readonly prefix: string;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly clock: () => number;
  /** Per slot: the seq of the newest good generation and which generation holds it. */
  private readonly head = new Map<string, { seq: number; gen: "a" | "b" | null }>();
  /** Slots holding a save from a newer version of the game: never overwritten unless forced. */
  private readonly newer = new Set<string>();
  /** Intact saves this version could not use, waiting to be copied aside before an overwrite. */
  private readonly keep = new Map<string, string>();
  readonly stats: SaveStats = { saves: 0, failedSaves: 0, loads: 0, fallbacks: 0, lastSaveMs: 0, maxSaveMs: 0, lastLoadMs: 0, lastBytes: 0 };

  constructor(schema: SaveSchema<T>, backend: SaveBackend, o: SaveStoreOptions = {}) {
    if (!(schema.version >= 1) || !Number.isInteger(schema.version)) throw new Error("Schema version must be a whole number from 1.");
    for (let v = 1; v < schema.version; v++) {
      if (typeof schema.migrate?.[v] !== "function") throw new Error(`Schema "${schema.id}" has no migration from version ${v} to ${v + 1}.`);
    }
    this.schema = schema;
    this.backend = backend;
    this.prefix = o.prefix ?? "origin.save";
    this.maxBytes = o.maxBytes ?? 1 << 20;
    const perf = (globalThis as any).performance;
    this.now = o.now ?? (perf && typeof perf.now === "function" ? () => perf.now() : () => Date.now());
    this.clock = o.clock ?? (() => Date.now());
  }

  /**
   * Time spent in this store's own work. Waiting for storage to answer, or for the event loop
   * to come back (the rest of a frame), is not counted: only the call into storage and the
   * work around it are.
   */
  private busy = 0;
  private from = 0;
  private async io<R>(call: () => R | Promise<R>): Promise<R> {
    const p = call();
    this.busy += this.now() - this.from;
    try { return await p; } finally { this.from = this.now(); }
  }
  private startClock(): void { this.busy = 0; this.from = this.now(); }
  private readClock(): number { return this.busy + this.now() - this.from; }

  private key(slot: string, gen: "a" | "b"): string {
    return `${this.prefix}.${this.schema.id}.${slot}.${gen}`;
  }

  /** Read one generation: the envelope, or why it cannot be used. */
  private async read(slot: string, gen: "a" | "b"): Promise<{ env: SaveEnvelope | null; problem: string | null; empty: boolean; raw?: string }> {
    let raw: string | null;
    try { raw = await this.io(() => this.backend.getItem(this.key(slot, gen))); } catch (e) { return { env: null, problem: `Storage could not be read (${msg(e)}).`, empty: false }; }
    if (raw === null || raw === undefined || raw === "") return { env: null, problem: null, empty: true };
    let env: any;
    try { env = JSON.parse(raw); } catch { return { env: null, problem: "The save is damaged (not readable JSON).", empty: false }; }
    if (!env || env.format !== "origin-save" || typeof env.version !== "number" || typeof env.seq !== "number") return { env: null, problem: "The save is not in a format this game writes.", empty: false };
    if (env.schema !== this.schema.id) return { env: null, problem: `The save belongs to "${String(env.schema).slice(0, 40)}", not "${this.schema.id}".`, empty: false };
    if (checksum(JSON.stringify(env.data)) !== env.check) return { env: null, problem: "The save is damaged (its checksum does not match).", empty: false };
    return { env, problem: null, empty: false, raw };
  }

  /**
   * Load a slot. Never throws and always returns something playable: the newest generation that
   * checks out and migrates, else the other one, else the defaults, with the reasons why.
   */
  async load(slot = "auto"): Promise<LoadResult<T>> {
    this.startClock();
    return this.loadTimed(slot, true);
  }

  private async loadTimed(slot: string, top: boolean): Promise<LoadResult<T>> {
    this.stats.loads++;
    const problems: string[] = [];
    const found: SaveEnvelope[] = [];
    let maxSeq = 0;
    let anyStored = false;
    for (const gen of GENS) {
      const r = await this.read(slot, gen);
      if (r.problem) problems.push(`${gen.toUpperCase()}: ${r.problem}`);
      if (!r.empty) anyStored = true;
      if (r.env) { found.push(r.env); (r.env as any).__gen = gen; (r.env as any).__raw = r.raw; maxSeq = Math.max(maxSeq, r.env.seq); }
    }
    // Damaged generations still hold a sequence number we cannot read: never reuse a low one.
    found.sort((x, y) => y.seq - x.seq);
    const finish = (res: Omit<LoadResult<T>, "problems">) => {
      if (top) this.stats.lastLoadMs = this.readClock();
      if (res.source === "backup") this.stats.fallbacks++;
      return { ...res, problems };
    };
    this.newer.delete(slot);
    for (let i = 0; i < found.length; i++) {
      const env = found[i]!;
      const gen = (env as any).__gen as "a" | "b";
      const raw = (env as any).__raw as string;
      delete (env as any).__gen;
      delete (env as any).__raw;
      if (env.version > this.schema.version) {
        // Written by a newer game: keep it safe and play from defaults.
        this.newer.add(slot);
        this.head.set(slot, { seq: maxSeq, gen });
        return finish({ ok: false, data: this.schema.defaults(), source: "defaults", fromVersion: env.version, migrated: false, savedAt: env.savedAt, reason: `This save was made by a newer version (save version ${env.version}, this game reads up to ${this.schema.version}). It is kept, not overwritten; playing from a fresh start.` });
      }
      const m = this.upgrade(env.data, env.version);
      if (!m.ok) {
        // Intact but unusable by this version (a migration or check failed): it may be
        // recoverable by a fixed game, so it is copied aside before anything writes over it.
        problems.push(`${gen.toUpperCase()}: ${m.reason}`);
        this.keep.set(`${slot}.${gen}`, raw);
        continue;
      }
      this.head.set(slot, { seq: maxSeq, gen });
      const backup = i > 0 || problems.length > 0;
      return finish({
        ok: true, data: m.data, source: backup ? "backup" : "save", fromVersion: env.version, migrated: env.version !== this.schema.version, savedAt: env.savedAt,
        reason: backup ? `The newest save could not be used, so the one before it was loaded. ${problems.join(" ")}` : env.version !== this.schema.version ? `Loaded and updated from version ${env.version} to ${this.schema.version}.` : "Loaded.",
      });
    }
    this.head.set(slot, { seq: maxSeq, gen: null });
    return finish({
      ok: !anyStored, data: this.schema.defaults(), source: "defaults", fromVersion: 0, migrated: false, savedAt: null,
      reason: anyStored ? `No save could be used, so play starts fresh. ${problems.join(" ")}` : "No save yet.",
    });
  }

  /** Run migrations on a copy, one version step at a time, and validate the result. */
  private upgrade(data: unknown, from: number): { ok: true; data: T } | { ok: false; reason: string } {
    let d: any;
    try { d = structuredClone(data); } catch { return { ok: false, reason: "The save could not be copied." }; }
    for (let v = from; v < this.schema.version; v++) {
      try { d = this.schema.migrate![v]!(d); } catch (e) { return { ok: false, reason: `Updating the save from version ${v} to ${v + 1} failed (${msg(e)}).` }; }
    }
    let bad: string | null;
    try { bad = this.schema.validate(d); } catch (e) { bad = `the check failed (${msg(e)})`; }
    if (bad) return { ok: false, reason: `The save does not check out: ${bad}` };
    return { ok: true, data: d as T };
  }

  /**
   * Save a slot. Writes over the older generation only, so the last good save survives any
   * failure here. Refuses (and writes nothing) when the data is invalid or too large, or the slot
   * holds a save from a newer game, unless `force` is given for that last case.
   */
  async save(data: T, slot = "auto", o: { force?: boolean } = {}): Promise<SaveResult> {
    this.startClock();
    const fail = (reason: string, bytes = 0): SaveResult => {
      this.stats.failedSaves++;
      const ms = this.readClock();
      return { ok: false, reason, bytes, ms, seq: this.head.get(slot)?.seq ?? 0 };
    };
    if (this.newer.has(slot) && !o.force) return fail("A save from a newer version is in this slot; it was not overwritten.");
    let bad: string | null;
    try { bad = this.schema.validate(data); } catch (e) { bad = `the check failed (${msg(e)})`; }
    if (bad) return fail(`Not saved: ${bad}`);
    let json: string;
    try { json = JSON.stringify(data); } catch (e) { return fail(`Not saved: the data cannot be written (${msg(e)}).`); }
    if (json === undefined) return fail("Not saved: there is nothing to write.");
    if (!this.head.has(slot)) await this.loadTimed(slot, false); // learn which generation is newest
    const head = this.head.get(slot) ?? { seq: 0, gen: null };
    const seq = head.seq + 1;
    const env = `{"format":"origin-save","schema":${JSON.stringify(this.schema.id)},"version":${this.schema.version},"seq":${seq},"savedAt":${this.clock()},"check":"${checksum(json)}","data":${json}}`;
    if (env.length > this.maxBytes) return fail(`Not saved: ${env.length} bytes is over the ${this.maxBytes}-byte limit. Nothing was cut; the last save is kept.`, env.length);
    // Write over the generation that does not hold the newest good save.
    // With no good save yet, prefer a generation that is empty or damaged over one holding a
    // save this version cannot use.
    const gen: "a" | "b" = head.gen === "a" ? "b" : head.gen === "b" ? "a" : this.keep.has(`${slot}.a`) && !this.keep.has(`${slot}.b`) ? "b" : "a";
    const kept = this.keep.get(`${slot}.${gen}`);
    if (kept !== undefined) {
      try { await this.io(() => this.backend.setItem(`${this.key(slot, gen)}.kept`, kept)); this.keep.delete(`${slot}.${gen}`); }
      catch (e) { return fail(`Not saved: a save this version cannot read could not be set aside first (${msg(e)}).`, env.length); }
    }
    try { await this.io(() => this.backend.setItem(this.key(slot, gen), env)); } catch (e) { return fail(`Not saved: storage refused (${msg(e)}). The last save is kept.`, env.length); }
    this.head.set(slot, { seq, gen });
    this.newer.delete(slot);
    const ms = this.readClock();
    this.stats.saves++;
    this.stats.lastSaveMs = ms;
    this.stats.lastBytes = env.length;
    if (ms > this.stats.maxSaveMs) this.stats.maxSaveMs = ms;
    return { ok: true, reason: "Saved.", bytes: env.length, ms, seq };
  }

  /** Remove both generations of a slot. */
  async remove(slot = "auto"): Promise<boolean> {
    try {
      for (const gen of GENS) await this.backend.removeItem?.(this.key(slot, gen));
      this.head.set(slot, { seq: this.head.get(slot)?.seq ?? 0, gen: null });
      this.newer.delete(slot);
      return true;
    } catch {
      return false;
    }
  }
}

function msg(e: unknown): string {
  return String((e as Error)?.message ?? e).slice(0, 160);
}

/**
 * Save and load as an engine service (section 5): loads once at start, saves when the game says
 * something changed (`markDirty`) no more often than `intervalMs`, and on `flush()` (page hide).
 * Writes are never in flight twice at once; a failed autosave keeps the data dirty and retries.
 */
export class SaveService<T> implements EngineService {
  readonly id: string;
  readonly store: SaveStore<T>;
  private readonly snapshot: () => T;
  private readonly intervalMs: number;
  private readonly clock: () => number;
  private dirtyAt: number | null = null;
  private lastWrite = -Infinity;
  private writing: Promise<SaveResult> | null = null;
  private health: ServiceHealth = { status: "starting" };
  last: LoadResult<T> | null = null;
  lastSave: SaveResult | null = null;
  private frames = 0;
  private total = 0;
  private readonly slot: string;

  constructor(store: SaveStore<T>, snapshot: () => T, o: { slot?: string; intervalMs?: number; clock?: () => number; id?: string } = {}) {
    this.store = store;
    this.snapshot = snapshot;
    this.slot = o.slot ?? "auto";
    this.intervalMs = o.intervalMs ?? 30000;
    this.clock = o.clock ?? (() => Date.now());
    this.id = o.id ?? "save";
  }

  async initialize(): Promise<void> {
    this.last = await this.store.load(this.slot);
    this.health = this.last.ok && this.last.source !== "backup" ? { status: "healthy", message: this.last.reason } : { status: "degraded", message: this.last.reason };
  }

  /** Something worth keeping changed. */
  markDirty(): void {
    if (this.dirtyAt === null) this.dirtyAt = this.clock();
  }

  get dirty(): boolean {
    return this.dirtyAt !== null;
  }

  update(_frame?: FrameContext): void {
    this.frames++;
    if (this.dirtyAt === null || this.writing) return;
    if (this.clock() - this.lastWrite < this.intervalMs) return;
    void this.saveNow();
  }

  /** Save now (a Save button, page hide). Resolves when written or refused. */
  saveNow(o: { force?: boolean } = {}): Promise<SaveResult> {
    if (this.writing) return this.writing.then(() => this.saveNow(o));
    const at = this.dirtyAt;
    this.dirtyAt = null;
    this.lastWrite = this.clock();
    let data: T;
    try { data = this.snapshot(); } catch (e) {
      this.dirtyAt = at ?? this.clock();
      const r: SaveResult = { ok: false, reason: `Not saved: the game state could not be read (${msg(e)}).`, bytes: 0, ms: 0, seq: 0 };
      this.lastSave = r;
      this.health = { status: "degraded", message: r.reason };
      return Promise.resolve(r);
    }
    this.writing = this.store.save(data, this.slot, o).then((r) => {
      this.writing = null;
      this.lastSave = r;
      this.total += r.ms;
      if (!r.ok) { this.dirtyAt = this.dirtyAt ?? at ?? this.clock(); this.health = { status: "degraded", message: r.reason }; }
      else this.health = { status: "healthy", message: r.reason };
      return r;
    });
    return this.writing;
  }

  /** Save if anything is unsaved (page hide, quit). */
  flush(): Promise<SaveResult | null> {
    return this.dirtyAt !== null ? this.saveNow() : Promise.resolve(null);
  }

  getHealth(): ServiceHealth {
    return this.health;
  }

  getMetrics(): ServiceMetrics {
    const s = this.store.stats;
    return { id: this.id, lastMs: s.lastSaveMs, avgMs: s.saves ? this.total / s.saves : 0, budgetMs: 2, invocations: this.frames };
  }

  async dispose(): Promise<void> {
    await this.flush().catch(() => null);
    this.health = { status: "disposed" };
  }
}
