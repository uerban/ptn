import type { LatLon } from "@pt/shared";

/** A fingertip covers about 44 px; a stop dot is 6 to 16 px wide. */
export const STOP_TAP_RADIUS_PX = 22;
/** Further out the dots of a city centre merge, and any tap would hit one. */
export const STOP_TAP_MIN_ZOOM = 12;
/** An early tap is forgotten when the stops take longer than this to arrive. */
export const EARLY_TAP_MAX_AGE_MS = 15_000;

interface Point { x: number; y: number }

/** The stop drawn closest to `point`, if a fingertip there would touch it. */
export function stopNearTap<T extends { location: LatLon }>(
  point: Point,
  stops: readonly T[],
  project: (location: LatLon) => Point,
  radiusPx = STOP_TAP_RADIUS_PX,
): T | null {
  let nearest: T | null = null;
  let best = radiusPx;
  for (const stop of stops) {
    const at = project(stop.location);
    const distance = Math.hypot(at.x - point.x, at.y - point.y);
    if (distance <= best) {
      best = distance;
      nearest = stop;
    }
  }
  return nearest;
}
