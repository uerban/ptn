import { useMemo } from "react";
import type { Leg, UpcomingStop } from "@pt/shared";
import { useGuidanceStore } from "../stores/guidanceStore.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import { useRtStore } from "../stores/rtStore.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { makeGetNextDeparture } from "../services/nextDeparture.ts";
import { useRiderDashboardData } from "./useRiderDashboardData.ts";
import type { RideStop } from "./useGuidanceLegProgress.ts";

export interface GuidanceDashboard {
  /** The guidance itinerary's current leg, or null outside guidance. */
  currentLeg: Leg | null;
  upcomingStops: ReturnType<typeof useRiderDashboardData>["upcomingStops"];
  connectingDepartures: ReturnType<typeof useRiderDashboardData>["connectingDepartures"];
}

/**
 * The rider dashboard's data (upcoming stops and connecting departures) for
 * the current guidance leg. Map-free: Text and Map guidance both read it
 * through `GuidanceSessionProvider`.
 */
export function useGuidanceDashboard(rideStops: RideStop[] | null | "loading"): GuidanceDashboard {
  const itinerary = useGuidanceStore(s => s.itinerary);
  const currentLegIndex = useGuidanceStore(s => s.currentLegIndex);
  const riderTripId = useGuidanceStore(s => s.riderTripId);
  const stopsRemaining = useGuidanceStore(s => s.transitProgress?.stopsRemaining);
  const raptorIndex = useGtfsDataStore(s => s.raptorIndex);
  const feedTz = useCityStore(s => s.activeCity.tz);
  const currentLeg = itinerary?.legs[currentLegIndex] ?? null;
  const selectedRide = riderTripId && currentLeg?.tripId === riderTripId ? currentLeg : null;
  const routeId = selectedRide?.routeId ?? null;
  const realtime = useRtStore(s => routeId ? s : null);

  // Use only stops served by the selected ride, after its boarding occurrence.
  const plannedStops = useMemo<UpcomingStop[]>(() => {
    if (!selectedRide || rideStops === "loading") return [];
    if (rideStops) return rideStops.slice(1);
    const to = selectedRide.to;
    return to.stopId ? [{ id: to.stopId, name: to.name }] : [];
  }, [selectedRide, rideStops]);

  const dashboardIndex = useMemo(() => raptorIndex && routeId ? {
    routesAtStop: (stopId: string) => (raptorIndex.routesAtStop.get(stopId) ?? []).map(i => raptorIndex.routes[i].id),
  } : null, [raptorIndex, routeId]);

  // The actual index already implements the narrower departure-reader contract.
  // Avoid copying every route, pattern and trip while the rider is idle.
  const rtDashboardAdapter = useMemo(() => raptorIndex && realtime ? {
    getNextDeparture: makeGetNextDeparture(raptorIndex, realtime, undefined, feedTz),
  } : {}, [raptorIndex, realtime, feedTz]);

  const { upcomingStops, connectingDepartures } = useRiderDashboardData(
    routeId, plannedStops, stopsRemaining, dashboardIndex, rtDashboardAdapter,
  );
  return { currentLeg, upcomingStops, connectingDepartures };
}
