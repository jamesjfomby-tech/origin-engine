/**
 * Durable realm storage: an append-only journal of JSON lines plus a periodic snapshot.
 *
 * Committed means durable: the realm writes a commit's records, then fsyncs, and only then
 * tells any client the edit or progression is committed (group commit, once per tick).
 * Replaying is idempotent (edits are keyed by sequence number, player records replace the
 * previous one), so a crash at any point leaves a state the server can restart from.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { CommittedEdit } from "../../networking/src/sim.ts";
import type { Progression } from "../../networking/src/protocol.ts";

export interface PlayerRecord {
  id: number;
  /** SHA-256 of the session token: the token itself is never stored. */
  tokenHash: string;
  name: string;
  progress: Progression;
  /** Last known position (not committed progression; written without fsync). */
  pos: [number, number, number] | null;
  /** Results of the player's recent edit submissions, by client edit id, so a resend is not applied twice. */
  results: [number, { ok: boolean; seq?: number; reason?: string }][];
}

export interface RealmImage {
  version: 1;
  nextId: number;
  editSeq: number;
  edits: CommittedEdit[];
  players: PlayerRecord[];
}

export type JournalRecord =
  | { k: "edit"; e: CommittedEdit }
  | { k: "player"; p: PlayerRecord }
  | { k: "pos"; id: number; pos: [number, number, number] };

export interface Store {
  load(): RealmImage;
  append(r: JournalRecord, durable: boolean): void;
  /** Write and fsync everything appended so far. Returns the time it took. */
  commit(): number;
  compact(image: RealmImage): void;
  close(): void;
  readonly stats: { records: number; commits: number; syncs: number; compactions: number };
}

export const emptyImage = (): RealmImage => ({ version: 1, nextId: 1, editSeq: 0, edits: [], players: [] });

function replay(image: RealmImage, records: JournalRecord[]): RealmImage {
  const edits = new Map(image.edits.map((e) => [e.seq, e]));
  const players = new Map(image.players.map((p) => [p.id, p]));
  for (const r of records) {
    if (r.k === "edit") {
      edits.set(r.e.seq, r.e);
      image.editSeq = Math.max(image.editSeq, r.e.seq);
    } else if (r.k === "player") {
      players.set(r.p.id, r.p);
      image.nextId = Math.max(image.nextId, r.p.id + 1);
    } else if (r.k === "pos") {
      const p = players.get(r.id);
      if (p) p.pos = r.pos;
    }
  }
  image.edits = [...edits.values()].sort((a, b) => a.seq - b.seq);
  image.players = [...players.values()];
  return image;
}

/** File-backed store in a directory: `realm.json` (snapshot) and `journal.log`. */
export class FileStore implements Store {
  readonly dir: string;
  private fd: number;
  private buffer: string[] = [];
  private durablePending = false;
  readonly stats = { records: 0, commits: 0, syncs: 0, compactions: 0 };
  /** Lines in the journal since the last compaction. */
  journalLines = 0;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.fd = openSync(join(dir, "journal.log"), "a");
  }

  load(): RealmImage {
    const snap = join(this.dir, "realm.json");
    const image: RealmImage = existsSync(snap) ? JSON.parse(readFileSync(snap, "utf8")) : emptyImage();
    const log = join(this.dir, "journal.log");
    const records: JournalRecord[] = [];
    if (existsSync(log)) {
      const lines = readFileSync(log, "utf8").split("\n");
      for (const line of lines) {
        if (!line) continue;
        // A torn final line (crash mid-write) was never acknowledged: skip it.
        try {
          records.push(JSON.parse(line));
        } catch {
          /* torn write */
        }
      }
      this.journalLines = records.length;
    }
    return replay(image, records);
  }

  append(r: JournalRecord, durable: boolean): void {
    this.buffer.push(JSON.stringify(r) + "\n");
    this.stats.records++;
    if (durable) this.durablePending = true;
  }

  commit(): number {
    if (!this.buffer.length) return 0;
    const t0 = performance.now();
    writeSync(this.fd, this.buffer.join(""));
    this.journalLines += this.buffer.length;
    this.buffer = [];
    this.stats.commits++;
    if (this.durablePending) {
      fsyncSync(this.fd);
      this.stats.syncs++;
      this.durablePending = false;
    }
    return performance.now() - t0;
  }

  compact(image: RealmImage): void {
    this.commit();
    const tmp = join(this.dir, "realm.json.tmp");
    const fd = openSync(tmp, "w");
    writeSync(fd, JSON.stringify(image));
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, join(this.dir, "realm.json"));
    // The snapshot holds everything in the journal; start a new journal. A crash before
    // this point replays the old journal over the new snapshot, which is idempotent.
    closeSync(this.fd);
    this.fd = openSync(join(this.dir, "journal.log"), "w");
    fsyncSync(this.fd);
    this.journalLines = 0;
    this.stats.compactions++;
  }

  close(): void {
    try {
      this.commit();
      closeSync(this.fd);
    } catch {
      /* already closed */
    }
  }
}

/** In-memory store (tests and throwaway realms). `durable` survives across instances sharing it. */
export class MemoryStore implements Store {
  private image: RealmImage;
  private records: JournalRecord[] = [];
  private buffer: JournalRecord[] = [];
  readonly stats = { records: 0, commits: 0, syncs: 0, compactions: 0 };

  constructor(image: RealmImage = emptyImage()) {
    this.image = structuredClone(image);
  }

  load(): RealmImage {
    return replay(structuredClone(this.image), structuredClone(this.records));
  }

  append(r: JournalRecord): void {
    this.buffer.push(structuredClone(r));
    this.stats.records++;
  }

  commit(): number {
    if (!this.buffer.length) return 0;
    this.records.push(...this.buffer);
    this.buffer = [];
    this.stats.commits++;
    this.stats.syncs++;
    return 0;
  }

  compact(image: RealmImage): void {
    this.commit();
    this.image = structuredClone(image);
    this.records = [];
    this.stats.compactions++;
  }

  /** Simulates a crash: records appended but not committed are lost. */
  crash(): void {
    this.buffer = [];
  }

  close(): void {
    this.commit();
  }
}
