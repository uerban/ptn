import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { db } from "../../src/db/index.ts";
import type { BaseEndpoint, RoutingBundleData } from "@pt/shared";
import {
  installPtbCatalogFetch,
  ptbCatalogState,
  resetPtbCatalogState,
} from "../helpers/ptbCatalog.ts";

const mockData: RoutingBundleData = {
  stops: [
    { id: "s1", name: "Stop A", lat: 54.68, lon: 25.28 },
    { id: "s2", name: "Stop B", lat: 54.69, lon: 25.28 },
  ],
  routes: [{
    id: "r1", shortName: "1", mode: "BUS", stopIds: ["s1", "s2"],
    trips: [{ tripId: "t1", serviceId: "svc1", headsign: "Centre", departureSecs: [28800, 28920] }],
  }],
  calendar: [{
    serviceId: "svc1", days: [true, true, true, true, true, true, true],
    startDate: "20250101", endDate: "20271231", exceptions: {},
  }],
  meta: { generatedAt: new Date().toISOString(), cityId: "vilnius" },
};

vi.mock("../../src/services/api.ts", () => ({
  api: {
    plan: vi.fn(),
  },
}));

vi.mock("../../src/services/ptbCatalogWorkerClient.ts", async () => {
  const { ptbCatalogState } = await import("../helpers/ptbCatalog.ts");
  return { warmPtbCatalogWorker: () => {}, decodePtbCatalogInWorker: async () => ptbCatalogState.wire };
});

beforeEach(async () => {
  resetPtbCatalogState();
  ptbCatalogState.wire = mockData;
  installPtbCatalogFetch();
  await db.delete();
  await db.open();
  const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
  useGtfsDataStore.setState({ raptorIndex: null, loadedCityId: null, syncing: false, error: null });
  const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
  useRoutingStore.setState({ results: [], error: null, loading: false });
});

afterEach(async () => {
  const {walkGraphClient} = await import("../../src/services/walkGraphClient.ts");
  expect(walkGraphClient.hasActiveSearch()).toBe(false);
});

