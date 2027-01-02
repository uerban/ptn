import type { Itinerary } from "@pt/shared";

/** How many cancelled or unreachable first rides one search looks past. */
const MAX_PLANS = 3;

/** The latest moment a rider could leave for the earliest first ride here. */
function lastLeaveMs(plans: readonly Itinerary[]): number {
  return Math.min(...plans.flatMap((plan) => {
    const index = plan.legs.findIndex((leg) => leg.mode !== "WALK");
    if (index < 0) return [];
    const walkSeconds = plan.legs.slice(0, index).reduce((sum, leg) => sum + leg.durationSeconds, 0);
    return [Date.parse(plan.legs[index].departureTime) - walkSeconds * 1000];
  }));
}

/**
 * Plan from `atMs`. The planner does not know about cancellations, so a
 * cancelled ride can hide every other way: while no plan is usable, look again
 * from just after the earliest first ride. Returns the last plans found.
 */
export async function planUntilUsable(
  find: (at: Date) => Promise<Itinerary[]>,
  atMs: number,
  usable: (plan: Itinerary) => boolean,
  signal: AbortSignal,
): Promise<Itinerary[]> {
  let plans: Itinerary[] = [];
  for (let i = 0; i < MAX_PLANS && Number.isFinite(atMs); i++) {
    plans = await find(new Date(atMs));
    if (signal.aborted || plans.some(usable)) break;
    atMs = Math.max(atMs, lastLeaveMs(plans)) + 60_000;
  }
  return plans;
}
