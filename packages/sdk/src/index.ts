import type { EngineConfig } from "../../core/src/types.ts";

export interface Plugin {
  id: string;
  strategies: string[];
}

export function definePlugin(plugin: Plugin): Plugin {
  if (!plugin.id || plugin.strategies.length === 0) throw new Error("A plugin needs an id and at least one strategy.");
  return plugin;
}

export function validateConfig(config: Partial<EngineConfig>): string[] {
  const errors: string[] = [];
  if (!(typeof config.targetFPS === "number" && config.targetFPS >= 30 && config.targetFPS <= 120)) {
    errors.push("targetFPS must be between 30 and 120.");
  }
  if (config.optimization !== "off" && config.optimization !== "static" && config.optimization !== "adaptive") {
    errors.push("optimization must be off, static, or adaptive.");
  }
  if (config.visualIntegrity !== "strict" && config.visualIntegrity !== "balanced") {
    errors.push("visualIntegrity must be strict or balanced.");
  }
  if (typeof config.localLearning !== "boolean" || typeof config.collectiveLearning !== "boolean") {
    errors.push("learning flags must be booleans.");
  }
  return errors;
}

export interface GameRecord {
  content: string[];
  progression: Record<string, number>;
}

/** A renderer swap may not drop content or committed progression. */
export function preserveGameplay(before: GameRecord, after: GameRecord): { ok: boolean; missing: string[] } {
  const missing = before.content.filter((id) => !after.content.includes(id));
  for (const [key, value] of Object.entries(before.progression)) {
    if ((after.progression[key] ?? -1) < value) missing.push(key);
  }
  return { ok: missing.length === 0, missing };
}

const SECRET = /AKIA[0-9A-Z]{16}|-----BEGIN PRIVATE KEY-----/;

export function findSecrets(text: string): string[] {
  const found = text.match(SECRET);
  return found ? [found[0]!] : [];
}

export function licenseAllowed(name: string, allow: ReadonlySet<string>): boolean {
  return allow.has(name);
}

export function telemetryPayload(consent: boolean, pose: { x: number; z: number }): { x: number; z: number } | null {
  if (!consent) return null;
  return { x: pose.x, z: pose.z };
}

export interface QualificationReport {
  version: string;
  hardwareClass: string;
  seed: number;
  settings: string;
  meanMs: number;
  procedure: string[];
}

export function qualificationReport(input: {
  version: string;
  hardwareClass: string;
  seed: number;
  settings: string;
  frames: readonly number[];
}): QualificationReport {
  const meanMs = input.frames.reduce((sum, frame) => sum + frame, 0) / Math.max(1, input.frames.length);
  return {
    version: input.version,
    hardwareClass: input.hardwareClass,
    seed: input.seed,
    settings: input.settings,
    meanMs,
    procedure: [
      "Record the engine version, hardware class, seed, and settings.",
      "Run the fixed route for the recorded frame count.",
      "Publish mean frame time with the procedure. Do not drop terrain coverage.",
    ],
  };
}
