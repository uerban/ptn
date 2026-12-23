import { findDirectJourneyCandidate } from "./directJourneyCandidate.ts";
import { NEXT_DEPARTURE_FRESHNESS_WINDOW_MS } from "./nextDeparture.ts";
import type { FirstRideConstraint } from "@pt/shared";
import {captureTransferFloorState} from "./transferFloorState.ts";
import {SearchPipelineCapture, type PipelineCapture} from "./searchPipelineCapture.ts";
import { effectiveTransferFloor } from "./effectiveTransferRule.ts";
import type { RaptorTransitLeg } from "@pt/shared";
import { type FinalizationCapture } from "./searchFinalization.ts";
import { optionalPedestrianRoute } from "./pedestrianEvidence.ts";
import type { TransferWalkTime } from "./transferWalkEvidence.ts";
import { composeSearchResults, type CompositionCapture } from "./searchComposition.ts";
import { serviceDayFrame } from "./serviceDayFrame.ts";
/**
 * Route endpoint seam invariant.
 *
 * Consumers pass `LatLon` into `SearchOrchestrator`. The orchestrator,
 * `SearchConfig`, and `SearchQuery` are deliberately NOT widened to
 * `BaseEndpoint`. Endpoint-to-`LatLon` resolution happens UPSTREAM in
 * `routingStore.search`, which calls `resolveToEntryStops` (or
 * `endpointCoord`) and forwards the coord into this module.
 *
 * Do not import `BaseEndpoint` here. Any future privacy transform
 * (coarsening, snap, fallback-redaction) is applied at the store
 * boundary before coordinates reach this file.
 */
import { directWalkCandidate } from "./directWalkCandidate.ts";
import type { WalkRoute } from "./walkGraphClient.ts";
import type { LatLon, RaptorQuery, RankingCriteria, MobilityProfile, RoutingPreference, TransportMode, PlanRequest, RaptorItinerary } from "@pt/shared";
import {
  DEFAULT_WALK_SPEED_MPS,
  DEFAULT_MAX_WALK_SECS,
  FALLBACK_STOP_RADIUS_METERS,
  ROUTING_MAX_RESULTS,
} from "@pt/shared/constants";
import { minTransferSecsFor, riderWalkSpeedMps } from "@pt/shared/routing";
import { unixToGtfsSecs, unixToServiceDate } from "@pt/shared/time";
import type { RaptorIndex } from "./raptorIndex.ts";
import { makeOsmTransferLookup } from "./raptorIndex.ts";
import { clearGraphEndpointReach, graphEndpointReach } from "./graphEndpointReach.ts";
import type { OsrmWasmClient } from "./osrmWasm.ts";
import { resolveActiveServices } from "./serviceDay.ts";
import { planOnDevice, resolveDepartureOnDevice, type WasmPlanContext } from "./wasmPlanner.ts";
import { useGtfsDataStore } from "../stores/gtfsDataStore.ts";
import { type RtComposedItinerary } from "./rtOverlay.ts";
import {captureReachableStops, type ReachCapture} from "./searchReachCapture.ts";
import { nearestEvidencedStops, type ReachableStop } from "./stopFinder.ts";
import type { StopPlanner } from "./routingSource.ts";

