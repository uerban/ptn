import { describe, it, expect, vi } from "vitest";
import {
  resolveUpcomingStops,
  resolveConnectingDepartures,
} from "../../src/hooks/useRiderDashboardData.ts";
import type { UpcomingStop, ConnectionAtStop } from "@pt/shared";

describe("resolveUpcomingStops", () => {
  const stops: UpcomingStop[] = [
    { id: "s2", name: "Stop B" }, { id: "s3", name: "Stop C" }, { id: "s4", name: "Stop D" },
  ];
  it("returns only the remaining occurrences of the selected ride", () => {
    expect(resolveUpcomingStops(stops, 2)).toEqual(stops.slice(1));
    expect(resolveUpcomingStops(stops, 1)).toEqual(stops.slice(2));
  });
  it("returns empty when no stops remain", () => {
    expect(resolveUpcomingStops(stops, 0)).toEqual([]);
  });
  it("shows planned stops when live progress is unknown, preserving duplicate occurrences", () => {
    const loop = [...stops, stops[0]];
    expect(resolveUpcomingStops(loop)).toEqual(loop);
    expect(resolveUpcomingStops(loop, 1)).toEqual([stops[0]]);
  });
});

describe("resolveConnectingDepartures", () => {
  const mockRaptorIndex = {
    routesAtStop: vi.fn().mockReturnValue(["r1", "r2"]),
    getRouteShortName: vi.fn().mockImplementation((id: string) => id.toUpperCase()),
    getRouteHeadsign: vi.fn().mockReturnValue("Destination"),
  };

  const mockRtStore = {
    getNextDeparture: vi.fn().mockReturnValue({
      minutesUntil: 5,
      routeShortName: "R1",
      headsign: "Destination",
    }),
  };

  it("returns connecting departures for upcoming stops", () => {
    const upcomingStops: UpcomingStop[] = [
      { name: "Stop A", id: "s3" },
      { name: "Stop B", id: "s4" },
    ];
    const result = resolveConnectingDepartures(
      upcomingStops,
      "route_1", // exclude current route
      mockRaptorIndex,
      mockRtStore
    );
    expect(result.map(c => c.stopId)).toEqual(["s3", "s4"]);
    result.forEach((c: ConnectionAtStop) => {
      expect(c.stopName).toBeDefined();
      expect(Array.isArray(c.departures)).toBe(true);
    });
  });

  it("excludes the current route from connections", () => {
    const upcomingStops: UpcomingStop[] = [{ name: "Stop A", id: "s3" }];
    const singleRouteIndex = {
      ...mockRaptorIndex,
      routesAtStop: vi.fn().mockReturnValue(["route_1"]), // only current route
    };
    const result = resolveConnectingDepartures(
      upcomingStops,
      "route_1",
      singleRouteIndex,
      mockRtStore
    );
    // Should have no connections since the only route is excluded
    expect(result.every((c: ConnectionAtStop) => c.departures.length === 0)).toBe(true);
  });
});
