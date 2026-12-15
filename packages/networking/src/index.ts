/** Authoritative snapshot + client prediction + reconciliation.
 * Pure and deterministic so latency tests do not need a socket. */

export interface NetSnapshot {
  tick: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
}

export interface PredictedState extends NetSnapshot {
  inputSeq: number;
}

export interface MoveInput {
  seq: number;
  tick: number;
  ax: number;
  az: number;
}

export function stepSim(state: NetSnapshot, input: MoveInput, dt: number): NetSnapshot {
  const vx = state.vx * 0.9 + input.ax * dt;
  const vz = state.vz * 0.9 + input.az * dt;
  return { tick: state.tick + 1, x: state.x + vx, z: state.z + vz, vx, vz };
}

export function reconcile(
  authority: NetSnapshot,
  pending: readonly MoveInput[],
  dt: number,
): PredictedState {
  let state = { ...authority };
  let seq = 0;
  for (const input of pending) {
    if (input.tick < authority.tick) continue;
    state = stepSim(state, input, dt);
    seq = input.seq;
  }
  return { ...state, inputSeq: seq };
}

export function interpolate(a: NetSnapshot, b: NetSnapshot, alpha: number): { x: number; z: number } {
  const t = Math.max(0, Math.min(1, alpha));
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}
