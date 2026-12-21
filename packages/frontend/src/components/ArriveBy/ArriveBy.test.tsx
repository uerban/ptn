import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { MemoryRouter } from "react-router-dom";
import type { BaseEndpoint, Itinerary } from "@pt/shared";
import { useCityStore } from "../../stores/cityStore.ts";
import { useGtfsDataStore } from "../../stores/gtfsDataStore.ts";
import { useGuidanceStore } from "../../stores/guidanceStore.ts";
import { useRoutingStore } from "../../stores/routingStore.ts";
import { useSettingsStore } from "../../stores/settingsStore.ts";
import type { PtRouterHandle } from "../../services/raptorWasm.ts";
import type {
  ArriveByChannel, ArriveBySearchInput, ArriveBySearchState,
} from "../../services/temporalArriveByClient.ts";
import type { ArriveByJourneyOption } from "../../services/temporalArriveByJourneys.ts";
import type { ArriveByFailure, ArriveBySelector } from "../../services/temporalArriveByResults.ts";
import { serverTime } from "../../services/serverTime.ts";
import { arriveByItinerary } from "./arriveByItineraries.ts";
import { ArriveByResults } from "./ArriveByResults.tsx";
import { ArriveByToolbar } from "./ArriveByToolbar.tsx";
import { ARRIVE_BY_MARKS, type ArriveByCardsMark } from "./arriveByMarks.ts";
import { useArriveByUi } from "./arriveByUiStore.ts";

vi.mock("./arriveByQuery.ts", () => ({ prepareArriveBy: vi.fn() }));
import { prepareArriveBy } from "./arriveByQuery.ts";

const TZ = "Europe/Vilnius";
const ORIGIN: BaseEndpoint = { kind: "stop", stopId: "A", name: "A", lat: 54.7, lon: 25.2 };
const DEST: BaseEndpoint = { kind: "stop", stopId: "B", name: "B", lat: 54.8, lon: 25.3 };
const OTHER: BaseEndpoint = { kind: "stop", stopId: "C", name: "C", lat: 54.6, lon: 25.1 };
const SCOPE = { serviceDate: 20261012, windowStart: 21600, windowEnd: 36001, arrivalDeadline: 36000, maxRounds: 4,
  entryStops: [{ stopId: "A", walkSecs: 0 }], exitStops: [{ stopId: "B", walkSecs: 0 }] };
const INPUT: ArriveBySearchInput = {
  scope: SCOPE, mobilityProfile: "default", excludedModes: [], walkSpeedMps: 1.25, minTransferSecs: 120,
};

function option(name: string, dep: number, dur: number, selectors: ArriveBySelector[], transfers = 0): ArriveByJourneyOption {
  const w = { serviceDate: 20261012, routeIdx: 1, readerRouteIdx: 1, tripIdx: dep, boardPosition: 0, alightPosition: 1,
    boardSecs: dep, alightSecs: dep + dur, frequencyOffsetSecs: 0, frequencyInstance: false, inSeat: false };
  return {
    selectors,
    journey: {
      point: { departureSecs: dep, arrivalSecs: dep + dur, actualTransfers: transfers, totalWalkSecs: 0, transitRounds: 1,
        serviceDate: 20261012, witnessLegs: 1, witness: [w] },
      access: { stopId: "A", walkSecs: 0 },
      rides: [{ witness: w, routeId: `r-${name}`, routeShortName: name, routeColor: null, tripId: `t-${name}`, mode: "BUS",
        routeType: 3, fromStopId: "A", toStopId: "B", patternStopIds: ["A", "B"], approximate: false }],
      connections: [],
      egress: { fromStopId: "B", exitStopId: "B", physicalWalkSecs: 0, callerWalkSecs: 0 },
    },
  };
}
const LATEST = option("L1", 33000, 2400, ["latest-departure"]);
const FAST = option("F2", 30000, 1500, ["fastest"]);
const FEW = option("W3", 30000, 2400, ["fewest-transfers", "least-walking"]);

function state(status: ArriveBySearchState["status"], options: readonly ArriveByJourneyOption[] = [],
  failure: ArriveByFailure | null = null): ArriveBySearchState {
  return { status, options, failure, latestScan: null, selectorScans: { "fewest-transfers": null, "least-walking": null },
    latestSource: status === "pending" ? null : "request", marks: { start: 0 },
    ownerMarks: { "latest-departure": null, fastest: null, "fewest-transfers": null, "least-walking": null } };
}

interface Run { input: ArriveBySearchInput; onUpdate: (s: ArriveBySearchState) => void; cancelled: boolean; settle: (s: ArriveBySearchState) => void }
let runs: Run[];
let channel: ArriveByChannel & { warm: ReturnType<typeof vi.fn>; search: ReturnType<typeof vi.fn> };

