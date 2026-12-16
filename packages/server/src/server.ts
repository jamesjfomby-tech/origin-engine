/**
 * WebSocket transport for the realm (slice 20). Runs the fixed 20 Hz tick, routes
 * messages to the realm, and serves health and metrics over HTTP on the same port.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { TICK_HZ } from "../../networking/src/sim.ts";
import { decodeInput, type ClientMessage } from "../../networking/src/protocol.ts";
import { Realm, type RealmOptions } from "./realm.ts";

export interface ServerOptions extends RealmOptions {
  port?: number;
  host?: string;
  /** Largest message accepted from a client, in bytes. */
  maxPayload?: number;
  /** Messages per second a client may send before it is disconnected. */
  maxMessageRate?: number;
}

interface Conn {
  ws: WebSocket;
  id: number;
  session: number;
  msgs: number;
  windowAt: number;
  bytesIn: number;
}

const quantile = (s: number[], q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : 0);

export class RealmServer {
  readonly realm: Realm;
  readonly options: ServerOptions;
  private http: Server;
  private wss: WebSocketServer;
  private conns = new Set<Conn>();
  private bySession = new Map<number, Conn>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAt = Date.now();
  port = 0;
  readonly counters = { connections: 0, closed: 0, kicked: 0, malformed: 0, bytesIn: 0, bytesOut: 0, lateTicks: 0, peakConnected: 0 };

