// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Itinerary, Leg } from "@pt/shared";
import { MissedDepartureHelp } from "../../src/components/RouteResults/shared/MissedDepartureHelp.tsx";
import { serverTime } from "../../src/services/serverTime.ts";
import { useRtStore } from "../../src/stores/rtStore.ts";

const NOW = Date.parse("2026-06-01T09:00:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const place = (name: string) => ({ name, stopId: name, location: { lat: 54.68, lon: 25.28 } });

function journey(line: string, boardMin: number, arriveMin: number, walkMin = 5): Itinerary {
  const walk = { mode: "WALK", from: place("Home"), to: place("A"), departureTime: at(boardMin - walkMin),
    arrivalTime: at(boardMin), durationSeconds: walkMin * 60 } as Leg;
  const ride = { mode: "BUS", routeId: `r${line}`, routeShortName: line, tripId: `t${line}-${boardMin}`, from: place("A"), to: place("B"),
    departureTime: at(boardMin), arrivalTime: at(arriveMin), durationSeconds: (arriveMin - boardMin) * 60 } as Leg;
  return { departureTime: at(boardMin - walkMin), arrivalTime: at(arriveMin),
    durationSeconds: (arriveMin - boardMin + walkMin) * 60, legs: [walk, ride] } as Itinerary;
}
const walkAll = (min: number) => ({ departureTime: at(0), arrivalTime: at(min), durationSeconds: min * 60,
  legs: [{ mode: "WALK", from: place("Home"), to: place("B"), departureTime: at(0), arrivalTime: at(min), durationSeconds: min * 60 }] }) as Itinerary;

async function show(itineraries: Itinerary[], find: (at: Date, signal: AbortSignal) => Promise<Itinerary[]>, props: { nowMs?: number; departAtMs?: number } = {}) {
  const onSelect = vi.fn();
  const ui = (nowMs: number) => <MissedDepartureHelp itineraries={itineraries} findJourneysFrom={find} onSelect={onSelect}
    nowMs={nowMs} departAtMs={props.departAtMs} feedTz="UTC" />;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(ui(props.nowMs ?? NOW)); });
  return { onSelect, at: (nowMs: number) => act(async () => { view.rerender(ui(nowMs)); }) };
}
const help = () => screen.queryByTestId("missed-departure-help");

let release = () => {};

beforeEach(() => {
  vi.spyOn(serverTime, "now").mockReturnValue(NOW);
  useRtStore.setState({ updates: new Map() });
});
afterEach(() => { cleanup(); release(); vi.restoreAllMocks(); });

describe("MissedDepartureHelp", () => {
  it("plans nothing while the first journey can be caught", async () => {
    const find = vi.fn(async () => [journey("10", 15, 40)]);
    await show([journey("5", 10, 30)], find);
    expect(find).not.toHaveBeenCalled();
    expect(help()).toBeNull();
  });

  it("offers the best way on any line, and selects it", async () => {
    const other = journey("10", 15, 49);
    const find = vi.fn(async () => [other]);
    const { onSelect } = await show([journey("5", 3, 30)], find);
    expect(find).toHaveBeenCalledExactlyOnceWith(new Date(NOW), expect.any(AbortSignal));
    expect(help()?.textContent).toMatch(/10 at .*15.*arrive .*49/);
    fireEvent.click(help()!);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(other);
  });

  it("says nothing when the list already has a way there as early", async () => {
    const find = async () => [journey("10", 15, 49)];
    await show([journey("5", 3, 30), journey("7", 12, 49)], find);
    expect(help()).toBeNull();
    cleanup();
    await show([journey("5", 3, 30), walkAll(40)], find);
    expect(help()).toBeNull();
  });

  it("looks past a cancelled ride that hides the others", async () => {
    release = useRtStore.getState().retainRoutes(["r5"]); // As the result list does.
    useRtStore.setState({ updates: new Map([["r5", [{ tripId: "t5-10", delaySeconds: 0, cancelled: true, receivedAt: NOW }]]]) } as never);
    const find = vi.fn(async (when: Date) => when.getTime() <= NOW + 5 * 60_000 ? [journey("5", 10, 30)] : [journey("10", 15, 49)]);
    await show([journey("5", 10, 30)], find);
    expect((await screen.findByTestId("missed-departure-help")).textContent).toMatch(/10 at/);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it("plans again only after the journey it offered is missed too", async () => {
    const find = vi.fn().mockResolvedValueOnce([journey("10", 15, 49)]).mockResolvedValueOnce([journey("12", 30, 60)]);
    const view = await show([journey("5", 3, 30)], find);
    await view.at(NOW + 5 * 60_000);
    expect(find).toHaveBeenCalledTimes(1);
    vi.mocked(serverTime.now).mockReturnValue(NOW + 12 * 60_000);
    await view.at(NOW + 12 * 60_000);
    expect(find).toHaveBeenCalledTimes(2);
    expect(help()?.textContent).toMatch(/12 at/);
  });

  it("stays quiet when planning fails or finds nothing, without asking again", async () => {
    for (const find of [vi.fn(async () => { throw new Error("engine"); }), vi.fn(async () => [])]) {
      const view = await show([journey("5", 3, 30)], find);
      const calls = find.mock.calls.length;
      await view.at(NOW + 60_000);
      expect(find).toHaveBeenCalledTimes(calls);
      expect(help()).toBeNull();
      cleanup();
    }
  });

  it("leaves a list for an earlier time alone", async () => {
    const find = vi.fn(async () => [journey("10", 15, 49)]);
    await show([journey("5", -20, 5)], find, { departAtMs: NOW - 30 * 60_000 });
    expect(find).not.toHaveBeenCalled();
  });
});
