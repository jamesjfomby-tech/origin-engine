import { EngineInitError, type EngineContext, type EngineService } from "./types.ts";

export function orderServices(services: readonly EngineService[]): EngineService[] {
  const byId = new Map<string, EngineService>();
  for (const service of services) {
    if (byId.has(service.id)) throw new Error(`Duplicate service id: ${service.id}`);
    byId.set(service.id, service);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: EngineService[] = [];

  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`Service dependency cycle involving ${id}`);
    const service = byId.get(id);
    if (!service) throw new Error(`Missing dependency: ${id}`);
    visiting.add(id);
    for (const dep of service.dependencies ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
    ordered.push(service);
  };

  for (const service of services) visit(service.id);
  return ordered;
}

/** Initialize in dependency order. A failure disposes what already started. */
export async function initializeServices(
  services: readonly EngineService[],
  context: EngineContext,
): Promise<EngineService[]> {
  const ordered = orderServices(services);
  const started: EngineService[] = [];
  for (const service of ordered) {
    try {
      await service.initialize(context);
      started.push(service);
    } catch (error) {
      for (const done of [...started].reverse()) await done.dispose();
      throw new EngineInitError(service.id, error);
    }
  }
  return ordered;
}

export async function disposeServices(services: readonly EngineService[]): Promise<void> {
  for (const service of [...services].reverse()) await service.dispose();
}
