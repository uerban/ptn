import { walkGraphClient, walkProfileFor } from "../services/walkGraphClient.ts";
import { captureCityData, StaleCityDataError } from "../services/cityData.ts";
import { effectiveExcludedModes } from "./settingsStore.ts";
import { excludedRouteIdsForCity } from "../services/routeGroups.ts";
import { create } from "zustand";
import type { BaseEndpoint, RankingCriteria } from "@pt/shared";
import { endpointCoord } from "@pt/shared/route-endpoint";
import {
  SearchOrchestrator,
  type SearchConfig,
} from "../services/searchOrchestrator.ts";
import type { RtComposedItinerary } from "../services/rtOverlay.ts";
import type { ReachableStop } from "../services/stopFinder.ts";
import { resolveToEntryStops } from "../services/resolveEndpoint.ts";
import { makeOsmTransferLookup, type RaptorIndex } from "../services/raptorIndex.ts";
import { useGtfsDataStore } from "./gtfsDataStore.ts";
import { useCityStore } from "./cityStore.ts";
import { useRtStore } from "./rtStore.ts";
import { useSettingsStore } from "./settingsStore.ts";
import { osrmClient } from "../services/osrmWasm.ts";
import { api } from "../services/api.ts";
import {
  PtEngineMisconfiguredError, StaleWasmInitError,
  PtWasmImportError, PtWasmInitError, PtWasmQueryError, PtWasmTimeError, PtWasmTransfersError,
} from "../services/raptorWasm.ts";
import { classifyEngineFailure, type EngineFailureKind } from "../services/engineFailure.ts";
import { makeRemoteStopPlanner } from "../services/routingSource.ts";

/**
 * Engine-class errors: thrown by the on-device planning boundary when the
 * `pt-wasm` router can't be built or its plan() call fails. Distinct from
 * generic search errors (network failure, "no stops in walk budget", etc.)
 * because the remediation differs — engine errors mean "the routing engine
 * itself failed to load/run". There is no second on-device engine to switch
 * to: the user's recovery is the consented remote search, and a deployment's
 * is re-checking the bundle pipeline.
 */
function isEngineError(err: unknown): boolean {
  return err instanceof PtEngineMisconfiguredError
    || err instanceof PtWasmImportError
    || err instanceof PtWasmInitError
    || err instanceof PtWasmQueryError
    || err instanceof PtWasmTimeError
    || err instanceof PtWasmTransfersError;
}

export interface SearchOptions {
  remote?: boolean;
  signal?: AbortSignal;
  /** The walk for the whole way, when it was found after the rides were returned. */
  onLateWalk?: (walk: RtComposedItinerary) => void;
}

interface RoutingState {
  results: RtComposedItinerary[];
  /** The server sent journeys, but none can be ridden: too early to reach, or removed by the operator. */
  serverRoutesUnusable: boolean;
  loading: boolean;
  error: string | null;
  /**
   * Wasm-engine setup/query failures land here, separate from
   * `error` (which carries generic search problems). The UI uses
   * `engineError` to render the `data-testid="engine-error"` surface
   * (`e2e/core/wasm-engine-failure.spec.ts`).
   */
  engineError: string | null;
  /**
 * Classified kind of the last engine failure, for the failure UX.
 */
  engineFailureKind: EngineFailureKind | null;
  /** Record an engine-class failure: stores the message AND the classified kind. */
  recordEngineFailure: (err: unknown) => void;
  ranking: RankingCriteria;
  /** Whether backend-assist is enabled (user opt-in) */
  backendAssist: boolean;
  /**
   * Pending origin/destination endpoints set via non-search-page flows (e.g.
   * MapTapActionSheet). SearchPage hydrates from these and clears them on
   * consume. Values are `BaseEndpoint` so the precision seam from
   * `persistMapTap` is already applied before reaching the store.
   */
  origin: BaseEndpoint | null;
  destination: BaseEndpoint | null;