interface StopLocation {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

export interface BackendAssistConfig {
  enabled: boolean;
  plan: (req: PlanRequest) => Promise<RaptorItinerary[]>;
}

export interface SearchConfig {
  /** Stop scheduling stages once the caller no longer owns this search. */
  assertCurrent?: () => void;
  signal?: AbortSignal;
  raptorIndex: RaptorIndex;
  /** Explicit local diagnostic observer; absent by default. */
  finalizationCapture?: (record: FinalizationCapture) => void;
  compositionCapture?: (record: CompositionCapture) => void;
  /** Local, opt-in directed endpoint reach observations, before planner execution. */
  reachCapture?: (record: ReachCapture) => void;
  pipelineCapture?: (record: PipelineCapture) => void;
  allStops: StopLocation[];
  getDelay: (tripId: string) => {
    delaySeconds: number;
    cancelled: boolean;
    deleted?: boolean;
    receivedAt?: number;
  } | null;
  osrm: Pick<OsrmWasmClient, "isReady" | "table" | "init">;
  /** City ID for lazy OSRM init (required if OSRM should be initialized on first search) */
  cityId?: string;
  /** Feed/agency IANA tz (CityConfig.tz). When set, the query resolves the
   *  feed-tz service-day + departureSecs; when absent, device-local (local user). */
  feedTz?: string;
  walkSpeedMps?: number;
  maxWalkSecs?: number;
  fallbackRadiusMeters?: number;
  maxResults?: number;
  backendAssist?: BackendAssistConfig;
  /** Local pedestrian route evidence; null means no usable path. */
  directWalkRoute?: (origin: LatLon, destination: LatLon) => Promise<WalkRoute | null>;
  /**
 * Strategy for the stop-anchored plan step. Default: on-device `planOnDevice` (`pt-wasm`). A
 * remote planner (pt-serve via gateRemoteRouting) is injected ONLY for the consented "search on
 * server" path — never as an automatic fallback for an on-device failure.
 */
  stopPlanner?: StopPlanner;
  /** Enable "run to catch": search the same walk-time budget at running pace */
  runToCatch?: boolean;
  /** Mobility profile for accessibility filtering */
  mobilityProfile?: MobilityProfile;
  /** Routing preference preset */
  routingPreference?: RoutingPreference;
  /** Transport modes to exclude from results */
  excludedModes?: TransportMode[];
  excludedRouteIds?: string[];
}

export interface SearchQuery {
  origin: LatLon;
  destination: LatLon;
  departureTime: Date;
  ranking: RankingCriteria;
  maxRounds?: number;
  shorterWalk?: boolean;
  firstRide?: FirstRideConstraint;
  directAlternative?: { deadlineMs: number; shownRoutes: readonly string[] };
  /**
   * Stop id the origin coordinate resolves to, when the caller's endpoint
   * was a `stop`-kind endpoint. Used by the OSM-walk override on
   * `findStopsInRadius`. The seam invariant still holds: this is an opaque
   * string id, not a `BaseEndpoint`.
   */
  originStopId?: string;
  /** Stop id for the destination endpoint; same contract as `originStopId`. */
  destStopId?: string;
  /**
   * Abstract stop-area member IDs. Only these platforms are seeded at zero
   * access cost when no specific platform is supplied.
   */
  originStopIds?: string[];
  /** Same as `originStopIds`, for the exit side. */
  destStopIds?: string[];
}

/** The endpoint fields of a query: what entry and exit stops are found from. */
export type EndpointStopsQuery = Pick<SearchQuery,
  "origin" | "destination" | "originStopId" | "destStopId" | "originStopIds" | "destStopIds">;

export interface EndpointStops {
  readonly entryStops: ReachableStop[];
  readonly exitStops: ReachableStop[];
}

/**
 * End-to-end on-device search orchestrator.
 *
 * Flow:
 * 1. Resolve active services for the query date
 * 2. Find reachable entry stops from origin (OSRM isochrone or radius fallback)
 * 3. Find reachable exit stops from destination (OSRM isochrone or radius fallback)
 * 4. Run RAPTOR (on-device `pt-wasm`) from entry stops to exit stops
 * 5. Compose results with walk times
 * 6. Apply RT delay overlay
 * 7. Rank and return top results
 */
export class SearchOrchestrator {
  private config: SearchConfig & Required<Pick<SearchConfig,
    "walkSpeedMps" | "maxWalkSecs" | "fallbackRadiusMeters" | "maxResults"
  >>;

  constructor(config: SearchConfig) {
    this.config = {
      walkSpeedMps: DEFAULT_WALK_SPEED_MPS,
      maxWalkSecs: DEFAULT_MAX_WALK_SECS,
      fallbackRadiusMeters: FALLBACK_STOP_RADIUS_METERS,
      maxResults: ROUTING_MAX_RESULTS,
      ...config,
    };
  }

  /**
   * A fresh WasmPlanContext per call, so `ptRouter`/`wasmEngine` are re-read at
   * each await boundary (engineer #2 race defense: a swap could land between
   * resolve and execute). `cityId` threads the search city so `ensureWasmReady`
   * builds/awaits the RIGHT city's router.
   */
  private onDeviceContext(): WasmPlanContext {
    const s = useGtfsDataStore.getState();
    return {
      ptRouter: s.ptRouter,
      cityId: this.config.cityId ?? "",
      wasmEngine: s.wasmEngine,
      ensureWasmReady: s.ensureWasmReady,
      getInitGeneration: s.getInitGeneration,
      assertCurrent: this.config.assertCurrent,
      signal: this.config.signal,
    };
  }

