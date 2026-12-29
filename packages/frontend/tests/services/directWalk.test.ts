import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/services/isochrone.ts", () => ({ findReachableStops: vi.fn() }));
vi.mock("../../src/services/wasmPlanner.ts", () => ({
  planOnDevice: vi.fn(async () => []),
  resolveDepartureOnDevice: vi.fn(async () => ({ serviceDate: "20260330", timeOriginUnix: 0, departureSecs: 28500 })),
}));

import type { RaptorItinerary } from "@pt/shared";
import { DIRECT_WALK_WAIT_MS, LATE_WALK_WAIT_MS, findDirectWalk } from "../../src/services/directWalk.ts";
import { findReachableStops } from "../../src/services/isochrone.ts";
import type { RaptorIndex } from "../../src/services/raptorIndex.ts";
import { SearchOrchestrator, type SearchConfig, type SearchQuery } from "../../src/services/searchOrchestrator.ts";
import type { WalkRoute } from "../../src/services/walkGraphClient.ts";
import { planOnDevice, resolveDepartureOnDevice } from "../../src/services/wasmPlanner.ts";

const origin = { lat: 54.68, lon: 25.28 };
const destination = { lat: 54.68, lon: 25.29 }; // 643 m in a straight line
const street = (distanceMeters: number): WalkRoute => ({ distanceMeters, coords: [[25.28, 54.68], [25.29, 54.68]], steps: [] });

/** Leaves at 08:05, arrives at 08:20. */
const ride: RaptorItinerary = {
  legs: [{ type: "transit", fromStopId: "S1", toStopId: "S2", departSecs: 29100, arriveSecs: 30000,
    routeId: "R1", tripId: "T1", boardStopIdx: 0, alightStopIdx: 1 }],
  boardSecs: 29100, alightSecs: 30000, transfers: 0,
};

function search(config: Partial<SearchConfig>, query: Partial<SearchQuery> = {}) {
  return new SearchOrchestrator({
    raptorIndex: { routes: [], routeIdToIdx: new Map(), routesAtStop: new Map(), services: new Map() } as RaptorIndex,
    allStops: [], getDelay: () => null, feedTz: "Europe/Vilnius",
    osrm: { isReady: () => false, table: vi.fn(), init: vi.fn() } as never,
    walkSpeedMps: 1.25, maxWalkSecs: 900, ...config,
  }).search({ origin, destination, departureTime: new Date("2026-03-30T04:55:00Z"), ranking: "fastest", ...query });
}

function stopsAtBothEnds() {
  vi.mocked(findReachableStops)
    .mockResolvedValueOnce([{ stopId: "S1", walkSecs: 60, distanceMeters: 75 }])
    .mockResolvedValueOnce([{ stopId: "S2", walkSecs: 60, distanceMeters: 75 }]);
  vi.mocked(planOnDevice).mockResolvedValue([ride]);
}

beforeEach(() => {
  vi.mocked(findReachableStops).mockReset().mockResolvedValue([]);
  vi.mocked(planOnDevice).mockReset().mockResolvedValue([]);
  vi.mocked(resolveDepartureOnDevice).mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe("findDirectWalk", () => {
  it("does not ask for a route when even a straight line is too long", async () => {
    const routeFor = vi.fn(async () => street(700));
    expect(await findDirectWalk(origin, destination, 1, 600, routeFor)).toBeNull();
    expect(routeFor).not.toHaveBeenCalled();
  });

  it("drops a street route that is too long, missing, empty or failing", async () => {
    expect(await findDirectWalk(origin, destination, 1, 700, async () => street(701))).toBeNull();
    expect(await findDirectWalk(origin, destination, 1, 700, async () => null)).toBeNull();
    expect(await findDirectWalk(origin, destination, 1, 700, async () => ({ ...street(650), coords: [] }))).toBeNull();
    expect(await findDirectWalk(origin, destination, 1, 700, async () => { throw new Error("offline"); })).toBeNull();
    expect(await findDirectWalk(origin, destination, 1, 700, async () => street(700))).not.toBeNull();
  });
});

describe("a search offers walking the whole way", () => {
  it("ahead of a slower ride, and behind a faster one", async () => {
    stopsAtBothEnds();
    // The ride arrives 1,560 s after the search.
    const near = await search({ directWalkRoute: async () => street(1000) });
    expect(near.map((r) => [!!r.directWalk, r.totalSecs])).toEqual([[true, 800], [false, 1560]]);
    stopsAtBothEnds();
    const far = await search({ directWalkRoute: async () => street(2000) });
    expect(far.map((r) => [!!r.directWalk, r.totalSecs])).toEqual([[false, 1560], [true, 1600]]);
  });

  it("last when the rider wants the least walking", async () => {
    stopsAtBothEnds();
    const results = await search({ directWalkRoute: async () => street(1000) }, { ranking: "least_walking" });
    expect(results.map((r) => !!r.directWalk)).toEqual([false, true]);
  });

  it("without stops nearby, and without waiting for the engine", async () => {
    const [walk, ...rest] = await search({ directWalkRoute: async () => street(1000) });
    expect(rest).toEqual([]);
    expect(walk).toMatchObject({ departureSecs: 28500, arrivalSecs: 29300, totalWalkMeters: 1000, transfers: 0, legs: [] });
    expect(resolveDepartureOnDevice).not.toHaveBeenCalled();
  });

  it("when no ride is found", async () => {
    stopsAtBothEnds();
    vi.mocked(planOnDevice).mockResolvedValue([]);
    expect(await search({ directWalkRoute: async () => street(1000) })).toHaveLength(1);
  });

  it("at the pace of the rider's profile", async () => {
    const [walk] = await search({ directWalkRoute: async () => street(1000), mobilityProfile: "wheelchair" });
    expect(walk.totalSecs).toBeGreaterThan(800);
  });

  it("but not between groups of stops, which have no single place", async () => {
    const directWalkRoute = vi.fn(async () => street(1000));
    expect(await search({ directWalkRoute }, { originStopIds: ["S1", "S9"] })).toEqual([]);
    expect(directWalkRoute).not.toHaveBeenCalled();
  });

  it("and shows the rides alone when the walking route is slow", async () => {
    vi.useFakeTimers();
    stopsAtBothEnds();
    const results = search({ directWalkRoute: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(DIRECT_WALK_WAIT_MS);
    expect((await results).map((r) => !!r.directWalk)).toEqual([false]);
  });

  it("after the rides, when the page can add it and the route comes late", async () => {
    vi.useFakeTimers();
    stopsAtBothEnds();
    let found!: (route: WalkRoute) => void;
    const onLateWalk = vi.fn();
    const results = search({ directWalkRoute: () => new Promise((resolve) => { found = resolve; }), onLateWalk });
    await vi.advanceTimersByTimeAsync(LATE_WALK_WAIT_MS);
    expect((await results).map((r) => !!r.directWalk)).toEqual([false]);
    expect(onLateWalk).not.toHaveBeenCalled();
    found(street(1000));
    await vi.advanceTimersByTimeAsync(0);
    expect(onLateWalk).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ totalWalkMeters: 1000, legs: [] }));
  });

  it("only once, ranked with the rides, when the route comes in time", async () => {
    stopsAtBothEnds();
    const onLateWalk = vi.fn();
    const results = await search({ directWalkRoute: async () => street(1000), onLateWalk });
    expect(results.map((r) => !!r.directWalk)).toEqual([true, false]);
    expect(onLateWalk).not.toHaveBeenCalled();
  });
});
