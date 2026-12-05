import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type * as maplibregl from "maplibre-gl";
import type { Itinerary, LatLon } from "@pt/shared";
import { useMapGuidance } from "./useMapGuidance.ts";
import { useGuidanceStore } from "../stores/guidanceStore.ts";
import { useMapObstaclesStore } from "../stores/mapObstaclesStore.ts";

vi.mock("../map/maplibre.ts", () => {
  class LngLatBounds {
    points: [number, number][] = [];
    extend(p: [number, number]) {
      this.points.push(p);
      return this;
    }
  }
  return { default: { LngLatBounds } };
});

const START: LatLon = { lat: 53.9, lon: 27.56 };
const STOP: LatLon = { lat: 53.901, lon: 27.561 };

const itinerary = {
  legs: [
    {
      mode: "WALK",
      from: { name: "Start", location: START },
      to: { name: "Stop", location: STOP },
      departureTime: "2026-12-04T08:52:00Z",
      arrivalTime: "2026-12-04T08:54:00Z",
      durationSeconds: 120,
    },
  ],
} as unknown as Itinerary;

function fakeMap() {
  const container = document.createElement("div");
  container.getBoundingClientRect = () =>
    ({ top: 0, bottom: 800, left: 0, right: 400 }) as DOMRect;
  return {
    fitBounds: vi.fn(),
    easeTo: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    getContainer: () => container,
  };
}

const fittedPoints = (map: ReturnType<typeof fakeMap>, call = 0) =>
  (map.fitBounds.mock.calls[call][0] as { points: [number, number][] }).points;

describe("useMapGuidance: trip start", () => {
  beforeEach(() => {
    useGuidanceStore.setState({ phase: "idle", itinerary: null, currentLegIndex: 0 });
    useMapObstaclesStore.getState().setObstacle("step-list", {
      top: 440,
      bottom: 800,
      left: 0,
      right: 400,
    });
  });

  it("frames the first leg and the rider above the step list", () => {
    const map = fakeMap();
    const rider: LatLon = { lat: 53.8995, lon: 27.5595 };
    act(() => useGuidanceStore.setState({ phase: "navigating", itinerary }));
    renderHook(() =>
      useMapGuidance(map as unknown as maplibregl.Map, itinerary, rider),
    );

    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    expect(fittedPoints(map)).toContainEqual([rider.lon, rider.lat]);
    expect(fittedPoints(map)).toContainEqual([STOP.lon, STOP.lat]);
    const opts = map.fitBounds.mock.calls[0][1] as { padding: { bottom: number } };
    expect(opts.padding.bottom).toBeGreaterThanOrEqual(360);
  });

  it("leaves out a rider far from the leg", () => {
    const map = fakeMap();
    act(() => useGuidanceStore.setState({ phase: "navigating", itinerary }));
    renderHook(() =>
      useMapGuidance(map as unknown as maplibregl.Map, itinerary, { lat: 53.95, lon: 27.7 }),
    );

    expect(fittedPoints(map)).not.toContainEqual([27.7, 53.95]);
  });

  it("waits for the map, then fits once: position updates don't refit", () => {
    act(() => useGuidanceStore.setState({ phase: "navigating", itinerary }));
    const map = fakeMap();
    const { rerender } = renderHook(
      ({ m, pos }: { m: maplibregl.Map | null; pos: LatLon }) => useMapGuidance(m, itinerary, pos),
      { initialProps: { m: null as maplibregl.Map | null, pos: START } },
    );
    expect(map.fitBounds).not.toHaveBeenCalled();

    rerender({ m: map as unknown as maplibregl.Map, pos: START });
    rerender({ m: map as unknown as maplibregl.Map, pos: STOP });
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  });

  it("does nothing while idle", () => {
    const map = fakeMap();
    renderHook(() => useMapGuidance(map as unknown as maplibregl.Map, itinerary, START));
    expect(map.fitBounds).not.toHaveBeenCalled();
  });
});
