/** Owners for this repository. OrigOath source is not present, so it has no row. */
export const SERVICE_OWNERS: Record<string, string> = {
  observability: "instrumentation",
  recovery: "fault recovery",
  scheduler: "scheduling",
  strategies: "strategy registry",
  intelligence: "local learning",
  residency: "residency",
  terrain: "continuous terrain",
  materials: "materials",
  vegetation: "vegetation",
  streaming: "predictive streaming",
  world: "dungeon readiness",
  shaders: "shader preparation",
  effects: "combat effects",
  lighting: "lighting",
  animation: "animation",
  navigation: "navigation",
};

export function missingOwners(serviceIds: readonly string[]): string[] {
  return serviceIds.filter((id) => !SERVICE_OWNERS[id]);
}
