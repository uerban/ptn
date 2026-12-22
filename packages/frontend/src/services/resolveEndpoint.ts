import type { BaseEndpoint, MobilityProfile } from "@pt/shared";
import {riderWalkSpeedMps} from "@pt/shared/routing";
import { abstractStopArea, findStopsInWalkingBudget, type OsmTransferLookup, type ReachableStop } from "./stopFinder.ts";

export interface ResolveOptions {
  maxWalkSecs: number;
  walkSpeedMps: number;
  mobilityProfile?: MobilityProfile;
  runToCatch?: boolean;
  /**
   * Pre-computed pedestrian transfer table. When provided alongside a
   * `stop`-kind endpoint, `findStopsInRadius` uses the table's walk
   * seconds in place of haversine for any covered destination stop.
   * Stops outside the table fall back to haversine.
   */
  osmLookup?: OsmTransferLookup;
  /**
   * Which side of the journey this endpoint represents. "origin"
   * (default) reads the transfer table in the entry-walk direction
   * `(endpoint → candidate)`; "destination" reads the exit-walk
   * direction `(candidate → endpoint)`. The two are equivalent only
   * for engines that emit symmetric durations.
   */
  role?: "origin" | "destination";
}

interface StopLocation {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

/**
 * Resolve a route endpoint to the set of stops a passenger can board from.
 *
 * For a `stop` endpoint, the stop itself is always included with walkSecs=0
 * — even if the stop falls outside the walk radius (e.g., the user explicitly
 * picked it from a list). Nearby stops within the walk radius are appended.
 *
 * For `mappoint` / `geocoded` endpoints, only stops within the walk radius
 * are returned.
 */
export function resolveToEntryStops(
  ep: BaseEndpoint,
  stops: StopLocation[],
  opts: ResolveOptions,
): ReachableStop[] {
  // An abstract stop area specifies its platforms, not a rider's position.
  if (ep.kind === "stopGroup") return abstractStopArea(ep.stopIds);
  const endpointStopId = ep.kind === "stop" ? ep.stopId : undefined;
  const role = opts.role ?? "origin";
  const speed = riderWalkSpeedMps(opts.mobilityProfile ?? "default", opts.walkSpeedMps);
  const nearby = findStopsInWalkingBudget(
    { lat: ep.lat, lon: ep.lon },
    stops,
    {
      radiusMeters: opts.maxWalkSecs * speed, maxWalkSecs: opts.maxWalkSecs,
      walkSpeedMps: speed, runToCatch: opts.runToCatch && opts.mobilityProfile !== "wheelchair",
    },
    {
      originStopId: role === "origin" ? endpointStopId : undefined,
      destStopId: role === "destination" ? endpointStopId : undefined,
      osmLookup: opts.osmLookup,
    },
  );
  if (ep.kind === "stop") {
    const already = nearby.some((s) => s.stopId === ep.stopId);
    return already
      ? nearby
      : [{ stopId: ep.stopId, walkSecs: 0, distanceMeters: 0 }, ...nearby];
  }
  return nearby;
}
