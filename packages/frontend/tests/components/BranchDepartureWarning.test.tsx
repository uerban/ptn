import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { BranchDepartureWarning } from "../../src/components/RouteResults/shared/BranchDepartureWarning.tsx";
import type { RaptorIndex, RaptorIndexRoute } from "../../src/services/raptorIndex.ts";
import { useGtfsDataStore } from "../../src/stores/gtfsDataStore.ts";
import { makeMixedItinerary } from "../helpers/makeItinerary.ts";

afterEach(() => {
  cleanup();
  useGtfsDataStore.setState({ raptorIndex: null });
});

const base = makeMixedItinerary();
const position = base.legs.findIndex((leg) => leg.mode !== "WALK");
const ride = { ...base.legs[position], routeId: "R", tripId: "planned", headsign: "Vaduvos" };
const itinerary = { ...base, legs: base.legs.map((leg, i) => (i === position ? ride : leg)) };
const departs = Date.parse(ride.departureTime);
const secs = (departs - Date.UTC(...(ride.departureTime.slice(0, 10).split("-").map((n, i) => Number(n) - (i === 1 ? 1 : 0)) as [number, number, number]))) / 1000;

function load(lastStop: string) {
  const pattern = (tripId: string, headsign: string, start: number, end: string): RaptorIndexRoute => ({
    id: "R", shortName: "123", mode: "BUS", stopIds: [ride.from.stopId!, end],
    trips: [{ tripId, headsign, directionId: 1, serviceId: "daily", departureSecs: [start, start + 600] }],
  });
  const patterns = [pattern("planned", "Vaduvos", secs, ride.to.stopId!), pattern("branch", "Riovonys", secs + 300, lastStop)];
  useGtfsDataStore.setState({ raptorIndex: {
    routes: patterns.slice(0, 1), routeIdToIdx: new Map([["R", 0]]), routesAtStop: new Map([[ride.from.stopId!, [0]]]),
    services: new Map([["daily", { serviceId: "daily", days: Array(7).fill(true), startDate: "20200101", endDate: "20991231", exceptions: {} }]]),
    patterns, patternsAtStop: new Map([[ride.from.stopId!, [0, 1]]]),
  } as unknown as RaptorIndex });
}

it("names the later departure that skips the rider's stop", () => {
  load("elsewhere");
  render(<BranchDepartureWarning itinerary={itinerary} nowMs={departs - 60_000} feedTz="UTC" />);
  expect(screen.getByText(/123 toward Vaduvos .* toward Riovonys skips /)).toBeTruthy();
});

it("says nothing when the later departure also stops there, or after boarding time", () => {
  load(ride.to.stopId!);
  const { container, rerender } = render(<BranchDepartureWarning itinerary={itinerary} nowMs={departs - 60_000} feedTz="UTC" />);
  expect(container.textContent).toBe("");
  load("elsewhere");
  rerender(<BranchDepartureWarning itinerary={itinerary} nowMs={departs + 1} feedTz="UTC" />);
  expect(container.textContent).toBe("");
});