  /**
   * Service date and GTFS `Time` of one departure instant. The on-device engine
   * resolves it through the bundle (`PtRouter.resolveTime`). The consented remote
   * planner has no router to ask, so it reads the same definition from the feed
   * zone (`unixToGtfsSecs`), or the device zone when no feed zone is known.
   */
  async resolveDeparture(
    departureTime: Date,
    feedTz: string | undefined, trace?: SearchPipelineCapture,
  ): Promise<{ serviceDate: string; departureSecs: number }> {
    const unix = Math.floor(departureTime.getTime() / 1000);
    if (this.config.stopPlanner) {
      const tz = feedTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const serviceDate = unixToServiceDate(unix, tz);
      const result = {serviceDate: String(serviceDate), departureSecs: unixToGtfsSecs(unix, serviceDate, tz)};
      trace?.timeFrame({kind: "timezone", timeZone: tz, departureUnix: unix, timeOriginUnix: unix - result.departureSecs, ...result});
      return result;
    }
    const resolved = await resolveDepartureOnDevice(unix, this.onDeviceContext());
    trace?.timeFrame({kind: "engine", departureUnix: unix, ...resolved});
    return { serviceDate: resolved.serviceDate, departureSecs: resolved.departureSecs };
  }

  /**
   * Lazy OSRM init: try to initialize with a timeout so the first search can
   * benefit from OSRM if it loads quickly. Falls back to radius-based stop
   * lookup if init takes too long or fails.
   */
  private async awaitOsrm(query: EndpointStopsQuery): Promise<void> {
    if (query.originStopIds && !query.originStopId && query.destStopIds && !query.destStopId) {
      if (import.meta.env.VITE_PTN_GRAPH_ENDPOINT_WALKS === "1") clearGraphEndpointReach();
      return;
    }
    if (import.meta.env.VITE_PTN_GRAPH_ENDPOINT_WALKS === "1" && this.config.cityId) {
      const {cityId, mobilityProfile, maxWalkSecs, walkSpeedMps, runToCatch, signal, assertCurrent} = this.config;
      this.config.osrm = graphEndpointReach(cityId, mobilityProfile ?? "default", maxWalkSecs, walkSpeedMps, !!runToCatch, signal, assertCurrent, [query.origin, query.destination]);
    }
    const { osrm } = this.config;
    if (!osrm.isReady() && this.config.cityId) {
      try {
        if (import.meta.env.VITE_PTN_GRAPH_ENDPOINT_WALKS === "1") await osrm.init(this.config.cityId);
        else await Promise.race([
          osrm.init(this.config.cityId),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]);
      } catch (err) {
        console.warn("OSRM lazy init failed, using radius fallback:", err);
      }
      if (!osrm.isReady()) {
        console.warn("OSRM init timed out, using radius-based fallback");
      }
    }
  }

  /**
   * Reachable entry/exit stops (falls back to radius if OSRM not ready).
   * When the endpoint resolves to a known stop and the pre-computed
   * pedestrian transfer table covers that stop, the haversine fallback
   * path swaps in OSM-routed walk seconds so the stop-to-stop reach
   * doesn't get a false "across the river" hit.
   */
  private async findEndpointStops(query: EndpointStopsQuery, trace?: SearchPipelineCapture): Promise<EndpointStops> {
    const { raptorIndex, allStops, osrm, walkSpeedMps, maxWalkSecs, fallbackRadiusMeters } = this.config;
    const osmLookup = makeOsmTransferLookup(raptorIndex.footTransfers);
    const baseIsoOptions = {
      maxWalkSecs, walkSpeedMps, radiusMeters: fallbackRadiusMeters,
      runToCatch: this.config.runToCatch,
      osmLookup,
      ...(import.meta.env.VITE_PTN_GRAPH_ENDPOINT_WALKS === "1" && this.config.cityId ? {graphExpected: true} : {}),
    };
    const [entryStops, exitStops] = await Promise.all([
      captureReachableStops(
        query.origin, allStops,
        { ...baseIsoOptions, originStopId: query.originStopId, originStopIds: query.originStopIds, abstractGroup: true, role: "origin" },
        osrm, this.config.mobilityProfile, trace ? record => {trace.reach("entry", record); this.config.reachCapture?.(record);} : this.config.reachCapture,
      ),
      // Exit walk goes "candidate stop → destination" — pass destStopId
      // and role="destination" so both the transfer-table lookup and the
      // OSRM-WASM table query read in the correct directed pair. Using
      // originStopId / origin-role here would read "destination → candidate",
      // which is only equivalent when the routing engine is symmetric
      // (Dijkstra is; OSRM with its foot profile may not be).
      captureReachableStops(
        query.destination, allStops,
        { ...baseIsoOptions, destStopId: query.destStopId, destStopIds: query.destStopIds, abstractGroup: true, role: "destination" },
        osrm, this.config.mobilityProfile, trace ? record => {trace.reach("exit", record); this.config.reachCapture?.(record);} : this.config.reachCapture,
      ),
    ]);
    return { entryStops, exitStops };
  }

