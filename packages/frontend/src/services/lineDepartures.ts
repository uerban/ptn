import { serviceDayToUnix, unixToServiceDate, type RoutingBundleData } from "@pt/shared";
import { addServiceDays, serviceActive } from "./notices.ts";

/** One scheduled departure of a line from a stop. */
export interface LineDepartureTime {
  /** Scheduled departure, epoch seconds. */
  unix: number;
  tripId: string;
  headsign: string;
  /** From a headway window without fixed times (GTFS `exact_times=0`). */
  approx: boolean;
}

export interface LineDay {
  /** Service date the first and last departures belong to (YYYYMMDD). */
  serviceDate: number;
  /** First and last departure of that service date; absent when the line does not run then. */
  first?: LineDepartureTime;
  last?: LineDepartureTime;
  /** The next departures from now, across midnight and into the next days the line runs. */
  next: LineDepartureTime[];
}

export interface LineDeparturesQuery {
  wire: Pick<RoutingBundleData, "routes" | "calendar" | "frequencies">;
  routeId: string;
  /** The stop to read, normally the first stop of the direction shown. */
  stopId: string;
  /** The direction shown: its GTFS direction_id when trips carry one, else its headsign. */
  gtfsDirectionId?: 0 | 1;
  headsign?: string;
  nowUnix: number;
  tz: string;
  /** How many next departures to return. */
  count?: number;
}

/**
 * First, last and next scheduled departures of a line in one direction from a
 * stop. The wire splits a route into one entry per stop pattern, each trip's
 * times parallel to that pattern's stops, so the time at the stop is exact.
 * A trip only counts where it picks up and goes on: the stop as its last
 * position is an arrival, and pickup_type 1 forbids boarding.
 *
 * Today is the service date of `nowUnix`; a trip of yesterday's service date
 * running past midnight still counts as a next departure, and when the day's
 * service is over the next ones come from the next day the line runs, up to a
 * week ahead.
 */
export function lineDepartures(q: LineDeparturesQuery): LineDay {
  const today = unixToServiceDate(q.nowUnix, q.tz);
  // Yesterday for trips past midnight; a week ahead to reach the next service day.
  const dates = Array.from({ length: 9 }, (_, i) => addServiceDays(today, i - 1));
  const services = new Map(q.wire.calendar.map((s) => [s.serviceId, s]));
  const windows = new Map<number, { startSecs: number; endSecs: number; headwaySecs: number; exactTimes: 0 | 1 }[]>();
  for (const f of q.wire.frequencies ?? []) {
    const list = windows.get(f.tripIdx) ?? [];
    list.push(f);
    windows.set(f.tripIdx, list);
  }

  const byDate = new Map<number, LineDepartureTime[]>(dates.map((d) => [d, []]));
  for (const pattern of q.wire.routes) {
    if (pattern.id !== q.routeId) continue;
    // The first visit that departs; a loop calling twice is one departure.
    const pos = pattern.stopIds.findIndex((id, i) => id === q.stopId && i < pattern.stopIds.length - 1);
    if (pos < 0) continue;
    {
      for (const trip of pattern.trips) {
        if (q.gtfsDirectionId !== undefined && trip.directionId !== undefined) {
          if (trip.directionId !== q.gtfsDirectionId) continue;
        } else if (q.headsign !== undefined && trip.headsign !== q.headsign) continue;
        const secs = trip.departureSecs[pos];
        if (secs === undefined || secs < 0 || trip.pickupTypes?.[pos] === 1) continue;
        // A headway trip is a template: its times repeat from each window start.
        const freq = trip.ptbTripIdx === undefined ? undefined : windows.get(trip.ptbTripIdx);
        const starts: { secs: number; approx: boolean }[] = [];
        if (freq?.length) {
          const origin = trip.departureSecs.find((s) => s >= 0) ?? secs;
          for (const w of freq) {
            if (w.headwaySecs <= 0) continue;
            for (let t = w.startSecs; t < w.endSecs; t += w.headwaySecs) {
              starts.push({ secs: t + secs - origin, approx: w.exactTimes === 0 });
            }
          }
        } else {
          starts.push({ secs, approx: false });
        }
        const service = services.get(trip.serviceId);
        if (!service) continue;
        for (const date of dates) {
          if (!serviceActive(service, date)) continue;
          for (const s of starts) {
            byDate.get(date)!.push({
              unix: serviceDayToUnix(date, s.secs, q.tz),
              tripId: trip.tripId,
              headsign: trip.headsign,
              approx: s.approx,
            });
          }
        }
      }
    }
  }

  const order = (a: LineDepartureTime, b: LineDepartureTime) => a.unix - b.unix;
  const day = byDate.get(today)!.sort(order);
  const next = dates
    .flatMap((d) => byDate.get(d)!)
    .filter((d) => d.unix >= q.nowUnix)
    .sort(order)
    .slice(0, q.count ?? 4);
  return { serviceDate: today, first: day[0], last: day.at(-1), next };
}
