import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import type { RoutingBundleData, ServiceNotice } from "@pt/shared";
import { I18nContext } from "../../i18n/index.ts";
import { useServiceNoticesStore } from "../../services/serviceNoticesStore.ts";
import { useCityDataStore } from "../../services/cityData.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import { useNoticeReminders } from "../../services/noticeReminders.ts";
import { HIDDEN_NOTICES_KEY, useHiddenNotices } from "../../services/hiddenNotices.ts";
import { useCityUpdatesSeen } from "../../services/cityUpdatesSeen.ts";
const openLine = vi.fn(async () => true);
vi.mock("../../hooks/useLineClick.ts", () => ({ useLineClick: () => ({ openLine, cancel: () => {} }) }));
import { SpecialServicesList } from "./SpecialServicesList.tsx";

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nContext.Provider value={{ locale: "en", formattingLocale: "en-GB", t: (k, f) => f ?? k, privacyReady: true, ensurePrivacyNamespace: () => {} }}>
      <MemoryRouter>{children}</MemoryRouter>
    </I18nContext.Provider>
  );
}

const xmas: ServiceNotice = {
  id: "xmas", routeIds: ["201"], kind: "seasonal", free: true,
  windows: [{ start: "2026-11-27T22:00:00Z", end: "2026-12-31T22:00:00Z" }],
  displayUntil: "2026-12-31", icon: "🎄", source: "https://example.org/xmas",
};
const freeDay: ServiceNotice = {
  id: "free-day", city: true, kind: "free", free: true,
  windows: [{ start: "2026-12-05T22:00:00Z", end: "2026-12-06T22:00:00Z" }],
  displayUntil: "2026-12-06", source: "https://example.org/free", text: { en: "Free rides on the city's day" },
};
const choir: ServiceNotice = {
  id: "choir", routeIds: ["1G"], kind: "event", free: false,
  windows: [{ start: "2026-12-03T16:00:00Z", end: "2026-12-03T17:30:00Z" }],
  displayUntil: "2026-12-03", icon: "🔔", source: "https://example.org/choir",
  text: { en: "Choir on board" }, trips: ["2026-12-03T16:00:00Z", "2026-12-03T16:45:00Z"],
};

const wire = {
  stops: [{ id: "a", name: "Stotis", lat: 0, lon: 0 }, { id: "b", name: "Katedra", lat: 0, lon: 0 }],
  routes: [
    { id: "201", shortName: "201", mode: "BUS", stopIds: ["a"], trips: [] },
    { id: "1G", shortName: "1G", mode: "BUS", stopIds: ["a", "b"], trips: [
      { tripId: "c1", serviceId: "all", headsign: "Katedra", departureSecs: [64800, 65400] },
    ] },
    // The return trip, on the route's second stop pattern (same route id).
    { id: "1G", shortName: "1G", mode: "BUS", stopIds: ["b", "a"], trips: [
      { tripId: "c2", serviceId: "all", headsign: "Stotis", departureSecs: [67500, 68100] },
    ] },
  ],
  calendar: [{ serviceId: "all", days: Array(7).fill(true), startDate: "20261101", endDate: "20261231", exceptions: {} }],
} as unknown as RoutingBundleData;

const at = (iso: string) => Date.parse(iso);

/** The list starts collapsed to one row; open it like a rider would. */
function renderOpen(nowMs: number) {
  const view = render(<SpecialServicesList nowMs={nowMs} />, { wrapper: Wrapper });
  fireEvent.click(screen.getByTestId("special-services-toggle"));
  return view;
}

