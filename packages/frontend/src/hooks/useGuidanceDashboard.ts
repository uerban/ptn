import { useMemo } from "react";
import type { Leg, UpcomingStop, ConnectingDeparture } from "@pt/shared";
import { minTransferSecsFor } from "@pt/shared/routing";
import { useGuidanceStore } from "../stores/guidanceStore.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import { useRtStore } from "../stores/rtStore.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { makeGetNextDeparture, freshDelay } from "../services/nextDeparture.ts";
import { resolveUpcomingStops, resolveConnectingDepartures, type RiderUpcomingStop } from "./useRiderDashboardData.ts";
import { effectiveTransferFloor } from "../services/effectiveTransferRule.ts";
import { effectiveExcludedModes, useSettingsStore } from "../stores/settingsStore.ts";
import { useServerNow } from "./useServerNow.ts";
import { excludedRouteIdsForCity } from "../services/routeGroups.ts";
import type { RideStop } from "./useGuidanceLegProgress.ts";

export interface GuidanceDashboard {
  /** The guidance itinerary's current leg, or null outside guidance. */
  currentLeg: Leg | null;
  upcomingStops: UpcomingStop[];
  connectingDepartures: ConnectingDeparture[][];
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
  const city = useCityStore(s => s.activeCity);
  const currentLeg = itinerary?.legs[currentLegIndex] ?? null;
  const selectedRide = riderTripId && currentLeg?.tripId === riderTripId ? currentLeg : null;
  const routeId = selectedRide?.routeId ?? null;
  // An empty realtime poll supplies no new departure information.
  const realtime = useRtStore(s => routeId && [...s.updates.values()].some(trips => trips.length) ? s : null);
  const settings = useSettingsStore(s => routeId ? s : null);
  const clock = useServerNow(30_000, Boolean(routeId));

  return useMemo(() => {
    const empty = { currentLeg, upcomingStops: [], connectingDepartures: [] };
    if (!selectedRide || rideStops === "loading") return empty;
    const to = selectedRide.to;
    const plannedStops: RiderUpcomingStop[] = rideStops ? rideStops.slice(1) : to.stopId ? [{ id: to.stopId, name: to.name }] : [];
    const upcomingStops = resolveUpcomingStops(plannedStops, stopsRemaining);
    if (!raptorIndex || !routeId || !settings || document.hidden) return { ...empty, upcomingStops };
    const tripId = selectedRide.tripId!;
    const update = realtime?.getTripDelay(tripId);
    if (update?.cancelled || update?.deleted) return { ...empty, upcomingStops };
    const shift = ((update ? freshDelay(update, realtime!.getReceivedAt(tripId), Date.now()) ?? 0 : 0) - (selectedRide.appliedDelaySeconds ?? 0)) * 1000;
    const departure = Date.parse(selectedRide.departureTime) + shift;
    const arrival = Date.parse(selectedRide.arrivalTime) + shift;
    const next = makeGetNextDeparture(raptorIndex, realtime, undefined, city.tz);
    const mobility = settings.mobilityProfile;
    const floor = minTransferSecsFor(mobility);
    const excluded = new Set(excludedRouteIdsForCity(raptorIndex, city, settings));
    const modes = new Set(effectiveExcludedModes(settings, city.defaultExcludedModes));
    const connectingDepartures = resolveConnectingDepartures(upcomingStops, routeId, raptorIndex, (outgoing, stop) => {
      const arrivalMs = stop === plannedStops.at(-1) ? arrival : departure + (stop.arrivalOffsetSecs ?? NaN) * 1000;
      if (excluded.has(outgoing.id) || modes.has(outgoing.mode) ||
          (mobility === "wheelchair" && raptorIndex.stopWheelchairBoarding?.get(stop.id) === 2)) return null;
      return next(outgoing.id, stop.id, { arrivalMs, transferSecs: trip => {
        if ((mobility === "wheelchair" && trip.wheelchairAccessible === 2) || (mobility === "bicycle" && trip.bikesAllowed === 2)) return null;
        return effectiveTransferFloor(raptorIndex, { toStopId: stop.id, routeId, tripId },
          { fromStopId: stop.id, routeId: outgoing.id, tripId: trip.tripId }, floor);
      } });
    });
    return { currentLeg, upcomingStops, connectingDepartures };
  }, [currentLeg, selectedRide, rideStops, stopsRemaining, raptorIndex, realtime, routeId, city, settings, clock]);
}
