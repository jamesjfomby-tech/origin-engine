/**
 * WebSocket transport for the realm (slice 20). Runs the fixed 20 Hz tick, routes
 * messages to the realm, and serves health and metrics over HTTP on the same port.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { TICK_HZ } from "../../networking/src/sim.ts";
import { RealmHost, type HostConn, type HostOptions } from "./host.ts";
import type { Realm } from "./realm.ts";

export interface ServerOptions extends HostOptions {
  port?: number;
  host?: string;
  /** Largest message accepted from a client, in bytes. */
  maxPayload?: number;
}

const quantile = (s: number[], q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : 0);

export class RealmServer {
  readonly host: RealmHost;
  readonly realm: Realm;
  readonly options: ServerOptions;
  private http: Server;
  private wss: WebSocketServer;
  private sockets = new Set<WebSocket>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = Date.now();
  port = 0;

  constructor(o: ServerOptions) {
    this.options = o;
    this.host = new RealmHost(o);
    this.realm = this.host.realm;
    this.http = createServer((req, res) => this.httpRequest(req, res));
    this.wss = new WebSocketServer({ server: this.http, maxPayload: o.maxPayload ?? 16 * 1024, perMessageDeflate: false });
    this.wss.on("connection", (ws) => this.connection(ws));
  }

  get counters(): RealmHost["counters"] {
    return this.host.counters;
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
      if (now - next > period) this.host.counters.lateTicks++;
      this.host.tick(Date.now());
      next += period;
      if (next < performance.now() - period * 4) next = performance.now() + period;
      this.timer = setTimeout(loop, Math.max(0, next - performance.now()));
    };
    this.timer = setTimeout(loop, period);
  }

  private connection(ws: WebSocket): void {
    this.sockets.add(ws);
    const c: HostConn = this.host.open(
      {
        sendText: (t) => ws.readyState === 1 && ws.send(t),
        sendBinary: (b) => ws.readyState === 1 && ws.send(b, { binary: true }),
        close: (code, reason) => ws.close(code, reason),
      },
      Date.now(),
    );
    ws.on("message", (data, isBinary) => {
      const buf = data as Buffer;
      this.host.message(c, isBinary ? null : buf.toString("utf8"), buf.length, Date.now());
    });
    const closed = () => {
      this.sockets.delete(ws);
      this.host.closed(c, Date.now());
    };
    ws.on("close", closed);
    ws.on("error", closed);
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
    this.host.counters.lateTicks = 0;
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
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.host.closeAll(1001, "server stopping");
    this.realm.close();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }

  /** Crash-like stop for failure tests: sockets cut, nothing flushed beyond what was committed. */
  async kill(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const ws of this.sockets) ws.terminate();
    this.http.closeAllConnections?.();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }
}
