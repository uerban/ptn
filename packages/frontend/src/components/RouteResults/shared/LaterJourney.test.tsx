import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Itinerary, Leg } from "@pt/shared";
import { serverTime } from "../../../services/serverTime.ts";
import { useSettingsStore } from "../../../stores/settingsStore.ts";
import { LaterJourney } from "./LaterJourney.tsx";

const now = Date.parse("2026-11-13T10:00:00Z");
const settings = useSettingsStore.getState();
const from = { name: "Tuskulėnų memorialas", stopId: "6665", location: { lat: 54.69823, lon: 25.3013 } };
const to = { name: "Povilo Lukšio st.", stopId: "15167", location: { lat: 54.71097, lon: 25.30067 } };
const ride: Leg = { mode: "BUS", from, to, departureTime: "2026-11-13T10:10:00Z", arrivalTime: "2026-11-13T10:19:00Z",
  durationSeconds: 540, routeId: "route-3", routeShortName: "3", tripId: "trip-3", boardStopIdx: 0, alightStopIdx: 1, patternStopIds: ["6665", "15167"] };
const itinerary = (leg: Leg, walkingDistanceMeters = 0): Itinerary => ({ legs: [leg], departureTime: leg.departureTime,
  arrivalTime: leg.arrivalTime, durationSeconds: leg.durationSeconds, transfers: 0, walkingDistanceMeters });
const transit = itinerary(ride);
const walk = itinerary({ ...ride, mode: "WALK", routeId: undefined, tripId: undefined, routeShortName: undefined,
  departureTime: "2026-11-13T10:00:00Z", arrivalTime: "2026-11-13T10:22:00Z", durationSeconds: 1320, distanceMeters: 1707 }, 1707);
const different = itinerary({ ...ride, routeId: "route-5", routeShortName: "5", tripId: "trip-5",
  departureTime: "2026-11-13T10:16:00Z", arrivalTime: "2026-11-13T10:22:00Z", durationSeconds: 360 });

beforeEach(() => {
  vi.stubEnv("VITE_PTN_SHOW_JOURNEY_ALTERNATIVES", "1");
  vi.stubEnv("VITE_PTN_SEARCH_POWER_MODES", "1");
  vi.spyOn(serverTime, "now").mockReturnValue(now);
  useSettingsStore.setState({ showJourneyAlternatives: true, searchPowerMode: "balanced" });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  useSettingsStore.setState({ showJourneyAlternatives: settings.showJourneyAlternatives, searchPowerMode: settings.searchPowerMode });
});

function renderResults(itineraries: Itinerary[], preferLessWalking = false, alternatives = [different]) {
  const findLaterPlans = vi.fn(async () => []);
  const findDifferentPlans = vi.fn(async () => alternatives);
  const onSelect = vi.fn();
  render(<LaterJourney itineraries={itineraries} onSelect={onSelect} referenceNowMs={now} bufferSeconds={120}
    findLaterPlans={findLaterPlans} findDifferentPlans={findDifferentPlans} preferLessWalking={preferLessWalking} />);
  return { findLaterPlans, findDifferentPlans, onSelect };
}

it("offers a verified transit alternative when the other card is walk-only, only after an explicit request", async () => {
  const { findLaterPlans, findDifferentPlans, onSelect } = renderResults([transit, walk]);
  expect(findLaterPlans).not.toHaveBeenCalled();
  expect(findDifferentPlans).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show alternatives" }));
  fireEvent.click(await screen.findByRole("button", { name: /Take 5.*0 m walk/i }));
  expect(findLaterPlans).toHaveBeenCalledTimes(1);
  expect(findDifferentPlans).toHaveBeenCalledExactlyOnceWith(new Date(Date.parse(ride.departureTime)), expect.any(AbortSignal), "route-3");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(different);
});

it("does not offer another departure search when two transit journeys are already shown", () => {
  const { findLaterPlans, findDifferentPlans } = renderResults([transit, different, walk]);
  expect(screen.queryByRole("button", { name: "Show alternatives" })).toBeNull();
  expect(findLaterPlans).not.toHaveBeenCalled();
  expect(findDifferentPlans).not.toHaveBeenCalled();
});

it("keeps explicit lookup in Battery saver limited to the same line", async () => {
  useSettingsStore.setState({ searchPowerMode: "battery-saver" });
  const { findLaterPlans, findDifferentPlans } = renderResults([transit, walk]);
  fireEvent.click(screen.getByRole("button", { name: "Show alternatives" }));
  await waitFor(() => expect(findLaterPlans).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Battery saver found no verified departure on this line.")).toBeTruthy();
  expect(findDifferentPlans).not.toHaveBeenCalled();
});

it("does not offer transit lookup for a walk-only result or when alternatives are disabled", () => {
  const walking = renderResults([walk]);
  expect(screen.queryByRole("button", { name: "Show alternatives" })).toBeNull();
  expect(walking.findLaterPlans).not.toHaveBeenCalled();
  expect(walking.findDifferentPlans).not.toHaveBeenCalled();
  cleanup();
  useSettingsStore.setState({ showJourneyAlternatives: false });
  const disabled = renderResults([transit, walk]);
  expect(screen.queryByRole("button", { name: "Show alternatives" })).toBeNull();
  expect(disabled.findLaterPlans).not.toHaveBeenCalled();
  expect(disabled.findDifferentPlans).not.toHaveBeenCalled();
});


it("selects a shorter verified journey even if it shares a displayed route", async () => {
  const primary = { ...transit, walkingDistanceMeters: 131 };
  const sameRoute = itinerary({ ...different.legs[0], routeId: ride.routeId, routeShortName: ride.routeShortName });
  const { findLaterPlans, findDifferentPlans, onSelect } = renderResults([primary, walk], true, [sameRoute]);
  expect(findDifferentPlans).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show alternatives" }));
  fireEvent.click(await screen.findByRole("button", { name: /Take 3.*0 m walk/i }));
  expect(findLaterPlans).toHaveBeenCalledTimes(1);
  expect(findDifferentPlans).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(sameRoute);
});

it("does not present an estimated or no-better walking distance as a shorter alternative", async () => {
  const primary = { ...transit, walkingDistanceMeters: 131 };
  const estimated = { ...different, walkingDistanceEstimated: true };
  const equal = { ...different, walkingDistanceMeters: 131 };
  renderResults([primary, walk], true, [estimated, equal]);
  fireEvent.click(screen.getByRole("button", { name: "Show alternatives" }));
  expect(await screen.findByText("No verified alternative with less walking found")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Take 5/i })).toBeNull();
});
