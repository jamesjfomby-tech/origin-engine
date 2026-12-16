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
import { replay, emptyImage, type JournalRecord, type RealmImage, type Store } from "./store.ts";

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