describe("SpecialServicesList", () => {
  beforeEach(() => {
    const city = useCityStore.getState().activeCity;
    useCityStore.setState({ activeCity: { ...city, id: "vilnius", tz: "Europe/Vilnius" } });
    useServiceNoticesStore.setState({ byCity: { vilnius: [xmas, freeDay, choir] } });
    useCityDataStore.setState({ active: { wire } as never });
    useNoticeReminders.setState({ byId: {} });
    useHiddenNotices.setState({ byCity: {} });
    localStorage.removeItem(HIDDEN_NOTICES_KEY);
    useCityUpdatesSeen.getState().clear();
  });
  afterEach(() => {
    cleanup();
    openLine.mockClear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("starts as one row with the icons and the count, the list closed", () => {
    render(<SpecialServicesList nowMs={at("2026-12-05T08:00:00Z")} />, { wrapper: Wrapper });
    const toggle = screen.getByTestId("special-services-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Special lines this season");
    expect(toggle.textContent).toContain("2");
    expect(toggle.textContent).toContain("🎄");
    expect(screen.queryByTestId("special-service")).toBeNull();
  });

  it("opens and closes on tap", () => {
    render(<SpecialServicesList nowMs={at("2026-12-10T10:00:00Z")} />, { wrapper: Wrapper });
    const toggle = screen.getByTestId("special-services-toggle");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("special-service").dataset.notice).toBe("xmas");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("special-service")).toBeNull();
  });

  it("hiding keeps the shown notices out of the way until a new one starts", () => {
    const view = render(<SpecialServicesList nowMs={at("2026-12-10T10:00:00Z")} />, { wrapper: Wrapper });
    fireEvent.click(screen.getByLabelText("Hide special lines"));
    expect(screen.queryByTestId("special-services")).toBeNull();
    expect(JSON.parse(localStorage.getItem(HIDDEN_NOTICES_KEY) ?? "{}")).toEqual({ vilnius: ["xmas"] });
    // A reload reads the stored choice.
    view.unmount();
    useHiddenNotices.setState({ byCity: {} });
    useHiddenNotices.getState().load();
    render(<SpecialServicesList nowMs={at("2026-12-10T10:00:00Z")} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("special-services")).toBeNull();
    // The free day starts: the row is back, with both.
    cleanup();
    render(<SpecialServicesList nowMs={at("2026-12-05T08:00:00Z")} />, { wrapper: Wrapper });
    expect(screen.getByTestId("special-services-toggle").textContent).toContain("2");
  });

  it("hiding in one city leaves another city's notices alone", () => {
    useHiddenNotices.getState().hide("riga", ["xmas"]);
    render(<SpecialServicesList nowMs={at("2026-12-10T10:00:00Z")} />, { wrapper: Wrapper });
    expect(screen.getByTestId("special-services")).toBeTruthy();
  });

  it("is hidden when nothing is active", () => {
    useServiceNoticesStore.setState({ byCity: { vilnius: [] } });
    render(<SpecialServicesList nowMs={at("2026-12-10T10:00:00Z")} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("special-services")).toBeNull();
  });

  it("shows the Christmas bus during its window, with in-app actions only", () => {
    renderOpen(at("2026-12-10T10:00:00Z"));
    const card = screen.getByTestId("special-service");
    expect(card.dataset.notice).toBe("xmas");
    expect(card.textContent).toContain("Line 201: Special line, runs until 31 December");
    expect(card.textContent).toContain("Free ride");
    // The operator's page lives in City updates, linked at the end of the list.
    expect(card.querySelector("a")).toBeNull();
    expect(screen.getByTestId("special-services-all").getAttribute("href")).toBe("/updates");
  });

  it("counts what it shows as seen, for City updates' Earlier list", () => {
    renderOpen(at("2026-12-10T10:00:00Z"));
    expect(useCityUpdatesSeen.getState().byCity.vilnius?.map((e) => e.key)).toEqual(["notice:xmas"]);
  });

  it("a one-line notice offers that line on the map", () => {
    renderOpen(at("2026-12-10T10:00:00Z"));
    fireEvent.click(screen.getByTestId("notice-show-line"));
    expect(screen.getByTestId("notice-show-line").textContent).toBe("Show line 201 on the map");
    expect(openLine).toHaveBeenCalledWith("201", "201", undefined, "");
  });

  it("a city-wide notice says All lines, with no line buttons", () => {
    renderOpen(at("2026-12-05T08:00:00Z"));
    const card = screen.getAllByTestId("special-service").find((c) => c.dataset.notice === "free-day")!;
    expect(card.querySelector('[data-testid="notice-coverage"]')?.textContent).toBe("All lines");
    expect(card.querySelector("button")).toBeNull();
  });

  it("names most of the buses as All buses except the rest", () => {
    const routes = Array.from({ length: 10 }, (_, i) => ({ id: `b${i + 1}`, shortName: String(i + 1), mode: "BUS", stopIds: [], trips: [] }));
    useCityDataStore.setState({ active: { wire: { ...wire, routes: [...routes, { id: "t1", shortName: "T1", mode: "TRAM", stopIds: [], trips: [] }] } } as never });
    useServiceNoticesStore.setState({ byCity: { vilnius: [{ ...xmas, routeIds: routes.slice(0, 7).map((r) => r.id) }] } });
    renderOpen(at("2026-12-10T10:00:00Z"));
    expect(screen.getByTestId("notice-coverage").textContent).toBe("All buses except 8, 9, 10");
    expect(screen.queryByTestId("notice-line")).toBeNull();
  });

  it("lists other lines as buttons, six then +N more, each opening its line", () => {
    const routes = Array.from({ length: 20 }, (_, i) => ({ id: `b${i + 1}`, shortName: String(i + 1), mode: "BUS", color: "c0ffee", stopIds: [], trips: [] }));
    useCityDataStore.setState({ active: { wire: { ...wire, routes } } as never });
    useServiceNoticesStore.setState({ byCity: { vilnius: [{ ...xmas, routeIds: routes.slice(0, 8).map((r) => r.id) }] } });
    renderOpen(at("2026-12-10T10:00:00Z"));
    expect(screen.getAllByTestId("notice-line").map((b) => b.textContent)).toEqual(["1", "2", "3", "4", "5", "6"]);
    fireEvent.click(screen.getByText("+2 more"));
    expect(screen.getAllByTestId("notice-line")).toHaveLength(8);
    fireEvent.click(screen.getByLabelText("Show line 7 on the map"));
    expect(openLine).toHaveBeenCalledWith("b7", "7", "c0ffee", "");
  });

  it("names no line until the city's routes are loaded, never a raw route id", () => {
    useServiceNoticesStore.setState({ byCity: { vilnius: [{ ...xmas, routeIds: ["vilnius_bus_201"] }] } });
    useCityDataStore.setState({ active: null as never });
    renderOpen(at("2026-12-10T10:00:00Z"));
    const heading = screen.getByTestId("special-service").querySelector("h3")?.textContent ?? "";
    expect(heading).not.toContain("vilnius_bus_201");
    expect(heading).toContain("Special line, runs until 31 December");
  });

  it("shows a free day from the day before", () => {
    renderOpen(at("2026-12-05T08:00:00Z"));
    expect(screen.getAllByTestId("special-service").map((c) => c.dataset.notice)).toEqual(["xmas", "free-day"]);
  });

  it("the catch-it card lists each trip with its stop times", () => {
    renderOpen(at("2026-12-03T08:00:00Z"));
    const trips = screen.getAllByTestId("notice-trip");
    expect(trips.map((t) => t.querySelector("summary")?.textContent)).toEqual(["Leaves Stotis at 18:00", "Leaves Katedra at 18:45"]);
    expect(trips[0]!.textContent).toContain("18:10 Katedra");
    expect([...trips[1]!.querySelectorAll("ol li")].map((li) => li.textContent)).toEqual(["18:45 Katedra", "18:55 Stotis"]);
  });

  it("a city-wide free day without text says it is free, not a special line", () => {
    useServiceNoticesStore.setState({ byCity: { vilnius: [{ ...freeDay, text: undefined }] } });
    renderOpen(at("2026-12-05T08:00:00Z"));
    const card = screen.getByTestId("special-service");
    expect(card.querySelector("h3")?.textContent).toContain("Free ride");
    expect(card.textContent).not.toContain("Special line");
    expect(card.textContent?.match(/Free ride/g)).toHaveLength(1);
  });

  it("hides Remind me without notification support", () => {
    vi.stubGlobal("Notification", undefined);
    renderOpen(at("2026-12-03T08:00:00Z"));
    expect(screen.getByTestId("notice-catch-it")).toBeTruthy();
    expect(screen.queryByTestId("notice-remind")).toBeNull();
  });

  it("asks for permission only on tap and shows the reminder time", async () => {
    const requestPermission = vi.fn(async (): Promise<NotificationPermission> => "granted");
    vi.stubGlobal("Notification", Object.assign(function () {}, { permission: "default", requestPermission }));
    // The reminder is scheduled against the real clock: pin it to the
    // rendered morning, or once that evening passes the reminder fires at
    // once and Cancel reminder never shows.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-12-03T08:00:00Z"));
    renderOpen(at("2026-12-03T08:00:00Z"));
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("notice-remind"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Reminder set for 17:30"));
    expect(requestPermission).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Cancel reminder"));
    expect(screen.getByTestId("notice-remind")).toBeTruthy();
  });
});
