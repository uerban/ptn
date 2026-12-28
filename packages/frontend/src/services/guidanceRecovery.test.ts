import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Itinerary } from "@pt/shared";
import { RECOVERY_GRACE_MS, alreadyNotified, clearGuidanceRecovery, readGuidanceRecovery, saveGuidanceRecovery } from "./guidanceRecovery.ts";

const now = new Date("2026-12-22T12:00:00Z");
const place = { name: "Stop", location: { lat: 54.7, lon: 25.3 } };
const itinerary: Itinerary = {
  departureTime: now.toISOString(), arrivalTime: "2026-12-22T12:10:00Z",
  durationSeconds: 600, transfers: 0, walkingDistanceMeters: 500,
  legs: [{ mode: "WALK", from: place, to: place, departureTime: now.toISOString(), arrivalTime: "2026-12-22T12:10:00Z", durationSeconds: 600 }],
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); sessionStorage.clear(); });
afterEach(() => { clearGuidanceRecovery(); vi.useRealTimers(); sessionStorage.clear(); });

describe("guidance recovery", () => {
  it("retains only the selected itinerary and last leg in this tab", () => {
    saveGuidanceRecovery("vilnius", itinerary, 0);
    expect(readGuidanceRecovery("vilnius")).toEqual({ version: 1, cityId: "vilnius", itinerary, legIndex: 0, expiresAt: Date.parse("2026-12-22T12:40:00Z"), notified: [] });
  });
  it("can be continued until 30 minutes after the planned arrival", () => {
    saveGuidanceRecovery("vilnius", itinerary, 0);
    // The page is gone: nothing refreshes the record any more.
    vi.clearAllTimers();
    vi.setSystemTime(new Date("2026-12-22T12:39:59Z"));
    expect(readGuidanceRecovery("vilnius")).not.toBeNull();
    vi.setSystemTime(new Date("2026-12-22T12:40:00Z"));
    expect(readGuidanceRecovery("vilnius")).toBeNull();
  });
  it("outlasts the plan while a late journey is still being followed", () => {
    saveGuidanceRecovery("vilnius", itinerary, 0);
    alreadyNotified("vilnius", "started");
    vi.advanceTimersByTime(50 * 60_000);
    expect(readGuidanceRecovery("vilnius")).toMatchObject({ notified: ["started"], expiresAt: Date.now() + RECOVERY_GRACE_MS });
    clearGuidanceRecovery();
    vi.advanceTimersByTime(5 * 60_000);
    expect(sessionStorage.length).toBe(0);
  });
  it("retains notification identifiers across updates and clears them for new journeys", () => {
    saveGuidanceRecovery("vilnius", itinerary, 0);
    expect(alreadyNotified("vilnius", "started")).toBe(false);
    expect(alreadyNotified("vilnius", "started")).toBe(true);
    saveGuidanceRecovery("vilnius", itinerary, 0);
    expect(alreadyNotified("vilnius", "started")).toBe(true);
    clearGuidanceRecovery();
    saveGuidanceRecovery("vilnius", itinerary, 0);
    expect(alreadyNotified("vilnius", "started")).toBe(false);
  });
  it("discards a different city, invalid index, and manually stopped journey", () => {
    saveGuidanceRecovery("vilnius", itinerary, 0);
    expect(readGuidanceRecovery("kaunas")).toBeNull();
    saveGuidanceRecovery("vilnius", itinerary, 1);
    expect(readGuidanceRecovery("vilnius")).toBeNull();
    saveGuidanceRecovery("vilnius", itinerary, 0);
    clearGuidanceRecovery();
    expect(readGuidanceRecovery("vilnius")).toBeNull();
  });
});
