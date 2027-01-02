/**
 * The rest of a journey planned again, for a rider who cannot take a ride
 * ahead. The device always plans it. A rider who allowed searching on the
 * server gets its answer too, which knows the live times of every vehicle.
 * Loaded only when it is needed.
 */
import type { BaseEndpoint, Itinerary, LatLon, Leg, LegPlace } from "@pt/shared";
import { DEFAULT_WALK_SPEED_MPS } from "@pt/shared/constants";
import { minTransferSecsFor, riderWalkSpeedMps } from "@pt/shared/routing";
import { plannedTrip } from "../hooks/useGuidanceLegProgress.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import { findJourneysOnDevice, findJourneysOnServer } from "../stores/routingStore.ts";
import { useSettingsStore } from "../stores/settingsStore.ts";
import { captureCityData } from "./cityData.ts";
import { isOnBoard, journeyProblem, rideShiftMs, type JourneyState } from "./journeyProblem.ts";
import { convertRaptorResults, serviceDateYmdFor, type EndpointLabels } from "./raptorItinerary.ts";
import type { RaptorIndex } from "./raptorIndex.ts";
import type { ReachableStop } from "./stopFinder.ts";
import { isRemoteRoutingAllowed } from "./routingSource.ts";
import { planUntilUsable } from "./usableJourneys.ts";

/** The legs already travelled, then the new way; the rider is on leg `legIndex`. */
export interface Replan {
  itinerary: Itinerary;
  legIndex: number;
}

/** Less time than this before a stop is too late to get off there. */
const GET_OFF_NOTICE_MS = 60_000;

interface StopAhead {
  stopId: string;
  position: number;
  /** In the plan's own times, before live data moves them. */
  plannedMs: number;
  liveMs: number;
}

/** Stops of the current ride the rider can still get off at, past the planned one too. */
export function stopsAhead(leg: Leg, index: RaptorIndex, nowMs: number, delayOf: JourneyState["delayOf"]): StopAhead[] {
  const planned = plannedTrip(leg, index);
  if (!planned) return [];
  const { stopIds, trip } = planned;
  const board = leg.boardStopIdx!;
  const shift = rideShiftMs(leg, delayOf);
  const ahead: StopAhead[] = [];
  for (let position = board + 1; position < stopIds.length; position++) {
    const secs = trip.departureSecs[position];
    if (!(secs >= 0) || trip.dropOffTypes?.[position]) continue;
    const plannedMs = Date.parse(leg.departureTime) + (secs - (trip.dwellSecs?.[position] ?? 0) - trip.departureSecs[board]) * 1000;
    if (plannedMs + shift >= nowMs + GET_OFF_NOTICE_MS) ahead.push({ stopId: stopIds[position], position, plannedMs, liveMs: plannedMs + shift });
  }
  return ahead;
}

interface Boarding { from: StopAhead; walkSecs: number; readyMs: number }

/** Every stop to board at after getting off, with the earliest way to be there. */
export function boardingStops(ahead: readonly StopAhead[], index: RaptorIndex, walkSpeedMps: number, minTransferSecs: number): Map<string, Boarding> {
  const found = new Map<string, Boarding>();
  const offer = (stopId: string, from: StopAhead, walkSecs: number) => {
    const readyMs = from.liveMs + Math.max(walkSecs, minTransferSecs) * 1000;
    const known = found.get(stopId);
    if (!known || readyMs < known.readyMs) found.set(stopId, { from, walkSecs, readyMs });
  };
  const paths = index.footTransfers;
  for (const stop of ahead) {
    offer(stop.stopId, stop, 0);
    const at = paths?.stopIdToIdx.get(stop.stopId);
    if (!paths || at === undefined) continue;
    for (let e = paths.offsets[at]; e < paths.offsets[at + 1]; e++) {
      const stopId = paths.stopIds[paths.neighborIx[e]];
      // The table holds seconds at the default pace.
      if (stopId !== stop.stopId) offer(stopId, stop, Math.round(paths.walkSecs[e] * DEFAULT_WALK_SPEED_MPS / walkSpeedMps));
    }
  }
  return found;
}

