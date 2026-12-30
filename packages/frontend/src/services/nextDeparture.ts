import type { RouteDirectionPattern, TripTimes } from "@pt/shared";
import { departureServiceDays } from "./serviceDayFrame.ts";
import { findStopIdxInRoute } from "./util/directionPatternIdx.ts";

import { resolveActiveServicesForYmd, firstServedDeparture } from "./serviceDay.ts";

// Single source of truth for the freshness window — kept here as a const
// so the dashboard's RT overlay and rtOverlay's leg-shift overlay agree.
// If this needs to change in either place, change it here.
export const NEXT_DEPARTURE_FRESHNESS_WINDOW_MS = 120_000;

export interface RaptorIndexRouteLite {
  id: string;
  shortName: string;
  stopIds: string[];
  // Carried so return-only stops on bidirectional routes are reachable
  // via `findStopIdxInRoute`. Absent on routes without per-direction
  // sequences — the helper's canonical fast path still resolves those.
  directionPatterns?: RouteDirectionPattern[];
  // NOTE: `RaptorIndexLite` is a deliberate subset of the real `RaptorIndex`
  // in `services/raptorIndex.ts`. It lifts only the fields needed for
  // next-departure-at-stop computation. When adding a field to
  // `RaptorIndexRoute` / `Trip` / `Service`, mirror it here only if the
  // next-departure logic must read it; otherwise leave it off and the
  // adapter in `Home.tsx` will continue to drop it.
  trips: Array<{
    tripId: string;
    serviceId: string;
    // Per-trip headsign — matches the real RaptorIndex shape. Returned in
    // `NextDeparture.headsign` so a multi-headsign route (return trips,
    // vias) shows the headsign of the *winning* trip rather than a
    // single representative.
    headsign: string;
    departureSecs: TripTimes;
    // PTB trip index — the key into `frequenciesByTrip`. Absent on the
    // legacy Dexie-table path (no frequencies there either).
    ptbTripIdx?: number;
    pickupTypes?: number[];
    wheelchairAccessible?: number;
    bikesAllowed?: number;
  }>;
}

/** Structural subset of `raptorIndex.ts`'s `FrequencyWindow` — only what the
 *  next-departure computation reads. The real type (with `tripIdx`) assigns
 *  fine. GTFS reference:
 *  https://gtfs.org/documentation/schedule/reference/#frequenciestxt */
export interface FrequencyWindowLite {
  startSecs: number;
  endSecs: number;
  headwaySecs: number;
  exactTimes: 0 | 1;
}

export interface RaptorIndexServiceLite {
  serviceId: string;
  days: boolean[];
  startDate: string;
  endDate: string;
  // GTFS exception_type: 1 = service added on date, 2 = service removed.
  // Other values are illegal per spec; we defensively fall through (and
  // dev-warn) — see `isServiceActive` below.
  exceptions: Record<string, number>;
}

export interface RaptorIndexLite {
  routes: RaptorIndexRouteLite[];
  routeIdToIdx: Map<string, number>;
  routesAtStop: Map<string, number[]>;
  services: Map<string, RaptorIndexServiceLite>;
  /**
   * PATTERN-EXACT source (mirrors `RaptorIndex.patterns`): one entry per
   * trip-pattern, `id` = the bare GTFS route_id (repeated across a route's
   * patterns), `stopIds` = the pattern's OWN stop sequence, and each trip's
   * `departureSecs` aligned to that sequence — so the departure time at a
   * stop is readable EXACTLY, including at reverse-direction sibling stops
   * the canonical display sequence never covers. Absent when PatternMode is
   * Off — the factory then falls back to the canonical+positional
   * approximation (see `isApproximate`).
   */
  patterns?: RaptorIndexRouteLite[];
  /** stop_id → indices into `patterns`. Absent when PatternMode is Off. */
  patternsAtStop?: Map<string, number[]>;
  /** PTB trip idx → frequency service windows (GTFS `frequencies.txt`). */
  frequenciesByTrip?: Map<number, FrequencyWindowLite[]>;
}

export interface RtStoreLite {
  getTripDelay: (
    tripId: string,
  ) => { delaySeconds: number; cancelled: boolean; deleted?: boolean } | null;
  getReceivedAt: (tripId: string) => number | null;
}

export function freshDelay(update: ReturnType<RtStoreLite["getTripDelay"]>, stamp: number | null, nowMs: number, allowUnstamped = false): number | null {
  if (!update || update.cancelled || update.deleted || !Number.isFinite(update.delaySeconds)) return null;
  return (stamp === null ? allowUnstamped : stamp <= nowMs && nowMs - stamp < NEXT_DEPARTURE_FRESHNESS_WINDOW_MS)
    ? update.delaySeconds : null;
}

export interface NextDeparture {
  tripId: string;
  minutesUntil: number;
  /** The departure itself, epoch ms, RT delay included — to the second, where minutesUntil floors. */
  departureMs: number;
  routeShortName: string;
  headsign: string;
  // True when the displayed time is an estimate rather than an exact
  // schedule read: either the stop was resolved via a direction pattern on
  // the LEGACY path (per-stop departure column unknown → positional
  // approximation off the trip's earliest entry), or the winning departure
  // comes from a headway-based frequency window (`exact_times=0` — no fixed
  // schedule exists). Surfaced to the UI as a `~` prefix on the chip.
  isApproximate: boolean;
}

/**
 * Earliest concrete departure `>= targetSecs` a frequency-based trip
 * produces at the stop column sitting `offset` seconds past the trip's
 * first served stop. Departures run `start+offset, start+offset+headway, …`
 * up to `end+offset` (inclusive end, matching `hasUpcomingDeparture.ts`'s
 * interval convention — one-headway slack at the trailing edge, never too
 * restrictive). `exact` is false for `exact_times=0` windows (headway-based
 * service — the value is an estimate, not a schedule):
 * https://gtfs.org/documentation/schedule/reference/#frequenciestxt
 */
