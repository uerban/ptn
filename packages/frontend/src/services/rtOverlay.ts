import type { ComposedItinerary, RaptorLeg, RaptorTransitLeg } from "@pt/shared";
import { RAPTOR_MIN_TRANSFER_SECS } from "@pt/shared/constants";
// Single source of truth for the freshness window — shared with the
// dashboard's `getNextDeparture` so the two paths agree about staleness.
// If this needs to change, change it in one place.
import { NEXT_DEPARTURE_FRESHNESS_WINDOW_MS as FRESHNESS_WINDOW_MS } from "./nextDeparture.ts";

type DelayLookup = (tripId: string) => {
  delaySeconds: number;
  cancelled: boolean;
  deleted?: boolean;
  receivedAt?: number;
} | null;

/**
 * Stale-RT policy: any update older than `FRESHNESS_WINDOW_MS` (re-
 * exported above) is treated as not-yet-arrived. The cause of staleness
 * varies — paused upstream feed, backend polling backlog, app resume
 * from background, slow city feed, tab-throttled poller — but the
 * consequence is the same: applying an old delta would shift legs into
 * impossible positions. Cities whose RT feeds update less often than
 * this window lose RT corrections under this policy; audit configured
 * cities before deploying.
 */

export interface RtComposedItinerary extends ComposedItinerary {
  /** Set when the journey is walking the whole way; `legs` is then empty. */
  directWalk?: import("./directWalk.ts").DirectWalk;
  cancelled?: boolean;
  timingUnreliable?: boolean;
}

/**
 * Apply real-time delay overlay to composed itineraries.
 *
 * For each transit leg, looks up the trip's delay and shifts the leg's
 * departure/arrival times by that delta. Two independent trust signals
 * come out of this, and they are deliberately not the same flag:
 *
 * - `cancelled` — an upstream trip-update flagged the trip CANCELED.
 * - `timingUnreliable` — nothing was cancelled, but a delay pushed a
 *   leg's arrival so late that the next leg's board can no longer be
 *   caught with the minimum transfer buffer.
 *
 * They were one flag until the UI needed to say which had happened:
 * "cancelled" is a fact about the operator's plan, "unreliable timing"
 * is an inference about a chain that no longer connects, and a banner
 * covering both could only be worded vaguely enough to be useless.
 * An itinerary can carry both, one, or neither.
 *
 * Broken-transfer handling specifically preserves the *scheduled* leg
 * times rather than the naively-shifted values. Shifting only the
 * delayed leg while leaving downstream legs at their scheduled times —
 * the prior behaviour — produced chronologically impossible displays
 * (e.g. a 3G leg relocated to 07:08–07:34 sitting between a 05:37 bus
 * and a 06:00 walk when the RT feed reported a stale 7 200-second
 * delay). The unviability is still surfaced, now via
 * `timingUnreliable`, but the leg chain the user sees stays internally
 * consistent.
 */
