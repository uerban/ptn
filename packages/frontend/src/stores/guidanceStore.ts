import { create } from "zustand";
import type {
  Itinerary,
  GuidancePhase,
  LegStatus,
  RiderModeActivation,
  WalkingProgress,
  TransitProgress,
} from "@pt/shared";
import { useCityStore } from "./cityStore.ts";
import { useRtStore } from "./rtStore.ts";
import { clearGuidanceRecovery, saveGuidanceRecovery } from "../services/guidanceRecovery.ts";

interface GuidanceState {
  phase: GuidancePhase;
  itinerary: Itinerary | null;
  currentLegIndex: number;
  legStatuses: LegStatus[];
  walkingProgress: WalkingProgress | null;
  transitProgress: TransitProgress | null;
  riderModeActivation: RiderModeActivation | null;
  riderTripId: string | null;
  /**
   * The itinerary whose last leg the rider just completed — set only by
   * `advanceLeg` running off the end, never by a manual stop, so "arrived"
   * can be told from "gave up". Cleared by the next start, stop or reset.
   */
  completedItinerary: Itinerary | null;

  /** `resume` continues a journey saved before a reload, from `legIndex`. */
  startNavigation: (itinerary: Itinerary, legIndex?: number, resume?: boolean) => void;
  /** Follow `itinerary` from `legIndex` instead. A rider on board stays on board. */
  switchJourney: (itinerary: Itinerary, legIndex: number) => void;
  stopNavigation: () => void;
  advanceLeg: () => void;
  enterRiderMode: (activation: RiderModeActivation, tripId: string) => void;
  exitRiderMode: () => void;
  setWalkingProgress: (progress: WalkingProgress) => void;
  /** null: the rider is not on the vehicle (yet), whatever the leg says. */
  setTransitProgress: (progress: TransitProgress | null) => void;
  setTransferProximity: (isNearTransfer: boolean) => void;
  reset: () => void;
}

function computeLegStatuses(
  legCount: number,
  currentIndex: number
): LegStatus[] {
  return Array.from({ length: legCount }, (_, i) => {
    if (i < currentIndex) return "completed";
    if (i === currentIndex) return "current";
    if (i === currentIndex + 1) return "upcoming";
    return "future";
  });
}

const initialState = {
  phase: "idle" as GuidancePhase,
  itinerary: null as Itinerary | null,
  currentLegIndex: 0,
  legStatuses: [] as LegStatus[],
  walkingProgress: null as WalkingProgress | null,
  transitProgress: null as TransitProgress | null,
  riderModeActivation: null as RiderModeActivation | null,
  riderTripId: null as string | null,
  completedItinerary: null as Itinerary | null,
};

/** The city the journey was started in; the rider may look at another meanwhile. */
let tripCityId = "";
export const guidanceCityId = () => tripCityId;

export const useGuidanceStore = create<GuidanceState>()((set, get) => ({
  ...initialState,

  startNavigation: (itinerary: Itinerary, legIndex = 0, resume = false) => {
    if (!resume) clearGuidanceRecovery();
    tripCityId = useCityStore.getState().activeCity.id;
    set({
      phase: "navigating",
      itinerary,
      completedItinerary: null,
      currentLegIndex: legIndex,
      legStatuses: computeLegStatuses(itinerary.legs.length, legIndex),
      walkingProgress: null,
      transitProgress: null,
      riderModeActivation: null,
      riderTripId: null,
    });

    // Subscribe to RT data for every transit route in this itinerary. The
    // endpoint is /rt/<routeId> and answers with every trip on that route;
    // subscribing trip ids asked for routes that don't exist, so guidance
    // never received live data at all.
    const routeIds = [
      ...new Set(
        itinerary.legs.filter((leg) => leg.tripId && leg.routeId).map((leg) => leg.routeId!),
      ),
    ];
    if (routeIds.length > 0) {
      useRtStore.getState().subscribeRoutes(routeIds);
    }
    useRtStore.getState().setMode("navigating");
  },

  switchJourney: (itinerary, legIndex) => {
    const { phase, riderModeActivation, riderTripId, transitProgress, startNavigation } = get();
    startNavigation(itinerary, legIndex, true);
    if (phase === "riderMode" && riderTripId && itinerary.legs[legIndex]?.tripId === riderTripId) {
      set({ phase, riderModeActivation, riderTripId, transitProgress });
    }
  },

  stopNavigation: () => {
    useRtStore.getState().setMode("idle");
    useRtStore.getState().unsubscribeAll();
    set({ ...initialState });
  },

  advanceLeg: () => {
    const { itinerary, currentLegIndex, phase, riderTripId } = get();
    if (!itinerary) return;

    const nextIndex = currentLegIndex + 1;
    if (nextIndex >= itinerary.legs.length) {
      // Navigation complete — cleanup RT subscriptions
      useRtStore.getState().unsubscribeAll();
      useRtStore.getState().setMode("idle");
      set({ ...initialState, completedItinerary: itinerary });
      return;
    }

    const next = itinerary.legs[nextIndex];
    const continuesRide = phase === "riderMode" && riderTripId === itinerary.legs[currentLegIndex]?.tripId && next.inSeat && next.tripId;
    set({
      ...(continuesRide ? {riderTripId: next.tripId} : {}),
      currentLegIndex: nextIndex,
      legStatuses: computeLegStatuses(itinerary.legs.length, nextIndex),
      walkingProgress: null,
      transitProgress: null,
    });
  },

  enterRiderMode: (activation: RiderModeActivation, tripId: string) => {
    set({
      phase: "riderMode",
      riderModeActivation: activation,
      riderTripId: tripId,
    });
  },

  exitRiderMode: () => {
    const { itinerary } = get();
    set({
      phase: itinerary ? "navigating" : "idle",
      riderModeActivation: null,
      riderTripId: null,
    });
  },

  setWalkingProgress: (progress: WalkingProgress) => {
    set({ walkingProgress: progress });
  },

  setTransitProgress: (progress: TransitProgress | null) => {
    const previous = get().transitProgress;
    if (previous?.currentStopName === progress?.currentStopName &&
        previous?.stopsRemaining === progress?.stopsRemaining &&
        previous?.delaySeconds === progress?.delaySeconds) return;
    set({ transitProgress: progress });
  },

  setTransferProximity: (isNearTransfer: boolean) => {
    const rtStore = useRtStore.getState();
    if (isNearTransfer) {
      rtStore.setMode("transfer");
    } else if (get().phase !== "idle" && get().itinerary) {
      rtStore.setMode("navigating");
    }
  },

  reset: () => {
    useRtStore.getState().setMode("idle");
    useRtStore.getState().unsubscribeAll();
    set({ ...initialState });
  },
}));

// A reload can offer to continue the journey at the leg reached.
useGuidanceStore.subscribe((state, previous) => {
  if (state.itinerary === previous.itinerary && state.currentLegIndex === previous.currentLegIndex) return;
  if (state.itinerary) saveGuidanceRecovery(tripCityId, state.itinerary, state.currentLegIndex);
  else clearGuidanceRecovery();
});