  /**
   * The entry and exit stops `search` plans from, for another search over the
   * same endpoints (the opt-in arrive-by experiment): the same OSRM wait and
   * the same reachable-stop rules.
   */
  async reachableStops(query: EndpointStopsQuery): Promise<EndpointStops> {
    this.config.assertCurrent?.();
    await this.awaitOsrm(query);
    this.config.assertCurrent?.();
    return this.findEndpointStops(query);
  }

  private compose(results: RaptorItinerary[], entry: ReachableStop[], exit: ReachableStop[], departureSecs: number,
    walking: RtComposedItinerary | null, ranking: RankingCriteria,
    floor?: (from: RaptorTransitLeg, to: RaptorTransitLeg) => number | null, trace?: SearchPipelineCapture): Promise<RtComposedItinerary[]> {
    const transferWalkTimes: TransferWalkTime[] = [];
    // The operator plans at its default pace. Use the local directed timetable
    // of footpaths when the detailed graph cannot revalidate a transfer.
    const lookup = this.config.stopPlanner && makeOsmTransferLookup(this.config.raptorIndex.footTransfers);
    if (lookup) {
      for (const { legs } of results) {
        for (const leg of legs) {
          if (leg.type !== "walk") continue;
          const walkSecs = lookup.getWalkSecs(leg.fromStopId, leg.toStopId);
          if (walkSecs !== undefined) {
            transferWalkTimes.push({ fromStopId: leg.fromStopId, toStopId: leg.toStopId, walkSecs });
          }
        }
      }
    }
    return composeSearchResults({itineraries: results,
      ...(transferWalkTimes.length ? { transferWalkTimes } : {}),
      entryWalks: entry,
      exitWalks: exit.map(({runToCatch: _run, ...s}) => s),
      departureSecs, stops: this.config.allStops, walking, ranking,
      walkSpeedMps: riderWalkSpeedMps(this.config.mobilityProfile, this.config.walkSpeedMps),
      maxResults: this.config.maxResults, minTransferSecs: minTransferSecsFor(this.config.mobilityProfile)},
      this.config.directWalkRoute, this.config.getDelay, floor, trace ? record => {trace.composition(record); this.config.compositionCapture?.(record);} : this.config.compositionCapture, this.config.finalizationCapture,
      floor && (trace || this.config.compositionCapture || this.config.finalizationCapture) ? () => captureTransferFloorState(this.config.raptorIndex) : undefined,
      this.config.assertCurrent);
  }

  async search(query: SearchQuery): Promise<RtComposedItinerary[]> {
    const trace = this.config.pipelineCapture ? new SearchPipelineCapture(query, this.config.pipelineCapture) : undefined;
    const output = await this.executeSearch(query, trace);
    trace?.finish(output);
    return output;
  }

