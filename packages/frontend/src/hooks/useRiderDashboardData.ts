import { useMemo } from "react";
import type { UpcomingStop, ConnectionAtStop, ConnectingDeparture } from "@pt/shared";

interface RaptorIndex {
  routesAtStop: (stopId: string) => string[];
}

interface RtStoreForDashboard {
  getNextDeparture?: (routeId: string, stopId: string) => {
    minutesUntil: number;
    routeShortName: string;
    headsign: string;
    isApproximate?: boolean;
  } | null;
}

/** The remaining suffix of the selected ride's served stops after boarding. */
export function resolveUpcomingStops(stops: UpcomingStop[], remaining = stops.length): UpcomingStop[] {
  return stops.slice(Math.max(0, stops.length - remaining));
}

/**
 * For each upcoming stop, find connecting routes (excluding the current route)
 * and fetch their next departure times.
 */
export function resolveConnectingDepartures(
  upcomingStops: UpcomingStop[],
  currentRouteId: string,
  raptorIndex: RaptorIndex,
  rtStore: RtStoreForDashboard
): ConnectionAtStop[] {
  return upcomingStops.map((stop) => {
    const routes = raptorIndex.routesAtStop(stop.id);
    const connectingRoutes = routes.filter((r) => r !== currentRouteId);

    const departures: ConnectingDeparture[] = connectingRoutes
      .map((routeId) => {
        const dep = rtStore.getNextDeparture?.(routeId, stop.id);
        return dep ? {
          routeShortName: dep.routeShortName,
          headsign: dep.headsign,
          minutesUntil: dep.minutesUntil,
          ...(dep.isApproximate ? { isApproximate: true } : {}),
        } : null;
      })
      .filter((d): d is ConnectingDeparture => d !== null && d.minutesUntil >= 0);

    return {
      stopId: stop.id,
      stopName: stop.name,
      departures,
    };
  });
}

/** Departure information for upcoming platforms on the selected ride. */
export function useRiderDashboardData(
  routeId: string | null,
  plannedStops: UpcomingStop[],
  stopsRemaining: number | undefined,
  raptorIndex: RaptorIndex | null,
  rtStore: RtStoreForDashboard,
): { upcomingStops: UpcomingStop[]; connectingDepartures: ConnectionAtStop[] } {
  const upcomingStops = useMemo(() => resolveUpcomingStops(plannedStops, stopsRemaining), [plannedStops, stopsRemaining]);
  const connectingDepartures = useMemo(() => {
    if (!routeId || !raptorIndex || upcomingStops.length === 0) return [];
    return resolveConnectingDepartures(upcomingStops, routeId, raptorIndex, rtStore);
  }, [upcomingStops, routeId, raptorIndex, rtStore]);
  return { upcomingStops, connectingDepartures };
}