  /**
   * Search accepts `BaseEndpoint` values. The store extracts `LatLon` via
   * `endpointCoord` before constructing `SearchConfig` — the RAPTOR orchestrator
   * itself is never widened (see `searchOrchestrator.ts` seam invariant).
   * `resolveToEntryStops` is invoked once per endpoint as the privacy seam
   * (future milestones apply coarsening / redaction here).
   *
   * `opts.remote` opts this single search into the gated pt-serve remote
   * planner (the per-event "Search on the server" consent; ).
   */
  search: (origin: BaseEndpoint, destination: BaseEndpoint, departureTime: Date, opts?: SearchOptions) => Promise<void>;
  setRanking: (ranking: RankingCriteria) => void;
  setBackendAssist: (enabled: boolean) => void;
  setOrigin: (endpoint: BaseEndpoint) => void;
  setDestination: (endpoint: BaseEndpoint) => void;
  clear: () => void;
}

interface PlanJourneysOptions {
  signal?: AbortSignal;
  isCurrent: () => boolean;
  remote?: boolean;
  onLateWalk?: (walk: RtComposedItinerary) => void;
  backendAssist: boolean;
  ranking: RankingCriteria;
  /** Where the rider can board and when, instead of the walk from `origin`. */
  entryStops?: ReachableStop[];
}

/** Plan with the rider's settings. Writes nothing to the store. */
async function planJourneys(
  data: ReturnType<typeof captureCityData>,
  raptorIndex: RaptorIndex,
  origin: BaseEndpoint,
  destination: BaseEndpoint,
  departureTime: Date,
  opts: PlanJourneysOptions,
): Promise<{ itineraries: RtComposedItinerary[]; noStops: boolean; serverSentRoutes: boolean }> {
  const allStops = await data.gtfsStops.toArray();

  const {
    mobilityProfile,
    walkSpeedMps,
    maxWalkSecs,
    runToCatch,
  } = useSettingsStore.getState();

  const settings = useSettingsStore.getState();
  const modeExclusions = effectiveExcludedModes(settings, useCityStore.getState().activeCity.defaultExcludedModes);
  // The server cannot leave modes out and refuses to try. A city default
  // for a mode that does not run here changes nothing, so it is no reason to.
  const excludedModes = opts.remote
    ? modeExclusions.filter((mode) => settings.excludedModes.includes(mode) || raptorIndex.routes.some((route) => route.mode === mode))
    : modeExclusions;

  // Privacy seam: resolve each endpoint to its candidate entry stops before
  // any coord reaches the orchestrator. Future milestones apply coarsening
  // / redaction at this boundary. An empty resolution means the endpoint
  // has no stops within the walk budget: only walking the whole way is
  // left, and without that the rider gets a clear error, not an empty list.
  const osmLookup = makeOsmTransferLookup(raptorIndex.footTransfers);
  const resolveOpts = { maxWalkSecs, walkSpeedMps, osmLookup };
  const originStops = opts.entryStops ?? resolveToEntryStops(origin, allStops, resolveOpts);
  const destStops = resolveToEntryStops(destination, allStops, {
    ...resolveOpts,
    role: "destination",
  });
  const noStops = originStops.length === 0 || destStops.length === 0;
  const cityId = useCityStore.getState().activeCity.id;

  const remotePlanner = opts.remote
    ? makeRemoteStopPlanner((request) => api.plan(request, opts.signal))
    : undefined;
  let serverSentRoutes = false;
  const config: SearchConfig = {
    signal: opts.signal,
    assertCurrent: () => {
      if (!opts.isCurrent()) throw new StaleWasmInitError();
    },
    raptorIndex,
    cityId,
    // Without stops at both ends no ride can be planned; only walking is tried.
    allStops: noStops ? [] : allStops,
    directWalkRoute: (from, to) => walkGraphClient.routeFor(cityId, from, to, walkProfileFor(mobilityProfile)),
    onLateWalk: opts.onLateWalk && ((walk) => { if (opts.isCurrent()) opts.onLateWalk?.(walk); }),
    getDelay: (tripId: string) => {
      // Stitch the trip delay together with its `receivedAt` stamp so
      // `applyRtOverlay`'s 120s freshness guard can drop stale entries.
      // Missing `receivedAt` (legacy/seeded data) is treated as fresh.
      const rtState = useRtStore.getState();
      const delay = rtState.getTripDelay(tripId);
      if (!delay) return null;
      const receivedAt = rtState.getReceivedAt(tripId);
      return { ...delay, receivedAt: receivedAt ?? undefined };
    },
    osrm: osrmClient,
    walkSpeedMps,
    maxWalkSecs,
    mobilityProfile,
    runToCatch,
    excludedModes: excludedModes.length > 0 ? excludedModes : undefined,
    excludedRouteIds: excludedRouteIdsForCity(raptorIndex, useCityStore.getState().activeCity, useSettingsStore.getState()),
    feedTz: useCityStore.getState().activeCity.tz,
    backendAssist: {
      enabled: opts.backendAssist,
      plan: api.plan.bind(api),
    },
    stopPlanner: remotePlanner && (async (query, date) => {
      const journeys = await remotePlanner(query, date);
      serverSentRoutes = journeys.length > 0;
      return journeys;
    }),
  };

  const orchestrator = new SearchOrchestrator(config);

  const itineraries = await orchestrator.search({
    origin: endpointCoord(origin),
    destination: endpointCoord(destination),
    departureTime,
    ranking: opts.ranking,
    entryStops: opts.entryStops,
    originStopId: origin.kind === "stop" ? origin.stopId : undefined,
    destStopId: destination.kind === "stop" ? destination.stopId : undefined,
    originStopIds: origin.kind === "stopGroup" ? [...origin.stopIds] : undefined,
    destStopIds: destination.kind === "stopGroup" ? [...destination.stopIds] : undefined,
  });
  return { itineraries, noStops, serverSentRoutes };
}

