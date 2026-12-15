import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { Alert, RoutingBundleData, ServiceNotice } from "@pt/shared";
import { I18nContext } from "../i18n/index.ts";
import { useServiceNoticesStore } from "../services/serviceNoticesStore.ts";
import { useCityDataStore } from "../services/cityData.ts";
import { useCityStore } from "../stores/cityStore.ts";
import { useCityUpdatesSeen } from "../services/cityUpdatesSeen.ts";
import type { ServiceAlertsSnapshot } from "../services/serviceAlertsClient.ts";

const alertsSnapshot = vi.hoisted(() => ({ current: { city: "vilnius", status: "blocked" } as ServiceAlertsSnapshot }));
const alertsKind = vi.hoisted(() => ({ current: "available" as "available" | "unavailable" | "unknown" }));
const answer = vi.hoisted(() => vi.fn());
vi.mock("../services/serviceAlertsClient.ts", () => ({ useServiceAlerts: () => alertsSnapshot.current }));
vi.mock("../services/realtimeAvailability.ts", () => ({ useRealtimeKindStatus: () => alertsKind.current }));
vi.mock("../services/serviceAlertsOffer.ts", () => ({ answerAlertsOffer: answer }));
vi.mock("../stores/gtfsDataStore.ts", () => ({ useGtfsDataStore: { getState: () => ({ init: () => {} }) } }));

import { CityUpdatesPage } from "./CityUpdates.tsx";
import { CityUpdatesEntry } from "../components/CityUpdates/CityUpdatesEntry.tsx";

const NOW = Date.parse("2026-12-10T10:00:00Z");

const xmas: ServiceNotice = {
  id: "xmas", routeIds: ["201"], kind: "seasonal", free: true,
  windows: [{ start: "2026-11-27T22:00:00Z", end: "2026-12-31T22:00:00Z" }],
  displayUntil: "2026-12-31", icon: "🎄", source: "https://example.org/xmas", text: { en: "Christmas bus" },
};
const choir: ServiceNotice = {
  id: "choir", routeIds: ["1G"], kind: "event", free: false,
  windows: [{ start: "2026-12-12T16:00:00Z", end: "2026-12-12T17:30:00Z" }],
  displayUntil: "2026-12-12", source: "https://example.org/choir", text: { en: "Choir on board" },
};
const fair: ServiceNotice = {
  id: "fair", city: true, kind: "free", free: true,
  windows: [{ start: "2026-12-01T00:00:00Z", end: "2026-12-02T00:00:00Z" }],
  displayUntil: "2026-12-01", source: "https://example.org/fair", text: { en: "Free fair day" },
};
const closure: Alert = {
  id: "closure", cause: "CONSTRUCTION", effect: "STOP_MOVED", severity: "SEVERE",
  header: [{ text: "Stop moved" }], description: [{ text: "Use the temporary stop." }],
  url: [{ text: "https://example.org/closure" }], activePeriods: [], informedEntities: [{ stopId: "a" }],
};

const wire = {
  stops: [{ id: "a", name: "Stotis", lat: 54.67, lon: 25.28 }],
  routes: [
    { id: "201", shortName: "201", mode: "BUS", stopIds: ["a"], trips: [] },
    { id: "1G", shortName: "1G", mode: "BUS", stopIds: ["a"], trips: [] },
    { id: "3G", shortName: "3G", mode: "BUS", stopIds: ["a"], trips: [] },
  ],
  calendar: [],
} as unknown as RoutingBundleData;

let location: ReturnType<typeof useLocation> | null = null;
function Probe() {
  location = useLocation();
  return null;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nContext.Provider value={{ locale: "en", formattingLocale: "en-GB", t: (k, f) => f ?? k, privacyReady: true, ensurePrivacyNamespace: () => {} }}>
      <MemoryRouter initialEntries={["/settings", "/updates"]} initialIndex={1}>
        <Routes>
          <Route path="*" element={<>{children}<Probe /></>} />
        </Routes>
      </MemoryRouter>
    </I18nContext.Provider>
  );
}

const items = (group: string) =>
  within(screen.getByTestId(`city-updates-${group}`)).getAllByTestId("city-update").map((li) => li.dataset.key);

