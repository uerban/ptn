import { describe, expect, it } from "vitest";
import type { Itinerary, Leg } from "@pt/shared";
import { isOnBoard, journeyProblem, type JourneyState } from "../../src/services/journeyProblem.ts";

const NOW = Date.parse("2026-06-01T09:00:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const place = (name: string) => ({ name, stopId: name, location: { lat: 0, lon: 0 } });
const leg = (mode: string, from: number, to: number, extra: Partial<Leg> = {}) => ({
  mode, from: place("a"), to: place("b"), departureTime: at(from), arrivalTime: at(to), durationSeconds: (to - from) * 60,
  ...(mode === "WALK" ? {} : { tripId: `t${from}` }), ...extra }) as Leg;
const trip = (...legs: Leg[]) => ({ legs }) as Itinerary;
const state = (over: Partial<JourneyState> = {}, delays: Record<string, object> = {}): JourneyState => ({
  nowMs: NOW, remainingFraction: 1, delayOf: (id) => (delays[id] as never) ?? null, ...over });

describe("journeyProblem", () => {
  const journey = trip(leg("WALK", 0, 5), leg("BUS", 6, 20), leg("WALK", 20, 23), leg("BUS", 25, 40));

  it("is null while every ride can be taken", () => {
    expect(journeyProblem(journey, 0, state())).toBeNull();
  });

  it("finds the first ride the walk is too late for, and counts only the walk left", () => {
    const late = state({ nowMs: NOW + 3 * 60_000 });
    expect(journeyProblem(journey, 0, late)).toMatchObject({ kind: "missed", ride: { tripId: "t6" } });
    expect(journeyProblem(journey, 0, { ...late, remainingFraction: 0.5 })).toBeNull();
    expect(journeyProblem(journey, 0, { ...late, runSpeedRatio: 2 })).toBeNull();
  });

  it("finds a change lost to a late ride or to an early connection", () => {
    const aboard = { nowMs: NOW + 10 * 60_000 };
    expect(journeyProblem(journey, 1, state(aboard))).toBeNull();
    expect(journeyProblem(journey, 1, state(aboard, { t6: { delaySeconds: 180 } }))).toMatchObject({ kind: "missed", ride: { tripId: "t25" } });
    expect(journeyProblem(journey, 1, state(aboard, { t25: { delaySeconds: -180 } }))).toMatchObject({ kind: "missed", ride: { tripId: "t25" } });
    expect(journeyProblem(journey, 1, state(aboard, { t6: { delaySeconds: 180 }, t25: { delaySeconds: 180 } }))).toBeNull();
  });

  it("does not count a delay the plan already carries twice", () => {
    const planned = trip(leg("BUS", 6, 20, { appliedDelaySeconds: 180 }), leg("BUS", 22, 40));
    expect(journeyProblem(planned, 0, state({}, { t6: { delaySeconds: 180 } }))).toBeNull();
  });

  it("reports a ride that is not running, but not the one the rider is on", () => {
    expect(journeyProblem(journey, 0, state({}, { t25: { delaySeconds: 0, cancelled: true } }))).toMatchObject({ kind: "not-running" });
    expect(journeyProblem(journey, 0, state({}, { t25: { delaySeconds: 0, deleted: true } }))).toMatchObject({ kind: "not-running" });
    expect(journeyProblem(journey, 1, state({ nowMs: NOW + 7 * 60_000 }, { t6: { delaySeconds: 0, cancelled: true } }))).toBeNull();
  });

  it("cannot miss a vehicle the rider stays on, or a line that only has an interval", () => {
    for (const extra of [{ inSeat: true }, { approximate: true }]) {
      expect(journeyProblem(trip(leg("BUS", 0, 20), leg("BUS", 19, 40, extra)), 0, state())).toBeNull();
    }
  });
});

it("is on board only after the live departure of a ride", () => {
  const bus = leg("BUS", 1, 20);
  const { delayOf } = state({}, { t1: { delaySeconds: 120 } });
  expect(isOnBoard(bus, NOW + 2 * 60_000, () => null)).toBe(true);
  expect(isOnBoard(bus, NOW + 2 * 60_000, delayOf)).toBe(false);
  expect(isOnBoard(leg("WALK", 0, 5), NOW + 60_000, () => null)).toBe(false);
});