function endpointOf(place: LegPlace): BaseEndpoint {
  const { lat, lon } = place.location;
  return place.stopId ? { kind: "stop", stopId: place.stopId, name: place.name, lat, lon } : { kind: "mappoint", lat, lon, label: place.name };
}

function joined(done: readonly Leg[], rest: readonly Leg[]): Itinerary {
  const legs = [...done, ...rest];
  const departureTime = legs[0].departureTime;
  const arrivalTime = legs[legs.length - 1].arrivalTime;
  const rides = legs.filter((leg) => leg.mode !== "WALK" && !leg.inSeat).length;
  return {
    legs, departureTime, arrivalTime,
    durationSeconds: Math.round((Date.parse(arrivalTime) - Date.parse(departureTime)) / 1000),
    transfers: Math.max(0, rides - 1),
    walkingDistanceMeters: Math.round(legs.reduce((sum, leg) =>
      sum + (leg.mode === "WALK" ? leg.distanceMeters ?? leg.durationSeconds * DEFAULT_WALK_SPEED_MPS : 0), 0)),
    walkingDistanceEstimated: true,
  };
}

/** The current ride, ridden to another of its stops. */
function rideTo(leg: Leg, stop: StopAhead, place: LegPlace): Leg {
  if (stop.position === leg.alightStopIdx) return leg;
  const { polyline: _polyline, distanceMeters: _distance, ...rest } = leg;
  const arrivalTime = new Date(stop.plannedMs).toISOString();
  return {
    ...rest, to: place, arrivalTime, alightStopIdx: stop.position,
    intermediateStops: stop.position - leg.boardStopIdx! - 1,
    durationSeconds: Math.round((stop.plannedMs - Date.parse(leg.departureTime)) / 1000),
  };
}

/** The device's answer waits no longer than this for the server's. */
const SERVER_WAIT_MS = 3_000;