  private async executeSearch(query: SearchQuery, trace?: SearchPipelineCapture): Promise<RtComposedItinerary[]> {
    performance.mark("ptn:search-start");
    const { raptorIndex, maxResults, walkSpeedMps, assertCurrent } = this.config;
    assertCurrent?.();

    // 0. Lazy OSRM init.
    await this.awaitOsrm(query);
    assertCurrent?.();

    let { entryStops, exitStops } = await this.findEndpointStops(query, trace);
    assertCurrent?.();
    if (query.shorterWalk) {
      entryStops = nearestEvidencedStops(entryStops);
      exitStops = nearestEvidencedStops(exitStops);
    }
    const { directAlternative } = query;
    const realtimeNow = Date.now();
    const direct = directAlternative && findDirectJourneyCandidate({
      index: raptorIndex, entry: entryStops, exit: exitStops,
      departureMs: query.departureTime.getTime(), deadlineMs: directAlternative.deadlineMs,
      feedTz: this.config.feedTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      excludedRoutes: new Set([...(this.config.excludedRouteIds ?? []), ...directAlternative.shownRoutes]),
      excludedModes: new Set(this.config.excludedModes),
      wheelchair: this.config.mobilityProfile === "wheelchair",
      isTripUnavailable: tripId => {
        const update = this.config.getDelay(tripId);
        return !!(update?.deleted || (update?.cancelled &&
          (update.receivedAt === undefined || realtimeNow - update.receivedAt < NEXT_DEPARTURE_FRESHNESS_WINDOW_MS)));
      },
    });
    // A diverse portfolio only needs a probe when it lacks an identified direct ride.
    if (!direct && directAlternative && directAlternative.shownRoutes.length > 1) return [];
    const firstRide = query.firstRide ?? direct;
    const abstractGroup = (query.originStopIds && !query.originStopId) || (query.destStopIds && !query.destStopId);
    const pedestrianRoute = !abstractGroup && this.config.directWalkRoute
      ? await optionalPedestrianRoute(() => this.config.directWalkRoute!(query.origin, query.destination)) : null;
    assertCurrent?.();
    trace?.direct(pedestrianRoute);
    if (entryStops.length === 0 || exitStops.length === 0) {
      const departureUnix = Math.floor(query.departureTime.getTime() / 1000);
      const timeZone = this.config.feedTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const frame = serviceDayFrame(departureUnix, timeZone);
      trace?.timeFrame({kind: "timezone", timeZone, departureUnix, serviceDate: frame.todayYmd,
        departureSecs: frame.nowSecs, timeOriginUnix: departureUnix - frame.nowSecs});
      const direct = directWalkCandidate(query.origin, query.destination, pedestrianRoute,
        frame.nowSecs, riderWalkSpeedMps(this.config.mobilityProfile, walkSpeedMps));
      return this.compose([], entryStops, exitStops, frame.nowSecs, direct, query.ranking, undefined, trace);
    }

    // 1. Resolve the departure into the engine's service-day frame. The engine
    // plans in GTFS `Time` against the bundle's own service-day origins, so a
    // DST date keeps every departure; wall-clock seconds would be an hour off.
    // It also scans every service date its horizon reaches, so there is no
    // v1-style overnight pass or early-morning empty-day short-circuit here.
    const feedTz = this.config.feedTz;
    const { serviceDate, departureSecs } = await this.resolveDeparture(query.departureTime, feedTz, trace);
    assertCurrent?.();
    const activeServiceIds = resolveActiveServices(raptorIndex.services, query.departureTime, feedTz);

    const walking = directWalkCandidate(query.origin, query.destination, pedestrianRoute,
      departureSecs, riderWalkSpeedMps(this.config.mobilityProfile, walkSpeedMps));
    const minTransferSecs = minTransferSecsFor(this.config.mobilityProfile);
    const floorFor = (from: RaptorTransitLeg, to: RaptorTransitLeg) => effectiveTransferFloor(raptorIndex, from, to, minTransferSecs);


    // 3. Build RAPTOR query (departureSecs hoisted above for the empty-services guard)
    const raptorQuery: RaptorQuery = {
      entryStops: entryStops.map((s) => ({ stopId: s.stopId, walkSecs: s.walkSecs })),
      exitStops: exitStops.map((s) => ({ stopId: s.stopId, walkSecs: s.walkSecs })),
      departureSecs,
      activeServiceIds,
      maxRounds: direct ? 1 : query.maxRounds,
      mobilityProfile: this.config.mobilityProfile,
      excludedModes: this.config.excludedModes,
      excludedRouteIds: this.config.excludedRouteIds,
      ...(firstRide ? { firstRide } : {}),
      // The engine's transfer walks at the rider's pace, as the entry and exit
      // walks above, and the profile's minimum transfer.
      walkSpeedMps: riderWalkSpeedMps(this.config.mobilityProfile, walkSpeedMps),
      minTransferSecs,
    };

    // 4. Run RAPTOR. `serviceDate` is the service day the departure resolved
    // to; the engine resolves that day's services itself from it.
    // A consented remote planner replaces the on-device plan step outright; it
    // is never reached by an on-device failure (that throws a typed engine
    // error out of `planOnDevice` and is surfaced, not substituted).
    const raptorPlan: StopPlanner = this.config.stopPlanner
      ?? ((q, ymd) => planOnDevice(q, this.onDeviceContext(), ymd));
    trace?.planStart(raptorQuery, serviceDate, this.config.stopPlanner ? "injected" : "on-device");
    const raptorResults: RaptorItinerary[] = await raptorPlan(raptorQuery, serviceDate);
    assertCurrent?.();
    trace?.planEnd(raptorResults);

    // An empty on-device result returns []. The app never *silently* auto-fires
    // a server query; the consented remote `stopPlanner` is explicit (routing-
    // source ). The `backendAssist.plan` transport is kept in `SearchConfig`
    // for a later stage that re-introduces it behind explicit user consent, but
    // it is never invoked silently here.
    if (raptorResults.length === 0) return this.compose([], entryStops, exitStops, departureSecs, walking, query.ranking, floorFor, trace);

    // 5–7. Revalidate transfer geometry, compose physical walks, apply RT and rank.
    const ranked = await this.compose(raptorResults, entryStops, exitStops, departureSecs, walking, query.ranking, floorFor, trace);
    performance.mark("ptn:search-end");
    performance.measure("ptn:search", "ptn:search-start", "ptn:search-end");
    return ranked.slice(0, maxResults);
  }
}
