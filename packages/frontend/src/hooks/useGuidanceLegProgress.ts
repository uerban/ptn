import { useEffect, useMemo, useRef, useState } from "react";
import type { Leg, LatLon, WalkingProgress, TransitProgress, UpcomingStop } from "@pt/shared";
import { DEFAULT_WALK_SPEED_MPS, LEG_ARRIVAL_RADIUS_M } from "@pt/shared/constants";
import { riderWalkSpeedMps } from "@pt/shared/routing";
import {
  haversineDistance,
  bearing,
  nearestPointOnSegment,
  progressAlongLine,
} from "../utils/geo.ts";
import { captureCityData, useCityDataStore } from "../services/cityData.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { decodePolyline } from "../utils/polyline.ts";
import { useGuidanceStore } from "../stores/guidanceStore.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import type { RaptorIndex } from "../services/raptorIndex.ts";
import { useRtStore } from "../stores/rtStore.ts";
import { useSettingsStore } from "../stores/settingsStore.ts";
import { serverTime } from "../services/serverTime.ts";
import type { WalkRoute } from "../services/walkGraphClient.ts";
import { useWalkRoute } from "./useWalkRoute.ts";

/**
 * How early, before its (live) departure, a vehicle may already be carrying
 * the rider: dwell at the boarding stop plus a bus running a little ahead of
 * a feed that doesn't say so.
 */
const BOARDING_GRACE_MS = 60_000;

/**
 * Farther than this from the ride's stop-to-stop line, the rider is not on
 * the vehicle. Consecutive stops are a few hundred metres apart and the road
 * between them rarely strays far from the straight line, so this is loose
 * enough for a curving route and tight enough to tell a rider still at home.
 */
const RIDE_OFF_ROUTE_M = 300;

/** A stop of the current ride, boarding to alighting, in order. */
export interface RideStop extends UpcomingStop {
  lat: number;
  lon: number;
  arrivalOffsetSecs?: number;
}

/** A step this close behind the rider counts as passed. */
const STEP_PASSED_M = 5;

function cumulativeMeters(line: LatLon[]): number[] {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1]! + haversineDistance(line[i - 1]!, line[i]!));
  return cum;
}

/**
 * Forward bias for the walk route: the rider is looked for from
 * `ROUTE_BACK_M` behind the last match to `ROUTE_AHEAD_M` ahead of it, not on
 * the globally nearest segment. A path that doubles back (along one sidewalk,
 * across, back along the other) runs two segments a few metres apart, and GPS
 * noise would otherwise jump to the far side and skip "Cross the street".
 * Farther than `ROUTE_REACQUIRE_M` from everything in that window, the rider
 * has left it (a big GPS jump, a shortcut), and the nearest segment overall
 * is taken again.
 */
const ROUTE_BACK_M = 20;
const ROUTE_AHEAD_M = 60;
const ROUTE_REACQUIRE_M = 40;

function pointAt(a: LatLon, b: LatLon, f: number): LatLon {
  return { lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon) };
}

/** Metres along `line` of the rider, searched within [lo, hi]. */
function nearestAlong(
  position: LatLon, line: LatLon[], cum: number[], lo: number, hi: number,
): { along: number; dist: number } | null {
  let best: { along: number; dist: number } | null = null;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const start = cum[i]!;
    const len = cum[i + 1]! - start;
    if (cum[i + 1]! < lo || start > hi) continue;
    const proj = nearestPointOnSegment(position, a, b);
    let along = start + haversineDistance(a, proj);
    let point = proj;
    const clamped = Math.min(Math.max(along, lo), hi);
    if (clamped !== along) {
      along = clamped;
      point = len > 0 ? pointAt(a, b, (along - start) / len) : a;
    }
    const dist = haversineDistance(position, point);
    if (!best || dist < best.dist) best = { along, dist };
  }
  return best;
}

/**
 * Walking progress along a walk-graph route, with the next instruction.
 * `prevAlongMeters` is the previous fix's result on this same leg and route
 * (undefined at the start); the result's `alongMeters` is the next call's.
 */