/** What `find` answers in time, or nothing: the device's answer stands alone. */
async function fromServer(find: (signal: AbortSignal) => Promise<Itinerary[]>, signal: AbortSignal): Promise<Itinerary[]> {
  if (!isRemoteRoutingAllowed() || !navigator.onLine) return [];
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener("abort", stop, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Itinerary[]>((resolve) => { timer = setTimeout(() => { stop(); resolve([]); }, SERVER_WAIT_MS); });
  try {
    return await Promise.race([find(controller.signal).catch(() => []), late]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

const ridesOf = (plan: Replan) => plan.itinerary.legs.filter((leg) => leg.mode !== "WALK")
  .map((leg) => `${leg.tripId}:${leg.boardStopIdx}:${leg.alightStopIdx}`).join();

/** `first`, then what `others` adds to it. */
function merged(first: Replan[], others: Replan[]): Replan[] {
  const known = new Set(first.map(ridesOf));
  return [...first, ...others.filter((plan) => !known.has(ridesOf(plan)))];
}

/** Whether `plan` still works, going by live data. */
export function replanHolds(plan: Replan, state: JourneyState): boolean {
  const current = plan.itinerary.legs[plan.legIndex];
  if (isOnBoard(current, state.nowMs, state.delayOf) &&
      Date.parse(current.arrivalTime) + rideShiftMs(current, state.delayOf) <= state.nowMs) return false;
  return journeyProblem(plan.itinerary, plan.legIndex, { ...state, remainingFraction: 1 }) === null;
}

/**
 * Ways to finish `itinerary` from leg `legIndex`, best first. On board, the
 * rider may get off at any stop ahead. Otherwise they start from `position`,
 * or from the stop they are at or walking to when it is not known.
 */
export async function replanJourney(
  itinerary: Itinerary,
  legIndex: number,
  position: LatLon | null,
  state: () => JourneyState,
  labels: EndpointLabels,
  signal: AbortSignal,
): Promise<Replan[]> {
  const index = useGtfsDataStore.getState().raptorIndex;
  const current = itinerary.legs[legIndex];
  const final = itinerary.legs.at(-1)!.to;
  if (!index || !current) return [];
  const feedTz = useCityStore.getState().activeCity.tz;
  const names = { ...labels, destination: final.name };
  const done = itinerary.legs.slice(0, legIndex);
  const start = state();
  const planWith = (search: typeof findJourneysOnDevice, within: AbortSignal) => async (from: BaseEndpoint, at: Date, entry?: ReachableStop[]) => convertRaptorResults(
    await search(from, endpointOf(final), at, within, entry),
    at, { lat: from.lat, lon: from.lon }, final.location, feedTz, serviceDateYmdFor(at, feedTz), names);
  const plan = planWith(findJourneysOnDevice, signal);

  if (!isOnBoard(current, start.nowMs, start.delayOf)) {
    const here = current.mode === "WALK" ? current.to : current.from;
    const from: BaseEndpoint = position ? { kind: "mappoint", ...position, label: labels.origin } : endpointOf(here);
    const restOfWalk = !position && current.mode === "WALK" ? current.durationSeconds * start.remainingFraction * 1000 : 0;
    const toReplan = (found: Itinerary): Replan => ({ itinerary: joined(done, found.legs), legIndex });
    const startMs = start.nowMs + restOfWalk;
    const holds = (found: Itinerary) => found.legs.length > 0 && replanHolds(toReplan(found), state());
    const [live, plans] = await Promise.all([
      fromServer((within) => planWith(findJourneysOnServer, within)(from, new Date(startMs)), signal),
      planUntilUsable((at) => plan(from, at), startMs, holds, signal),
    ]);
    return merged(live.filter(holds).map(toReplan), plans.filter((found) => found.legs.length > 0).map(toReplan));
  }

  const ahead = stopsAhead(current, index, start.nowMs, start.delayOf);
  if (ahead.length === 0) return [];
  const { mobilityProfile, walkSpeedMps } = useSettingsStore.getState();
  const boarding = boardingStops(ahead, index, riderWalkSpeedMps(mobilityProfile, walkSpeedMps), minTransferSecsFor(mobilityProfile));
  const rows = await captureCityData().gtfsStops.bulkGet(ahead.map((stop) => stop.stopId));
  const places = new Map(rows.flatMap((row) => row ? [[row.id, { name: row.name, stopId: row.id, location: { lat: row.lat, lon: row.lon } }] as const] : []));

  const toReplan = (found: Itinerary): Replan | null => {
    // The synthetic walk from "here" stands for riding on and changing.
    const rest = found.legs[0]?.mode === "WALK" && !found.legs[0].from.stopId ? found.legs.slice(1) : found.legs;
    const first = rest[0];
    const change = first?.from.stopId ? boarding.get(first.from.stopId) : undefined;
    const place = change && places.get(change.from.stopId);
    if (!change || !place || first.tripId === current.tripId) return null;
    const walk: Leg[] = change.from.stopId === first.from.stopId ? [] : [{
      mode: "WALK", from: place, to: first.from, durationSeconds: change.walkSecs,
      departureTime: new Date(change.from.liveMs).toISOString(),
      arrivalTime: new Date(change.from.liveMs + change.walkSecs * 1000).toISOString(),
    }];
    return { itinerary: joined([...done, rideTo(current, change.from, place)], [...walk, ...rest]), legIndex };
  };
  const entryAt = (at: Date) => [...boarding].map(([stopId, { readyMs }]) => ({
    stopId, walkSecs: Math.max(0, Math.ceil((readyMs - at.getTime()) / 1000)), distanceMeters: 0,
  }));
  const holds = (found: Itinerary) => {
    const replan = toReplan(found);
    return replan !== null && replanHolds(replan, state());
  };
  const [live, plans] = await Promise.all([
    fromServer((within) => {
      const at = new Date(start.nowMs);
      return planWith(findJourneysOnServer, within)(endpointOf(current.to), at, entryAt(at));
    }, signal),
    planUntilUsable((at) => plan(endpointOf(current.to), at, entryAt(at)), start.nowMs, holds, signal),
  ]);
  const replans = (found: Itinerary[]) => found.map(toReplan).filter((replan) => replan !== null);
  // The wait on board is not walking, so the rider's order of preference
  // cannot be applied here: the earliest arrival comes first.
  return merged(replans(live.filter(holds)), replans(plans))
    .sort((a, b) => Date.parse(a.itinerary.arrivalTime) - Date.parse(b.itinerary.arrivalTime));
}
