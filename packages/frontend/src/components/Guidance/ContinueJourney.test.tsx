import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Itinerary } from "@pt/shared";
import { saveGuidanceRecovery, readGuidanceRecovery } from "../../services/guidanceRecovery.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { useGuidanceStore } from "../../stores/guidanceStore.ts";
import { ContinueJourney } from "./ContinueJourney.tsx";

const calls = vi.hoisted(() => ({ begin: vi.fn(), pending: vi.fn() }));
vi.mock("../../services/tripStart.ts", () => ({ beginTrip: calls.begin, pendingTripStartPrompts: calls.pending }));

const city = useCityStore.getState().activeCity.id;
const place = { name: "Start", location: { lat: 54.7, lon: 25.3 } };
function journey(): Itinerary {
  const departureTime = new Date(Date.now() - 60_000).toISOString();
  const arrivalTime = new Date(Date.now() + 600_000).toISOString();
  const leg = { mode: "WALK" as const, from: place, to: place, departureTime, arrivalTime, durationSeconds: 300 };
  return { departureTime, arrivalTime, durationSeconds: 600, transfers: 0, walkingDistanceMeters: 500, legs: [leg, leg] };
}
beforeEach(() => {
  useGuidanceStore.getState().reset();
  calls.begin.mockReset();
  calls.pending.mockReset().mockResolvedValue({ location: false, notifications: false });
});
afterEach(() => { cleanup(); useGuidanceStore.getState().reset(); });

it("waits for explicit confirmation and uses the selected leg", async () => {
  const itinerary = journey();
  saveGuidanceRecovery(city, itinerary, 0);
  render(<MemoryRouter><ContinueJourney /></MemoryRouter>);
  expect(calls.begin).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue journey" }));
  await waitFor(() => expect(calls.begin).toHaveBeenCalledWith(itinerary, 1, true));
});

it("explains new permission prompts before continuing, and discards on request", async () => {
  calls.pending.mockResolvedValue({ location: true, notifications: false });
  saveGuidanceRecovery(city, journey(), 1);
  render(<MemoryRouter><ContinueJourney /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Continue journey" }));
  await screen.findByTestId("trip-start-explainer");
  expect(calls.begin).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard saved journey" }));
  expect(readGuidanceRecovery(city)).toBeNull();
  expect(calls.begin).not.toHaveBeenCalled();
});

it("offers nothing for another city, or while a journey is being followed", () => {
  saveGuidanceRecovery("elsewhere", journey(), 0);
  render(<MemoryRouter><ContinueJourney /></MemoryRouter>);
  expect(screen.queryByRole("heading")).toBeNull();
  cleanup();
  useGuidanceStore.getState().startNavigation(journey());
  render(<MemoryRouter><ContinueJourney /></MemoryRouter>);
  expect(screen.queryByRole("heading")).toBeNull();
});
