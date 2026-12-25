import type {
  RaptorItinerary,
  ComposedItinerary,
  RankingCriteria,
} from "@pt/shared";

/**
 * Compose RAPTOR itineraries with source/destination walk times.
 *
 * For each RAPTOR itinerary, finds the matching entry and exit walk times
 * and computes the total trip time including walking.
 *
 * Walks between stops count towards the walking totals like the walks at both
 * ends. `transferMeters` gives the length of one; without it, or when it does
 * not know a walk, the total distance is left out rather than given too short.
 */
export function composeItineraries(
  itineraries: RaptorItinerary[],
  entryStops: { stopId: string; walkSecs: number; distanceMeters?: number; runToCatch?: boolean }[],
  exitStops: { stopId: string; walkSecs: number; distanceMeters?: number }[],
  departureSecs: number,
  transferMeters?: (fromStopId: string, toStopId: string) => number | undefined,
): ComposedItinerary[] {
  const entryMap = new Map(entryStops.map((s) => [s.stopId, s.walkSecs]));
  const runEntries = new Set(entryStops.filter((s) => s.runToCatch).map((s) => s.stopId));
  const exitMap = new Map(exitStops.map((s) => [s.stopId, s.walkSecs]));
  const entryMeters = new Map(entryStops.map((s) => [s.stopId, s.distanceMeters]));
  const exitMeters = new Map(exitStops.map((s) => [s.stopId, s.distanceMeters]));

  const composed: ComposedItinerary[] = [];

  for (const itin of itineraries) {
    if (itin.legs.length === 0) continue;

    const firstLeg = itin.legs[0];
    const lastLeg = itin.legs[itin.legs.length - 1];

    const sourceWalkSecs = entryMap.get(firstLeg.fromStopId) ?? 0;
    const destWalkSecs = exitMap.get(lastLeg.toStopId) ?? 0;

    const arrivalSecs = itin.alightSecs + destWalkSecs;
    const totalSecs = arrivalSecs - departureSecs;
    const transferWalks = itin.legs.filter((leg) => leg.type === "walk");
    const totalWalkSecs = transferWalks.reduce((sum, leg) => sum + leg.arriveSecs - leg.departSecs, sourceWalkSecs + destWalkSecs);
    const meters = [
      entryMeters.get(firstLeg.fromStopId),
      ...transferWalks.map((leg) => transferMeters?.(leg.fromStopId, leg.toStopId)),
      exitMeters.get(lastLeg.toStopId),
    ];

    composed.push({
      sourceWalkSecs,
      ...(runEntries.has(firstLeg.fromStopId) ? { sourceRunToCatch: true } : {}),
      legs: itin.legs,
      destWalkSecs,
      totalSecs,
      departureSecs,
      arrivalSecs,
      transfers: itin.transfers,
      totalWalkSecs,
      ...(meters.every((m) => m !== undefined) ? { totalWalkMeters: meters.reduce((sum, m) => sum + m, 0) } : {}),
    });
  }

  return composed;
}

/**
 * Rank composed itineraries by the given criteria.
 * Returns a new sorted array (does not mutate input).
 */
export function rankResults(
  results: ComposedItinerary[],
  criteria: RankingCriteria,
): ComposedItinerary[] {
  const sorted = [...results];

  switch (criteria) {
    case "fastest":
      sorted.sort((a, b) => a.totalSecs - b.totalSecs);
      break;
    case "fewest_transfers":
      sorted.sort((a, b) => a.transfers - b.transfers || a.totalSecs - b.totalSecs);
      break;
    case "least_walking":
      sorted.sort((a, b) => a.totalWalkSecs - b.totalWalkSecs || a.totalSecs - b.totalSecs);
      break;
  }

  return sorted;
}
