/**
 * A fault-injecting WebSocket proxy for failure tests (slice 20). Sits between clients and
 * the realm server and can drop, delay, jitter and reorder messages, add latency spikes,
 * stall the link, or cut every connection.
 *
 * Two loss models:
 *  - "datagram": a lost message is gone and later ones may overtake it (UDP, WebTransport
 *    datagrams). The protocol must survive this on its own.
 *  - "stream": nothing is lost, but a loss stalls the stream until it is retransmitted
 *    (TCP under loss, which is what WebSocket does on a bad link): latency, not loss.
 */
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

export interface LinkFaults {
  /** Probability that a message is lost (datagram) or stalls the stream (stream). */
  loss: number;
  /** Fixed one-way delay, ms. */
  latencyMs: number;
  /** Extra uniformly random delay 0..jitterMs, ms. */
  jitterMs: number;
  model: "datagram" | "stream";
  /** Stream model: how long a loss stalls the stream (TCP retransmission timeout). */
  rtoMs: number;
}

export const CLEAN: LinkFaults = { loss: 0, latencyMs: 0, jitterMs: 0, model: "datagram", rtoMs: 200 };

interface Pair {
  client: WebSocket;
  server: WebSocket;
  /** Stream model: the time before which nothing may be delivered, per direction. */
  holdUntil: { up: number; down: number };
  queue: { up: (() => void)[]; down: (() => void)[] };
}

export class FaultProxy {
  faults: LinkFaults = { ...CLEAN };
  /** Until this time every message gets spikeMs extra delay. */
  private spikeUntil = 0;
  private spikeMs = 0;
  private http: Server;
  private wss: WebSocketServer;
  private pairs = new Set<Pair>();
  private target: string;
  private random: () => number;
  port = 0;
  readonly counters = { forwarded: 0, dropped: 0, stalled: 0, cut: 0 };

  constructor(target: string, seed = 1) {
    this.target = target;
    let s = seed >>> 0 || 1;
    this.random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    this.http = createServer();
    this.wss = new WebSocketServer({ server: this.http, perMessageDeflate: false });
    this.wss.on("connection", (client) => this.connect(client));
  }

  async listen(): Promise<number> {
    await new Promise<void>((r) => this.http.listen(0, "127.0.0.1", () => r()));
    this.port = (this.http.address() as { port: number }).port;
    return this.port;
  }

  /** Point new connections at another server (after a restart on a new port). */
  retarget(url: string): void {
    this.target = url;
  }

  set(f: Partial<LinkFaults>): void {
    this.faults = { ...this.faults, ...f };
  }

  /** Every message sent in the next `forMs` is delayed by an extra `ms`. */
  spike(ms: number, forMs: number): void {
    this.spikeMs = ms;
    this.spikeUntil = Date.now() + forMs;
  }

  /** Cut every connection abruptly (as if the network dropped). */
  cutAll(): void {
    for (const p of this.pairs) {
      this.counters.cut++;
      p.client.terminate();
      p.server.terminate();
    }
    this.pairs.clear();
  }

  private connect(client: WebSocket): void {
    const server = new WebSocket(this.target, { perMessageDeflate: false });
    const pair: Pair = { client, server, holdUntil: { up: 0, down: 0 }, queue: { up: [], down: [] } };
    this.pairs.add(pair);
    const early: { data: Buffer; binary: boolean }[] = [];
    client.on("message", (data, binary) => {
      if (server.readyState === WebSocket.OPEN) this.forward(pair, "up", data as Buffer, binary);
      else early.push({ data: data as Buffer, binary });
    });
    server.on("open", () => {
      for (const m of early) this.forward(pair, "up", m.data, m.binary);
      early.length = 0;
    });
    server.on("message", (data, binary) => this.forward(pair, "down", data as Buffer, binary));
    const close = () => {
      this.pairs.delete(pair);
      if (client.readyState <= 1) client.terminate();
      if (server.readyState <= 1) server.terminate();
    };
    client.on("close", close);
    server.on("close", close);
    client.on("error", close);
    server.on("error", close);
  }

  private forward(p: Pair, dir: "up" | "down", data: Buffer, binary: boolean): void {
    const f = this.faults;
    const now = Date.now();
    const out = dir === "up" ? p.server : p.client;
    let delay = f.latencyMs + this.random() * f.jitterMs + (now < this.spikeUntil ? this.spikeMs : 0);
    const deliver = () => {
      if (out.readyState === WebSocket.OPEN) {
        out.send(data, { binary });
        this.counters.forwarded++;
      }
    };
    if (f.model === "datagram") {
      if (this.random() < f.loss) {
        this.counters.dropped++;
        return;
      }
      if (delay <= 0) deliver();
      else setTimeout(deliver, delay);
      return;
    }
    // Stream: in order; a loss holds this message and everything after it for an RTO.
    if (this.random() < f.loss) {
      this.counters.stalled++;
      p.holdUntil[dir] = Math.max(p.holdUntil[dir], now + delay) + f.rtoMs;
    }
    const at = Math.max(now + delay, p.holdUntil[dir]);
    p.holdUntil[dir] = at;
    setTimeout(deliver, at - now);
  }

  async close(): Promise<void> {
    this.cutAll();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }
}
