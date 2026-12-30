import { createContext, useContext } from "react";
import type { Itinerary } from "@pt/shared";
import { firstRideBoardable } from "./itineraryDisplay.ts";
import { useRtStore } from "../../../stores/rtStore.ts";

const COMPARISONS = [
  ["durationSeconds", "search.fastest", "Fastest"],
  ["transfers", "search.fewest_transfers", "Fewest transfers"],
] as const;

/** True for arrive-by results: every journey meets the deadline, so arriving
 * later than another one is no drawback worth a label. */
export const ArriveByResultsContext = createContext(false);

/** What sets each route apart in this list, kept in step with live times. */
export function useRouteDistinctions(
  itineraries: readonly Itinerary[],
  t: (key: string, fallback: string) => string,
  nowMs: number,
  runSpeedRatio?: number,
): string[][] {
  useRtStore((state) => state.updates);
  const arriveBy = useContext(ArriveByResultsContext);
  return routeDistinctions(itineraries, t, { nowMs, runSpeedRatio, arriveBy, getTripDelay: useRtStore.getState().getTripDelay });
}

export function routeDistinctions(
  itineraries: readonly Itinerary[],
  t: (key: string, fallback: string) => string,
  liveContext?: { nowMs: number; runSpeedRatio?: number; arriveBy?: boolean; getTripDelay: ReturnType<typeof useRtStore.getState>["getTripDelay"] },
): string[][] {
  const labels = itineraries.map((): string[] => []);
  const eligible = itineraries.map(it => !it.cancelled && !it.timingUnreliable &&
    (!liveContext || firstRideBoardable(it, liveContext.nowMs, liveContext.runSpeedRatio, liveContext.getTripDelay, true)));
  for (const [metric, key, fallback] of COMPARISONS) {
    const values = itineraries.map((it, i) => eligible[i] ? it[metric] : NaN);
    const comparable = values.filter(Number.isFinite);
    const best = Math.min(...comparable);
    // Only call out a metric that distinguishes routes in the current list.
    if (Math.max(...comparable) <= best) continue;
    const label = t(key, fallback);
    values.forEach((value, index) => {
      if (value === best) labels[index].push(label);
    });
  }
  if (liveContext && !liveContext.arriveBy) {
    const { getTripDelay } = liveContext;
    // A direct ride that arrives later than a ride with changes says by how much.
    const arrivals = itineraries.map((it, i) => {
      const rides = it.legs.filter((leg) => leg.mode !== "WALK");
      const first = rides[0];
      if (!eligible[i] || !first?.tripId) return NaN;
      const live = getTripDelay(first.tripId);
      const shift = live ? live.delaySeconds - (first.appliedDelaySeconds ?? 0) : 0;
      // A first-ride shift on a multi-ride plan may invalidate a connection
      // even if the final scheduled arrival has not changed.
      if (rides.length > 1 && shift !== 0) return NaN;
      // Onward updates can also invalidate the comparison until replanning.
      const onwardChanged = rides.slice(1).some((leg) => {
        const update = leg.tripId ? getTripDelay(leg.tripId) : null;
        return update && (update.cancelled || update.deleted ||
          update.delaySeconds !== (leg.appliedDelaySeconds ?? 0));
      });
      if (onwardChanged) return NaN;
      return Date.parse(it.arrivalTime) + shift * 1000;
    });
    const earliest = Math.min(...arrivals.filter(Number.isFinite));
    const earliestDirect = Math.min(...arrivals.filter((arrival, i) => Number.isFinite(arrival) && itineraries[i].transfers === 0));
    if (Number.isFinite(earliestDirect) && earliestDirect > earliest) {
      const minutes = Math.ceil((earliestDirect - earliest) / 60_000);
      const label = t("search.direct_arrives_later", "Direct · arrives {n} min later").replace("{n}", String(minutes));
      arrivals.forEach((arrival, i) => {
        if (arrival === earliestDirect && itineraries[i].transfers === 0) labels[i].push(label);
      });
    }
  }
  return labels;
}
