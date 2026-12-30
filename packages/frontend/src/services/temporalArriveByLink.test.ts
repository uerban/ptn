import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createArriveByLink } from "./temporalArriveByLink.ts";

const bundle = { bytes: new Uint8Array([1]), mode: "unbounded", city: "test" };
const createWorker = vi.fn(() => ({ postMessage: vi.fn(), terminate: vi.fn() }) as unknown as Worker);

beforeEach(() => { vi.useFakeTimers(); createWorker.mockClear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it("starts the worker by itself once the time is up", () => {
  createArriveByLink(createWorker, bundle, true, 3_000);
  vi.advanceTimersByTime(2_999);
  expect(createWorker).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(createWorker).toHaveBeenCalledOnce();
});

it("never starts a worker for a link that was freed meanwhile", () => {
  createArriveByLink(createWorker, bundle, true, 3_000).free();
  vi.advanceTimersByTime(10_000);
  expect(createWorker).not.toHaveBeenCalled();
});
