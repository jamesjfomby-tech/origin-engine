/**
 * WorldCache: what generation made, kept on the device for the next visit (spec section 25.2).
 *
 * Generation is seeded and deterministic, so a key that names everything a result depends on
 * (the generator's own code, the world, the place, the edits) is enough to reuse it. Rules:
 *  - Every entry carries its key and a checksum (entry.ts). One that does not match is removed
 *    and made again.
 *  - Entries made by another version of the generators are removed when the cache opens.
 *  - It never holds anything up. Storage that is missing, refuses, fails or stops answering
 *    turns the cache off with the reason, and everything is generated as it was without one.
 *  - Bounded: past `maxBytes` the entries unused for the most visits go first. What this visit
 *    used is never removed to make room; new entries are refused instead, and counted.
 *  - Writing waits until nothing is being read, and only so many bytes go out per frame.
 *
 * Nothing about the player is stored: keys hold hashes, positions and levels of the world.
 */
import type { BlobStore } from "../../core/src/platform.ts";
import { packEntry, unpackEntry, type Packed } from "./entry.ts";

export interface WorldCacheOptions {
  /** Names the code that generates; another id makes every older entry stale. */
  engine: string;
  maxBytes?: number;
  /** A read that takes longer is given up and the thing is made instead. */
  timeoutMs?: number;
  /** Bytes handed to storage per tick; one larger entry goes alone. */
  writeBytes?: number;
  now?: () => number;
}

/** Where one user of the cache receives what it asked for. */
export interface CacheInbox {
  arrived: { key: string; data: ArrayBuffer }[];
  missed: string[];
}

interface Reading {
  keys: { key: string; inbox: CacheInbox }[];
  at: number;
  over: boolean;
}

const READ_BATCH = 48;
const MAX_WAITING = 32e6;

export class WorldCache {
  readonly engine: string;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly writeBytes: number;
  state: "closed" | "opening" | "ready" | "off" = "closed";
  /** Why the cache is off, or why it stopped taking new entries. */
  reason = "";
  bytes = 0;
  readonly stats = { hits: 0, misses: 0, stored: 0, storedBytes: 0, readBytes: 0, corrupt: 0, stale: 0, gone: 0, evicted: 0, refused: 0, timeouts: 0, failures: 0, openMs: 0, mainMs: 0 };
  private store: BlobStore | null = null;
  private index = new Map<string, { bytes: number; used: number }>();
  private visit = 1;
  private reads: { key: string; inbox: CacheInbox }[] = [];
  private reading = new Set<Reading>();
  private writes = new Map<string, { key: string; data: ArrayBuffer }>();
  private waiting = 0;
  private writing = false;
  private full = false;
  private touched = new Set<string>();
  private now: () => number;

  constructor(options: WorldCacheOptions) {
    this.engine = options.engine;
    this.maxBytes = options.maxBytes ?? 192e6;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.writeBytes = options.writeBytes ?? 256e3;
    this.now = options.now ?? (() => performance.now());
  }

  get ready(): boolean {
    return this.state === "ready";
  }

  get entries(): number {
    return this.index.size;
  }

  /** Opens storage and reads what is there. Never rejects and never takes longer than `waitMs`. */
  async open(storage: (() => Promise<BlobStore>) | undefined, waitMs = 1000): Promise<boolean> {
    if (this.state === "ready" || this.state === "opening") return this.ready;
    if (!storage) {
      this.off("This browser offers no storage for it.");
      return false;
    }
    this.state = "opening";
    this.reason = "";
    const t0 = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
    const opening = (async () => {
      const store = await storage();
      return { store, entries: await store.entries() };
    })();
    try {
      const got = await Promise.race([opening, late]);
      if (!got) {
        opening.then((o) => o.store.close(), () => {});
        throw new Error(`storage did not answer within ${waitMs} ms`);
      }
      this.store = got.store;
      this.adopt(got.entries);
      this.state = "ready";
    } catch (error) {
      this.off(`Storage is not available: ${message(error)}.`);
    } finally {
      clearTimeout(timer);
      this.stats.openMs = this.now() - t0;
    }
    return this.ready;
  }

