import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Itinerary } from "@pt/shared";

vi.hoisted(() => vi.stubEnv("VITE_PTN_GUIDANCE_RECOVERY", "1"));
import { useGuidanceStore } from "./guidanceStore.ts";
import { useCityStore } from "./cityStore.ts";
import { readGuidanceRecovery, alreadyNotified } from "../services/guidanceRecovery.ts";

const originalCity = useCityStore.getState().activeCity;
const place = { name: "Stop", location: {lat: 54.7, lon: 25.3} };
function makeJourney(): Itinerary {
  const departureTime = new Date(Date.now() - 1000).toISOString();
  const arrivalTime = new Date(Date.now() + 300_000).toISOString();
  const leg = { mode: "BUS" as const, from: place, to: place, departureTime, arrivalTime, durationSeconds: 100, routeId: "route", tripId: "trip", routeShortName: "5" };
  return { departureTime, arrivalTime, durationSeconds: 200, transfers: 1, walkingDistanceMeters: 0, legs: [leg, leg] };
}
beforeEach(() => useGuidanceStore.getState().reset());
afterEach(() => { useCityStore.getState().setActiveCity(originalCity); useGuidanceStore.getState().reset(); });

it("stores leg progression and resumes in navigation with fresh progress", () => {
  const itinerary = makeJourney();
  const store = useGuidanceStore.getState();
  store.startNavigation(itinerary);
  store.advanceLeg();
  store.enterRiderMode("navigation", "trip");
  store.setTransitProgress({ currentStopName: "Next", stopsRemaining: 1, delaySeconds: 30 });
  expect(alreadyNotified(originalCity.id, "getoff-1")).toBe(false);
  const recovery = readGuidanceRecovery(originalCity.id)!;
  expect(recovery.legIndex).toBe(1);
  store.startNavigation(recovery.itinerary, recovery.legIndex, true);
  expect(useGuidanceStore.getState()).toMatchObject({ phase: "navigating", currentLegIndex: 1, riderTripId: null, transitProgress: null, walkingProgress: null, legStatuses: ["completed", "current"] });
  expect(alreadyNotified(originalCity.id, "getoff-1")).toBe(true);
  store.advanceLeg();
  expect(readGuidanceRecovery(originalCity.id)).toBeNull();
});

it("clears on manual stop and city switch", () => {
  const store = useGuidanceStore.getState();
  store.startNavigation(makeJourney());
  store.stopNavigation();
  expect(readGuidanceRecovery(originalCity.id)).toBeNull();
  store.startNavigation(makeJourney());
  useCityStore.getState().setActiveCity({ ...originalCity, id: "other" });
  expect(useGuidanceStore.getState().phase).toBe("idle");
  expect(readGuidanceRecovery(originalCity.id)).toBeNull();
});
