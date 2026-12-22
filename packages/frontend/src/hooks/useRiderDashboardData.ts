import type { UpcomingStop, ConnectingDeparture } from "@pt/shared";

export type RiderUpcomingStop = UpcomingStop & { arrivalOffsetSecs?: number };

import type { RaptorIndex, RaptorIndexRoute } from "../services/raptorIndex.ts";

type DepartureReader = (route: RaptorIndexRoute, stop: RiderUpcomingStop) => ConnectingDeparture | null;

/** The remaining suffix of the selected ride's served stops after boarding. */
export function resolveUpcomingStops(stops: RiderUpcomingStop[], remaining = stops.length): RiderUpcomingStop[] {
  return stops.slice(Math.max(0, stops.length - remaining));
}

/**
 * For each upcoming stop, find connecting routes (excluding the current route)
 * and fetch their next departure times.
 */
export function resolveConnectingDepartures(
  upcomingStops: RiderUpcomingStop[],
  currentRouteId: string,
  raptorIndex: RaptorIndex,
  getDeparture: DepartureReader
): ConnectingDeparture[][] {
  return upcomingStops.map(stop => stop.alightingRestricted ? [] :
    (raptorIndex.routesAtStop.get(stop.id) ?? []).flatMap(i => {
      const route = raptorIndex.routes[i];
      const dep = route.id === currentRouteId ? null : getDeparture(route, stop);
      return dep && dep.minutesUntil >= 0 ? [dep] : [];
    }),
  );
}