  private adopt(entries: { key: string; bytes: number; used: number }[]): void {
    const stale: string[] = [];
    let last = 0;
    this.index.clear();
    this.bytes = 0;
    for (const e of entries) {
      if (!e.key.startsWith(`${this.engine}/`) || !(e.bytes > 0) || !Number.isFinite(e.used)) {
        stale.push(e.key);
        continue;
      }
      this.index.set(e.key, { bytes: e.bytes, used: e.used });
      this.bytes += e.bytes;
      last = Math.max(last, e.used);
    }
    this.visit = last + 1;
    this.stats.stale += stale.length;
    this.removeStored(stale);
    this.makeRoom(0);
  }

  has(key: string): boolean {
    return this.ready && this.index.has(`${this.engine}/${key}`);
  }

  /** Asks for an entry; it, or word that it is unusable, comes to the inbox. False when there is none. */
  recall(key: string, inbox: CacheInbox): boolean {
    if (!this.has(key)) {
      if (this.ready) this.stats.misses++;
      return false;
    }
    this.reads.push({ key, inbox });
    return true;
  }

  /** The arrays of an arrived entry, or null: then it has been removed and must be made again. */
  unpack(key: string, data: ArrayBuffer): Packed[] | null {
    const t0 = this.now(), full = `${this.engine}/${key}`;
    const arrays = unpackEntry(full, data);
    if (arrays) {
      this.stats.hits++;
      this.stats.readBytes += data.byteLength;
      this.touched.add(full);
    } else this.reject(key);
    this.stats.mainMs += this.now() - t0;
    return arrays;
  }

  /** An entry that opened but makes no sense to its user: removed, to be made again. */
  reject(key: string): void {
    this.stats.corrupt++;
    this.drop(`${this.engine}/${key}`);
  }

  private drop(full: string): void {
    this.forgetEntry(full);
    this.removeStored([full]);
  }

  /** Keeps arrays for a later visit. `place` names what they are for: a newer entry for it replaces a waiting one. */
  remember(key: string, arrays: readonly Packed[], place = key): void {
    if (!this.ready || this.full || this.has(key)) return;
    const t0 = this.now(), full = `${this.engine}/${key}`;
    const before = this.writes.get(place);
    if (before?.key !== full) {
      const data = packEntry(full, arrays);
      if (before) this.waiting -= before.data.byteLength;
      this.writes.delete(place);
      if (this.waiting + data.byteLength > MAX_WAITING) this.stats.refused++;
      else {
        this.writes.set(place, { key: full, data });
        this.waiting += data.byteLength;
      }
    }
    this.stats.mainMs += this.now() - t0;
  }

  /** Once a frame: sends what was asked for, gives up on storage that stopped answering, writes a little. */
  tick(): void {
    if (!this.ready) return;
    const t0 = this.now();
    for (const r of this.reading) {
      if (t0 - r.at <= this.timeoutMs) continue;
      this.stats.timeouts++;
      this.finish(r, null);
      if (this.stats.timeouts >= 3) return this.off("Storage stopped answering.");
    }
    while (this.reads.length) {
      const r: Reading = { keys: this.reads.splice(0, READ_BATCH), at: t0, over: false };
      this.reading.add(r);
      this.store!.get(r.keys.map((k) => `${this.engine}/${k.key}`)).then((data) => this.finish(r, data), (error) => {
        if (r.over) return;
        this.finish(r, null);
        this.failed(error);
      });
    }
    if (!this.reading.size && !this.writing) this.flush();
    this.stats.mainMs += this.now() - t0;
  }

  private finish(r: Reading, data: (ArrayBuffer | null)[] | null): void {
    if (r.over) return;
    r.over = true;
    this.reading.delete(r);
    r.keys.forEach(({ key, inbox }, i) => {
      const d = data?.[i];
      if (d) inbox.arrived.push({ key, data: d });
      else {
        // Cleared by the browser or another tab.
        if (data) {
          this.stats.gone++;
          this.drop(`${this.engine}/${key}`);
        }
        inbox.missed.push(key);
      }
    });
  }

