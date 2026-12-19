/**
 * The Node platform (ring 3, spec section 25.1), for the realm server, tools and tests:
 * WebCrypto, fetch and WebSocket from Node 22, and a timer-driven frame loop at 60 Hz.
 * No audio, gamepads, screen or document.
 */
import type { Platform } from "../../core/src/platform.ts";

export function nodePlatform(g: any = globalThis): Platform {
  const p: Platform = { name: "node" };
  if (g.crypto?.subtle) p.subtle = g.crypto.subtle;
  if (typeof g.fetch === "function") p.fetch = (url) => g.fetch(url);
  if (typeof g.WebSocket === "function") p.socket = (url) => new g.WebSocket(url);
  p.requestFrame = (cb) => setTimeout(() => cb(performance.now()), 1000 / 60) as unknown as number;
  p.cancelFrame = (h) => clearTimeout(h as any);
  return p;
}
