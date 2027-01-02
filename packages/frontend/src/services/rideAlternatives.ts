import type { Itinerary, Leg, TransportMode } from "@pt/shared";
import { effectiveTransferFloor } from "./effectiveTransferRule.ts";
import { isOnBoard, rideShiftMs, type JourneyState } from "./journeyProblem.ts";
import type { RaptorIndex } from "./raptorIndex.ts";
import { resolveActiveServicesForYmd } from "./serviceDay.ts";
import { departureServiceDays } from "./serviceDayFrame.ts";

/** How much later another line may bring the rider when no change depends on it. */
const LATER_MS = 5 * 60_000;
const MAX_LINES = 3;

export interface RideAlternative {
  ride: Leg;
  /** With live data applied. */
  departureMs: number;
  arrivalMs: number;
  /** The journey with this ride in place of the planned one. */
  itinerary: Itinerary;
}

interface RiderLimits {
  feedTz: string | undefined;
  minTransferSecs: number;
  excludedRouteIds: readonly string[];
  excludedModes: readonly TransportMode[];
}

const isRide = (leg: Leg | undefined) => leg !== undefined && leg.mode !== "WALK";
const iso = (ms: number) => new Date(ms).toISOString();

/** A ride's place in the journey: what it follows, or what follows it, and the walk between. */
function neighbour(legs: readonly Leg[], index: number, step: 1 | -1): { ride?: Leg; rideIndex: number; walkMs: number } {
  let walkMs = 0;
  let at = index + step;
  for (; legs[at]?.mode === "WALK"; at += step) walkMs += legs[at].durationSeconds * 1000;
  return { ride: isRide(legs[at]) ? legs[at] : undefined, rideIndex: at, walkMs };
}

/** When the rider can be at the stop of ride `rideIndex`, when no ride ahead comes before it. */
function onFootAt({ legs, departureTime }: Itinerary, current: number, rideIndex: number, state: JourneyState): number {
  let ready = current === 0 ? Math.max(state.nowMs, Date.parse(departureTime)) : state.nowMs;
  for (let i = current; i < rideIndex; i++) ready += legs[i].durationSeconds * 1000 * (i === current ? state.remainingFraction : 1);
  return ready;
}

function withRide(itinerary: Itinerary, index: number, ride: Leg, arrivalMs: number, state: JourneyState): Itinerary {
  const legs = itinerary.legs.slice();
  legs[index] = ride;
  // The walk after it starts when this ride arrives.
  let at = arrivalMs;
  for (let i = index + 1; legs[i]?.mode === "WALK"; i++) {
    const departureTime = iso(at);
    at += legs[i].durationSeconds * 1000;
    legs[i] = { ...legs[i], departureTime, arrivalTime: iso(at) };
  }
  const { cancelled: _cancelled, ...rest } = itinerary;
  const arrivalTime = legs[legs.length - 1].arrivalTime;
  return {
    ...rest, legs, arrivalTime,
    durationSeconds: Math.round((Date.parse(arrivalTime) - Date.parse(itinerary.departureTime)) / 1000),
    ...(legs.some((leg) => leg.tripId && state.delayOf(leg.tripId)?.cancelled) ? { cancelled: true } : {}),
  };
}

/**
 * Other lines that do the same part of the journey as ride `rideIndex`: from
 * the same stop to the same stop, in time for the next change. Without a next
 * change they arrive at most a few minutes later. The earliest departure to
 * arrive for each line, the first to leave first. Read from the timetable on
 * the device, moved by live data where there is any.
 */
