import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reloadForLostFile } from "./lostFile.ts";

const lost = new TypeError("Failed to fetch dynamically imported module: https://host/assets/Search-x.js");
beforeEach(() => sessionStorage.clear());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  "Failed to fetch dynamically imported module: /a.js",
  "error loading dynamically imported module: /a.js",
  "Importing a module script failed.",
  "Unable to preload CSS for /assets/Search-x.css",
])("reloads for: %s", (message) => {
  const reload = vi.fn();
  expect(reloadForLostFile(new Error(message), reload)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("reloads once a minute at most", () => {
  vi.useFakeTimers({ now: 1_000_000 });
  const reload = vi.fn();
  expect(reloadForLostFile(lost, reload)).toBe(true);
  expect(reloadForLostFile(lost, reload)).toBe(false);
  vi.setSystemTime(1_061_000);
  expect(reloadForLostFile(lost, reload)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(2);
});

it("shows other errors, and does not reload offline or without storage", () => {
  const reload = vi.fn();
  expect(reloadForLostFile(new Error("x is undefined"), reload)).toBe(false);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  expect(reloadForLostFile(lost, reload)).toBe(false);
  online.mockReturnValue(true);
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => { throw new Error("full"); } });
  expect(reloadForLostFile(lost, reload)).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});
