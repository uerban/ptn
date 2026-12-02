import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { serviceDayToUnix, type RoutingBundleData } from "@pt/shared";
import { I18nContext } from "../../i18n/index.ts";
import { useCityDataStore } from "../../services/cityData.ts";
import { useCityStore } from "../../stores/cityStore.ts";
import type { LinePattern } from "../../stores/lineViewStore.ts";
import { LineDepartures } from "./LineDepartures.tsx";

const TZ = "Europe/Vilnius";
const H = 3600;
const at = (ymd: number, secs: number) => serviceDayToUnix(ymd, secs, TZ) * 1000;

const wire = {
  stops: [],
  routes: [{
    id: "3G", shortName: "3G", mode: "BUS", stopIds: ["a", "b"],
    trips: [5, 6, 7, 8, 9, 22].map((h) => ({
      tripId: `t${h}`, serviceId: "wk", headsign: "Centre", directionId: 0, departureSecs: [h * H, h * H + 600],
    })),
  }],
  // Monday to Friday.
  calendar: [{ serviceId: "wk", days: [true, true, true, true, true, false, false], startDate: "20261101", endDate: "20271231", exceptions: {} }],
} as unknown as RoutingBundleData;

const pattern: LinePattern = {
  directionId: 0, gtfsDirectionId: 0, headsign: "Centre",
  stops: [{ id: "a", name: "Stotis", location: { lat: 0, lon: 0 } }, { id: "b", name: "Centras", location: { lat: 0, lon: 0 } }],
};

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <I18nContext.Provider value={{ locale: "en", formattingLocale: "en-GB", t: (k, f) => f ?? k, privacyReady: true, ensurePrivacyNamespace: () => {} }}>
      {children}
    </I18nContext.Provider>
  );
}

const next = () => screen.getAllByTestId("line-departures-next").map((li) => li.textContent);

describe("LineDepartures", () => {
  beforeEach(() => {
    const city = useCityStore.getState().activeCity;
    useCityStore.setState({ activeCity: { ...city, id: "vilnius", tz: TZ } });
    useCityDataStore.setState({ active: { wire } as never });
  });
  afterEach(cleanup);

  it("shows the first and last departure from the first stop, and the next ones", () => {
    // Thursday 06:30.
    render(<LineDepartures routeId="3G" pattern={pattern} nowMs={at(20261210, 6 * H + 1800)} />, { wrapper: Wrapper });
    expect(screen.getByRole("heading").textContent).toBe("Departures from Stotis");
    expect(screen.getByTestId("line-departures-span").textContent).toBe("First 05:00 · Last 22:00");
    expect(next()).toEqual(["07:00", "08:00", "09:00", "22:00"]);
    expect(screen.getByTestId("line-departures").textContent).toContain("Timetable times, without live delays.");
  });

  it("after the last one, names the day of the next", () => {
    // Friday 23:00: the next run is on Monday.
    render(<LineDepartures routeId="3G" pattern={pattern} nowMs={at(20261211, 23 * H)} />, { wrapper: Wrapper });
    expect(next()).toEqual(["Mon 05:00", "06:00", "07:00", "08:00"]);
  });

  it("says when the line does not run today", () => {
    // Sunday.
    render(<LineDepartures routeId="3G" pattern={pattern} nowMs={at(20261213, 10 * H)} />, { wrapper: Wrapper });
    expect(screen.getByTestId("line-departures-span").textContent).toBe("No service today");
    expect(next()[0]).toBe("Mon 05:00");
  });

  it("says when the timetable has none", () => {
    render(<LineDepartures routeId="9" pattern={pattern} nowMs={at(20261210, 10 * H)} />, { wrapper: Wrapper });
    expect(screen.getByTestId("line-departures-span").textContent).toBe("No departures in the timetable");
    expect(screen.queryAllByTestId("line-departures-next")).toEqual([]);
  });
});