function nextFreqDeparture(
  windows: readonly FrequencyWindowLite[],
  offset: number,
  targetSecs: number,
): { secs: number; exact: boolean } | null {
  let bestSecs = Infinity;
  let bestExact = false;
  for (const win of windows) {
    if (win.headwaySecs <= 0) continue; // defensive: malformed feed row
    const base = win.startSecs + offset;
    const last = win.endSecs + offset;
    const cand =
      targetSecs <= base
        ? base
        : base + Math.ceil((targetSecs - base) / win.headwaySecs) * win.headwaySecs;
    if (cand > last) continue;
    if (cand < bestSecs) {
      bestSecs = cand;
      bestExact = win.exactTimes === 1;
    }
  }
  return bestSecs === Infinity ? null : { secs: bestSecs, exact: bestExact };
}


type DepartureTrip = RaptorIndexRouteLite["trips"][number];

export interface DepartureConstraint {
  arrivalMs: number;
  /** Same-platform transfer floor, or null when this trip is unavailable. */
  transferSecs: (trip: DepartureTrip) => number | null;
}

/** A bounded departure lookup. Timetable service dates follow the feed zone;
 * realtime freshness and the displayed countdown follow the actual clock. */
export function makeGetNextDeparture(
  raptorIndex: RaptorIndexLite,
  rtStore: RtStoreLite | null,
  now: () => number = () => Date.now(),
  feedTz?: string,
): (routeId: string, stopId: string, constraint?: DepartureConstraint) => NextDeparture | null {
  const activeDates = new Map<string, Set<string>>();
  const activeOn = (date: string) => {
    let active = activeDates.get(date);
    if (!active) {
      active = resolveActiveServicesForYmd(raptorIndex.services, date);
      activeDates.set(date, active);
    }
    return active;
  };
  return (routeId, stopId, constraint) => {
    const route = raptorIndex.routes[raptorIndex.routeIdToIdx.get(routeId) ?? -1];
    if (!route) return null;
    const nowMs = now();
    const arrivalMs = Math.max(nowMs, constraint?.arrivalMs ?? nowMs);
    if (!Number.isFinite(arrivalMs)) return null;
    const latestMs = constraint ? arrivalMs + 90 * 60_000 : Infinity;
    const days = departureServiceDays(arrivalMs, feedTz, activeOn, constraint ? latestMs : arrivalMs, !!constraint);

    let best: NextDeparture | null = null;
    const scan = (pattern: RaptorIndexRouteLite, position: number, approximate: boolean) => {
      const headsigns = approximate ? new Set((route.directionPatterns ?? [])
        .filter(p => p.stopIds.includes(stopId)).map(p => p.headsign)) : null;
      for (const trip of pattern.trips) {
        if (headsigns && !headsigns.has(trip.headsign)) continue;
        const pickup = trip.pickupTypes?.[position];
        if (!approximate && (trip.departureSecs[position] < 0 || pickup === 1 || (constraint && pickup))) continue;
        const update = rtStore?.getTripDelay(trip.tripId);
        if (update?.cancelled || update?.deleted) continue;
        const delay = update ? freshDelay(update, rtStore!.getReceivedAt(trip.tripId), nowMs, !constraint) ?? 0 : 0;
        const floor = constraint ? constraint.transferSecs(trip) : 0;
        if (floor === null || !Number.isFinite(floor) || floor < 0) continue;
        const ready = arrivalMs + floor * 1000;
        const windows = !approximate && trip.ptbTripIdx !== undefined ? raptorIndex.frequenciesByTrip?.get(trip.ptbTripIdx) : undefined;
        for (const day of days) {
          if (!day.active.has(trip.serviceId)) continue;
          const target = Math.max(day.minSecs, (ready - day.origin) / 1000 - delay);
          let secs = trip.departureSecs[position];
          let estimated = approximate;
          if (approximate) {
            secs = Infinity;
            for (const dep of trip.departureSecs) if (dep >= target && dep < secs) secs = dep;
          } else if (windows?.length) {
            const first = firstServedDeparture(trip.departureSecs);
            if (first === undefined) continue;
            const next = nextFreqDeparture(windows, secs - first, target);
            if (!next) continue;
            secs = next.secs;
            estimated = !next.exact;
          }
          if (!Number.isFinite(secs) || secs < target) continue;
          const departureMs = day.origin + (secs + delay) * 1000;
          if (departureMs > latestMs || (best && best.departureMs <= departureMs)) continue;
          best = { tripId: trip.tripId, departureMs, minutesUntil: Math.floor((departureMs - nowMs) / 60_000),
            routeShortName: route.shortName, headsign: trip.headsign, isApproximate: estimated };
        }
      }
    };

    let covered = false;
    for (const i of raptorIndex.patternsAtStop?.get(stopId) ?? []) {
      const pattern = raptorIndex.patterns?.[i];
      if (!pattern || pattern.id !== routeId) continue;
      covered = true;
      for (let col = 0; col < pattern.stopIds.length; col++) {
        if (pattern.stopIds[col] === stopId) scan(pattern, col, false);
      }
    }
    if (!covered) {
      const { idx, pattern } = findStopIdxInRoute(route, stopId);
      // A direction-only match has no exact departure column. It is suitable
      // for general departure information, but cannot check an arrival floor.
      if (pattern && !constraint) scan(route, idx, true);
      else if (idx >= 0 && !pattern) for (let col = 0; col < route.stopIds.length; col++) {
        if (route.stopIds[col] === stopId) scan(route, col, false);
      }
    }
    return best;
  };
}
