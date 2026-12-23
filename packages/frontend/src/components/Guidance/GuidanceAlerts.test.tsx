import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Itinerary, Leg } from "@pt/shared";
import { useGuidanceStore } from "../../stores/guidanceStore.ts";
import { useSettingsStore } from "../../stores/settingsStore.ts";
import { useTripNotifications } from "../../hooks/useTripNotifications.ts";
import { GuidanceAlerts } from "./GuidanceAlerts.tsx";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../../services/tripNotifications.ts", async (original) => ({
  ...await original<typeof import("../../services/tripNotifications.ts")>(),
  notifyIfBackground: notify,
}));
vi.mock("../../hooks/useGuidanceDisplay.ts", () => ({useGuidanceDisplay: () => ({display: null, referenceNowMs: 0})}));
vi.mock("../../hooks/useNextDepartureAfter.ts", () => ({useNextDepartureAfter: () => null}));

const settings = useSettingsStore.getState();
const place = (name: string) => ({name, stopId: name, location: {lat: 54.7, lon: 25.3}});
const departureTime = "2026-11-13T04:00:00Z";
const arrivalTime = "2026-11-13T04:30:00Z";
const first: Leg = {mode: "BUS", from: place("Origin"), to: place("Continuation"), departureTime, arrivalTime,
  durationSeconds: 600, routeId: "bus-13", tripId: "first", routeShortName: "13"};
const second: Leg = {...first, from: first.to, to: place("Actual alighting"), tripId: "second", inSeat: true};
const third: Leg = {...first, from: second.to, to: place("Destination"), tripId: "third", routeShortName: "33"};
const itinerary: Itinerary = {legs: [first, second, third], departureTime, arrivalTime, durationSeconds: 1800, transfers: 1, walkingDistanceMeters: 0};

function Alerts() {
  useTripNotifications();
  return <GuidanceAlerts />;
}

beforeEach(() => {
  notify.mockClear();
  useGuidanceStore.getState().stopNavigation();
  useSettingsStore.setState({getOffAlarmEnabled: true, tripNotificationsEnabled: true});
});
afterEach(() => {
  act(() => {
    useGuidanceStore.getState().stopNavigation();
    useSettingsStore.setState({getOffAlarmEnabled: settings.getOffAlarmEnabled, tripNotificationsEnabled: settings.tripNotificationsEnabled});
  });
});

it("suppresses get-off and transfer alerts before a stay-on-board leg, but alerts at actual alighting", () => {
  useGuidanceStore.getState().startNavigation(itinerary);
  render(<Alerts />);
  notify.mockClear();
  const progress = (stopsRemaining: number) => act(() => useGuidanceStore.getState().setTransitProgress({
    currentStopName: "Approach", stopsRemaining, delaySeconds: 0,
  }));
  progress(2);
  progress(1);
  expect(screen.queryByTestId("get-off-alarm")).toBeNull();
  expect(notify).not.toHaveBeenCalled();
  act(() => useGuidanceStore.getState().advanceLeg());
  progress(2);
  expect(notify).toHaveBeenCalledWith("Transfer coming up", expect.stringContaining("33"));
  progress(1);
  expect(screen.getByTestId("get-off-alarm").textContent).toContain("Actual alighting");
  expect(notify).toHaveBeenCalledWith("Your stop is next", expect.stringContaining("Actual alighting"));
});