export function rideAlternatives(
  itinerary: Itinerary, currentIndex: number, rideIndex: number,
  index: RaptorIndex, state: JourneyState, limits: RiderLimits,
): RideAlternative[] {
  const { legs } = itinerary;
  const planned = legs[rideIndex];
  const board = planned?.from.stopId;
  const alight = planned?.to.stopId;
  const before = neighbour(legs, rideIndex, -1);
  const after = neighbour(legs, rideIndex, 1);
  // A line that only promises an interval has no time to compare with, and a
  // vehicle that goes on as the next line cannot be left out.
  if (!isRide(planned) || rideIndex < currentIndex || !board || !alight || planned.approximate || planned.inSeat || after.ride?.inSeat ||
      (rideIndex === currentIndex && isOnBoard(planned, state.nowMs, state.delayOf))) return [];

  // A ride already finished is behind the rider; only one ahead decides when they get here.
  const previous = before.rideIndex >= currentIndex ? before.ride : undefined;
  const previousArrival = previous && Math.max(state.nowMs, Date.parse(previous.arrivalTime) + rideShiftMs(previous, state.delayOf));
  const next = after.ride?.approximate ? undefined : after.ride;
  const nextDeparture = next && Date.parse(next.departureTime) + rideShiftMs(next, state.delayOf);
  const latest = nextDeparture ?? Date.parse(planned.arrivalTime) + rideShiftMs(planned, state.delayOf) + LATER_MS;
  const earliest = previousArrival ?? onFootAt(itinerary, currentIndex, rideIndex, state);
  if (!(earliest < latest)) return [];

  /** The walk or the time a change needs, whichever is longer; null when the feed forbids it. */
  const changeMs = (from: Leg, to: Pick<Leg, "routeId" | "tripId">, fromStop: string, toStop: string, walkMs: number) => {
    const floor = effectiveTransferFloor(index, { toStopId: fromStop, tripId: from.tripId ?? "", routeId: from.routeId ?? "" },
      { fromStopId: toStop, routeId: to.routeId ?? "", tripId: to.tripId }, limits.minTransferSecs);
    return floor === null ? null : Math.max(walkMs, floor * 1000);
  };

  const lineOf = (line: { routeShortName?: string; mode: string; routeId?: string }) => `${line.mode}:${line.routeShortName || line.routeId}`;
  const days = departureServiceDays(earliest, limits.feedTz, (date) => resolveActiveServicesForYmd(index.services, date), latest);
  const best = new Map<string, { ride: Leg; departureMs: number; arrivalMs: number }>();

  for (const id of index.patternsAtStop?.get(board) ?? []) {
    const pattern = index.patterns?.[id];
    if (!pattern || pattern.id === planned.routeId || limits.excludedRouteIds.includes(pattern.id) || limits.excludedModes.includes(pattern.mode)) continue;
    const line = lineOf({ routeShortName: pattern.shortName, mode: pattern.mode, routeId: pattern.id });
    if (line === lineOf(planned)) continue;
    for (const [from, stopId] of pattern.stopIds.entries()) {
      const to = stopId === board ? pattern.stopIds.indexOf(alight, from + 1) : -1;
      if (to < 0) continue;
      for (const trip of pattern.trips) {
        if (!(trip.departureSecs[from] >= 0) || !(trip.departureSecs[to] >= 0) || trip.pickupTypes?.[from] === 1 || trip.dropOffTypes?.[to] === 1 ||
            (trip.ptbTripIdx !== undefined && index.frequenciesByTrip?.has(trip.ptbTripIdx))) continue;
        const live = state.delayOf(trip.tripId);
        if (live?.cancelled || live?.deleted) continue;
        const shift = (live?.delaySeconds ?? 0) * 1000;
        for (const day of days) {
          if (!day.active.has(trip.serviceId)) continue;
          const plannedDeparture = day.origin + trip.departureSecs[from] * 1000;
          const plannedArrival = day.origin + (trip.departureSecs[to] - (trip.dwellSecs?.[to] ?? 0)) * 1000;
          const departureMs = plannedDeparture + shift;
          const arrivalMs = plannedArrival + shift;
          const known = best.get(line);
          if (departureMs < earliest || arrivalMs > latest || (known && known.arrivalMs <= arrivalMs)) continue;
          const ride: Leg = {
            mode: pattern.mode, from: planned.from, to: planned.to,
            departureTime: iso(plannedDeparture), arrivalTime: iso(plannedArrival),
            durationSeconds: (plannedArrival - plannedDeparture) / 1000,
            routeId: pattern.id, routeShortName: pattern.shortName, routeColor: pattern.color,
            tripId: trip.tripId, headsign: trip.headsign,
            boardStopIdx: from, alightStopIdx: to, patternStopIds: pattern.stopIds,
            intermediateStops: trip.departureSecs.slice(from + 1, to).filter((secs) => secs >= 0).length,
          };
          if (previous) {
            const change = changeMs(previous, ride, previous.to.stopId ?? board, board, before.walkMs);
            if (change === null || previousArrival! + change > departureMs) continue;
          }
          if (next) {
            const change = changeMs(ride, next, alight, next.from.stopId ?? alight, after.walkMs);
            if (change === null || arrivalMs + change > nextDeparture!) continue;
          }
          best.set(line, { ride, departureMs, arrivalMs });
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => a.departureMs - b.departureMs).slice(0, MAX_LINES)
    .map((found) => ({ ...found, itinerary: withRide(itinerary, rideIndex, found.ride, Date.parse(found.ride.arrivalTime), state) }));
}
