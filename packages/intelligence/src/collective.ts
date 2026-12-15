export interface CollectivePolicy {
  version: string;
  strategyId: string;
  seal: string;
}

function seal(version: string, strategyId: string): string {
  const body = `${version}|${strategyId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function signPolicy(version: string, strategyId: string): CollectivePolicy {
  return { version, strategyId, seal: seal(version, strategyId) };
}

/**
 * The seal here is an FNV-1a checksum. It catches a corrupted policy, not a forged one,
 * because anyone can recompute it. Use signPolicySecure / acceptPolicySecure in signing.ts
 * (Ed25519) for anything distributed to players.
 *
 * Opt-in only. A missing consent flag or a bad seal refuses the policy.
 * This function never contacts a network. The engine keeps running either way.
 */
export function acceptPolicy(
  policy: CollectivePolicy,
  consent: boolean,
): { applied: boolean; strategyId: string | null; reason: string } {
  if (!consent) {
    return { applied: false, strategyId: null, reason: "Collective learning is off. Local play continues." };
  }
  if (policy.seal !== seal(policy.version, policy.strategyId)) {
    return { applied: false, strategyId: null, reason: "Policy seal does not match." };
  }
  return { applied: true, strategyId: policy.strategyId, reason: `Applied signed policy ${policy.version}.` };
}
