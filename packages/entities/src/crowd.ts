export interface CrowdAgent {
  id: string;
  distance: number;
  selected: boolean;
}

export interface CrowdAssignment {
  id: string;
  detail: "full" | "impostor" | "hidden";
}

/** The selected target stays full detail. Everyone else shares the full-detail budget. */
export function assignDetail(agents: readonly CrowdAgent[], fullBudget: number): CrowdAssignment[] {
  const ranked = [...agents].sort((a, b) => Number(b.selected) - Number(a.selected) || a.distance - b.distance);
  let used = 0;
  const assigned = ranked.map((agent) => {
    if (agent.selected) return { id: agent.id, detail: "full" as const };
    if (agent.distance < 24 && used < fullBudget) {
      used += 1;
      return { id: agent.id, detail: "full" as const };
    }
    if (agent.distance < 80) return { id: agent.id, detail: "impostor" as const };
    return { id: agent.id, detail: "hidden" as const };
  });
  return assigned;
}
