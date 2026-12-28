import type { LatLon } from "@pt/shared";
import { haversineDistance } from "../utils/geo.ts";
import type { RtComposedItinerary } from "./rtOverlay.ts";
import type { WalkRoute } from "./walkGraphClient.ts";

/** Walking the whole way: an itinerary without rides, over a street route. */
export interface DirectWalk {
  origin: LatLon;
  destination: LatLon;
  route: WalkRoute;
}

export type DirectWalkRouter = (origin: LatLon, destination: LatLon) => Promise<WalkRoute | null>;

/** How long a search that already has rides waits for the walking route. The
 *  first search in a city may still be downloading the walking graph. */
export const DIRECT_WALK_WAIT_MS = 2_000;
/** The wait when the page can add the walk below the rides later. A loaded
 *  walking graph answers within it. */
export const LATE_WALK_WAIT_MS = 500;
/** The wait when there are no rides to show instead. */
export const DIRECT_WALK_ONLY_WAIT_MS = 10_000;

/**
 * The street route for walking the whole way, or null when it takes longer
 * than `maxSecs`, does not exist, or cannot be worked out now. A distance too
 * long even in a straight line never asks for a route, so a longer trip does
 * not load the walking graph. Never rejects, and never guesses a path.
 */
export async function findDirectWalk(
  origin: LatLon,
  destination: LatLon,
  walkSpeedMps: number,
  maxSecs: number,
  routeFor: DirectWalkRouter,
): Promise<DirectWalk | null> {
  const maxMeters = maxSecs * walkSpeedMps;
  if (!(haversineDistance(origin, destination) <= maxMeters)) return null;
  // The walking graph client reports its own failures.
  const route = await routeFor(origin, destination).catch(() => null);
  if (!route || route.coords.length < 2 || !(route.distanceMeters <= maxMeters)) return null;
  return { origin, destination, route };
}

/** `walk`, or null once `ms` have passed. */
export async function walkWithin(walk: Promise<DirectWalk | null>, ms: number): Promise<DirectWalk | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try {
    return await Promise.race([walk, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function directWalkItinerary(walk: DirectWalk, departureSecs: number, walkSpeedMps: number): RtComposedItinerary {
  const secs = Math.ceil(walk.route.distanceMeters / walkSpeedMps);
  return {
    directWalk: walk,
    legs: [],
    sourceWalkSecs: 0,
    destWalkSecs: 0,
    departureSecs,
    arrivalSecs: departureSecs + secs,
    totalSecs: secs,
    totalWalkSecs: secs,
    totalWalkMeters: walk.route.distanceMeters,
    transfers: 0,
  };
}