/**
 * Journeys from `departureTime` beside the list on screen, planned on the
 * device only: nothing is sent, and the list and its errors stay as they are.
 * Empty when they cannot be planned now.
 */
export function findJourneysOnDevice(...args: JourneyQuery): Promise<RtComposedItinerary[]> {
  return findJourneys(false, ...args);
}

/**
 * The same search on the server, which plans with live times and so finds
 * late vehicles the timetable says have left. Only for a rider who allowed
 * searching there: it rejects, and sends nothing, for anyone else.
 */
export function findJourneysOnServer(...args: JourneyQuery): Promise<RtComposedItinerary[]> {
  return findJourneys(true, ...args);
}

type JourneyQuery = [
  origin: BaseEndpoint,
  destination: BaseEndpoint,
  departureTime: Date,
  signal: AbortSignal,
  entryStops?: ReachableStop[],
];

async function findJourneys(
  remote: boolean,
  ...[origin, destination, departureTime, signal, entryStops]: JourneyQuery
): Promise<RtComposedItinerary[]> {
  const data = captureCityData();
  const { raptorIndex, loadedCityId } = useGtfsDataStore.getState();
  if (!raptorIndex || (loadedCityId != null && loadedCityId !== useCityStore.getState().activeCity.id)) return [];
  const releaseWalkGraph = walkGraphClient.retainForSearch();
  signal.addEventListener("abort", releaseWalkGraph, { once: true });
  try {
    const { itineraries } = await planJourneys(data, raptorIndex, origin, destination, departureTime, {
      signal,
      isCurrent: () => !signal.aborted,
      remote,
      backendAssist: false,
      ranking: useRoutingStore.getState().ranking,
      entryStops,
    });
    data.assertCurrent();
    return signal.aborted ? [] : itineraries;
  } finally {
    signal.removeEventListener("abort", releaseWalkGraph);
    releaseWalkGraph();
  }
}

/** Only the newest search may write its outcome to the store. */
let latestSearchToken = 0;

