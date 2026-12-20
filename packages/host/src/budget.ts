/**
 * The whole game's budget (slice 69): what was measured against what a kind of device may cost. The
 * limits for download, memory and loading are the game's to set; one left out is reported as not set,
 * never as passed.
 */
export interface Budget { frameP95Ms: number; downloadMB?: number; memoryMB?: number; loadSeconds?: number }
export type Measured = { [K in keyof Budget]?: number };
/** Frame times by device class. The rest has no number until a game decides on one. */
export const DEVICE_BUDGETS: Record<"desktop" | "laptop" | "phone", Budget> = { desktop: { frameP95Ms: 16.8 }, laptop: { frameP95Ms: 16.8 }, phone: { frameP95Ms: 33.4 } };

export interface BudgetResult { pass: boolean; over: string[]; unmeasured: string[]; unset: string[] }
export function checkBudget(measured: Measured, budget: Budget): BudgetResult {
  const r: BudgetResult = { pass: false, over: [], unmeasured: [], unset: [] };
  for (const k of ["frameP95Ms", "downloadMB", "memoryMB", "loadSeconds"] as const) {
    const most = budget[k], was = measured[k];
    if (most === undefined) r.unset.push(k);
    else if (was === undefined || !Number.isFinite(was)) r.unmeasured.push(k);
    else if (was > most) r.over.push(`${k}: ${was} over ${most}`);
  }
  r.pass = !r.over.length && !r.unmeasured.length;
  return r;
}