export function computeWalkRouteProgress(
  leg: Leg,
  position: LatLon,
  route: WalkRoute,
  prevAlongMeters?: number,
  walkSpeedMps = DEFAULT_WALK_SPEED_MPS,
): { progress: WalkingProgress; alongMeters: number } {
  const line = route.coords.map(([lon, lat]) => ({ lat, lon }));
  const cum = cumulativeMeters(line);
  const total = cum[cum.length - 1]!;
  const windowed = prevAlongMeters === undefined
    ? null
    : nearestAlong(position, line, cum, prevAlongMeters - ROUTE_BACK_M, prevAlongMeters + ROUTE_AHEAD_M);
  const found = windowed && windowed.dist <= ROUTE_REACQUIRE_M
    ? windowed
    : nearestAlong(position, line, cum, 0, total);
  const along = found?.along ?? 0;
  const remaining = Math.max(0, total - along);
  const next = route.steps.find(
    (s) => s.kind !== "depart" && (cum[s.startIndex] ?? total) > along + STEP_PASSED_M,
  );
  const target = next ? (line[next.startIndex] ?? leg.to.location) : leg.to.location;
  return {
    alongMeters: along,
    progress: {
      distanceRemainingMeters: Math.round(remaining),
      estimatedSecondsRemaining: Math.round(remaining / walkSpeedMps),
      bearingDegrees: bearing(position, target),
      remainingFraction: total > 0 ? remaining / total : 0,
      nextStep: next && next.kind !== "depart"
        ? {
            kind: next.kind,
            turn: next.turn,
            name: next.name,
            distanceToStartMeters: Math.round((cum[next.startIndex] ?? total) - along),
          }
        : undefined,
    },
  };
}

/** Walking progress along the walk-graph route when there is one (with the
 *  next instruction), else along the leg polyline or the endpoints' chord. */
export function computeWalkingProgress(
  leg: Leg,
  position: LatLon,
  route?: WalkRoute | null,
  walkSpeedMps = DEFAULT_WALK_SPEED_MPS,
): WalkingProgress {
  if (route && route.coords.length >= 2) return computeWalkRouteProgress(leg, position, route, undefined, walkSpeedMps).progress;

  const totalDistance = leg.distanceMeters ?? haversineDistance(leg.from.location, leg.to.location);
  const line = leg.polyline ? decodePolyline(leg.polyline) : [leg.from.location, leg.to.location];
  const progress = progressAlongLine(position, line);
  const distanceRemainingMeters = Math.max(0, totalDistance * (1 - progress));
  const estimatedSecondsRemaining = Math.round(distanceRemainingMeters / walkSpeedMps);
  const bearingDegrees = bearing(position, leg.to.location);

  return {
    distanceRemainingMeters: Math.round(distanceRemainingMeters),
    estimatedSecondsRemaining,
    bearingDegrees,
    remainingFraction: 1 - progress,
  };
}

export function computeTransitProgress(
  leg: Leg,
  progressFraction: number,
  delaySeconds: number,
  stopIds?: string[],
  stopsLookup?: Record<string, string>
): TransitProgress {
  const totalStops = (leg.intermediateStops ?? 0) + 1; // +1 for destination
  const stopsRemaining = Math.max(1, Math.round(totalStops * (1 - progressFraction)));

  // Resolve current stop name from the route's stop sequence.
  // We estimate which stop the user is near based on progress fraction.
  let currentStopName: string | null = null;
  if (stopIds && stopIds.length > 0 && stopsLookup) {
    const currentStopIdx = Math.min(
      Math.round(progressFraction * (stopIds.length - 1)),
      stopIds.length - 1
    );
    const stopId = stopIds[currentStopIdx];
    currentStopName = stopsLookup[stopId] ?? stopId;
  } else if (stopIds && stopIds.length > 0) {
    // Fallback: use stop ID directly when name lookup is unavailable
    const currentStopIdx = Math.min(
      Math.round(progressFraction * (stopIds.length - 1)),
      stopIds.length - 1
    );
    currentStopName = stopIds[currentStopIdx];
  }
  // POC limitation: without stopIds from raptorIndex or GTFS data,
  // currentStopName remains null. Full implementation should pass
  // the route's stop sequence from raptorIndex.getRouteStops(routeId).

  return {
    currentStopName,
    stopsRemaining,
    delaySeconds,
  };
}

