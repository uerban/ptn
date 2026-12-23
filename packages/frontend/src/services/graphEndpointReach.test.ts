import { beforeEach, expect, it, vi } from "vitest";
import { WalkGraphUnavailableError } from "./walkGraphAvailability.ts";
import { graphEndpointReach } from "./graphEndpointReach.ts";
import { findReachableStops } from "./isochrone.ts";

const mocks = vi.hoisted(() => ({route: vi.fn(), release: vi.fn(), generation: vi.fn(() => 1)}));
vi.mock("./walkGraphClient.ts", () => ({walkProfileFor: (profile: string) => profile,
  walkGraphClient: {isReady: () => true, ensureCity: vi.fn(async () => true), getGeneration: mocks.generation,
    retainForSearch: () => mocks.release, routeFor: mocks.route}}));
const origin = {lat: 54.7, lon: 25.3};
const near = {id: "near", name: "Near", lat: 54.701, lon: 25.3};
const far = {id: "far", name: "Far", lat: 54.8, lon: 25.3};
const options = {maxWalkSecs: 900, walkSpeedMps: 1.25, radiusMeters: 1200};
beforeEach(() => {vi.clearAllMocks(); mocks.route.mockResolvedValue({distanceMeters: 200.1});});

it.each(["origin", "destination"] as const)("routes in the %s direction, uses wheelchair pace and excludes out-of-budget points", async role => {
  const provider = graphEndpointReach("vilnius", "wheelchair", 900, 1.25, true);
  const results = await findReachableStops(origin, [near, far], {...options, role, runToCatch:true}, provider, "wheelchair");
  expect(results).toEqual([{stopId:"near", walkSecs:251, distanceMeters:200.1}]);
  expect(mocks.route).toHaveBeenCalledTimes(1);
  const point = {lat: near.lat, lon: near.lon};
  expect(mocks.route).toHaveBeenCalledWith("vilnius", ...(role === "origin" ? [origin, point] : [point, origin]), "wheelchair");
  expect(mocks.release).toHaveBeenCalledOnce();
});

it("excludes a confirmed unreachable platform even if it is close", async () => {
  mocks.route.mockResolvedValue(null);
  const provider = graphEndpointReach("vilnius", "default", 900, 1.25, false);
  expect(await findReachableStops(origin, [near], options, provider)).toEqual([]);
});

it("falls back to the radius on a transient graph failure, and releases the worker", async () => {
  mocks.route.mockRejectedValue(new WalkGraphUnavailableError("vilnius", "transient"));
  const provider = graphEndpointReach("vilnius", "default", 900, 1.25, false);
  expect(await findReachableStops(origin, [near], {...options, graphExpected:true}, provider)).toMatchObject([{stopId:"near", distanceEstimated:true}]);
  expect(mocks.release).toHaveBeenCalledOnce();
});

it("stops scheduling on cancellation and never publishes partial reach", async () => {
  const controller = new AbortController();
  mocks.route.mockImplementationOnce(async () => { controller.abort(); return {distanceMeters:200}; });
  const provider = graphEndpointReach("vilnius", "default", 900, 1.25, false, controller.signal);
  await expect(findReachableStops(origin, [near, {...near,id:"other"}], options, provider)).rejects.toMatchObject({name:"AbortError"});
  expect(mocks.route).toHaveBeenCalledTimes(1);
  expect(mocks.release).toHaveBeenCalledOnce();
});

it("uses running pace only to catch a departure, not for physical egress", async () => {
  mocks.route.mockResolvedValue({distanceMeters: 1300});
  const provider = graphEndpointReach("vilnius", "default", 900, 1.25, true);
  const reachOptions = {...options, graphExpected: true, runToCatch: true};
  expect(await findReachableStops(origin, [near], {...reachOptions, role: "origin"}, provider)).toMatchObject([{stopId: "near", runToCatch: true}]);
  expect(await findReachableStops(origin, [near], {...reachOptions, role: "destination"}, provider)).toEqual([]);
});
