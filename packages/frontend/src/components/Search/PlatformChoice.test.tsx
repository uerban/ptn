import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RaptorIndex } from "../../services/raptorIndex.ts";
import { useGtfsDataStore } from "../../stores/gtfsDataStore.ts";
import { PlatformChoice, type StopArea } from "./PlatformChoice.tsx";

const rows = ["A", "B", "C"].map((id) => ({ id, name: "Central", lat: 54.7, lon: 25.2 }));
vi.mock("../../hooks/useCityDataQuery.ts", () => ({ useCityDataQuery: () => rows }));

const area: StopArea = { kind: "stopGroup", stopIds: ["A", "B", "C"], label: "Central", lat: 54.7, lon: 25.2 };

function serve(routesAtStop: [string, number[]][]) {
  const route = (shortName: string, headsign: string) => ({ shortName, stopIds: ["A", "B", "C"], trips: [{ headsign }] });
  useGtfsDataStore.setState({
    raptorIndex: { routes: [route("5", "Harbour"), route("7", "Airport")], routesAtStop: new Map(routesAtStop) } as unknown as RaptorIndex,
    stopNames: new Map(),
  });
}

describe("PlatformChoice", () => {
  beforeEach(() => serve([["A", [0]], ["B", [1]]]));

  it("tells same-named platforms apart by line and direction, without unserved ones", () => {
    render(<PlatformChoice area={area} field="from" onSelect={vi.fn()} />);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Any platform", "Central · 5 → Harbour", "Central · 7 → Airport",
    ]);
  });

  it("adds the stop id only when lines cannot tell platforms apart", () => {
    serve([["A", [0]], ["B", [0]], ["C", [1]]]);
    render(<PlatformChoice area={area} field="from" onSelect={vi.fn()} />);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Any platform", "Central · 5 → Harbour (A)", "Central · 5 → Harbour (B)", "Central · 7 → Airport",
    ]);
  });

  it("returns the platform, then the whole stop again", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<PlatformChoice area={area} field="to" onSelect={onSelect} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Arrival platform" }), { target: { value: "B" } });
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "stop", stopId: "B", name: "Central", lat: 54.7, lon: 25.2 }, area);
    rerender(<PlatformChoice area={area} stopId="B" field="to" onSelect={onSelect} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(onSelect).toHaveBeenLastCalledWith(area, area);
  });

  it("offers nothing when only one platform is served", () => {
    serve([["A", [0]]]);
    const { container } = render(<PlatformChoice area={area} field="from" onSelect={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });
});
