import { describe, it, expect, vi } from "vitest";
import {
  resolveUpcomingStops,
  resolveConnectingDepartures,
} from "../../src/hooks/useRiderDashboardData.ts";
import type { UpcomingStop, ConnectingDeparture } from "@pt/shared";
import type { RaptorIndex } from "../../src/services/raptorIndex.ts";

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
  const mockRaptorIndex: RaptorIndex = {
    routes: ["r1", "r2"].map(id => ({ id, shortName: id, mode: "BUS", stopIds: [], trips: [] })),
    routeIdToIdx: new Map(), services: new Map(), routesAtStop: new Map([["s3", [0, 1]], ["s4", [0, 1]]]),
  };
  const getDeparture = vi.fn().mockReturnValue({ minutesUntil: 5, routeShortName: "R1", headsign: "Destination" });

  it("returns connecting departures for upcoming stops", () => {
    const upcomingStops: UpcomingStop[] = [
      { name: "Stop A", id: "s3" },
      { name: "Stop B", id: "s4" },
    ];
    const result = resolveConnectingDepartures(
      upcomingStops,
      "route_1", // exclude current route
      mockRaptorIndex,
      getDeparture
    );
    expect(result).toHaveLength(2);
    result.forEach((c: ConnectingDeparture[]) => expect(c).toHaveLength(2));
  });

  it("keeps a restricted stop in the sequence but skips its departure lookup", () => {
    const reader = vi.fn().mockReturnValue({ minutesUntil: 5, routeShortName: "R1", headsign: "Destination" });
    const stops = [
      { name: "Restricted", id: "s3", alightingRestricted: true },
      { name: "Permitted", id: "s3" },
    ];
    const result = resolveConnectingDepartures(stops, "r1", mockRaptorIndex, reader);
    expect(result.map(connection => connection.length)).toEqual([0, 1]);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader.mock.calls[0][1]).toBe(stops[1]);
  });

  it("excludes the current route from connections", () => {
    const upcomingStops: UpcomingStop[] = [{ name: "Stop A", id: "s3" }];
    const singleRouteIndex = {
      ...mockRaptorIndex,
      routes: [{ ...mockRaptorIndex.routes[0], id: "route_1" }],
      routesAtStop: new Map([["s3", [0]]]), // only current route
    };
    const result = resolveConnectingDepartures(
      upcomingStops,
      "route_1",
      singleRouteIndex,
      getDeparture
    );
    // Should have no connections since the only route is excluded
    expect(result.every(c => c.length === 0)).toBe(true);
  });
});
