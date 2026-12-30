import type { RoutingBundleData, RoutingBundleTrip } from "@pt/shared";
import { expect, it } from "vitest";
import { packCatalog, unpackCatalog } from "./catalogMessage.ts";

const trip = (tripId: string, fields: Partial<RoutingBundleTrip> = {}): RoutingBundleTrip =>
  ({ tripId, serviceId: "wk", headsign: "Stotis", departureSecs: Int32Array.of(60, -1, 180), ...fields });

function catalog(): RoutingBundleData {
  const route = { shortName: "1", mode: "BUS" as const, stopIds: ["a", "b", "c"] };
  return {
    version: 2,
    meta: { generatedAt: "2026-12-30T00:00:00Z", cityId: "x" },
    stops: [{ id: "a", name: "A", lat: 1, lon: 2 }],
    calendar: [],
    routes: [
      { ...route, id: "r1", trips: [
        trip("", { directionId: 0, ptbTripIdx: 0, wheelchairAccessible: 0, bikesAllowed: 2, shapeId: "" }),
        trip("t\n2 ąž", { directionId: 1, pickupTypes: [0, 0, 1], dropOffTypes: [1, 0, 0], dwellSecs: [0, 30, 0] }),
        trip("t3", { headsign: "", pickupTypes: [0, 0, 1], dwellSecs: [0, 3, 0] }),
      ] },
      { ...route, id: "empty", trips: [] },
      { ...route, id: "r2", trips: [trip("t4", { departureSecs: Int32Array.of(5) }), trip("t5", { pickupTypes: [0, 0, 1] })] },
    ],
  };
}

/** Views into buffers of different lengths never count as equal. */
const plain = (data: RoutingBundleData) => ({
  ...data,
  routes: data.routes.map((route) => ({
    ...route, trips: route.trips.map((it) => ({ ...it, departureSecs: Array.from(it.departureSecs) })),
  })),
});

it("brings the timetable to the page unchanged", () => {
  const { message, transfer } = packCatalog(catalog());
  const received = unpackCatalog(structuredClone(message, { transfer }));
  expect(plain(received)).toEqual(plain(catalog()));
});

it("sends a list that trips share once", () => {
  expect(packCatalog(catalog()).message.lists).toEqual([[0, 30, 0], [0, 0, 1], [1, 0, 0], [0, 3, 0]]);
});
