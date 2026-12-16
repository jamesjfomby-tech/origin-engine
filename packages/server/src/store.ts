/**
 * Realm storage contract and the in-memory store (portable: no Node APIs, so it also runs
 * in a browser page). The file-backed journal is in journal.ts.
 *
 * Committed means durable: the realm appends a commit's records, calls commit(), and only
 * then tells any client the edit or progression is committed. Replay is idempotent (edits
 * keyed by sequence number, player records replace the previous one).
 */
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

export function replay(image: RealmImage, records: JournalRecord[]): RealmImage {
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
