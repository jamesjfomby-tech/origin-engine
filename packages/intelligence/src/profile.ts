import { platform } from "../../core/src/platform.ts";
import type { LearningSample, LocalLearner } from "./index.ts";

export interface HardwareProfile {
  hardwareClass: string;
  records: LearningSample[];
  seal: string;
}

export function detectHardwareClass(): string {
  const nav = platform().navigator;
  if (!nav) return "desktop";
  if ((nav.maxTouchPoints ?? 0) > 0) return "mobile";
  if ((nav.hardwareConcurrency ?? 8) <= 4) return "mobile";
  return "desktop";
}

function sealOf(hardwareClass: string, records: readonly LearningSample[]): string {
  const body = `${hardwareClass}|${records
    .map((record) => `${record.workload}:${record.strategyId}:${record.frameMs}:${record.qualityOk}`)
    .join("|")}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function exportProfile(learner: LocalLearner, hardwareClass: string): HardwareProfile {
  const records = learner.history().map((record) => ({ ...record }));
  return { hardwareClass, records, seal: sealOf(hardwareClass, records) };
}

export function importProfile(
  learner: LocalLearner,
  profile: HardwareProfile,
  hardwareClass: string,
): { applied: boolean; reason: string } {
  if (profile.hardwareClass !== hardwareClass) {
    return { applied: false, reason: `Profile is for ${profile.hardwareClass}, this device is ${hardwareClass}.` };
  }
  if (profile.seal !== sealOf(profile.hardwareClass, profile.records)) {
    return { applied: false, reason: "Profile seal does not match its records." };
  }
  for (const record of profile.records) learner.observe(record);
  return { applied: true, reason: `Applied ${profile.records.length} records for ${hardwareClass}.` };
}
