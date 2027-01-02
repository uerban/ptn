import { describe, expect, it } from "vitest";
import type { Itinerary, Leg } from "@pt/shared";
import type { RaptorIndex } from "../../src/services/raptorIndex.ts";
import { transferRouteScopedKey } from "../../src/services/transferRuleKeys.ts";
import { rideAlternatives } from "../../src/services/rideAlternatives.ts";

const MIDNIGHT = Date.parse("2026-06-01T00:00:00Z");
const ms = (min: number) => MIDNIGHT + min * 60_000;
const at = (min: number) => new Date(ms(min)).toISOString();
const place = (stopId: string) => ({ name: stopId, stopId, location: { lat: 0, lon: 0 } });
const leg = (mode: string, from: string, to: string, dep: number, arr: number, extra: Partial<Leg> = {}) => ({
  mode, from: place(from), to: place(to), departureTime: at(dep), arrivalTime: at(arr), durationSeconds: (arr - dep) * 60, ...extra }) as Leg;
const trips = (...rows: [id: string, ...mins: number[]][]) => rows.map(([tripId, ...mins]) =>
  ({ tripId, serviceId: "s", headsign: "H", departureSecs: mins.map((min) => min < 0 ? -1 : min * 60) }));
type Line = { id: string; stopIds: string[]; trips: object[]; shortName?: string; mode?: string };

/** The rider rides 1 from a to b, changes to 10 towards d, and to 3 at d. */
const rides = [leg("BUS", "a", "b", 600, 610, { routeId: "1", tripId: "1a", routeShortName: "1" }),
  leg("BUS", "b", "d", 615, 625, { routeId: "10", tripId: "10a", routeShortName: "10" }),
  leg("BUS", "d", "e", 635, 640, { routeId: "3", tripId: "3a", routeShortName: "3" })];
const journey = (legs: Leg[]) => ({ legs, departureTime: legs[0].departureTime, arrivalTime: legs.at(-1)!.arrivalTime,
  durationSeconds: 0, transfers: 1, walkingDistanceMeters: 0 }) as Itinerary;

function options(lines: Line[], { legs = rides, current = 0, ride = 1, now = 595, delays = {}, limits = {}, index = {} }: {
  legs?: Leg[]; current?: number; ride?: number; now?: number;
  delays?: Record<string, { delaySeconds: number; cancelled?: boolean }>; limits?: object; index?: object } = {}) {
  const patterns = lines.map((line) => ({ shortName: line.id, mode: "BUS", ...line }));
  const patternsAtStop = new Map<string, number[]>();
  patterns.forEach((p, i) => new Set(p.stopIds).forEach((id) => patternsAtStop.set(id, [...patternsAtStop.get(id) ?? [], i])));
  const timetable = { patterns, patternsAtStop, services: new Map([["s", { serviceId: "s", days: Array(7).fill(true), startDate: "20260101", endDate: "20261231", exceptions: {} }]]), ...index };
  return rideAlternatives(journey(legs), current, ride, timetable as unknown as RaptorIndex,
    { nowMs: ms(now), remainingFraction: 1, delayOf: (id) => delays[id] ?? null },
    { feedTz: "UTC", minTransferSecs: 120, excludedModes: [], excludedRouteIds: [], ...limits });
}
const lineIds = (found: ReturnType<typeof options>) => found.map(({ ride }) => ride.tripId);
const twelve = (...rows: [string, ...number[]][]): Line => ({ id: "12", stopIds: ["b", "c", "d"], trips: trips(...rows) });

