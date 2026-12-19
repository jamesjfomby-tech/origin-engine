/**
 * Transport-independent realm host (slice 20): connections, message validation and rate
 * limits, routing to the realm, and sending each tick's output. The WebSocket server
 * (server.ts) and the in-page link (local.ts) both use it, so a browser page runs exactly
 * the code a real server runs. Portable: no Node APIs.
 */
import { decodeInput, type ClientMessage } from "../../networking/src/protocol.ts";
import { Realm, type RealmOptions } from "./realm.ts";

/** One client connection, whatever carries it. */
export interface HostSocket {
  sendText(text: string): void;
  sendBinary(data: Uint8Array): void;
  close(code: number, reason: string): void;
}

export interface HostOptions extends RealmOptions {
  /** Messages per second a client may send before it is disconnected. */
  maxMessageRate?: number;
}

export interface HostConn {
  socket: HostSocket;
  id: number;
  session: number;
  msgs: number;
  windowAt: number;
}

export class RealmHost {
  readonly realm: Realm;
  readonly options: HostOptions;
  private conns = new Set<HostConn>();
  private bySession = new Map<number, HostConn>();
  readonly counters = { connections: 0, closed: 0, kicked: 0, malformed: 0, bytesIn: 0, bytesOut: 0, lateTicks: 0, peakConnected: 0 };

  constructor(o: HostOptions) {
    this.options = o;
    this.realm = new Realm(o);
  }

  open(socket: HostSocket, now: number): HostConn {
    const c: HostConn = { socket, id: -1, session: -1, msgs: 0, windowAt: now };
    this.conns.add(c);
    this.counters.connections++;
    return c;
  }

  closed(c: HostConn, now: number): void {
    if (!this.conns.delete(c)) return;
    this.counters.closed++;
    if (c.session >= 0) {
      this.bySession.delete(c.session);
      this.realm.disconnect(c.id, c.session, now);
    }
  }

  private sendJson(c: HostConn, m: unknown): void {
    const s = JSON.stringify(m);
    c.socket.sendText(s);
    this.counters.bytesOut += s.length;
  }

  private kick(c: HostConn, reason: string): void {
    this.counters.kicked++;
    try {
      this.sendJson(c, { t: "refuse", reason });
      c.socket.close(1008, reason.slice(0, 100));
    } catch {
      /* closing */
    }
  }

  /** A text message from a client. Binary messages from clients are not part of the protocol. */
  message(c: HostConn, text: string | null, bytes: number, now: number): void {
    this.counters.bytesIn += bytes;
    if (now - c.windowAt > 1000) {
      c.windowAt = now;
      c.msgs = 0;
    }
    if (++c.msgs > (this.options.maxMessageRate ?? 120)) return this.kick(c, "too many messages");
    if (text === null) return void this.counters.malformed++;
    let m: ClientMessage;
    try {
      m = JSON.parse(text);
    } catch {
      this.counters.malformed++;
      return;
    }
    if (!m || typeof m !== "object") return void this.counters.malformed++;
    if (m.t === "hello") {
      const j = this.realm.join(m, now);
      if ("refuse" in j) return this.kick(c, j.refuse);
      // A newer connection for the same player replaces the old one.
      for (const other of this.conns)
        if (other !== c && other.id === j.id) {
          other.session = -1;
          try {
            other.socket.close(4000, "replaced");
          } catch {
            /* closing */
          }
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
        const held = Array.isArray(m.sn) && m.sn.length === 2 && m.sn.every(Number.isInteger) ? m.sn : undefined;
        this.realm.inputs(c.id, c.session, inputs, Number(m.ack) || 0, Number(m.ping) || 0, now, held);
        return;
      }
      case "ack":
        return this.realm.ack(c.id, c.session, Number(m.ack) || 0);
      case "rel":
        if (typeof m.r !== "number" || !m.m || m.m.k !== "edit") return void this.counters.malformed++;
        return this.realm.reliable(c.id, c.session, m.r, m.m, now);
      case "bye":
        c.socket.close(1000, "bye");
        return;
      default:
        this.counters.malformed++;
    }
  }

  /** Run one realm tick and send its output. */
  tick(now: number): void {
    const out = this.realm.step(now);
    for (const [session, o] of out) {
      const c = this.bySession.get(session);
      if (!c) continue;
      for (const m of o.json) this.sendJson(c, m);
      if (o.snapshot) {
        c.socket.sendBinary(o.snapshot);
        this.counters.bytesOut += o.snapshot.byteLength;
      }
    }
    const connected = this.realm.counts.connected;
    if (connected > this.counters.peakConnected) this.counters.peakConnected = connected;
  }

  /** Close every connection (shutdown). `abrupt`: no close handshake, as if the network dropped. */
  closeAll(code: number, reason: string): void {
    for (const c of this.conns)
      try {
        c.socket.close(code, reason);
      } catch {
        /* closing */
      }
  }
}