function installRouter(withChannel = true): void {
  runs = [];
  channel = {
    isAlive: () => true,
    state: () => null,
    setEnabled: vi.fn(),
    observeTransfers: vi.fn(),
    releaseIdle: vi.fn(() => true),
    warm: vi.fn(async () => "ran" as const),
    search: vi.fn((input: ArriveBySearchInput, onUpdate: (s: ArriveBySearchState) => void) => {
      let settle!: Run["settle"];
      const done = new Promise<ArriveBySearchState>(resolve => { settle = resolve; });
      const run: Run = { input, onUpdate, cancelled: false, settle };
      runs.push(run);
      onUpdate(state("pending"));
      return { done, cancel: () => { run.cancelled = true; } };
    }),
  } as never;
  const router = { plan: vi.fn(), resolveTime: vi.fn(), setTransfers: vi.fn(), free: vi.fn(), isAlive: () => true,
    ...(withChannel ? { arriveBy: channel } : {}) } as unknown as PtRouterHandle;
  useGtfsDataStore.setState({ ptRouter: router });
}

const recommended = (arrival: string): Itinerary[] => [{
  legs: [], departureTime: arrival, arrivalTime: arrival, durationSeconds: 0, transfers: 0, walkingDistanceMeters: 0,
}];

function Page({ origin = ORIGIN, destination = DEST, page = [] as Itinerary[], onSelect = () => {} }: { origin?: BaseEndpoint; destination?: BaseEndpoint; page?: Itinerary[]; onSelect?: (itinerary: Itinerary) => void }) {
  return (
    <MemoryRouter>
      <ArriveByToolbar origin={origin} destination={destination} recommended={page} recommendedInitial />
      <ArriveByResults origin={origin} destination={destination} onSelect={onSelect}>
        <div data-testid="normal-results">normal</div>
      </ArriveByResults>
    </MemoryRouter>
  );
}

const cardTexts = () => screen.queryAllByTestId("itinerary-card").map((c) => c.textContent ?? "");
const order = () => cardTexts().map((t) => ["L1", "F2", "W3"].find((n) => t.includes(n)));
const emit = (s: ArriveBySearchState, run = runs[runs.length - 1]!) => act(() => { run.onUpdate(s); });

/** Open the folded time controls (if folded) and choose Arrive by. */
function chooseArriveBy(): void {
  const summary = screen.getByTestId("when-summary");
  if (summary.getAttribute("aria-expanded") !== "true") fireEvent.click(summary);
  fireEvent.click(screen.getByRole("button", { name: "Arrive by" }));
}

async function applyDefault(): Promise<void> {
  chooseArriveBy();
  await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId("arrive-by-apply"));
  await waitFor(() => expect(runs).toHaveLength(1));
}

beforeEach(() => {
  useArriveByUi.setState({ cityId: null, mode: "leave", leaveOption: "now", leaveAtMs: null, draftMs: null, edited: false, draftVersion: 0, appliedMs: null, defaults: {} });
  useRoutingStore.setState({ ranking: "fastest" });
  useSettingsStore.setState({ searchPowerMode: "balanced" });
  useGuidanceStore.setState({ phase: "idle", itinerary: null });
  useCityStore.setState({ activeCity: { ...useCityStore.getState().activeCity, tz: TZ } });
  vi.mocked(prepareArriveBy).mockReset().mockResolvedValue({
    kind: "ready",
    prepared: { input: INPUT, origin: { lat: 54.7, lon: 25.2 }, destination: { lat: 54.8, lon: 25.3 },
      stops: new Map(), runToCatchStops: new Set() },
  });
  installRouter();
  performance.clearMarks();
});
afterEach(() => {
  cleanup();
  useGuidanceStore.setState({ phase: "idle", itinerary: null });
  vi.unstubAllEnvs();
});

describe("Battery saver guidance owner retirement", () => {
  it("releases the owner after a confirmed early selection drains", async () => {
    vi.stubEnv("VITE_PTN_SEARCH_POWER_MODES", "1");
    useSettingsStore.setState({ searchPowerMode: "battery-saver" });
    const page = render(<Page onSelect={itinerary => useGuidanceStore.setState({ phase: "navigating", itinerary })} />);
    chooseArriveBy();
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(runs).toHaveLength(1));
    emit(state("latest", [LATEST]));
    await waitFor(() => expect(cardTexts()).toHaveLength(1));
    fireEvent.click(screen.getByTestId("itinerary-card"));
    page.unmount();
    expect(runs[0]!.cancelled).toBe(true);
    expect(channel.releaseIdle).not.toHaveBeenCalled();
    await act(async () => runs[0]!.settle(state("cancelled")));
    expect(channel.releaseIdle).toHaveBeenCalledTimes(1);
  });

  it.each(["balanced", "stopped", "unselected"] as const)("keeps the owner if guidance policy becomes %s", async (control) => {
    vi.stubEnv("VITE_PTN_SEARCH_POWER_MODES", "1");
    useSettingsStore.setState({ searchPowerMode: "battery-saver" });
    const trip = recommended("2026-10-12T10:00:00Z")[0]!;
    const page = render(<Page onSelect={itinerary => useGuidanceStore.setState({ phase: "navigating", itinerary })} />);
    chooseArriveBy();
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(runs).toHaveLength(1));
    emit(state("latest", [LATEST]));
    await waitFor(() => expect(cardTexts()).toHaveLength(1));
    if (control === "unselected") useGuidanceStore.setState({ phase: "navigating", itinerary: trip });
    else fireEvent.click(screen.getByTestId("itinerary-card"));
    page.unmount();
    if (control === "balanced") useSettingsStore.setState({ searchPowerMode: "balanced" });
    if (control === "stopped") useGuidanceStore.setState({ phase: "idle", itinerary: null });
    await act(async () => runs[0]!.settle(state("cancelled")));
    expect(channel.releaseIdle).not.toHaveBeenCalled();
  });
});

