import { describe, expect, it } from "vitest";
import { serviceDayToUnix, type RoutingBundleData, type RoutingBundleRoute } from "@pt/shared";
import { lineDepartures, type LineDay } from "./lineDepartures.ts";

const TZ = "Europe/Vilnius";
const H = 3600;
const at = (ymd: number, secs: number) => serviceDayToUnix(ymd, secs, TZ);
const hhmm = (unix: number) =>
  new Date(unix * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });

// 2026-12-10 is a Thursday. Weekday service runs Mon-Fri, weekend Sat-Sun.
const calendar = [
  { serviceId: "wk", days: [true, true, true, true, true, false, false], startDate: "20261101", endDate: "20271231", exceptions: {} },
  { serviceId: "we", days: [false, false, false, false, false, true, true], startDate: "20261101", endDate: "20271231", exceptions: {} },
];

const trip = (tripId: string, serviceId: string, departureSecs: number[], extra = {}) =>
  ({ tripId, serviceId, headsign: "Centre", directionId: 0 as const, departureSecs, ...extra });

const route = (trips: RoutingBundleRoute["trips"], stopIds = ["a", "b", "c"]): RoutingBundleRoute =>
  ({ id: "3G", shortName: "3G", mode: "BUS", stopIds, trips });

const wire = (routes: RoutingBundleRoute[], extra: Partial<RoutingBundleData> = {}) =>
  ({ routes, calendar, ...extra }) as RoutingBundleData;

// Next departures before the following service day, to read one day alone.
const sameDay = (r: LineDay, ymd: number) => r.next.filter((d) => d.unix < at(ymd + 1, 0));

const query = { routeId: "3G", stopId: "a", gtfsDirectionId: 0 as const, tz: TZ };

describe("lineDepartures", () => {
  const day = wire([route([
    trip("t2", "wk", [6 * H, 6 * H + 300, 6 * H + 600]),
    trip("t1", "wk", [5 * H + 1800, 5 * H + 2100, 5 * H + 2400]),
    trip("t3", "wk", [12 * H, 12 * H + 300, 12 * H + 600]),
    trip("late", "wk", [24 * H + 1200, 24 * H + 1500, 24 * H + 1800]),
    trip("sat", "we", [8 * H, 8 * H + 300, 8 * H + 600]),
  ])]);

  it("gives the day's first and last departure and the next ones", () => {
    const r = lineDepartures({ ...query, wire: day, nowUnix: at(20261210, 6 * H + 60) });
    expect(r.serviceDate).toBe(20261210);
    expect(hhmm(r.first!.unix)).toBe("05:30");
    expect(r.last!.tripId).toBe("late");
    expect(hhmm(r.last!.unix)).toBe("00:20");
    expect(r.next.map((d) => d.tripId)).toEqual(["t3", "late", "t1", "t2"]);
  });

  it("counts yesterday's trip running past midnight as a next departure", () => {
    // Saturday 00:10: Friday's late trip leaves at 00:20, then Saturday service.
    const r = lineDepartures({ ...query, wire: day, nowUnix: at(20261212, 10 * 60) });
    expect(r.next[0]!.tripId).toBe("late");
    expect(r.next[1]!.tripId).toBe("sat");
    expect(r.first!.tripId).toBe("sat");
  });

  it("has no first or last on a day without service, and the next from the following day", () => {
    const weekdays = wire([route([trip("t1", "wk", [5 * H + 1800, 5 * H + 2100, 5 * H + 2400])])]);
    const r = lineDepartures({ ...query, wire: weekdays, nowUnix: at(20261213, 10 * H) });
    expect(r.first).toBeUndefined();
    expect(r.last).toBeUndefined();
    expect(r.next.map((d) => d.unix)).toEqual([20261214, 20261215, 20261216, 20261217].map((d) => at(d, 5 * H + 1800)));
  });

  it("keeps to the direction shown, by direction_id or else by headsign", () => {
    const both = wire([route([
      trip("out", "wk", [6 * H, 6 * H + 300, 6 * H + 600]),
      trip("back", "wk", [7 * H, 7 * H + 300, 7 * H + 600], { directionId: 1, headsign: "Depot" }),
    ])]);
    const now = at(20261210, 5 * H);
    expect(sameDay(lineDepartures({ ...query, wire: both, nowUnix: now }), 20261210).map((d) => d.tripId)).toEqual(["out"]);
    const noIds = wire([route([
      trip("out", "wk", [6 * H, 6 * H + 300, 6 * H + 600], { directionId: undefined }),
      trip("back", "wk", [7 * H, 7 * H + 300, 7 * H + 600], { directionId: undefined, headsign: "Depot" }),
    ])]);
    expect(lineDepartures({ ...query, gtfsDirectionId: undefined, headsign: "Depot", wire: noIds, nowUnix: now, count: 1 }).next
      .map((d) => d.tripId)).toEqual(["back"]);
  });

  it("reads each stop pattern at its own position, skips arrivals and no-pickup stops", () => {
    const r = lineDepartures({
      ...query,
      stopId: "b",
      wire: wire([
        route([trip("main", "wk", [6 * H, 6 * H + 300, 6 * H + 600])]),
        route([trip("short", "wk", [7 * H, 7 * H + 120])], ["x", "b"]),
        route([trip("nopick", "wk", [8 * H, 8 * H + 300, 8 * H + 600], { pickupTypes: [0, 1, 0] })]),
        route([trip("skip", "wk", [9 * H, -1, 9 * H + 600])]),
      ]),
      nowUnix: at(20261210, 5 * H),
    });
    expect(r.first?.tripId).toBe("main");
    expect(r.last?.tripId).toBe("main");
    expect(r.next[1]!.unix).toBe(at(20261211, 6 * H + 300));
  });

  it("expands headway windows from the template trip", () => {
    const r = lineDepartures({
      ...query,
      stopId: "b",
      wire: wire([route([trip("f", "wk", [6 * H, 6 * H + 300, 6 * H + 600], { ptbTripIdx: 7 })])], {
        frequencies: [{ tripIdx: 7, startSecs: 6 * H, endSecs: 7 * H, headwaySecs: 900, exactTimes: 0 }],
      }),
      nowUnix: at(20261210, 6 * H + 600),
      count: 10,
    });
    expect(hhmm(r.first!.unix)).toBe("06:05");
    expect(hhmm(r.last!.unix)).toBe("06:50");
    expect(sameDay(r, 20261210).map((d) => hhmm(d.unix))).toEqual(["06:20", "06:35", "06:50"]);
    expect(r.next.every((d) => d.approx)).toBe(true);
  });
});
