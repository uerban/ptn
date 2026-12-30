import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import type { RaptorIndex } from "./raptorIndex.ts";
import { timetableSettled } from "./timetableSettled.ts";

const index = {} as RaptorIndex;
beforeEach(() => { vi.useFakeTimers(); useGtfsDataStore.setState({ raptorIndex: null, loadedCityId: null, error: null }); });
afterEach(() => { vi.useRealTimers(); useGtfsDataStore.setState({ raptorIndex: null, loadedCityId: null, error: null }); });

async function settledAfter(change: () => void): Promise<boolean> {
  let settled = false;
  void timetableSettled("vilnius").then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(false);
  change();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).toBe(false); // The first journey comes first.
  await vi.advanceTimersByTimeAsync(1_000);
  return settled;
}

it("resolves when this city's timetable is ready or failed", async () => {
  expect(await settledAfter(() => useGtfsDataStore.setState({ raptorIndex: index, loadedCityId: "vilnius" }))).toBe(true);
  useGtfsDataStore.setState({ raptorIndex: null, loadedCityId: null });
  expect(await settledAfter(() => useGtfsDataStore.setState({ error: "offline" }))).toBe(true);
});

it("ignores another city's timetable but does not wait for ever", async () => {
  expect(await settledAfter(() => useGtfsDataStore.setState({ raptorIndex: index, loadedCityId: "riga" }))).toBe(false);
  const wait = timetableSettled("vilnius");
  await vi.advanceTimersByTimeAsync(8_000);
  await expect(wait).resolves.toBeUndefined();
});

it("does not wait when the timetable is in use already", async () => {
  useGtfsDataStore.setState({ raptorIndex: index, loadedCityId: "vilnius" });
  await expect(timetableSettled("vilnius")).resolves.toBeUndefined();
});
