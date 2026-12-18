/**
 * The host platform as one port (spec section 25.1). Rings 0–2 (core, domain, application)
 * never touch browser, Node or three.js globals: what they need from the host they read
 * here. Ring 3 adapters build a Platform (packages/platform: browserPlatform(),
 * nodePlatform()), and the app installs one with configurePlatform() at start-up: the
 * browser kit does it when it loads, the Node server and the test runner when they start.
 *
 * Every member is optional. A missing member means the capability is absent, and each user
 * falls back exactly as it does when a device lacks it (no audio, no gamepads, step() instead
 * of a frame loop). Members are plain functions and objects: nothing on a hot path is wrapped.
 */

/** What a navigator tells about the device (any subset). */
export interface NavigatorSignals {
  hardwareConcurrency?: number;
  deviceMemory?: number;
  maxTouchPoints?: number;
  getBattery?: () => Promise<{ charging: boolean; level: number; chargingTime: number; dischargingTime: number }>;
}

/** A socket with the WebSocket shape the realm client uses. */
export interface PlatformSocket {
  readyState: number;
  binaryType?: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

/**
 * Storage on the device for data that can be made again (the world cache, slice 49). Every
 * call may reject; a reader treats that, and a missing key, as "make it again".
 */
export interface BlobStore {
  /** What is stored: size in bytes, and the visit it was last used in. */
  entries(): Promise<{ key: string; bytes: number; used: number }[]>;
  /** One answer per key, in order; null where nothing is stored. */
  get(keys: readonly string[]): Promise<(ArrayBuffer | null)[]>;
  put(items: readonly { key: string; data: ArrayBuffer; used: number }[]): Promise<void>;
  /** Records that these keys were used in this visit. */
  touch(items: readonly { key: string; bytes: number; used: number }[]): Promise<void>;
  remove(keys: readonly string[]): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

export interface Platform {
  /** Which adapter built this platform, for reports ("browser", "node", "test"). */
  name?: string;
  /** Calls `cb` before the next frame is drawn; returns a handle for cancelFrame. */
  requestFrame?: (cb: (time: number) => void) => number;
  cancelFrame?: (handle: number) => void;
  /** Fetches a URL (worlds, assets). */
  fetch?: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown>; text(): Promise<string> }>;
  /** WebCrypto: signing, sealing and hashing of saved learning. */
  subtle?: SubtleCrypto;
  /** A new audio context, or null when audio cannot start. */
  audioContext?: () => unknown | null;
  /** Connected gamepads (Gamepad API shape), sampled once a frame by input. */
  gamepads?: () => ArrayLike<unknown | null>;
  /** Device signals for the zero-settings class and the hardware profile. */
  navigator?: NavigatorSignals;
  screen?: { width: number; height: number; dpr: number };
  /** The document the UI layer draws into, when none is given. */
  document?: unknown;
  /** True while the page is hidden (input releases everything it held). */
  isHidden?: () => boolean;
  /** Opens on-device storage for rebuildable data. Rejects where the browser refuses it. */
  blobs?: (name: string) => Promise<BlobStore>;
  /** Opens a socket to a realm server. */
  socket?: (url: string) => PlatformSocket;
}

let current: Platform = {};

/** The platform installed by the app (empty until configurePlatform() is called). */
export function platform(): Platform {
  return current;
}

/** Install the host platform. Returns the previous one, so a test can restore it. */
export function configurePlatform(next: Platform): Platform {
  const previous = current;
  current = { ...next };
  return previous;
}