export const useRoutingStore = create<RoutingState>()((set, get) => ({
  results: [],
  serverRoutesUnusable: false,
  loading: false,
  error: null,
  engineError: null,
  engineFailureKind: null,
  ranking: "fastest",
  backendAssist: false,
  origin: null,
  destination: null,

  async search(origin: BaseEndpoint, destination: BaseEndpoint, departureTime: Date, opts?: SearchOptions) {
    const token = ++latestSearchToken;
    const signal = opts?.signal;
    const isCurrent = () => token === latestSearchToken && !signal?.aborted;
    const data = captureCityData();
    const {raptorIndex, loadedCityId} = useGtfsDataStore.getState();
    if (!raptorIndex || (loadedCityId != null && loadedCityId !== useCityStore.getState().activeCity.id)) {
      set({ error: "GTFS data not loaded. Please wait for sync to complete.", loading: false,
        results: [], engineError: null, engineFailureKind: null });
      return;
    }

    set({ loading: true, error: null, engineError: null, engineFailureKind: null, results: [], serverRoutesUnusable: false });

    const releaseWalkGraph = walkGraphClient.retainForSearch();
    // A search given up on may never settle; do not keep the graph for it.
    signal?.addEventListener("abort", releaseWalkGraph, { once: true });
    try {
      const { itineraries, noStops, serverSentRoutes } = await planJourneys(data, raptorIndex, origin, destination, departureTime, {
        signal,
        isCurrent,
        remote: opts?.remote,
        onLateWalk: opts?.onLateWalk,
        backendAssist: get().backendAssist,
        ranking: get().ranking,
      });

      data.assertCurrent();
      if (!isCurrent()) throw new StaleWasmInitError();
      set({
        results: itineraries,
        serverRoutesUnusable: serverSentRoutes && itineraries.every((itinerary) => itinerary.directWalk),
        loading: false,
        error: noStops && itineraries.length === 0
          ? "No transit stops within walking distance of origin or destination."
          : null,
      });
    } catch (err) {
      // Staleness: a reset()/city-switch/refresh invalidated the wasm build
      // mid-search, so THIS search is obsolete and a superseding one is already
      // in flight for the new generation. Do NOT surface an engine/search error.
      // RE-THROW (rather than resolve) so the caller's search effect skips its
      // result-handling: `results` was cleared to [] at search start, and a
      // resolved promise would be misread as a successful "no routes" outcome
      // (and could fire a provider-fallback server search). The caller's
      // `.catch` recognises StaleWasmInitError and drops it silently. `loading`
      // is dropped here too so the store state can't hang on a bare reset().
      if (err instanceof StaleCityDataError) throw new StaleWasmInitError();
      // The store now belongs to a newer search, or the page dropped this one.
      if (!isCurrent()) {
        if (token === latestSearchToken) set({ loading: false });
        throw new StaleWasmInitError();
      }
      if (err instanceof StaleWasmInitError) {
        set({ loading: false });
        throw err;
      }
      // Route engine-class throws to `engineError` so the UI's
      // `engine-error` testid surfaces only on actual engine failures,
      // not on generic search problems (network / no-stops / etc.).
      // Keep `error` empty in the engine-error case so the RouteResults
      // error branch renders the engine surface (precedence rule in
      // Search.tsx) instead of duplicating the message.
      if (isEngineError(err)) {
        get().recordEngineFailure(err);
      } else {
        // Use `.message` (not `String(err)`) so the class-name prefix (e.g.
        // "RoutingNotAllowedError: ") is stripped — parity with Search.tsx's
        // main effect, which surfaces the bare message.
        set({ error: err instanceof Error ? err.message : String(err), loading: false });
      }
    } finally {
      signal?.removeEventListener("abort", releaseWalkGraph);
      releaseWalkGraph();
    }
  },

  setRanking(ranking: RankingCriteria) {
    set({ ranking });
  },

  setBackendAssist(enabled: boolean) {
    set({ backendAssist: enabled });
  },

  recordEngineFailure(err: unknown) {
    set({
      engineError: err instanceof Error ? err.message : String(err),
      engineFailureKind: classifyEngineFailure(err),
      loading: false,
    });
  },

  setOrigin(endpoint: BaseEndpoint) {
    set({ origin: endpoint });
  },

  setDestination(endpoint: BaseEndpoint) {
    set({ destination: endpoint });
  },

  clear() {
    set({ results: [], error: null, engineError: null, engineFailureKind: null, loading: false });
  },
}));