export function applyRtOverlay(
  itineraries: ComposedItinerary[],
  getDelay: DelayLookup,
  /** The rider's minimum transfer (`minTransferSecsFor`), as the engine used. */
  minTransferSecs: number = RAPTOR_MIN_TRANSFER_SECS,
  /** The feed's rule for this change: seconds needed, or null when it is not allowed. */
  transferFloor?: (from: RaptorTransitLeg, to: RaptorTransitLeg) => number | null,
): RtComposedItinerary[] {
  // Cache once per overlay invocation; per-leg recomputation in the loop
  // would issue a syscall on every leg of every itinerary.
  const nowMs = Date.now();

  // A trip the feed DELETED must not be shown to riders, not even as
  // cancelled: an itinerary that rides one is not offered at all. No
  // freshness guard — a removal does not go stale like a delay estimate.
  const rides = (itin: ComposedItinerary) =>
    itin.legs.every((leg) => leg.type !== "transit" || !leg.tripId || getDelay(leg.tripId)?.deleted !== true);

  return itineraries.filter(rides).flatMap((itin): RtComposedItinerary[] => {
    let anyCancelled = false;
    // An early ride brings the walk after it forward. A late one pushes the
    // walk back only as far as it eats the wait before that walk.
    let rideDelay = 0;
    let rideArrival = 0;
    const shiftedLegs: RaptorLeg[] = itin.legs.map((leg) => {
      if (leg.type !== "transit") {
        const shift = rideDelay > 0 ? Math.max(0, rideArrival - leg.departSecs) : rideDelay;
        if (!shift) return leg;
        rideArrival = leg.arriveSecs + shift;
        return { ...leg, departSecs: leg.departSecs + shift, arriveSecs: leg.arriveSecs + shift };
      }
      rideDelay = 0;
      if (!leg.tripId) return leg;

      const rt = getDelay(leg.tripId);
      if (!rt) return leg;

      // 120s freshness guard. Updates older than the window are likely
      // stale (feed paused, polling backlog, etc.) and applying them
      // risks shifting legs into impossible positions. Updates with no
      // `receivedAt` are honoured (backwards-compat — see the
      // `getReceivedAt` JSDoc on `useRtStore`). Boundary is exclusive:
      // 119s is honoured, 120s exactly is rejected.
      if (
        typeof rt.receivedAt === "number" &&
        nowMs - rt.receivedAt >= FRESHNESS_WINDOW_MS
      ) {
        return leg;
      }

      if (rt.cancelled) anyCancelled = true;
      // A server that planned with live times has put a delay in already.
      const shift = rt.delaySeconds - (leg.appliedDelaySeconds ?? 0);
      rideDelay = shift;
      rideArrival = leg.arriveSecs + shift;

      return {
        ...leg,
        departSecs: leg.departSecs + shift,
        arriveSecs: leg.arriveSecs + shift,
        appliedDelaySeconds: rt.delaySeconds,
      };
    });

    // Validate access against effective boarding before any scheduled-time
    // display fallback can conceal an early departure.
    const firstLeg = shiftedLegs[0];
    if (firstLeg?.type === "transit"
      && itin.departureSecs + itin.sourceWalkSecs > firstLeg.departSecs) return [];

    // Detect chain breaks: if a shifted leg arrives so late that the next
    // transit leg's (shifted) board is no longer reachable with the
    // minimum transfer buffer, the itinerary is no longer viable. A walk
    // between the two rides counts towards that buffer, as in the engine.
    let brokenByDelay = false;
    let previousRide: RaptorTransitLeg | undefined;
    let walkSecs = 0;
    for (const leg of shiftedLegs) {
      if (leg.type !== "transit") {
        walkSecs += leg.arriveSecs - leg.departSecs;
        continue;
      }
      const minimum = !previousRide || leg.inSeat ? 0
        : transferFloor ? transferFloor(previousRide, leg) : minTransferSecs;
      const floor = leg.inSeat ? 0 : Math.max(minimum ?? 0, walkSecs);
      if (previousRide && (minimum === null || leg.departSecs < previousRide.arriveSecs + floor)) {
        brokenByDelay = true;
        break;
      }
      previousRide = leg;
      walkSecs = 0;
    }

    // When broken, fall back to scheduled legs for display integrity —
    // `timingUnreliable` carries the signal without mutating individual
    // leg times into impossibilities.
    const adjustedLegs = brokenByDelay ? itin.legs : shiftedLegs;
    // The fallback must not display boarding before the access walk ends.
    const displayedFirst = adjustedLegs[0];
    if (displayedFirst?.type === "transit"
      && itin.departureSecs + itin.sourceWalkSecs > displayedFirst.departSecs) return [];
    const lastLeg = adjustedLegs[adjustedLegs.length - 1];
    const arrivalSecs = lastLeg.arriveSecs + itin.destWalkSecs;
    const totalSecs = arrivalSecs - itin.departureSecs;

    return [{
      ...itin,
      legs: adjustedLegs,
      arrivalSecs,
      totalSecs,
      ...(anyCancelled ? { cancelled: true } : {}),
      ...(brokenByDelay ? { timingUnreliable: true } : {}),
    }];
  });
}