/**
 * Where the rider is along a ride, read against the ride's own stops rather
 * than the from → to chord: the stop they are nearest to, and how many stops
 * remain to the alighting stop (1 on the last stretch — "your stop is next").
 * null when the position is too far from the route for the rider to be on
 * this vehicle at all.
 */
export function computeRideProgress(
  stops: RideStop[],
  position: LatLon,
  delaySeconds: number,
): TransitProgress | null {
  if (stops.length < 2) return null;
  let bestDist = Infinity;
  let bestSeg = 0;
  let bestT = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = { lat: stops[i].lat, lon: stops[i].lon };
    const b = { lat: stops[i + 1].lat, lon: stops[i + 1].lon };
    const proj = nearestPointOnSegment(position, a, b);
    const d = haversineDistance(position, proj);
    if (d < bestDist) {
      const segLen = haversineDistance(a, b);
      bestDist = d;
      bestSeg = i;
      bestT = segLen > 0 ? haversineDistance(a, proj) / segLen : 0;
    }
  }
  if (bestDist > RIDE_OFF_ROUTE_M) return null;
  const nearest = bestT < 0.5 ? bestSeg : bestSeg + 1;
  return {
    currentStopName: stops[nearest].name,
    stopsRemaining: stops.length - 1 - bestSeg,
    delaySeconds,
  };
}

/** The pattern and trip of a ride in this timetable, or null when they do not match it. */
export function plannedTrip(leg: Leg, index: RaptorIndex) {
  const { boardStopIdx: board, alightStopIdx: alight, patternStopIds: pattern } = leg;
  if (!leg.from.stopId || board === undefined || alight === undefined || !leg.routeId) return null;
  const candidates = (index.patternsAtStop?.get(leg.from.stopId) ?? []).map(i => index.patterns?.[i]);
  candidates.push(index.routes[index.routeIdToIdx.get(leg.routeId) ?? -1]);
  for (const candidate of candidates) {
    if (!candidate || candidate.id !== leg.routeId || candidate.stopIds[board] !== leg.from.stopId ||
        candidate.stopIds[alight] !== leg.to.stopId || (pattern && (pattern.length !== candidate.stopIds.length ||
        pattern.some((id, i) => id !== candidate.stopIds[i])))) continue;
    const trip = candidate.trips.find(t => t.tripId === leg.tripId);
    if (trip && trip.departureSecs[board] >= 0 && trip.departureSecs[alight] >= 0) return { stopIds: candidate.stopIds, trip };
  }
  return null;
}

/** Resolve the selected trip's served occurrences, including merged-pattern skips. */
function rideStopIds(leg: Leg | undefined, index: RaptorIndex | null): { id: string; arrivalOffsetSecs?: number; alightingRestricted?: boolean }[] | null {
  if (!leg || !leg.from.stopId || !leg.to.stopId) return null;
  const { boardStopIdx: board, alightStopIdx: alight, patternStopIds: pattern } = leg;
  if (board === undefined || alight === undefined || board < 0 || alight <= board) return null;
  if (!index || !leg.routeId || !leg.tripId) return pattern?.[board] === leg.from.stopId && pattern[alight] === leg.to.stopId
    ? pattern.slice(board, alight + 1).map(id => ({ id })) : null;

  const planned = plannedTrip(leg, index);
  if (!planned) return null;
  const { stopIds, trip } = planned;
  return stopIds.slice(board, alight + 1).flatMap((id, i) => {
    const pos = board + i;
    const seconds = trip.departureSecs[pos];
    return seconds >= 0 ? [{ id, arrivalOffsetSecs: seconds - (trip.dwellSecs?.[pos] ?? 0) - trip.departureSecs[board], alightingRestricted: Boolean(trip.dropOffTypes?.[pos]) }] : [];
  });
}