  constructor(o: ServerOptions) {
    this.options = o;
    this.realm = new Realm(o);
    this.http = createServer((req, res) => this.httpRequest(req, res));
    this.wss = new WebSocketServer({ server: this.http, maxPayload: o.maxPayload ?? 16 * 1024, perMessageDeflate: false });
    this.wss.on("connection", (ws) => this.connection(ws));
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(this.options.port ?? 0, this.options.host ?? "127.0.0.1", () => resolve());
    });
    this.port = (this.http.address() as { port: number }).port;
    this.startTicking();
    return this.port;
  }

  private startTicking(): void {
    const period = 1000 / TICK_HZ;
    let next = performance.now() + period;
    // A drift-free schedule: each tick is due at a fixed time; a late tick is counted.
    const loop = () => {
      const now = performance.now();
      if (now - next > period) this.counters.lateTicks++;
      this.tickOnce(Date.now());
      next += period;
      if (next < performance.now() - period * 4) next = performance.now() + period;
      this.timer = setTimeout(loop, Math.max(0, next - performance.now())) as unknown as ReturnType<typeof setInterval>;
    };
    this.timer = setTimeout(loop, period) as unknown as ReturnType<typeof setInterval>;
  }

  tickOnce(now: number): void {
    const out = this.realm.step(now);
    for (const [session, o] of out) {
      const c = this.bySession.get(session);
      if (!c || c.ws.readyState !== 1) continue;
      for (const m of o.json) this.sendJson(c, m);
      if (o.snapshot) {
        c.ws.send(o.snapshot, { binary: true });
        this.counters.bytesOut += o.snapshot.byteLength;
      }
    }
    const connected = this.realm.counts.connected;
    if (connected > this.counters.peakConnected) this.counters.peakConnected = connected;
  }

  private sendJson(c: Conn, m: unknown): void {
    const s = JSON.stringify(m);
    c.ws.send(s);
    this.counters.bytesOut += s.length;
  }

  private connection(ws: WebSocket): void {
    const c: Conn = { ws, id: -1, session: -1, msgs: 0, windowAt: Date.now(), bytesIn: 0 };
    this.conns.add(c);
    this.counters.connections++;
    ws.on("message", (data, isBinary) => this.message(c, data as Buffer, isBinary));
    ws.on("close", () => this.closed(c));
    ws.on("error", () => this.closed(c));
  }

  private closed(c: Conn): void {
    if (!this.conns.delete(c)) return;
    this.counters.closed++;
    if (c.session >= 0) {
      this.bySession.delete(c.session);
      this.realm.disconnect(c.id, c.session, Date.now());
    }
  }

  private kick(c: Conn, reason: string): void {
    this.counters.kicked++;
    try {
      this.sendJson(c, { t: "refuse", reason });
      c.ws.close(1008, reason.slice(0, 100));
    } catch {
      /* closing */
    }
  }

  private message(c: Conn, data: Buffer, isBinary: boolean): void {
    const now = Date.now();
    c.bytesIn += data.length;
    this.counters.bytesIn += data.length;
    if (now - c.windowAt > 1000) {
      c.windowAt = now;
      c.msgs = 0;
    }
    if (++c.msgs > (this.options.maxMessageRate ?? 120)) return this.kick(c, "too many messages");
    if (isBinary) return void this.counters.malformed++;
    let m: ClientMessage;
    try {
      m = JSON.parse(data.toString("utf8"));
    } catch {
      this.counters.malformed++;
      return;
    }
    if (!m || typeof m !== "object") return void this.counters.malformed++;
    if (m.t === "hello") {
      const j = this.realm.join(m, now);
      if ("refuse" in j) return this.kick(c, j.refuse);
      // A newer connection for the same player replaces the old one.
      for (const other of this.conns) if (other !== c && other.id === j.id) {
        other.session = -1;
        try { other.ws.close(4000, "replaced"); } catch { /* closing */ }
      }
      if (c.session >= 0) this.bySession.delete(c.session);
      c.id = j.id;
      c.session = j.session;
      this.bySession.set(j.session, c);
      this.sendJson(c, j.welcome);
      return;
    }
    if (c.session < 0 || !this.realm.isCurrent(c.id, c.session)) return;
    switch (m.t) {
      case "in": {
        if (!Array.isArray(m.i) || m.i.length > 8) return void this.counters.malformed++;
        const inputs = m.i.map(decodeInput).filter((i): i is NonNullable<typeof i> => i !== null);
        this.realm.inputs(c.id, c.session, inputs, Number(m.ack) || 0, Number(m.ping) || 0, now);
        return;
      }
      case "ack":
        return this.realm.ack(c.id, c.session, Number(m.ack) || 0);
      case "rel":
        if (typeof m.r !== "number" || !m.m || m.m.k !== "edit") return void this.counters.malformed++;
        return this.realm.reliable(c.id, c.session, m.r, m.m, now);
      case "bye":
        c.ws.close(1000, "bye");
        return;
      default:
        this.counters.malformed++;
    }
  }

  metrics() {
    const t = [...this.realm.stats.tickMs].sort((a, b) => a - b);
    const commit = [...this.realm.stats.commitMs].sort((a, b) => a - b);
    const inputLat = [...this.realm.stats.inputServerMs].sort((a, b) => a - b);
    const editLat = [...this.realm.stats.editServerMs].sort((a, b) => a - b);
    const dist = (v: number[]) => ({ n: v.length, p50: quantile(v, 0.5), p95: quantile(v, 0.95), p99: quantile(v, 0.99), max: v[v.length - 1] ?? 0 });
    const mem = process.memoryUsage();
    return {
      uptimeS: Math.round((Date.now() - this.startedAt) / 1000),
      tick: this.realm.tick,
      epoch: this.realm.epoch,
      counts: this.realm.counts,
      visible: this.realm.visibleStats(),
      tickMs: { n: t.length, p50: quantile(t, 0.5), p95: quantile(t, 0.95), p99: quantile(t, 0.99), max: t[t.length - 1] ?? 0 },
      commitMs: { n: commit.length, p50: quantile(commit, 0.5), p99: quantile(commit, 0.99), max: commit[commit.length - 1] ?? 0 },
      inputToSnapshotServerMs: dist(inputLat),
      editCommitServerMs: dist(editLat),
      counters: { ...this.counters },
      realm: {
        snapshotsSent: this.realm.stats.snapshotsSent,
        inputsApplied: this.realm.stats.inputsApplied,
        inputsDropped: this.realm.stats.inputsDropped,
        editsCommitted: this.realm.stats.editsCommitted,
        editsRejected: this.realm.stats.editsRejected,
        reconnects: this.realm.stats.reconnects,
        resumedAfterRestart: this.realm.stats.resumedAfterRestart,
      },
      store: this.realm.store.stats,
      memoryMB: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
      cpu: process.cpuUsage(),
    };
  }

  /** Clear timing samples (between load-test phases). */
  resetStats(): void {
    this.realm.stats.tickMs.length = 0;
    this.realm.stats.commitMs.length = 0;
    this.realm.stats.inputServerMs.length = 0;
    this.realm.stats.editServerMs.length = 0;
    this.counters.lateTicks = 0;
  }

  private httpRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? "/";
    if (url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, tick: this.realm.tick, epoch: this.realm.epoch }));
    } else if (url === "/metrics") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(this.metrics()));
    } else if (url === "/metrics/reset" && req.method === "POST") {
      this.resetStats();
      res.writeHead(204).end();
    } else res.writeHead(404).end();
  }

  /** Graceful stop: everything flushed and fsynced. */
  async close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer as unknown as number);
    this.timer = null;
    for (const c of this.conns) try { c.ws.close(1001, "server stopping"); } catch { /* closing */ }
    this.realm.close();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }

  /** Crash-like stop for failure tests: sockets cut, nothing flushed beyond what was committed. */
  async kill(): Promise<void> {
    if (this.timer) clearTimeout(this.timer as unknown as number);
    this.timer = null;
    for (const c of this.conns) c.ws.terminate();
    this.http.closeAllConnections?.();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }
}
