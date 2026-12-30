import type { RoutingBundleData } from "@pt/shared";
import { afterEach, expect, it, vi } from "vitest";
import { installBrowserProbe } from "../../../../scripts/hosting-browser-probe.mjs";

const catalog: RoutingBundleData = {
  version: 2,
  meta: { generatedAt: "2026-12-30T00:00:00Z", cityId: "vilnius" },
  stops: [{ id: "a", name: "A", lat: 1, lon: 2 }, { id: "b", name: "B", lat: 1, lon: 3 }],
  calendar: [],
  routes: [],
};
vi.mock("../../src/services/ptbCatalogDecode.ts", () => ({ decodePtbCatalog: () => catalog }));

const NativeDate = Date;
afterEach(() => {
  globalThis.Date = NativeDate;
  vi.unstubAllGlobals();
});

/** The release's hosting checks read the timetable worker's reply, so both must agree on its shape. */
it("reads the stops from the timetable worker's reply", async () => {
  const reply = vi.fn();
  vi.stubGlobal("self", { postMessage: reply });
  await import("../../src/services/ptbCatalog.worker.ts");
  (self as unknown as { onmessage(event: unknown): void }).onmessage({ data: { bytes: new ArrayBuffer(0), options: {} } });

  vi.stubGlobal("Worker", class extends EventTarget {});
  installBrowserProbe({ at: 0, fromStopId: "a", toStopId: "b" });
  const worker = new Worker("/assets/ptbCatalog.worker-x.js");
  worker.dispatchEvent(new MessageEvent("message", { data: reply.mock.calls[0]![0] }));

  expect((globalThis as Record<string, unknown>).__PTN_HOST_CHECK__)
    .toMatchObject({ catalogStops: 2, journeyStopsPresent: true });
});
