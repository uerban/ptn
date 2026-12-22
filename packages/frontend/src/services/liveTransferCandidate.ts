import { resolveActiveServicesForYmd } from "./serviceDay.ts";
import type { FirstRideConstraint, RaptorTransitLeg, TransportMode } from "@pt/shared";
import { effectiveTransferFloor } from "./effectiveTransferRule.ts";
import { freshDelay as freshRtDelay, type RtStoreLite } from "./nextDeparture.ts";
import type { RaptorIndex, RaptorIndexRoute } from "./raptorIndex.ts";
import { departureServiceDays } from "./serviceDayFrame.ts";

export interface LiveTransferCandidate {
  firstRide: FirstRideConstraint & { tripId: string };
  scheduledBoardMs: number;
  predictedBoardMs: number;
  predictedAlightMs: number;
}

interface LiveTransferInput {
  index: RaptorIndex;
  realtime: RtStoreLite;
  incoming: Pick<RaptorTransitLeg, "toStopId" | "routeId" | "tripId">;
  incomingScheduledArrivalMs: number;
  alightStopIds: ReadonlySet<string>;
  minTransferSecs: number;
  nowMs: number;
  feedTz: string;
  latestBoardMs: number;
  excludedRouteIds?: ReadonlySet<string>;
  excludedModes?: ReadonlySet<TransportMode>;
}

function freshDelay(realtime: RtStoreLite, tripId: string, nowMs: number): number | null {
  return freshRtDelay(realtime.getTripDelay(tripId), realtime.getReceivedAt(tripId), nowMs);
}

function transferServiceDays(index: RaptorIndex, nowMs: number, latestMs: number, feedTz: string) {
  return departureServiceDays(nowMs, feedTz, date => resolveActiveServicesForYmd(index.services, date), latestMs);
}

/** Exact boarding occurrences with at least one ordinarily usable alighting. */
function forEachServedTransferTrip(index: RaptorIndex, board: string, alight: ReadonlySet<string>,
  excludedRoutes: ReadonlySet<string> | undefined, excludedModes: ReadonlySet<TransportMode> | undefined,
  visit: (routeId: string, trip: RaptorIndexRoute["trips"][number], boardSecs: number, alightStopId: string, alightSecs: number) => void) {
  for (const i of index.patternsAtStop?.get(board) ?? []) {
    const pattern = index.patterns?.[i];
    if (!pattern || excludedRoutes?.has(pattern.id) || excludedModes?.has(pattern.mode)) continue;
    const boards: number[] = [];
    const targets: number[] = [];
    for (const [position, id] of pattern.stopIds.entries()) {
      if (id === board) boards.push(position);
      else if (alight.has(id)) targets.push(position);
    }
    for (const trip of pattern.trips) {
      if (index.frequenciesByTrip?.has(trip.ptbTripIdx!)) continue;
      for (const position of boards) {
        const boardSecs = trip.departureSecs[position];
        if (trip.pickupTypes?.[position] || !Number.isFinite(boardSecs) || boardSecs < 0) continue;
        let alightSecs = Infinity;
        let alightStopId: string | undefined;
        for (const j of targets) {
          if (j <= position) continue;
          const secs = trip.departureSecs[j] - (trip.dwellSecs?.[j] ?? 0);
          if (!trip.dropOffTypes?.[j] && secs >= boardSecs && secs < alightSecs) {
            alightSecs = secs;
            alightStopId = pattern.stopIds[j];
          }
        }
        if (alightStopId) visit(pattern.id, trip, boardSecs, alightStopId, alightSecs);
      }
    }
  }
}

/** Limit optional acquisition to the two lines with eligible timetable
 * departures closest to the incoming scheduled arrival. */
export function liveTransferRouteIds(index: RaptorIndex, board: string, alight: ReadonlySet<string>,
  excludedRoutes: ReadonlySet<string>, excludedModes: ReadonlySet<TransportMode>, arrivalMs: number,
  latestBoardMs: number, feedTz: string): string[] {
  const routes = new Map<string, number>();
  const serviceDays = transferServiceDays(index, arrivalMs, latestBoardMs, feedTz);
  forEachServedTransferTrip(index, board, alight, excludedRoutes, excludedModes, (routeId, trip, boardSecs) => {
    for (const { origin, active } of serviceDays) {
      if (!active.has(trip.serviceId)) continue;
      const departure = origin + boardSecs * 1000;
      if (departure > latestBoardMs || departure < arrivalMs - 1_800_000) continue;
      const distance = Math.abs(departure - arrivalMs);
      if (distance < (routes.get(routeId) ?? Infinity)) routes.set(routeId, distance);
    }
  });
  return [...routes].sort(([a, aDistance], [b, bDistance]) => aDistance - bDistance || a.localeCompare(b))
    .slice(0, 2).map(([routeId]) => routeId);
}

/** Discover one exact, same-platform realtime opportunity. A planner must
 * still validate mobility and the remainder of the door-to-door journey. */
export function findLiveTransferCandidate(input: LiveTransferInput): LiveTransferCandidate | null {
  const { index, realtime, incoming, nowMs } = input;
  const incomingDelay = freshDelay(realtime, incoming.tripId, nowMs);
  if (incomingDelay === null || incomingDelay >= 0 || !index.patterns || !index.patternsAtStop) return null;
  const arrivalMs = input.incomingScheduledArrivalMs + incomingDelay * 1000;
  if (!Number.isFinite(arrivalMs) || arrivalMs < nowMs || input.latestBoardMs < arrivalMs) return null;

  const serviceDays = transferServiceDays(index, nowMs, input.latestBoardMs, input.feedTz);
  let best: LiveTransferCandidate | null = null;
  forEachServedTransferTrip(index, incoming.toStopId, input.alightStopIds, input.excludedRouteIds, input.excludedModes,
    (routeId, trip, boardSecs, alightStopId, alightSecs) => {
      if (trip.tripId === incoming.tripId) return;
      const outgoingDelay = freshDelay(realtime, trip.tripId, nowMs);
      if (outgoingDelay === null || outgoingDelay <= 0) return;
      const floor = effectiveTransferFloor(index, incoming, {
        fromStopId: incoming.toStopId, routeId, tripId: trip.tripId,
      }, input.minTransferSecs);
      if (floor === null) return;
      for (const { origin, active } of serviceDays) {
        if (!active.has(trip.serviceId)) continue;
        const scheduledBoardMs = origin + boardSecs * 1000;
        const predictedBoardMs = scheduledBoardMs + outgoingDelay * 1000;
        if (scheduledBoardMs >= input.incomingScheduledArrivalMs + floor * 1000 ||
            predictedBoardMs < arrivalMs + floor * 1000 || predictedBoardMs > input.latestBoardMs) continue;
        const predictedAlightMs = origin + (alightSecs + outgoingDelay) * 1000;
        if (best && best.predictedAlightMs <= predictedAlightMs) continue;
        best = {
          firstRide: { routeId, tripId: trip.tripId, boardStopId: incoming.toStopId, alightStopId },
          scheduledBoardMs, predictedBoardMs, predictedAlightMs,
        };
      }
    });
  return best;
}
