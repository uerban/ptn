import { beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Departure, ServiceNotice } from "@pt/shared";
import { useCityStore } from "../stores/cityStore.ts";
import { useCityDataStore } from "./cityData.ts";
import { useServiceNoticesStore } from "./serviceNoticesStore.ts";
import { useDeparturesNotices, useRouteNotices } from "./useNotices.ts";

const window2026 = [{ start: "2026-12-01T00:00:00Z", end: "2026-12-31T00:00:00Z" }];
const notice = (id: string, extra: Partial<ServiceNotice>): ServiceNotice => ({
  id, kind: "seasonal", free: false, windows: window2026, displayUntil: "2026-12-31",
  source: "https://example.org", ...extra,
} as ServiceNotice);
const xmas = notice("xmas", { routeIds: ["201"] });
const choir = notice("choir", { routeIds: ["201", "1G"], kind: "event" });
const freeDay = notice("free", { city: true, kind: "free", free: true });
const later = notice("later", { routeIds: ["201"], windows: [{ start: "2027-01-10T00:00:00Z", end: "2027-01-11T00:00:00Z" }] });

const departure = (routeId: string, scheduledTime: string) => ({ routeId, tripId: `${routeId}-t`, scheduledTime }) as Departure;

describe("route and departure notices", () => {
  beforeEach(() => {
    const city = useCityStore.getState().activeCity;
    useCityStore.setState({ activeCity: { ...city, id: "vilnius", tz: "Europe/Vilnius" } });
    useServiceNoticesStore.setState({ byCity: { vilnius: [xmas, choir, freeDay, later] } });
    useCityDataStore.setState({ active: null as never });
  });

  it("a line's label names its own running notices, not the city's", () => {
    const { result } = renderHook(() => useRouteNotices("201", Date.parse("2026-12-10T10:00:00Z")));
    expect(result.current.map((n) => n.id)).toEqual(["xmas", "choir"]);
  });

  it("no line, no label", () => {
    const { result } = renderHook(() => useRouteNotices(null, Date.parse("2026-12-10T10:00:00Z")));
    expect(result.current).toEqual([]);
  });

  it("departures collect each covering notice once", () => {
    const deps = [departure("1G", "2026-12-10T10:00:00Z"), departure("1G", "2026-12-10T10:20:00Z"), departure("1G", "2027-02-01T10:00:00Z")];
    const { result } = renderHook(() => useDeparturesNotices(deps));
    expect(result.current.map((n) => n.id)).toEqual(["choir", "free"]);
  });
});