describe("Applied Arrive By elapsed budget", () => {
  it("keeps the certified latest card if only the remaining alternatives time out", async () => {
    let expire: (() => void) | undefined;
    const timer = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 60_000) expire = fn;
      return timer(fn, ms);
    }) as typeof setTimeout);
    try {
      render(<Page />);
      await applyDefault();
      emit(state("latest", [LATEST]));
      await waitFor(() => expect(cardTexts()).toHaveLength(1));
      await act(async () => expire!());
      expect(runs[0]!.cancelled).toBe(true);
      expect(cardTexts()).toHaveLength(1);
      expect(screen.getByTestId("arrive-by-results")).toHaveAttribute("data-status", "limited");
      expect(screen.getByTestId("arrive-by-notice")).toHaveTextContent("Route search timed out.");
      emit(state("complete", [LATEST, FAST]), runs[0]);
      expect(cardTexts()).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });

  it("retires an unresolved applied request and allows retry", async () => {
    let expire: (() => void) | undefined;
    const timer = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === 60_000) expire = fn;
      return timer(fn, ms);
    }) as typeof setTimeout);
    try {
      render(<Page />);
      await applyDefault();
      expect(expire).toBeDefined();
      await act(async () => expire!());
      expect(runs[0]!.cancelled).toBe(true);
      expect(screen.getByTestId("arrive-by-notice")).toHaveTextContent("Route search timed out.");
      fireEvent.click(screen.getByRole("button", {name:"Try again"}));
      await waitFor(() => expect(runs).toHaveLength(2));
      emit(state("complete", [LATEST]));
      await waitFor(() => expect(cardTexts()).toHaveLength(1));
      emit(state("failed"), runs[0]);
      expect(cardTexts()).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });
});

