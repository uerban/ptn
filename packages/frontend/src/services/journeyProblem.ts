import type { Itinerary, Leg } from "@pt/shared";

export interface JourneyState {
  nowMs: number;
  /** How much of the current leg is still ahead, when it is a walk. */
  remainingFraction: number;
  /** Set while the rider is willing to run. */
  runSpeedRatio?: number;
  delayOf: (tripId: string) => { delaySeconds: number; cancelled?: boolean; deleted?: boolean } | null;
}

export interface JourneyProblem {
  ride: Leg;
  kind: "missed" | "not-running";
}

/** How far live data moves a ride from the times its plan already carries, in ms. */
export function rideShiftMs(leg: Leg, delayOf: JourneyState["delayOf"]): number {
  const live = leg.tripId ? delayOf(leg.tripId) : null;
  return live ? (live.delaySeconds - (leg.appliedDelaySeconds ?? 0)) * 1000 : 0;
}

/** Whether the rider's current leg is a ride that has left. */
export function isOnBoard(leg: Leg | undefined, nowMs: number, delayOf: JourneyState["delayOf"]): boolean {
  return !!leg && leg.mode !== "WALK" && Date.parse(leg.departureTime) + rideShiftMs(leg, delayOf) <= nowMs;
}

/**
 * The first ride still ahead that the rider cannot take: it is not running,
 * or it leaves before they can be there, going by live data. null when the
 * rest of the journey holds together.
 */
export function journeyProblem(itinerary: Itinerary, legIndex: number, state: JourneyState): JourneyProblem | null {
  const { nowMs, remainingFraction, delayOf } = state;
  const pace = state.runSpeedRatio && state.runSpeedRatio > 1 ? state.runSpeedRatio : 1;
  let readyMs = nowMs;
  for (let i = legIndex; i < itinerary.legs.length; i++) {
    const leg = itinerary.legs[i];
    if (leg.mode === "WALK") {
      readyMs += leg.durationSeconds * 1000 * (i === legIndex ? remainingFraction : 1) / (leg.runToCatch ? 1 : pace);
      continue;
    }
    const shift = rideShiftMs(leg, delayOf);
    const arrivalMs = Date.parse(leg.arrivalTime) + shift;
    if (i === legIndex && isOnBoard(leg, nowMs, delayOf)) {
      readyMs = Math.max(nowMs, arrivalMs);
      continue;
    }
    const live = leg.tripId ? delayOf(leg.tripId) : null;
    if (live?.cancelled || live?.deleted) return { ride: leg, kind: "not-running" };
    // Staying on the vehicle cannot be missed, and a line that only promises
    // an interval has no departure to miss.
    if (!leg.inSeat && !leg.approximate && Date.parse(leg.departureTime) + shift < readyMs) return { ride: leg, kind: "missed" };
    readyMs = Math.max(readyMs, arrivalMs);
  }
  return null;
}
