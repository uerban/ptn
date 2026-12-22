import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { RiderDashboard } from "../../src/components/Guidance/RiderDashboard.tsx";
import type { Leg } from "@pt/shared";

const transitLeg: Leg = {
  mode: "TRAM",
  from: { name: "Stop A", stopId: "s1", location: { lat: 54.36, lon: 18.65 } },
  to: { name: "Stop D", stopId: "s4", location: { lat: 54.39, lon: 18.68 } },
  departureTime: "2026-03-28T10:08:00Z",
  arrivalTime: "2026-03-28T10:20:00Z",
  durationSeconds: 720,
  routeShortName: "2",
  headsign: "Central Station",
  intermediateStops: 3,
  tripId: "trip_1",
};

const upcomingStops = [
  { name: "Stop B", id: "s2" },
  { name: "Stop C", id: "s3" },
  { name: "Stop D", id: "s4" },
];

describe("RiderDashboard", () => {
  it("renders route badge and headsign", () => {
    render(
      <RiderDashboard
        leg={transitLeg}
        upcomingStops={upcomingStops}
        connectingDepartures={[]}
        onExit={() => {}}
      />
    );
    expect(screen.getByText("2")).toBeInTheDocument();
    // The headsign is the line's direction, not where this rider gets off.
    expect(screen.getByText("toward Central Station")).toBeInTheDocument();
  });

  it("renders upcoming stops list", () => {
    render(
      <RiderDashboard
        leg={transitLeg}
        upcomingStops={upcomingStops}
        connectingDepartures={[]}
        onExit={() => {}}
      />
    );
    expect(screen.getByText("Stop B")).toBeInTheDocument();
    expect(screen.getByText("Stop C")).toBeInTheDocument();
    expect(screen.getByText("Stop D")).toBeInTheDocument();
  });

  it("highlights destination stop", () => {
    render(
      <RiderDashboard
        leg={transitLeg}
        upcomingStops={upcomingStops}
        connectingDepartures={[]}
        onExit={() => {}}
      />
    );
    const destStop = screen.getByText("Stop D");
    expect(destStop.closest("[data-destination]")).toBeTruthy();
  });

  it("attributes connections to exact platforms with the same name", () => {
    render(<RiderDashboard leg={transitLeg}
      upcomingStops={[{ id: "s2", name: "Centre" }, { id: "s3", name: "Centre" }]}
      connectingDepartures={[
        [{ routeShortName: "5", headsign: "North", minutesUntil: 3 }],
        [{ routeShortName: "6", headsign: "South", minutesUntil: 4 }],
      ]}
      onExit={() => {}} />);
    expect(screen.getByTestId("connecting-departures-s2")).toHaveTextContent("North");
    expect(screen.getByTestId("connecting-departures-s3")).toHaveTextContent("South");
  });

  it("uses different onward departures at repeated occurrences of one platform", () => {
    render(<RiderDashboard leg={transitLeg}
      upcomingStops={[{ id: "s4", name: "Stop D" }, { id: "s4", name: "Stop D" }]}
      connectingDepartures={[
        [{ routeShortName: "5", headsign: "First", minutesUntil: 3 }],
        [{ routeShortName: "5", headsign: "Second", minutesUntil: 20 }],
      ]}
      onExit={() => {}} />);
    expect(screen.getAllByTestId("connecting-departures-s4")[0]).toHaveTextContent("First");
    expect(screen.getAllByTestId("connecting-departures-s4")[1]).toHaveTextContent("Second");
  });

  it("highlights only the planned alighting occurrence on a loop", () => {
    render(<RiderDashboard leg={transitLeg}
      upcomingStops={[{ id: "s4", name: "Stop D" }, { id: "s3", name: "Stop C" }, { id: "s4", name: "Stop D" }]}
      connectingDepartures={[]} onExit={() => {}} />);
    const [first, last] = screen.getAllByText("Stop D");
    expect(first).not.toHaveAttribute("data-destination");
    expect(last).toHaveAttribute("data-destination");
  });

  it("calls onExit when tapping exit", () => {
    const onExit = vi.fn();
    render(
      <RiderDashboard
        leg={transitLeg}
        upcomingStops={upcomingStops}
        connectingDepartures={[]}
        onExit={onExit}
      />
    );
    fireEvent.click(screen.getByLabelText("Exit rider mode"));
    expect(onExit).toHaveBeenCalled();
  });

  it("renders connecting departures when provided", () => {
    const connections = [[], [], [{ routeShortName: "5", headsign: "Airport", minutesUntil: 3 }]];
    render(
      <RiderDashboard
        leg={transitLeg}
        upcomingStops={upcomingStops}
        connectingDepartures={connections}
        onExit={() => {}}
      />
    );
    expect(screen.getByText("Departure times from now")).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
    expect(screen.getByText("Airport")).toBeInTheDocument();
  });
});
