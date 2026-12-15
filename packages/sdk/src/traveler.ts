/** Mounted traveler. Chase-cam basis: yaw 0 faces −Z, A increases yaw (nose left). */

export interface Traveler {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  vx: number;
  vz: number;
}

export function createTraveler(): Traveler & {
  keys: Set<string>;
  setKeys(codes: string[]): void;
  setSteer(steer: number | null): void;
  step(dt: number): void;
} {
  const state = {
    x: 0,
    z: 40,
    yaw: 0,
    speed: 0,
    vx: 0,
    vz: 0,
    keys: new Set<string>(),
    steerOverride: null as number | null,
    setKeys(codes: string[]) {
      this.keys = new Set(codes);
    },
    setSteer(steer: number | null) {
      this.steerOverride = steer;
    },
    step(dt: number) {
      const throttle = (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0);
      const target = throttle * 16;
      const accel = throttle === 0 ? 10 : 22;
      if (this.speed < target) this.speed = Math.min(target, this.speed + accel * dt);
      else this.speed = Math.max(target, this.speed - accel * dt);
      let steer = this.steerOverride ?? 0;
      if (this.steerOverride === null) {
        if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) steer += 1;
        if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) steer -= 1;
      }
      const speedFactor = Math.min(1, Math.abs(this.speed) / 6);
      const reverse = this.speed >= 0 ? 1 : -1;
      this.yaw += steer * 2.4 * Math.max(0.35, speedFactor) * reverse * dt;
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      this.x += fx * this.speed * dt;
      this.z += fz * this.speed * dt;
      this.vx = fx * this.speed;
      this.vz = fz * this.speed;
    },
  };
  return state;
}
