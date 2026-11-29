import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";

vi.mock("../../src/utils/buildLinePatterns.ts", () => ({ buildLinePatterns: vi.fn() }));
vi.mock("../../src/services/cityData.ts", () => ({
  captureCityData: () => ({ gtfsRoutes: { get: routeGet } }),
}));
const routeGet = vi.fn();

import { buildLinePatterns } from "../../src/utils/buildLinePatterns.ts";
import { useGtfsDataStore } from "../../src/stores/gtfsDataStore.ts";
import { useLineViewStore, type LinePattern } from "../../src/stores/lineViewStore.ts";
import { LINE_VIEW_STATE, lineViewHref, useCloseLineView, useLineViewHistory } from "../../src/hooks/useLineViewHistory.ts";

const pattern = (headsign: string): LinePattern => ({
  directionId: 0,
  headsign,
  stops: [{ id: "s1", name: "A", location: { lat: 1, lon: 2 } }],
});
const PATTERNS = [pattern("Centre"), pattern("Depot")];

let navigateRef: ReturnType<typeof useNavigate>;
function MapPage() {
  useLineViewHistory();
  const close = useCloseLineView();
  const location = useLocation();
  navigateRef = useNavigate();
  return (
    <div>
      <span data-testid="url">{location.pathname + location.search}</span>
      <button type="button" onClick={close}>close</button>
    </div>
  );
}
function OtherPage() {
  const location = useLocation();
  navigateRef = useNavigate();
  return <span data-testid="url">{location.pathname + location.search}</span>;
}

function renderAt(entries: Parameters<typeof MemoryRouter>[0]["initialEntries"], index?: number) {
  return render(
    <MemoryRouter initialEntries={entries} initialIndex={index}>
      <Routes>
        <Route path="/" element={<MapPage />} />
        <Route path="/updates" element={<OtherPage />} />
      </Routes>
    </MemoryRouter>,
  );
}
const url = () => screen.getByTestId("url").textContent;

describe("useLineViewHistory", () => {
  beforeEach(() => {
    useLineViewStore.getState().hideLine();
    useGtfsDataStore.setState({ raptorIndex: {} as never });
    vi.mocked(buildLinePatterns).mockResolvedValue(PATTERNS);
    routeGet.mockResolvedValue({ id: "R1", shortName: "201", color: "ff0000" });
  });
  afterEach(() => {
    cleanup();
    useGtfsDataStore.setState({ raptorIndex: null });
    vi.clearAllMocks();
  });

  it("showing a line pushes its entry; close goes back and hides it", async () => {
    renderAt(["/"]);
    act(() => useLineViewStore.getState().showLine("R1", "201", null, PATTERNS, 1));
    expect(url()).toBe("/?line=R1&dir=1");
    act(() => screen.getByText("close").click());
    await waitFor(() => expect(url()).toBe("/"));
    expect(useLineViewStore.getState().isVisible).toBe(false);
  });

  it("system back hides the line", async () => {
    renderAt(["/"]);
    act(() => useLineViewStore.getState().showLine("R1", "201", null, PATTERNS));
    act(() => navigateRef(-1));
    await waitFor(() => expect(url()).toBe("/"));
    expect(useLineViewStore.getState().isVisible).toBe(false);
  });

  it("a direction change replaces the entry", async () => {
    renderAt(["/"]);
    act(() => useLineViewStore.getState().showLine("R1", "201", null, PATTERNS));
    act(() => useLineViewStore.getState().setDirection(1));
    expect(url()).toBe("/?line=R1&dir=1");
    act(() => navigateRef(-1));
    await waitFor(() => expect(url()).toBe("/"));
  });

  it("opens a line from a link and closes it in place", async () => {
    renderAt(["/?line=R1&dir=1"]);
    await waitFor(() => expect(useLineViewStore.getState().activeRouteId).toBe("R1"));
    expect(useLineViewStore.getState().activeDirection).toBe(1);
    expect(useLineViewStore.getState().activeRouteShortName).toBe("201");
    act(() => screen.getByText("close").click());
    await waitFor(() => expect(url()).toBe("/"));
    expect(useLineViewStore.getState().isVisible).toBe(false);
  });

  it("closing a line opened from another page returns to that page", async () => {
    renderAt(["/updates", { pathname: "/", search: "?line=R1&dir=0", state: LINE_VIEW_STATE }], 1);
    await waitFor(() => expect(useLineViewStore.getState().isVisible).toBe(true));
    act(() => screen.getByText("close").click());
    await waitFor(() => expect(url()).toBe("/updates"));
  });

  it("waits for the timetable index before opening a linked line", async () => {
    useGtfsDataStore.setState({ raptorIndex: null });
    renderAt(["/?line=R1&dir=0"]);
    await Promise.resolve();
    expect(useLineViewStore.getState().isVisible).toBe(false);
    act(() => useGtfsDataStore.setState({ raptorIndex: {} as never }));
    await waitFor(() => expect(useLineViewStore.getState().isVisible).toBe(true));
  });

  it("drops an unknown line from the address", async () => {
    routeGet.mockResolvedValue(undefined);
    renderAt(["/?line=nope&dir=0&x=1"]);
    await waitFor(() => expect(url()).toBe("/?x=1"));
    expect(useLineViewStore.getState().isVisible).toBe(false);
  });

  it("a line hidden by the app (city change) leaves the address in place without it", async () => {
    renderAt(["/"]);
    act(() => useLineViewStore.getState().showLine("R1", "201", null, PATTERNS));
    act(() => useLineViewStore.getState().hideLine());
    expect(url()).toBe("/");
  });

  it("leaving the page does not rewrite the next page's address", async () => {
    renderAt(["/"]);
    act(() => useLineViewStore.getState().showLine("R1", "201", null, PATTERNS));
    act(() => navigateRef("/updates"));
    act(() => useLineViewStore.getState().hideLine());
    expect(url()).toBe("/updates");
  });

  it("browser back hides the line from the popstate itself, not the router's render", async () => {
    window.history.replaceState(null, "", "/");
    render(
      <BrowserRouter>
        <Routes><Route path="/" element={<MapPage />} /></Routes>
      </BrowserRouter>,
    );
    act(() => useLineViewStore.getState().showLine("R1", "201", null, PATTERNS));
    expect(window.location.search).toBe("?line=R1&dir=0");
    // The entry changes under the app; only the browser event says so.
    window.history.replaceState(null, "", "/");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: null })); });
    expect(useLineViewStore.getState().isVisible).toBe(false);
  });

  it("lineViewHref names the line and direction", () => {
    expect(lineViewHref("A B", 1)).toBe("/?line=A+B&dir=1");
  });
});