describe("City updates", () => {
  beforeEach(() => {
    const city = useCityStore.getState().activeCity;
    useCityStore.setState({ activeCity: { ...city, id: "vilnius", name: "Vilnius", tz: "Europe/Vilnius" } });
    useServiceNoticesStore.setState({ byCity: { vilnius: [xmas, choir, fair] } });
    useCityDataStore.setState({ active: { wire } as never });
    useCityUpdatesSeen.getState().clear();
    alertsSnapshot.current = { city: "vilnius", status: "blocked" };
    alertsKind.current = "available";
  });
  afterEach(() => {
    cleanup();
    answer.mockClear();
    location = null;
  });

  it("groups the city's notices and alerts, disruptions first", () => {
    alertsSnapshot.current = {
      city: "vilnius", status: "ready", checkedAt: NOW,
      response: { schemaVersion: 1, city: "vilnius", fetchedAt: "2026-12-10T09:59:00Z", stale: false, alerts: [closure] } as never,
    };
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("City updates · Vilnius");
    expect(items("now")).toEqual(["alert:closure", "notice:xmas"]);
    expect(items("upcoming")).toEqual(["notice:choir"]);
    // Never shown on this device: nothing Earlier on a fresh install.
    expect(screen.queryByTestId("city-updates-earlier")).toBeNull();
    expect(screen.queryByTestId("city-updates-alerts-off")).toBeNull();
  });

  it("a one-line item opens the line on the map as a history entry, or its route page", () => {
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    const card = screen.getAllByTestId("city-update").find((li) => li.dataset.key === "notice:xmas")!;
    expect(card.textContent).toContain("Line 201: Christmas bus");
    expect(card.textContent).toContain("Until 31 December");
    expect(within(card).getByTestId("city-update-route").getAttribute("href")).toBe("/line/201");
    expect(within(card).getByTestId("city-update-source").getAttribute("href")).toBe("https://example.org/xmas");
    fireEvent.click(within(card).getByTestId("city-update-show-line"));
    expect(location?.pathname).toBe("/");
    expect(location?.search).toBe("?line=201&dir=0");
    expect(location?.state).toEqual({ lineView: true });
  });

  it("a stop alert opens home on that stop", () => {
    alertsSnapshot.current = {
      city: "vilnius", status: "ready", checkedAt: NOW,
      response: { schemaVersion: 1, city: "vilnius", fetchedAt: "2026-12-10T09:59:00Z", stale: false, alerts: [closure] } as never,
    };
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    const card = screen.getAllByTestId("city-update").find((li) => li.dataset.key === "alert:closure")!;
    expect(card.textContent).toContain("Until further notice");
    fireEvent.click(within(card).getByRole("button", { name: "Show stop Stotis on the map" }));
    expect(location?.pathname).toBe("/");
    expect(location?.state).toEqual({ stop: { id: "a", name: "Stotis", location: { lat: 54.67, lon: 25.28 } } });
  });

  it("with alerts off, one row offers to turn them on", () => {
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    const row = screen.getByTestId("city-updates-alerts-off");
    expect(row.textContent).toContain("Disruptions in Vilnius appear here once service alerts are on.");
    fireEvent.click(within(row).getByRole("button", { name: "Turn on service alerts" }));
    expect(answer).toHaveBeenCalledWith("allowed");
  });

  it("no row where the city publishes no alerts", () => {
    alertsKind.current = "unavailable";
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("city-updates-alerts-off")).toBeNull();
  });

  it("lists what this device has shown in Earlier once it ended", () => {
    const view = render(<CityUpdatesPage nowMs={Date.parse("2026-12-01T10:00:00Z")} />, { wrapper: Wrapper });
    expect(items("now")).toContain("notice:fair");
    view.unmount();
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    expect(items("earlier")).toEqual(["notice:fair"]);
    expect(screen.getByTestId("city-updates-earlier").textContent).toContain("Ended 1 December");
  });

  it("says so when there is nothing", () => {
    useServiceNoticesStore.setState({ byCity: { vilnius: [] } });
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    expect(screen.getByTestId("city-updates-empty").textContent).toBe("No updates for Vilnius right now.");
  });

  it("back returns to the page that opened it", () => {
    render(<CityUpdatesPage nowMs={NOW} />, { wrapper: Wrapper });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(location?.pathname).toBe("/settings");
  });
});

describe("City updates entry in Settings", () => {
  beforeEach(() => {
    const city = useCityStore.getState().activeCity;
    useCityStore.setState({ activeCity: { ...city, id: "vilnius", name: "Vilnius", tz: "Europe/Vilnius" } });
    useServiceNoticesStore.setState({ byCity: { vilnius: [xmas, choir] } });
    useCityUpdatesSeen.getState().clear();
    alertsSnapshot.current = { city: "vilnius", status: "blocked" };
    alertsKind.current = "unavailable";
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("names the city and counts what is ongoing and upcoming", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    render(<CityUpdatesEntry />, { wrapper: Wrapper });
    const entry = screen.getByTestId("city-updates-entry");
    expect(entry.getAttribute("href")).toBe("/updates");
    expect(entry.textContent).toContain("City updates · Vilnius");
    expect(screen.getByTestId("city-updates-counts").textContent).toMatch(/^Ongoing: 1 · Upcoming: 1$/);
  });

  it("is absent in a city with no notices and no alerts source", () => {
    useServiceNoticesStore.setState({ byCity: { vilnius: [] } });
    render(<CityUpdatesEntry />, { wrapper: Wrapper });
    expect(screen.queryByTestId("city-updates-entry")).toBeNull();
  });
});
