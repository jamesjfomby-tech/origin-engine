/**
 * Real signatures for collective policies and hardware profiles.
 *
 * The FNV "seal" in collective.ts and profile.ts is a checksum: it catches a corrupted
 * file, but anyone can recompute it. These functions use Ed25519 through WebCrypto, which
 * Node 22 and current browsers both expose, so a policy or profile can only be produced by
 * whoever holds the private key. Nothing here touches the network.
 */
import { platform } from "../../core/src/platform.ts";
import type { LearningSample } from "./index.ts";

/** WebCrypto from the configured platform (spec section 25.1: no host globals in this ring). */
function subtle(): SubtleCrypto {
  const s = platform().subtle;
  if (!s) throw new Error("WebCrypto is not configured: configurePlatform({ subtle }) (browserPlatform() and nodePlatform() both supply it).");
  return s;
}
const enc = new TextEncoder();

export interface SigningKeys {
  publicKey: string;
  privateKey: CryptoKey;
}

export interface SignedPolicy {
  version: string;
  strategyId: string;
  signature: string;
}

export interface SignedProfile {
  hardwareClass: string;
  records: LearningSample[];
  signature: string;
}

function toB64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (const byte of view) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromB64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function generateSigningKeys(): Promise<SigningKeys> {
  const pair = (await subtle().generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = await subtle().exportKey("raw", pair.publicKey);
  return { publicKey: toB64(raw), privateKey: pair.privateKey };
}

async function sign(body: string, key: CryptoKey): Promise<string> {
  return toB64(await subtle().sign({ name: "Ed25519" }, key, enc.encode(body)));
}

async function verify(body: string, signature: string, publicKey: string): Promise<boolean> {
  try {
    const key = await subtle().importKey("raw", fromB64(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await subtle().verify({ name: "Ed25519" }, key, fromB64(signature), enc.encode(body));
  } catch {
    return false;
  }
}

/** Sign any text with a device or publisher key (Ed25519). Returns base64. */
export async function signText(body: string, key: CryptoKey): Promise<string> {
  return sign(body, key);
}

/** Verify a signature from signText. Never throws. */
export async function verifyText(body: string, signature: string, publicKey: string): Promise<boolean> {
  return verify(body, signature, publicKey);
}

const policyBody = (version: string, strategyId: string) => `policy|${version}|${strategyId}`;
const profileBody = (hardwareClass: string, records: readonly LearningSample[]) =>
  `profile|${hardwareClass}|${records
    .map((r) => `${r.workload}:${r.strategyId}:${r.frameMs}:${r.qualityOk}`)
    .join("|")}`;

export async function signPolicySecure(version: string, strategyId: string, key: CryptoKey): Promise<SignedPolicy> {
  return { version, strategyId, signature: await sign(policyBody(version, strategyId), key) };
}

/** Opt-in only. No consent, or a signature that does not verify against the trusted key, refuses the policy. */
export async function acceptPolicySecure(
  policy: SignedPolicy,
  trustedKey: string,
  consent: boolean,
): Promise<{ applied: boolean; strategyId: string | null; reason: string }> {
  if (!consent) return { applied: false, strategyId: null, reason: "Collective learning is off. Local play continues." };
  if (!(await verify(policyBody(policy.version, policy.strategyId), policy.signature, trustedKey))) {
    return { applied: false, strategyId: null, reason: "Policy signature does not verify." };
  }
  return { applied: true, strategyId: policy.strategyId, reason: `Applied signed policy ${policy.version}.` };
}

export async function signProfile(
  hardwareClass: string,
  records: readonly LearningSample[],
  key: CryptoKey,
): Promise<SignedProfile> {
  const copy = records.map((r) => ({ ...r }));
  return { hardwareClass, records: copy, signature: await sign(profileBody(hardwareClass, copy), key) };
}

export async function verifyProfile(
  profile: SignedProfile,
  trustedKey: string,
  hardwareClass: string,
): Promise<{ ok: boolean; reason: string }> {
  if (profile.hardwareClass !== hardwareClass) {
    return { ok: false, reason: `Profile is for ${profile.hardwareClass}, this device is ${hardwareClass}.` };
  }
  if (!(await verify(profileBody(profile.hardwareClass, profile.records), profile.signature, trustedKey))) {
    return { ok: false, reason: "Profile signature does not verify." };
  }
  return { ok: true, reason: `Verified ${profile.records.length} records for ${hardwareClass}.` };
}
