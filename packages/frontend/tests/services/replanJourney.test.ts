import { describe, expect, it } from "vitest";
import type { Leg } from "@pt/shared";
import type { RaptorIndex } from "../../src/services/raptorIndex.ts";
import { boardingStops, replanHolds, stopsAhead } from "../../src/services/replanJourney.ts";

const NOW = Date.parse("2026-06-01T09:00:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const min = (n: number) => NOW + n * 60_000;

// One trip: a 0, b 5, c 10 (no getting off), d 15, e 20; the rider planned a to d.
const pattern = { id: "r", stopIds: ["a", "b", "c", "d", "e"], trips: [
  { tripId: "t", departureSecs: [0, 300, 600, 900, 1200], dropOffTypes: [0, 0, 1, 0, 0] }] };
const index = {
  routes: [], routeIdToIdx: new Map(), patterns: [pattern], patternsAtStop: new Map([["a", [0]]]),
  footTransfers: { stopIds: ["b", "d", "x"], stopIdToIdx: new Map([["b", 0], ["d", 1], ["x", 2]]),
    offsets: new Uint32Array([0, 1, 2, 2]), neighborIx: new Uint32Array([2, 2]), walkSecs: new Uint32Array([240, 30]) },
} as unknown as RaptorIndex;
const ride = { mode: "BUS", routeId: "r", tripId: "t", departureTime: at(0), arrivalTime: at(15), durationSeconds: 900,
  from: { name: "A", stopId: "a", location: { lat: 0, lon: 0 } }, to: { name: "D", stopId: "d", location: { lat: 0, lon: 0 } },
  boardStopIdx: 0, alightStopIdx: 3, patternStopIds: pattern.stopIds } as Leg;

describe("stopsAhead", () => {
  it("lists the stops the rider can still get off at, past the planned one too", () => {
    expect(stopsAhead(ride, index, min(1), () => null).map((s) => s.stopId)).toEqual(["b", "d", "e"]);
    expect(stopsAhead(ride, index, min(4.5), () => null).map((s) => s.stopId)).toEqual(["d", "e"]);
  });

  it("moves them by the live delay and keeps the planned time apart", () => {
    const [first] = stopsAhead(ride, index, min(4.5), () => ({ delaySeconds: 120 }));
    expect(first).toMatchObject({ stopId: "b", plannedMs: min(5), liveMs: min(7) });
  });

  it("gives none when the timetable no longer has the trip", () => {
    expect(stopsAhead({ ...ride, tripId: "other" }, index, NOW, () => null)).toEqual([]);
  });
});

it("reaches each boarding stop by the earliest way, with time to change", () => {
  const stops = boardingStops(stopsAhead(ride, index, min(1), () => null), index, 1.25, 60);
  expect(stops.get("b")).toMatchObject({ walkSecs: 0, readyMs: min(6) });
  expect(stops.get("x")).toMatchObject({ from: { stopId: "b" }, walkSecs: 240, readyMs: min(9) });
  expect(boardingStops(stopsAhead(ride, index, min(1), () => null), index, 0.625, 60).get("x")?.readyMs).toBe(min(13));
});

it("no longer offers to get off at a stop that has been passed", () => {
  const plan = { legIndex: 0, itinerary: { legs: [ride] } as never };
  const state = (nowMs: number) => ({ nowMs, remainingFraction: 1, delayOf: () => null });
  expect(replanHolds(plan, state(min(14)))).toBe(true);
  expect(replanHolds(plan, state(min(15)))).toBe(false);
});