describe("Arrive-by toolbar", () => {
  it("skips both speculative warm-ups in Battery saver and searches on Apply", async () => {
    vi.stubEnv("VITE_PTN_SEARCH_POWER_MODES", "1");
    useSettingsStore.setState({ searchPowerMode: "battery-saver" });
    render(<Page page={recommended("2026-10-12T07:12:01Z")} />);
    await act(async () => {});
    expect(prepareArriveBy).not.toHaveBeenCalled();

    chooseArriveBy();
    await act(async () => {});
    expect(prepareArriveBy).not.toHaveBeenCalled();
    expect(channel.warm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(prepareArriveBy).toHaveBeenCalledTimes(1);
    expect(channel.warm).not.toHaveBeenCalled();
  });

  it("does not prepare a speculative warm-up in a hidden page", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      render(<Page page={recommended("2026-10-12T07:12:01Z")} />);
      await act(async () => {});
      expect(prepareArriveBy).not.toHaveBeenCalled();
      expect(channel.warm).not.toHaveBeenCalled();
    } finally { visibility.mockRestore(); }
  });

  it("does not dispatch preparation that finishes after becoming hidden", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const prepare = vi.mocked(prepareArriveBy);
    const normally = prepare.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    prepare.mockImplementationOnce(async (...args) => { await held; return normally(...args); });
    try {
      render(<Page page={recommended("2026-10-12T07:12:01Z")} />);
      await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
      await act(async () => {
        visibility.mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        release();
      });
      expect(channel.warm).not.toHaveBeenCalled();
    } finally { visibility.mockRestore(); }
  });

  it.each(["hidden", "battery-saver"] as const)("retires a posted speculative warm-up when policy changes to %s", async (policy) => {
    vi.stubEnv("VITE_PTN_SEARCH_POWER_MODES", "1");
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let release!: () => void;
    channel.warm.mockImplementationOnce(async () => { await new Promise<void>(r => { release = r; }); return "dropped"; });
    try {
      render(<Page page={recommended("2026-10-12T07:12:01Z")} />);
      await waitFor(() => expect(channel.warm).toHaveBeenCalledOnce());
      const signal = channel.warm.mock.calls[0]![1] as AbortSignal;
      expect(signal?.aborted).toBe(false);
      await act(async () => {
        if (policy === "hidden") {
          visibility.mockReturnValue("hidden");
          document.dispatchEvent(new Event("visibilitychange"));
        } else useSettingsStore.setState({ searchPowerMode: "battery-saver" });
      });
      expect(signal.aborted).toBe(true);
    } finally { release?.(); visibility.mockRestore(); }
  });

  it("fills the default from the initial Recommended page and warms that query once, in Leave now (H75)", async () => {
    render(<Page page={recommended("2026-10-12T07:12:01Z")} />);
    const deadline = Date.parse("2026-10-12T07:13:00Z");
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
    expect(useArriveByUi.getState().mode).toBe("leave");
    expect(prepareArriveBy).toHaveBeenCalledWith(ORIGIN, DEST, deadline, useGtfsDataStore.getState().ptRouter, "results", expect.any(Function), expect.any(AbortSignal));
    expect(channel.warm).toHaveBeenCalledWith(INPUT, expect.any(AbortSignal));
    await waitFor(() => expect(performance.getEntriesByName(ARRIVE_BY_MARKS.warm)).toHaveLength(1));
    expect(performance.getEntriesByName(ARRIVE_BY_MARKS.warm)[0]).toMatchObject({ detail: { result: "ran", deadlineMs: deadline, trigger: "results" } });
    // Choosing Arrive by fills that deadline and finds its query warm already.
    chooseArriveBy();
    expect(screen.getByTestId("arrive-by-date")).toHaveValue("2026-10-12");
    expect(screen.getByTestId("arrive-by-time")).toHaveValue("10:13");
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(channel.warm).toHaveBeenCalledTimes(1);
    expect(prepareArriveBy).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(0);
    expect(screen.getByTestId("normal-results")).toBeInTheDocument();
    expect(performance.getEntriesByName(ARRIVE_BY_MARKS.choose)).toHaveLength(1);
  });

  it("in Leave now, warms for each initial Recommended list, not for endpoints alone", async () => {
    const { rerender } = render(<Page />);
    rerender(<Page origin={OTHER} />);
    await act(async () => { await Promise.resolve(); });
    expect(channel.warm).not.toHaveBeenCalled();
    expect(prepareArriveBy).not.toHaveBeenCalled();
    const first = recommended("2026-10-12T07:12:01Z");
    rerender(<Page origin={OTHER} page={first} />);
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
    // The same list again posts nothing; a new list (new settings) warms again.
    rerender(<Page origin={OTHER} page={first} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(channel.warm).toHaveBeenCalledTimes(1);
    rerender(<Page origin={OTHER} page={recommended("2026-10-12T07:12:01Z")} />);
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(2));
    // Not for a later page of the list.
    render(<MemoryRouter><ArriveByToolbar origin={ORIGIN} destination={DEST} recommended={first} recommendedInitial={false} /></MemoryRouter>);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(channel.warm).toHaveBeenCalledTimes(2);
  });

  it("does not post a warm-up when Apply retires its preparation", async () => {
    render(<Page />);
    const prepare = vi.mocked(prepareArriveBy);
    const prepareNormally = prepare.getMockImplementation()!;
    let releaseWarm!: () => void;
    const held = new Promise<void>(resolve => { releaseWarm = resolve; });
    prepare.mockImplementationOnce(async (...args) => {
      await held;
      return prepareNormally(...args);
    });
    chooseArriveBy();
    await waitFor(() => expect(prepareArriveBy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(runs).toHaveLength(1));

    await act(async () => { releaseWarm(); });
    expect(channel.warm).not.toHaveBeenCalled();
  });

  it("choosing Arrive by warms when no shown list was warmed; back to Leave now posts nothing more", async () => {
    const { rerender } = render(<Page />);
    chooseArriveBy();
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(performance.getEntriesByName(ARRIVE_BY_MARKS.warm)[0]).toMatchObject({ detail: { trigger: "choice" } }));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    rerender(<Page />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(channel.warm).toHaveBeenCalledTimes(1);
  });

  it("posts no warm-up for deadline edits; Apply dispatches one search at the edited deadline", async () => {
    render(<Page />);
    chooseArriveBy();
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByTestId("arrive-by-date"), { target: { value: "2026-10-12" } });
    fireEvent.change(screen.getByTestId("arrive-by-time"), { target: { value: "10:00" } });
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(channel.warm).toHaveBeenCalledTimes(1);
    expect(prepareArriveBy).toHaveBeenLastCalledWith(ORIGIN, DEST, Date.parse("2026-10-12T10:00:00+03:00"), expect.anything(), "apply", expect.any(Function), expect.any(AbortSignal));
    // Applying folds the controls; reopened, the applied deadline cannot be applied again.
    expect(screen.queryByTestId("arrive-by-apply")).not.toBeInTheDocument();
    expect(screen.getByTestId("when-summary")).toHaveTextContent("Arrive by");
    fireEvent.click(screen.getByTestId("when-summary"));
    expect(screen.getByTestId("arrive-by-apply")).toBeDisabled();
  });

  it("warms when the endpoints arrive after the choice", async () => {
    const { rerender } = render(<Page destination={null as unknown as BaseEndpoint} />);
    chooseArriveBy();
    await act(async () => { await Promise.resolve(); });
    expect(channel.warm).not.toHaveBeenCalled();
    rerender(<Page />);
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
  });

  it("is one summary button beside the sort chip until opened", () => {
    render(<MemoryRouter><ArriveByToolbar origin={ORIGIN} destination={DEST} recommended={[]} recommendedInitial
      sort={<button type="button">Fastest</button>} filters={<button type="button">Bus</button>} /></MemoryRouter>);
    const summary = screen.getByTestId("when-summary");
    expect(summary).toHaveTextContent("When: Now (Leave now)");
    expect(summary).toHaveAttribute("aria-expanded", "false");
    expect(summary.parentElement).toContainElement(screen.getByRole("button", { name: "Fastest" }));
    expect(summary.parentElement).not.toContainElement(screen.getByRole("button", { name: "Bus" }));
    expect(screen.queryByRole("button", { name: "Arrive by" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("leave-in15")).not.toBeInTheDocument();
    fireEvent.click(summary);
    expect(summary).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Leave" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Arrive by" })).toHaveAttribute("aria-pressed", "false");
  });

  it("folds after a preset and says the chosen time; Pick time stays open", () => {
    const onDepartAt = vi.fn();
    render(<MemoryRouter><ArriveByToolbar origin={ORIGIN} destination={DEST} recommended={[]} recommendedInitial onDepartAt={onDepartAt} /></MemoryRouter>);
    const summary = screen.getByTestId("when-summary");
    fireEvent.click(summary);
    fireEvent.click(screen.getByTestId("leave-in15"));
    expect(screen.queryByTestId("leave-in15")).not.toBeInTheDocument();
    expect(summary.textContent).toMatch(/^When: Leave (\S+ )?\d\d:\d\d$/);
    expect(onDepartAt).toHaveBeenCalledTimes(1);
    fireEvent.click(summary);
    fireEvent.click(screen.getByTestId("leave-custom"));
    expect(screen.getByTestId("leave-time")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("leave-now"));
    expect(summary).toHaveTextContent("When: Now (Leave now)");
    expect(summary).toHaveAttribute("aria-expanded", "false");
  });

  it("folding an unapplied Arrive by returns to Leave", () => {
    render(<Page />);
    chooseArriveBy();
    expect(useArriveByUi.getState().mode).toBe("arrive-by");
    fireEvent.click(screen.getByTestId("when-summary"));
    expect(useArriveByUi.getState().mode).toBe("leave");
    expect(screen.getByTestId("when-summary")).toHaveTextContent("When: Now (Leave now)");
    expect(screen.queryByTestId("arrive-by-apply")).not.toBeInTheDocument();
  });

  it("opens a modal When sheet outside the header, so the results do not move", () => {
    render(<Page />);
    const toolbar = screen.getByTestId("arrive-by-toolbar");
    const summary = screen.getByTestId("when-summary");
    expect(summary).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(summary);
    const sheet = screen.getByRole("dialog", { name: "When" });
    expect(sheet).toHaveAttribute("aria-modal", "true");
    expect(toolbar).not.toContainElement(sheet);
    expect(sheet).toContainElement(document.activeElement as HTMLElement);
  });

  it("closes on Esc, backdrop and Close, returning focus to the chip and falling back to Leave", () => {
    render(<Page />);
    const summary = screen.getByTestId("when-summary");
    for (const how of ["esc", "backdrop", "close"] as const) {
      summary.focus();
      chooseArriveBy();
      expect(useArriveByUi.getState().mode).toBe("arrive-by");
      if (how === "esc") fireEvent.keyDown(document, { key: "Escape" });
      else fireEvent.click(screen.getByTestId(how === "backdrop" ? "when-backdrop" : "when-close"));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(useArriveByUi.getState().mode).toBe("leave");
      expect(document.activeElement).toBe(summary);
      expect(screen.getByTestId("when-status")).toHaveTextContent("Arrive by not applied");
    }
  });

  it("keeps Pick time as a draft until Done", () => {
    const onDepartAt = vi.fn();
    render(<MemoryRouter><ArriveByToolbar origin={ORIGIN} destination={DEST} recommended={[]} recommendedInitial onDepartAt={onDepartAt} /></MemoryRouter>);
    fireEvent.click(screen.getByTestId("when-summary"));
    fireEvent.click(screen.getByTestId("leave-custom"));
    fireEvent.change(screen.getByTestId("leave-date"), { target: { value: "2026-10-12" } });
    fireEvent.change(screen.getByTestId("leave-time"), { target: { value: "09:30" } });
    expect(onDepartAt).not.toHaveBeenCalled();
    expect(useArriveByUi.getState().leaveAtMs).toBeNull();
    fireEvent.click(screen.getByTestId("leave-done"));
    expect(onDepartAt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("when-summary")).toHaveTextContent("09:30");
    expect(screen.getByTestId("when-status")).toHaveTextContent("When: Leave");
  });

  it("labels the visible results with the applied time while a deadline is still a draft", () => {
    render(<Page />);
    chooseArriveBy();
    expect(screen.getByTestId("normal-results")).toBeInTheDocument();
    expect(screen.getByTestId("when-summary")).toHaveTextContent("When: Now (Leave now)");
    expect(screen.getByTestId("arrive-by-apply")).toBeEnabled();
  });

  it("never opens by itself: a restored unapplied Arrive by starts closed, as Leave", () => {
    useArriveByUi.setState({ mode: "arrive-by", draftMs: Date.parse("2026-10-12T07:13:00Z"), appliedMs: null });
    render(<Page />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useArriveByUi.getState().mode).toBe("leave");
    expect(screen.getByTestId("when-summary")).toHaveTextContent("When: Now (Leave now)");
  });

  it("resets to Leave now when the city changes", async () => {
    render(<Page />);
    await applyDefault();
    act(() => { useCityStore.setState({ activeCity: { ...useCityStore.getState().activeCity, id: "elsewhere" } }); });
    await waitFor(() => expect(screen.getByTestId("normal-results")).toBeInTheDocument());
    expect(useArriveByUi.getState().mode).toBe("leave");
    expect(runs[0]!.cancelled).toBe(true);
  });
});

