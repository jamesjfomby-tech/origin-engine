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
      if (this.readyState === 1 && this.conn) this.realm.host.message(this.conn, data, data.length, Date.now());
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
  private random: () => number;
  readonly counters = { carried: 0, dropped: 0, cuts: 0, ticks: 0, tickMs: 0 };

  constructor(o: HostOptions, seed = 1) {
    this.host = new RealmHost(o);
    let s = seed >>> 0 || 1;
    this.random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  get realm(): RealmHost["realm"] {
    return this.host.realm;
  }

  /** Start ticking at 20 Hz. */
  start(): void {
    if (this.timer) return;
    const period = 1000 / TICK_HZ;
    let next = performance.now() + period;
    const loop = () => {
      const t0 = performance.now();
      this.host.tick(Date.now());
      this.counters.ticks++;
      this.counters.tickMs += performance.now() - t0;
      next += period;
      if (next < performance.now() - period * 4) next = performance.now() + period;
      this.timer = setTimeout(loop, Math.max(0, next - performance.now()));
    };
    this.timer = setTimeout(loop, period);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A socket for RealmClient's `socket` option. */
  socket = (_url: string): SocketLike => {
    const s = new LocalSocket(this);
    this.sockets.add(s);
    setTimeout(() => {
      if (s.readyState !== 0) return;
      s.readyState = 1;
      s.conn = this.host.open(
        {
          sendText: (t) => s.deliver(t),
          sendBinary: (b) => s.deliver(b),
          close: () => this.cut(s),
        },
        Date.now(),
      );
      s.onopen?.({});
    }, this.link.latencyMs);
    return s;
  };

  /** Send something across the link: delayed, jittered, maybe lost. */
  carry(fn: () => void): void {
    if (this.link.loss > 0 && this.random() < this.link.loss) {
      this.counters.dropped++;
      return;
    }
    this.counters.carried++;
    const delay = this.link.latencyMs + this.random() * this.link.jitterMs;
    if (delay <= 0) queueMicrotask(fn);
    else setTimeout(fn, delay);
  }

  /** Drop one connection, or all of them, abruptly (as if the network went away). */
  cut(only?: LocalSocket): void {
    for (const s of [...this.sockets]) {
      if (only && s !== only) continue;
      this.sockets.delete(s);
      if (s.readyState > 1) continue;
      s.readyState = 3;
      this.counters.cuts++;
      if (s.conn) this.host.closed(s.conn, Date.now());
      setTimeout(() => s.onclose?.({}), 0);
    }
  }

  get connections(): number {
    return this.sockets.size;
  }
}