  private flush(): void {
    if (this.touched.size) {
      const items: { key: string; bytes: number; used: number }[] = [];
      for (const key of this.touched) {
        const e = this.index.get(key);
        if (!e || e.used === this.visit) continue;
        e.used = this.visit;
        items.push({ key, ...e });
      }
      this.touched.clear();
      if (items.length) this.store!.touch(items).catch((error) => this.failed(error));
    }
    if (!this.writes.size) return;
    const items: { key: string; data: ArrayBuffer; used: number }[] = [];
    let bytes = 0;
    for (const [place, w] of this.writes) {
      if (items.length && bytes + w.data.byteLength > this.writeBytes) break;
      this.writes.delete(place);
      this.waiting -= w.data.byteLength;
      bytes += w.data.byteLength;
      items.push({ ...w, used: this.visit });
    }
    if (!this.makeRoom(bytes)) {
      this.stats.refused += items.length + this.writes.size;
      this.stopWriting(`The cache is full (${Math.round(this.maxBytes / 1e6)} MB) with what this visit used.`);
      return;
    }
    this.writing = true;
    this.store!.put(items).then(() => {
      this.writing = false;
      if (!this.ready) return;
      for (const i of items) {
        this.index.set(i.key, { bytes: i.data.byteLength, used: i.used });
        this.bytes += i.data.byteLength;
      }
      this.stats.stored += items.length;
      this.stats.storedBytes += bytes;
    }, (error) => {
      this.writing = false;
      this.stats.refused += items.length;
      if ((error as { name?: string })?.name === "QuotaExceededError") this.stopWriting("The browser has no more room for it.");
      else this.failed(error);
    });
  }

  private stopWriting(why: string): void {
    this.full = true;
    this.reason = why;
    this.writes.clear();
    this.waiting = 0;
  }

  /** Removes entries of earlier visits, longest unused first, until `bytes` more fit. */
  private makeRoom(bytes: number): boolean {
    if (this.bytes + bytes <= this.maxBytes) return true;
    const old = [...this.index].filter(([k, e]) => e.used < this.visit && !this.touched.has(k)).sort((a, b) => a[1].used - b[1].used);
    const gone: string[] = [];
    for (const [k] of old) {
      // A little further than needed, so this does not run for every write.
      if (this.bytes + bytes <= this.maxBytes * 0.95) break;
      this.forgetEntry(k);
      gone.push(k);
    }
    this.stats.evicted += gone.length;
    this.removeStored(gone);
    return this.bytes + bytes <= this.maxBytes;
  }

  private forgetEntry(full: string): void {
    const e = this.index.get(full);
    if (!e) return;
    this.bytes -= e.bytes;
    this.index.delete(full);
    this.touched.delete(full);
  }

  private removeStored(keys: string[]): void {
    if (keys.length) this.store?.remove(keys).catch((error) => this.failed(error));
  }

  private failed(error: unknown): void {
    this.stats.failures++;
    if (this.ready && this.stats.failures >= 3) this.off(`Storage keeps failing: ${message(error)}.`);
  }

  /** Empties the cache; the next visit builds everything again. */
  async clear(): Promise<boolean> {
    this.writes.clear();
    this.waiting = 0;
    this.index.clear();
    this.touched.clear();
    this.bytes = 0;
    try {
      await this.store?.clear();
      return !!this.store;
    } catch (error) {
      this.failed(error);
      return false;
    }
  }

  /** Stops using the cache. Everything still asked for is handed back to be made. */
  off(reason: string): void {
    this.state = "off";
    this.reason = reason;
    for (const r of [...this.reading]) this.finish(r, null);
    for (const r of this.reads.splice(0)) r.inbox.missed.push(r.key);
    this.writes.clear();
    this.waiting = 0;
    this.index.clear();
    this.touched.clear();
    this.bytes = 0;
    this.store?.close();
    this.store = null;
  }
}

const message = (error: unknown): string => (error as Error)?.message || String(error);