/** Read the current ride's named stops from the same city generation. */
function useRideStops(leg: Leg | undefined): RideStop[] | null | "loading" {
  const cityId = useCityStore(state => state.activeCity.id);
  const revision = useCityDataStore(state => state.revision);
  const index = useGtfsDataStore(state => state.raptorIndex);
  const occurrences = useMemo(() => rideStopIds(leg, index), [leg, index]);
  const key = occurrences ? JSON.stringify([cityId, revision, occurrences]) : "";
  const [loaded, setLoaded] = useState<{ key: string; stops: RideStop[] | null }>({
    key: "",
    stops: null,
  });

  useEffect(() => {
    if (!occurrences) return;
    let cancelled = false;
    captureCityData(cityId).gtfsStops
      .bulkGet(occurrences.map(stop => stop.id))
      .then((rows) => {
        if (cancelled) return;
        const complete = rows.every((r) => r !== undefined);
        setLoaded({
          key,
          stops: complete
            ? rows.map((r, i) => ({ ...occurrences[i], name: r!.name, lat: r!.lat, lon: r!.lon }))
            : null,
        });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, stops: null });
      });
    return () => {
      cancelled = true;
    };
  }, [key, cityId, occurrences]);

  if (!key) return null;
  return loaded.key === key ? loaded.stops : "loading";
}

export function shouldAdvanceLeg(leg: Leg, position: LatLon): boolean {
  const distToEnd = haversineDistance(position, leg.to.location);
  // Walking the whole way can start inside the usual arrival radius, which
  // would end the trip at once.
  const wholeWay = leg.mode === "WALK" && !leg.from.stopId && !leg.to.stopId;
  const radius = wholeWay
    ? Math.min(LEG_ARRIVAL_RADIUS_M, haversineDistance(leg.from.location, leg.to.location) / 2)
    : LEG_ARRIVAL_RADIUS_M;
  return distToEnd <= radius;
}

/**
 * Hook that tracks guidance leg progress using continuous position updates.
 * Updates the guidance store with walking/transit progress and auto-advances legs.
 */
