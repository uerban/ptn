import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RtRouteUpdate } from "@pt/shared";
import { useRtStore } from "../../src/stores/rtStore.ts";

const update = (delaySeconds: number): RtRouteUpdate => ({
  routeId: "R1",
  generatedAt: Date.now(),
  trips: [{ tripId: "T1", delaySeconds, cancelled: false }],
});

// The departure boards show the server's delay as it is, so a cap here would
// give one bus two different times.
describe("rtStore keeps the published delay", () => {
  beforeEach(() => useRtStore.setState({ updates: new Map() }));
  afterEach(() => vi.restoreAllMocks());

  const delays = [0, 60, 1800, 1801, 2692, 7200, -1800, -1801, -7200];

  it.each(delays)("%i s from the poller", (delay) => {
    const { poller } = useRtStore.getState();
    const subscribe = vi.spyOn(poller, "subscribe").mockImplementation(() => {});
    vi.spyOn(poller, "start").mockImplementation(() => {});
    useRtStore.getState().subscribeRoutes(["R1"]);
    subscribe.mock.calls[0]![1](update(delay));
    expect(useRtStore.getState().getTripDelay("T1")).toEqual({ delaySeconds: delay, cancelled: false });
  });

  it.each(delays)("%i s from any other writer, stamped with its arrival", (delay) => {
    useRtStore.getState().applyUpdate(update(delay));
    expect(useRtStore.getState().getTripDelay("T1")?.delaySeconds).toBe(delay);
    expect(useRtStore.getState().getReceivedAt("T1")).toEqual(expect.any(Number));
  });
});
