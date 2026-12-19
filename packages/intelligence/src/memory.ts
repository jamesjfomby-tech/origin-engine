/**
 * LearnerMemory: the engine remembers, so learning never starts from the beginning.
 *
 * Saves an AdaptiveLearner's state per device class, signed with Ed25519, into any
 * key/value store (localStorage, IndexedDB wrapper, a file, a Map in tests). On the next
 * launch the learner warm-starts from it. A missing, corrupted, tampered or mismatched save
 * is refused with a reason and the learner simply starts fresh: memory can never break play.
 *
 * Zones: performance differs by place ("this city is heavy on this laptop"). Use
 * zoneWorkload(zone, workload) as the workload name so each zone is learned and remembered
 * separately within the same device profile.
 *
 * Privacy: device classes are coarse by design. Only performance models are stored.
 */
import { platform } from "../../core/src/platform.ts";
import type { AdaptiveLearner, AdaptiveState } from "./adaptive.ts";

export interface KeyValueStore {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem?(key: string): void | Promise<void>;
}

export interface SignedLearnerState {
  deviceClass: string;
  state: AdaptiveState;
  signature: string;
}

/** WebCrypto from the configured platform (spec section 25.1: no host globals in this ring). */
function subtle(): SubtleCrypto {
  const s = platform().subtle;
  if (!s) throw new Error("WebCrypto is not configured: configurePlatform({ subtle }) (browserPlatform() and nodePlatform() both supply it).");
  return s;
}
const enc = new TextEncoder();

function toB64(bytes: ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromB64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Stable JSON: object keys sorted, so the same state always signs the same way. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const body = (deviceClass: string, state: AdaptiveState) => `learner|${deviceClass}|${canonical(state)}`;

export function zoneWorkload(zone: string, workload: string): string {
  return `${zone}:${workload}`;
}

export async function signLearnerState(
  deviceClass: string,
  state: AdaptiveState,
  privateKey: CryptoKey,
): Promise<SignedLearnerState> {
  const signature = toB64(await subtle().sign({ name: "Ed25519" }, privateKey, enc.encode(body(deviceClass, state))));
  return { deviceClass, state, signature };
}

export async function verifyLearnerState(
  signed: SignedLearnerState,
  publicKey: string,
  deviceClass: string,
): Promise<{ ok: boolean; reason: string }> {
  if (!signed || typeof signed !== "object" || !signed.state || typeof signed.signature !== "string") {
    return { ok: false, reason: "Saved learning is malformed." };
  }
  if (signed.deviceClass !== deviceClass) {
    return { ok: false, reason: `Saved learning is for ${signed.deviceClass}, this device is ${deviceClass}.` };
  }
  try {
    const key = await subtle().importKey("raw", fromB64(publicKey), { name: "Ed25519" }, false, ["verify"]);
    const ok = await subtle().verify({ name: "Ed25519" }, key, fromB64(signed.signature), enc.encode(body(signed.deviceClass, signed.state)));
    return ok ? { ok: true, reason: "Signature verified." } : { ok: false, reason: "Saved learning signature does not verify." };
  } catch {
    return { ok: false, reason: "Saved learning signature does not verify." };
  }
}

export class LearnerMemory {
  private store: KeyValueStore;
  private keys: { publicKey: string; privateKey: CryptoKey };
  readonly prefix: string;

  /**
   * keys: the device's own signing key pair. In a browser, generate it once with
   * generateSigningKeys() and keep the private CryptoKey in IndexedDB (non-extractable).
   */
  constructor(store: KeyValueStore, keys: { publicKey: string; privateKey: CryptoKey }, prefix = "origin.learner") {
    this.store = store;
    this.keys = keys;
    this.prefix = prefix;
  }

  private slot(deviceClass: string): string {
    return `${this.prefix}.${deviceClass}`;
  }

  async save(learner: AdaptiveLearner, deviceClass: string): Promise<{ saved: boolean; bytes: number }> {
    const signed = await signLearnerState(deviceClass, learner.snapshot(), this.keys.privateKey);
    const text = JSON.stringify(signed);
    await this.store.setItem(this.slot(deviceClass), text);
    return { saved: true, bytes: text.length };
  }

  /** Warm-start the learner from memory. Never throws; a bad save leaves the learner fresh. */
  async load(learner: AdaptiveLearner, deviceClass: string): Promise<{ applied: boolean; reason: string; models: number }> {
    let text: string | null;
    try {
      text = await this.store.getItem(this.slot(deviceClass));
    } catch {
      return { applied: false, reason: "Memory store is unavailable. Starting fresh.", models: 0 };
    }
    if (!text) return { applied: false, reason: "Nothing learned on this device yet. Starting fresh.", models: 0 };
    let signed: SignedLearnerState;
    try {
      signed = JSON.parse(text);
    } catch {
      return { applied: false, reason: "Saved learning is corrupted. Starting fresh.", models: 0 };
    }
    const check = await verifyLearnerState(signed, this.keys.publicKey, deviceClass);
    if (!check.ok) return { applied: false, reason: `${check.reason} Starting fresh.`, models: 0 };
    return learner.restore(signed.state);
  }

  async forget(deviceClass: string): Promise<void> {
    if (this.store.removeItem) await this.store.removeItem(this.slot(deviceClass));
    else await this.store.setItem(this.slot(deviceClass), "");
  }
}