export function useGuidanceLegProgress(
  position: LatLon | null,
  speed: number | null
): RideStop[] | null | "loading" {
  const phase = useGuidanceStore((s) => s.phase);
  const itinerary = useGuidanceStore((s) => s.itinerary);
  const currentLegIndex = useGuidanceStore((s) => s.currentLegIndex);
  const riderTripId = useGuidanceStore((s) => s.riderTripId);
  // Match planning's speed policy, including changes without a new GPS fix.
  const walkSpeedMps = useSettingsStore((s) => riderWalkSpeedMps(s.mobilityProfile, s.walkSpeedMps));
  const currentLeg = itinerary?.legs[currentLegIndex];
  const rideStops = useRideStops(currentLeg);
  // Subscribed, not peeked: a route that resolves after guidance starts
  // re-runs the effect without waiting for the next position fix. Asks
  // nothing for a non-walk leg.
  const walkLeg = phase === "navigating" && currentLeg?.mode === "WALK" ? currentLeg : null;
  const { route: walkRoute } = useWalkRoute(walkLeg?.from.location ?? null, walkLeg?.to.location ?? null);
  /** The last match along this leg's route, for the forward bias. */
  const lastAlong = useRef<{ leg: Leg; route: WalkRoute; along: number } | null>(null);

  useEffect(() => {
    if (!position || !itinerary || phase === "idle") return;

    const leg = itinerary.legs[currentLegIndex];
    if (!leg || (phase === "riderMode" && (!leg.tripId || leg.tripId !== riderTripId))) return;

    // Rider mode tracks the selected ride until the rider exits it.
    if (phase === "navigating" && shouldAdvanceLeg(leg, position)) {
      useGuidanceStore.getState().advanceLeg();
      return;
    }

    // Update progress based on leg mode
    if (leg.mode === "WALK" || leg.mode === "BIKE" || leg.mode === "SCOOTER") {
      const route = leg.mode === "WALK" && walkRoute && walkRoute.coords.length >= 2 ? walkRoute : null;
      if (route) {
        const prev = lastAlong.current;
        const prevAlong = prev && prev.leg === leg && prev.route === route ? prev.along : undefined;
        const { progress, alongMeters } = computeWalkRouteProgress(leg, position, route, prevAlong, walkSpeedMps);
        lastAlong.current = { leg, route, along: alongMeters };
        useGuidanceStore.getState().setWalkingProgress(progress);
      } else {
        lastAlong.current = null;
        const progressSpeed = leg.mode === "WALK" ? walkSpeedMps : DEFAULT_WALK_SPEED_MPS;
        useGuidanceStore.getState().setWalkingProgress(computeWalkingProgress(leg, position, undefined, progressSpeed));
      }
    } else {
      // Read live delay from RT store instead of static leg.delaySeconds
      const rtResult = leg.tripId ? useRtStore.getState().getTripDelay(leg.tripId) : null;
      const liveDelay = rtResult ? rtResult.delaySeconds : (leg.delaySeconds ?? 0);

      // Nobody is aboard before the vehicle leaves the boarding stop. Until
      // then the rider is waiting — or still at home, planning ahead — and
      // projecting that position onto the route reads as progress: anywhere
      // near the far end, or any one-hop ride, is "1 stop remaining", which
      // fires the get-off alarm before the bus has even arrived.
      const departsMs = new Date(leg.departureTime).getTime() + liveDelay * 1000;
      if (Number.isFinite(departsMs) && serverTime.now() < departsMs - BOARDING_GRACE_MS) {
        return;
      }

      // Along the ride's own stops when they are known; the endpoints'
      // chord (or the leg polyline) only when the leg has none. Off the
      // stops' route, the rider is not on this vehicle.
      if (rideStops === "loading") return;
      let transit: TransitProgress;
      if (rideStops) {
        const along = computeRideProgress(rideStops, position, liveDelay);
        if (!along) {
          useGuidanceStore.getState().setTransitProgress(null);
          useGuidanceStore.getState().setTransferProximity(false);
          return;
        }
        transit = along;
      } else {
        const line = leg.polyline
          ? decodePolyline(leg.polyline)
          : [leg.from.location, leg.to.location];
        transit = computeTransitProgress(leg, progressAlongLine(position, line), liveDelay);
      }
      const next = itinerary.legs[currentLegIndex + 1];
      // A certified same-platform continuation changes the scheduled trip
      // while the rider stays aboard. Keep rider mode and switch the trip
      // atomically when fresh progress reaches that shared boundary.
      if (phase === "riderMode" && next?.inSeat && next.tripId && leg.to.stopId &&
          next.from.stopId === leg.to.stopId && transit.stopsRemaining === 1 && shouldAdvanceLeg(leg, position)) {
        // A chord cannot distinguish an early visit to the same stop on a
        // loop. Without the served sequence, also require the adjusted arrival window.
        const arrival = Date.parse(leg.arrivalTime) + (liveDelay - (leg.appliedDelaySeconds ?? 0)) * 1000;
        if (rideStops || serverTime.now() >= arrival - BOARDING_GRACE_MS) {
          useGuidanceStore.getState().advanceLeg();
          return;
        }
      }
      useGuidanceStore.getState().setTransitProgress(transit);
      useGuidanceStore.getState().setTransferProximity(transit.stopsRemaining <= 2 && !next?.inSeat);
    }
  }, [position, speed, phase, itinerary, currentLegIndex, riderTripId, rideStops, walkRoute, walkSpeedMps]);
  return rideStops;
}