describe("rideAlternatives", () => {
  it("offers the trip that arrives first after the rider can change", () => {
    const [found, ...more] = options([twelve(["early", 611, 615, 620], ["first", 612, 616, 622], ["second", 618, 622, 628])]);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ departureMs: ms(612), arrivalMs: ms(622), ride: {
      tripId: "first", boardStopIdx: 0, alightStopIdx: 2, intermediateStops: 1, departureTime: at(612), arrivalTime: at(622) } });
    expect(found.itinerary.legs.map((l) => l.tripId)).toEqual(["1a", "first", "3a"]);
    expect(found.itinerary.arrivalTime).toBe(at(640));
  });

  it("leaves enough time for the next change", () => {
    expect(lineIds(options([twelve(["fits", 620, 625, 633])]))).toEqual(["fits"]);
    expect(options([twelve(["tight", 620, 625, 634])])).toEqual([]);
  });

  it("follows live delays of both rides and of the line offered", () => {
    const lines = [twelve(["first", 612, 616, 622], ["second", 618, 622, 628])];
    expect(lineIds(options(lines, { delays: { "1a": { delaySeconds: 240 } } }))).toEqual(["second"]);
    expect(options(lines, { delays: { first: { delaySeconds: 180 } } })[0]).toMatchObject({ departureMs: ms(615), ride: { departureTime: at(612) } });
    expect(lineIds(options(lines, { delays: { first: { delaySeconds: 0, cancelled: true } } }))).toEqual(["second"]);
    // A late bus the timetable says has left is still to come.
    expect(lineIds(options([twelve(["late", 608, 612, 618])], { delays: { late: { delaySeconds: 300 } } }))).toEqual(["late"]);
  });

  it("offers a line that arrives a little later when no change follows, and moves the last walk", () => {
    const legs = [rides[1], leg("WALK", "d", "home", 625, 629)];
    const at5 = { legs, ride: 0, now: 610 };
    const [found] = options([twelve(["later", 618, 622, 630])], at5);
    expect(found.itinerary).toMatchObject({ arrivalTime: at(634), durationSeconds: 19 * 60, legs: [{}, { departureTime: at(630), arrivalTime: at(634) }] });
    expect(options([twelve(["much", 620, 624, 631])], at5)).toEqual([]);
  });

  it("counts the walk to the stop from now, and not before the chosen leave time", () => {
    const legs = [leg("WALK", "home", "b", 605, 610), rides[1]];
    const lines = [twelve(["first", 609, 612, 618], ["second", 611, 615, 620], ["third", 614, 618, 624])];
    expect(lineIds(options(lines, { legs, now: 595 }))).toEqual(["second"]);
    expect(lineIds(options(lines, { legs, now: 608 }))).toEqual(["third"]);
  });

  it("keeps to what the rider and the feed allow", () => {
    const lines = [twelve(["first", 612, 616, 622])];
    expect(options(lines, { limits: { excludedRouteIds: ["12"] } })).toEqual([]);
    expect(options(lines, { limits: { excludedModes: ["BUS"] } })).toEqual([]);
    expect(options(lines, { index: { transferRulesRouteScoped: new Map([[transferRouteScopedKey("b", "b", "1", "12"), { type: 3 }]]) } })).toEqual([]);
    for (const types of [{ pickupTypes: [1, 0, 0] }, { dropOffTypes: [0, 0, 1] }]) {
      expect(options([{ ...lines[0], trips: lines[0].trips.map((trip) => ({ ...trip, ...types })) }])).toEqual([]);
    }
    expect(options([{ ...lines[0], trips: lines[0].trips.map((trip) => ({ ...trip, ptbTripIdx: 4 })) }], { index: { frequenciesByTrip: new Map([[4, []]]) } })).toEqual([]);
  });

  it("offers neither the same line, the other direction, nor a trip that skips a stop", () => {
    expect(options([{ ...twelve(["x", 612, 616, 622]), id: "10-night", shortName: "10" }])).toEqual([]);
    expect(options([{ ...twelve(["x", 612, 616, 622]), stopIds: ["d", "c", "b"] }])).toEqual([]);
    expect(options([twelve(["x", 612, 616, -1])])).toEqual([]);
  });

  it("gives at most three lines, the first to leave first", () => {
    const line = (id: string, dep: number): Line => ({ id, stopIds: ["b", "d"], trips: trips([id, dep, dep + 8]) });
    expect(lineIds(options([line("20", 616), line("21", 613), line("22", 618), line("23", 614)]))).toEqual(["21", "23", "20"]);
  });

  it("has nothing for a ride that has left, is behind, or is part of one vehicle's run", () => {
    const lines = [twelve(["first", 612, 616, 622], ["second", 618, 622, 628])];
    expect(options(lines, { current: 1, now: 616 })).toEqual([]);
    expect(options(lines, { current: 2, now: 612 })).toEqual([]);
    for (const extra of [{ inSeat: true }, { approximate: true }]) expect(options(lines, { legs: [rides[0], { ...rides[1], ...extra }, rides[2]] })).toEqual([]);
    expect(options(lines, { legs: [rides[0], rides[1], { ...rides[2], inSeat: true }] })).toEqual([]);
  });
});