describe("findJourneysOnDevice", () => {
  it("plans without touching the list, its errors or the server", async () => {
    const { api } = await import("../../src/services/api.ts");
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    const { findJourneysOnDevice, useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const { SearchOrchestrator } = await import("../../src/services/searchOrchestrator.ts");
    await useGtfsDataStore.getState().init("vilnius");
    const journeys = [{ departureSecs: 1 }] as never;
    const search = vi.spyOn(SearchOrchestrator.prototype, "search").mockResolvedValue(journeys);
    const endpoint: BaseEndpoint = { kind: "stop", stopId: "s1", name: "Stop A", lat: 54.68, lon: 25.28 };
    const shown = { results: [], error: "shown", loading: true };
    useRoutingStore.setState({ ...shown, backendAssist: true });
    try {
      expect(await findJourneysOnDevice(endpoint, endpoint, new Date(), new AbortController().signal)).toBe(journeys);
      expect(useRoutingStore.getState()).toMatchObject(shown);
      expect(api.plan).not.toHaveBeenCalled();
    } finally {
      search.mockRestore();
      useRoutingStore.setState({ backendAssist: false });
    }
  });
});

describe("useRoutingStore.search", () => {
  it("releases the walking graph when a search is given up on before it settles", async () => {
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const { SearchOrchestrator } = await import("../../src/services/searchOrchestrator.ts");
    const { walkGraphClient } = await import("../../src/services/walkGraphClient.ts");
    await useGtfsDataStore.getState().init("vilnius");
    let complete!: () => void;
    const search = vi.spyOn(SearchOrchestrator.prototype, "search").mockImplementation(() => new Promise(resolve => { complete = () => resolve([]); }));
    const endpoint: BaseEndpoint = { kind: "stop", stopId: "s1", name: "Stop A", lat: 54.68, lon: 25.28 };
    const controller = new AbortController();
    try {
      const pending = useRoutingStore.getState().search(endpoint, endpoint, new Date(), {signal: controller.signal});
      await vi.waitFor(() => expect(search).toHaveBeenCalledOnce());
      expect(walkGraphClient.hasActiveSearch()).toBe(true);
      controller.abort();
      expect(walkGraphClient.hasActiveSearch()).toBe(false);
      complete();
      await expect(pending).rejects.toThrow();
      expect(walkGraphClient.hasActiveSearch()).toBe(false);
    } finally { search.mockRestore(); }
  });

  it("rejects a foreign resident index before the city lifecycle effect runs", async () => {
    const {useGtfsDataStore} = await import("../../src/stores/gtfsDataStore.ts");
    const {useCityStore} = await import("../../src/stores/cityStore.ts");
    const {useRoutingStore} = await import("../../src/stores/routingStore.ts");
    const {SearchOrchestrator} = await import("../../src/services/searchOrchestrator.ts");
    await useGtfsDataStore.getState().init("vilnius");
    const original = useCityStore.getState().activeCity;
    const search = vi.spyOn(SearchOrchestrator.prototype, "search").mockResolvedValue([]);
    try {
      useCityStore.setState({activeCity: {...original, id: "other"}});
      const group: BaseEndpoint = {kind: "stopGroup", stopIds: ["s1"], lat: 54.68, lon: 25.28, label: "Reused id"};
      await useRoutingStore.getState().search(group, group, new Date());
      expect(search).not.toHaveBeenCalled();
      expect(useRoutingStore.getState().error).toMatch(/GTFS data not loaded/);
      expect(useRoutingStore.getState().results).toEqual([]);
    } finally {useCityStore.setState({activeCity: original}); search.mockRestore();}
  });

  it("drops the outcome of a replaced or cancelled search", async () => {
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const { SearchOrchestrator } = await import("../../src/services/searchOrchestrator.ts");
    const { StaleWasmInitError } = await import("../../src/services/raptorWasm.ts");
    await useGtfsDataStore.getState().init("vilnius");
    const from: BaseEndpoint = { kind: "stop", stopId: "s1", name: "Stop A", lat: 54.68, lon: 25.28 };
    const to: BaseEndpoint = { kind: "stop", stopId: "s2", name: "Stop B", lat: 54.69, lon: 25.28 };
    const settle: { resolve: (value: never[]) => void; reject: (error: Error) => void }[] = [];
    const search = vi.spyOn(SearchOrchestrator.prototype, "search").mockImplementation(() =>
      new Promise((resolve, reject) => { settle.push({ resolve, reject }); }));
    try {
      const store = useRoutingStore.getState();
      const replaced = store.search(from, to, new Date());
      const cancelled = new AbortController();
      const current = store.search(from, to, new Date(), { signal: cancelled.signal });
      await vi.waitFor(() => expect(settle).toHaveLength(2));
      settle[0].reject(new Error("late failure"));
      await expect(replaced).rejects.toBeInstanceOf(StaleWasmInitError);
      expect(useRoutingStore.getState()).toMatchObject({ loading: true, error: null });
      cancelled.abort();
      settle[1].reject(new Error("Aborted"));
      await expect(current).rejects.toBeInstanceOf(StaleWasmInitError);
      expect(useRoutingStore.getState()).toMatchObject({ loading: false, error: null, engineError: null });
    } finally { search.mockRestore(); }
  });

  it("accepts BaseEndpoint for origin/destination", async () => {
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    await useGtfsDataStore.getState().init("vilnius");

    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const store = useRoutingStore.getState();

    const origin: BaseEndpoint = {
      kind: "stop", stopId: "s1", name: "Stop A", lat: 54.68, lon: 25.28,
    };
    const destination: BaseEndpoint = {
      kind: "mappoint", lat: 54.69, lon: 25.28,
    };

    await expect(store.search(origin, destination, new Date("2026-04-13T08:00:00Z"))).resolves.toBeUndefined();

    const state = useRoutingStore.getState();
    expect(state.loading).toBe(false);
    // Either results populated or an error populated — not a type-level failure.
    expect(Array.isArray(state.results)).toBe(true);
  });

  it("short-circuits when raptorIndex not loaded", async () => {
    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const store = useRoutingStore.getState();

    const origin: BaseEndpoint = { kind: "mappoint", lat: 54.68, lon: 25.28 };
    const destination: BaseEndpoint = { kind: "mappoint", lat: 54.69, lon: 25.28 };

    await store.search(origin, destination, new Date());
    expect(useRoutingStore.getState().error).toMatch(/GTFS data not loaded/);
  });

  it("sets an error when origin cannot be resolved to any stop", async () => {
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    await useGtfsDataStore.getState().init("vilnius");

    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const store = useRoutingStore.getState();

    const origin: BaseEndpoint = { kind: "mappoint", lat: 0, lon: 0 };
    const destination: BaseEndpoint = { kind: "mappoint", lat: 54.68, lon: 25.28 };

    await store.search(origin, destination, new Date("2026-04-13T08:00:00Z"));
    const state = useRoutingStore.getState();
    expect(state.error).toBeTruthy();
    expect(state.results).toEqual([]);
  });

  it("forwards stopGroup member ids as originStopIds/destStopIds to the orchestrator", async () => {
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    await useGtfsDataStore.getState().init("vilnius");

    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const { SearchOrchestrator } = await import("../../src/services/searchOrchestrator.ts");

    // Spy on the prototype so we capture the query passed to the orchestrator
    // without running a full search. `resolveToEntryStops` forces every
    // stopGroup member to walkSecs:0 regardless of radius, so the empty-guard
    // in routingStore passes with these arbitrary member ids and the
    // orchestrator.search call is reached.
    const searchSpy = vi
      .spyOn(SearchOrchestrator.prototype, "search")
      .mockResolvedValue([]);

    const origin = {
      kind: "stopGroup", stopIds: ["A", "B"], lat: 54.7, lon: 25.3, label: "G",
    } as const;
    const destination = {
      kind: "stopGroup", stopIds: ["C"], lat: 54.71, lon: 25.31, label: "H",
    } as const;

    await useRoutingStore.getState().search(origin, destination, new Date("2026-04-13T08:00:00Z"));

    expect(searchSpy).toHaveBeenCalledTimes(1);
    const query = searchSpy.mock.calls[0][0];
    expect(query.originStopIds).toEqual(["A", "B"]);
    expect(query.destStopIds).toEqual(["C"]);

    searchSpy.mockRestore();
  });

  it("leaves originStopIds/destStopIds undefined and keeps the singular originStopId for a non-group endpoint", async () => {
    const { useGtfsDataStore } = await import("../../src/stores/gtfsDataStore.ts");
    await useGtfsDataStore.getState().init("vilnius");

    const { useRoutingStore } = await import("../../src/stores/routingStore.ts");
    const { SearchOrchestrator } = await import("../../src/services/searchOrchestrator.ts");

    const searchSpy = vi
      .spyOn(SearchOrchestrator.prototype, "search")
      .mockResolvedValue([]);

    const origin: BaseEndpoint = {
      kind: "stop", stopId: "s1", name: "Stop A", lat: 54.68, lon: 25.28,
    };
    const destination: BaseEndpoint = { kind: "mappoint", lat: 54.69, lon: 25.28 };

    await useRoutingStore.getState().search(origin, destination, new Date("2026-04-13T08:00:00Z"));

    expect(searchSpy).toHaveBeenCalledTimes(1);
    const query = searchSpy.mock.calls[0][0];
    // The plural list stays undefined for non-group endpoints …
    expect(query.originStopIds).toBeUndefined();
    expect(query.destStopIds).toBeUndefined();
    // … and the singular stop path is not regressed.
    expect(query.originStopId).toBe("s1");

    searchSpy.mockRestore();
  });
});
