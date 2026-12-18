/**
 * The browser platform (ring 3, spec section 25.1): the one place the engine's inner rings
 * reach browser APIs. The browser kit installs it when it loads; works in a window and in a
 * worker (where frames, audio, the document and gamepads are simply absent).
 */
import type { Platform } from "../../core/src/platform.ts";
import { openBlobs } from "./blobs.ts";

export function browserPlatform(g: any = globalThis): Platform {
  const nav = g.navigator;
  const doc = g.document;
  const AudioCtor = g.AudioContext ?? g.webkitAudioContext;
  const p: Platform = { name: "browser" };
  if (typeof g.requestAnimationFrame === "function") {
    p.requestFrame = (cb) => g.requestAnimationFrame(cb);
    p.cancelFrame = (h) => g.cancelAnimationFrame?.(h);
  }
  if (typeof g.fetch === "function") p.fetch = (url) => g.fetch(url);
  if (g.crypto?.subtle) p.subtle = g.crypto.subtle;
  if (AudioCtor) p.audioContext = () => {
    try {
      return new AudioCtor();
    } catch {
      return null;
    }
  };
  if (nav && typeof nav.getGamepads === "function") p.gamepads = () => nav.getGamepads();
  if (nav) p.navigator = nav;
  if (g.screen) p.screen = { width: g.screen.width, height: g.screen.height, dpr: g.devicePixelRatio ?? 1 };
  if (doc) {
    p.document = doc;
    p.isHidden = () => !!doc.hidden;
  }
  if (g.indexedDB) p.blobs = (name) => openBlobs(g.indexedDB, name);
  if (typeof g.WebSocket === "function") p.socket = (url) => new g.WebSocket(url);
  return p;
}
