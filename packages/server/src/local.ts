/**
 * A realm running inside the page (slice 20 showcase, offline demos and tests). The same
 * RealmHost and Realm a server runs, reached through in-memory sockets that carry the real
 * protocol (JSON text and binary snapshots) over a simulated link with latency, jitter and
 * datagram loss, which can also be cut. Portable: no Node APIs.
 */
import { TICK_HZ } from "../../networking/src/sim.ts";
import { RealmHost, type HostConn, type HostOptions } from "./host.ts";
import type { SocketLike } from "../../networking/src/client.ts";

export interface LinkSettings {
  latencyMs: number;
  jitterMs: number;
  /** Probability that a message is lost (datagram model: later messages can overtake). */
  loss: number;
}

class LocalSocket implements SocketLike {
  binaryType = "arraybuffer";
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  conn: HostConn | null = null;
  private realm: LocalRealm;

  constructor(realm: LocalRealm) {
    this.realm = realm;
  }

  send(data: string): void {
    if (this.readyState !== 1) return;
    this.realm.carry(() => {
      if (this.readyState === 1 && this.conn) this.realm.host.message(this.conn, data, data.length, this.realm.wall());
    });
  }

  close(): void {
    this.realm.cut(this);
  }

  /** Server side delivers to the client through the link. */
  deliver(data: string | Uint8Array): void {
    this.realm.carry(() => {
      if (this.readyState === 1) this.onmessage?.({ data });
    });
  }
}

export class LocalRealm {
  readonly host: RealmHost;
  link: LinkSettings = { latencyMs: 0, jitterMs: 0, loss: 0 };
  private sockets = new Set<LocalSocket>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = Infinity;
  private running = false;
  private nextTick = 0;
  /** Messages in flight, delivered when due (by pump() or the fallback timer). */
  private queue: { at: number; n: number; fn: () => void }[] = [];
  private sent = 0;
  private random: () => number;
  readonly counters = { carried: 0, dropped: 0, cuts: 0, ticks: 0, tickMs: 0, lateTicks: 0, skippedTicks: 0 };
  /** Most ticks run in one pump when the page fell behind; beyond that, time is skipped (and counted). */
  maxCatchUp = 4;
  /**
   * The link's and the tick's clock (ms), and the wall clock the host stamps messages with.
   * Real time by default; a test injects its own so the result does not depend on the
   * machine's speed (spec section 25.3). The cost of a tick is always measured in real time.
   */
  clock: () => number = () => performance.now();
  wall: () => number = () => Date.now();

  constructor(o: HostOptions, seed = 1) {
    this.host = new RealmHost(o);
    let s = seed >>> 0 || 1;
    this.random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  get realm(): RealmHost["realm"] {
    return this.host.realm;
  }

  /**
   * Start ticking at 20 Hz. A page that renders should also call pump() once a frame: timers
   * in a busy or throttled page fire late or rarely, and the realm must not fall behind its
   * clients (it applies at most one input per player per tick).
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.nextTick = this.clock() + 1000 / TICK_HZ;
    this.schedule();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.timerAt = Infinity;
  }

  /** Deliver every message that is due and run every tick that is due. Returns the ticks run. */
  pump(now = this.clock()): number {
    const period = 1000 / TICK_HZ;
    let ticks = 0;
    for (;;) {
      this.deliver(now);
      if (!this.running || this.nextTick > now) break;
      if (ticks >= this.maxCatchUp) {
        // Too far behind: skip ahead rather than run a burst of ticks.
        const skipped = Math.floor((now - this.nextTick) / period) + 1;
        this.counters.skippedTicks += skipped;
        this.nextTick += skipped * period;
        break;
      }
      if (now - this.nextTick > period) this.counters.lateTicks++;
      const t0 = performance.now();
      this.host.tick(this.wall());
      this.counters.ticks++;
      this.counters.tickMs += performance.now() - t0;
      this.nextTick += period;
      ticks++;
    }
    this.deliver(now);
    this.schedule();
    return ticks;
  }

  private deliver(now: number): void {
    // In due order; a message sent while delivering waits for its own time.
    for (;;) {
      let best = -1;
      for (let i = 0; i < this.queue.length; i++) {
        const q = this.queue[i]!;
        if (q.at <= now && (best < 0 || q.at < this.queue[best]!.at || (q.at === this.queue[best]!.at && q.n < this.queue[best]!.n))) best = i;
      }
      if (best < 0) return;
      const [q] = this.queue.splice(best, 1);
      q!.fn();
    }
  }

  private schedule(): void {
    let at = this.running ? this.nextTick : Infinity;
    for (const q of this.queue) if (q.at < at) at = q.at;
    if (at === Infinity || (this.timer && at >= this.timerAt)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerAt = Infinity;
      this.pump();
    }, Math.max(0, at - this.clock()));
  }

  /** A socket for RealmClient's `socket` option. */
  socket = (_url: string): SocketLike => {
    const s = new LocalSocket(this);
    this.sockets.add(s);
    this.later(this.link.latencyMs, () => {
      if (s.readyState !== 0) return;
      s.readyState = 1;
      s.conn = this.host.open(
        {
          sendText: (t) => s.deliver(t),
          sendBinary: (b) => s.deliver(b),
          close: () => this.cut(s),
        },
        this.wall(),
      );
      s.onopen?.({});
    });
    return s;
  };

  /** Send something across the link: delayed, jittered, maybe lost. */
  carry(fn: () => void): void {
    if (this.link.loss > 0 && this.random() < this.link.loss) {
      this.counters.dropped++;
      return;
    }
    this.counters.carried++;
    this.later(this.link.latencyMs + this.random() * this.link.jitterMs, fn);
  }

  private later(delayMs: number, fn: () => void): void {
    this.queue.push({ at: this.clock() + delayMs, n: this.sent++, fn });
    this.schedule();
  }

  /** Drop one connection, or all of them, abruptly (as if the network went away). */
  cut(only?: LocalSocket): void {
    for (const s of [...this.sockets]) {
      if (only && s !== only) continue;
      this.sockets.delete(s);
      if (s.readyState > 1) continue;
      s.readyState = 3;
      this.counters.cuts++;
      if (s.conn) this.host.closed(s.conn, this.wall());
      this.later(0, () => s.onclose?.({}));
    }
  }

  get connections(): number {
    return this.sockets.size;
  }
}