describe("Arrive-by results", () => {
  it("probes only after results settle and opens a later plan within the original deadline", async () => {
    vi.stubEnv("VITE_PTN_VERIFIED_LATER_JOURNEY", "1");
    const deadline = Date.parse("2026-10-12T07:00:00Z");
    const nowMs = Date.parse("2026-10-12T06:12:00Z");
    const clock = vi.spyOn(serverTime, "now").mockReturnValue(nowMs);
    const ctx = {
      serviceDate: SCOPE.serviceDate, tz: TZ, origin: ORIGIN, destination: DEST,
      labels: { origin: "A", destination: "B" }, stops: new Map(), headsigns: new Map(),
      routeColors: new Map(), runToCatchStops: new Set<string>(),
    };
    const makePlan = (name: string, depart: number, duration: number) => {
      const candidate = arriveByItinerary(option(name, depart, duration, []), ctx);
      candidate.legs[0].routeId = LATEST.journey.rides[0].routeId;
      return candidate;
    };
    const overrun = makePlan("overrun", 33200, 3000);
    const viable = makePlan("later", 33600, 2400);
    const findLaterPlans = vi.fn(async () => [overrun, viable]);
    const onSelect = vi.fn();
    useArriveByUi.setState({ appliedMs: deadline });
    try {
      render(<MemoryRouter>
        <ArriveByResults origin={ORIGIN} destination={DEST} onSelect={onSelect} findLaterPlans={findLaterPlans}>
          <div />
        </ArriveByResults>
      </MemoryRouter>);
      await waitFor(() => expect(runs).toHaveLength(1));
      emit(state("latest", [LATEST]));
      await waitFor(() => expect(order()).toEqual(["L1"]));
      expect(findLaterPlans).not.toHaveBeenCalled();
      emit(state("complete", [LATEST]));
      fireEvent.click(await screen.findByRole("button", { name: /also leaves at .* arrives at/i }));
      expect(findLaterPlans).toHaveBeenCalledExactlyOnceWith(new Date(nowMs), expect.any(AbortSignal), { routeId: LATEST.journey.rides[0].routeId, boardStopId: "A", alightStopId: "B", direct: true });
      expect(onSelect).toHaveBeenCalledWith(viable);
      expect(runs).toHaveLength(1);
      expect(runs[0].cancelled).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it("offers an earlier different route on request while enforcing the applied deadline", async () => {
    vi.stubEnv("VITE_PTN_SHOW_JOURNEY_ALTERNATIVES", "1");
    const deadline = Date.parse("2026-10-12T07:00:00Z");
    const nowMs = Date.parse("2026-10-12T06:00:00Z");
    const clock = vi.spyOn(serverTime, "now").mockReturnValue(nowMs);
    const ctx = {
      serviceDate: SCOPE.serviceDate, tz: TZ, origin: ORIGIN, destination: DEST,
      labels: { origin: "A", destination: "B" }, stops: new Map(), headsigns: new Map(),
      routeColors: new Map(), runToCatchStops: new Set<string>(),
    };
    const earlier = arriveByItinerary(option("early", 32700, 3240, []), ctx);
    const overrun = arriveByItinerary(option("overrun", 32700, 3360, []), ctx);
    const findLaterPlans = vi.fn(async () => []);
    const findDifferentPlans = vi.fn(async () => [overrun, earlier]);
    const onSelect = vi.fn();
    useArriveByUi.setState({ appliedMs: deadline });
    try {
      render(<MemoryRouter>
        <ArriveByResults origin={ORIGIN} destination={DEST} onSelect={onSelect}
          findLaterPlans={findLaterPlans} findDifferentPlans={findDifferentPlans}><div /></ArriveByResults>
      </MemoryRouter>);
      await waitFor(() => expect(runs).toHaveLength(1));
      emit(state("latest", [LATEST]));
      await waitFor(() => expect(order()).toEqual(["L1"]));
      expect(screen.queryByRole("button", { name: "Show alternatives" })).toBeNull();
      emit(state("complete", [LATEST]));
      fireEvent.click(await screen.findByRole("button", { name: "Show alternatives" }));
      fireEvent.click(await screen.findByRole("button", { name: /Take early.*arrives/i }));
      expect(findDifferentPlans).toHaveBeenCalledExactlyOnceWith(new Date(nowMs), expect.any(AbortSignal), "r-L1", deadline, ["r-L1"]);
      expect(screen.queryByRole("button", { name: /Take overrun/i })).toBeNull();
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(earlier);
      expect(order()).toEqual(["L1"]);
    } finally {
      clock.mockRestore();
    }
  });

  it("switches the applied search to closest arrival and renders its result", async () => {
    vi.stubEnv("VITE_PTN_CLOSEST_ARRIVAL", "1");
    render(<Page />);
    await applyDefault();
    const control = screen.getByRole("button", { name: "Closest arrival" });
    fireEvent.click(control);
    expect(control).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[0]!.cancelled).toBe(true);
    expect(runs[1]!.input.objective).toBe("closest-arrival");
    emit(state("complete", [option("C5", 33000, 2400, [])]));
    await waitFor(() => expect(cardTexts()).toEqual([expect.stringContaining("C5")]));
    expect(screen.getByRole("status")).toHaveTextContent("Closest arrival by");
  });

  it("shows loading, then the latest card, then every option latest first", async () => {
    render(<Page />);
    await applyDefault();
    expect(screen.queryByTestId("normal-results")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Closest arrival" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Finding the latest departure");
    expect(cardTexts()).toHaveLength(0);
    emit(state("latest", [LATEST]));
    await waitFor(() => expect(order()).toEqual(["L1"]));
    expect(screen.getByRole("status")).toHaveTextContent("Latest departure shown");
    emit(state("complete", [LATEST, FAST, FEW]));
    await waitFor(() => expect(order()).toEqual(["L1", "F2", "W3"]));
    expect(screen.getByRole("status")).toHaveTextContent(/latest departure first/i);
    // The mark follows the paint, so it can land just after the cards appear.
    await waitFor(() => {
      const shown = performance.getEntriesByName(ARRIVE_BY_MARKS.shown) as PerformanceMark[];
      expect(shown.map((m) => (m.detail as { status: string }).status)).toEqual(["latest", "complete"]);
    });
  });

  it("marks the applied search's page steps (H73) without changing what it shows", async () => {
    render(<Page />);
    await applyDefault();
    expect(prepareArriveBy).toHaveBeenLastCalledWith(ORIGIN, DEST, expect.any(Number), expect.anything(), "apply", expect.any(Function), expect.any(AbortSignal));
    emit(state("latest", [LATEST]));
    await waitFor(() => expect(order()).toEqual(["L1"]));
    const marks = (name: string) => performance.getEntriesByName(name) as PerformanceMark[];
    expect(marks(ARRIVE_BY_MARKS.effect)).toHaveLength(1);
    await waitFor(() => expect(marks(ARRIVE_BY_MARKS.view).map((m) => (m.detail as { status: string }).status))
      .toEqual(["pending", "latest"]));
    const cards = marks(ARRIVE_BY_MARKS.cards).map((m) => ({ end: m.startTime, ...(m.detail as ArriveByCardsMark) }));
    expect(cards.map((c) => [c.status, c.options, c.trips])).toEqual([["pending", 0, 0], ["latest", 1, 1]]);
    // The pending update has no cards, so it reads no table (H73 step 2).
    expect(cards[0]).toMatchObject({ routes: 0, tripsRead: cards[0]!.start, routesRead: cards[0]!.start });
    for (const c of cards) {
      expect(c.start).toBeLessThanOrEqual(c.tripsRead);
      expect(c.start).toBeLessThanOrEqual(c.routesRead);
      expect(Math.max(c.tripsRead, c.routesRead)).toBeLessThanOrEqual(c.end);
    }
  });

  it("reorders equal departures on a sort change without a new search", async () => {
    render(<Page />);
    await applyDefault();
    emit(state("complete", [LATEST, FAST, FEW]));
    await waitFor(() => expect(order()).toEqual(["L1", "F2", "W3"]));
    act(() => { useRoutingStore.setState({ ranking: "least_walking" }); });
    // Equal walking (none) falls back to duration; fewest transfers is equal too.
    expect(order()).toEqual(["L1", "F2", "W3"]);
    const few = option("W3", 30000, 2400, ["fewest-transfers", "least-walking"], 0);
    const fast = option("F2", 30000, 1500, ["fastest"], 2);
    emit(state("complete", [LATEST, fast, few]));
    act(() => { useRoutingStore.setState({ ranking: "fewest_transfers" }); });
    await waitFor(() => expect(order()).toEqual(["L1", "W3", "F2"]));
    act(() => { useRoutingStore.setState({ ranking: "fastest" }); });
    expect(order()).toEqual(["L1", "F2", "W3"]);
    expect(runs).toHaveLength(1);
  });

  it("offers leaving now for an expired deadline without starting a search", async () => {
    render(<Page />);
    chooseArriveBy();
    await waitFor(() => expect(channel.warm).toHaveBeenCalledTimes(1));
    vi.mocked(prepareArriveBy).mockResolvedValue({ kind: "expired" });
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    expect(await screen.findByTestId("arrive-by-notice")).toHaveTextContent("No upcoming journey");
    expect(runs).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Show journeys leaving now" })).toBeInTheDocument();
  });

  it("says when no journey meets the deadline and offers leaving now", async () => {
    render(<Page />);
    await applyDefault();
    emit(state("complete", []));
    await waitFor(() => expect(screen.getByTestId("arrive-by-notice")).toHaveTextContent("No upcoming journey in the search window"));
    fireEvent.click(screen.getByRole("button", { name: "Show journeys leaving now" }));
    expect(screen.getByTestId("normal-results")).toBeInTheDocument();
    expect(useArriveByUi.getState()).toMatchObject({ mode: "leave", appliedMs: null });
  });

  it("shows a failure with its stage and code, clears the latest card, and retries", async () => {
    render(<Page />);
    await applyDefault();
    emit(state("latest", [LATEST]));
    await waitFor(() => expect(order()).toEqual(["L1"]));
    emit(state("failed", [], { stage: "search", code: "WorkExhausted", message: "lookup" }));
    await waitFor(() => expect(screen.getByTestId("arrive-by-notice")).toHaveTextContent("failed (search/WorkExhausted)"));
    expect(cardTexts()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[0]!.cancelled).toBe(true);
  });

  it("rebuilds the retired routing worker when Arrive By is retried", async () => {
    const previous = useGtfsDataStore.getState().ptRouter!;
    const live = { ...previous, isAlive: () => true };
    const ensureOriginal = useGtfsDataStore.getState().ensureWasmReady;
    const ensure = vi.fn(async () => {
      useGtfsDataStore.setState({ ptRouter: live });
      return live;
    });
    useGtfsDataStore.setState({ ensureWasmReady: ensure });
    try {
      render(<Page />);
      await applyDefault();
      previous.isAlive = () => false;
      emit(state("failed", [], { stage: "search", code: "WorkExhausted", message: "lookup" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeVisible());
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(runs).toHaveLength(2));
      expect(ensure).toHaveBeenCalledTimes(1);
      expect(prepareArriveBy).toHaveBeenLastCalledWith(ORIGIN, DEST, expect.any(Number), live, "apply", expect.any(Function), expect.any(AbortSignal));
      expect(runs[0]!.cancelled).toBe(true);
    } finally {
      useGtfsDataStore.setState({ ensureWasmReady: ensureOriginal });
    }
  });

  it("rebuilds a retired Arrive By owner when the forward router remains alive", async () => {
    const previous = useGtfsDataStore.getState().ptRouter!;
    const live = { ...previous, arriveBy: { ...channel, isAlive: () => true } };
    const ensureOriginal = useGtfsDataStore.getState().ensureWasmReady;
    const ensure = vi.fn(async () => {
      useGtfsDataStore.setState({ ptRouter: live });
      return live;
    });
    useGtfsDataStore.setState({ ensureWasmReady: ensure });
    try {
      render(<Page />);
      await applyDefault();
      channel.isAlive = () => false;
      emit(state("failed", [], { stage: "transport", code: "WorkerUnavailable", message: "owner retired" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeVisible());
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(runs).toHaveLength(2));
      expect(ensure).toHaveBeenCalledExactlyOnceWith(expect.any(String), { preferCache: true, requireArriveBy: true });
      expect(previous.isAlive()).toBe(true);
      expect(runs[0]!.cancelled).toBe(true);
    } finally {
      useGtfsDataStore.setState({ ensureWasmReady: ensureOriginal });
    }
  });

  it("keeps certified latest visible with an incomplete notice, then clears on invalidation", async () => {
    render(<Page />); await applyDefault();
    emit(state("latest", [LATEST]));
    await waitFor(() => expect(order()).toEqual(["L1"]));
    emit(state("limited", [LATEST], { stage: "search", code: "ResourceLimit", resourceLimit: "lookup-work", message: "cap" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Other route options couldn’t be calculated"));
    expect(order()).toEqual(["L1"]);
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show journeys leaving now" })).toBeInTheDocument();
    emit(state("cancelled"));
    await waitFor(() => expect(cardTexts()).toHaveLength(0));
  });

  it("re-runs the applied search when an endpoint changes", async () => {
    const { rerender } = render(<Page />);
    await applyDefault();
    rerender(<Page origin={OTHER} />);
    await waitFor(() => expect(runs).toHaveLength(2));
    expect(runs[0]!.cancelled).toBe(true);
    expect(prepareArriveBy).toHaveBeenLastCalledWith(OTHER, DEST, expect.any(Number), expect.anything(), "apply", expect.any(Function), expect.any(AbortSignal));
  });

  it("retires applied preparation when the results unmount", async () => {
    const { unmount } = render(<Page />);
    await applyDefault();
    const assertCurrent = vi.mocked(prepareArriveBy).mock.lastCall?.[5];
    const signal = vi.mocked(prepareArriveBy).mock.lastCall?.[6];
    expect(signal?.aborted).toBe(false);
    expect(assertCurrent).toEqual(expect.any(Function));
    expect(assertCurrent).not.toThrow();
    unmount();
    expect(assertCurrent).toThrow("Arrive By search retired");
    expect(signal?.aborted).toBe(true);
  });

  it("ignores a superseded search's late update", async () => {
    const { rerender } = render(<Page />);
    await applyDefault();
    rerender(<Page origin={OTHER} />);
    await waitFor(() => expect(runs).toHaveLength(2));
    emit(state("complete", [LATEST]));
    await waitFor(() => expect(order()).toEqual(["L1"]));
    emit(state("complete", [FAST]), runs[0]);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(order()).toEqual(["L1"]);
  });

  it("says Arrive by is unavailable without the channel", async () => {
    installRouter(false);
    render(<Page />);
    chooseArriveBy();
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(screen.getByTestId("arrive-by-notice")).toHaveTextContent("not available"));
    expect(prepareArriveBy).not.toHaveBeenCalled();
  });

  it("reports endpoints without reachable stops", async () => {
    vi.mocked(prepareArriveBy).mockResolvedValue({ kind: "no-stops" });
    render(<Page />);
    chooseArriveBy();
    fireEvent.click(screen.getByTestId("arrive-by-apply"));
    await waitFor(() => expect(screen.getByTestId("arrive-by-notice")).toHaveTextContent("No transit stops"));
    expect(runs).toHaveLength(0);
  });
});
